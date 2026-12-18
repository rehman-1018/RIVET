import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  executeWorkloadBatch,
  isCandidateEligible,
  scopeWorkloadCandidates,
  type ScopedStoreRef,
  type WorkloadCandidate,
} from '@/lib/workload';
import {
  checkRateLimit,
  clientIpFromHeaders,
  RATE_LIMIT_MODE,
  resetRateLimitsForTest,
  setRateLimitStoreForTest,
} from '@/lib/rate-limit';
import { loadReplayDetails } from '@/lib/replay-loader';
import { loadClosedLoopBatchSummaries } from '@/lib/closed-loop/repo';

const STORES: ScopedStoreRef[] = [
  { id: '11111111-1111-4111-8111-111111111111', store_code: 'BLR-02', store_name: 'Demo Mart Bengaluru', region: 'South' },
  { id: '22222222-2222-4222-8222-222222222222', store_code: 'CHN-03', store_name: 'Demo Mart Chennai', region: 'South' },
  { id: '33333333-3333-4333-8333-333333333333', store_code: 'DEL-01', store_name: 'Demo Mart Delhi', region: 'North' },
];

const ID_ADMIN = 'aaaa0001-0001-4001-8001-000000000001';
const ID_BLR_MGR = 'aaaa0002-0002-4002-8002-000000000002';
const ID_SOUTH_MGR = 'aaaa0003-0003-4003-8003-000000000003';
const ID_BLR_OPS = 'aaaa0004-0004-4004-8004-000000000004';
const ID_CHN_OPS = 'aaaa0005-0005-4005-8005-000000000005';
const ID_NORTH_ANALYST = 'aaaa0006-0006-4006-8006-000000000006';
const ID_UNSCOPED_MGR = 'aaaa0007-0007-4007-8007-000000000007';

const ALL_USERS: WorkloadCandidate[] = [
  { id: ID_ADMIN, name: 'Global Admin', role: 'admin', account_status: 'approved', is_active: true, scope_region: null, store_id: null, department: null, skills: [] },
  { id: ID_BLR_MGR, name: 'BLR Store Mgr', role: 'manager', account_status: 'approved', is_active: true, scope_region: 'South', store_id: STORES[0].id, department: 'Store Operations', skills: [] },
  { id: ID_SOUTH_MGR, name: 'South Reg Mgr', role: 'manager', account_status: 'approved', is_active: true, scope_region: 'South', store_id: null, department: 'Store Operations', skills: [] },
  { id: ID_BLR_OPS, name: 'BLR Ops', role: 'store_ops', account_status: 'approved', is_active: true, scope_region: 'South', store_id: STORES[0].id, department: 'Cold Chain', skills: ['refrigeration'] },
  { id: ID_CHN_OPS, name: 'CHN Ops', role: 'store_ops', account_status: 'approved', is_active: true, scope_region: 'South', store_id: STORES[1].id, department: 'Checkout', skills: ['billing_payment'] },
  { id: ID_NORTH_ANALYST, name: 'North Analyst', role: 'analyst', account_status: 'approved', is_active: true, scope_region: 'North', store_id: null, department: 'Digital', skills: ['app_website'] },
  { id: ID_UNSCOPED_MGR, name: 'Unscoped Mgr', role: 'manager', account_status: 'approved', is_active: true, scope_region: null, store_id: null, department: null, skills: [] },
];

function makeSelectChain(rows: any[], opts: { error?: { message: string; code?: string } | null } = {}) {
  const res = { data: rows, error: opts.error ?? null };
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    is: () => chain,
    not: () => chain,
    order: () => chain,
    range: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: opts.error ?? null }),
    single: async () => ({ data: rows[0] ?? null, error: opts.error ?? null }),
    then: (resolve: (v: any) => any) => Promise.resolve(res).then(resolve),
  };
  return chain;
}

describe('Stage A17-4 Section 1 — Workload Candidate Scope & Isolation', () => {
  it('isolates executeWorkloadBatch to assigned store for store managers (never recommending admins or cross-store staff)', async () => {
    const insertedRecs: any[] = [];
    const blrIncident = {
      id: 'inc-blr-1',
      title: 'Dairy chiller alarm',
      category: 'refrigeration',
      severity: 'high',
      priority: 'P2',
      department: 'Cold Chain',
      store_id: STORES[0].id,
      region: 'South',
      is_signal: false,
      assigned_to: null,
      status: 'open',
      stores: { store_code: 'BLR-02' },
    };
    const chnIncident = {
      id: 'inc-chn-1',
      title: 'Chennai express lane fault',
      category: 'billing_payment',
      severity: 'high',
      priority: 'P2',
      department: 'Checkout',
      store_id: STORES[1].id,
      region: 'South',
      is_signal: false,
      assigned_to: null,
      status: 'open',
      stores: { store_code: 'CHN-03' },
    };

    const sb: any = {
      from: (table: string) => {
        if (table === 'stores') return makeSelectChain(STORES);
        if (table === 'workload_config') return makeSelectChain([{ mode: 'recommended', auto_assign_critical: false, max_batch_size: 50 }]);
        if (table === 'incidents') return makeSelectChain([blrIncident, chnIncident]);
        if (table === 'actions') return makeSelectChain([]);
        return makeSelectChain([]);
      },
      rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    const admin: any = {
      from: (table: string) => {
        if (table === 'users') {
          let filteredId: string | null = null;
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: unknown) => {
              if (col === 'id') filteredId = String(val);
              return chain;
            },
            neq: () => chain,
            maybeSingle: async () => ({
              data: ALL_USERS.find((u) => u.id === filteredId) ?? null,
              error: null,
            }),
            then: (resolve: (v: any) => any) => Promise.resolve({ data: ALL_USERS, error: null }).then(resolve),
          };
          return chain;
        }
        if (table === 'workload_batches') {
          return {
            insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'batch-blr-1' }, error: null }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'workload_recommendations') {
          return {
            delete: () => makeSelectChain([]),
            insert: (payload: any) => {
              insertedRecs.push(payload);
              return { select: () => ({ single: async () => ({ data: { id: `rec-${insertedRecs.length}` }, error: null }) }) };
            },
          };
        }
        if (table === 'notifications') {
          return { insert: async () => ({ error: null }) };
        }
        return makeSelectChain([]);
      },
    };

    const res = await executeWorkloadBatch(sb, admin, ID_BLR_MGR, {
      mode: 'recommended',
      limit: 20,
      includeActions: true,
    });

    // Only BLR incident processed; CHN cross-store incident filtered out by target scope!
    expect(res.totalItems).toBe(1);
    expect(insertedRecs).toHaveLength(1);
    expect(insertedRecs[0].incident_id).toBe('inc-blr-1');
    // Recommended user and alternatives strictly come from BLR-02 store team — NEVER Global Admin or CHN Ops!
    const allConsidered = [
      insertedRecs[0].recommended_user_id,
      ...(insertedRecs[0].alternatives ?? []).map((a: any) => a.userId),
    ];
    expect(allConsidered).not.toContain(ID_ADMIN);
    expect(allConsidered).not.toContain(ID_CHN_OPS);
    expect(allConsidered).not.toContain(ID_NORTH_ANALYST);
    expect([ID_BLR_OPS, ID_BLR_MGR]).toContain(insertedRecs[0].recommended_user_id);
  });

  it('fails closed in executeWorkloadBatch when manager scope is missing, conflicting, or user is unscoped', async () => {
    const sb: any = {
      from: (table: string) => (table === 'stores' ? makeSelectChain(STORES) : makeSelectChain([])),
    };
    let batchCreated = false;
    const admin: any = {
      from: (table: string) => {
        if (table === 'users') {
          let filteredId: string | null = null;
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: unknown) => {
              if (col === 'id') filteredId = String(val);
              return chain;
            },
            maybeSingle: async () => ({
              data: ALL_USERS.find((u) => u.id === filteredId) ?? null,
              error: null,
            }),
          };
          return chain;
        }
        if (table === 'workload_batches') {
          batchCreated = true;
        }
        return makeSelectChain([]);
      },
    };

    await expect(
      executeWorkloadBatch(sb, admin, ID_UNSCOPED_MGR, { mode: 'recommended', limit: 10, includeActions: true }),
    ).rejects.toThrow(/requires an assigned region or store scope/i);
    expect(batchCreated).toBe(false);

    // Unscoped manager is never eligible as a candidate either
    expect(
      isCandidateEligible(ALL_USERS.find((u) => u.id === ID_UNSCOPED_MGR)!, {
        targetType: 'incident',
        targetId: 't1',
        incidentId: 't1',
        title: 'Test',
        category: 'refrigeration',
        severity: 'high',
        priority: 'P2',
        department: 'Cold Chain',
        storeId: STORES[0].id,
        storeCode: 'BLR-02',
        region: 'South',
        isSignal: false,
      }),
    ).toBe(false);

    // Conflict store+region fails closed
    expect(
      scopeWorkloadCandidates(ALL_USERS, { role: 'manager', scope_region: 'North', store_id: STORES[0].id }, STORES),
    ).toMatchObject({ ok: false, reason: 'invalid_scope' });
  });

  it('keeps Admin network-wide visibility while preventing manager acceptance override to out-of-scope assignee', async () => {
    vi.resetModules();
    const rpcSpy = vi.fn(async () => ({ error: null }));

    const sb: any = {
      auth: {
        getUser: async () => ({
          data: { user: { id: ID_BLR_MGR, email: 'blr.mgr@rivet.test', email_confirmed_at: '2026-12-01T00:00:00Z' } },
        }),
      },
      from: (table: string) => {
        if (table === 'stores') return makeSelectChain(STORES);
        if (table === 'users') {
          let requestedId: string | null = null;
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: unknown) => {
              if (col === 'id') requestedId = String(val);
              return chain;
            },
            maybeSingle: async () => {
              if (requestedId === ID_BLR_MGR) {
                return {
                  data: { ...ALL_USERS[1], email: 'blr.mgr@rivet.test', account_type: 'staff', email_verified: true },
                  error: null,
                };
              }
              return { data: ALL_USERS.find((u) => u.id === requestedId) ?? null, error: null };
            },
          };
          return chain;
        }
        if (table === 'workload_recommendations') {
          return makeSelectChain([
            {
              id: '55555555-5555-4555-8555-555555555555',
              target_type: 'incident',
              incident_id: 'inc-blr-1',
              action_id: null,
              recommended_user_id: ID_BLR_OPS,
              reason: 'Store match',
              status: 'pending',
            },
          ]);
        }
        return makeSelectChain([]);
      },
      rpc: rpcSpy,
    };

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => sb) }));
    vi.doMock('next/cache', () => ({ revalidatePath: vi.fn() }));

    const { acceptRecommendationAction } = await import('@/app/workload-actions');
    const fd = new FormData();
    fd.set('recommendationId', '55555555-5555-4555-8555-555555555555');
    // Attacker tries overriding client FormData assigneeId with CHN operator from another store!
    fd.set('assigneeId', ID_CHN_OPS);

    const out = await acceptRecommendationAction({}, fd);
    expect(out.ok).toBeUndefined();
    expect(out.error).toMatch(/outside your authorized store or region scope/i);
    expect(rpcSpy).not.toHaveBeenCalled();

    // Also try overriding with Global Admin -> still blocked for Store Manager!
    const fdAdmin = new FormData();
    fdAdmin.set('recommendationId', '55555555-5555-4555-8555-555555555555');
    fdAdmin.set('assigneeId', ID_ADMIN);
    const outAdmin = await acceptRecommendationAction({}, fdAdmin);
    expect(outAdmin.error).toMatch(/outside your authorized store or region scope/i);
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('isolates executeWorkloadBatch by region for regional managers and rejects non-UUID recommendation IDs on rejectRecommendationAction', async () => {
    const insertedRecs: any[] = [];
    const southInc = {
      id: 'inc-south-1',
      title: 'South checkout latency',
      category: 'billing_payment',
      severity: 'high',
      priority: 'P2',
      department: 'Checkout',
      store_id: STORES[1].id,
      region: 'South',
      is_signal: false,
      assigned_to: null,
      status: 'open',
      stores: { store_code: 'CHN-03' },
    };
    const northInc = {
      id: 'inc-north-1',
      title: 'Delhi inventory mismatch',
      category: 'product_availability',
      severity: 'high',
      priority: 'P2',
      department: 'Store Operations',
      store_id: STORES[2].id,
      region: 'North',
      is_signal: false,
      assigned_to: null,
      status: 'open',
      stores: { store_code: 'DEL-01' },
    };

    const sb: any = {
      from: (table: string) => {
        if (table === 'stores') return makeSelectChain(STORES);
        if (table === 'workload_config') return makeSelectChain([{ mode: 'recommended', auto_assign_critical: false, max_batch_size: 50 }]);
        if (table === 'incidents') return makeSelectChain([southInc, northInc]);
        if (table === 'actions') return makeSelectChain([]);
        return makeSelectChain([]);
      },
      rpc: vi.fn(async () => ({ data: null, error: null })),
    };

    const admin: any = {
      from: (table: string) => {
        if (table === 'users') {
          let filteredId: string | null = null;
          const chain: any = {
            select: () => chain,
            eq: (col: string, val: unknown) => {
              if (col === 'id') filteredId = String(val);
              return chain;
            },
            neq: () => chain,
            maybeSingle: async () => ({
              data: ALL_USERS.find((u) => u.id === filteredId) ?? null,
              error: null,
            }),
            then: (resolve: (v: any) => any) => Promise.resolve({ data: ALL_USERS, error: null }).then(resolve),
          };
          return chain;
        }
        if (table === 'workload_batches') {
          return {
            insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'batch-south-1' }, error: null }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'workload_recommendations') {
          return {
            delete: () => makeSelectChain([]),
            insert: (payload: any) => {
              insertedRecs.push(payload);
              return { select: () => ({ single: async () => ({ data: { id: `rec-south-${insertedRecs.length}` }, error: null }) }) };
            },
          };
        }
        if (table === 'notifications') {
          return { insert: async () => ({ error: null }) };
        }
        return makeSelectChain([]);
      },
    };

    const out = await executeWorkloadBatch(sb, admin, ID_SOUTH_MGR, {
      mode: 'recommended',
      limit: 20,
      includeActions: true,
    });

    expect(out.totalItems).toBe(1);
    expect(insertedRecs).toHaveLength(1);
    expect(insertedRecs[0].incident_id).toBe('inc-south-1');
    const consideredIds = [
      insertedRecs[0].recommended_user_id,
      ...(insertedRecs[0].alternatives ?? []).map((a: any) => a.userId),
    ];
    expect(consideredIds).not.toContain(ID_NORTH_ANALYST);
    expect(consideredIds).not.toContain(ID_ADMIN);

    vi.resetModules();
    const adminSb: any = {
      auth: {
        getUser: async () => ({
          data: { user: { id: ID_ADMIN, email: 'admin@rivet.test', email_confirmed_at: '2026-12-01T00:00:00Z' } },
        }),
      },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...ALL_USERS[0], account_type: 'staff', email_verified: true }, error: null }) }) }),
      }),
    };
    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => adminSb) }));
    vi.doMock('next/cache', () => ({ revalidatePath: vi.fn() }));
    const { rejectRecommendationAction } = await import('@/app/workload-actions');
    const badFd = new FormData();
    badFd.set('recommendationId', 'not-a-valid-uuid');
    const rejRes = await rejectRecommendationAction({}, badFd);
    expect(rejRes.error).toMatch(/invalid recommendation id/i);
  });
});

describe('Stage A17-4 Section 2 — Rate Limiter Enforcement, Reset, Eviction & Failure Handling', () => {
  beforeEach(() => {
    resetRateLimitsForTest();
  });

  afterEach(() => {
    resetRateLimitsForTest();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('enforces limit, computes retryAfterSec, resets after windowMs, and fails closed when store throws', () => {
    expect(RATE_LIMIT_MODE).toBe('in_memory_single_instance');

    const t0 = 1_700_000_000_000;
    expect(checkRateLimit('rl:test', { limit: 2, windowMs: 10_000 }, t0)).toEqual({ ok: true, remaining: 1 });
    expect(checkRateLimit('rl:test', { limit: 2, windowMs: 10_000 }, t0 + 100)).toEqual({ ok: true, remaining: 0 });
    expect(checkRateLimit('rl:test', { limit: 2, windowMs: 10_000 }, t0 + 200)).toEqual({ ok: false, retryAfterSec: 10 });

    // Resets once window expires
    expect(checkRateLimit('rl:test', { limit: 2, windowMs: 10_000 }, t0 + 10_001)).toEqual({ ok: true, remaining: 1 });

    // Invalid configuration fails closed
    expect(checkRateLimit('rl:bad', { limit: 0, windowMs: 1000 })).toMatchObject({ ok: false });
    expect(checkRateLimit('', { limit: 5, windowMs: 1000 })).toMatchObject({ ok: false });

    // Store failure fails closed rather than bypassing
    setRateLimitStoreForTest({
      consume: () => {
        throw new Error('Redis timeout');
      },
      reset: () => {},
    });
    expect(checkRateLimit('rl:failclosed', { limit: 5, windowMs: 5_000 })).toEqual({ ok: false, retryAfterSec: 5 });

    // Header normalization strips unexpected characters & bounds length
    const hdr = new Headers({ 'x-forwarded-for': ' 203.0.113.5, 10.0.0.1 ' });
    expect(clientIpFromHeaders(hdr)).toBe('203.0.113.5');
  });

  it('returns 429 with Retry-After header from /api/auth/resend when rate limit exceeded', async () => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-placeholder-123456');

    vi.doMock('@/lib/supabase/server', () => ({
      serverClient: vi.fn(async () => ({
        auth: { resend: vi.fn(async () => ({ error: null })) },
      })),
    }));

    const { POST } = await import('@/app/api/auth/resend/route');
    for (let i = 0; i < 4; i++) {
      const req = new NextRequest('http://localhost/api/auth/resend', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.77', 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user@example.com' }),
      });
      const res = await POST(req);
      expect(res.status).toBe(200);
    }

    const blockedReq = new NextRequest('http://localhost/api/auth/resend', {
      method: 'POST',
      headers: { 'x-forwarded-for': '198.51.100.77', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com' }),
    });
    const blockedRes = await POST(blockedReq);
    expect(blockedRes.status).toBe(429);
    expect(Number(blockedRes.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });
});

describe('Stage A17-4 Section 3 — API Authorization, Validation, Error Safety & Worker Auth', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('guards /api/worker/run against bad secrets including multi-byte UTF-8 length traps', async () => {
    vi.resetModules();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon-placeholder-123456');
    vi.stubEnv('WORKER_SECRET', 'secret-1234'); // 11 chars, 11 UTF-8 bytes

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => ({})) }));
    vi.doMock('@/lib/permissions', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/permissions')>();
      return { ...actual, authorizeAdmin: vi.fn(async () => ({ ok: false, error: 'Admin required.' })) };
    });

    const { POST } = await import('@/app/api/worker/run/route');
    // Same `.length` (11), different UTF-8 byte length (e.g. 'é' is 2 bytes -> 21 bytes total)
    const multiByte = new NextRequest('http://localhost/api/worker/run', {
      method: 'POST',
      headers: { 'x-worker-secret': 'ééééééééééé' },
    });
    const badRes = await POST(multiByte);
    expect(badRes.status).toBe(403);
  });

  it('rejects malformed payloads and hides raw DB errors in /api/workload, /api/approvals, and /api/notifications', async () => {
    vi.resetModules();
    const rawPgError = { code: '42P01', message: 'PG_SECRET_INTERNAL: relation public.secret_tbl does not exist' };

    let mockProfileUser: any = {
      id: ID_ADMIN,
      email: 'admin@rivet.test',
      name: 'Admin',
      role: 'admin',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: null,
      store_id: null,
    };

    const sb: any = {
      auth: {
        getUser: async () => ({
          data: { user: mockProfileUser ? { id: mockProfileUser.id, email: mockProfileUser.email, email_confirmed_at: '2026-12-01T00:00:00Z' } : null },
        }),
      },
      from: (table: string) => {
        if (table === 'users') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mockProfileUser, error: null }) }) }),
          };
        }
        if (table === 'registration_requests' || table === 'workload_recommendations' || table === 'notifications') {
          return makeSelectChain([], { error: rawPgError });
        }
        return makeSelectChain([]);
      },
    };

    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => sb) }));
    vi.doMock('@/db', () => ({ adminClient: vi.fn(() => sb) }));

    // 1. /api/approvals hides SQL error
    const { GET: getApprovals, POST: postApprovals } = await import('@/app/api/approvals/route');
    const appGet = await getApprovals();
    expect(appGet.status).toBe(500);
    expect(JSON.stringify(await appGet.json())).not.toContain('PG_SECRET_INTERNAL');

    const appBadJson = await postApprovals(new NextRequest('http://localhost/api/approvals', { method: 'POST', body: '{bad-json' }));
    expect(appBadJson.status).toBe(400);

    // 2. /api/workload rejects bad JSON and hides DB error
    const { GET: getWorkload, POST: postWorkload } = await import('@/app/api/workload/route');
    const wlGet = await getWorkload();
    expect(wlGet.status).toBe(500);
    expect(JSON.stringify(await wlGet.json())).not.toContain('PG_SECRET_INTERNAL');

    const wlBadPayload = await postWorkload(
      new NextRequest('http://localhost/api/workload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'hacked', limit: 999999 }),
      }),
    );
    expect(wlBadPayload.status).toBe(400);

    // 3. /api/notifications blocks customer/viewer/signed-out and rejects bad PATCH payload & hides DB errors
    const { GET: getNotes, PATCH: patchNotes } = await import('@/app/api/notifications/route');
    const notesGetErr = await getNotes();
    expect(notesGetErr.status).toBe(500);
    expect(JSON.stringify(await notesGetErr.json())).not.toContain('PG_SECRET_INTERNAL');

    const notesBadPatch = await patchNotes(
      new NextRequest('http://localhost/api/notifications', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ids: ['not-a-uuid'] }),
      }),
    );
    expect(notesBadPatch.status).toBe(400);

    // Customer isolation on /api/notifications
    mockProfileUser = { ...mockProfileUser, role: 'viewer', account_type: 'customer' };
    const custNotes = await getNotes();
    expect(custNotes.status).toBe(403);

    // Signed out -> 401
    mockProfileUser = null;
    const anonNotes = await getNotes();
    expect(anonNotes.status).toBe(401);
  });
});

describe('Stage A17-4 Section 4 — Time Lens Completeness, Pagination Beyond 1000 Rows & Error Propagation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('paginates chunked replay details beyond 1000 rows without truncation across >150 incidents', async () => {
    const incidentIds = Array.from({ length: 180 }, (_, i) => `inc-${i}`);
    // Build 1350 evidence items inside chunk 0 so single .limit(1000) would have dropped 350 items!
    const allEvidence = Array.from({ length: 1350 }, (_, idx) => ({
      id: `ev-${idx}`,
      incident_id: incidentIds[idx % 10],
      kind: 'photo',
      file_name: `file-${idx}.jpg`,
      description: `Evidence #${idx}`,
      status: 'verified',
      created_at: `2026-12-01T00:${String(idx % 60).padStart(2, '0')}:00Z`,
    }));

    const sb: any = {
      from: (table: string) => {
        let inIds: string[] = [];
        let fromIdx = 0;
        let toIdx = 999;
        const chain: any = {
          select: () => chain,
          in: (_col: string, vals: string[]) => {
            inIds = vals;
            return chain;
          },
          order: () => chain,
          range: (a: number, b: number) => {
            fromIdx = a;
            toIdx = b;
            return chain;
          },
          then: (resolve: (v: any) => any) => {
            if (table === 'evidence') {
              const subset = allEvidence.filter((r) => inIds.includes(r.incident_id));
              return Promise.resolve({ data: subset.slice(fromIdx, toIdx + 1), error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return chain;
      },
    };

    const details = await loadReplayDetails(sb, incidentIds);
    const totalLoaded = Object.values(details.evidenceByIncident).reduce((acc, arr) => acc + arr.length, 0);
    expect(totalLoaded).toBe(1350);
  });

  it('propagates query failures cleanly in loadReplayDetails and loads >200 IDs in loadClosedLoopBatchSummaries', async () => {
    const failingSb: any = {
      from: () => {
        const chain: any = {
          select: () => chain,
          in: () => chain,
          order: () => chain,
          range: () => chain,
          then: (resolve: (v: any) => any) => Promise.resolve({ data: null, error: { message: 'connection lost' } }).then(resolve),
        };
        return chain;
      },
    };

    await expect(loadReplayDetails(failingSb, ['inc-1'])).rejects.toThrow(/connection lost/);

    // Verify Stage 10 batch loader does not truncate at 200 unique IDs
    const ids = Array.from({ length: 260 }, (_, idx) => `inc-${idx}`);
    const seenIds = new Set<string>();
    const clSb: any = {
      from: (table: string) => {
        let chunkIds: string[] = [];
        const chain: any = {
          select: () => chain,
          in: (_col: string, vals: string[]) => {
            if (_col === 'incident_id') {
              chunkIds = vals;
              vals.forEach((v) => seenIds.add(v));
            }
            return chain;
          },
          order: () => chain,
          range: () => chain,
          then: (resolve: (v: any) => any) => {
            if (table === 'incident_effectiveness') {
              return Promise.resolve({
                data: chunkIds.map((id) => ({
                  incident_id: id,
                  status: 'effective',
                  score: 80,
                  baseline_count: 4,
                  post_count: 1,
                  recurrence_count: 0,
                  action_completion_rate: 1,
                  evidence_verification_rate: 1,
                  hours_to_resolve: 12,
                  summary: 'Resolved cleanly',
                  reasons: [],
                  limitations: [],
                  computed_at: '2026-12-10T00:00:00Z',
                })),
                error: null,
              }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return chain;
      },
    };

    const clRes = await loadClosedLoopBatchSummaries(clSb, ids, { env: { RIVET_CLOSED_LOOP_ENABLED: 'true' } });
    expect(clRes.status).toBe('ready');
    if (clRes.status === 'ready') {
      expect(Object.keys(clRes.data.effectivenessByIncident)).toHaveLength(260);
    }
    expect(seenIds.size).toBe(260);
  });
});
