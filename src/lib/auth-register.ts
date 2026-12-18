import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { checkRateLimit } from './rate-limit';
import { UserSchemas, mapAdminDbError, isSchemaMissingError, SCHEMA_NOT_MIGRATED_MESSAGE } from './users';
import { hashInvitationToken, inspectInvitationToken } from './invitations';
import { appBaseUrl } from './env';
import { processEmailOutbox } from './email-outbox';

export interface RegisterResult {
  ok: boolean;
  message?: string;
  error?: string;
  requestId?: string;
  status?: 'pending' | 'approved';
  companyCode?: string;
  companyName?: string;
  emailVerificationRequired?: boolean;
  emailAlertsDispatched?: boolean;
  smtpWarning?: string;
  code?: 'schema_not_migrated' | 'partial_failure';
}

export const REGISTER_SUCCESS_MESSAGE =
  'Your account request has been submitted successfully. Check your email inbox to verify your email address. Your access is also pending approval from an administrator or manager.';

export const COMPANY_ADMIN_SUCCESS_MESSAGE =
  'Your company workspace has been created. Check your email inbox to verify your email address before signing into your Company Command Center.';

export const INVITE_ACCEPT_SUCCESS_MESSAGE =
  'Your invitation has been accepted with your assigned role and store. Check your email inbox to verify your email address before signing in.';

type RegisterAdmin = Pick<SupabaseClient, 'auth' | 'rpc' | 'from'>;

export interface SignUpOutcome {
  user: { id: string; email_confirmed_at?: string | null; identities?: unknown[] } | null;
  session?: unknown | null;
  error: { message: string; status?: number } | null;
}

export interface RegisterDeps {
  signUp?: (args: {
    email: string;
    password: string;
    emailRedirectTo: string;
    metadata: Record<string, unknown>;
  }) => Promise<SignUpOutcome>;
  verifyPassword?: (email: string, password: string) => Promise<boolean>;
  flushOutbox?: () => Promise<{ configured: boolean; sent: number; deferred: number; failed: number }>;
  baseUrl?: string;
}

function normalizeCompanyCode(companyCode: string | null | undefined, companyName: string): string {
  const raw = (companyCode && companyCode.trim()) || companyName;
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  if (cleaned.length >= 3) return cleaned;
  return `CO-${cleaned || 'RIVET'}`.slice(0, 24);
}

async function defaultSignUp(args: {
  email: string;
  password: string;
  emailRedirectTo: string;
  metadata: Record<string, unknown>;
}): Promise<SignUpOutcome> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) {
    return { user: null, error: { message: 'Supabase public credentials are missing.' } };
  }
  const c = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signUp({
    email: args.email,
    password: args.password,
    options: {
      emailRedirectTo: args.emailRedirectTo,
      data: args.metadata,
    },
  });
  return {
    user: data?.user as SignUpOutcome['user'],
    session: data?.session ?? null,
    error: error ? { message: error.message, status: error.status } : null,
  };
}

async function defaultVerifyPassword(email: string, password: string): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return false;
  const c = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (data?.session) await c.auth.signOut().catch(() => {});
  return !error && !!data?.user;
}

/**
 * Staff self-service registration & invitation onboarding:
 *   - Mode 1 (`invitationToken`): verifies single-use expiring invite, links account strictly to invite company/store/role.
 *   - Mode 2 (`requestedRole === 'admin'` + `companyMode === 'create_company'`): provisions brand-new isolated company + founder admin (still gated by email verification).
 *   - Mode 3 (Store Manager / Worker / Analyst joining an existing company): validates store-company pairing and submits scoped `registration_requests`.
 */
export async function registerUserAccount(
  admin: RegisterAdmin,
  input: unknown,
  rateKey: string,
  deps: RegisterDeps = {},
): Promise<RegisterResult> {
  const rl = checkRateLimit(`register:${rateKey}`, { limit: 8, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return { ok: false, error: `Too many registration attempts. Please try again in ${rl.retryAfterSec}s.` };
  }

  const parsed = UserSchemas.register.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(' ') };
  }
  const d = parsed.data;

  // Preflight check before creating any Auth identity
  const probe = await admin.from('registration_requests').select('id', { count: 'exact', head: true });
  if (probe.error) {
    if (isSchemaMissingError(probe.error)) {
      console.error('[register] registration_requests table missing: apply Stage 8/9/11 migrations to this Supabase project.');
      return { ok: false, code: 'schema_not_migrated', error: SCHEMA_NOT_MIGRATED_MESSAGE };
    }
    console.error('[register] preflight failed:', probe.error.code, probe.error.message);
    return { ok: false, error: 'The registration service could not reach the database. Please retry shortly.' };
  }

  // Validate invitation OR company/store preconditions before Auth signUp
  if (d.invitationToken) {
    const check = await inspectInvitationToken(admin, d.invitationToken);
    if (!check.ok || !check.invitation) {
      return { ok: false, error: check.error ?? 'Invalid invitation link.' };
    }
    if (check.invitation.invited_email && check.invitation.invited_email !== d.email) {
      return {
        ok: false,
        error: `This invitation was issued for ${check.invitation.invited_email}. Register with that exact email address.`,
      };
    }
  } else if (d.requestedRole === 'admin' && d.companyMode === 'create_company') {
    const code = normalizeCompanyCode(d.companyCode, d.companyName ?? '');
    const existingComp = await admin.from('companies').select('id').eq('company_code', code).maybeSingle();
    if (!existingComp.error && existingComp.data) {
      return {
        ok: false,
        error: `Company code "${code}" is already registered. Choose another code or request an invitation from your Company Admin.`,
      };
    }
  } else if (d.companyId && d.requestedStoreId) {
    const st = await admin.from('stores').select('id,company_id').eq('id', d.requestedStoreId).maybeSingle();
    if (st.error || !st.data) {
      return { ok: false, error: 'Selected store was not found.' };
    }
    if ((st.data as { company_id?: string }).company_id && (st.data as { company_id?: string }).company_id !== d.companyId) {
      return { ok: false, error: 'The selected store does not belong to the chosen company.' };
    }
  }

  const companyCode =
    d.requestedRole === 'admin' && d.companyMode === 'create_company'
      ? normalizeCompanyCode(d.companyCode, d.companyName ?? '')
      : undefined;

  const submit = (userId: string) => {
    if (d.invitationToken) {
      return admin.rpc('accept_invitation', {
        p_user_id: userId,
        p_token_hash: hashInvitationToken(d.invitationToken),
        p_full_name: d.fullName,
        p_email: d.email,
        p_phone: d.phone ?? null,
      });
    }
    if (d.requestedRole === 'admin' && d.companyMode === 'create_company') {
      return admin.rpc('register_company_admin', {
        p_user_id: userId,
        p_full_name: d.fullName,
        p_email: d.email,
        p_company_name: d.companyName,
        p_company_code: companyCode,
        p_city: d.city,
        p_phone: d.phone ?? null,
        p_designation: d.designation ?? 'Company Admin',
      });
    }
    const baseArgs: Record<string, unknown> = {
      p_user_id: userId,
      p_full_name: d.fullName,
      p_email: d.email,
      p_requested_role: d.requestedRole,
      p_city: d.city,
      p_requested_region: d.requestedRegion ?? null,
      p_requested_store_id: d.requestedStoreId ?? null,
      p_reason: d.reason ?? null,
    };
    if (d.companyId || d.designation || d.phone) {
      baseArgs.p_company_id = d.companyId ?? null;
      baseArgs.p_designation = d.designation ?? null;
      baseArgs.p_phone = d.phone ?? null;
    }
    return admin.rpc('submit_registration_request', baseArgs);
  };

  // Step 1 — real Auth signUp (NEVER sets email_confirm: true).
  const baseUrl = deps.baseUrl ?? appBaseUrl();
  const doSignUp = deps.signUp ?? defaultSignUp;
  const { user: createdUser, error: authErr } = await doSignUp({
    email: d.email,
    password: d.password,
    emailRedirectTo: `${baseUrl}/auth/callback?next=/dashboard`,
    metadata: { name: d.fullName, full_name: d.fullName, city: d.city, self_registered: true },
  });

  const obfuscatedExisting =
    !authErr && createdUser && Array.isArray(createdUser.identities) && createdUser.identities.length === 0;
  if (authErr || !createdUser || obfuscatedExisting) {
    const msg = authErr?.message ?? '';
    if (obfuscatedExisting || /already|exists|registered/i.test(msg)) {
      if (d.invitationToken || (d.requestedRole === 'admin' && d.companyMode === 'create_company')) {
        return { ok: false, error: 'An account with this email address already exists.' };
      }
      return reconcileExisting(admin, d, submit, deps);
    }
    if (/password/i.test(msg)) {
      return { ok: false, error: 'That password was rejected by the authentication service. Choose a stronger password.' };
    }
    if (/rate limit|too many/i.test(msg)) {
      return { ok: false, error: 'Email verification rate limit reached in Supabase Auth. Wait briefly or configure custom SMTP, then retry.' };
    }
    console.error('[register] auth signUp failed:', authErr?.status, msg);
    return { ok: false, error: 'Could not create the authentication identity. Check the email address and password requirements, then retry.' };
  }

  const [{ data: preUser, error: preUserErr }, { data: preReq }] = await Promise.all([
    admin.from('users').select('id,role,account_status,account_type').eq('id', createdUser.id).maybeSingle(),
    admin.from('registration_requests').select('id,status').eq('user_id', createdUser.id).maybeSingle(),
  ]);
  let resolvedPreUser = preUser as { id: string; role?: string; account_status?: string; account_type?: string | null } | null;
  if (!resolvedPreUser && preUserErr && isSchemaMissingError(preUserErr)) {
    const s8 = await admin.from('users').select('id,role,account_status').eq('id', createdUser.id).maybeSingle();
    resolvedPreUser = s8.data as { id: string; role?: string; account_status?: string } | null;
  }
  if (
    resolvedPreUser &&
    (resolvedPreUser.account_type === 'customer' ||
      resolvedPreUser.account_status !== 'pending' ||
      (resolvedPreUser.role && resolvedPreUser.role !== 'viewer'))
  ) {
    return { ok: false, error: 'An account with this email address already exists.' };
  }
  if (preReq && (preReq as { status?: string }).status !== 'pending') {
    return { ok: false, error: 'An account with this email address already exists.' };
  }

  // Step 2 — persist request / company / accepted invitation atomically
  const { data: rpcRow, error: rpcErr } = await submit(createdUser.id);
  if (rpcErr) {
    console.error('[register] submission RPC failed:', rpcErr.code, rpcErr.message);
    const mapped = mapAdminDbError(rpcErr);
    return {
      ok: false,
      code: mapped.kind === 'schema' ? 'schema_not_migrated' : 'partial_failure',
      error:
        mapped.kind === 'schema'
          ? mapped.error
          : `${mapped.error} Your registration request was not saved; submit the same details again to retry safely.`,
    };
  }

  if (d.invitationToken) {
    return {
      ok: true,
      status: 'approved',
      emailVerificationRequired: !createdUser.email_confirmed_at,
      message: INVITE_ACCEPT_SUCCESS_MESSAGE,
    };
  }

  if (d.requestedRole === 'admin' && d.companyMode === 'create_company') {
    const row = (rpcRow ?? {}) as { company_code?: string; company_name?: string };
    return {
      ok: true,
      status: 'approved',
      companyCode: row.company_code ?? companyCode,
      companyName: row.company_name ?? d.companyName ?? undefined,
      emailVerificationRequired: !createdUser.email_confirmed_at,
      message: COMPANY_ADMIN_SUCCESS_MESSAGE,
    };
  }

  const row = rpcRow as { id?: string } | null;
  if (!row?.id) {
    return { ok: false, error: 'The request could not be confirmed in the database. Please retry.' };
  }

  let outbox = { configured: false, sent: 0, deferred: 0, failed: 0 };
  try {
    outbox = deps.flushOutbox
      ? await deps.flushOutbox()
      : await processEmailOutbox(admin, { baseUrl });
  } catch {
    /* non-fatal; row stays safely queued in email_outbox */
  }

  return {
    ok: true,
    status: 'pending',
    requestId: row.id,
    emailVerificationRequired: !createdUser.email_confirmed_at,
    emailAlertsDispatched: outbox.sent > 0,
    smtpWarning:
      !outbox.configured
        ? 'Transactional SMTP is not configured in server environment variables. Approvers were notified inside RIVET and alert emails remain queued in email_outbox.'
        : undefined,
    message: REGISTER_SUCCESS_MESSAGE,
  };
}

/** Email already has an Auth identity: finish a half-completed registration if (and only if) the caller proves the password. */
async function reconcileExisting(
  admin: RegisterAdmin,
  d: { email: string; password: string },
  submit: (userId: string) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  deps: RegisterDeps,
): Promise<RegisterResult> {
  const duplicate: RegisterResult = { ok: false, error: 'An account with this email address already exists.' };
  const firstProf = await admin.from('users').select('id,account_status,account_type').eq('email', d.email).maybeSingle();
  let profData = firstProf.data as { id: string; account_status: string; account_type?: string } | null;
  if (!profData && firstProf.error && isSchemaMissingError(firstProf.error)) {
    const stage8Prof = await admin.from('users').select('id,account_status').eq('email', d.email).maybeSingle();
    if (stage8Prof.error) return duplicate;
    profData = stage8Prof.data as { id: string; account_status: string; account_type?: string } | null;
  } else if (firstProf.error) {
    return duplicate;
  }
  const p = profData;
  if (!p || p.account_type === 'customer' || p.account_status !== 'pending') return duplicate;

  const verify = deps.verifyPassword ?? defaultVerifyPassword;
  if (!(await verify(d.email, d.password))) return duplicate;

  const { data: existing } = await admin.from('registration_requests').select('id,status').eq('user_id', p.id).maybeSingle();
  const ex = existing as { id: string; status: string } | null;
  if (ex?.status === 'pending') {
    return { ok: true, status: 'pending', requestId: ex.id, emailVerificationRequired: true, message: REGISTER_SUCCESS_MESSAGE };
  }
  if (ex) return duplicate;

  const { data: row, error } = await submit(p.id);
  const r = row as { id?: string } | null;
  if (error || !r?.id) {
    return { ok: false, error: error ? mapAdminDbError(error).error : 'The request could not be confirmed in the database. Please retry.' };
  }
  return { ok: true, status: 'pending', requestId: r.id, emailVerificationRequired: true, message: REGISTER_SUCCESS_MESSAGE };
}
