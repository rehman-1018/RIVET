import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { currentProfile, currentUser, authorize } from '@/lib/permissions';
import { guard, resolveMiddlewareAccountType, safeNextPath, isPortalRoute } from '@/lib/route-guard';
import { registerUserAccount } from '@/lib/auth-register';
import { registerCustomerAccount } from '@/lib/portal-auth';
import { resetRateLimitsForTest } from '@/lib/rate-limit';

type FakeUserInput = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
};

function makeFakeSb(opts: {
  authUser: FakeUserInput | null;
  stage9UserRow?: Record<string, unknown> | null;
  stage8UserRow?: Record<string, unknown> | null;
  missingStage9?: boolean;
  submissions?: any[];
  syncRpcError?: { code?: string; message: string } | null;
  onSyncRpc?: (fn: string, args: unknown) => void;
}) {
  const from = (table: string) => {
    const q: any = {
      select: (cols = '*') => {
        q._cols = cols;
        return q;
      },
      eq: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => {
        if (table !== 'users') return { data: null, error: null };
        if (opts.missingStage9 && (q._cols.includes('account_type') || q._cols.includes('email_verified'))) {
          return { data: null, error: { code: '42703', message: 'column users.account_type does not exist' } };
        }
        return {
          data: opts.missingStage9 ? (opts.stage8UserRow ?? null) : (opts.stage9UserRow ?? null),
          error: null,
        };
      },
      then: (resolve: any) => {
        if (table === 'customer_submissions' && opts.missingStage9) {
          return resolve({ data: null, error: { code: '42P01', message: 'relation "public.customer_submissions" does not exist' } });
        }
        return resolve({ data: opts.submissions ?? [], error: null });
      },
    };
    return q;
  };

  return {
    auth: {
      getUser: async () => ({ data: { user: opts.authUser } }),
      exchangeCodeForSession: async () => ({ error: null }),
      verifyOtp: async () => ({ error: null }),
    },
    from,
    rpc: async (fn: string, args?: unknown) => {
      opts.onSyncRpc?.(fn, args);
      if (opts.syncRpcError) return { data: null, error: opts.syncRpcError };
      return { data: true, error: null };
    },
  } as any;
}

function makePortalAdminMock(opts: {
  missingStage9?: boolean;
  existingUser?: Record<string, unknown> | null;
  existingRequest?: Record<string, unknown> | null;
  existingCustomer?: Record<string, unknown> | null;
  upsertErrorTable?: 'users' | 'customers' | null;
}) {
  const deletedUsers: string[] = [];
  const upserts: { table: string; payload: unknown }[] = [];

  const admin: any = {
    from: (table: string) => {
      const q: any = {
        select: (cols = '*') => {
          q._cols = cols;
          return q;
        },
        eq: () => q,
        limit: () => q,
        maybeSingle: async () => {
          if (table === 'users') return { data: opts.existingUser ?? null, error: null };
          if (table === 'registration_requests') return { data: opts.existingRequest ?? null, error: null };
          if (table === 'customers') return { data: opts.existingCustomer ?? null, error: null };
          return { data: null, error: null };
        },
        upsert: async (payload: unknown) => {
          if (opts.upsertErrorTable === table) {
            return { data: null, error: { code: '23505', message: `upsert failed on ${table}` } };
          }
          upserts.push({ table, payload });
          return { data: payload, error: null };
        },
        then: (resolve: any) => {
          if (opts.missingStage9 && (table === 'customers' || (table === 'users' && String(q._cols).includes('account_type')))) {
            return resolve({ data: null, error: { code: '42P01', message: `relation "${table}" does not exist` } });
          }
          return resolve({ data: null, error: null });
        },
      };
      return q;
    },
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          deletedUsers.push(id);
          return { error: null };
        },
      },
    },
  };

  return { admin, deletedUsers, upserts };
}

beforeEach(() => {
  resetRateLimitsForTest();
  vi.restoreAllMocks();
});

describe('Stage A — Metadata & Direct Signup Isolation', () => {
  it('never trusts forged portal_customer=true or account_type=customer metadata for staff accounts', async () => {
    const sb = makeFakeSb({
      authUser: {
        id: 'u-staff-1',
        email: 'ops@rivet.test',
        email_confirmed_at: '2026-12-10T00:00:00Z',
        user_metadata: { portal_customer: true, account_type: 'customer' },
      },
      stage9UserRow: {
        name: 'Store Ops',
        email: 'ops@rivet.test',
        role: 'store_ops',
        account_status: 'approved',
        account_type: 'staff',
        email_verified: true,
        is_active: true,
      },
    });

    const profile = await currentProfile(sb);
    expect(profile?.account_type).toBe('staff');
    expect(await resolveMiddlewareAccountType(sb, 'u-staff-1')).toBe('staff');
    expect(await authorize(sb, 'operate')).toMatchObject({ ok: true, user: { role: 'store_ops', account_type: 'staff' } });
  });

  it('never trusts forged account_type=staff metadata on customer accounts', async () => {
    const sb = makeFakeSb({
      authUser: {
        id: 'u-cust-1',
        email: 'cust@example.com',
        email_confirmed_at: '2026-12-10T00:00:00Z',
        user_metadata: { account_type: 'staff', self_registered: false, role: 'admin' },
      },
      stage9UserRow: {
        name: 'Customer',
        email: 'cust@example.com',
        role: 'viewer',
        account_status: 'approved',
        account_type: 'customer',
        email_verified: true,
        is_active: true,
      },
    });

    const profile = await currentProfile(sb);
    expect(profile?.account_type).toBe('customer');
    expect(await currentUser(sb)).toBeNull();
    expect(await resolveMiddlewareAccountType(sb, 'u-cust-1')).toBe('customer');
    expect(await authorize(sb, 'operate')).toMatchObject({ ok: false });
  });

  it('fails closed for direct GoTrue signups (self_registered=false or true) with unassigned/pending profiles', async () => {
    for (const selfRegistered of [false, true]) {
      const sb = makeFakeSb({
        authUser: {
          id: 'u-direct',
          email: 'direct@example.com',
          email_confirmed_at: '2026-12-10T00:00:00Z',
          user_metadata: { self_registered: selfRegistered, portal_customer: true, account_type: 'customer' },
        },
        stage9UserRow: {
          name: 'Direct User',
          email: 'direct@example.com',
          role: 'viewer',
          account_status: 'pending',
          account_type: 'unassigned',
          email_verified: true,
          is_active: true,
        },
      });

      const profile = await currentProfile(sb);
      expect(profile?.account_type).toBe('unassigned');
      expect(await currentUser(sb)).toBeNull();
      expect(await authorize(sb, 'operate')).toMatchObject({ ok: false });
      expect(await resolveMiddlewareAccountType(sb, 'u-direct')).toBe('unassigned');
    }
  });

  it('blocks unapproved staff registrations (pending/rejected/suspended) regardless of user_metadata', async () => {
    for (const status of ['pending', 'rejected', 'suspended'] as const) {
      const sb = makeFakeSb({
        authUser: {
          id: `u-${status}`,
          email: `${status}@rivet.test`,
          email_confirmed_at: '2026-12-10T00:00:00Z',
          user_metadata: { self_registered: false, account_type: 'customer', portal_customer: true },
        },
        stage9UserRow: {
          name: 'Applicant',
          email: `${status}@rivet.test`,
          role: 'viewer',
          account_status: status,
          account_type: 'staff',
          email_verified: true,
          is_active: status !== 'suspended',
        },
      });

      expect(await currentUser(sb)).toBeNull();
      expect(await authorize(sb, 'operate')).toMatchObject({ ok: false });
    }
  });

  it('blocks customer/staff crossover in registerCustomerAccount and NEVER deletes existing Auth accounts', async () => {
    const { admin, deletedUsers, upserts } = makePortalAdminMock({
      existingUser: { id: 'u-staff-99', role: 'analyst', account_status: 'approved', account_type: 'staff' },
      existingRequest: { id: 'req-99', status: 'pending' },
    });

    const res = await registerCustomerAccount(
      {
        fullName: 'Staff Crossover',
        email: 'staff@rivet.test',
        password: 'Password!2026',
        confirmPassword: 'Password!2026',
        city: 'Pune',
      },
      'cross-1',
      {
        admin,
        signUp: async () => ({ user: { id: 'u-staff-99', email_confirmed_at: null, identities: [{}] }, error: null }),
      },
    );

    expect(res).toMatchObject({ ok: false, code: 'staff_crossover' });
    expect(deletedUsers).toEqual([]);
    expect(upserts).toEqual([]);
  });

  it('never deletes the existing unconfirmed store_ops Auth identity during customer registration', async () => {
    const { admin, deletedUsers, upserts } = makePortalAdminMock({
      existingUser: { id: 'u-unconf-ops', role: 'store_ops', account_status: 'approved', account_type: 'staff' },
    });

    const res = await registerCustomerAccount(
      {
        fullName: 'Store Ops Target',
        email: 'ops.unconfirmed@rivet.test',
        password: 'Password!2026',
        confirmPassword: 'Password!2026',
        city: 'Bengaluru',
      },
      'cross-ops',
      {
        admin,
        signUp: async () => ({ user: { id: 'u-unconf-ops', email_confirmed_at: null, identities: [{}] }, error: null }),
      },
    );

    expect(res).toMatchObject({ ok: false, code: 'staff_crossover' });
    expect(deletedUsers).toEqual([]);
    expect(upserts).toEqual([]);
  });

  it('tests promoteCustomerWithAdmin success and failure paths directly without deleteUser side effects', async () => {
    const okMock = makePortalAdminMock({ existingUser: { id: 'u-cust-new', role: 'viewer', account_status: 'pending', account_type: 'unassigned' } });
    const okRes = await registerCustomerAccount(
      { fullName: 'Aarav', email: 'aarav@example.com', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'promo-ok',
      {
        admin: okMock.admin,
        signUp: async () => ({ user: { id: 'u-cust-new', email_confirmed_at: null, identities: [{}] }, error: null }),
      },
    );
    expect(okRes).toMatchObject({ ok: true, emailVerificationRequired: true });
    expect(okMock.upserts.map((u) => u.table)).toEqual(['users', 'customers']);
    expect(okMock.upserts[0].payload).toMatchObject({ account_type: 'customer', account_status: 'approved', role: 'viewer', email_verified: false });
    expect(okMock.deletedUsers).toEqual([]);

    const failMock = makePortalAdminMock({
      existingUser: { id: 'u-cust-fail', role: 'viewer', account_status: 'pending', account_type: 'unassigned' },
      upsertErrorTable: 'customers',
    });
    const failRes = await registerCustomerAccount(
      { fullName: 'Aarav', email: 'aarav2@example.com', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'promo-fail',
      {
        admin: failMock.admin,
        signUp: async () => ({ user: { id: 'u-cust-fail', email_confirmed_at: null, identities: [{}] }, error: null }),
      },
    );
    expect(failRes).toMatchObject({ ok: false, code: 'partial_failure' });
    expect(failMock.deletedUsers).toEqual([]);
  });

  it('prevents portal API submission by staff or unassigned direct-signup accounts even with verified emails', async () => {
    vi.resetModules();
    const { serverClient } = await import('@/lib/supabase/server');
    const supabaseMod = await import('@/lib/supabase/server');
    const envMod = await import('@/lib/env');
    vi.spyOn(envMod, 'supabaseConfigured').mockReturnValue(true);

    const staffSb = makeFakeSb({
      authUser: {
        id: 'u-staff-1',
        email: 'staff@rivet.test',
        email_confirmed_at: '2026-12-10T00:00:00Z',
        user_metadata: { portal_customer: true, account_type: 'customer' },
      },
      stage9UserRow: {
        name: 'Staff',
        email: 'staff@rivet.test',
        role: 'analyst',
        account_status: 'approved',
        account_type: 'staff',
        email_verified: true,
        is_active: true,
      },
    });
    vi.spyOn(supabaseMod, 'serverClient').mockResolvedValue(staffSb);

    const { POST, GET } = await import('@/app/api/portal/feedback/route');
    const postRes = await POST(new NextRequest('http://localhost:3000/api/portal/feedback', { method: 'POST', body: '{}' }));
    const getRes = await GET();
    expect(postRes.status).toBe(403);
    expect(getRes.status).toBe(403);
    expect(serverClient).toBeDefined();
  });
});

describe('Stage A — Auth Callback Manipulation & Redirect Hardening', () => {
  it('never promotes accounts or creates customers in /auth/callback and ignores forged ?next=/portal', async () => {
    vi.resetModules();
    const supabaseMod = await import('@/lib/supabase/server');
    const envMod = await import('@/lib/env');
    vi.spyOn(envMod, 'supabaseConfigured').mockReturnValue(true);

    const rpcCalls: string[] = [];
    const staffSb = makeFakeSb({
      authUser: {
        id: 'u-staff-pending',
        email: 'pending@rivet.test',
        email_confirmed_at: '2026-12-12T00:00:00Z',
        user_metadata: { portal_customer: true, account_type: 'customer' },
        app_metadata: { provider: 'email' },
      },
      stage9UserRow: {
        name: 'Pending Staff',
        email: 'pending@rivet.test',
        role: 'viewer',
        account_status: 'pending',
        account_type: 'staff',
        email_verified: true,
        is_active: true,
      },
      syncRpcError: { code: 'PGRST202', message: 'function public.sync_my_email_verification does not exist' },
      onSyncRpc: (fn) => rpcCalls.push(fn),
    });
    vi.spyOn(supabaseMod, 'serverClient').mockResolvedValue(staffSb);

    const { GET } = await import('@/app/auth/callback/route');
    const res = await GET(new NextRequest('http://localhost:3000/auth/callback?code=abc&next=/portal'));

    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost:3000/dashboard');
    expect(rpcCalls).toEqual(['sync_my_email_verification']);

    // Protocol-relative, control-char, backslash, and encoded open redirects blocked -> normalized to /dashboard
    for (const payload of [
      '//evil.example',
      '/\t/evil.com',
      '/\n/evil.com',
      '/\\/evil.com',
      '/%2f/evil.com',
      '/%5cevil.com',
      'https://evil.example/portal',
    ]) {
      expect(safeNextPath(payload, 'http://localhost:3000'), payload).toBe('/dashboard');
      const evilRes = await GET(new NextRequest(`http://localhost:3000/auth/callback?code=abc&next=${encodeURIComponent(payload)}`));
      expect(evilRes.headers.get('location'), payload).toBe('http://localhost:3000/dashboard');
    }

    // /portalfoo must never be treated as /portal
    expect(isPortalRoute('/portalfoo')).toBe(false);
    expect(isPortalRoute('/portal')).toBe(true);
    expect(isPortalRoute('/portal/feedback')).toBe(true);
    expect(isPortalRoute('/portal?tab=history')).toBe(true);
    expect(safeNextPath('/portal', 'http://localhost:3000')).toBe('/portal');
    expect(safeNextPath('/portal/feedback', 'http://localhost:3000')).toBe('/portal/feedback');
    expect(safeNextPath('/incidents/abc?tab=notes', 'http://localhost:3000')).toBe('/incidents/abc?tab=notes');

    // Non-customer visiting /portalfoo is not misclassified as portal customer
    const nonPortalFoo = await GET(new NextRequest('http://localhost:3000/auth/callback?code=abc&next=/portalfoo'));
    expect(nonPortalFoo.headers.get('location')).toBe('http://localhost:3000/portalfoo');
  });

  it('redirects verified customer accounts cleanly to /portal or /portal/feedback and rejects /portalfoo -> /portal', async () => {
    vi.resetModules();
    const supabaseMod = await import('@/lib/supabase/server');
    const envMod = await import('@/lib/env');
    vi.spyOn(envMod, 'supabaseConfigured').mockReturnValue(true);

    const custSb = makeFakeSb({
      authUser: { id: 'u-cust', email: 'cust@example.com', email_confirmed_at: '2026-12-10T00:00:00Z' },
      stage9UserRow: {
        name: 'Shopper',
        email: 'cust@example.com',
        role: 'viewer',
        account_status: 'approved',
        account_type: 'customer',
        email_verified: true,
        is_active: true,
      },
    });
    vi.spyOn(supabaseMod, 'serverClient').mockResolvedValue(custSb);

    const { GET } = await import('@/app/auth/callback/route');
    expect((await GET(new NextRequest('http://localhost:3000/auth/callback?code=abc&next=/portal/feedback'))).headers.get('location')).toBe(
      'http://localhost:3000/portal/feedback',
    );
    expect((await GET(new NextRequest('http://localhost:3000/auth/callback?code=abc&next=/portalfoo'))).headers.get('location')).toBe(
      'http://localhost:3000/portal',
    );
  });

  it('preserves recovery redirect flow (/reset-password) safely', async () => {
    vi.resetModules();
    const supabaseMod = await import('@/lib/supabase/server');
    const envMod = await import('@/lib/env');
    vi.spyOn(envMod, 'supabaseConfigured').mockReturnValue(true);

    const sb = makeFakeSb({
      authUser: { id: 'u-rec', email: 'user@rivet.test', email_confirmed_at: '2026-12-10T00:00:00Z' },
      missingStage9: true,
      stage8UserRow: { name: 'Analyst', email: 'user@rivet.test', role: 'analyst', account_status: 'approved', is_active: true, store_id: null, scope_region: null },
    });
    vi.spyOn(supabaseMod, 'serverClient').mockResolvedValue(sb);

    const { GET } = await import('@/app/auth/callback/route');
    const res = await GET(new NextRequest('http://localhost:3000/auth/callback?token_hash=tok&type=recovery&next=/portal'));
    expect(res.headers.get('location')).toBe('http://localhost:3000/reset-password');
  });
});

describe('Stage A — Stage 8 Compatibility & Existing Unconfirmed Account Preservation', () => {
  it('supports existing confirmed accounts when Stage 9 columns (account_type, email_verified) are absent', async () => {
    const sb = makeFakeSb({
      authUser: {
        id: 'u-confirmed-admin',
        email: 'admin@rivet.test',
        email_confirmed_at: '2026-11-25T10:00:00Z',
        user_metadata: { portal_customer: true }, // ignored even on Stage 8 DB
      },
      missingStage9: true,
      stage8UserRow: {
        name: 'Admin User',
        email: 'admin@rivet.test',
        role: 'admin',
        account_status: 'approved',
        is_active: true,
        scope_region: null,
        store_id: null,
        city: 'Bengaluru',
        department: 'Management',
      },
    });

    const profile = await currentProfile(sb);
    expect(profile).toMatchObject({ role: 'admin', account_type: 'staff', account_status: 'approved', email_verified: true });
    expect(await currentUser(sb)).toMatchObject({ role: 'admin', email_verified: true });
    expect(await authorize(sb, 'manage')).toMatchObject({ ok: true });
    expect(await resolveMiddlewareAccountType(sb, 'u-confirmed-admin')).toBe('staff');
  });

  it('never silently treats the existing unconfirmed store_ops account as email-confirmed or silently deactivates it', async () => {
    const sb = makeFakeSb({
      authUser: {
        id: 'u-unconfirmed-ops',
        email: 'ops.unconfirmed@rivet.test',
        email_confirmed_at: null,
      },
      missingStage9: true,
      stage8UserRow: {
        name: 'Store Ops Unconfirmed',
        email: 'ops.unconfirmed@rivet.test',
        role: 'store_ops',
        account_status: 'approved',
        is_active: true,
        scope_region: 'South',
        store_id: '11111111-1111-4111-8111-111111111111',
        city: 'Bengaluru',
        department: 'Store Operations',
      },
    });

    const profile = await currentProfile(sb);
    // Preserves approved/active/store assignment metadata on profile while accurately surfacing unverified state
    expect(profile).toMatchObject({
      role: 'store_ops',
      account_status: 'approved',
      is_active: true,
      store_id: '11111111-1111-4111-8111-111111111111',
      email_verified: false,
    });
    expect(await currentUser(sb)).toBeNull();
    expect(await authorize(sb, 'operate')).toMatchObject({ ok: false, error: expect.stringContaining('Verify your email') });
  });

  it('fails closed when email_confirmed_at is omitted/missing from authUser', async () => {
    const sb = makeFakeSb({
      authUser: { id: 'u-no-confirmed-field', email: 'ops@rivet.test' },
      missingStage9: true,
      stage8UserRow: {
        name: 'Store Ops',
        email: 'ops@rivet.test',
        role: 'store_ops',
        account_status: 'approved',
        is_active: true,
        scope_region: 'South',
        store_id: '11111111-1111-4111-8111-111111111111',
      },
    });

    const profile = await currentProfile(sb);
    expect(profile?.email_verified).toBe(false);
    expect(await currentUser(sb)).toBeNull();
    expect(await authorize(sb, 'operate')).toMatchObject({ ok: false });
  });

  it('blocks Stage 8 viewer accounts (even if account_status=approved) from permissions, middleware, and Command Center AppLayout', async () => {
    const viewerSb = makeFakeSb({
      authUser: {
        id: 'u-s8-viewer',
        email: 'bypass@example.com',
        email_confirmed_at: '2026-12-12T00:00:00Z',
      },
      missingStage9: true,
      stage8UserRow: {
        name: 'Direct Signup Viewer',
        email: 'bypass@example.com',
        role: 'viewer',
        account_status: 'approved',
        is_active: true,
        scope_region: null,
        store_id: null,
      },
    });

    expect((await currentProfile(viewerSb))?.account_type).toBe('unassigned');
    expect(await currentUser(viewerSb)).toBeNull();
    expect(await authorize(viewerSb, 'operate')).toMatchObject({ ok: false });
    expect(await resolveMiddlewareAccountType(viewerSb, 'u-s8-viewer')).toBe('unassigned');

    vi.resetModules();
    vi.doMock('@/lib/supabase/server', () => ({ serverClient: async () => viewerSb }));
    vi.doMock('@/lib/env', () => ({ supabaseConfigured: () => true, closedLoopEnabled: () => false }));
    vi.doMock('@/lib/dashboard', () => ({ loadStores: async () => [] }));
    vi.doMock('@/components/Shell', () => ({
      Shell: ({ children }: { children: React.ReactNode }) => React.createElement('div', { 'data-shell': 'yes' }, children),
    }));

    const { default: AppLayout } = await import('@/app/(app)/layout');
    const html = renderToStaticMarkup(await AppLayout({ children: React.createElement('span', null, 'COMMAND_CENTER_INNER') }));
    expect(html).not.toContain('COMMAND_CENTER_INNER');
    expect(html).toContain('Workspace Access Not Provisioned');
  });

  it('allows confirmed Stage 8 operational accounts (admin, manager, analyst, store_ops) into Command Center AppLayout', async () => {
    for (const role of ['admin', 'manager', 'analyst', 'store_ops'] as const) {
      const staffSb = makeFakeSb({
        authUser: {
          id: `u-s8-${role}`,
          email: `${role}@rivet.test`,
          email_confirmed_at: '2026-11-25T10:00:00Z',
        },
        missingStage9: true,
        stage8UserRow: {
          name: `Confirmed ${role}`,
          email: `${role}@rivet.test`,
          role,
          account_status: 'approved',
          is_active: true,
          scope_region: role === 'manager' ? 'South' : null,
          store_id: role === 'store_ops' ? '11111111-1111-4111-8111-111111111111' : null,
        },
      });

      expect(await resolveMiddlewareAccountType(staffSb, `u-s8-${role}`)).toBe('staff');
      expect((await currentUser(staffSb))?.role).toBe(role);

      vi.resetModules();
      vi.doMock('@/lib/supabase/server', () => ({ serverClient: async () => staffSb }));
      vi.doMock('@/lib/env', () => ({ supabaseConfigured: () => true, closedLoopEnabled: () => false }));
      vi.doMock('@/lib/dashboard', () => ({ loadStores: async () => [] }));
      vi.doMock('@/components/Shell', () => ({
        Shell: ({ children }: { children: React.ReactNode }) => React.createElement('div', { 'data-shell': 'yes' }, children),
      }));

      const { default: AppLayout } = await import('@/app/(app)/layout');
      const html = renderToStaticMarkup(await AppLayout({ children: React.createElement('span', null, 'COMMAND_CENTER_INNER') }));
      expect(html).toContain('COMMAND_CENTER_INNER');
    }
  });

  it('fails closed in registerCustomerAccount when Stage 9 tables/columns are missing before calling signUp', async () => {
    const { admin } = makePortalAdminMock({ missingStage9: true });
    const signUpSpy = vi.fn();

    const res = await registerCustomerAccount(
      { fullName: 'Shopper', email: 'shopper@example.com', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      's8-pre',
      { admin, signUp: signUpSpy },
    );

    expect(res).toMatchObject({ ok: false, code: 'schema_not_migrated' });
    expect(signUpSpy).not.toHaveBeenCalled();
  });

  it('reconciles orphaned pending staff registration cleanly when Stage 9 account_type column is absent', async () => {
    const submitted: any[] = [];
    const stage8Admin: any = {
      from: (table: string) => {
        const q: any = {
          select: (cols = '') => {
            q._cols = cols;
            return q;
          },
          eq: () => q,
          maybeSingle: async () => {
            if (table === 'users') {
              if (String(q._cols).includes('account_type')) {
                return { data: null, error: { code: '42703', message: 'column users.account_type does not exist' } };
              }
              return { data: { id: 'u-pending-s8', account_status: 'pending' }, error: null };
            }
            return { data: null, error: null };
          },
          then: (resolve: any) => resolve({ data: null, error: null }),
        };
        return q;
      },
      rpc: async (fn: string, args: unknown) => {
        submitted.push({ fn, args });
        return { data: { id: 'req-s8-1' }, error: null };
      },
      auth: { admin: { deleteUser: async () => ({ error: null }) } },
    };

    const res = await registerUserAccount(
      stage8Admin,
      {
        fullName: 'Pending Retry',
        email: 'retry@rivet.test',
        password: 'Password!2026',
        confirmPassword: 'Password!2026',
        requestedRole: 'analyst',
        city: 'Pune',
        requestedRegion: '',
        requestedStoreId: '',
        reason: '',
      },
      's8-reconcile',
      {
        signUp: async () => ({ user: { id: 'u-pending-s8', identities: [] }, error: null }),
        verifyPassword: async () => true,
        flushOutbox: async () => ({ configured: false, sent: 0, deferred: 0, failed: 0 }),
      },
    );

    expect(res).toMatchObject({ ok: true, status: 'pending', requestId: 'req-s8-1' });
    expect(submitted).toHaveLength(1);
    expect(submitted[0].args.p_user_id).toBe('u-pending-s8');
  });

  it('keeps route-guard isolation strict for unassigned, customer, and staff sessions', () => {
    expect(guard({ pathname: '/login', authed: true, configured: true, accountType: 'unassigned' })).toEqual({
      action: 'redirect',
      to: '/dashboard',
    });
    expect(guard({ pathname: '/dashboard', authed: true, configured: true, accountType: 'customer' })).toEqual({
      action: 'redirect',
      to: '/portal',
    });
    expect(guard({ pathname: '/dashboard', authed: true, configured: true, accountType: 'staff' })).toEqual({
      action: 'allow',
    });
  });

  it('statically forbids user_metadata authorization trust and callback auto-promotion', () => {
    for (const file of ['src/middleware.ts', 'src/lib/permissions.ts', 'src/app/auth/callback/route.ts']) {
      const s = readFileSync(file, 'utf8');
      expect(s, file).not.toMatch(/user_metadata\??\.(portal_customer|account_type)/);
    }
    const cb = readFileSync('src/app/auth/callback/route.ts', 'utf8');
    expect(cb).not.toMatch(/adminClient|from\(['"]customers['"]\)|from\(['"]users['"]\)\.upsert/);
  });
});
