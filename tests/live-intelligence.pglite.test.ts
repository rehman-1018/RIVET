import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { asUser, makeDb, q } from './helpers/pg';
import { lookupPublicTrackingByCode } from '@/lib/customer-tracking';
import {
  buildCustomerBroadcastMessage,
  consolidateLiveFeedbackConsensus,
  evaluateStormConsensus,
  syncIncidentBroadcastById,
} from '@/lib/storm-consensus';
import {
  executeRealQuarantineOp,
  loadGhostTwinContext,
  manageSupplierDisputeDraftOp,
  runVirtualQuarantineOp,
} from '@/lib/ghost-twin';
import {
  computeByteSignature,
  computeVisualByteDeltaScore,
  evaluateProofOfFix,
} from '@/lib/proof-of-fix';
import { assignIncident, registerEvidence, resolveIncident, reviewEvidence } from '@/lib/ops';

const ADMIN_ID = '92000000-0000-4000-a000-000000000001';
const MGR_ID = '92000000-0000-4000-a000-000000000002';
const OPS_ID = '92000000-0000-4000-a000-000000000003';
const OTHER_COMP_MGR = '92000000-0000-4000-a000-000000000004';

let db: PGlite;
let compAId = '';
let compBId = '';
let storeHydId = '';
let storeBlrId = '';
let storeBId = '';
let supplierId = '';
let dalBatchId = '';

function makePgAdmin(pg: PGlite) {
  function applyFilters(rows: any[], filters: ((r: any) => boolean)[]) {
    return rows.filter((r) => filters.every((f) => f(r)));
  }

  return {
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal = 1000;

      const buildSelect = () => {
        const execSelect = async () => {
          const raw = await q(pg, `select * from public.${table}`);
          const enriched = await Promise.all(
            raw.map(async (row) => {
              const out = { ...row };
              if (table === 'customer_submissions' || table === 'feedback') {
                if (row.store_id) {
                  const st = (await q(pg, 'select id,company_id,store_code,store_name,city,region from public.stores where id=$1', [row.store_id]))[0];
                  out.stores = st ?? null;
                }
              }
              if (table === 'incident_feedback' && row.feedback_id) {
                const fb = (await q(pg, 'select original_text,tracking_code from public.feedback where id=$1', [row.feedback_id]))[0];
                out.feedback = fb ?? null;
              }
              return out;
            }),
          );
          let out = applyFilters(enriched, filters);
          if (orderCol) {
            out = [...out].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!] ?? '').localeCompare(String(b[orderCol!] ?? ''))
                : String(b[orderCol!] ?? '').localeCompare(String(a[orderCol!] ?? '')),
            );
          }
          return out.slice(0, limitVal);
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
          in(col: string, vals: unknown[]) {
            filters.push((r) => vals.includes(r[col]));
            return chain;
          },
          is(col: string, val: unknown) {
            filters.push((r) => (val === null ? r[col] == null : r[col] === val));
            return chain;
          },
          gte(col: string, val: unknown) {
            filters.push((r) => {
              const a = Date.parse(String(r[col] ?? ''));
              const b = Date.parse(String(val));
              return !Number.isNaN(a) && !Number.isNaN(b) ? a >= b : String(r[col] ?? '') >= String(val);
            });
            return chain;
          },
          or(expr: string) {
            const parts = expr.split(',').map((p) => {
              const [col, op, ...rest] = p.split('.');
              return { col, op, val: rest.join('.') };
            });
            filters.push((r) => parts.some((p) => p.op === 'eq' && String(r[p.col] ?? '') === p.val));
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
            const rows = await execSelect();
            return { data: rows[0] ?? null, error: null };
          },
          async single() {
            const rows = await execSelect();
            return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'Row not found' } };
          },
          then(resolve: (v: any) => void, reject?: (e: any) => void) {
            return execSelect().then((data) => resolve({ data, error: null }), reject);
          },
        };
        return chain;
      };

      return {
        select() {
          return buildSelect();
        },
        insert(payload: Record<string, unknown> | Record<string, unknown>[]) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const runInsert = async () => {
            const inserted: any[] = [];
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => {
                const v = row[k];
                if (typeof v === 'object' && v !== null && !(v instanceof Date) && !Array.isArray(v)) {
                  return JSON.stringify(v);
                }
                return v;
              });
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
                then(resolve: (v: any) => void, reject?: (e: any) => void) {
                  return runInsert().then((data) => resolve({ data, error: null }), reject);
                },
              };
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runInsert().then((data) => resolve({ data, error: null }), reject);
            },
          };
        },
        upsert(payload: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const conflictCol = opts?.onConflict ?? 'id';
          const runUpsert = async () => {
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => (typeof row[k] === 'object' && row[k] !== null && !Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k]));
              await q(
                pg,
                `insert into public.${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) on conflict (${conflictCol}) do nothing`,
                vals,
              );
            }
            return { data: null, error: null };
          };
          return {
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runUpsert().then(resolve, reject);
            },
          };
        },
        update(patch: Record<string, unknown>) {
          const uFilters: ((r: any) => boolean)[] = [];
          const runUpdate = async () => {
            const all = await q(pg, `select * from public.${table}`);
            const matching = all.filter((r) => uFilters.every((f) => f(r)));
            const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
            const updated: any[] = [];
            for (const row of matching) {
              const vals = keys.map((k) => {
                const v = patch[k];
                return typeof v === 'object' && v !== null && !Array.isArray(v) ? JSON.stringify(v) : v;
              });
              vals.push(row.id);
              const res = await q(
                pg,
                `update public.${table} set ${keys.map((k, idx) => `"${k}" = $${idx + 1}`).join(', ')} where id = $${keys.length + 1} returning *`,
                vals,
              );
              if (res[0]) updated.push(res[0]);
            }
            return { data: updated, error: null };
          };
          const chain: any = {
            eq(col: string, val: unknown) {
              uFilters.push((r) => r[col] === val);
              return chain;
            },
            is(col: string, val: unknown) {
              uFilters.push((r) => (val === null ? r[col] == null : r[col] === val));
              return chain;
            },
            select() {
              return {
                async single() {
                  const res = await runUpdate();
                  return { data: res.data[0] ?? null, error: null };
                },
              };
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

describe('Live Store Incident Intelligence — Storm-to-Story + Ghost Twin + Proof-of-Fix + TimeLens', () => {
  beforeAll(async () => {
    const setup = await makeDb({ seed: false });
    db = setup.db;

    compAId = (await q(db, `insert into public.companies(name, company_code) values ('Hyderabad Retail', 'HYD-CO') returning id`))[0].id;
    compBId = (await q(db, `insert into public.companies(name, company_code) values ('Other Retail', 'OTH-CO') returning id`))[0].id;

    storeHydId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ST-HYD-01', 'Hyderabad Central Store', 'South', 'Hyderabad') returning id`,
        [compAId],
      )
    )[0].id;
    storeBlrId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ST-BLR-01', 'Bengaluru Store', 'South', 'Bengaluru') returning id`,
        [compAId],
      )
    )[0].id;
    storeBId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ST-OTH-01', 'Competitor Mumbai', 'West', 'Mumbai') returning id`,
        [compBId],
      )
    )[0].id;

    for (const [id, email, name, role, comp, store] of [
      [ADMIN_ID, 'admin-hyd@rivet.test', 'Rohan Admin', 'admin', compAId, null],
      [MGR_ID, 'mgr-hyd@rivet.test', 'Meera Manager', 'manager', compAId, storeHydId],
      [OPS_ID, 'ops-hyd@rivet.test', 'Kiran Inventory', 'store_ops', compAId, storeHydId],
      [OTHER_COMP_MGR, 'mgr-oth@rivet.test', 'Other Manager', 'manager', compBId, storeBId],
    ] as const) {
      await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, email]);
      await db.query(
        `update public.users set name=$1, role=$2, company_id=$3, store_id=$4, account_type='staff', account_status='approved', email_verified=true, is_active=true where id=$5`,
        [name, role, comp, store, id],
      );
    }

    supplierId = (
      await q(
        db,
        `insert into public.suppliers(company_id, store_id, name, contact_person, email, phone, supported_categories)
         values ($1, $2, 'ABC Food Distributors', 'Anil Supplier', 'dispatch@abcfoods.example', '+919876500001', array['Dry Staples','Dal'])
         returning id`,
        [compAId, storeHydId],
      )
    )[0].id;

    dalBatchId = (
      await q(
        db,
        `insert into public.inventory_batches(company_id, store_id, supplier_id, product_name, product_category, sku, batch_number, quantity_received, available_quantity, unit, expiry_date)
         values ($1, $2, $3, 'Toor Dal Premium', 'Dry Staples', 'DAL-001', 'DAL-BATCH-1001', 100, 85, 'kg', '2026-12-30')
         returning id`,
        [compAId, storeHydId, supplierId],
      )
    )[0].id;

    // Sibling store carries same SKU so Blast-Radius estimator observes sibling exposure cleanly
    await q(
      db,
      `insert into public.inventory_batches(company_id, store_id, supplier_id, product_name, product_category, sku, batch_number, quantity_received, available_quantity, unit, expiry_date)
       values ($1, $2, $3, 'Toor Dal Premium', 'Dry Staples', 'DAL-001', 'DAL-BATCH-1002', 60, 40, 'kg', '2026-12-30')`,
      [compAId, storeBlrId, supplierId],
    );
  }, 60_000);

  it('prevents grouping unrelated billing issues and blocks repeated tracking ID consensus inflation', () => {
    const posRes = evaluateStormConsensus(
      {
        storeId: storeHydId,
        category: 'billing_payment',
        text: 'Double charge refund amount wrong on printed receipt',
        timestampIso: '2026-12-18T10:05:00Z',
        trackingCode: 'RVT-AAA1-BBB1',
      },
      [
        {
          id: 'inc-pos',
          store_id: storeHydId,
          category: 'billing_payment',
          status: 'investigating',
          title: 'Billing POS counter stuck',
          summary: 'POS card terminal frozen',
          department: 'Store Operations',
          assigned_to: OPS_ID,
          observed_count: 2,
          first_detected_at: '2026-12-18T10:00:00Z',
          last_observed_at: '2026-12-18T10:02:00Z',
          location_zone: 'Counter 2',
          consensus_independent_count: 2,
          memberTexts: ['POS card terminal frozen at counter 2', 'Card reader not responding on billing counter'],
          memberTrackingCodes: ['RVT-POS1-AAA2'],
        },
      ],
    );
    expect(posRes.decision).toBe('new_independent');
    expect(posRes.matchedIncidentId).toBeNull();

    // Anti-inflation: repeat tracking ID does NOT bump independent count
    const repeatRes = evaluateStormConsensus(
      {
        storeId: storeHydId,
        category: 'stock_shortage',
        text: 'Dal shelf is empty and Toor Dal out of stock',
        timestampIso: '2026-12-18T10:05:00Z',
        trackingCode: 'RVT-DUP1-9999',
      },
      [
        {
          id: 'inc-dal',
          store_id: storeHydId,
          category: 'stock_shortage',
          status: 'investigating',
          title: 'Stock Shortage — Dal',
          summary: 'Dal unavailable',
          department: 'Supply Chain',
          assigned_to: OPS_ID,
          observed_count: 2,
          first_detected_at: '2026-12-18T10:00:00Z',
          last_observed_at: '2026-12-18T10:02:00Z',
          location_zone: 'Dry Staples & Grocery Zone',
          consensus_independent_count: 2,
          memberTexts: ['Toor dal unavailable on shelf', 'Dal shelf empty'],
          memberTrackingCodes: ['RVT-DUP1-9999', 'RVT-2222-3333'],
        },
      ],
    );
    expect(repeatRes.decision).toBe('canonical_match');
    expect(repeatRes.independentCount).toBe(2); // did NOT jump to 3
  });

  it('executes connected vertical slice: QR consensus -> Ghost Twin simulation & real quarantine -> Proof-of-Fix -> Customer Broadcast -> TimeLens', async () => {
    const pgAdmin = makePgAdmin(db);
    const t0 = new Date('2026-12-18T11:00:00Z').getTime();

    const reports = [
      { code: 'RVT-HYD1-AAA1', text: 'Toor Dal Premium packaging is torn and dal smells unusual at Dal aisle SKU DAL-001' },
      { code: 'RVT-HYD1-BBB2', text: 'Dal smells spoiled and batch DAL-BATCH-1001 appears contaminated on staples shelf' },
      { code: 'RVT-HYD1-CCC3', text: 'Damaged dal packet smelling bad near Dry Staples Dal shelf' },
    ];

    const createdIncIds: string[] = [];
    for (let i = 0; i < reports.length; i += 1) {
      const rep = reports[i];
      const ts = new Date(t0 + i * 2 * 60_000).toISOString();
      const fb = (
        await q(
          db,
          `insert into public.feedback(company_id, store_id, channel, source_channel, original_text, normalized_text, language, rating, "timestamp", category, severity, actionable, department, confidence, content_hash, tracking_code, data_source, is_synthetic)
           values ($1, $2, 'app_feedback', 'qr_feedback', $3, $3, 'en', 1, $4, 'product_quality', 'critical', 'actionable', 'Supply Chain', 0.91, $5, $6, 'qr', false)
           returning id`,
          [compAId, storeHydId, rep.text, ts, `hash-r11-${i}`, rep.code],
        )
      )[0];

      const res = await consolidateLiveFeedbackConsensus(pgAdmin, {
        feedbackId: fb.id,
        storeId: storeHydId,
        storeName: 'Hyderabad Central Store',
        region: 'South',
        category: 'product_quality',
        severity: 'critical',
        department: 'Supply Chain',
        priority: 'P1',
        priorityReason: 'Repeated product quality & potential contamination complaints',
        text: rep.text,
        timestampIso: ts,
        trackingCode: rep.code,
        createIncidentOnSingleReport: true,
        actorId: MGR_ID,
      });
      if (res.incidentId) createdIncIds.push(res.incidentId);
    }

    // All 3 corroborating complaints consolidated into ONE canonical incident!
    expect(new Set(createdIncIds).size).toBe(1);
    const canonicalIncidentId = createdIncIds[0];

    const incRow = (await q(db, `select * from public.incidents where id = $1`, [canonicalIncidentId]))[0];
    expect(incRow.observed_count).toBe(3);
    expect(incRow.consensus_independent_count).toBe(3);
    expect(incRow.matched_sku).toBe('DAL-001');
    expect(incRow.matched_batch_number).toBe('DAL-BATCH-1001');
    expect(Number(incRow.consensus_score)).toBeGreaterThanOrEqual(70);
    expect(incRow.customer_broadcast_message).toContain('Several shoppers reported');

    // Every individual tracking ID receives the shared broadcast status cleanly with zero PII or cross-customer leak
    const pubTrack = await lookupPublicTrackingByCode(pgAdmin, 'RVT-HYD1-BBB2');
    expect(pubTrack.ok).toBe(true);
    if (pubTrack.ok) {
      expect(pubTrack.tracking.broadcastStatus).toContain('Several shoppers reported');
      expect(JSON.stringify(pubTrack.tracking)).not.toContain('RVT-HYD1-AAA1');
      expect(JSON.stringify(pubTrack.tracking)).not.toContain('RVT-HYD1-CCC3');
    }

    // Ghost Twin SKU/Batch matching & Blast-Radius check
    const gtCtx = await loadGhostTwinContext(pgAdmin, {
      incidentId: canonicalIncidentId,
      companyId: compAId,
      storeId: storeHydId,
      category: 'product_quality',
      severity: 'critical',
      title: incRow.title,
      observedCount: incRow.observed_count,
      firstDetectedAt: incRow.first_detected_at,
      matchedSku: incRow.matched_sku,
      matchedBatchNumber: incRow.matched_batch_number,
      feedbackTexts: reports.map((r) => r.text),
    });
    expect(gtCtx.matchFound).toBe(true);
    expect(gtCtx.matches[0].batchNumber).toBe('DAL-BATCH-1001');
    expect(gtCtx.matches[0].availableQuantity).toBe(85);
    expect(gtCtx.blastRadius.potentiallyAffectedStores).toBe(1); // Bengaluru sibling store has DAL-001
    expect(gtCtx.blastRadius.disclaimer).toBe('Illustrative risk estimate — not a calibrated forecast.');

    // Unmatched feedback never guesses a batch ID
    const emptyGt = await loadGhostTwinContext(pgAdmin, {
      incidentId: canonicalIncidentId,
      companyId: compAId,
      storeId: storeHydId,
      category: 'checkout_queue',
      severity: 'medium',
      title: 'Long queue',
      observedCount: 1,
      firstDetectedAt: incRow.first_detected_at,
      feedbackTexts: ['Billing queue slow near exit'],
    });
    expect(emptyGt.matchFound).toBe(false);
    expect(emptyGt.unavailableReason).toBe('Batch match unavailable — manager investigation required.');

    // Virtual Quarantine Simulation MUST NOT modify real inventory stock or block sales
    const simRes = await runVirtualQuarantineOp(
      pgAdmin,
      { id: MGR_ID, name: 'Meera Manager', role: 'manager', company_id: compAId, store_id: storeHydId },
      { incidentId: canonicalIncidentId, batchId: dalBatchId, mode: 'simulate' },
    );
    expect(simRes.ok).toBe(true);
    const batchAfterSim = (await q(db, `select available_quantity, sale_blocked, stock_status from public.inventory_batches where id = $1`, [dalBatchId]))[0];
    expect(Number(batchAfterSim.available_quantity)).toBe(85);
    expect(batchAfterSim.sale_blocked).toBe(false);
    expect(batchAfterSim.stock_status).toBe('active');

    // Supplier Dispute Draft requires explicit manager approval
    if (!simRes.ok) throw new Error('Expected simRes ok');
    const draftRes = await manageSupplierDisputeDraftOp(
      pgAdmin,
      { id: MGR_ID, name: 'Meera Manager', role: 'manager', company_id: compAId, store_id: storeHydId },
      { action: 'generate', simulationId: simRes.simulation.id, incidentId: canonicalIncidentId },
    );
    expect(draftRes.ok).toBe(true);
    if (draftRes.ok) expect(draftRes.simulation.dispute_status).toBe('draft');

    const approveDraftRes = await manageSupplierDisputeDraftOp(
      pgAdmin,
      { id: MGR_ID, name: 'Meera Manager', role: 'manager', company_id: compAId, store_id: storeHydId },
      { action: 'approve', simulationId: simRes.simulation.id, incidentId: canonicalIncidentId },
    );
    expect(approveDraftRes.ok).toBe(true);
    if (approveDraftRes.ok) expect(approveDraftRes.simulation.dispute_status).toBe('approved');

    // RLS: Other company manager sees zero Ghost Twin records
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${OTHER_COMP_MGR}', false);`);
    const crossCompanySim = await q(db, `select * from public.ghost_twin_simulations where incident_id = $1`, [canonicalIncidentId]);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(crossCompanySim).toHaveLength(0);

    // Controlled Real Quarantine requires explicit confirmation + writes audit + allows authorized reversal
    const unconfirmedReal = await executeRealQuarantineOp(
      pgAdmin,
      { id: MGR_ID, name: 'Meera Manager', role: 'manager', company_id: compAId, store_id: storeHydId },
      { incidentId: canonicalIncidentId, batchId: dalBatchId, confirmRealQuarantine: false, reason: 'Check odor' },
    );
    expect(unconfirmedReal.ok).toBe(false);

    const realQ = await executeRealQuarantineOp(
      pgAdmin,
      { id: MGR_ID, name: 'Meera Manager', role: 'manager', company_id: compAId, store_id: storeHydId },
      { incidentId: canonicalIncidentId, batchId: dalBatchId, confirmRealQuarantine: true, reason: 'Physical odor confirmed on sack' },
    );
    expect(realQ).toEqual({ ok: true, stockStatus: 'quarantined', saleBlocked: true });

    // Manager assigns canonical owner once, operator uploads Before + After evidence, manager rejects first & approves final!
    const mgrAs = asUser(db, MGR_ID);
    const opsAs = asUser(db, OPS_ID);
    expect((await assignIncident(mgrAs, { incidentId: canonicalIncidentId, assigneeId: OPS_ID })).ok).toBe(true);

    const beforeBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 10, 10, 10, 10]);
    const afterBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 240, 220, 200, 180]);
    const beforeSig = computeByteSignature(beforeBytes);
    const afterSig = computeByteSignature(afterBytes);
    const deltaScore = computeVisualByteDeltaScore(beforeSig, afterSig);
    expect(deltaScore).toBeGreaterThan(20);

    // Policy rejects incomplete before-only submission on product_quality P1
    const incompleteProof = evaluateProofOfFix({
      category: 'product_quality',
      priority: 'P1',
      evidence: [{ kind: 'before_photo', created_at: '2026-12-18T11:10:00Z', measurements: { byte_signature: beforeSig } }],
    });
    expect(incompleteProof.meetsSubmissionPolicy).toBe(false);
    expect(incompleteProof.missingRequirements[0]).toContain('After photo');

    // Operator submits before & after evidence via real RPC (enforces RLS & audit)
    const ev1 = await registerEvidence(opsAs, {
      incidentId: canonicalIncidentId,
      actionId: null,
      kind: 'before_photo',
      description: 'Damaged Dal sacks before quarantine',
      path: `${canonicalIncidentId}/${randomUUID()}-before.png`,
      fileName: 'before.png',
      mime: 'image/png',
      size: beforeBytes.length,
    });
    expect(ev1.ok).toBe(true);

    const ev2 = await registerEvidence(opsAs, {
      incidentId: canonicalIncidentId,
      actionId: null,
      kind: 'after_photo',
      description: 'Shelf cleared and fresh batch placed',
      path: `${canonicalIncidentId}/${randomUUID()}-after.png`,
      fileName: 'after.png',
      mime: 'image/png',
      size: afterBytes.length,
    });
    expect(ev2.ok).toBe(true);

    const completeProof = evaluateProofOfFix({
      category: 'product_quality',
      priority: 'P1',
      evidence: [
        { kind: 'before_photo', created_at: '2026-12-18T11:10:00Z', measurements: { byte_signature: beforeSig } },
        { kind: 'after_photo', created_at: '2026-12-18T11:25:00Z', measurements: { byte_signature: afterSig, restock_qty: 40 } },
      ],
      resolutionNote: 'Removed damaged batch DAL-BATCH-1001 and restocked clean batch',
    });
    expect(completeProof.meetsSubmissionPolicy).toBe(true);
    expect(completeProof.completenessScore).toBe(100);
    expect(completeProof.visualChangeScore).toBeGreaterThan(20);
    expect(completeProof.explanation).toContain('requires explicit manager approval');

    // Manager rejects ev1 once (returns task cleanly), approves ev2 & ev1, and resolves incident!
    expect(
      (await reviewEvidence(mgrAs, { evidenceId: (ev1 as any).data.id, decision: 'rejected', reason: 'Photo blurred, recapture label' })).ok,
    ).toBe(true);
    expect(
      (await reviewEvidence(mgrAs, { evidenceId: (ev2 as any).data.id, decision: 'approved', reason: '' })).ok,
    ).toBe(true);
    const ev1Reup = await registerEvidence(opsAs, {
      incidentId: canonicalIncidentId,
      actionId: null,
      kind: 'before_photo',
      description: 'Clear retake showing damaged sack',
      path: `${canonicalIncidentId}/${randomUUID()}-before2.png`,
      fileName: 'before2.png',
      mime: 'image/png',
      size: beforeBytes.length,
    });
    expect(ev1Reup.ok).toBe(true);
    expect(
      (await reviewEvidence(mgrAs, { evidenceId: (ev1Reup as any).data.id, decision: 'approved', reason: '' })).ok,
    ).toBe(true);

    expect(
      (await resolveIncident(mgrAs, { incidentId: canonicalIncidentId, note: 'Batch quarantined and clean shelf verified' })).ok,
    ).toBe(true);

    await syncIncidentBroadcastById(pgAdmin, canonicalIncidentId, { resolved: true, actorId: MGR_ID });
    const resolvedTrack = await lookupPublicTrackingByCode(pgAdmin, 'RVT-HYD1-AAA1');
    expect(resolvedTrack.ok).toBe(true);
    if (resolvedTrack.ok) {
      expect(resolvedTrack.tracking.statusLabel).toBe('Closed');
      expect(resolvedTrack.tracking.broadcastStatus).toContain('resolved and verified');
    }

    // TimeLens chronology check: verify full connected audit chain persisted accurately
    const events = (
      await q(
        db,
        `select event_type, created_at from public.incident_events where incident_id = $1 order by created_at asc, id asc`,
        [canonicalIncidentId],
      )
    ).map((r) => r.event_type);

    for (const expectedType of [
      'consensus_incident_created',
      'feedback_linked_to_consensus',
      'ghost_twin_simulated',
      'supplier_dispute_approved',
      'real_quarantine_executed',
      'owner_assigned',
      'evidence_submitted',
      'evidence_rejected',
      'evidence_approved',
      'resolved',
      'customer_status_broadcast',
    ]) {
      expect(events).toContain(expectedType);
    }

    // Confirm buildCustomerBroadcastMessage returns expected public phrasing
    expect(
      buildCustomerBroadcastMessage({
        category: 'stock_shortage',
        department: 'Supply Chain',
        status: 'investigating',
        reportCount: 4,
        hasAssignee: true,
      }),
    ).toContain('actively handling');
  });
});
