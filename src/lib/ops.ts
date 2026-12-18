import { z } from 'zod';
import { STATUSES, SEVERITIES, DEPARTMENTS } from './filters';
import { PRIORITIES } from './priority';
import { EVIDENCE_KINDS } from './evidence';

export const ACTION_STATUSES = ['new', 'acknowledged', 'in_progress', 'escalated', 'resolved'] as const;
export interface FormState { ok?: boolean; message?: string; error?: string }
export type Result<T = unknown> = { ok: true; data: T } | { ok: false; kind: 'validation' | 'permission' | 'notfound' | 'database' | 'schema'; error: string };
export interface Rpc { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: any; error: { message: string; code?: string } | null }> }

const id = z.guid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optId = z.preprocess((v) => (v === '' || v == null ? null : v), id.nullable());
const optDate = z.preprocess((v) => (v === '' || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => !Number.isNaN(Date.parse(d)) && d >= '2000-01-01', 'Invalid date').nullable());
export const Schemas = {
  status: z.object({ incidentId: id, status: z.enum(STATUSES) }),
  assign: z.object({ incidentId: id, assigneeId: optId }),
  note: z.object({ incidentId: id, content: text(4000) }),
  action: z.object({ incidentId: id, title: text(200), description: z.string().trim().max(4000).optional().default(''), department: z.enum(DEPARTMENTS), assigneeId: optId, priority: z.enum(SEVERITIES), dueDate: optDate }),
  actionStatus: z.object({ actionId: id, status: z.enum(ACTION_STATUSES) }),
  priority: z.object({ incidentId: id, priority: z.enum(PRIORITIES), reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(1000) }),
  verify: z.object({ incidentId: id, note: z.string().trim().max(2000).optional().default('') }),
  review: z.object({ evidenceId: id, decision: z.enum(['approved', 'rejected', 'more_requested']), reason: z.string().trim().max(1000).optional().default('') }),
  resolve: z.object({ incidentId: id, note: z.string().trim().max(2000).optional().default(''), exception: z.string().trim().max(1000).optional().default('') }),
  reopen: z.object({ incidentId: id, reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(1000) }),
  ack: z.object({ notificationId: id }),
  evidence: z.object({ incidentId: id, actionId: optId, kind: z.enum(EVIDENCE_KINDS), description: z.string().trim().min(3, 'Describe what this evidence shows').max(2000), path: z.string().min(10).max(400), fileName: z.string().min(1).max(200), mime: z.string(), size: z.number().int().positive().max(10 * 1024 * 1024) }),
  reviewRecurrence: z.object({ linkId: id, decision: z.enum(['confirmed', 'dismissed']), reopenPrior: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()).default(false), reason: z.string().trim().max(1000).optional().default('') }).superRefine((val, ctx) => {
    if (val.decision === 'dismissed' && val.reopenPrior) {
      ctx.addIssue({ code: 'custom', path: ['reopenPrior'], message: 'Cannot reopen a prior incident when dismissing a recurrence link.' });
    }
    if (val.reopenPrior && (val.reason.trim().length < 5 || val.reason.trim().length > 1000)) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Provide a reason of 5–1000 characters when reopening a prior incident.' });
    }
  }),
  decideRecommendation: z.object({ recommendationId: id, decision: z.enum(['approved', 'rejected']), assigneeId: optId, priority: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.enum(SEVERITIES).optional()), dueDate: optDate, note: z.string().trim().max(1000).optional().default('') }),
};

export function mapDbError(e: { message: string; code?: string }): { kind: 'permission' | 'notfound' | 'validation' | 'database' | 'schema'; error: string } {
  const m = e.message ?? '';
  if (e.code === '42P01' || e.code === '42883' || e.code === 'PGRST202' || e.code === 'PGRST205' || /could not find the function|does not exist/i.test(m)) return { kind: 'schema', error: 'Closed-Loop database foundation (Stage 10 migration) is not initialized yet.' };
  if (e.code === '42501' || /not_permitted_or_not_found|row-level security|permission denied/i.test(m)) return { kind: 'permission', error: 'Not permitted, or the record no longer exists.' };
  if (e.code === '23503') return { kind: 'notfound', error: 'The referenced record no longer exists.' };
  if (/use_resolve_incident/.test(m)) return { kind: 'validation', error: 'Incidents are resolved through verification, not by changing status.' };
  if (/use_reopen_incident/.test(m)) return { kind: 'validation', error: 'A resolved incident must be reopened with a reason.' };
  if (/evidence_required/.test(m)) return { kind: 'validation', error: 'Urgent and high-priority incidents need approved evidence first (an administrator can record a documented exception).' };
  if (/self_verification/.test(m)) return { kind: 'validation', error: 'The person who did the work cannot verify it.' };
  if (/reason_required/.test(m)) return { kind: 'validation', error: 'A reason is required.' };
  if (/audit_immutable/.test(m)) return { kind: 'permission', error: 'Audit records cannot be changed.' };
  if (/invalid_assignee/.test(m)) return { kind: 'validation', error: 'That user cannot be assigned work.' };
  if (/invalid_input/.test(m) || e.code === '22023' || e.code === '22007' || e.code === '22P02') return { kind: 'validation', error: 'The input was rejected as invalid.' };
  return { kind: 'database', error: 'The database rejected the change. Please retry; if it persists, contact an administrator.' };
}

async function run<T extends z.ZodTypeAny>(rpc: Rpc, schema: T, input: unknown, fn: string, args: (d: z.infer<T>) => Record<string, unknown>): Promise<Result> {
  const p = schema.safeParse(input);
  if (!p.success) return { ok: false, kind: 'validation', error: p.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') };
  const { data, error } = await rpc.rpc(fn, args(p.data));
  return error ? { ok: false, ...mapDbError(error) } : { ok: true, data };
}
export const changeStatus = (rpc: Rpc, i: unknown) => run(rpc, Schemas.status, i, 'set_incident_status', (d) => ({ p_incident: d.incidentId, p_status: d.status }));
export const assignIncident = (rpc: Rpc, i: unknown) => run(rpc, Schemas.assign, i, 'assign_incident', (d) => ({ p_incident: d.incidentId, p_assignee: d.assigneeId }));
export const addNote = (rpc: Rpc, i: unknown) => run(rpc, Schemas.note, i, 'add_incident_note', (d) => ({ p_incident: d.incidentId, p_content: d.content }));
export const createAction = (rpc: Rpc, i: unknown) => run(rpc, Schemas.action, i, 'create_incident_action', (d) => ({ p_incident: d.incidentId, p_title: d.title, p_description: d.description, p_department: d.department, p_assignee: d.assigneeId, p_priority: d.priority, p_due: d.dueDate }));
export const setActionStatus = (rpc: Rpc, i: unknown) => run(rpc, Schemas.actionStatus, i, 'set_action_status', (d) => ({ p_action: d.actionId, p_status: d.status }));
export const setPriority = (rpc: Rpc, i: unknown) => run(rpc, Schemas.priority, i, 'set_incident_priority', (d) => ({ p_incident: d.incidentId, p_priority: d.priority, p_reason: d.reason }));
export const requestVerification = (rpc: Rpc, i: unknown) => run(rpc, Schemas.verify, i, 'request_verification', (d) => ({ p_incident: d.incidentId, p_note: d.note }));
export const reviewEvidence = (rpc: Rpc, i: unknown) => run(rpc, Schemas.review, i, 'review_evidence', (d) => ({ p_evidence: d.evidenceId, p_decision: d.decision, p_reason: d.reason || null }));
export const resolveIncident = (rpc: Rpc, i: unknown) => run(rpc, Schemas.resolve, i, 'resolve_incident', (d) => ({ p_incident: d.incidentId, p_note: d.note, p_exception: d.exception || null }));
export const reopenIncident = (rpc: Rpc, i: unknown) => run(rpc, Schemas.reopen, i, 'reopen_incident', (d) => ({ p_incident: d.incidentId, p_reason: d.reason }));
export const acknowledgeNotification = (rpc: Rpc, i: unknown) => run(rpc, Schemas.ack, i, 'acknowledge_notification', (d) => ({ p_id: d.notificationId }));
export const registerEvidence = (rpc: Rpc, i: unknown) => run(rpc, Schemas.evidence, i, 'register_evidence', (d) => ({ p_incident: d.incidentId, p_action: d.actionId, p_kind: d.kind, p_description: d.description, p_path: d.path, p_file_name: d.fileName, p_mime: d.mime, p_size: d.size }));
export const reviewRecurrenceLink = (rpc: Rpc, i: unknown) => run(rpc, Schemas.reviewRecurrence, i, 'review_recurrence_link', (d) => ({ p_link_id: d.linkId, p_decision: d.decision, p_reopen_prior: d.reopenPrior, p_reason: d.reason || null }));
export const decideActionRecommendation = (rpc: Rpc, i: unknown) => run(rpc, Schemas.decideRecommendation, i, 'decide_action_recommendation', (d) => ({ p_recommendation_id: d.recommendationId, p_decision: d.decision, p_assignee: d.assigneeId, p_priority: d.priority ?? null, p_due_date: d.dueDate, p_note: d.note || null }));
export const generateOverdue = (rpc: Rpc) => rpc.rpc('generate_overdue_notifications');

export interface OverdueSyncSummary {
  ok: boolean;
  via: 'rpc' | 'admin';
  created: number;
  checkedActions: number;
  error?: string;
}

/**
 * Synchronizes idempotent overdue task notifications outside passive GET renders.
 * Prefers the authenticated SECURITY DEFINER RPC when an admin session is present;
 * falls back to admin table sync with identical `dedupe_key` scoping for headless `WORKER_SECRET` runs.
 */
export async function syncOverdueNotifications(
  admin: { from: (table: string) => any },
  userRpc?: Rpc | null,
  todayIso = new Date().toISOString().slice(0, 10),
): Promise<OverdueSyncSummary> {
  if (userRpc) {
    const { data, error } = await generateOverdue(userRpc);
    if (!error) {
      return { ok: true, via: 'rpc', created: Number(data ?? 0), checkedActions: 0 };
    }
  }

  try {
    const { data: overdueActions, error: actErr } = await admin
      .from('actions')
      .select('id,incident_id,title,due_date,assigned_to')
      .neq('status', 'resolved')
      .lt('due_date', todayIso)
      .not('incident_id', 'is', null);
    if (actErr) {
      return { ok: false, via: 'admin', created: 0, checkedActions: 0, error: actErr.message };
    }

    const actions = (overdueActions ?? []) as {
      id: string;
      incident_id: string;
      title: string;
      due_date: string;
      assigned_to: string | null;
    }[];
    if (actions.length === 0) {
      return { ok: true, via: 'admin', created: 0, checkedActions: 0 };
    }

    const incIds = [...new Set(actions.map((a) => a.incident_id))];
    const [{ data: incRows, error: incErr }, userRes] = await Promise.all([
      admin.from('incidents').select('id,store_id,region').in('id', incIds),
      admin.from('users').select('id,role,scope_region,store_id,account_status,is_active'),
    ]);
    if (incErr) {
      return { ok: false, via: 'admin', created: 0, checkedActions: actions.length, error: incErr.message };
    }

    let usersRows = userRes.data as any[] | null;
    if (userRes.error) {
      const legacy = await admin.from('users').select('id,role,scope_region,store_id');
      if (legacy.error) {
        return { ok: false, via: 'admin', created: 0, checkedActions: actions.length, error: legacy.error.message };
      }
      usersRows = legacy.data as any[] | null;
    }

    const activeUsers = (usersRows ?? []).filter(
      (u) => (!('account_status' in u) || u.account_status === 'approved') && (!('is_active' in u) || u.is_active !== false),
    );
    const incById = new Map<string, { id: string; store_id: string; region: string }>(
      ((incRows ?? []) as any[]).map((i) => [i.id, i]),
    );

    const rowsToInsert: Record<string, unknown>[] = [];
    for (const a of actions) {
      const inc = incById.get(a.incident_id);
      if (!inc) continue;
      const baseKey = `action:${a.id}:overdue:${a.due_date}`;
      for (const u of activeUsers) {
        const matches =
          u.role === 'admin' ||
          (u.role === 'manager' &&
            (!u.scope_region || u.scope_region === inc.region) &&
            (!u.store_id || u.store_id === inc.store_id)) ||
          (u.role === 'store_ops' && u.store_id === inc.store_id) ||
          (a.assigned_to !== null && u.id === a.assigned_to);
        if (!matches) continue;
        rowsToInsert.push({
          user_id: u.id,
          type: 'action_overdue',
          title: a.title,
          body: `Task was due ${a.due_date} and is not resolved.`,
          incident_id: a.incident_id,
          dedupe_key: `${baseKey}:${u.id}`,
          emergency: false,
          action_required: 'Follow up on the overdue task.',
        });
      }
    }

    let created = 0;
    for (let i = 0; i < rowsToInsert.length; i += 200) {
      const batch = rowsToInsert.slice(i, i + 200);
      const { data: inserted, error: insErr } = await admin
        .from('notifications')
        .upsert(batch, { onConflict: 'dedupe_key', ignoreDuplicates: true })
        .select('id');
      if (insErr) {
        return { ok: false, via: 'admin', created, checkedActions: actions.length, error: insErr.message };
      }
      created += (inserted ?? []).length;
    }

    return { ok: true, via: 'admin', created, checkedActions: actions.length };
  } catch (e) {
    return { ok: false, via: 'admin', created: 0, checkedActions: 0, error: (e as Error).message };
  }
}
