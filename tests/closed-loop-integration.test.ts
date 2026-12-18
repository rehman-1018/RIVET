import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { closedLoopEnabled } from '@/lib/env';
import {
  CLOSED_LOOP_DISABLED_REASON,
  CLOSED_LOOP_UNAVAILABLE_REASON,
  isMissingStage10SchemaError,
} from '@/lib/closed-loop/config';
import {
  loadClosedLoopBatchSummaries,
  loadCrossStoreAdvisories,
  loadIncidentClosedLoopContext,
  loadOperationalRiskWatch,
} from '@/lib/closed-loop/repo';
import {
  runClosedLoopWorkerTick,
  syncClosedLoopAfterIngest,
  syncClosedLoopOnResolution,
} from '@/lib/closed-loop/service';
import { decideActionRecommendation, mapDbError, reviewRecurrenceLink, Schemas, type Rpc } from '@/lib/ops';
import { planQuestion } from '@/lib/scout/plan';
import { buildAnswer } from '@/lib/scout/investigate';
import { AnswerSchema } from '@/lib/scout/types';
import { scoutDataFromSeed } from './helpers/scout-data';

const INC_ID = '00000000-0000-4000-8000-000000000101';
const LINK_ID = '00000000-0000-4000-8000-000000000201';
const REC_ID = '00000000-0000-4000-8000-000000000301';

function createQueryChain(result: { data: any; error: any }) {
  const chain: any = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    neq: vi.fn(() => chain),
    in: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    lte: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    range: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    insert: vi.fn(async () => result),
    upsert: vi.fn(() => chain),
    then(onFulfilled: any, onRejected?: any) {
      return Promise.resolve(result).then(onFulfilled, onRejected);
    },
  };
  return chain;
}

describe('Closed-Loop Phase 3B-2B feature gate and graceful fallback', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('keeps Closed-Loop disabled by default and executes zero DB queries when disabled', async () => {
    vi.stubEnv('RIVET_CLOSED_LOOP_ENABLED', '');
    expect(closedLoopEnabled()).toBe(false);

    const fromSpy = vi.fn(() => {
      throw new Error('DB should not be queried while Stage 10 is disabled');
    });
    const rpcSpy = vi.fn(() => {
      throw new Error('RPC should not be called while Stage 10 is disabled');
    });
    const mockSb = { from: fromSpy, rpc: rpcSpy } as any;

    const [ctx, batch, adv, rw, sIngest, sRes, sTick] = await Promise.all([
      loadIncidentClosedLoopContext(mockSb, INC_ID),
      loadClosedLoopBatchSummaries(mockSb, [INC_ID]),
      loadCrossStoreAdvisories(mockSb),
      loadOperationalRiskWatch(mockSb),
      syncClosedLoopAfterIngest(mockSb),
      syncClosedLoopOnResolution(mockSb, INC_ID),
      runClosedLoopWorkerTick(mockSb),
    ]);

    expect(ctx).toEqual({ status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON });
    expect(batch).toEqual({ status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON });
    expect(adv).toEqual({ status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON });
    expect(rw).toEqual({ status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON });
    expect(sIngest.status).toBe('disabled');
    expect(sRes.status).toBe('disabled');
    expect(sTick.status).toBe('disabled');
    expect(fromSpy).not.toHaveBeenCalled();
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it('returns typed unavailable state (never zeros or raw SQL) when Stage 10 tables or RPCs are missing', async () => {
    const missingTableErr = {
      code: 'PGRST205',
      message: "Could not find the table 'public.incident_effectiveness' in the schema cache",
    };
    const missingRpcErr = {
      code: 'PGRST202',
      message: 'Could not find the function public.get_cross_store_advisories() in the schema cache',
    };

    expect(isMissingStage10SchemaError(missingTableErr)).toBe(true);
    expect(isMissingStage10SchemaError(missingRpcErr)).toBe(true);
    expect(mapDbError(missingRpcErr)).toEqual({
      kind: 'schema',
      error: 'Closed-Loop database foundation (Stage 10 migration) is not initialized yet.',
    });

    const mockSb = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness' || table === 'recurrence_links' || table === 'action_recommendations') {
          return createQueryChain({ data: null, error: missingTableErr });
        }
        return createQueryChain({ data: [], error: null });
      }),
      rpc: vi.fn(async () => ({ data: null, error: missingRpcErr })),
    } as any;

    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const ctx = await loadIncidentClosedLoopContext(mockSb, INC_ID, { env });
    const batch = await loadClosedLoopBatchSummaries(mockSb, [INC_ID], { env });
    const adv = await loadCrossStoreAdvisories(mockSb, { env });
    const sIngest = await syncClosedLoopAfterIngest(mockSb, { env });
    const sRes = await syncClosedLoopOnResolution(mockSb, INC_ID, { env });
    const sTick = await runClosedLoopWorkerTick(mockSb, { env });

    expect(ctx).toEqual({ status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON });
    expect(batch).toEqual({ status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON });
    expect(adv).toEqual({ status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON });
    expect(sIngest.status).toBe('unavailable');
    expect(sRes.status).toBe('unavailable');
    expect(sTick.status).toBe('unavailable');
    // Verify no SQL identifier leaked into user-facing reason
    expect(ctx.status === 'unavailable' && ctx.reason).not.toMatch(/SELECT|FROM|schema cache/i);
  });
});

describe('Background persistence fault isolation & duplicate protection', () => {
  it('never throws or breaks callers when Stage 10 background persistence throws or fails', async () => {
    const crashingAdmin = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness') {
          return createQueryChain({ data: null, error: null });
        }
        throw new Error('simulated transient connection failure');
      }),
    } as any;

    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const ingestOut = await syncClosedLoopAfterIngest(crashingAdmin, { env });
    const resolveOut = await syncClosedLoopOnResolution(crashingAdmin, INC_ID, { env });
    const workerOut = await runClosedLoopWorkerTick(crashingAdmin, { env });

    expect(ingestOut.status).toBe('failed');
    expect(resolveOut.status).toBe('failed');
    expect(workerOut.status).toBe('failed');
  });

  it('skips duplicate recommendations and uses idempotent upsert on recurrence_links', async () => {
    const recUpsertCalls: any[] = [];
    const recActionInsertCalls: any[] = [];

    const activeInc = {
      id: INC_ID,
      title: 'Refrigeration warm again at CHN-03',
      category: 'refrigeration',
      severity: 'high',
      priority: 'high',
      department: 'Store Operations',
      status: 'new',
      store_id: '00000000-0000-4000-8000-000000000901',
      region: 'South',
      observed_count: 5,
      first_detected_at: '2026-12-10T10:00:00.000Z',
      last_observed_at: '2026-12-11T10:00:00.000Z',
      summary: 'Chiller unit running warm in dairy aisle',
      stores: { store_code: 'CHN-03', store_name: 'Chennai 3' },
    };

    const resolvedPrior = {
      id: '00000000-0000-4000-8000-000000000100',
      title: 'Chiller warm at CHN-03',
      category: 'refrigeration',
      department: 'Store Operations',
      status: 'resolved',
      store_id: '00000000-0000-4000-8000-000000000901',
      region: 'South',
      first_detected_at: '2026-11-25T10:00:00.000Z',
      resolved_at: '2026-11-27T10:00:00.000Z',
      verified_by: '00000000-0000-4000-8000-000000000801',
      resolution_note: 'Cleaned coils',
      resolution_exception: null,
      verification_status: 'verified',
      summary: 'Chiller temperature high in dairy aisle',
      stores: { store_code: 'CHN-03' },
    };

    let existingRecsReturned: any[] = [];
    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness') return createQueryChain({ data: [], error: null });
        if (table === 'incidents') {
          // Differentiate active vs resolved calls cleanly by returning both appropriately via query inspect
          const c = createQueryChain({ data: [activeInc], error: null });
          c.eq = vi.fn((col: string, val: string) => {
            if (col === 'status' && val === 'resolved') return createQueryChain({ data: [resolvedPrior], error: null });
            return c;
          });
          return c;
        }
        if (table === 'stores') {
          return createQueryChain({
            data: [{ id: activeInc.store_id, store_code: 'CHN-03', store_name: 'Chennai 3', region: 'South', city: 'Chennai', metadata: {} }],
            error: null,
          });
        }
        if (table === 'actions' || table === 'incident_feedback') return createQueryChain({ data: [], error: null });
        if (table === 'recurrence_links') {
          const c = createQueryChain({ data: [], error: null });
          c.upsert = vi.fn((rows: any, options: any) => {
            recUpsertCalls.push({ rows, options });
            return Promise.resolve({ error: null });
          });
          return c;
        }
        if (table === 'action_recommendations') {
          const c = createQueryChain({ data: existingRecsReturned, error: null });
          c.insert = vi.fn(async (rows: any) => {
            recActionInsertCalls.push(rows);
            return { error: null };
          });
          return c;
        }
        return createQueryChain({ data: [], error: null });
      }),
    } as any;

    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const first = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(first.status).toBe('completed');
    expect(recUpsertCalls[0]?.options).toEqual({
      onConflict: 'incident_id,prior_incident_id',
      ignoreDuplicates: true,
    });
    expect(recActionInsertCalls).toHaveLength(1);

    // Second run with recommendation already persisted -> must not duplicate action_recommendations
    existingRecsReturned = [{ incident_id: INC_ID }];
    const second = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(second.recommendationsInserted).toBe(0);
    expect(recActionInsertCalls).toHaveLength(1);
  });
});

describe('Authorization, scope isolation, and Scout retrieval intents', () => {
  it('enforces manager permission and UUID validation before calling recurrence/recommendation RPCs', async () => {
    const rpc: Rpc = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: '42501', message: 'permission denied: manager role required' },
      })),
    };

    const badUuid = await reviewRecurrenceLink(rpc, {
      linkId: 'not-a-uuid',
      decision: 'confirmed',
      reopenPrior: false,
    });
    expect(badUuid.ok).toBe(false);
    if (!badUuid.ok) expect(badUuid.kind).toBe('validation');

    const unauthRecurrence = await reviewRecurrenceLink(rpc, {
      linkId: LINK_ID,
      decision: 'confirmed',
      reopenPrior: false,
      reason: 'Analyst attempted confirm',
    });
    expect(unauthRecurrence).toEqual({
      ok: false,
      kind: 'permission',
      error: 'Not permitted, or the record no longer exists.',
    });

    const unauthDecision = await decideActionRecommendation(rpc, {
      recommendationId: REC_ID,
      decision: 'approved',
      assigneeId: '',
      priority: 'high',
      dueDate: '',
      note: 'Unauthorized user attempt',
    });
    expect(unauthDecision).toEqual({
      ok: false,
      kind: 'permission',
      error: 'Not permitted, or the record no longer exists.',
    });
  });

  it('preserves aggregate cross-store out-of-scope counts without exposing out-of-scope store IDs', async () => {
    const mockSb = {
      rpc: vi.fn(async () => ({
        data: [
          {
            cluster_id: 'cl-1',
            category: 'billing_payment',
            department: 'Digital',
            total_store_count: 5,
            visible_store_count: 2,
            out_of_scope_peer_count: 3,
            visible_incident_ids: [INC_ID],
            visible_store_codes: ['BLR-02', 'CHN-03'],
            window_start_at: '2026-12-09T00:00:00.000Z',
            window_end_at: '2026-12-11T00:00:00.000Z',
            confidence: 'moderate',
            shared_terms: ['upi', 'timeout'],
            possible_shared_causes: ['Shared gateway latency across multiple branches'],
            limitations: ['Three peer stores are outside your regional scope'],
          },
        ],
        error: null,
      })),
    } as any;

    const res = await loadCrossStoreAdvisories(mockSb, { env: { RIVET_CLOSED_LOOP_ENABLED: 'true' } });
    expect(res.status).toBe('ready');
    if (res.status === 'ready') {
      expect(res.data[0].visible_store_codes).toEqual(['BLR-02', 'CHN-03']);
      expect(res.data[0].out_of_scope_peer_count).toBe(3);
      expect(Object.keys(res.data[0])).not.toContain('all_store_ids');
    }
  });

  it('routes Scout effectiveness and recurrence intents safely with citation validation and honest disabled states', async () => {
    const D = scoutDataFromSeed();
    expect(planQuestion('Did the refrigeration fix work after resolution?', D.stores).ok).toBe(true);
    const pEff = planQuestion('Did the refrigeration fix work after resolution?', D.stores);
    if (pEff.ok) expect(pEff.plan.intent).toBe('effectiveness');
    const pRec = planQuestion('Is billing payment a recurring issue in Bengaluru?', D.stores);
    if (pRec.ok) expect(pRec.plan.intent).toBe('recurrence');

    // Without Stage 10 ready -> returns honest insufficient response, never fabricates metrics
    const disabledEff = await buildAnswer('Did the refrigeration fix work after resolution?', D);
    expect(disabledEff.findings).toHaveLength(0);
    expect(disabledEff.insufficient).toMatch(/disabled or unavailable/i);

    // With Stage 10 ready -> produces schema & citation validated findings
    const chn = D.incidents.find((i) => i.store_code === 'CHN-03' && i.category === 'refrigeration')!;
    const DReady = {
      ...D,
      closedLoop: {
        status: 'ready' as const,
        data: {
          effectivenessByIncident: {
            [chn.id]: {
              incident_id: chn.id,
              window_days: 14,
              status: 'observed_improvement' as const,
              confidence: 'moderate' as const,
              summary: 'Complaints fell from 8 before resolution to 1 afterward (observational only).',
              observed_pre_days: 14,
              observed_post_days: 14,
              before_count: 8,
              after_count: 1,
              before_daily_rate: 0.57,
              after_daily_rate: 0.07,
              relative_change_pct: -87.5,
              store_post_activity_count: 4,
              linked_action_count: 1,
              manager_verified: true,
              used_exception: false,
              limitations: ['No equipment telemetry available.'],
              causal_claim_made: false,
              is_demo: true,
              evaluated_at: D.now,
            },
          },
          recurrencesByIncident: {
            [chn.id]: [
              {
                id: LINK_ID,
                incident_id: chn.id,
                prior_incident_id: '00000000-0000-4000-8000-000000000199',
                prior_title: 'Earlier CHN-03 chiller alert',
                category: 'refrigeration',
                prior_department: 'Store Operations',
                prior_resolved_at: '2026-10-15T10:00:00.000Z',
                days_since_resolution: 30,
                score: 0.78,
                confidence: 'moderate' as const,
                shared_terms: ['chiller', 'dairy'],
                match_reasons: ['Same store & category within 30 days'],
                explanation: 'Similar dairy chiller wording within 30 days at CHN-03.',
                review_status: 'pending' as const,
                reopened_prior: false,
                reviewed_at: null,
                review_note: null,
              },
            ],
          },
          recommendationsByIncident: {},
          advisories: [],
        },
      },
    };

    const effAnswer = await buildAnswer('Did the refrigeration fix work after resolution at CHN-03?', DReady);
    expect(AnswerSchema.safeParse(effAnswer).success).toBe(true);
    expect(effAnswer.findings).toHaveLength(1);
    expect(effAnswer.findings[0].facts.some((f) => /Post-resolution follow-up/i.test(f.text))).toBe(true);

    const recAnswer = await buildAnswer('Is refrigeration a recurring problem at CHN-03?', DReady);
    expect(AnswerSchema.safeParse(recAnswer).success).toBe(true);
    expect(recAnswer.findings).toHaveLength(1);
    expect(recAnswer.findings[0].facts.some((f) => /Recurrence candidate \(pending/i.test(f.text))).toBe(true);
  });

  it('keeps Closed-Loop server actions manager-gated, flag-gated, and pure engines free of DB clients', () => {
    const root = process.cwd();
    const actionsSrc = readFileSync(resolve(root, 'src/app/closed-loop-actions.ts'), 'utf8');
    expect(actionsSrc.trimStart().startsWith("'use server'")).toBe(true);
    expect(actionsSrc).not.toContain('adminClient');
    const exportedCount = (actionsSrc.match(/export async function \w+/g) ?? []).length;
    const manageChecks = (actionsSrc.match(/authorize\(sb, 'manage'\)/g) ?? []).length;
    const flagChecks = (actionsSrc.match(/closedLoopEnabled\(\)/g) ?? []).length;
    expect(exportedCount).toBe(2);
    expect(manageChecks).toBe(2);
    expect(flagChecks).toBe(2);

    for (const pureFile of ['effectiveness.ts', 'recurrence.ts', 'cross-store.ts', 'risk-watch.ts', 'action-advisor.ts']) {
      const pureSrc = readFileSync(resolve(root, 'src/lib/closed-loop', pureFile), 'utf8');
      expect(pureSrc).not.toMatch(/adminClient|serverClient|createClient|\.from\(/);
    }
  });
});

describe('Phase 3B-2D reliability, prior titles, confirmed recurrences, and sanitized errors', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('handles concurrent 23505 pending conflicts per incident without aborting sibling incidents, while reporting non-conflict DB errors cleanly', async () => {
    const INC_ID_2 = '00000000-0000-4000-8000-000000000102';
    const baseActive = (id: string, storeId: string, code: string) => ({
      id,
      title: `Billing failure at ${code}`,
      category: 'billing_payment',
      severity: 'high',
      priority: 'high',
      department: 'Digital',
      status: 'new',
      store_id: storeId,
      region: 'South',
      observed_count: 4,
      first_detected_at: '2026-12-10T10:00:00.000Z',
      last_observed_at: '2026-12-11T10:00:00.000Z',
      summary: 'UPI payment timeout at checkout',
      stores: { store_code: code, store_name: code },
    });

    const inserts: { incident_id: string; status: string }[] = [];
    let simulateUnrelatedFailure = false;
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness') return createQueryChain({ data: [], error: null });
        if (table === 'incidents') {
          const c = createQueryChain({
            data: [
              baseActive(INC_ID, '00000000-0000-4000-8000-000000000901', 'CHN-01'),
              baseActive(INC_ID_2, '00000000-0000-4000-8000-000000000902', 'BLR-02'),
            ],
            error: null,
          });
          c.eq = vi.fn((col: string, val: string) => {
            if (col === 'status' && val === 'resolved') return createQueryChain({ data: [], error: null });
            return c;
          });
          return c;
        }
        if (table === 'stores') return createQueryChain({ data: [], error: null });
        if (table === 'actions' || table === 'incident_feedback') return createQueryChain({ data: [], error: null });
        if (table === 'cross_store_clusters' || table === 'cross_store_cluster_members') {
          return createQueryChain({ data: null, error: null });
        }
        if (table === 'action_recommendations') {
          const c = createQueryChain({ data: [], error: null });
          c.insert = vi.fn(async (row: any) => {
            inserts.push({ incident_id: row.incident_id, status: row.status });
            if (row.incident_id === INC_ID) {
              return simulateUnrelatedFailure
                ? { error: { code: '42501', message: 'row-level security violation on secret_internal_table' } }
                : {
                    error: {
                      code: '23505',
                      message: 'duplicate key value violates unique constraint "action_recs_pending_uniq"',
                    },
                  };
            }
            return { error: null };
          });
          return c;
        }
        return createQueryChain({ data: [], error: null });
      }),
    } as any;

    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const mixed = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(mixed.status).toBe('completed');
    expect(mixed.recommendationsInserted).toBe(1);
    expect(inserts.every((r) => r.status === 'pending')).toBe(true);
    expect(inserts.map((r) => r.incident_id)).toEqual([INC_ID, INC_ID_2]);

    simulateUnrelatedFailure = true;
    const failed = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(failed.status).toBe('failed');
    expect(failed.errorCode).toBe('CL_RECOMMENDATION_WRITE_FAILED');
    expect(failed.recommendationsInserted).toBe(1);
    expect(failed.error).not.toMatch(/secret_internal_table|42501|row-level/i);
    expect(errSpy).toHaveBeenCalled();
  });

  it('enriches Time Lens batch recurrence links with prior titles via a single scoped batch query and preserves fallbacks', async () => {
    const PRIOR_VISIBLE = '00000000-0000-4000-8000-000000000701';
    const PRIOR_OUT_OF_SCOPE = '00000000-0000-4000-8000-000000000702';
    const PRIOR_MISSING = '00000000-0000-4000-8000-000000000703';
    let incidentBatchCalls = 0;

    const mockSb = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness' || table === 'action_recommendations') {
          return createQueryChain({ data: [], error: null });
        }
        if (table === 'recurrence_links') {
          return createQueryChain({
            data: [
              {
                id: 'r1',
                incident_id: INC_ID,
                prior_incident_id: PRIOR_VISIBLE,
                category: 'refrigeration',
                prior_resolved_at: '2026-11-20T00:00:00.000Z',
                days_since_resolution: 10,
                score: 0.85,
                confidence: 'strong',
                explanation: 'Match 1',
                review_status: 'pending',
                reopened_prior: false,
              },
              {
                id: 'r2',
                incident_id: INC_ID,
                prior_incident_id: PRIOR_OUT_OF_SCOPE,
                category: 'refrigeration',
                prior_resolved_at: '2026-11-18T00:00:00.000Z',
                days_since_resolution: 12,
                score: 0.72,
                confidence: 'moderate',
                explanation: 'Match 2',
                review_status: 'pending',
                reopened_prior: false,
              },
              {
                id: 'r3',
                incident_id: INC_ID,
                prior_incident_id: PRIOR_MISSING,
                category: 'refrigeration',
                prior_resolved_at: '2026-11-15T00:00:00.000Z',
                days_since_resolution: 15,
                score: 0.65,
                confidence: 'limited',
                explanation: 'Match 3',
                review_status: 'confirmed',
                reopened_prior: false,
              },
            ],
            error: null,
          });
        }
        if (table === 'incidents') {
          incidentBatchCalls++;
          // Caller RLS only returns PRIOR_VISIBLE; out-of-scope and missing priors are omitted
          return createQueryChain({
            data: [{ id: PRIOR_VISIBLE, title: 'Dairy freezer compressor fault at CHN-03' }],
            error: null,
          });
        }
        return createQueryChain({ data: [], error: null });
      }),
    } as any;

    const res = await loadClosedLoopBatchSummaries(mockSb, [INC_ID], {
      env: { RIVET_CLOSED_LOOP_ENABLED: 'true' },
    });
    expect(incidentBatchCalls).toBe(1);
    expect(res.status).toBe('ready');
    if (res.status === 'ready') {
      const links = res.data.recurrencesByIncident[INC_ID];
      expect(links).toHaveLength(3);
      expect(links[0].prior_title).toBe('Dairy freezer compressor fault at CHN-03');
      expect(links[1].prior_title).toBeNull();
      expect(links[2].prior_title).toBeNull();
    }
  });

  it('counts only confirmed same-store recurrence links in AdvisorHistoricalOutcome and stays resilient if recurrence lookup fails', async () => {
    const STORE_ID = '00000000-0000-4000-8000-000000000901';
    const R1 = '00000000-0000-4000-8000-000000000801';
    const R2 = '00000000-0000-4000-8000-000000000802';
    const R3 = '00000000-0000-4000-8000-000000000803';
    const insertedRecs: any[] = [];
    let failRecurrenceLookup = false;

    const makeResolved = (id: string) => ({
      id,
      title: 'Dairy chiller temperature high',
      category: 'refrigeration',
      department: 'Store Operations',
      status: 'resolved',
      store_id: STORE_ID,
      region: 'South',
      first_detected_at: '2026-11-10T00:00:00.000Z',
      resolved_at: '2026-11-11T00:00:00.000Z',
      verified_by: '00000000-0000-4000-8000-000000000999',
      resolution_note: 'Inspect door seals and compressor coils',
      resolution_exception: null,
      verification_status: 'approved',
      summary: 'Chiller door seal leak',
      stores: { store_code: 'CHN-03' },
    });

    const mockAdmin = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness') return createQueryChain({ data: [], error: null });
        if (table === 'incidents') {
          const c = createQueryChain({
            data: [
              {
                id: INC_ID,
                title: 'Dairy chiller warm at CHN-03',
                category: 'refrigeration',
                severity: 'high',
                priority: 'high',
                department: 'Store Operations',
                status: 'new',
                store_id: STORE_ID,
                region: 'South',
                observed_count: 5,
                first_detected_at: '2026-12-10T00:00:00.000Z',
                last_observed_at: '2026-12-11T00:00:00.000Z',
                summary: 'Chiller door seal leak',
                stores: { store_code: 'CHN-03', store_name: 'Chennai 3' },
              },
            ],
            error: null,
          });
          c.eq = vi.fn((col: string, val: string) => {
            if (col === 'status' && val === 'resolved') {
              return createQueryChain({ data: [makeResolved(R1), makeResolved(R2), makeResolved(R3)], error: null });
            }
            return c;
          });
          return c;
        }
        if (table === 'stores' || table === 'incident_feedback') return createQueryChain({ data: [], error: null });
        if (table === 'actions') {
          return createQueryChain({
            data: [
              { id: 'a1', incident_id: R1, title: 'Replace chiller door seal', description: 'Inspect and replace seal', department: 'Store Operations' },
              { id: 'a2', incident_id: R2, title: 'Replace chiller door seal', description: 'Inspect and replace seal', department: 'Store Operations' },
              { id: 'a3', incident_id: R3, title: 'Replace chiller door seal', description: 'Inspect and replace seal', department: 'Store Operations' },
            ],
            error: null,
          });
        }
        if (table === 'recurrence_links') {
          const c = createQueryChain({ data: [], error: null });
          // Emulate both confirmed/pending/dismissed rows so client filter must verify 'confirmed'
          c.eq = vi.fn(() =>
            failRecurrenceLookup
              ? createQueryChain({ data: null, error: { code: '57014', message: 'statement timeout' } })
              : createQueryChain({
                  data: [
                    { prior_incident_id: R1, store_id: STORE_ID, review_status: 'confirmed' },
                    { prior_incident_id: R2, store_id: STORE_ID, review_status: 'pending' },
                    { prior_incident_id: R3, store_id: STORE_ID, review_status: 'dismissed' },
                  ],
                  error: null,
                }),
          );
          return c;
        }
        if (table === 'action_recommendations') {
          const c = createQueryChain({ data: [], error: null });
          c.insert = vi.fn(async (row: any) => {
            insertedRecs.push(row);
            return { error: null };
          });
          return c;
        }
        return createQueryChain({ data: [], error: null });
      }),
    } as any;

    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const res = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(res.status).toBe('completed');
    const evRec = insertedRecs.find((r) => r.source_type === 'evidence_backed');
    expect(evRec).toBeDefined();
    expect(evRec.support_count).toBe(3);
    // Only R1 was confirmed recurring; pending R2 and dismissed R3 remain non-recurring
    expect(evRec.non_recurrence_count).toBe(2);

    insertedRecs.length = 0;
    failRecurrenceLookup = true;
    const safeRes = await syncClosedLoopAfterIngest(mockAdmin, { env });
    expect(safeRes.status).toBe('completed');
  });

  it('sanitizes worker error summaries and enforces 5-1000 character reopen reasons in Schemas.reviewRecurrence', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sensitiveAdmin = {
      from: vi.fn((table: string) => {
        if (table === 'incident_effectiveness') return createQueryChain({ data: null, error: null });
        throw new Error('SELECT password_hash FROM auth.users WHERE token=sb_secret_123');
      }),
    } as any;

    const env = { RIVET_CLOSED_LOOP_ENABLED: 'true' };
    const out = await syncClosedLoopAfterIngest(sensitiveAdmin, { env });
    expect(out.status).toBe('failed');
    expect(out.errorCode).toBe('CL_INGEST_SYNC_FAILED');
    expect(out.error).not.toMatch(/SELECT|auth\.users|sb_secret_123|password_hash/i);
    expect(errSpy).toHaveBeenCalled();

    expect(
      Schemas.reviewRecurrence.safeParse({
        linkId: LINK_ID,
        decision: 'confirmed',
        reopenPrior: false,
        reason: '',
      }).success,
    ).toBe(true);

    expect(
      Schemas.reviewRecurrence.safeParse({
        linkId: LINK_ID,
        decision: 'confirmed',
        reopenPrior: true,
        reason: 'ok',
      }).success,
    ).toBe(false);

    expect(
      Schemas.reviewRecurrence.safeParse({
        linkId: LINK_ID,
        decision: 'confirmed',
        reopenPrior: true,
        reason: 'Chiller compressor fault returned after seal cleanup',
      }).success,
    ).toBe(true);
  });
});
