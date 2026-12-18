import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { authorize, can } from '@/lib/permissions';
import { CATEGORIES } from '@/engine';
import { validateTriageImage } from '@/lib/vision/triage';
import { evidencePath } from '@/lib/evidence';
import { registerEvidence, type Rpc } from '@/lib/ops';
import { removeOrphanedEvidenceObject } from '@/lib/evidence-cleanup';

const CreateFromAnalysisSchema = z.object({
  storeId: z.string().uuid(),
  title: z.string().trim().min(4).max(160),
  category: z.enum(CATEGORIES),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  department: z.enum(['Store Operations', 'Supply Chain', 'Merchandising', 'Digital', 'HR']),
  priority: z.enum(['P1', 'P2', 'P3', 'P4']),
  description: z.string().trim().min(5).max(2000),
  suggestedAction: z.string().trim().min(4).max(400),
  assigneeId: z.string().uuid().optional(),
  linkedIncidentId: z.string().uuid().optional(),
  visionProvider: z.string().trim().max(100).optional(),
  usedFallback: z.boolean(),
  humanConfirmed: z.literal(true),
  confirmedCriticalRisk: z.boolean().optional(),
});

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: /not signed in|sign in/i.test(auth.error) ? 401 : 403 },
    );
  }

  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid form submission.' }, { status: 400 });
  }

  const parsed = CreateFromAnalysisSchema.safeParse({
    storeId: str(fd, 'storeId'),
    title: str(fd, 'title'),
    category: str(fd, 'category'),
    severity: str(fd, 'severity'),
    department: str(fd, 'department'),
    priority: str(fd, 'priority'),
    description: str(fd, 'description'),
    suggestedAction: str(fd, 'suggestedAction'),
    assigneeId: str(fd, 'assigneeId'),
    linkedIncidentId: str(fd, 'linkedIncidentId'),
    visionProvider: str(fd, 'visionProvider'),
    usedFallback: str(fd, 'usedFallback') === 'true',
    humanConfirmed: str(fd, 'humanConfirmed') === 'true',
    confirmedCriticalRisk: str(fd, 'confirmedCriticalRisk') === 'true',
  });

  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: 'Review and confirm all required fields before saving.' },
      { status: 400 },
    );
  }
  const d = parsed.data;
  const isManager = can(auth.user.role, 'manage');
  if ((d.severity === 'critical' || d.priority === 'P1') && !isManager) {
    return NextResponse.json(
      { ok: false, error: 'Only a manager can confirm Urgent (P1) or Critical severity.' },
      { status: 403 },
    );
  }
  if ((d.severity === 'critical' || d.priority === 'P1') && !d.confirmedCriticalRisk) {
    return NextResponse.json(
      { ok: false, error: 'Explicit safety confirmation is required before creating a Critical (P1) incident.' },
      { status: 400 },
    );
  }

  const file = fd.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'Original photo file is required to attach evidence.' }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const imgCheck = validateTriageImage({ name: file.name, size: file.size, bytes });
  if (!imgCheck.ok || !imgCheck.mime || !imgCheck.fileName) {
    return NextResponse.json({ ok: false, error: imgCheck.error ?? 'Invalid photo file.' }, { status: 400 });
  }

  const { data: createdInc, error: rpcErr } = await sb.rpc('create_image_assisted_incident', {
    p_store_id: d.storeId,
    p_title: d.title,
    p_category: d.category,
    p_severity: d.severity,
    p_department: d.department,
    p_priority: d.priority,
    p_description: d.description,
    p_suggested_action: d.suggestedAction,
    p_assignee: d.assigneeId ?? null,
    p_storage_path: null,
    p_mime_type: imgCheck.mime,
    p_size_bytes: bytes.length,
    p_vision_provider: d.visionProvider ?? null,
    p_used_fallback: d.usedFallback,
    p_linked_incident_id: d.linkedIncidentId ?? null,
  });

  if (rpcErr || !createdInc?.id) {
    const msg = rpcErr?.message ?? 'Could not save photo incident.';
    return NextResponse.json(
      {
        ok: false,
        error: /not_permitted|policy/i.test(msg)
          ? 'You do not have access to create an incident for that store.'
          : /invalid_assignee/i.test(msg)
            ? 'Selected owner cannot be assigned to that store.'
            : msg,
      },
      { status: 400 },
    );
  }

  const incidentId = createdInc.id as string;
  const storagePath = evidencePath(incidentId, randomUUID(), imgCheck.fileName);
  const up = await sb.storage.from('evidence').upload(storagePath, bytes, {
    contentType: imgCheck.mime,
    upsert: false,
  });

  if (!up.error) {
    const reg = await registerEvidence(sb as unknown as Rpc, {
      incidentId,
      kind: 'inspection_photo',
      description: d.description,
      path: storagePath,
      fileName: imgCheck.fileName,
      mime: imgCheck.mime,
      size: bytes.length,
    });
    if (!reg.ok) {
      await removeOrphanedEvidenceObject(storagePath);
    } else {
      await sb.from('image_triage_reports').insert({
        incident_id: incidentId,
        store_id: d.storeId,
        created_by: auth.user.id,
        storage_path: storagePath,
        mime_type: imgCheck.mime,
        size_bytes: bytes.length,
        suggested_category: d.category,
        suggested_severity: d.severity,
        suggested_department: d.department,
        suggested_priority: d.priority,
        suggested_action: d.suggestedAction,
        description: d.description,
        vision_provider: d.visionProvider ?? null,
        used_fallback: d.usedFallback,
        human_confirmed: true,
      });
    }
  }

  return NextResponse.json({
    ok: true,
    incidentId,
    linkedExisting: Boolean(d.linkedIncidentId),
    evidenceAttached: !up.error,
  });
}
