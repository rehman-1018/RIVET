import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, makeDb, q } from './helpers/pg';
import { classify } from '@/engine';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload } from '@/pipeline';
import {
  buildAiAssignmentExplanation,
  computeUserStats,
  evaluateCandidate,
  findCanonicalActiveOwner,
  isCandidateEligible,
  type WorkloadCandidate,
  type WorkloadTarget,
} from '@/lib/workload';
import {
  computeInventoryPriority,
  evaluateBatchExpiryTier,
  formatReadableExpiryDate,
  runInventoryExpiryMonitor,
} from '@/lib/inventory';
import {
  executeInventoryBatchActionOp,
  registerInventoryBatchOp,
  upsertSupplierOp,
} from '@/lib/inventory-actions';

const ADMIN_ID = '71000000-0000-4000-a000-000000000001';
const HYD_MGR = '71000000-0000-4000-a000-000000000002';
const HYD_INV = '71000000-0000-4000-a000-000000000003';
const HYD_BILL = '71000000-0000-4000-a000-000000000004';
const HYD_MAINT = '71000000-0000-4000-a000-000000000005';
const HYD_CLEAN = '71000000-0000-4000-a000-000000000006';
const BLR_INV = '71000000-0000-4000-a000-000000000007';
const VIEWER_ID = '71000000-0000-4000-a000-000000000008';

let db: PGlite;
let compId = '';
let hydStoreId = '';
let blrStoreId = '';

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
          let out = applyFilters(raw, filters);
          if (orderCol) {
            out = [...out].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!] ?? '').localeCompare(String(b[orderCol!] ?? ''))
                : String(b[orderCol!] ?? '').localeCompare(String(a[orderCol!] ?? '')),
            );
          }
          return { data: out.slice(0, limitVal), error: null };
        };
        const chain: any = {
          eq(c: string, v: unknown) {
            filters.push((r) => r[c] === v);
            return chain;
          },
          neq(c: string, v: unknown) {
            filters.push((r) => r[c] !== v);
            return chain;
          },
          in(c: string, vs: unknown[]) {
            filters.push((r) => vs.includes(r[c]));
            return chain;
          },
          is(c: string, v: unknown) {
            filters.push((r) => (v === null ? r[c] == null : r[c] === v));
            return chain;
          },
          order(c: string, opts?: { ascending?: boolean }) {
            orderCol = c;
            orderAsc = opts?.ascending !== false;
            return chain;
          },
          limit(n: number) {
            limitVal = n;
            return chain;
          },
          maybeSingle: async () => {
            const { data } = await execSelect();
            return { data: data[0] ?? null, error: null };
          },
          then: (res: any, rej: any) => execSelect().then(res, rej),
        };
        return chain;
      };

      return {
        select() {
          return buildSelect();
        },
        insert(payload: any) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const execInsert = async () => {
            const out: any[] = [];
            try {
              for (const row of rows) {
                const keys = Object.keys(row);
                const cols = keys.join(',');
                const placeholders = keys.map((_, i) => `$${i + 1}`).join(',');
                const r = await pg.query(
                  `insert into public.${table} (${cols}) values (${placeholders}) returning *`,
                  keys.map((k) => row[k]),
                );
                out.push(r.rows[0]);
              }
              return { data: Array.isArray(payload) ? out : out[0], error: null };
            } catch (e: any) {
              return { data: null, error: { message: String(e?.message ?? e) } };
            }
          };
          return {
            select() {
              return {
                single: async () => {
                  const res = await execInsert();
                  return { data: Array.isArray(res.data) ? res.data[0] ?? null : res.data, error: res.error };
                },
                then: (res: any, rej: any) => execInsert().then(res, rej),
              };
            },
            then: (res: any, rej: any) => execInsert().then(res, rej),
          };
        },
        upsert(payload: any, opts?: { onConflict?: string }) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const execUpsert = async () => {
            const out: any[] = [];
            try {
              for (const row of rows) {
                const keys = Object.keys(row);
                const placeholders = keys.map((_, i) => `$${i + 1}`).join(',');
                const conflict = opts?.onConflict ? `on conflict (${opts.onConflict}) do nothing` : '';
                const r = await pg.query(
                  `insert into public.${table} (${keys.join(',')}) values (${placeholders}) ${conflict} returning *`,
                  keys.map((k) => row[k]),
                );
                if (r.rows[0]) out.push(r.rows[0]);
              }
              return { data: out, error: null };
            } catch (e: any) {
              return { data: null, error: { message: String(e?.message ?? e) } };
            }
          };
          return {
            select: () => execUpsert(),
            then: (res: any, rej: any) => execUpsert().then(res, rej),
          };
        },
        update(patch: Record<string, unknown>) {
          const execUpdate = async () => {
            const raw = await q(pg, `select * from public.${table}`);
            const targets = applyFilters(raw, filters);
            const out: any[] = [];
            for (const t of targets) {
              const keys = Object.keys(patch);
              const setSql = keys.map((k, i) => `${k} = $${i + 1}`).join(',');
              const r = await pg.query(
                `update public.${table} set ${setSql} where id = $${keys.length + 1} returning *`,
                [...keys.map((k) => patch[k]), t.id],
              );
              if (r.rows[0]) out.push(r.rows[0]);
            }
            return { data: out, error: null };
          };
          const chain: any = {
            eq(c: string, v: unknown) {
              filters.push((r) => r[c] === v);
              return chain;
            },
            is(c: string, v: unknown) {
              filters.push((r) => (v === null ? r[c] == null : r[c] === v));
              return chain;
            },
            select() {
              return {
                single: async () => {
                  const res = await execUpdate();
                  return { data: res.data[0] ?? null, error: res.error };
                },
              };
            },
            then: (res: any, rej: any) => execUpdate().then(res, rej),
          };
          return chain;
        },
      };
    },
  } as any;
}

beforeAll(async () => {
  const setup = await makeDb({ seed: false });
  db = setup.db;

  for (const [id, email] of [
    [ADMIN_ID, 'r9-admin@test.in'],
    [HYD_MGR, 'r9-hyd-mgr@test.in'],
    [HYD_INV, 'r9-hyd-inv@test.in'],
    [HYD_BILL, 'r9-hyd-bill@test.in'],
    [HYD_MAINT, 'r9-hyd-maint@test.in'],
    [HYD_CLEAN, 'r9-hyd-clean@test.in'],
    [BLR_INV, 'r9-blr-inv@test.in'],
    [VIEWER_ID, 'r9-viewer@test.in'],
  ]) {
    await db.query(
      `insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at) values ($1, $2, '{}', now()) on conflict do nothing`,
      [id, email],
    );
  }

  compId = (
    await q(
      db,
      `select ((public.register_company_admin($1, 'Rel9 Admin', 'r9-admin@test.in', 'Release9 Stores', 'REL9-CO', 'Hyderabad', '+919900090001', 'Admin'))->>'company_id') as cid`,
      [ADMIN_ID],
    )
  )[0].cid;

  hydStoreId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'HYD-90', 'Hyderabad Jubilee', 'South', 'Hyderabad') returning id`,
      [compId],
    )
  )[0].id;

  blrStoreId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'BLR-90', 'Bengaluru Indiranagar', 'South', 'Bengaluru') returning id`,
      [compId],
    )
  )[0].id;

  await db.exec(`select set_config('rivet.trusted_op', '1', false);`);
  await db.query(
    `insert into public.users(id, name, email, role, account_status, account_type, company_id, store_id, scope_region, department, skills, email_verified, is_active)
     values
       ($1, 'Hyd Manager', 'r9-hyd-mgr@test.in', 'manager', 'approved', 'staff', $8, $9, 'South', 'Store Operations', array['hr','escalation'], true, true),
       ($2, 'Inventory Lead Priya', 'r9-hyd-inv@test.in', 'store_ops', 'approved', 'staff', $8, $9, 'South', 'Supply Chain', array['inventory','replenishment','stock'], true, true),
       ($3, 'Billing Lead Arjun', 'r9-hyd-bill@test.in', 'store_ops', 'approved', 'staff', $8, $9, 'South', 'Store Operations', array['billing','pos','checkout'], true, true),
       ($4, 'Maint Tech Ravi', 'r9-hyd-maint@test.in', 'store_ops', 'approved', 'staff', $8, $9, 'South', 'Store Operations', array['maintenance','refrigeration','chiller'], true, true),
       ($5, 'Housekeeping Meera', 'r9-hyd-clean@test.in', 'store_ops', 'approved', 'staff', $8, $9, 'South', 'Store Operations', array['housekeeping','cleanliness','sanitation'], true, true),
       ($6, 'BLR Inventory Karan', 'r9-blr-inv@test.in', 'store_ops', 'approved', 'staff', $8, $10, 'South', 'Supply Chain', array['inventory','replenishment'], true, true),
       ($7, 'Store Viewer', 'r9-viewer@test.in', 'viewer', 'approved', 'staff', $8, $9, 'South', 'Store Operations', array[]::text[], true, true)
     on conflict (id) do update set
       role = excluded.role, company_id = excluded.company_id, store_id = excluded.store_id, department = excluded.department, skills = excluded.skills, account_status = 'approved', account_type = 'staff', email_verified = true, is_active = true`,
    [HYD_MGR, HYD_INV, HYD_BILL, HYD_MAINT, HYD_CLEAN, BLR_INV, VIEWER_ID, compId, hydStoreId, blrStoreId],
  );
  await db.exec(`select set_config('rivet.trusted_op', '', false);`);
}, 120000);

describe('Release 9 Phase 4 — 10 Realistic AI Owner Assignment & Isolation Cases', () => {
  const candidates = (): WorkloadCandidate[] => [
    {
      id: ADMIN_ID,
      name: 'Rel9 Admin',
      role: 'admin',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: null,
      store_id: null,
      department: 'Store Operations',
      skills: [],
    },
    {
      id: HYD_MGR,
      name: 'Hyd Manager',
      role: 'manager',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Store Operations',
      skills: ['hr', 'escalation'],
    },
    {
      id: HYD_INV,
      name: 'Inventory Lead Priya',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Supply Chain',
      skills: ['inventory', 'replenishment', 'stock'],
    },
    {
      id: HYD_BILL,
      name: 'Billing Lead Arjun',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Store Operations',
      skills: ['billing', 'pos', 'checkout'],
    },
    {
      id: HYD_MAINT,
      name: 'Maint Tech Ravi',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Store Operations',
      skills: ['maintenance', 'refrigeration', 'chiller'],
    },
    {
      id: HYD_CLEAN,
      name: 'Housekeeping Meera',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Store Operations',
      skills: ['housekeeping', 'cleanliness', 'sanitation'],
    },
    {
      id: BLR_INV,
      name: 'BLR Inventory Karan',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: blrStoreId,
      department: 'Supply Chain',
      skills: ['inventory', 'replenishment'],
    },
    {
      id: VIEWER_ID,
      name: 'Store Viewer',
      role: 'viewer',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: hydStoreId,
      department: 'Store Operations',
      skills: [],
    },
  ];

  const stats = computeUserStats(candidates(), [], [], '2026-12-18');
  const pickBest = (target: WorkloadTarget) => {
    const eligible = candidates().filter((c) => isCandidateEligible(c, target));
    return eligible
      .map((c) =>
        evaluateCandidate(
          c,
          target,
          stats.get(c.id) ?? { userId: c.id, openIncidents: 0, openActions: 0, highPriorityCount: 0, overdueActions: 0 },
        ),
      )
      .sort((a, b) => b.score - a.score)[0] ?? null;
  };

  it('routes cases 1-6 accurately to domain specialists (including billing counter queue vs dirty)', () => {
    // 1. "Dal is repeatedly unavailable."
    const c1 = classify('Dal is repeatedly unavailable.');
    const r5_1 = classifyR5Feedback({ text: 'Dal is repeatedly unavailable.', channel: 'qr_feedback' });
    expect(c1.category).toBe('stock_shortage');
    expect(r5_1.issue_type_id).toBe('IT14');
    const b1 = pickBest({
      targetType: 'incident',
      targetId: 't1',
      incidentId: 't1',
      title: 'Dal repeatedly unavailable',
      category: c1.category,
      severity: 'medium',
      priority: 'P3',
      department: DEFAULT_CONFIG.routing[c1.category],
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: false,
    });
    expect(b1?.userId).toBe(HYD_INV);

    // 2. "Billing counter is taking too long."
    const c2 = classify('Billing counter is taking too long.');
    const r5_2 = classifyR5Feedback({ text: 'Billing counter is taking too long.', channel: 'qr_feedback' });
    expect(c2.category).toBe('checkout_queue');
    expect(r5_2.issue_type_id).toBe('IT01');
    const b2 = pickBest({
      targetType: 'incident',
      targetId: 't2',
      incidentId: 't2',
      title: 'Billing counter is taking too long',
      category: c2.category,
      severity: 'medium',
      priority: 'P3',
      department: DEFAULT_CONFIG.routing[c2.category],
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: false,
    });
    expect(b2?.userId).toBe(HYD_BILL);

    // 3. "The refrigerator is not cooling."
    const c3 = classify('The refrigerator is not cooling.');
    const r5_3 = classifyR5Feedback({ text: 'The refrigerator is not cooling.', channel: 'qr_feedback' });
    expect(c3.category).toBe('refrigeration');
    expect(r5_3.issue_type_id).toBe('IT10');
    const b3 = pickBest({
      targetType: 'incident',
      targetId: 't3',
      incidentId: 't3',
      title: 'The refrigerator is not cooling',
      category: c3.category,
      severity: 'high',
      priority: 'P2',
      department: DEFAULT_CONFIG.routing[c3.category],
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: true,
    });
    expect(b3?.userId).toBe(HYD_MAINT);

    // 4. "The store floor is dirty."
    const c4 = classify('The store floor is dirty.');
    const r5_4 = classifyR5Feedback({ text: 'The store floor is dirty.', channel: 'qr_feedback' });
    expect(c4.category).toBe('cleanliness');
    expect(r5_4.issue_type_id).toBe('IT06');
    const b4 = pickBest({
      targetType: 'incident',
      targetId: 't4',
      incidentId: 't4',
      title: 'The store floor is dirty',
      category: c4.category,
      severity: 'low',
      priority: 'P4',
      department: DEFAULT_CONFIG.routing[c4.category],
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: false,
    });
    expect(b4?.userId).toBe(HYD_CLEAN);

    // 6. "The billing counter is dirty." -> must go to cleanliness (Housekeeping Meera), NOT Billing Arjun!
    const c6 = classify('The billing counter is dirty.');
    const r5_6 = classifyR5Feedback({ text: 'The billing counter is dirty.', channel: 'qr_feedback' });
    expect(c6.category).toBe('cleanliness');
    expect(r5_6.issue_type_id).toBe('IT06');
    const b6 = pickBest({
      targetType: 'incident',
      targetId: 't6',
      incidentId: 't6',
      title: 'The billing counter is dirty',
      category: c6.category,
      severity: 'low',
      priority: 'P4',
      department: DEFAULT_CONFIG.routing[c6.category],
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: false,
    });
    expect(b6?.userId).toBe(HYD_CLEAN);
  });

  it('verifies cases 5, 7, 8, 9, 10 (dedup, store isolation, unrelated same category, ambiguous review) & persisted DB assignment', async () => {
    // 5 & 7. Same recurring stock shortage or chiller issue at same store reuses canonical owner
    const active = [
      {
        id: 'inc-dal-1',
        store_id: hydStoreId,
        category: 'stock_shortage',
        title: 'Toor Dal stock shortage in staples aisle',
        assigned_to: HYD_INV,
        status: 'investigating',
      },
      {
        id: 'inc-milk-1',
        store_id: hydStoreId,
        category: 'refrigeration',
        title: 'Dairy chiller freezer failure',
        assigned_to: HYD_MAINT,
        status: 'acknowledged',
      },
    ];

    const sameStock = findCanonicalActiveOwner(
      { incidentId: 'new-5', storeId: hydStoreId, category: 'stock_shortage', title: 'Same Toor Dal stock shortage reported again' },
      active,
    );
    expect(sameStock).toEqual({ matchedIncidentId: 'inc-dal-1', ownerId: HYD_INV });

    const similarChiller = findCanonicalActiveOwner(
      { incidentId: 'new-7', storeId: hydStoreId, category: 'refrigeration', title: 'Dairy chiller failure reported in freezer bay' },
      active,
    );
    expect(similarChiller).toEqual({ matchedIncidentId: 'inc-milk-1', ownerId: HYD_MAINT });

    // 8. Different store remains isolated even for identical issue text
    const otherStoreMatch = findCanonicalActiveOwner(
      { incidentId: 'new-8', storeId: blrStoreId, category: 'stock_shortage', title: 'Toor Dal stock shortage in staples aisle' },
      active,
    );
    expect(otherStoreMatch).toBeNull();
    const blrBest = pickBest({
      targetType: 'incident',
      targetId: 't8',
      incidentId: 't8',
      title: 'Toor Dal stock shortage in staples aisle',
      category: 'stock_shortage',
      severity: 'medium',
      priority: 'P3',
      department: 'Supply Chain',
      storeId: blrStoreId,
      storeCode: 'BLR-90',
      region: 'South',
      isSignal: false,
    });
    expect(blrBest?.userId).toBe(BLR_INV);

    // 9. Unrelated issue in the SAME category at the same store must NOT merge
    const unrelatedSameCat = findCanonicalActiveOwner(
      { incidentId: 'new-9', storeId: hydStoreId, category: 'stock_shortage', title: 'Shampoo sachet bottles empty on cosmetic shelf' },
      active,
    );
    expect(unrelatedSameCat).toBeNull();

    // 10. Ambiguous ownership / unauthorized role check
    const ambigTarget: WorkloadTarget = {
      targetType: 'incident',
      targetId: 't10',
      incidentId: 't10',
      title: 'Unclear store report',
      category: 'other',
      severity: 'low',
      priority: 'P4',
      department: 'Store Operations',
      storeId: hydStoreId,
      storeCode: 'HYD-90',
      region: 'South',
      isSignal: false,
    };
    expect(isCandidateEligible(candidates().find((c) => c.id === VIEWER_ID)!, ambigTarget)).toBe(false);
    expect(isCandidateEligible(candidates().find((c) => c.id === BLR_INV)!, ambigTarget)).toBe(false);
    const ambigExplain = buildAiAssignmentExplanation({
      target: ambigTarget,
      selected: null,
      confidence: 0.35,
      mode: 'manual_review',
      fallbackUsed: true,
    });
    expect(ambigExplain).toMatchObject({ mode: 'manual_review', fallbackUsed: true, confidence: 0.35 });

    // Real DB persistence check: ingest -> apply_workload_assignment -> notification + unauthorized block + reassignment audit
    const stores = [{ store_code: 'HYD-90', store_name: 'Hyderabad Jubilee', region: 'South' }];
    const proc = processFeedback(
      [
        {
          external_id: 'REL9-BILL-1',
          store_code: 'HYD-90',
          channel: 'qr_feedback',
          text: 'Billing counter is taking too long.',
          rating: 2,
          timestamp: new Date(Date.now() - 120_000).toISOString(),
        },
        {
          external_id: 'REL9-BILL-2',
          store_code: 'HYD-90',
          channel: 'online_review',
          text: 'Waiting 25 minutes at billing counter line.',
          rating: 1,
          timestamp: new Date(Date.now() - 60_000).toISOString(),
        },
        {
          external_id: 'REL9-BILL-3',
          store_code: 'HYD-90',
          channel: 'staff_note',
          text: 'Billing counter queue backup near aisle 2.',
          rating: 2,
          timestamp: new Date().toISOString(),
        },
      ],
      stores,
      DEFAULT_CONFIG,
    );
    const payload = toBatchPayload(proc, { file_name: 'rel9-bill.json', source: 'json', is_demo: false });
    await q(db, `select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb)`, [
      JSON.stringify({ ...payload.job, created_by: HYD_MGR }),
      JSON.stringify(payload.feedback),
      JSON.stringify(payload.incidents),
    ]);

    const inc = (await q(db, `select id, assigned_to from public.incidents where store_id = $1 and category = 'checkout_queue'`, [hydStoreId]))[0];
    expect(inc).toBeTruthy();

    // Assign Arjun via apply_workload_assignment RPC
    const applyRes = await asUser(db, HYD_MGR).rpc('apply_workload_assignment', {
      p_target_type: 'incident',
      p_target_id: inc.id,
      p_assignee: HYD_BILL,
      p_reason: 'Billing specialist matched',
      p_recommendation_id: null,
      p_force: true,
    });
    expect(applyRes.error).toBeNull();

    // Notification persisted for Arjun and readable under RLS by Arjun, NOT BLR worker
    async function queryAs(userId: string, sql: string, params: unknown[] = []) {
      await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
      try {
        return await q(db, sql, params);
      } finally {
        await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
      }
    }
    const arjunNotifs = await queryAs(HYD_BILL, `select id, title from public.notifications where user_id = $1`, [HYD_BILL]);
    expect(arjunNotifs.length).toBeGreaterThanOrEqual(1);
    const blrSnooping = await queryAs(BLR_INV, `select id from public.notifications where user_id = $1`, [HYD_BILL]);
    expect(blrSnooping).toHaveLength(0);

    // Cross-store BLR worker and store Viewer CANNOT assign or resolve HYD incident
    const unauthAssign = await asUser(db, BLR_INV).rpc('assign_incident', { p_incident: inc.id, p_assignee: HYD_MGR });
    expect(unauthAssign.error).toBeTruthy();
    const unauthResolve = await asUser(db, VIEWER_ID).rpc('resolve_incident', { p_incident: inc.id, p_note: 'Unauthorized', p_exception: null });
    expect(unauthResolve.error).toBeTruthy();

    // Reassignment preserves audit trail in incident_events
    const reassign = await asUser(db, HYD_MGR).rpc('assign_incident', { p_incident: inc.id, p_assignee: HYD_MGR });
    expect(reassign.error).toBeNull();
    const assignEvents = await q(db, `select event_type from public.incident_events where incident_id = $1 and event_type = 'owner_assigned'`, [inc.id]);
    expect(assignEvents.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Release 9 Phase 6 — Expiring Dal Batch Live Verification & Isolation', () => {
  it('evaluates expiring Dal batch, notifies Manager + Supplier with honest delivery status, persists supplier edit, and never writes Feedback/Incidents', async () => {
    const admin = makePgAdmin(db);
    const fbBefore = (await q(db, `select count(*)::int as c from public.feedback`))[0].c;
    const incBefore = (await q(db, `select count(*)::int as c from public.incidents`))[0].c;

    const mgrUser = {
      id: HYD_MGR,
      email: 'r9-hyd-mgr@test.in',
      name: 'Hyd Manager',
      role: 'manager' as const,
      scope_region: 'South',
      store_id: hydStoreId,
      company_id: compId,
      company_name: 'Release9 Stores',
      is_active: true,
      account_status: 'approved' as const,
      account_type: 'staff' as const,
      email_verified: true,
    };

    const supCreate = await upsertSupplierOp(admin, mgrUser, {
      name: 'Deccan Pulses Co',
      contactPerson: 'Suresh Iyer',
      email: 'orders@deccanpulses.example',
      phone: '+91-98800-11223',
      address: 'Begum Bazar, Hyderabad',
      supportedCategories: ['Pulses & Grains'],
    });
    expect(supCreate.ok).toBe(true);
    const supId = (supCreate.data as any).id;

    // Supplier edit persists in DB
    const supEdit = await upsertSupplierOp(admin, mgrUser, {
      id: supId,
      name: 'Deccan Pulses & Grains Ltd',
      contactPerson: 'Kavitha Rao',
      email: 'dispatch@deccanpulses.example',
      phone: '+91-98800-99887',
      address: 'Begum Bazar Yard 4, Hyderabad',
      supportedCategories: ['Pulses & Grains', 'Staples'],
    });
    expect(supEdit.ok).toBe(true);
    const persistedSup = (await q(db, `select name, contact_person, email from public.suppliers where id = $1`, [supId]))[0];
    expect(persistedSup).toMatchObject({
      name: 'Deccan Pulses & Grains Ltd',
      contact_person: 'Kavitha Rao',
      email: 'dispatch@deccanpulses.example',
    });

    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 2);
    const expIn2Days = d.toISOString().slice(0, 10);

    const reg = await registerInventoryBatchOp(admin, mgrUser, {
      storeId: hydStoreId,
      supplierId: supId,
      productName: 'Toor Dal Premium',
      productCategory: 'Pulses & Grains',
      sku: 'DAL-REL9',
      batchNumber: 'DAL-REL9-01',
      quantityReceived: 100,
      unit: 'kg',
      expiryDate: expIn2Days,
    });
    expect(reg.ok).toBe(true);
    const batchId = (reg.data as any).id;

    expect(evaluateBatchExpiryTier({ expiryDate: expIn2Days }).level).toBe('urgent_2d');
    expect(computeInventoryPriority('urgent_2d').priority).toBe('P2');

    // Monitor ran automatically inside registerInventoryBatchOp; re-run is idempotent
    const mon2 = await runInventoryExpiryMonitor(admin, {
      companyId: compId,
      storeId: hydStoreId,
      externalDeliveryConfigured: false,
    });
    expect(mon2.notificationsCreated).toBe(0);

    const notifs = await q(
      db,
      `select recipient_type, recipient_user_id, title, body, delivery_mode from public.inventory_notifications where batch_id = $1`,
      [batchId],
    );
    expect(notifs).toHaveLength(2);
    const mgrN = notifs.find((n) => n.recipient_type === 'manager')!;
    const supN = notifs.find((n) => n.recipient_type === 'supplier')!;
    expect(mgrN.recipient_user_id).toBe(HYD_MGR);
    expect(mgrN.title).toContain('[P2]');
    expect(mgrN.body).toContain('Toor Dal Premium');
    expect(mgrN.body).toContain('DAL-REL9-01');
    expect(mgrN.delivery_mode).toBe('delivery_not_configured');
    expect(supN.body).toContain('Hyderabad Jubilee');
    expect(supN.body).toContain(formatReadableExpiryDate(expIn2Days));
    expect(supN.delivery_mode).toBe('delivery_not_configured');

    // Also wrote real-time manager Bell alert in public.notifications
    const bellRows = await q(db, `select user_id, type, title, metadata from public.notifications where dedupe_key like $1`, [`invbell:${batchId}:%`]);
    expect(bellRows.length).toBeGreaterThanOrEqual(1);
    expect(bellRows[0].type).toBe('ai_recommendation');
    expect((bellRows[0].metadata as any)?.domain).toBe('inventory_expiry');

    // Request replenishment, update quantity, resolve alert -> zero feedback/incidents created
    expect((await executeInventoryBatchActionOp(admin, mgrUser, { action: 'request_replenishment', batchId, note: 'Order 100kg fresh Dal' })).ok).toBe(true);
    expect((await executeInventoryBatchActionOp(admin, mgrUser, { action: 'update_quantity', batchId, availableQuantity: 45, note: 'Floor count' })).ok).toBe(true);
    expect((await executeInventoryBatchActionOp(admin, mgrUser, { action: 'resolve_alert', batchId, note: 'Rotated to clearance bay' })).ok).toBe(true);

    const fbAfter = (await q(db, `select count(*)::int as c from public.feedback`))[0].c;
    const incAfter = (await q(db, `select count(*)::int as c from public.incidents`))[0].c;
    expect(fbAfter).toBe(fbBefore);
    expect(incAfter).toBe(incBefore);
  });
});
