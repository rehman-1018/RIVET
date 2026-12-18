import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q } from './helpers/pg';
import {
  evaluateCustomerRecovery,
  evaluateMarkdownRescue,
  evaluateStockoutRisk,
  selectAutopilotAssignee,
} from '@/lib/retail/pipeline';
import {
  advanceAutopilotTaskAndOutcome,
  approveOrRejectRetailSignal,
  loadRetailIntelligenceSnapshot,
  runRetailSignalPipeline,
  seedRetailExpansionDemoScenario,
} from '@/lib/retail/service';
import { consolidateLiveFeedbackConsensus } from '@/lib/storm-consensus';
import { getVisibleSatelliteTiles } from '@/lib/india-geo';

const COMP_A_ADMIN = '95000000-0000-4000-a000-000000000001';
const COMP_A_MGR = '95000000-0000-4000-a000-000000000002';
const COMP_A_OPS = '95000000-0000-4000-a000-000000000003';
const COMP_B_MGR = '95000000-0000-4000-a000-000000000004';

let db: PGlite;
let compAId = '';
let compBId = '';
let storeAId = '';
let storeBId = '';

function makePgAdapter(pg: PGlite) {
  function applyFilters(rows: any[], filters: ((r: any) => boolean)[]) {
    return rows.filter((r) => filters.every((f) => f(r)));
  }

  return {
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal = 1000;

      const buildSelect = (cols?: string) => {
        const execSelect = async () => {
          const all = await q(pg, `select * from public.${table}`);
          let rows = applyFilters(all, filters);
          if (orderCol) {
            const col = orderCol;
            rows = [...rows].sort((a, b) => {
              const va = String(a[col] ?? '');
              const vb = String(b[col] ?? '');
              return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
            });
          }
          rows = rows.slice(0, limitVal);
          if (cols && cols.includes('stores(')) {
            const stores = await q(pg, `select id, store_code, store_name, region from public.stores`);
            const sm = new Map(stores.map((s) => [s.id, s]));
            rows = rows.map((r) => ({ ...r, stores: sm.get(r.store_id) ?? null }));
          }
          if (cols && cols.includes('actions!')) {
            const acts = await q(pg, `select * from public.actions`);
            const am = new Map(acts.map((a) => [a.id, a]));
            rows = rows.map((r) => ({ ...r, actions: r.linked_action_id ? am.get(r.linked_action_id) ?? null : null }));
          }
          return { data: rows, error: null };
        };

        const chain: any = {
          eq(col: string, val: unknown) {
            filters.push((r) => r[col] === val);
            return chain;
          },
          neq(col: string, val: unknown) {
            filters.push((r) => r[col] !== val);
            return chain;
          },
          ilike(col: string, pat: string) {
            const sub = pat.replace(/%/g, '').toLowerCase();
            filters.push((r) => String(r[col] ?? '').toLowerCase().includes(sub));
            return chain;
          },
          in(col: string, vals: unknown[]) {
            const set = new Set(vals);
            filters.push((r) => set.has(r[col]));
            return chain;
          },
          gte(col: string, val: string) {
            filters.push((r) => String(r[col] ?? '') >= String(val));
            return chain;
          },
          order(col: string, opts?: { ascending?: boolean }) {
            orderCol = col;
            orderAsc = opts?.ascending !== false;
            return chain;
          },
          limit(n: number) {
            limitVal = n;
            return chain;
          },
          async maybeSingle() {
            const res = await execSelect();
            return { data: res.data[0] ?? null, error: null };
          },
          async single() {
            const res = await execSelect();
            return { data: res.data[0] ?? null, error: res.data[0] ? null : { message: 'Row not found' } };
          },
          then(resolve: (v: any) => void, reject?: (e: any) => void) {
            return execSelect().then(resolve, reject);
          },
        };
        return chain;
      };

      return {
        select(cols?: string) {
          return buildSelect(cols);
        },
        insert(payload: Record<string, unknown> | Record<string, unknown>[]) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const runInsert = async () => {
            const inserted: any[] = [];
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => row[k]);
              const res = await q(
                pg,
                `insert into public.${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, idx) => `$${idx + 1}`).join(',')}) returning *`,
                vals,
              );
              if (res[0]) inserted.push(res[0]);
            }
            return inserted;
          };
          return {
            select() {
              return {
                async single() {
                  const res = await runInsert();
                  return { data: res[0] ?? null, error: null };
                },
                async maybeSingle() {
                  const res = await runInsert();
                  return { data: res[0] ?? null, error: null };
                },
              };
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runInsert().then((data) => resolve({ data, error: null }), reject);
            },
          };
        },
        upsert(payload: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const conflictCols = (opts?.onConflict ?? 'id').split(',').map((s) => s.trim());
          const runUpsert = async () => {
            const out: any[] = [];
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => row[k]);
              const updateSet = keys
                .filter((k) => !conflictCols.includes(k))
                .map((k) => `"${k}" = excluded."${k}"`)
                .join(', ');
              const actionSql = opts?.ignoreDuplicates || !updateSet ? 'nothing' : `update set ${updateSet}`;
              const res = await q(
                pg,
                `insert into public.${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, idx) => `$${idx + 1}`).join(',')}) on conflict (${conflictCols.join(',')}) do ${actionSql} returning *`,
                vals,
              );
              if (res[0]) out.push(res[0]);
            }
            return out;
          };
          return {
            select() {
              return {
                async single() {
                  const res = await runUpsert();
                  return { data: res[0] ?? null, error: null };
                },
                async maybeSingle() {
                  const res = await runUpsert();
                  return { data: res[0] ?? null, error: null };
                },
              };
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runUpsert().then((data) => resolve({ data, error: null }), reject);
            },
          };
        },
        update(patch: Record<string, unknown>) {
          const uFilters: ((r: any) => boolean)[] = [];
          const runUpdate = async () => {
            const all = await q(pg, `select * from public.${table}`);
            const matching = all.filter((r) => uFilters.every((f) => f(r)));
            const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
            for (const row of matching) {
              const vals = keys.map((k) => patch[k]);
              vals.push(row.id);
              await q(
                pg,
                `update public.${table} set ${keys.map((k, idx) => `"${k}" = $${idx + 1}`).join(', ')} where id = $${keys.length + 1}`,
                vals,
              );
            }
            return { data: matching, error: null };
          };
          const chain: any = {
            eq(col: string, val: unknown) {
              uFilters.push((r) => r[col] === val);
              return chain;
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runUpdate().then(resolve, reject);
            },
          };
          return chain;
        },
      };
    },
  } as any;
}

describe('Systematic Retail Intelligence Expansion + Map Satellite Tiles + Portal Consolidation', () => {
  beforeAll(async () => {
    const setup = await makeDb({ seed: false });
    db = setup.db;

    compAId = (await q(db, `insert into public.companies(name, company_code) values ('Alpha Mart', 'ALPHA') returning id`))[0].id;
    compBId = (await q(db, `insert into public.companies(name, company_code) values ('Beta Retail', 'BETA') returning id`))[0].id;

    storeAId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'BLR-91', 'Alpha Indiranagar', 'South', 'Bengaluru') returning id`,
        [compAId],
      )
    )[0].id;
    storeBId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'MUM-92', 'Beta Andheri', 'West', 'Mumbai') returning id`,
        [compBId],
      )
    )[0].id;

    for (const [id, name, email, role, compId, stId] of [
      [COMP_A_ADMIN, 'Ananya Admin', 'admin@alpha.test', 'admin', compAId, null],
      [COMP_A_MGR, 'Mahesh Manager', 'mgr@alpha.test', 'manager', compAId, storeAId],
      [COMP_A_OPS, 'Omkar Ops', 'ops@alpha.test', 'store_ops', compAId, storeAId],
      [COMP_B_MGR, 'Bhavna Beta', 'mgr@beta.test', 'manager', compBId, storeBId],
    ] as const) {
      await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, email]);
      await db.query(
        `update public.users set name=$1, role=$2, company_id=$3, store_id=$4, account_type='staff', account_status='approved', email_verified=true, is_active=true where id=$5`,
        [name, role, compId, stId, id],
      );
    }
  }, 60_000);

  it('handles zero velocity safely without dividing by zero and distinguishes markdown tiers cleanly', () => {
    const zeroVel = evaluateStockoutRisk({
      storeId: 's1',
      sku: 'SKU-ZERO',
      productName: 'Cold Coffee',
      productCategory: 'Beverages',
      availableQuantity: 20,
      hourlySalesVelocity: 0,
    });
    expect(zeroVel.estimatedHoursUntilStockout).toBeNull();
    expect(zeroVel.riskLevel).toBe('insufficient_data');
    expect(zeroVel.confidenceLevel).toBe('unavailable');

    const critical = evaluateStockoutRisk({
      storeId: 's1',
      sku: 'MLK-204',
      productName: 'Milk',
      productCategory: 'Dairy',
      availableQuantity: 10,
      backroomQuantity: 15,
      hourlySalesVelocity: 4,
      availabilityComplaintCount: 2,
    });
    expect(critical.estimatedHoursUntilStockout).toBe(2.5);
    expect(critical.riskLevel).toBe('critical');
    expect(critical.recommendationKind).toBe('backroom_replenish');

    const safeFar = evaluateMarkdownRescue({
      storeId: 's1',
      batchId: 'b1',
      sku: 'DAL-1',
      batchNumber: 'B1',
      productName: 'Toor Dal',
      productCategory: 'Staples',
      availableQuantity: 40,
      unit: 'packs',
      unitPrice: 120,
      daysUntilExpiry: 20,
      expiryDate: '2027-01-10',
    });
    expect(safeFar.recommended).toBe(false);

    const noPriceMd = evaluateMarkdownRescue({
      storeId: 's1',
      batchId: 'b2',
      sku: 'YOG-1',
      batchNumber: 'B2',
      productName: 'Yogurt',
      productCategory: 'Dairy',
      availableQuantity: 10,
      unit: 'packs',
      unitPrice: 0,
      daysUntilExpiry: 2,
      expiryDate: '2026-12-20',
    });
    expect(noPriceMd.recommended).toBe(true);
    expect(noPriceMd.suggestedDiscountPct).toBe(40);
    expect(noPriceMd.estimatedValueAtRisk).toBeNull();

    const missingExp = evaluateMarkdownRescue({
      storeId: 's1',
      batchId: 'b3',
      sku: 'MLK-X',
      batchNumber: 'BX',
      productName: 'Milk',
      productCategory: 'Dairy',
      availableQuantity: 5,
      unit: 'packs',
      unitPrice: 50,
      daysUntilExpiry: Number.NaN,
      expiryDate: '',
    });
    expect(missingExp.recommended).toBe(false);
    expect(missingExp.riskLevel).toBe('insufficient_data');
    expect(missingExp.confidenceLevel).toBe('unavailable');

    const recovery = evaluateCustomerRecovery({
      storeId: 's1',
      incidentId: 'inc1',
      category: 'product_availability',
      title: 'Empty shelf',
      matchedSku: 'DAL-001',
      availableSubstitutes: [{ sku: 'DAL-002', productName: 'Organic Toor Dal', availableQuantity: 25, unit: 'packs' }],
    });
    expect(recovery?.substituteSuggestion?.sku).toBe('DAL-002');
    expect(recovery?.customerSafeStatus).not.toMatch(/\b(confidence|margin|supplier|AI)\b/i);

    const picked = selectAutopilotAssignee(
      [
        { id: 'uB', name: 'Beta Ops', role: 'store_ops', store_id: 'other', company_id: 'compB', department: null, openTaskCount: 0 },
        { id: 'uA', name: 'Alpha Ops', role: 'store_ops', store_id: 's1', company_id: 'compA', department: null, openTaskCount: 1 },
      ],
      { companyId: 'compA', storeId: 's1' },
    );
    expect(picked?.id).toBe('uA');
  });

  it('executes full end-to-end demo scenario in Postgres with idempotency, RBAC, company isolation, and verified impact separation', async () => {
    const adapter = makePgAdapter(db);
    const mgrActor = { id: COMP_A_MGR, name: 'Mahesh Manager', role: 'manager', company_id: compAId, store_id: storeAId };
    const opsActor = { id: COMP_A_OPS, name: 'Omkar Ops', role: 'store_ops', company_id: compAId, store_id: storeAId };
    const betaActor = { id: COMP_B_MGR, name: 'Bhavna Beta', role: 'manager', company_id: compBId, store_id: storeBId };

    // 1. Seed coherent end-to-end demo scenario
    const seed = await seedRetailExpansionDemoScenario(adapter, mgrActor, { storeId: storeAId });
    expect(seed.ok).toBe(true);

    const snap1 = await loadRetailIntelligenceSnapshot(adapter, { companyId: compAId, storeId: storeAId });
    expect(snap1.schemaReady).toBe(true);
    expect(snap1.summary.hasDemoData).toBe(true);
    expect(snap1.summary.activeStockoutRisks).toBeGreaterThanOrEqual(1);
    expect(snap1.summary.pendingMarkdownApprovals).toBe(2);
    expect(snap1.summary.pendingRecoveryCases).toBe(1);
    expect(snap1.summary.verifiedWasteRescue).toBeNull(); // Still unverified initially!

    // 2. Re-running pipeline is idempotent (no duplicate retail_signals or actions)
    const rerun = await runRetailSignalPipeline(adapter, mgrActor, { storeId: storeAId });
    expect(rerun.ok).toBe(true);
    const snap2 = await loadRetailIntelligenceSnapshot(adapter, { companyId: compAId, storeId: storeAId });
    expect(snap2.signals.length).toBe(snap1.signals.length);

    // 3. Company isolation: Beta Manager cannot access Alpha signals via RLS OR service layer
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${COMP_B_MGR}', false);`);
    const crossCompanyRows = await q(db, `select * from public.retail_signals where company_id = $1`, [compAId]);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(crossCompanyRows).toHaveLength(0);

    const markdownSig = snap2.signals.find((s) => s.signal_type === 'markdown_rescue')!;
    const recoverySig = snap2.signals.find((s) => s.signal_type === 'customer_recovery')!;
    const crossApprove = await approveOrRejectRetailSignal(adapter, betaActor, { signalId: markdownSig.id, decision: 'approve' });
    expect(crossApprove.ok).toBe(false);

    // Unapproved pending recommendation cannot be executed before manager approval
    const unapprovedExec = await advanceAutopilotTaskAndOutcome(adapter, opsActor, {
      signalId: markdownSig.id,
      step: 'complete_execution',
      outcomeNotes: 'Attempt before approval',
    });
    expect(unapprovedExec.ok).toBe(false);

    // Same-company cross-store manager cannot execute/verify another store's signal
    const otherStoreId = '55555555-5555-4555-8555-555555555599';
    const otherStoreMgr = { ...mgrActor, store_id: otherStoreId };
    const crossStoreExec = await advanceAutopilotTaskAndOutcome(adapter, otherStoreMgr, {
      signalId: markdownSig.id,
      step: 'complete_execution',
    });
    expect(crossStoreExec.ok).toBe(false);

    // 4. Unauthorized role check: store_ops cannot approve markdown
    const opsApprove = await approveOrRejectRetailSignal(adapter, opsActor, { signalId: markdownSig.id, decision: 'approve' });
    expect(opsApprove.ok).toBe(false);

    // 5. Manager approves markdown -> creates Autopilot task with price simulation
    const mgrApprove = await approveOrRejectRetailSignal(adapter, mgrActor, { signalId: markdownSig.id, decision: 'approve', markdownDiscountPct: 35 });
    expect(mgrApprove.ok).toBe(true);
    expect(mgrApprove.taskId).toBeTruthy();

    // 6. Store Ops completes execution -> actual_impact stays unverified until Manager verifies
    const execOk = await advanceAutopilotTaskAndOutcome(adapter, opsActor, {
      signalId: markdownSig.id,
      step: 'complete_execution',
      outcomeNotes: 'Applied 35% stickers on shelf.',
      wasteSavedValue: 1800,
    });
    expect(execOk.ok).toBe(true);
    const preVerifySnap = await loadRetailIntelligenceSnapshot(adapter, { companyId: compAId, storeId: storeAId });
    expect(preVerifySnap.summary.verifiedWasteRescue).toBeNull();

    // Non-manager cannot verify outcome
    const opsVerify = await advanceAutopilotTaskAndOutcome(adapter, opsActor, { signalId: markdownSig.id, step: 'verify_outcome' });
    expect(opsVerify.ok).toBe(false);

    // Manager verifies outcome -> verified_impact populated cleanly
    const mgrVerify = await advanceAutopilotTaskAndOutcome(adapter, mgrActor, {
      signalId: markdownSig.id,
      step: 'verify_outcome',
      outcomeNotes: 'Verified all near-expiry packs sold before cutoff.',
      wasteSavedValue: 2100,
    });
    expect(mgrVerify.ok).toBe(true);

    // 7. Customer Promise Recovery E2E: approve -> execute -> verify -> safe customer update
    const recApprove = await approveOrRejectRetailSignal(adapter, mgrActor, { signalId: recoverySig.id, decision: 'approve' });
    expect(recApprove.ok).toBe(true);
    const recExec = await advanceAutopilotTaskAndOutcome(adapter, opsActor, {
      signalId: recoverySig.id,
      step: 'complete_execution',
      outcomeNotes: 'Offered in-stock organic milk substitute.',
    });
    expect(recExec.ok).toBe(true);
    const recVerify = await advanceAutopilotTaskAndOutcome(adapter, mgrActor, {
      signalId: recoverySig.id,
      step: 'verify_outcome',
      outcomeNotes: 'Customer accepted substitute smoothly.',
    });
    expect(recVerify.ok).toBe(true);

    const postVerifySnap = await loadRetailIntelligenceSnapshot(adapter, { companyId: compAId, storeId: storeAId });
    expect(postVerifySnap.summary.verifiedWasteRescue).toBe(2100);
    expect(postVerifySnap.summary.verifiedRecoveryOutcomes).toBe(1);
    const evTypes = postVerifySnap.timelineEvents.map((e) => e.event_type);
    expect(evTypes).toEqual(expect.arrayContaining(['recovery_approved', 'outcome_recorded', 'autopilot_task_verified']));
    const custMsgs = await q(db, `select body, visibility from public.customer_messages where tracking_code = $1`, [recoverySig.customer_tracking_code]);
    expect(custMsgs).toHaveLength(1);
    expect(custMsgs[0].visibility).toBe('public');
    expect(custMsgs[0].body).not.toMatch(/company_id|supplier|₹2100/i);
  });

  it('persists single portal complaint with company_id into an incident and aligns Web-Mercator satellite tiles', async () => {
    const adapter = makePgAdapter(db);
    const fbId = (
      await q(
        db,
        `insert into public.feedback(store_id, company_id, channel, original_text, normalized_text, language, timestamp, category, severity, actionable, department, confidence, content_hash, data_source)
         values ($1, $2, 'app_feedback', 'ac is not working in produce aisle', 'ac is not working in produce aisle', 'en', now(), 'ac_temperature', 'high', 'actionable', 'Store Operations', 0.9, 'portal-hash-1', 'portal') returning id`,
        [storeAId, compAId],
      )
    )[0].id;

    const cons = await consolidateLiveFeedbackConsensus(adapter, {
      feedbackId: fbId,
      storeId: storeAId,
      companyId: compAId,
      storeName: 'Alpha Indiranagar',
      region: 'South',
      category: 'ac_temperature',
      severity: 'high',
      department: 'Store Operations',
      priority: 'P2',
      priorityReason: 'Customer portal complaint',
      text: 'ac is not working in produce aisle',
      timestampIso: new Date().toISOString(),
      createIncidentOnSingleReport: true,
    });
    expect(cons.createdNew).toBe(true);
    expect(cons.incidentId).toBeTruthy();

    const incRow = (await q(db, `select store_id, title from public.incidents where id = $1`, [cons.incidentId]))[0];
    expect(incRow.store_id).toBe(storeAId);

    const tiles = getVisibleSatelliteTiles(200, 200, 120, 120, 5.5, 'satellite');
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles[0].url).toContain('World_Imagery');
  });

  it('disambiguates stores!retail_signals_store_id_fkey and recovers cleanly from PostgREST PGRST201 or missing schema errors', async () => {
    const selectedQueries: string[] = [];
    const fakeSb = {
      from(table: string) {
        let selectCols = '';
        const builder: any = {
          select(cols: string) {
            selectCols = cols;
            if (table === 'retail_signals') selectedQueries.push(cols);
            return builder;
          },
          order: () => builder,
          limit: () => builder,
          eq: () => builder,
          in: () => Promise.resolve({ data: [], error: null }),
          then(resolve: any) {
            if (table === 'retail_signals' && selectCols.includes('stores!retail_signals_store_id_fkey')) {
              return resolve({
                data: null,
                error: { code: 'PGRST201', message: "Could not embed because more than one relationship was found for 'retail_signals' and 'stores'" },
              });
            }
            if (table === 'retail_signals' && selectCols === '*') {
              return resolve({
                data: [
                  {
                    id: 'sig-1',
                    company_id: 'comp-1',
                    store_id: 'store-1',
                    signal_type: 'stockout_risk',
                    risk_level: 'high',
                    confidence_level: 'high',
                    title: 'Milk stock low',
                    reason: '2h stockout window',
                    recommended_action: 'Restock from backroom',
                    recommendation_kind: 'backroom_replenish',
                    data_limitations: null,
                    sku: 'MLK-1',
                    batch_number: null,
                    product_name: 'Milk',
                    product_category: 'Dairy',
                    aisle_zone: 'Dairy',
                    source_batch_id: null,
                    source_incident_id: null,
                    source_feedback_id: null,
                    linked_action_id: null,
                    customer_tracking_code: null,
                    metrics_snapshot: {},
                    approval_status: 'not_required',
                    approved_by: null,
                    approved_at: null,
                    rejection_reason: null,
                    recovery_status: 'not_applicable',
                    customer_safe_status: null,
                    estimated_impact: {},
                    actual_impact: {},
                    verified_impact: {},
                    is_demo: false,
                    dedupe_key: 'k1',
                    created_at: new Date().toISOString(),
                    updated_at: new Date().toISOString(),
                  },
                ],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
        return builder;
      },
    } as any;

    const snap = await loadRetailIntelligenceSnapshot(fakeSb, { companyId: 'comp-1' });
    expect(selectedQueries[0]).toContain('stores!retail_signals_store_id_fkey');
    expect(snap.schemaReady).toBe(true);
    expect(snap.signals).toHaveLength(1);
    expect(snap.summary.activeStockoutRisks).toBe(1);
  });
});
