'use server';
import { revalidatePath } from 'next/cache';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { changeStatus, assignIncident, addNote, createAction, setActionStatus, setPriority, requestVerification, reviewEvidence, resolveIncident, reopenIncident, acknowledgeNotification, registerEvidence, type FormState, type Rpc, type Result } from '@/lib/ops';
import { validateEvidenceFile, evidencePath, EVIDENCE_KINDS, MAX_EVIDENCE_BYTES } from '@/lib/evidence';
import { verifyEvidenceRelevance } from '@/lib/evidence-relevance';
import { randomUUID } from 'node:crypto';
import { removeOrphanedEvidenceObject } from '@/lib/evidence-cleanup';
import { previewUpload, commitUpload, type PreviewResult, type CommitOutcome } from '@/lib/upload';
import { adminClient, supabaseUploadDeps } from '@/db';
import { LIMITS, jsonToCsv } from '@/lib/csv';
import { enqueueWorkloadJobsForUnassigned, processWorkloadQueue } from '@/lib/workload-auto';
import { closedLoopEnabled } from '@/lib/env';
import { syncClosedLoopAfterIngest, syncClosedLoopOnResolution } from '@/lib/closed-loop/service';
import { enqueueResolutionSmsForIncident, processSmsOutbox } from '@/lib/sms-outbox';
import { syncIncidentBroadcastById } from '@/lib/storm-consensus';
import { computeByteSignature, evaluateProofOfFix } from '@/lib/proof-of-fix';

const str = (fd: FormData, k: string) => { const v = fd.get(k); return typeof v === 'string' ? v : undefined; };
const done = (r: Result, ok: string, paths: string[]): FormState => {
  if (!r.ok) return { error: r.error };
  paths.forEach((p) => revalidatePath(p)); return { ok: true, message: ok };
};
/** Every mutation: (1) authenticate + role check on the server, (2) Zod validation, (3) DB function under the caller's own session, so RLS decides again. */
async function mutate(fd: FormData, fn: (rpc: Rpc) => Promise<Result>, ok: string, extra: string[] = []): Promise<FormState> {
  const sb = await serverClient();
  const a = await authorize(sb, 'operate');
  if (!a.ok) return { error: a.error };
  const r = await fn(sb as unknown as Rpc);
  return done(r, ok, ['/resolve', '/dashboard', '/signals', '/incidents', `/incidents/${str(fd, 'incidentId') ?? ''}`, ...extra]);
}
export async function statusAction(_: FormState, fd: FormData) {
  const res = await mutate(fd, (rpc) => changeStatus(rpc, { incidentId: str(fd, 'incidentId'), status: str(fd, 'status') }), 'Status updated.');
  const incId = str(fd, 'incidentId');
  if (res.ok && incId) await syncIncidentBroadcastById(adminClient(), incId, { resolved: str(fd, 'status') === 'resolved' });
  return res;
}
export async function assignAction(_: FormState, fd: FormData) {
  const res = await mutate(fd, (rpc) => assignIncident(rpc, { incidentId: str(fd, 'incidentId'), assigneeId: str(fd, 'assigneeId') }), 'Owner updated.');
  const incId = str(fd, 'incidentId');
  if (res.ok && incId) await syncIncidentBroadcastById(adminClient(), incId);
  return res;
}
export async function noteAction(_: FormState, fd: FormData) { return mutate(fd, (rpc) => addNote(rpc, { incidentId: str(fd, 'incidentId'), content: str(fd, 'content') }), 'Note added.'); }
export async function createActionAction(_: FormState, fd: FormData) {
  return mutate(fd, (rpc) => createAction(rpc, { incidentId: str(fd, 'incidentId'), title: str(fd, 'title'), description: str(fd, 'description'), department: str(fd, 'department'), assigneeId: str(fd, 'assigneeId'), priority: str(fd, 'priority'), dueDate: str(fd, 'dueDate') }), 'Action created.');
}
export async function priorityAction(_: FormState, fd: FormData) { return mutate(fd, (rpc) => setPriority(rpc, { incidentId: str(fd, 'incidentId'), priority: str(fd, 'priority'), reason: str(fd, 'reason') }), 'Priority updated and recorded.', ['/notifications']); }
export async function verifyRequestAction(_: FormState, fd: FormData) {
  const incidentId = str(fd, 'incidentId');
  if (incidentId) {
    const sb = await serverClient();
    const [{ data: inc }, { data: evs }] = await Promise.all([
      sb.from('incidents').select('category,priority,resolution_note').eq('id', incidentId).maybeSingle(),
      sb.from('evidence').select('id,kind,status,created_at,measurements').eq('incident_id', incidentId),
    ]);
    if (inc) {
      const analysis = evaluateProofOfFix({
        category: String((inc as any).category ?? 'other'),
        priority: String((inc as any).priority ?? 'P3'),
        evidence: ((evs ?? []) as any[]),
        resolutionNote: str(fd, 'note') ?? (inc as any).resolution_note,
      });
      if (!analysis.meetsSubmissionPolicy) {
        return { error: `Proof-of-Fix incomplete: ${analysis.missingRequirements.join(' · ')}` };
      }
    }
  }
  const res = await mutate(fd, (rpc) => requestVerification(rpc, { incidentId: str(fd, 'incidentId'), note: str(fd, 'note') }), 'Sent for manager verification.', ['/notifications']);
  if (res.ok && incidentId) await syncIncidentBroadcastById(adminClient(), incidentId);
  return res;
}
export async function reviewEvidenceAction(_: FormState, fd: FormData) {
  const res = await mutate(fd, (rpc) => reviewEvidence(rpc, { evidenceId: str(fd, 'evidenceId'), decision: str(fd, 'decision'), reason: str(fd, 'reason') }), 'Review recorded.', ['/notifications']);
  const incId = str(fd, 'incidentId');
  if (res.ok && incId) await syncIncidentBroadcastById(adminClient(), incId);
  return res;
}
export async function resolveAction(_: FormState, fd: FormData) {
  const incidentId = str(fd, 'incidentId');
  const exc = str(fd, 'exception');
  if (incidentId && !(exc && exc.trim().length >= 10)) {
    const sb = await serverClient();
    const [{ data: inc }, { data: evs }] = await Promise.all([
      sb.from('incidents').select('category,priority,resolution_note').eq('id', incidentId).maybeSingle(),
      sb.from('evidence').select('id,kind,status,created_at,measurements').eq('incident_id', incidentId),
    ]);
    if (inc) {
      const analysis = evaluateProofOfFix({
        category: String((inc as any).category ?? 'other'),
        priority: String((inc as any).priority ?? 'P3'),
        evidence: ((evs ?? []) as any[]),
        resolutionNote: str(fd, 'note') ?? (inc as any).resolution_note,
      });
      if (!analysis.meetsSubmissionPolicy) {
        return { error: `Proof-of-Fix incomplete: ${analysis.missingRequirements.join(' · ')}` };
      }
    }
  }
  const res = await mutate(fd, (rpc) => resolveIncident(rpc, { incidentId, note: str(fd, 'note'), exception: exc }), 'Incident resolved and verified.', ['/radar', '/notifications', '/brief']);
  if (res.ok && incidentId) {
    try {
      const admin = adminClient();
      await syncIncidentBroadcastById(admin, incidentId, { resolved: true });
      await enqueueResolutionSmsForIncident(admin, {
        incidentId,
        resolutionNote: str(fd, 'note') ?? str(fd, 'exception'),
      });
      await processSmsOutbox(admin, { limit: 10 });
    } catch {
      /* outbox remains durable for worker retry and fails closed if SMS provider is unset */
    }
    if (closedLoopEnabled()) {
      try {
        await syncClosedLoopOnResolution(adminClient(), incidentId);
      } catch {
        /* best-effort Stage 10 effectiveness computation never blocks resolution */
      }
    }
  }
  return res;
}
export async function reopenAction(_: FormState, fd: FormData) { return mutate(fd, (rpc) => reopenIncident(rpc, { incidentId: str(fd, 'incidentId'), reason: str(fd, 'reason') }), 'Incident reopened.', ['/radar', '/notifications']); }

/** Evidence upload: server-side validation (size, magic bytes, extension), private bucket, metadata row via the authorised function. If the row is refused, the stored object is removed. */
export async function uploadEvidenceAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient(); const a = await authorize(sb, 'operate');
  if (!a.ok) return { error: a.error };
  const incidentId = str(fd, 'incidentId') ?? ''; const kind = str(fd, 'kind') ?? '';
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) return { error: 'Choose a file to upload.' };
  if (f.size > MAX_EVIDENCE_BYTES) return { error: 'The file is larger than 10 MB.' };
  if (!(EVIDENCE_KINDS as readonly string[]).includes(kind)) return { error: 'Choose what kind of evidence this is.' };
  const bytes = new Uint8Array(await f.arrayBuffer());
  const check = validateEvidenceFile({ name: f.name, size: f.size, bytes });
  if (!check.ok) return { error: check.error };
  if (!/^[0-9a-f-]{36}$/i.test(incidentId)) return { error: 'Unknown incident.' };
  const incMeta = await sb.from('incidents').select('title,category').eq('id', incidentId).maybeSingle();
  if (incMeta.data) {
    const relevance = await verifyEvidenceRelevance({
      bytes,
      mime: check.mime,
      fileName: check.fileName,
      incidentCategory: String((incMeta.data as { category?: string }).category ?? 'other'),
      incidentTitle: String((incMeta.data as { title?: string }).title ?? ''),
      description: str(fd, 'description'),
    });
    if (!relevance.ok) return { error: relevance.error };
  }
  const path = evidencePath(incidentId, randomUUID(), check.fileName);
  const up = await sb.storage.from('evidence').upload(path, bytes, { contentType: check.mime, upsert: false });
  if (up.error) return { error: /row-level security|not authorized|policy/i.test(up.error.message) ? 'You are not allowed to upload evidence for this incident.' : 'The file could not be stored. Please retry.' };
  const r = await registerEvidence(sb as unknown as Rpc, { incidentId, actionId: str(fd, 'actionId'), kind, description: str(fd, 'description'), path, fileName: check.fileName, mime: check.mime, size: f.size });
  if (!r.ok) { await removeOrphanedEvidenceObject(path); return { error: r.error }; }   // users cannot delete evidence objects; the server removes the orphan
  const createdEvId = (r.data as { id?: string } | undefined)?.id;
  if (createdEvId) {
    try {
      const tempRaw = str(fd, 'temperatureC');
      const restockRaw = str(fd, 'restockQty');
      const measurements: Record<string, unknown> = { byte_signature: computeByteSignature(bytes) };
      if (tempRaw !== undefined && tempRaw !== '' && Number.isFinite(Number(tempRaw))) {
        measurements.temperature_c = Number(tempRaw);
      }
      if (restockRaw !== undefined && restockRaw !== '' && Number.isFinite(Number(restockRaw))) {
        measurements.restock_qty = Number(restockRaw);
      }
      const pairRole = kind === 'before_photo' || kind === 'inspection_photo' ? 'before' : kind === 'after_photo' ? 'after' : 'supporting';
      await sb.from('evidence').update({ pair_role: pairRole, measurements }).eq('id', createdEvId);
    } catch {
      /* non-fatal Proof-of-Fix metadata enrichment */
    }
  }
  ['/resolve', '/dashboard', '/incidents', `/incidents/${incidentId}`, '/notifications'].forEach((p) => revalidatePath(p));
  return { ok: true, message: 'Evidence submitted for verification.' };
}
export async function acknowledgeAlertAction(fd: FormData) {
  const sb = await serverClient(); const a = await authorize(sb, 'operate'); if (!a.ok) return;
  await acknowledgeNotification(sb as unknown as Rpc, { notificationId: str(fd, 'notificationId') });
  revalidatePath('/', 'layout');
}
export async function actionStatusAction(_: FormState, fd: FormData) { return mutate(fd, (rpc) => setActionStatus(rpc, { actionId: str(fd, 'actionId'), status: str(fd, 'status') }), 'Action updated.'); }

type Source = 'csv' | 'json' | 'manual';
async function readFile(fd: FormData): Promise<{ text: string; name: string; source: Source } | { error: string }> {
  const manual = fd.get('manual');   // one hand-entered record, as JSON text built by the form
  if (typeof manual === 'string' && manual) {
    if (manual.length > 20000) return { error: 'The entry is too long.' };
    const c = jsonToCsv(manual); return c.ok ? { text: c.csv, name: 'manual-entry', source: 'manual' } : { error: c.errors[0] };
  }
  const f = fd.get('file');
  if (!(f instanceof File) || f.size === 0) return { error: 'Choose a CSV or JSON file.' };
  if (f.size > LIMITS.maxBytes) return { error: `File is larger than ${LIMITS.maxBytes / 1024 / 1024} MB.` };
  if (/\.json$/i.test(f.name)) { const c = jsonToCsv(await f.text()); return c.ok ? { text: c.csv, name: f.name.slice(0, 120), source: 'json' } : { error: c.errors[0] }; }
  if (!/\.csv$/i.test(f.name)) return { error: 'Only .csv and .json files are supported.' };
  return { text: await f.text(), name: f.name.slice(0, 120), source: 'csv' };
}
/** Preview runs under the caller's session (RLS applies); nothing is written. */
export async function previewCsvAction(fd: FormData): Promise<PreviewResult | { ok: false; errors: string[] }> {
  const sb = await serverClient(); const a = await authorize(sb, 'ingest');
  if (!a.ok) return { ok: false, errors: [a.error] };
  const f = await readFile(fd); if ('error' in f) return { ok: false, errors: [f.error] };
  try { return await previewUpload(supabaseUploadDeps(sb), f.text); } catch (e) { return { ok: false, errors: [`Preview failed: ${(e as Error).message.slice(0, 200)}`] }; }
}
/** Commit is the ONLY place the service-role client is used. The role check above it is the authorization boundary for this path. */
export async function commitCsvAction(fd: FormData): Promise<CommitOutcome | { ok: false; errors: string[] }> {
  const sb = await serverClient(); const a = await authorize(sb, 'ingest');
  if (!a.ok) return { ok: false, errors: [a.error] };
  const f = await readFile(fd); if ('error' in f) return { ok: false, errors: [f.error] };
  let admin; try { admin = adminClient(); } catch { return { ok: false, errors: ['Server ingestion credentials are not configured, so importing is unavailable. Ask an administrator.'] }; }
  try {
    const out = await commitUpload(supabaseUploadDeps(admin), f.text, { fileName: f.name, source: f.source });
    if (out.ok) {
      await admin.from('ingestion_jobs').update({ created_by: a.user.id }).eq('id', out.jobId);
      try {
        await enqueueWorkloadJobsForUnassigned(admin, f.source, new Date(Date.now() - 120_000).toISOString());
        await processWorkloadQueue(admin, { limit: 20 });
      } catch {
        /* queued incidents remain recoverable via workload worker */
      }
      if (closedLoopEnabled()) {
        try {
          await syncClosedLoopAfterIngest(admin);
        } catch {
          /* best-effort Stage 10 sync never fails existing ingestion */
        }
      }
      ['/dashboard', '/signals', '/incidents', '/resolve', '/ingestion', '/workload'].forEach((p) => revalidatePath(p));
    }
    return out;
  } catch (e) { return { ok: false, errors: [`Import failed and was rolled back: ${(e as Error).message.slice(0, 200)}`] }; }
}
