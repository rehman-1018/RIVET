// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { CommandPalette } from '@/components/CommandPalette';
import { scopeWorkloadCandidates, type WorkloadCandidate, type ScopedStoreRef } from '@/lib/workload';
import { syncOverdueNotifications } from '@/lib/ops';

const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const STORES: ScopedStoreRef[] = [
  { id: '11111111-1111-4111-8111-111111111111', store_code: 'BLR-02', store_name: 'Demo Mart Bengaluru', region: 'South' },
  { id: '22222222-2222-4222-8222-222222222222', store_code: 'CHN-03', store_name: 'Demo Mart Chennai', region: 'South' },
  { id: '33333333-3333-4333-8333-333333333333', store_code: 'DEL-01', store_name: 'Demo Mart Delhi', region: 'North' },
];

const CANDIDATES: WorkloadCandidate[] = [
  {
    id: 'aaaa0001-0001-4001-8001-000000000001',
    name: 'Asha Admin',
    role: 'admin',
    account_status: 'approved',
    is_active: true,
    scope_region: null,
    store_id: null,
    department: null,
    skills: [],
  },
  {
    id: 'aaaa0002-0002-4002-8002-000000000002',
    name: 'South Manager',
    role: 'manager',
    account_status: 'approved',
    is_active: true,
    scope_region: 'South',
    store_id: null,
    department: null,
    skills: [],
  },
  {
    id: 'aaaa0003-0003-4003-8003-000000000003',
    name: 'BLR Operator',
    role: 'store_ops',
    account_status: 'approved',
    is_active: true,
    scope_region: 'South',
    store_id: STORES[0].id,
    department: 'Cold Chain',
    skills: [],
  },
  {
    id: 'aaaa0004-0004-4004-8004-000000000004',
    name: 'CHN Operator',
    role: 'store_ops',
    account_status: 'approved',
    is_active: true,
    scope_region: 'South',
    store_id: STORES[1].id,
    department: 'Checkout',
    skills: [],
  },
  {
    id: 'aaaa0005-0005-4005-8005-000000000005',
    name: 'North Analyst',
    role: 'analyst',
    account_status: 'approved',
    is_active: true,
    scope_region: 'North',
    store_id: null,
    department: 'Customer Care',
    skills: [],
  },
  {
    id: 'aaaa0006-0006-4006-8006-000000000006',
    name: 'Network Analyst',
    role: 'analyst',
    account_status: 'approved',
    is_active: true,
    scope_region: null,
    store_id: null,
    department: 'Operations',
    skills: [],
  },
];

function makeQueryChain(rows: any[] = [], error: { message: string } | null = null) {
  const res = { data: rows, error };
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    lt: () => chain,
    gte: () => chain,
    lte: () => chain,
    not: () => chain,
    is: () => chain,
    order: () => chain,
    range: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: rows[0] ?? null, error }),
    then: (resolve: (v: any) => any) => Promise.resolve(res).then(resolve),
  };
  return chain;
}

describe('Stage A17-2 Task 1 — Dashboard GET mutation cleanup & Worker overdue sync', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('does not invoke generate_overdue_notifications during passive GET /dashboard rendering', async () => {
    const rpcCalls: string[] = [];
    const sb = {
      rpc: vi.fn(async (fn: string) => {
        rpcCalls.push(fn);
        return { data: [], error: null };
      }),
      from: () => makeQueryChain([]),
    };

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => sb) }));
    vi.doMock('@/lib/permissions', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/permissions')>();
      return {
        ...actual,
        currentUser: vi.fn(async () => ({
          id: 'u-ops',
          name: 'Priya Ops',
          role: 'store_ops',
          account_type: 'staff',
          email_verified: true,
          scope_region: 'South',
          store_id: STORES[0].id,
        })),
      };
    });
    vi.doMock('@/lib/dashboard', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/dashboard')>();
      return {
        ...actual,
        loadDashboard: vi.fn(async () =>
          actual.computeDashboard({
            incidents: [],
            feedback: [],
            stores: [],
            from: new Date('2026-11-15T00:00:00Z'),
            to: new Date('2026-12-13T00:00:00Z'),
            tasks: [],
          }),
        ),
      };
    });
    vi.doMock('@/components/charts', () => ({
      TrendChart: () => <div />,
      SeverityChart: () => <div />,
      SimpleBar: () => <div />,
      DepartmentChart: () => <div />,
    }));
    vi.doMock('@/components/ReplayIntroButton', () => ({
      TakeTourButton: () => <button type="button">Tour</button>,
    }));

    const { default: Dashboard } = await import('@/app/(app)/dashboard/page');
    await Dashboard({ searchParams: Promise.resolve({}) });

    expect(rpcCalls).not.toContain('generate_overdue_notifications');
    expect(rpcCalls).toEqual(['list_assignable_users']);
  });

  it('synchronizes idempotent overdue notifications via authenticated worker RPC or admin sync', async () => {
    const upsertedBatches: any[][] = [];
    const mockAdmin = {
      from: (table: string) => {
        if (table === 'actions') {
          return makeQueryChain([
            {
              id: 'act-1',
              incident_id: 'inc-1',
              title: 'Repair dairy freezer',
              due_date: '2026-12-10',
              assigned_to: CANDIDATES[2].id,
            },
          ]);
        }
        if (table === 'incidents') {
          return makeQueryChain([{ id: 'inc-1', store_id: STORES[0].id, region: 'South' }]);
        }
        if (table === 'users') {
          return makeQueryChain(CANDIDATES);
        }
        if (table === 'notifications') {
          return {
            upsert: (batch: any[]) => {
              upsertedBatches.push(batch);
              return makeQueryChain(batch.map((_, idx) => ({ id: `n-${idx}` })));
            },
          };
        }
        return makeQueryChain([]);
      },
    };

    // Path 1: Authenticated session RPC succeeds
    const rpcOk = await syncOverdueNotifications(mockAdmin, {
      rpc: vi.fn(async () => ({ data: 3, error: null })),
    });
    expect(rpcOk).toEqual({ ok: true, via: 'rpc', created: 3, checkedActions: 0 });

    // Path 2: Headless WORKER_SECRET admin sync scopes recipients to store/region + admin and creates idempotent dedupe keys
    const adminRes = await syncOverdueNotifications(mockAdmin, null, '2026-12-13');
    expect(adminRes).toEqual({ ok: true, via: 'admin', created: 3, checkedActions: 1 });
    expect(upsertedBatches).toHaveLength(1);
    const recipients = upsertedBatches[0].map((r) => r.user_id);
    expect(recipients).toEqual([CANDIDATES[0].id, CANDIDATES[1].id, CANDIDATES[2].id]);
    expect(upsertedBatches[0][0].dedupe_key).toBe(`action:act-1:overdue:2026-12-10:${CANDIDATES[0].id}`);
  });

  it('keeps /api/worker/run closed without valid WORKER_SECRET or admin session', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-key-placeholder-1234567890');
    vi.stubEnv('WORKER_SECRET', 'super-secret-worker-token');

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => ({})) }));
    vi.doMock('@/lib/permissions', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/permissions')>();
      return {
        ...actual,
        authorizeAdmin: vi.fn(async () => ({ ok: false, error: 'Admin required.' })),
      };
    });

    const { POST } = await import('@/app/api/worker/run/route');
    const req = new NextRequest('http://localhost/api/worker/run', { method: 'POST' });
    const res = await POST(req);
    expect(res.status).toBe(403);
  });
});

describe('Stage A17-2 Task 2 — CommandPalette role filtering', () => {
  const paletteStores = [{ store_code: 'BLR-02', store_name: 'Demo Mart Bengaluru', region: 'South' }];

  it('hides /users and /workload shortcuts from analyst, store_ops, and viewer roles', () => {
    for (const role of ['analyst', 'store_ops', 'viewer', undefined]) {
      const { unmount } = render(<CommandPalette stores={paletteStores} userRole={role} defaultOpen />);
      const input = screen.getByPlaceholderText(/Type a page, store code/i);

      fireEvent.change(input, { target: { value: 'Team' } });
      expect(screen.queryByText('Team & Approvals')).not.toBeInTheDocument();

      fireEvent.change(input, { target: { value: 'Workload' } });
      expect(screen.queryByText('AI Workload Distribution')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('shows /users and /workload shortcuts for admin and manager roles', () => {
    for (const role of ['admin', 'manager']) {
      const { unmount } = render(<CommandPalette stores={paletteStores} userRole={role} defaultOpen />);
      const input = screen.getByPlaceholderText(/Type a page, store code/i);

      fireEvent.change(input, { target: { value: 'Team' } });
      expect(screen.getByText('Team & Approvals')).toBeInTheDocument();

      fireEvent.change(input, { target: { value: 'Workload' } });
      expect(screen.getByText('AI Workload Distribution')).toBeInTheDocument();
      unmount();
    }
  });
});

describe('Stage A17-2 Task 3 — Workload RBAC and fail-closed manager scoping', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('restricts manager candidates by scope_region or store_id, fails closed when missing/invalid, and preserves admin visibility', () => {
    // 1. Non-managers rejected
    expect(scopeWorkloadCandidates(CANDIDATES, { role: 'analyst' }, STORES).ok).toBe(false);
    expect(scopeWorkloadCandidates(CANDIDATES, { role: 'store_ops', store_id: STORES[0].id }, STORES).ok).toBe(false);

    // 2. Missing scope fails closed for manager
    const missing = scopeWorkloadCandidates(CANDIDATES, { role: 'manager', scope_region: null, store_id: null }, STORES);
    expect(missing).toMatchObject({ ok: false, reason: 'missing_scope', candidates: [] });

    // 3. Invalid/unknown region or unknown store_id fails closed
    const badRegion = scopeWorkloadCandidates(CANDIDATES, { role: 'manager', scope_region: 'Atlantis', store_id: null }, STORES);
    expect(badRegion).toMatchObject({ ok: false, reason: 'invalid_scope', candidates: [] });

    const badStore = scopeWorkloadCandidates(
      CANDIDATES,
      { role: 'manager', scope_region: null, store_id: '99999999-9999-4999-8999-999999999999' },
      STORES,
    );
    expect(badStore).toMatchObject({ ok: false, reason: 'invalid_scope', candidates: [] });

    const conflict = scopeWorkloadCandidates(
      CANDIDATES,
      { role: 'manager', scope_region: 'North', store_id: STORES[0].id },
      STORES,
    );
    expect(conflict).toMatchObject({ ok: false, reason: 'invalid_scope', candidates: [] });

    // 4. Regional manager ('South') sees only South team (excludes North, unscoped network, and Admin)
    const southMgr = scopeWorkloadCandidates(CANDIDATES, { role: 'manager', scope_region: 'South', store_id: null }, STORES);
    expect(southMgr.ok).toBe(true);
    if (southMgr.ok) {
      expect(southMgr.candidates.map((c) => c.name)).toEqual(['South Manager', 'BLR Operator', 'CHN Operator']);
    }

    // 5. Store-pinned manager ('BLR-02') sees only BLR-02 staff
    const blrMgr = scopeWorkloadCandidates(CANDIDATES, { role: 'manager', scope_region: 'South', store_id: STORES[0].id }, STORES);
    expect(blrMgr.ok).toBe(true);
    if (blrMgr.ok) {
      expect(blrMgr.candidates.map((c) => c.name)).toEqual(['BLR Operator']);
    }

    // 6. Admin sees all operational team members intact
    const admin = scopeWorkloadCandidates(CANDIDATES, { role: 'admin', scope_region: null, store_id: null }, STORES);
    expect(admin.ok).toBe(true);
    if (admin.ok) {
      expect(admin.candidates).toHaveLength(CANDIDATES.length);
    }
  });

  it('denies analyst access to /workload and GET /api/workload, enforces manager scope on /workload page, and fails closed without scope', async () => {
    let activeUser: any = {
      id: 'u-analyst',
      name: 'Neha Analyst',
      role: 'analyst',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: null,
      store_id: null,
      city: null,
      department: null,
    };

    const sb = {
      auth: {
        getUser: async () => ({
          data: {
            user: {
              id: activeUser.id,
              email: 'test@rivet.test',
              email_confirmed_at: '2026-12-01T00:00:00Z',
            },
          },
        }),
      },
      rpc: vi.fn(async () => ({
        data: CANDIDATES.map((c) => ({ id: c.id, name: c.name, role: c.role })),
        error: null,
      })),
      from: (table: string) => {
        if (table === 'stores') return makeQueryChain(STORES);
        if (table === 'users') {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            maybeSingle: async () => ({ data: activeUser, error: null }),
            then: (resolve: (v: any) => any) => Promise.resolve({ data: CANDIDATES, error: null }).then(resolve),
          };
          return chain;
        }
        if (table === 'workload_config') return makeQueryChain([{ mode: 'recommended', auto_assign_critical: false, max_batch_size: 50 }]);
        return makeQueryChain([]);
      },
    };

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => sb) }));
    vi.doMock('@/db', () => ({ adminClient: vi.fn() }));
    vi.doMock('@/components/WorkloadClient', () => ({
      WorkloadClient: (props: any) => (
        <div
          data-testid="workload-client-stub"
          data-team={props.teamLoad.map((t: any) => t.name).join(',')}
          data-assignable={props.assignable.map((a: any) => a.name).join(',')}
          data-is-admin={String(props.isAdmin)}
        />
      ),
    }));

    const { default: WorkloadPage } = await import('@/app/(app)/workload/page');
    const { GET: getWorkload } = await import('@/app/api/workload/route');

    // 1. Analyst denied on both page and API
    const analystEl = await WorkloadPage();
    const { unmount: u1 } = render(analystEl);
    expect(screen.getByText(/Only Admin and Manager accounts can view AI workload distribution/i)).toBeInTheDocument();
    expect(screen.queryByTestId('workload-client-stub')).not.toBeInTheDocument();
    u1();
    const analystApi = await getWorkload();
    expect(analystApi.status).toBe(403);

    // 2. Unscoped manager fails closed on both page and API
    activeUser = {
      id: 'u-mgr-unscoped',
      name: 'Unscoped Manager',
      role: 'manager',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: null,
      store_id: null,
      city: null,
      department: null,
    };
    const unscopedEl = await WorkloadPage();
    const { unmount: u2 } = render(unscopedEl);
    expect(screen.getByText(/Manager workload visibility requires an assigned region or store scope/i)).toBeInTheDocument();
    expect(screen.queryByTestId('workload-client-stub')).not.toBeInTheDocument();
    u2();
    const unscopedApi = await getWorkload();
    expect(unscopedApi.status).toBe(403);

    // 3. Regional manager ('South') receives only South team members and South assignable options
    activeUser = {
      id: 'u-mgr-south',
      name: 'South Manager',
      role: 'manager',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: null,
      city: null,
      department: null,
    };
    const southEl = await WorkloadPage();
    const { unmount: u3 } = render(southEl);
    const southStub = screen.getByTestId('workload-client-stub');
    expect(southStub).toHaveAttribute('data-team', 'South Manager,BLR Operator,CHN Operator');
    expect(southStub).toHaveAttribute('data-assignable', 'South Manager,BLR Operator,CHN Operator');
    expect(southStub).toHaveAttribute('data-is-admin', 'false');
    u3();
    const southApi = await getWorkload();
    expect(southApi.status).toBe(200);

    // 4. Admin keeps full network team view intact
    activeUser = {
      id: 'u-admin',
      name: 'Asha Admin',
      role: 'admin',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: null,
      store_id: null,
      city: null,
      department: null,
    };
    const adminEl = await WorkloadPage();
    render(adminEl);
    const adminStub = screen.getByTestId('workload-client-stub');
    expect(adminStub.getAttribute('data-team')).toContain('North Analyst');
    expect(adminStub.getAttribute('data-team')).toContain('BLR Operator');
    expect(adminStub).toHaveAttribute('data-is-admin', 'true');
    const adminApi = await getWorkload();
    expect(adminApi.status).toBe(200);
  });
});
