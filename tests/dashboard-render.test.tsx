// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import Dashboard from '@/app/(app)/dashboard/page';
import {
  TrendChartImpl,
  SeverityChartImpl,
  DepartmentChartImpl,
  SimpleBarImpl,
} from '@/components/ChartsImpl';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={String(href)} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/lib/i18n-server', () => ({
  getServerTranslations: async () => {
    const { getTranslations } = await import('@/lib/i18n-core');
    return { locale: 'en', t: getTranslations('en') };
  },
}));

vi.mock('@/lib/supabase/server', () => ({
  serverClient: async () => ({
    rpc: async () => ({ data: [{ id: 'u1', name: 'Rehman Admin', role: 'admin' }], error: null }),
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        in: () => chain,
        not: () => chain,
        gte: () => chain,
        lte: () => chain,
        order: () => chain,
        limit: () => chain,
        range: () => Promise.resolve({ data: [], error: null }),
        maybeSingle: () =>
          Promise.resolve(
            table === 'companies'
              ? { data: { id: 'c1', name: 'RIVET Retail Network', company_code: 'RIVET-CORE' }, error: null }
              : { data: null, error: null },
          ),
        then: (resolve: any) => resolve({ data: [], count: 0, error: null }),
      };
      return chain;
    },
  }),
}));

vi.mock('@/lib/permissions', async (orig) => {
  const actual = await orig<typeof import('@/lib/permissions')>();
  return {
    ...actual,
    currentUser: async () => ({
      id: 'u1',
      name: 'Rehman Admin',
      email: 'rehman@rivet.test',
      role: 'admin',
      company_id: 'c1',
      store_id: null,
      scope_region: null,
    }),
  };
});

vi.mock('@/app/ops-actions', () => ({
  assignAction: vi.fn(async () => ({ ok: true })),
  statusAction: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/lib/dashboard', async (orig) => {
  const actual = await orig<typeof import('@/lib/dashboard')>();
  return {
    ...actual,
    loadStores: async () => [
      { id: 's1', company_id: 'c1', store_code: 'BLR-01', store_name: 'Saffron Indiranagar', region: 'South', city: 'Bengaluru' },
    ],
    loadDashboard: async () => ({
      workflow: { p1: 1, p2: 0, overdueTasks: 0, awaitingVerification: 0, attentionStores: 1, unassignedUrgent: 1 },
      dueByIncident: {},
      overdueIncidentIds: [],
      attention: [
        {
          id: 'inc-1',
          title: 'Dairy chiller drift',
          category: 'refrigeration',
          severity: 'critical',
          status: 'new',
          region: 'South',
          department: 'Cold Chain',
          store_id: 's1',
          store_code: 'BLR-01',
          store_name: 'Saffron Indiranagar',
          first_detected_at: '2026-12-18T10:00:00Z',
          last_observed_at: '2026-12-18T11:00:00Z',
          observed_count: 3,
          baseline_count: 0.5,
          anomaly_score: 4.2,
          corroboration_score: 0.9,
          is_signal: true,
          signal_detected_at: '2026-12-18T11:00:00Z',
          detection_lead_hours: 4,
          priority_score: 92,
          resolved_at: null,
          assigned_to: null,
          summary: null,
          priority: 'P1',
          system_priority: 'P1',
          priority_reason: 'Repeated refrigeration alerts',
          priority_overridden: false,
          verification_status: 'not_submitted',
        },
      ],
      priorityMix: [{ name: 'P1', value: 1 }],
      hotspots: [{ name: 'Saffron Indiranagar', value: 1 }],
      resolvedVsActive: [{ name: 'Active', value: 1 }, { name: 'Resolved', value: 0 }],
      metrics: {
        feedbackProcessed: 15,
        activeIncidents: 1,
        criticalIncidents: 1,
        emergingSignals: 1,
        affectedStores: 1,
        resolvedIncidents: 0,
        resolutionRate: 0,
        previousFeedback: 10,
        avgResolutionHours: null,
        resolutionSample: 0,
        avgLeadHours: 4,
        leadSample: 1,
        leadPopulation: 1,
      },
      network: { total: 1, critical: 1, attention: 0, healthy: 0 },
      trend: [{ date: '2026-12-18', feedback: 15, incidents: 1 }],
      severity: [{ name: 'critical', value: 1 }],
      departments: [{ name: 'Cold Chain', value: 1 }],
      signals: [
        {
          id: 'inc-1',
          category: 'refrigeration',
          store_code: 'BLR-01',
          observed_count: 3,
          baseline_count: 0.5,
          anomaly_score: 4.2,
          priority_score: 92,
          last_observed_at: '2026-12-18T11:00:00Z',
        } as any,
      ],
      criticalFeed: [],
      regions: [{ region: 'South', stores: 1, feedback: 15, active: 1, critical: 1, signals: 1, status: 'critical' }],
    }),
  };
});

describe('/dashboard full Server + Client render', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          brief: {
            scopeLabel: 'Authorized Network',
            mode: 'rules-fallback',
            providerNote: 'Rules narrative',
            insufficientData: false,
            incidentLinks: [{ id: 'inc-1', title: 'Dairy chiller drift', priority: 'P1', storeCode: 'BLR-01' }],
            questions: {
              whatIsHappening: '1 active incident.',
              whyDetected: 'Baseline exceeded.',
              supportingEvidence: { summary: '3 reports', quotes: [] },
              needsAttention: '1 unassigned.',
              recommendedAction: 'Assign Cold Chain owner.',
              recommendedOwner: 'Assign owner.',
            },
            epistemic: {
              observedFacts: ['1 critical incident'],
              mlPredictions: null,
              aiHypotheses: [{ text: 'Check compressor.', source: 'rules', insufficient: false }],
              recommendedActions: ['Inspect chiller.'],
            },
          },
        }),
      })),
    );
  });

  it('renders Command Center Server + Client components without throwing', async () => {
    const ui = await Dashboard({ searchParams: Promise.resolve({}) });
    render(ui);
    expect(screen.getByTestId('op-status')).toBeInTheDocument();
    expect(screen.getByTestId('company-qr-poster')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('ai-orchestration-panel')).toBeInTheDocument());
  });

  it('renders ChartsImpl charts cleanly including empty/edge data', () => {
    const { container } = render(
      <div>
        <TrendChartImpl data={[{ date: '2026-12-18', feedback: 4, incidents: 1 }]} />
        <SeverityChartImpl data={[{ name: 'critical', value: 2 }]} />
        <DepartmentChartImpl data={[{ name: 'Cold Chain', value: 2 }]} />
        <SimpleBarImpl data={[{ name: 'P1', value: 1 }]} label="Priority" />
        <TrendChartImpl data={[] as any} />
      </div>,
    );
    expect(container.querySelectorAll('[role="img"]').length).toBeGreaterThanOrEqual(4);
  });
});
