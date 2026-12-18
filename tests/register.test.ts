import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registerUserAccount, REGISTER_SUCCESS_MESSAGE, type SignUpOutcome } from '@/lib/auth-register';
import { isSchemaMissingError, mapAdminDbError } from '@/lib/users';
import { resetRateLimitsForTest } from '@/lib/rate-limit';

const input = {
  fullName: 'Asha Rao', email: 'Asha@Example.com', password: 'longenough1', confirmPassword: 'longenough1',
  requestedRole: 'analyst', city: 'Pune', requestedRegion: '', requestedStoreId: '', reason: '',
};

function fake(opts: {
  probeError?: { code?: string; message: string } | null;
  signUpResult?: SignUpOutcome;
  rpcError?: { code?: string; message: string } | null;
  rpcData?: unknown;
  deleteError?: { message: string } | null;
  profile?: { id: string; account_status: string; account_type?: string } | null;
  existingRequest?: { id: string; status: string } | null;
} = {}) {
  const calls = { signUp: vi.fn(), rpc: vi.fn(), del: vi.fn(), createUser: vi.fn() };
  const table = (name: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: name === 'users' ? opts.profile ?? null : opts.existingRequest ?? null, error: null }),
      then: (res: any) => res({ data: null, error: name === 'registration_requests' ? opts.probeError ?? null : null }),
    };
    return q;
  };
  const admin: any = {
    from: table,
    rpc: async (fn: string, args: unknown) => {
      calls.rpc(fn, args);
      return { data: opts.rpcError ? null : opts.rpcData === undefined ? { id: 'req-1' } : opts.rpcData, error: opts.rpcError ?? null };
    },
    auth: {
      admin: {
        createUser: async (a: unknown) => {
          calls.createUser(a);
          return { data: { user: { id: 'u-unused' } }, error: null };
        },
        deleteUser: async (id: string) => {
          calls.del(id);
          return { error: opts.deleteError ?? null };
        },
      },
    },
  };
  const signUp = async (a: unknown): Promise<SignUpOutcome> => {
    calls.signUp(a);
    return opts.signUpResult ?? { user: { id: 'u-1', email_confirmed_at: null, identities: [{}] }, error: null };
  };
  const flushOutbox = async () => ({ configured: true, sent: 1, deferred: 0, failed: 0 });
  return { admin, calls, deps: { signUp, flushOutbox, baseUrl: 'https://rivet.test' } };
}

beforeEach(() => resetRateLimitsForTest());

describe('registerUserAccount (Stage Two verified registration)', () => {
  it('uses real email confirmation (never email_confirm: true), persists request, and requires verification + approval', async () => {
    const { admin, calls, deps } = fake();
    const r = await registerUserAccount(admin, input, 'k1', deps);
    expect(r).toMatchObject({
      ok: true,
      status: 'pending',
      requestId: 'req-1',
      emailVerificationRequired: true,
      emailAlertsDispatched: true,
      message: REGISTER_SUCCESS_MESSAGE,
    });
    expect(calls.createUser).not.toHaveBeenCalled(); // never bypasses via admin.createUser({ email_confirm: true })
    const args = calls.signUp.mock.calls[0][0];
    expect(args.email).toBe('asha@example.com');
    expect(args.emailRedirectTo).toBe('https://rivet.test/auth/callback?next=/dashboard');
    expect(args.metadata.self_registered).toBe(true);
    expect(args.metadata.account_type).toBeUndefined();
    expect(args.metadata.portal_customer).toBeUndefined();
    expect(JSON.stringify(calls.rpc.mock.calls[0])).not.toContain('longenough1'); // password never reaches app tables
    expect(calls.rpc.mock.calls[0][1]).toMatchObject({ p_user_id: 'u-1', p_requested_role: 'analyst' });
  });

  it('never creates an identity when the migration is missing, and says exactly what to apply', async () => {
    const { admin, calls, deps } = fake({
      probeError: { code: 'PGRST205', message: "Could not find the table 'public.registration_requests' in the schema cache" },
    });
    const r = await registerUserAccount(admin, input, 'k2', deps);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('schema_not_migrated');
    expect(r.error).toMatch(/20261210000001_roles_approvals_realtime_workload\.sql|20261217000005_company_store_role_isolation\.sql/);
    expect(calls.signUp).not.toHaveBeenCalled();
  });

  it('fails closed without deleting any Auth identity when the RPC fails or is missing', async () => {
    const { admin, calls, deps } = fake({
      rpcError: { code: 'PGRST202', message: 'Could not find the function public.submit_registration_request' },
    });
    const r = await registerUserAccount(admin, input, 'k3', deps);
    expect(r.ok).toBe(false);
    expect(r.code).toBe('schema_not_migrated');
    expect(calls.del).not.toHaveBeenCalled();
  });

  it('flags a partial failure without deleting existing Auth identities so a password-verified retry can reconcile', async () => {
    const { admin, calls, deps } = fake({ rpcError: { message: 'boom' } });
    const r = await registerUserAccount(admin, input, 'k4', deps);
    expect(r).toMatchObject({ ok: false, code: 'partial_failure' });
    expect(calls.del).not.toHaveBeenCalled();
  });

  it('never calls submit_registration_request or deleteUser when signUp returns an existing customer or approved staff profile', async () => {
    for (const existingProfile of [
      { id: 'u-cust', role: 'viewer', account_status: 'approved', account_type: 'customer' },
      { id: 'u-ops', role: 'store_ops', account_status: 'approved', account_type: 'staff' },
    ]) {
      const { admin, calls, deps } = fake({
        signUpResult: { user: { id: existingProfile.id, email_confirmed_at: null, identities: [{}] }, error: null },
        profile: existingProfile,
      });
      const r = await registerUserAccount(admin, input, `k-cross-${existingProfile.id}`, deps);
      expect(r.ok).toBe(false);
      expect(calls.rpc).not.toHaveBeenCalled();
      expect(calls.del).not.toHaveBeenCalled();
    }
  });

  it('refuses success when the RPC returns no row', async () => {
    const { admin, deps } = fake({ rpcData: null });
    expect((await registerUserAccount(admin, input, 'k5', deps)).ok).toBe(false);
  });

  it('reconciles an orphaned pending identity only when the password is proven', async () => {
    const mk = () =>
      fake({
        signUpResult: { user: null, error: { message: 'User already registered' } },
        profile: { id: 'u-9', account_status: 'pending', account_type: 'staff' },
        existingRequest: null,
      });
    const a = mk();
    const ok = await registerUserAccount(a.admin, input, 'k6', { ...a.deps, verifyPassword: async () => true });
    expect(ok).toMatchObject({ ok: true, requestId: 'req-1' });
    expect(a.calls.rpc.mock.calls[0][1].p_user_id).toBe('u-9');

    const b = mk();
    const bad = await registerUserAccount(b.admin, input, 'k7', { ...b.deps, verifyPassword: async () => false });
    expect(bad).toMatchObject({ ok: false, error: 'An account with this email address already exists.' });
    expect(b.calls.rpc).not.toHaveBeenCalled();
  });

  it('does not reveal or reopen approved accounts, rejects customer escalation, and is idempotent for pending requests', async () => {
    const approved = fake({
      signUpResult: { user: { id: 'u-2', identities: [] }, error: null }, // Supabase obfuscated duplicate response
      profile: { id: 'u-2', account_status: 'approved', account_type: 'staff' },
    });
    expect((await registerUserAccount(approved.admin, input, 'k8', { ...approved.deps, verifyPassword: async () => true })).ok).toBe(false);

    const customer = fake({
      signUpResult: { user: null, error: { message: 'already registered' } },
      profile: { id: 'u-c', account_status: 'approved', account_type: 'customer' },
    });
    expect((await registerUserAccount(customer.admin, input, 'k8b', { ...customer.deps, verifyPassword: async () => true })).ok).toBe(false);

    const pending = fake({
      signUpResult: { user: null, error: { message: 'already registered' } },
      profile: { id: 'u-3', account_status: 'pending', account_type: 'staff' },
      existingRequest: { id: 'req-7', status: 'pending' },
    });
    const r = await registerUserAccount(pending.admin, input, 'k9', { ...pending.deps, verifyPassword: async () => true });
    expect(r).toMatchObject({ ok: true, requestId: 'req-7' });
    expect(pending.calls.rpc).not.toHaveBeenCalled();
  });

  it('validates server-side (mismatch, short password, bad role)', async () => {
    const { admin, calls, deps } = fake();
    expect((await registerUserAccount(admin, { ...input, confirmPassword: 'different1' }, 'k10', deps)).ok).toBe(false);
    expect((await registerUserAccount(admin, { ...input, password: 'short', confirmPassword: 'short' }, 'k11', deps)).ok).toBe(false);
    expect((await registerUserAccount(admin, { ...input, requestedRole: 'viewer' }, 'k12', deps)).ok).toBe(false);
    expect(calls.signUp).not.toHaveBeenCalled();
  });
});

describe('schema-missing classification', () => {
  it('recognises PostgREST/Postgres missing-object errors and maps them to an actionable message', () => {
    expect(isSchemaMissingError({ code: 'PGRST202', message: 'x' })).toBe(true);
    expect(isSchemaMissingError({ code: '42P01', message: 'x' })).toBe(true);
    expect(isSchemaMissingError({ code: '23505', message: 'duplicate' })).toBe(false);
    expect(mapAdminDbError({ code: 'PGRST202', message: 'x' }).kind).toBe('schema');
  });
});
