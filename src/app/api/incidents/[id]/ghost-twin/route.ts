import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import {
  executeRealQuarantineOp,
  loadGhostTwinContext,
  manageSupplierDisputeDraftOp,
  runVirtualQuarantineOp,
} from '@/lib/ghost-twin';

const GhostTwinActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('simulate'),
    batchId: z.guid('Select a valid inventory batch.'),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({
    action: z.literal('confirm_virtual'),
    batchId: z.guid('Select a valid inventory batch.'),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({
    action: z.literal('execute_real_quarantine'),
    batchId: z.guid('Select a valid inventory batch.'),
    confirmRealQuarantine: z.boolean(),
    revert: z.boolean().optional(),
    reason: z.string().trim().min(5, 'Provide a concise reason (min 5 characters).').max(500),
  }),
  z.object({
    action: z.literal('generate_dispute'),
    simulationId: z.guid('Select a valid simulation.'),
  }),
  z.object({
    action: z.literal('approve_dispute'),
    simulationId: z.guid('Select a valid simulation.'),
    note: z.string().trim().max(500).optional(),
  }),
  z.object({
    action: z.literal('reject_dispute'),
    simulationId: z.guid('Select a valid simulation.'),
    note: z.string().trim().max(500).optional(),
  }),
]);

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const { id } = await context.params;
  const sb = await serverClient();
  const user = await currentUser(sb);
  if (!user) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }

  const { data: inc } = await sb
    .from('incidents')
    .select('id,store_id,category,severity,title,observed_count,first_detected_at')
    .eq('id', id)
    .maybeSingle();

  if (!inc) {
    return NextResponse.json({ ok: false, error: 'Incident not found or access denied.' }, { status: 404 });
  }

  const admin = adminClient();
  const [{ data: storeRow }, { data: links }] = await Promise.all([
    admin.from('stores').select('company_id').eq('id', (inc as any).store_id).maybeSingle(),
    admin.from('incident_feedback').select('feedback(original_text)').eq('incident_id', id).limit(20),
  ]);

  const companyId = (storeRow as { company_id?: string | null } | null)?.company_id ?? user.company_id;
  if (!companyId) {
    return NextResponse.json({ ok: false, error: 'Company context missing.' }, { status: 400 });
  }

  const feedbackTexts = ((links ?? []) as any[])
    .map((r) => (Array.isArray(r.feedback) ? r.feedback[0]?.original_text : r.feedback?.original_text))
    .filter(Boolean);

  const ctx = await loadGhostTwinContext(admin, {
    incidentId: (inc as any).id,
    companyId,
    storeId: (inc as any).store_id,
    category: (inc as any).category,
    severity: (inc as any).severity,
    title: (inc as any).title,
    observedCount: (inc as any).observed_count,
    firstDetectedAt: (inc as any).first_detected_at,
    feedbackTexts,
  });

  return NextResponse.json({ ok: true, ghostTwin: ctx }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const { id } = await context.params;
  const sb = await serverClient();
  const user = await currentUser(sb);
  if (!user || !['admin', 'manager'].includes(user.role)) {
    return NextResponse.json({ ok: false, error: 'Manager or Admin role required.' }, { status: 403 });
  }

  const { data: inc } = await sb.from('incidents').select('id').eq('id', id).maybeSingle();
  if (!inc) {
    return NextResponse.json({ ok: false, error: 'Incident not found or access denied.' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = GhostTwinActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid payload.' }, { status: 400 });
  }

  const admin = adminClient();
  const d = parsed.data;

  if (d.action === 'simulate' || d.action === 'confirm_virtual') {
    const res = await runVirtualQuarantineOp(admin, user, {
      incidentId: id,
      batchId: d.batchId,
      mode: d.action === 'confirm_virtual' ? 'confirm_virtual' : 'simulate',
      note: d.note,
    });
    return NextResponse.json(res, { status: res.ok ? 201 : res.status });
  }

  if (d.action === 'execute_real_quarantine') {
    const res = await executeRealQuarantineOp(admin, user, {
      incidentId: id,
      batchId: d.batchId,
      confirmRealQuarantine: d.confirmRealQuarantine,
      revert: d.revert,
      reason: d.reason,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : res.status });
  }

  const actionType =
    d.action === 'generate_dispute'
      ? 'generate'
      : d.action === 'approve_dispute'
        ? 'approve'
        : 'reject';

  const res = await manageSupplierDisputeDraftOp(admin, user, {
    action: actionType,
    simulationId: d.simulationId,
    incidentId: id,
    note: 'note' in d ? d.note : undefined,
  });
  return NextResponse.json(res, { status: res.ok ? 200 : res.status });
}
