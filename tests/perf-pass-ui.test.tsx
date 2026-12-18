// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AsyncAiBriefPanel } from '@/components/AsyncAiBriefPanel';
import { POST as briefPost } from '@/app/api/ai/portfolio-brief/route';
import { clearScopedBriefCache } from '@/lib/ai/brief-cache';

let mockCurrentUser: any = null;
const mockLoadIncidents = vi.fn(async () => []);

vi.mock('@/lib/supabase/server', () => ({
  serverClient: async () => ({
    rpc: async () => ({ data: [], error: null }),
    from: () => ({
      select: () => ({
        neq: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    }),
  }),
}));

vi.mock('@/lib/permissions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/permissions')>('@/lib/permissions');
  return {
    ...actual,
    currentUser: async () => mockCurrentUser,
  };
});

vi.mock('@/lib/dashboard', () => ({
  loadIncidents: () => mockLoadIncidents(),
  loadStores: async () => [],
}));

vi.mock('@/lib/ai/orchestrator', () => ({
  orchestratePortfolioBriefAsync: vi.fn(async ({ scopeName }: { scopeName: string }) => ({
    scopeLabel: scopeName,
    mode: 'rules-fallback',
    providerNote: `Scoped brief for ${scopeName}`,
    insufficientData: false,
    incidentLinks: [],
    questions: {
      whatIsHappening: `Status for ${scopeName}`,
      whyDetected: 'Baseline threshold crossed.',
      supportingEvidence: { summary: '3 reports', quotes: [] },
      needsAttention: '0 overdue',
      recommendedAction: 'Inspect unit.',
      recommendedOwner: 'Assign owner.',
    },
    epistemic: {
      observedFacts: ['1 active incident'],
      mlPredictions: null,
      aiHypotheses: [{ text: 'Check equipment.', source: 'rules', insufficient: false }],
      recommendedActions: ['Inspect unit.'],
    },
  })),
}));

describe('Non-blocking AsyncAiBriefPanel & scoped /api/ai/portfolio-brief cache', () => {
  beforeEach(() => {
    clearScopedBriefCache();
    mockLoadIncidents.mockClear();
    vi.restoreAllMocks();
  });

  it('shows immediate loading skeleton, recovers via Retry on error, and renders brief without blocking', async () => {
    let attempt = 0;
    const fetchMock = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        return {
          ok: false,
          json: async () => ({ ok: false, error: 'Brief timed out' }),
        } as any;
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          brief: {
            scopeLabel: 'South Region',
            mode: 'ai-assisted',
            providerNote: 'AI summary ready',
            insufficientData: false,
            incidentLinks: [],
            questions: {
              whatIsHappening: '2 active incidents in South Region.',
              whyDetected: 'Chiller alerts raised.',
              supportingEvidence: { summary: '5 reports', quotes: [] },
              needsAttention: '0 overdue',
              recommendedAction: 'Check freezer seal.',
              recommendedOwner: 'Meera owns top issue.',
            },
            epistemic: {
              observedFacts: ['2 active incidents'],
              mlPredictions: null,
              aiHypotheses: [{ text: 'Compressor wear may cause drift.', source: 'ai', insufficient: false }],
              recommendedActions: ['Check freezer seal.'],
            },
          },
        }),
      } as any;
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<AsyncAiBriefPanel userId="u-south-1" surface="dashboard" region="South" range="30d" />);
    expect(screen.getByTestId('ai-brief-skeleton')).toBeInTheDocument();

    expect(await screen.findByTestId('ai-brief-error')).toBeInTheDocument();
    expect(screen.getByText(/Brief timed out/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.getByTestId('ai-orchestration-panel')).toBeInTheDocument();
    });
    expect(screen.getByText(/2 active incidents in South Region/i)).toBeInTheDocument();
  });

  it('isolates cached portfolio briefs per user and region scope (no cross-user cache leakage)', async () => {
    mockCurrentUser = null;
    const unauth = await briefPost(
      new Request('http://localhost/api/ai/portfolio-brief', { method: 'POST', body: '{}' }),
    );
    expect(unauth.status).toBe(401);

    mockCurrentUser = { id: 'user-south', role: 'manager', scope_region: 'South', store_id: null };
    const r1 = await briefPost(
      new Request('http://localhost/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ surface: 'dashboard', range: '30d' }),
      }),
    );
    const j1 = await r1.json();
    expect(j1.ok).toBe(true);
    expect(j1.cached).toBe(false);
    expect(j1.brief.scopeLabel).toBe('South Region');

    // Same user hits safe per-user cache
    const r2 = await briefPost(
      new Request('http://localhost/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ surface: 'dashboard', range: '30d' }),
      }),
    );
    const j2 = await r2.json();
    expect(j2.cached).toBe(true);

    // Different user / region must NOT reuse user-south's cached brief
    mockCurrentUser = { id: 'user-north', role: 'manager', scope_region: 'North', store_id: null };
    const r3 = await briefPost(
      new Request('http://localhost/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ surface: 'dashboard', range: '30d' }),
      }),
    );
    const j3 = await r3.json();
    expect(j3.ok).toBe(true);
    expect(j3.cached).toBe(false);
    expect(j3.brief.scopeLabel).toBe('North Region');
  });
});
