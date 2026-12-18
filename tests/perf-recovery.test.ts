import { describe, it, expect, vi, beforeEach } from 'vitest';
import { currentUser, toCurrentUser, type UserProfile } from '@/lib/permissions';
import { computeDashboard } from '@/lib/dashboard';
import { hydrate } from '@/lib/scout/store';
import { getComparison } from '@/ml/data';

describe('Performance recovery regressions', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('toCurrentUser matches currentUser exactly and fails closed for non-staff / unverified accounts', async () => {
    const baseProfile: UserProfile = {
      id: 'u-staff-1',
      name: 'Priya Store Ops',
      email: 'priya@rivet.local',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      auth_provider: 'email',
      is_active: true,
      scope_region: 'South',
      store_id: 'store-1',
      city: 'Bengaluru',
      department: 'Cold Chain',
      company_id: null,
      designation: null,
      scope_review_required: false,
    };

    expect(toCurrentUser(baseProfile)).toEqual({
      id: 'u-staff-1',
      name: 'Priya Store Ops',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      scope_region: 'South',
      store_id: 'store-1',
      company_id: null,
      designation: null,
      scope_review_required: false,
    });

    expect(toCurrentUser({ ...baseProfile, account_type: 'customer' })).toBeNull();
    expect(toCurrentUser({ ...baseProfile, account_type: 'unassigned' })).toBeNull();
    expect(toCurrentUser({ ...baseProfile, role: 'viewer' })).toBeNull();
    expect(toCurrentUser({ ...baseProfile, email_verified: false })).toBeNull();
    expect(toCurrentUser({ ...baseProfile, account_status: 'pending' })).toBeNull();
    expect(toCurrentUser({ ...baseProfile, is_active: false })).toBeNull();

    const sb: any = {
      auth: {
        getUser: async () => ({
          data: {
            user: {
              id: baseProfile.id,
              email: baseProfile.email,
              email_confirmed_at: '2026-12-01T00:00:00Z',
              app_metadata: { provider: 'email' },
            },
          },
        }),
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: baseProfile, error: null }),
          }),
        }),
      }),
    };
    expect(await currentUser(sb)).toEqual(toCurrentUser(baseProfile));
  });

  it('/api/notifications GET queries auth.getUser and users at most once per request', async () => {
    let authCalls = 0;
    let userQueries = 0;

    const fakeSb: any = {
      auth: {
        getUser: async () => {
          authCalls++;
          return {
            data: {
              user: {
                id: 'u-analyst-1',
                email: 'analyst@rivet.local',
                email_confirmed_at: '2026-12-01T00:00:00Z',
                app_metadata: { provider: 'email' },
              },
            },
          };
        },
      },
      from: (table: string) => {
        if (table === 'users') {
          userQueries++;
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    name: 'Ananya',
                    email: 'analyst@rivet.local',
                    role: 'analyst',
                    account_status: 'approved',
                    account_type: 'staff',
                    email_verified: true,
                    auth_provider: 'email',
                    is_active: true,
                    scope_region: 'South',
                    store_id: null,
                    city: 'Chennai',
                    department: 'Operations',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'notifications') {
          return {
            select: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      },
    };

    vi.doMock('@/lib/supabase/server', () => ({
      serverClient: vi.fn(async () => fakeSb),
    }));

    const { GET } = await import('@/app/api/notifications/route');
    const res = await GET();
    expect(res.status).toBe(200);
    expect(authCalls).toBe(1);
    expect(userQueries).toBe(1);
  });

  it('coalesces concurrent getComparison calls onto a single cached result', async () => {
    const [a, b] = await Promise.all([getComparison(), getComparison()]);
    expect(a).toBe(b);
    expect(a).toHaveLength(4);
  }, 30000);

  it('computeDashboard single-pass handles large feedback volumes without stack overflow and computes exact previousFeedback', () => {
    const from = new Date('2026-11-10T00:00:00Z');
    const to = new Date('2026-11-20T00:00:00Z');
    const feedback = [
      { ts: '2026-11-01T10:00:00Z', region: 'South' },
      { ts: '2026-11-05T10:00:00Z', region: 'South' },
      ...Array.from({ length: 5000 }, (_, i) => ({
        ts: `2026-11-${String(10 + (i % 10)).padStart(2, '0')}T12:00:00Z`,
        region: i % 2 === 0 ? 'South' : 'North',
      })),
    ];
    const dash = computeDashboard({
      incidents: [],
      feedback,
      stores: [
        { store_code: 'CHN-01', store_name: 'Demo Mart Chennai 1', region: 'South' },
        { store_code: 'DEL-01', store_name: 'Demo Mart Delhi 1', region: 'North' },
      ],
      from,
      to,
    });
    expect(dash.metrics.feedbackProcessed).toBe(5000);
    expect(dash.metrics.previousFeedback).toBe(2);
    expect(dash.regions.find((r) => r.region === 'South')?.feedback).toBe(2500);
    expect(dash.regions.find((r) => r.region === 'North')?.feedback).toBe(2500);
  });

  it('hydrate fetches cited feedback and incidents in parallel without losing citations', async () => {
    const tablesHit: string[] = [];
    const fakeSb: any = {
      from: (table: string) => {
        tablesHit.push(table);
        return {
          select: () => ({
            in: async () => ({
              data:
                table === 'feedback'
                  ? [{ id: 'f1', original_text: 'AC off', channel: 'online_review', timestamp: '2026-11-12T10:00:00Z', language: 'en' }]
                  : [{ id: 'i1', title: 'AC fault', status: 'new', severity: 'high', stores: { store_code: 'PUN-02' } }],
            }),
          }),
        };
      },
    };
    const res = await hydrate(fakeSb, [
      {
        summary: 'Summary',
        findings: [
          {
            claim: 'AC off in Pune',
            evidence: { excerptIds: ['f1'], incidentIds: ['i1'] },
          },
        ],
        followUps: [],
      } as any,
    ]);
    expect(tablesHit).toContain('feedback');
    expect(tablesHit).toContain('incidents');
    expect(res.feedback.get('f1')?.text).toBe('AC off');
    expect(res.incidents.get('i1')?.store_code).toBe('PUN-02');
  });
});
