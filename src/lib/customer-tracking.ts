import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumnError, isSchemaFeatureMissing, markSchemaFeatureMissing } from './schema-probe';
import { categoryLabel } from './signals';

// 32-character unambiguous uppercase alphabet (256 % 32 === 0 -> uniform, zero modulo bias)
const TRACKING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const TRACKING_STRICT_RE = /^RVT-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;
const TRACKING_LOOSE_RE = /^RVT-[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const INVALID_TRACKING_MSG = 'Invalid tracking ID. Please check your ID and try again.';

export type CustomerStageKey =
  | 'received'
  | 'investigating'
  | 'assigned'
  | 'action_in_progress'
  | 'resolved'
  | 'closed';

export interface CustomerStageTimelineStep {
  key: 'submitted' | 'investigating' | 'assigned' | 'action_in_progress' | 'resolved';
  label: string;
  completed: boolean;
  current: boolean;
  timestamp: string | null;
}

export interface PublicTrackingMessage {
  id: string;
  senderRole: 'customer' | 'team';
  senderLabel: string;
  body: string;
  createdAt: string;
}

export interface PublicTrackingView {
  trackingCode: string;
  statusKey: CustomerStageKey;
  statusLabel: string;
  issueSummary: string;
  categoryLabel: string;
  storeName: string;
  city: string;
  submittedAt: string;
  lastUpdatedAt: string;
  assignedHandlerLabel: string;
  handlerTeamLabel: string;
  broadcastStatus?: string | null;
  timeline: CustomerStageTimelineStep[];
  messages: PublicTrackingMessage[];
}

export interface StaffTrackingMessage {
  id: string;
  tracking_code: string;
  sender_type: 'customer' | 'admin' | 'manager' | 'store_ops' | 'system';
  sender_label: string;
  body: string;
  visibility: 'public' | 'internal';
  read_by_staff_at: string | null;
  created_at: string;
}

export const CUSTOMER_STAGE_LABELS: Record<CustomerStageKey, string> = {
  received: 'Received',
  investigating: 'Investigating',
  assigned: 'Assigned / Being Handled',
  action_in_progress: 'Action in Progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

const TEAM_LABELS: Record<string, string> = {
  'Store Operations': 'Store Operations Team',
  'Supply Chain': 'Store Inventory & Supply Team',
  Merchandising: 'Store Merchandising Team',
  Digital: 'Digital & Billing Support Team',
  HR: 'Store People & Training Team',
  store_ops: 'Store Operations Team',
  inventory: 'Store Inventory Team',
  maintenance: 'Facilities & Equipment Team',
  billing: 'Billing & Checkout Support',
  customer_care: 'Customer Care Team',
  logistics: 'Supply Chain & Delivery Team',
};

const ROLE_PUBLIC_LABELS: Record<string, string> = {
  admin: 'Operations Admin',
  manager: 'Store Manager',
  store_ops: 'Store Specialist',
  analyst: 'Operations Analyst',
};

export function normalizeTrackingCode(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function isValidTrackingCode(raw: string | null | undefined, strict = false): boolean {
  const norm = normalizeTrackingCode(raw);
  return strict ? TRACKING_STRICT_RE.test(norm) : TRACKING_LOOSE_RE.test(norm);
}

/** Cryptographically random non-sequential tracking code (40-bit entropy, zero PII). */
export function generateTrackingCode(): string {
  const bytes = randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i += 1) {
    part1 += TRACKING_ALPHABET[bytes[i] & 31];
    part2 += TRACKING_ALPHABET[bytes[i + 4] & 31];
  }
  return `RVT-${part1}-${part2}`;
}

export async function allocateUniqueTrackingCode(admin: SupabaseClient): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateTrackingCode();
    if (isSchemaFeatureMissing('tracking.columns')) return candidate;
    const [fbCheck, csCheck] = await Promise.all([
      admin.from('feedback').select('id').eq('tracking_code', candidate).limit(1).maybeSingle(),
      admin.from('customer_submissions').select('id').eq('tracking_code', candidate).limit(1).maybeSingle(),
    ]);
    if (isMissingColumnError(fbCheck.error) || isMissingColumnError(csCheck.error)) {
      markSchemaFeatureMissing('tracking.columns');
      return candidate;
    }
    if (!fbCheck.data && !csCheck.data) {
      return candidate;
    }
  }
  return generateTrackingCode();
}

export function formatDepartmentTeamLabel(department?: string | null): string {
  if (!department) return 'Store Support Team';
  return TEAM_LABELS[department] ?? 'Store Support Team';
}

export function sanitizePublicHandlerName(rawName: string | null | undefined): string {
  const cleaned = String(rawName ?? '')
    .replace(/[^\p{L}\p{N}\s.'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const first = cleaned.split(' ')[0] ?? cleaned;
  return first.slice(0, 32);
}

export function formatPublicHandlerDisplay(opts: {
  department?: string | null;
  handlerName?: string | null;
  handlerRole?: string | null;
  hasAssignedHandler: boolean;
  publicHandlerNames?: boolean;
}): { assignedHandlerLabel: string; handlerTeamLabel: string } {
  const handlerTeamLabel = formatDepartmentTeamLabel(opts.department);
  if (!opts.hasAssignedHandler) {
    return {
      assignedHandlerLabel: 'Pending Team Assignment',
      handlerTeamLabel,
    };
  }
  if (opts.publicHandlerNames && opts.handlerName) {
    const safeName = sanitizePublicHandlerName(opts.handlerName);
    const roleLabel = (opts.handlerRole && ROLE_PUBLIC_LABELS[opts.handlerRole]) || 'Assigned Handler';
    if (safeName) {
      return {
        assignedHandlerLabel: `${safeName} · ${roleLabel} (${handlerTeamLabel})`,
        handlerTeamLabel,
      };
    }
  }
  return {
    assignedHandlerLabel: handlerTeamLabel,
    handlerTeamLabel,
  };
}

export function mapToCustomerStage(input: {
  incidentStatus?: string | null;
  verificationStatus?: string | null;
  hasOwner: boolean;
  actionStatuses?: (string | null | undefined)[];
  resolvedAt?: string | null;
}): { key: CustomerStageKey; label: string } {
  const status = input.incidentStatus ?? null;
  const actions = (input.actionStatuses ?? []).filter(Boolean) as string[];
  const hasActionInProgress = actions.some((s) => s === 'in_progress' || s === 'escalated' || s === 'resolved');
  const hasAssignedAction = actions.length > 0;

  if (status === 'dismissed') {
    return { key: 'closed', label: CUSTOMER_STAGE_LABELS.closed };
  }
  if (status === 'resolved') {
    const resolvedAgeMs = input.resolvedAt ? Date.now() - new Date(input.resolvedAt).getTime() : 0;
    const isClosed =
      input.verificationStatus === 'approved' ||
      (actions.length > 0 && actions.every((s) => s === 'resolved')) ||
      resolvedAgeMs > 48 * 3600_000;
    return isClosed
      ? { key: 'closed', label: CUSTOMER_STAGE_LABELS.closed }
      : { key: 'resolved', label: CUSTOMER_STAGE_LABELS.resolved };
  }
  if (status === 'escalated' || hasActionInProgress) {
    return { key: 'action_in_progress', label: CUSTOMER_STAGE_LABELS.action_in_progress };
  }
  if (input.hasOwner || hasAssignedAction) {
    return { key: 'assigned', label: CUSTOMER_STAGE_LABELS.assigned };
  }
  if (status === 'acknowledged' || status === 'investigating') {
    return { key: 'investigating', label: CUSTOMER_STAGE_LABELS.investigating };
  }
  return { key: 'received', label: CUSTOMER_STAGE_LABELS.received };
}

export function buildCustomerTimeline(opts: {
  stageKey: CustomerStageKey;
  submittedAt: string;
  investigatedAt?: string | null;
  assignedAt?: string | null;
  actionUpdatedAt?: string | null;
  resolvedAt?: string | null;
}): CustomerStageTimelineStep[] {
  const rank: Record<CustomerStageKey, number> = {
    received: 0,
    investigating: 1,
    assigned: 2,
    action_in_progress: 3,
    resolved: 4,
    closed: 4,
  };
  const activeRank = rank[opts.stageKey];
  return [
    {
      key: 'submitted',
      label: 'Feedback Submitted',
      completed: true,
      current: activeRank === 0,
      timestamp: opts.submittedAt,
    },
    {
      key: 'investigating',
      label: 'Investigation Started',
      completed: activeRank >= 1,
      current: activeRank === 1,
      timestamp: activeRank >= 1 ? opts.investigatedAt ?? null : null,
    },
    {
      key: 'assigned',
      label: 'Assigned to Responsible Team',
      completed: activeRank >= 2,
      current: activeRank === 2,
      timestamp: activeRank >= 2 ? opts.assignedAt ?? null : null,
    },
    {
      key: 'action_in_progress',
      label: 'Action in Progress',
      completed: activeRank >= 3,
      current: activeRank === 3,
      timestamp: activeRank >= 3 ? opts.actionUpdatedAt ?? null : null,
    },
    {
      key: 'resolved',
      label: opts.stageKey === 'closed' ? 'Resolved & Closed' : 'Resolved',
      completed: activeRank >= 4,
      current: activeRank >= 4,
      timestamp: activeRank >= 4 ? opts.resolvedAt ?? null : null,
    },
  ];
}

export function sanitizeCustomerMessageText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim();
}

export function summarizeIssueForPublic(text: string | null | undefined, catLabel: string): string {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\b(?:\+?\d[\d\s-]{7,15}\d|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/gi, '[redacted]')
    .trim();
  if (!clean) return `${catLabel} feedback logged with the store team.`;
  return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean;
}

interface ResolvedTrackingContext {
  trackingCode: string;
  feedbackId: string | null;
  submissionId: string | null;
  incidentId: string | null;
  companyId: string | null;
  storeId: string | null;
  storeName: string;
  city: string;
  category: string | null;
  department: string | null;
  originalText: string | null;
  submittedAt: string;
  incidentStatus: string | null;
  verificationStatus: string | null;
  ownerId: string | null;
  incidentCreatedAt: string | null;
  incidentLastObservedAt: string | null;
  incidentResolvedAt: string | null;
  customerBroadcastMessage: string | null;
  publicHandlerNames: boolean;
}

async function resolveTrackingContext(
  admin: SupabaseClient,
  rawCode: string,
): Promise<{ found: true; ctx: ResolvedTrackingContext } | { found: false; schemaMissing?: boolean }> {
  const code = normalizeTrackingCode(rawCode);
  if (!isValidTrackingCode(code)) {
    return { found: false };
  }

  // 1) Look up both customer_submissions and feedback by tracking_code in parallel
  const [csRes, fbRes] = await Promise.all([
    admin
      .from('customer_submissions')
      .select('id,tracking_code,feedback_id,store_id,city,original_text,optional_category,created_at,stores(id,company_id,store_name,city,region)')
      .eq('tracking_code', code)
      .limit(1)
      .maybeSingle(),
    admin
      .from('feedback')
      .select('id,tracking_code,store_id,company_id,original_text,category,department,timestamp,created_at,stores!feedback_store_id_fkey(id,company_id,store_name,city,region)')
      .eq('tracking_code', code)
      .limit(1)
      .maybeSingle(),
  ]);

  if (isMissingColumnError(csRes.error) || isMissingColumnError(fbRes.error)) {
    return { found: false, schemaMissing: true };
  }

  const cs = csRes.data as Record<string, any> | null;
  let fb = fbRes.data as Record<string, any> | null;

  if (!cs && !fb) {
    return { found: false };
  }

  // If only customer_submission matched and points to feedback_id, load feedback row
  if (!fb && cs?.feedback_id) {
    const fbById = await admin
      .from('feedback')
      .select('id,tracking_code,store_id,company_id,original_text,category,department,timestamp,created_at,stores!feedback_store_id_fkey(id,company_id,store_name,city,region)')
      .eq('id', cs.feedback_id)
      .maybeSingle();
    fb = (fbById.data as Record<string, any> | null) ?? null;
  }

  // Also resolve submission row if only feedback matched
  let submissionId: string | null = cs?.id ?? null;
  if (!submissionId && fb?.id) {
    const csByFb = await admin
      .from('customer_submissions')
      .select('id')
      .eq('feedback_id', fb.id)
      .limit(1)
      .maybeSingle();
    submissionId = (csByFb.data as { id?: string } | null)?.id ?? null;
  }

  const feedbackId: string | null = fb?.id ?? cs?.feedback_id ?? null;
  const storeRel = (fb?.stores ?? cs?.stores ?? null) as Record<string, any> | null;
  const storeId: string | null = fb?.store_id ?? cs?.store_id ?? storeRel?.id ?? null;
  const companyId: string | null = fb?.company_id ?? storeRel?.company_id ?? null;

  // Check linked incident via incident_feedback
  let incident: Record<string, any> | null = null;
  if (feedbackId) {
    const linkRes = await admin
      .from('incident_feedback')
      .select('incident_id')
      .eq('feedback_id', feedbackId)
      .limit(1)
      .maybeSingle();
    const incId = (linkRes.data as { incident_id?: string } | null)?.incident_id ?? null;
    if (incId) {
      let incRes = await admin
        .from('incidents')
        .select('id,status,category,department,assigned_to,verification_status,first_detected_at,last_observed_at,resolved_at,created_at,customer_broadcast_message')
        .eq('id', incId)
        .maybeSingle();
      if (incRes.error && isMissingColumnError(incRes.error)) {
        incRes = await admin
          .from('incidents')
          .select('id,status,category,department,assigned_to,verification_status,first_detected_at,last_observed_at,resolved_at,created_at')
          .eq('id', incId)
          .maybeSingle();
      }
      incident = (incRes.data as Record<string, any> | null) ?? null;
    }
  }

  let publicHandlerNames = false;
  if (companyId) {
    const compRes = await admin
      .from('companies')
      .select('public_handler_names')
      .eq('id', companyId)
      .maybeSingle();
    if (!compRes.error && compRes.data) {
      publicHandlerNames = Boolean((compRes.data as { public_handler_names?: boolean }).public_handler_names);
    }
  }

  return {
    found: true,
    ctx: {
      trackingCode: code,
      feedbackId,
      submissionId,
      incidentId: incident?.id ?? null,
      companyId,
      storeId,
      storeName: String(storeRel?.store_name ?? 'RIVET Store'),
      city: String(storeRel?.city ?? cs?.city ?? ''),
      category: (incident?.category ?? fb?.category ?? cs?.optional_category ?? null) as string | null,
      department: (incident?.department ?? fb?.department ?? null) as string | null,
      originalText: (fb?.original_text ?? cs?.original_text ?? null) as string | null,
      submittedAt: String(cs?.created_at ?? fb?.timestamp ?? fb?.created_at ?? new Date().toISOString()),
      incidentStatus: (incident?.status ?? null) as string | null,
      verificationStatus: (incident?.verification_status ?? null) as string | null,
      ownerId: (incident?.assigned_to ?? null) as string | null,
      incidentCreatedAt: (incident?.first_detected_at ?? incident?.created_at ?? null) as string | null,
      incidentLastObservedAt: (incident?.last_observed_at ?? null) as string | null,
      incidentResolvedAt: (incident?.resolved_at ?? null) as string | null,
      customerBroadcastMessage: (incident?.customer_broadcast_message ?? null) as string | null,
      publicHandlerNames,
    },
  };
}

export async function lookupPublicTrackingByCode(
  admin: SupabaseClient,
  rawCode: string,
): Promise<{ ok: true; tracking: PublicTrackingView } | { ok: false; error: string; status: number }> {
  const res = await resolveTrackingContext(admin, rawCode);
  if (!res.found) {
    if (res.schemaMissing) {
      return { ok: false, error: 'Customer tracking database columns are not initialized on this project yet.', status: 503 };
    }
    return { ok: false, error: INVALID_TRACKING_MSG, status: 404 };
  }
  const { ctx } = res;

  // Fetch actions, optional handler display name/role (only if public_handler_names is enabled), and ONLY visibility='public' messages
  const [actionsRes, msgsRes, ownerRes] = await Promise.all([
    ctx.incidentId
      ? admin
          .from('actions')
          .select('status,assigned_to,created_at,updated_at')
          .eq('incident_id', ctx.incidentId)
          .order('created_at', { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] as any[], error: null }),
    admin
      .from('customer_messages')
      .select('id,sender_type,sender_label,body,created_at')
      .eq('tracking_code', ctx.trackingCode)
      .eq('visibility', 'public')
      .order('created_at', { ascending: true })
      .limit(100),
    ctx.publicHandlerNames && ctx.ownerId
      ? admin.from('users').select('name,role').eq('id', ctx.ownerId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const actions = (actionsRes.data ?? []) as { status: string; assigned_to?: string | null; created_at?: string; updated_at?: string }[];
  const assignedActionOwner = actions.find((a) => Boolean(a.assigned_to))?.assigned_to ?? null;
  const effectiveOwnerId = ctx.ownerId ?? assignedActionOwner;

  // Resolve action assignee display name if needed and incident.owner_id was null
  let handlerInfo: { name?: string | null; role?: string | null } | null = (ownerRes.data as any) ?? null;
  if (ctx.publicHandlerNames && !handlerInfo && effectiveOwnerId) {
    const aOwnerRes = await admin.from('users').select('name,role').eq('id', effectiveOwnerId).maybeSingle();
    handlerInfo = (aOwnerRes.data as any) ?? null;
  }

  const stage = mapToCustomerStage({
    incidentStatus: ctx.incidentStatus,
    verificationStatus: ctx.verificationStatus,
    hasOwner: Boolean(effectiveOwnerId),
    actionStatuses: actions.map((a) => a.status),
    resolvedAt: ctx.incidentResolvedAt,
  });

  const handlerDisplay = formatPublicHandlerDisplay({
    department: ctx.department,
    handlerName: handlerInfo?.name,
    handlerRole: handlerInfo?.role,
    hasAssignedHandler: Boolean(effectiveOwnerId),
    publicHandlerNames: ctx.publicHandlerNames,
  });

  const catText = ctx.category ? categoryLabel(ctx.category as any) : 'General Store Feedback';
  const timeline = buildCustomerTimeline({
    stageKey: stage.key,
    submittedAt: ctx.submittedAt,
    investigatedAt: ctx.incidentCreatedAt ?? ctx.submittedAt,
    assignedAt: actions[0]?.created_at ?? ctx.incidentLastObservedAt ?? null,
    actionUpdatedAt: actions[0]?.updated_at ?? ctx.incidentLastObservedAt ?? null,
    resolvedAt: ctx.incidentResolvedAt,
  });

  const rawMsgs = (msgsRes.error ? [] : msgsRes.data ?? []) as {
    id: string;
    sender_type: string;
    sender_label: string;
    body: string;
    created_at: string;
  }[];

  const messages: PublicTrackingMessage[] = rawMsgs.map((m) => ({
    id: m.id,
    senderRole: m.sender_type === 'customer' ? 'customer' : 'team',
    senderLabel: m.sender_type === 'customer' ? 'You' : sanitizePublicHandlerName(m.sender_label) ? m.sender_label : handlerDisplay.handlerTeamLabel,
    body: m.body,
    createdAt: m.created_at,
  }));

  const latestMsgAt = messages.length > 0 ? messages[messages.length - 1].createdAt : null;
  const lastUpdatedAt = [ctx.incidentResolvedAt, actions[0]?.updated_at, ctx.incidentLastObservedAt, latestMsgAt, ctx.submittedAt]
    .filter(Boolean)
    .sort()
    .pop() as string;

  return {
    ok: true,
    tracking: {
      trackingCode: ctx.trackingCode,
      statusKey: stage.key,
      statusLabel: stage.label,
      issueSummary: summarizeIssueForPublic(ctx.originalText, catText),
      categoryLabel: catText,
      storeName: ctx.storeName,
      city: ctx.city,
      submittedAt: ctx.submittedAt,
      lastUpdatedAt,
      assignedHandlerLabel: handlerDisplay.assignedHandlerLabel,
      handlerTeamLabel: handlerDisplay.handlerTeamLabel,
      broadcastStatus: ctx.customerBroadcastMessage,
      timeline,
      messages,
    },
  };
}

export async function postCustomerTrackingQuery(
  admin: SupabaseClient,
  rawCode: string,
  rawBody: string,
): Promise<{ ok: true; tracking: PublicTrackingView } | { ok: false; error: string; status: number }> {
  const cleanBody = sanitizeCustomerMessageText(rawBody);
  if (cleanBody.length < 2 || cleanBody.length > 1000) {
    return { ok: false, error: 'Message must be between 2 and 1,000 characters.', status: 400 };
  }

  const res = await resolveTrackingContext(admin, rawCode);
  if (!res.found) {
    if (res.schemaMissing) {
      return { ok: false, error: 'Customer tracking tables are not initialized on this project yet.', status: 503 };
    }
    return { ok: false, error: INVALID_TRACKING_MSG, status: 404 };
  }
  const { ctx } = res;

  // Insert strictly as public customer message attached cleanly to the existing record (never duplicates incidents or owners)
  const { data: msgRow, error: insErr } = await admin
    .from('customer_messages')
    .insert({
      tracking_code: ctx.trackingCode,
      feedback_id: ctx.feedbackId,
      submission_id: ctx.submissionId,
      incident_id: ctx.incidentId,
      company_id: ctx.companyId,
      store_id: ctx.storeId,
      sender_type: 'customer',
      sender_label: 'Customer',
      body: cleanBody,
      visibility: 'public',
    })
    .select('id')
    .single();

  if (insErr || !msgRow) {
    if (isMissingColumnError(insErr)) {
      return { ok: false, error: 'Customer messaging table is not initialized yet.', status: 503 };
    }
    return { ok: false, error: 'Could not save your message right now. Please retry.', status: 500 };
  }

  // Notify responsible owner + scoped store manager + company admin without creating duplicate incidents/owners
  try {
    const targetIds = new Set<string>();
    if (ctx.ownerId) targetIds.add(ctx.ownerId);

    let staffQ = admin
      .from('users')
      .select('id,role,company_id,store_id,is_active,account_status,account_type')
      .in('role', ['admin', 'manager'])
      .eq('account_type', 'staff')
      .eq('account_status', 'approved')
      .eq('is_active', true);

    if (ctx.companyId) {
      staffQ = staffQ.eq('company_id', ctx.companyId);
    }

    const { data: staffRows } = await staffQ;
    for (const u of (staffRows ?? []) as { id: string; role: string; store_id?: string | null }[]) {
      if (u.role === 'admin' || (u.role === 'manager' && (!u.store_id || u.store_id === ctx.storeId))) {
        targetIds.add(u.id);
      }
    }

    if (targetIds.size > 0) {
      const excerpt = cleanBody.slice(0, 140);
      const noticeRows = [...targetIds].slice(0, 20).map((uid) => ({
        user_id: uid,
        company_id: ctx.companyId,
        incident_id: ctx.incidentId,
        type: 'customer_message',
        title: `Customer query received for tracking ID ${ctx.trackingCode}`,
        body: `${ctx.storeName}${ctx.city ? ` (${ctx.city})` : ''}: "${excerpt}"`,
        emergency: false,
        action_required: ctx.incidentId ? 'Reply via Customer Communication on the incident page' : 'Review customer follow-up',
        dedupe_key: `cust-msg:${(msgRow as { id: string }).id}:${uid}`,
        metadata: {
          tracking_code: ctx.trackingCode,
          incident_id: ctx.incidentId,
          store_id: ctx.storeId,
          message_id: (msgRow as { id: string }).id,
        },
      }));
      const insNotice = await admin.from('notifications').insert(noticeRows);
      if (insNotice.error) {
        // Safe fallback if notification type constraint or extra columns have not been migrated yet
        const slimRows = noticeRows.map((r) => ({
          user_id: r.user_id,
          type: 'manager_comment',
          title: r.title,
          body: r.body,
          incident_id: r.incident_id,
          dedupe_key: r.dedupe_key,
        }));
        await admin.from('notifications').insert(slimRows);
      }
    }
  } catch {
    /* non-fatal notification failure must never discard saved customer message */
  }

  return lookupPublicTrackingByCode(admin, ctx.trackingCode);
}
