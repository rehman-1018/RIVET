import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  user: {
    id: 'user-mgr-1',
    name: 'Store 1 Manager',
    role: 'manager',
    account_status: 'approved',
    account_type: 'staff' as const,
    email_verified: true,
    company_id: 'comp-a',
    store_id: 'store-a1',
    scope_region: 'South',
  },
  stores: [{ id: 'store-a1', company_id: 'comp-a', store_code: 'ALP-01', store_name: 'Alpha South', region: 'South' }],
}));

function makeMockSupabase() {
  return {
    auth: {
      getUser: async () => ({
        data: { user: { id: state.user.id, email: 'mgr@alpha.test', email_confirmed_at: '2026-12-01T00:00:00Z' } },
        error: null,
      }),
    },
    rpc: async () => ({ data: [], error: null }),
    from: () => ({
      select: () => ({
        neq: () => ({
          limit: async () => ({ data: [], error: null }),
        }),
      }),
    }),
  };
}

vi.mock('@/lib/supabase/server', () => ({
  serverClient: async () => makeMockSupabase(),
  createClient: async () => makeMockSupabase(),
}));

vi.mock('@/lib/permissions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/permissions')>('@/lib/permissions');
  return {
    ...actual,
    authorize: async () => ({ ok: true as const, user: state.user }),
    currentUser: async () => state.user,
    currentProfile: async () => ({ ...state.user, email: 'mgr@alpha.test', auth_provider: 'email', is_active: true, designation: 'Manager', scope_review_required: false, city: 'Bengaluru', department: 'Store Operations' }),
  };
});

vi.mock('@/lib/dashboard', async () => {
  const actual = await vi.importActual<typeof import('@/lib/dashboard')>('@/lib/dashboard');
  return {
    ...actual,
    loadStores: async () => state.stores,
    loadIncidents: async () => [],
    loadOverdueMap: async () => new Map(),
    loadFeedbackCount: async () => 0,
    loadTeam: async () => [],
  };
});

vi.mock('@/lib/ai/orchestrator', () => ({
  orchestratePortfolioBriefAsync: async ({ scopeName }: { scopeName: string }) => ({
    scopeLabel: scopeName,
    mode: 'rules-fallback',
    providerNote: 'ok',
    insufficientData: true,
    incidentLinks: [],
    questions: {
      whatIsHappening: 'none',
      whyDetected: 'none',
      supportingEvidence: { summary: 'none', quotes: [] },
      needsAttention: '0',
      recommendedAction: 'monitor',
      recommendedOwner: 'none',
    },
    epistemic: { observedFacts: [], mlPredictions: null, aiHypotheses: [], recommendedActions: [] },
  }),
}));

import { POST as postPortfolioBrief } from '@/app/api/ai/portfolio-brief/route';
import { GET as exportBrief } from '@/app/(app)/brief/export/route';

describe('Gate 3 HTTP route scope parameter guards', () => {
  beforeEach(() => {
    state.user = {
      id: 'user-mgr-1',
      name: 'Store 1 Manager',
      role: 'manager',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      company_id: 'comp-a',
      store_id: 'store-a1',
      scope_region: 'South',
    };
    state.stores = [
      { id: 'store-a1', company_id: 'comp-a', store_code: 'ALP-01', store_name: 'Alpha South', region: 'South' },
    ];
  });

  it('rejects cross-store and cross-company query parameters on POST /api/ai/portfolio-brief with 403', async () => {
    const denied = await postPortfolioBrief(
      new NextRequest('http://localhost:3000/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ store: 'BET-01' }),
      }),
    );
    expect(denied.status).toBe(403);
    const body = await denied.json();
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/outside your authorized company scope/i);

    const allowed = await postPortfolioBrief(
      new NextRequest('http://localhost:3000/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ store: 'ALP-01' }),
      }),
    );
    expect(allowed.status).toBe(200);
  });

  it('rejects cross-store and cross-company query parameters on GET /brief/export with 403', async () => {
    const denied = await exportBrief(new NextRequest('http://localhost:3000/brief/export?store=BET-01'));
    expect(denied.status).toBe(403);

    const deniedRegion = await exportBrief(new NextRequest('http://localhost:3000/brief/export?region=North'));
    expect(deniedRegion.status).toBe(403);

    const allowed = await exportBrief(new NextRequest('http://localhost:3000/brief/export?store=ALP-01'));
    expect(allowed.status).toBe(200);
  });

  it('rejects Company Admin probing another company store code with 403 outside_company', async () => {
    state.user = { ...state.user, role: 'admin', store_id: null as any, scope_region: null as any };
    const denied = await postPortfolioBrief(
      new NextRequest('http://localhost:3000/api/ai/portfolio-brief', {
        method: 'POST',
        body: JSON.stringify({ store: 'ORION-99' }),
      }),
    );
    expect(denied.status).toBe(403);
    const body = await denied.json();
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/outside your authorized company scope/i);
  });
});
