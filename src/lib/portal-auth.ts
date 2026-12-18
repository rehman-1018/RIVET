import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { checkRateLimit } from './rate-limit';
import { appBaseUrl } from './env';
import { isSchemaMissingError } from './users';

export const CustomerRegisterSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
    email: z.string().trim().email('Enter a valid email address.').transform((e) => e.toLowerCase()),
    password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
    confirmPassword: z.string().min(8, 'Confirm your password.'),
    city: z.string().trim().min(2, 'Enter your city.').max(80).optional(),
  })
  .refine((v) => v.password === v.confirmPassword, { message: 'Passwords do not match.', path: ['confirmPassword'] });

export interface CustomerRegisterResult {
  ok: boolean;
  emailVerificationRequired?: boolean;
  message?: string;
  error?: string;
  code?: 'schema_not_migrated' | 'staff_crossover' | 'already_exists' | 'partial_failure';
}

export const PORTAL_SCHEMA_MISSING_MESSAGE =
  'Customer registration is not available yet because the Stage 9 customer portal schema has not been initialized on this database.';

type PortalAdmin = Pick<SupabaseClient, 'auth' | 'from'>;

export interface CustomerRegisterDeps {
  admin?: PortalAdmin;
  preflight?: () => Promise<{ ok: true } | { ok: false; error: string; code?: 'schema_not_migrated' }>;
  promoteCustomer?: (args: {
    userId: string;
    fullName: string;
    email: string;
    city: string | null;
    emailConfirmedAt: string | null;
  }) => Promise<{ ok: true } | { ok: false; error: string; code?: 'staff_crossover' | 'already_exists' | 'schema_not_migrated' }>;
  signUp?: (args: { email: string; password: string; emailRedirectTo: string; metadata: Record<string, unknown> }) => Promise<{
    user: { id: string; email_confirmed_at?: string | null; identities?: unknown[] } | null;
    error: { message: string } | null;
  }>;
  baseUrl?: string;
}

async function runAdminPreflight(
  admin: PortalAdmin,
): Promise<{ ok: true } | { ok: false; error: string; code?: 'schema_not_migrated' }> {
  const [custProbe, colProbe] = await Promise.all([
    admin.from('customers').select('user_id', { count: 'exact', head: true }),
    admin.from('users').select('account_type').limit(1),
  ]);
  const err = custProbe.error ?? colProbe.error;
  if (!err) return { ok: true };
  if (isSchemaMissingError(err)) {
    return { ok: false, code: 'schema_not_migrated', error: PORTAL_SCHEMA_MISSING_MESSAGE };
  }
  return { ok: false, error: 'The customer registration service could not reach the database. Please retry shortly.' };
}

async function promoteCustomerWithAdmin(
  admin: PortalAdmin,
  args: { userId: string; fullName: string; email: string; city: string | null; emailConfirmedAt: string | null },
): Promise<{ ok: true } | { ok: false; error: string; code?: 'staff_crossover' | 'already_exists' | 'schema_not_migrated' }> {
  const [{ data: existingUser, error: userErr }, { data: existingReq, error: reqErr }, { data: existingCustomer, error: custErr }] =
    await Promise.all([
      admin.from('users').select('id,role,account_status,account_type').eq('id', args.userId).maybeSingle(),
      admin.from('registration_requests').select('id,status').eq('user_id', args.userId).maybeSingle(),
      admin.from('customers').select('user_id').eq('user_id', args.userId).maybeSingle(),
    ]);

  if (userErr && isSchemaMissingError(userErr)) {
    return { ok: false, code: 'schema_not_migrated', error: PORTAL_SCHEMA_MISSING_MESSAGE };
  }
  if (custErr && isSchemaMissingError(custErr)) {
    return { ok: false, code: 'schema_not_migrated', error: PORTAL_SCHEMA_MISSING_MESSAGE };
  }
  if (existingReq) {
    return { ok: false, code: 'staff_crossover', error: 'This identity is tied to a staff registration request and cannot register as a customer.' };
  }
  if (existingCustomer) {
    return { ok: false, code: 'already_exists', error: 'An account with this email already exists. Try signing in instead.' };
  }
  const u = existingUser as { id: string; role: string; account_status: string; account_type?: string | null } | null;
  if (u && u.account_type === 'customer') {
    return { ok: false, code: 'already_exists', error: 'An account with this email already exists. Try signing in instead.' };
  }
  if (u && (u.role !== 'viewer' || u.account_status !== 'pending')) {
    return { ok: false, code: 'staff_crossover', error: 'Staff accounts cannot be converted into Customer Portal accounts.' };
  }
  if ((reqErr && !isSchemaMissingError(reqErr)) || custErr || userErr) {
    return { ok: false, error: 'Could not verify account registration state.' };
  }

  const verified = Boolean(args.emailConfirmedAt);
  const { error: upUserErr } = await admin.from('users').upsert(
    {
      id: args.userId,
      name: args.fullName.slice(0, 120),
      email: args.email.toLowerCase(),
      role: 'viewer',
      account_status: 'approved',
      account_type: 'customer',
      email_verified: verified,
      email_verified_at: args.emailConfirmedAt,
      city: args.city,
    },
    { onConflict: 'id' },
  );
  if (upUserErr) {
    return isSchemaMissingError(upUserErr)
      ? { ok: false, code: 'schema_not_migrated', error: PORTAL_SCHEMA_MISSING_MESSAGE }
      : { ok: false, error: 'Could not provision isolated customer profile.' };
  }

  const { error: upCustErr } = await admin.from('customers').upsert(
    {
      user_id: args.userId,
      full_name: args.fullName.slice(0, 120),
      email: args.email.toLowerCase(),
      city: args.city,
    },
    { onConflict: 'user_id' },
  );
  if (upCustErr) {
    return isSchemaMissingError(upCustErr)
      ? { ok: false, code: 'schema_not_migrated', error: PORTAL_SCHEMA_MISSING_MESSAGE }
      : { ok: false, error: 'Could not complete customer registration record.' };
  }

  return { ok: true };
}

/**
 * Customer-only registration via Supabase Auth signUp + explicit server-controlled promotion.
 * Never relies on client-controlled `portal_customer` or `account_type` metadata for authorization,
 * never uses `email_confirm: true`, and fails closed when Stage 9 schema is absent.
 */
export async function registerCustomerAccount(
  input: unknown,
  rateKey: string,
  deps: CustomerRegisterDeps = {},
): Promise<CustomerRegisterResult> {
  const rl = checkRateLimit(`cust-reg:${rateKey}`, { limit: 10, windowMs: 10 * 60_000 });
  if (!rl.ok) return { ok: false, error: `Too many signup attempts. Please wait ${rl.retryAfterSec}s.` };

  const parsed = CustomerRegisterSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(' ') };
  }
  const d = parsed.data;

  // Step 0 — Preflight check BEFORE creating any Auth identity (prevents orphaned users when Stage 9 is unapplied).
  if (deps.preflight) {
    const pre = await deps.preflight();
    if (!pre.ok) return pre;
  } else if (deps.admin) {
    const pre = await runAdminPreflight(deps.admin);
    if (!pre.ok) return pre;
  } else if (!deps.signUp || !deps.promoteCustomer) {
    return { ok: false, error: 'Server registration credentials are not configured.' };
  }

  const redirectTo = `${deps.baseUrl ?? appBaseUrl()}/auth/callback?next=/portal`;
  // Only benign display metadata + defensive pending hint (never portal_customer or account_type).
  const metadata = {
    name: d.fullName,
    full_name: d.fullName,
    city: d.city ?? null,
    self_registered: true,
  };

  let res: { user: { id: string; email_confirmed_at?: string | null; identities?: unknown[] } | null; error: { message: string } | null };
  if (deps.signUp) {
    res = await deps.signUp({ email: d.email, password: d.password, emailRedirectTo: redirectTo, metadata });
  } else {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) return { ok: false, error: 'Authentication service is not configured.' };
    const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await sb.auth.signUp({
      email: d.email,
      password: d.password,
      options: { emailRedirectTo: redirectTo, data: metadata },
    });
    res = { user: data?.user as any, error: error ? { message: error.message } : null };
  }

  if (res.error) {
    if (/already|exists|registered/i.test(res.error.message)) {
      return { ok: false, error: 'An account with this email already exists. Try signing in instead.' };
    }
    if (/rate limit|too many/i.test(res.error.message)) {
      return { ok: false, error: 'Email verification rate limit reached. Wait briefly before retrying.' };
    }
    return { ok: false, error: 'Could not register your customer account. Check your details and retry.' };
  }

  if (!res.user || (Array.isArray(res.user.identities) && res.user.identities.length === 0)) {
    return { ok: false, error: 'An account with this email already exists. Sign in or reset your password.' };
  }

  // Step 2 — Server-controlled isolated customer provisioning (never automatic in trigger or auth callback).
  const promoArgs = {
    userId: res.user.id,
    fullName: d.fullName,
    email: d.email,
    city: d.city ?? null,
    emailConfirmedAt: res.user.email_confirmed_at ?? null,
  };
  const promo = deps.promoteCustomer
    ? await deps.promoteCustomer(promoArgs)
    : deps.admin
      ? await promoteCustomerWithAdmin(deps.admin, promoArgs)
      : { ok: false as const, error: 'Server registration credentials are not configured.' };

  if (!promo.ok) {
    // Never delete an Auth identity during public customer registration: an unconfirmed existing user can return
    // from signUp(), and deleting it would cause pre-auth account deletion of legitimate staff or customer accounts.
    return { ok: false, code: promo.code ?? 'partial_failure', error: promo.error };
  }

  const verified = Boolean(res.user.email_confirmed_at);
  return {
    ok: true,
    emailVerificationRequired: !verified,
    message: verified
      ? 'Customer account ready. You can now submit store feedback.'
      : 'Account created. Check your inbox and click the verification link before signing in to submit feedback.',
  };
}
