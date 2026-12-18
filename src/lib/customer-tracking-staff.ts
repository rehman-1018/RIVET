import type { SupabaseClient } from '@supabase/supabase-js';
import {
  allocateUniqueTrackingCode,
  formatDepartmentTeamLabel,
  isValidTrackingCode,
  normalizeTrackingCode,
  sanitizeCustomerMessageText,
  sanitizePublicHandlerName,
  type StaffTrackingMessage,
} from './customer-tracking';
import { isMissingColumnError } from './schema-probe';

const ROLE_PUBLIC_LABELS: Record<string, string> = {
  admin: 'Operations Admin',
  manager: 'Store Manager',
  store_ops: 'Store Specialist',
};

export interface IncidentTrackingThreadData {
  primaryTrackingCode: string | null;
  trackingCodes: string[];
  publicHandlerNames: boolean;
  unreadCustomerQueries: number;
  messages: StaffTrackingMessage[];
  schemaReady: boolean;
}

export async function loadIncidentTrackingThread(
  admin: SupabaseClient,
  opts: {
    incidentId: string;
    companyId?: string | null;
    storeId?: string | null;
    ensureCode?: boolean;
  },
): Promise<IncidentTrackingThreadData> {
  const linkRes = await admin
    .from('incident_feedback')
    .select('feedback_id')
    .eq('incident_id', opts.incidentId)
    .limit(50);
  const fbIds = ((linkRes.data ?? []) as { feedback_id: string }[]).map((r) => r.feedback_id);

  let effectiveCompanyId = opts.companyId ?? null;
  if (!effectiveCompanyId && opts.storeId) {
    const stRes = await admin.from('stores').select('company_id').eq('id', opts.storeId).maybeSingle();
    effectiveCompanyId = (stRes.data as { company_id?: string | null } | null)?.company_id ?? null;
  }

  let primaryCode: string | null = null;
  const codeSet = new Set<string>();
  let schemaReady = true;

  if (fbIds.length > 0) {
    const [fbRes, csRes] = await Promise.all([
      admin.from('feedback').select('id,tracking_code').in('id', fbIds),
      admin.from('customer_submissions').select('id,feedback_id,tracking_code').in('feedback_id', fbIds),
    ]);
    if (isMissingColumnError(fbRes.error) || isMissingColumnError(csRes.error)) {
      schemaReady = false;
    } else {
      for (const r of (csRes.data ?? []) as { tracking_code?: string | null }[]) {
        if (r.tracking_code && isValidTrackingCode(r.tracking_code)) codeSet.add(r.tracking_code);
      }
      for (const r of (fbRes.data ?? []) as { tracking_code?: string | null }[]) {
        if (r.tracking_code && isValidTrackingCode(r.tracking_code)) codeSet.add(r.tracking_code);
      }
      if (codeSet.size === 0 && opts.ensureCode !== false) {
        const allocated = await allocateUniqueTrackingCode(admin);
        const upd = await admin.from('feedback').update({ tracking_code: allocated }).eq('id', fbIds[0]);
        if (!upd.error) {
          codeSet.add(allocated);
          await admin.from('customer_submissions').update({ tracking_code: allocated }).eq('feedback_id', fbIds[0]).is('tracking_code', null);
        } else if (isMissingColumnError(upd.error)) {
          schemaReady = false;
        }
      }
    }
  }

  const trackingCodes = [...codeSet];
  primaryCode = trackingCodes[0] ?? null;

  let publicHandlerNames = false;
  if (effectiveCompanyId) {
    const compRes = await admin.from('companies').select('public_handler_names').eq('id', effectiveCompanyId).maybeSingle();
    if (!compRes.error && compRes.data) {
      publicHandlerNames = Boolean((compRes.data as { public_handler_names?: boolean }).public_handler_names);
    }
  }

  if (!schemaReady) {
    return {
      primaryTrackingCode: null,
      trackingCodes: [],
      publicHandlerNames: false,
      unreadCustomerQueries: 0,
      messages: [],
      schemaReady: false,
    };
  }

  let messages: StaffTrackingMessage[] = [];
  if (trackingCodes.length > 0) {
    const msgRes = await admin
      .from('customer_messages')
      .select('id,tracking_code,sender_type,sender_label,body,visibility,read_by_staff_at,created_at')
      .in('tracking_code', trackingCodes)
      .order('created_at', { ascending: true })
      .limit(200);
    if (msgRes.error && isMissingColumnError(msgRes.error)) {
      schemaReady = false;
    } else if (!msgRes.error) {
      messages = (msgRes.data ?? []) as StaffTrackingMessage[];
    }
  }

  const unreadCustomerQueries = messages.filter(
    (m) => m.visibility === 'public' && m.sender_type === 'customer' && !m.read_by_staff_at,
  ).length;

  return {
    primaryTrackingCode: primaryCode,
    trackingCodes,
    publicHandlerNames,
    unreadCustomerQueries,
    messages,
    schemaReady,
  };
}

export async function postStaffTrackingMessage(
  sb: SupabaseClient,
  admin: SupabaseClient,
  user: { id: string; name: string; role: string; company_id?: string | null },
  input: {
    incidentId: string;
    trackingCode?: string | null;
    visibility: 'public' | 'internal';
    body: string;
  },
): Promise<
  | { ok: true; message: StaffTrackingMessage; trackingCode: string }
  | { ok: false; error: string; status: number }
> {
  if (!['admin', 'manager', 'store_ops'].includes(user.role)) {
    return { ok: false, error: 'Only authorized staff can reply to customer tracking threads.', status: 403 };
  }

  const cleanBody = sanitizeCustomerMessageText(input.body);
  if (cleanBody.length < 2 || cleanBody.length > 2000) {
    return { ok: false, error: 'Message must be between 2 and 2,000 characters.', status: 400 };
  }

  // Enforce strict caller RLS on incident visibility (company & store isolation)
  const { data: incRow, error: incErr } = await sb
    .from('incidents')
    .select('id,store_id,department')
    .eq('id', input.incidentId)
    .maybeSingle();

  if (incErr || !incRow) {
    return { ok: false, error: 'Incident not found or outside your company/store scope.', status: 403 };
  }
  const inc = incRow as { id: string; store_id: string; department: string };
  const storeRes = await admin.from('stores').select('company_id').eq('id', inc.store_id).maybeSingle();
  const incCompanyId = (storeRes.data as { company_id?: string | null } | null)?.company_id ?? user.company_id ?? null;

  const thread = await loadIncidentTrackingThread(admin, {
    incidentId: inc.id,
    companyId: incCompanyId,
    storeId: inc.store_id,
    ensureCode: true,
  });

  if (!thread.schemaReady) {
    return { ok: false, error: 'Customer tracking migration is not applied yet.', status: 503 };
  }

  const requestedCode = input.trackingCode ? normalizeTrackingCode(input.trackingCode) : null;
  const targetCode =
    requestedCode && thread.trackingCodes.includes(requestedCode)
      ? requestedCode
      : thread.primaryTrackingCode;

  if (!targetCode || !isValidTrackingCode(targetCode)) {
    return { ok: false, error: 'No tracking ID is linked to this incident yet.', status: 400 };
  }

  const [fbMatch, csMatch] = await Promise.all([
    admin.from('feedback').select('id').eq('tracking_code', targetCode).limit(1).maybeSingle(),
    admin.from('customer_submissions').select('id').eq('tracking_code', targetCode).limit(1).maybeSingle(),
  ]);

  const rolePublic = ROLE_PUBLIC_LABELS[user.role] ?? 'Store Support';
  const teamLabel = formatDepartmentTeamLabel(inc.department);
  const safeFirst = sanitizePublicHandlerName(user.name);
  const senderLabel =
    input.visibility === 'internal'
      ? `${user.name.slice(0, 60)} (${rolePublic} · Internal)`
      : thread.publicHandlerNames && safeFirst
        ? `${safeFirst} · ${rolePublic}`
        : teamLabel;

  const senderType =
    user.role === 'admin' || user.role === 'manager' || user.role === 'store_ops' ? user.role : 'manager';

  const { data: created, error: insErr } = await admin
    .from('customer_messages')
    .insert({
      tracking_code: targetCode,
      feedback_id: (fbMatch.data as { id?: string } | null)?.id ?? null,
      submission_id: (csMatch.data as { id?: string } | null)?.id ?? null,
      incident_id: inc.id,
      company_id: incCompanyId,
      store_id: inc.store_id,
      sender_type: senderType,
      sender_user_id: user.id,
      sender_label: senderLabel,
      body: cleanBody,
      visibility: input.visibility,
      read_by_staff_at: new Date().toISOString(),
    })
    .select('id,tracking_code,sender_type,sender_label,body,visibility,read_by_staff_at,created_at')
    .single();

  if (insErr || !created) {
    return { ok: false, error: 'Failed to send reply.', status: 500 };
  }

  // Mark customer queries on this tracking code as read cleanly
  await admin
    .from('customer_messages')
    .update({ read_by_staff_at: new Date().toISOString() })
    .eq('tracking_code', targetCode)
    .eq('sender_type', 'customer')
    .is('read_by_staff_at', null);

  return {
    ok: true,
    trackingCode: targetCode,
    message: created as StaffTrackingMessage,
  };
}
