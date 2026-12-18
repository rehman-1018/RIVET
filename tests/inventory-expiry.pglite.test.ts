import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q } from './helpers/pg';
import {
  buildExpiryNotificationsForBatch,
  computeInventoryPriority,
  evaluateBatchExpiryTier,
  runInventoryExpiryMonitor,
  seedDemoInventoryForCompany,
} from '@/lib/inventory';
import {
  executeInventoryBatchActionOp,
  registerInventoryBatchOp,
  upsertSupplierOp,
} from '@/lib/inventory-actions';

const COMP_A_ADMIN = '51000000-0000-4000-a000-000000000001';
const COMP_A_MGR = '51000000-0000-4000-a000-000000000002';
const COMP_A_WORKER = '51000000-0000-4000-a000-000000000003';
const COMP_B_ADMIN = '52000000-0000-4000-b000-000000000001';

let db: PGlite;
let compAId = '';
let compBId = '';
let storeAId = '';
let storeBId = '';

function pgInvAdmin(pg: PGlite) {
  function applyFilters(rows: any[], filters: ((r: any) => boolean)[]) {
    return rows.filter((r) => filters.every((f) => f(r)));
  }

  return {
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal = 1000;

      const buildQuery = (cols = '*') => {
        const execSelect = async () => {
          let sql = `select * from public.${table}`;
          if (table === 'inventory_batches' && cols.includes('stores!inner')) {
            sql = `select b.*, jsonb_build_object('id', s.id, 'store_code', s.store_code, 'store_name', s.store_name) as stores,
                     jsonb_build_object('id', sup.id, 'name', sup.name, 'contact_person', sup.contact_person, 'email', sup.email, 'phone', sup.phone) as suppliers
                   from public.inventory_batches b
                   join public.stores s on s.id = b.store_id
                   join public.suppliers sup on sup.id = b.supplier_id`;
          }
          const raw = await q(pg, sql);
          let out = applyFilters(raw, filters);
          if (orderCol) {
            out = [...out].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!] ?? '').localeCompare(String(b[orderCol!] ?? ''))
                : String(b[orderCol!] ?? '').localeCompare(String(a[orderCol!] ?? '')),
            );
          }
          out = out.slice(0, limitVal);
          return { data: out, error: null };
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
          then: (resolve: (v: any) => any, reject: (e: any) => any) => execSelect().then(resolve, reject),
        };
        return chain;
      };

      return {
        select(cols?: string) {
          return buildQuery(cols);
        },
        insert(payload: any) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const execInsert = async () => {
            const inserted: any[] = [];
            try {
              for (const row of rows) {
                const keys = Object.keys(row);
                const placeholders = keys.map((_, idx) => `$${idx + 1}`).join(',');
                const vals = keys.map((k) => row[k]);
                const res = await pg.query(
                  `insert into public.${table} (${keys.join(',')}) values (${placeholders}) returning *`,
                  vals,
                );
                inserted.push(res.rows[0]);
              }
              return { data: Array.isArray(payload) ? inserted : inserted[0], error: null };
            } catch (e: any) {
              return { data: null, error: { message: String(e?.message ?? e) } };
            }
          };
          return {
            select() {
              return {
                single: async () => {
                  const res = await execInsert();
                  return {
                    data: Array.isArray(res.data) ? res.data[0] ?? null : res.data,
                    error: res.error,
                  };
                },
                then: (resolve: any, reject: any) => execInsert().then(resolve, reject),
              };
            },
            then: (resolve: any, reject: any) => execInsert().then(resolve, reject),
          };
        },
        upsert(payload: any, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const execUpsert = async () => {
            const conflictCols = opts?.onConflict ? opts.onConflict : null;
            const out: any[] = [];
            for (const row of rows) {
              const keys = Object.keys(row);
              const placeholders = keys.map((_, idx) => `$${idx + 1}`).join(',');
              const conflictSql = conflictCols ? `on conflict (${conflictCols}) do nothing` : '';
              const res = await pg.query(
                `insert into public.${table} (${keys.join(',')}) values (${placeholders}) ${conflictSql} returning *`,
                keys.map((k) => row[k]),
              );
              if (res.rows[0]) out.push(res.rows[0]);
            }
            return { data: out, error: null };
          };
          return {
            select: () => execUpsert(),
            then: (resolve: any, reject: any) => execUpsert().then(resolve, reject),
          };
        },
        update(patch: Record<string, unknown>) {
          const execUpdate = async () => {
            const raw = await q(pg, `select * from public.${table}`);
            const targets = applyFilters(raw, filters);
            const updated: any[] = [];
            for (const t of targets) {
              const keys = Object.keys(patch);
              const setSql = keys.map((k, idx) => `${k} = $${idx + 1}`).join(',');
              const res = await pg.query(
                `update public.${table} set ${setSql} where id = $${keys.length + 1} returning *`,
                [...keys.map((k) => patch[k]), t.id],
              );
              if (res.rows[0]) updated.push(res.rows[0]);
            }
            return { data: updated, error: null };
          };
          const updChain: any = {
            eq(c: string, v: unknown) {
              filters.push((r) => r[c] === v);
              return updChain;
            },
            is(c: string, v: unknown) {
              filters.push((r) => (v === null ? r[c] == null : r[c] === v));
              return updChain;
            },
            select() {
              return {
                single: async () => {
                  const res = await execUpdate();
                  return { data: res.data[0] ?? null, error: res.error };
                },
              };
            },
            then: (resolve: any, reject: any) => execUpdate().then(resolve, reject),
          };
          return updChain;
        },
      } as any;
    },
  } as any;
}

async function asAuthRows(userId: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    return (await db.query(sql, params)).rows as any[];
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

beforeAll(async () => {
  const setup = await makeDb({ seed: false });
  db = setup.db;

  for (const [id, email] of [
    [COMP_A_ADMIN, 'inv-admin-a@test.in'],
    [COMP_A_MGR, 'inv-mgr-a@test.in'],
    [COMP_A_WORKER, 'inv-wkr-a@test.in'],
    [COMP_B_ADMIN, 'inv-admin-b@test.in'],
  ]) {
    await db.query(
      `insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at) values ($1, $2, '{}', now()) on conflict do nothing`,
      [id, email],
    );
  }

  compAId = (
    await q(
      db,
      `select ((public.register_company_admin($1, 'Inv Admin A', 'inv-admin-a@test.in', 'Hyd Retail', 'HYD-RET', 'Hyderabad', '+919900050001', 'Admin'))->>'company_id') as cid`,
      [COMP_A_ADMIN],
    )
  )[0].cid;

  compBId = (
    await q(
      db,
      `select ((public.register_company_admin($1, 'Inv Admin B', 'inv-admin-b@test.in', 'Other Retail', 'OTH-RET', 'Delhi', '+919900050002', 'Admin'))->>'company_id') as cid`,
      [COMP_B_ADMIN],
    )
  )[0].cid;

  storeAId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'INV-HYD-01', 'Hyderabad Central Store', 'South', 'Hyderabad') returning id`,
      [compAId],
    )
  )[0].id;

  storeBId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'INV-DEL-01', 'Delhi Other Store', 'North', 'Delhi') returning id`,
      [compBId],
    )
  )[0].id;

  await db.exec(`select set_config('rivet.trusted_op', '1', false);`);
  await db.query(
    `insert into public.users(id, name, email, role, account_status, account_type, company_id, store_id, scope_region, email_verified, is_active)
     values
       ($1, 'Hyderabad Manager', 'inv-mgr-a@test.in', 'manager', 'approved', 'staff', $3, $4, 'South', true, true),
       ($2, 'Hyderabad Worker', 'inv-wkr-a@test.in', 'store_ops', 'approved', 'staff', $3, $4, 'South', true, true)
     on conflict (id) do update set
       role = excluded.role, company_id = excluded.company_id, store_id = excluded.store_id, account_status = 'approved', account_type = 'staff', email_verified = true, is_active = true`,
    [COMP_A_MGR, COMP_A_WORKER, compAId, storeAId],
  );
  await db.exec(`select set_config('rivet.trusted_op', '', false);`);
}, 120000);

describe('Part 2 & Part 5 — Separate Inventory Expiry & Supplier Module', () => {
  it('evaluates configurable expiry tiers (7d warning, 3d high, 2d urgent, 1d critical, 0d expired+saleBlocked)', () => {
    const today = '2026-12-18';
    expect(evaluateBatchExpiryTier({ expiryDate: '2026-12-25', todayIso: today })).toMatchObject({
      level: 'warning_7d',
      saleBlocked: false,
      notifyManagerAndSupplier: false,
    });
    expect(evaluateBatchExpiryTier({ expiryDate: '2026-12-21', todayIso: today })).toMatchObject({
      level: 'high_3d',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    });
    expect(evaluateBatchExpiryTier({ expiryDate: '2026-12-20', todayIso: today })).toMatchObject({
      level: 'urgent_2d',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    });
    expect(evaluateBatchExpiryTier({ expiryDate: '2026-12-19', todayIso: today })).toMatchObject({
      level: 'critical_1d',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    });
    expect(evaluateBatchExpiryTier({ expiryDate: '2026-12-18', todayIso: today })).toMatchObject({
      level: 'expired',
      stockStatus: 'expired',
      saleBlocked: true,
      notifyManagerAndSupplier: true,
    });

    const msg3d = buildExpiryNotificationsForBatch({
      productName: 'Dal',
      batchNumber: 'DAL-BATCH-1001',
      storeName: 'Hyderabad Central Store',
      supplierName: 'ABC Food Distributors',
      expiryDate: '2026-12-21',
      daysRemaining: 3,
      level: 'high_3d',
    });
    expect(msg3d.managerBody).toContain('URGENT: Dal batch DAL-BATCH-1001 is approaching expiry in 3 days');
    expect(msg3d.supplierBody).toContain('arrange replacement stock if applicable');
  });

  it('registers separate batches, blocks duplicates, triggers deduplicated Manager & Supplier alerts without polluting Feedback', async () => {
    const admin = pgInvAdmin(db);
    const mgrUser = { id: COMP_A_MGR, name: 'Hyderabad Manager', role: 'manager', company_id: compAId, store_id: storeAId };
    const workerUser = { id: COMP_A_WORKER, name: 'Hyderabad Worker', role: 'store_ops', company_id: compAId, store_id: storeAId };
    const otherCompanyUser = { id: COMP_B_ADMIN, name: 'Inv Admin B', role: 'admin', company_id: compBId, store_id: null };

    // Worker cannot create/edit suppliers
    const workerSup = await upsertSupplierOp(admin, workerUser, {
      name: 'Unauthorized Supplier',
      contactPerson: 'Nope',
      email: 'no@x.test',
      phone: '+9199999999',
      supportedCategories: ['Pulses'],
    });
    expect(workerSup.ok).toBe(false);
    expect(workerSup.status).toBe(403);

    // Manager creates ABC Food Distributors
    const supRes = await upsertSupplierOp(admin, mgrUser, {
      name: 'ABC Food Distributors',
      contactPerson: 'Ramesh Verma',
      email: 'orders@abcfood.example',
      phone: '+91-90000-00101',
      address: 'Hyderabad',
      supportedCategories: ['Pulses & Grains'],
    });
    expect(supRes.ok).toBe(true);
    const supId = (supRes.data as any).id;

    // Invalid batch rejected cleanly
    const badReg = await registerInventoryBatchOp(admin, mgrUser, {
      storeId: storeAId,
      supplierId: supId,
      productName: 'Dal',
      productCategory: 'Pulses',
      sku: 'DAL-001',
      batchNumber: 'B1',
      quantityReceived: -5,
      expiryDate: 'bad-date',
    });
    expect(badReg.ok).toBe(false);
    expect(badReg.status).toBe(400);

    // Register two separate Dal batches with distinct expiry dates
    const d3 = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const d15 = new Date(Date.now() + 15 * 86_400_000).toISOString().slice(0, 10);

    const b1 = await registerInventoryBatchOp(admin, mgrUser, {
      storeId: storeAId,
      supplierId: supId,
      productName: 'Dal',
      productCategory: 'Pulses & Grains',
      sku: 'DAL-001',
      batchNumber: 'DAL-BATCH-1001',
      quantityReceived: 100,
      unit: 'kg',
      expiryDate: d3,
    });
    expect(b1.ok).toBe(true);

    const b2 = await registerInventoryBatchOp(admin, mgrUser, {
      storeId: storeAId,
      supplierId: supId,
      productName: 'Dal',
      productCategory: 'Pulses & Grains',
      sku: 'DAL-001',
      batchNumber: 'DAL-BATCH-1002',
      quantityReceived: 50,
      unit: 'kg',
      expiryDate: d15,
    });
    expect(b2.ok).toBe(true);
    const batch1Id = (b1.data as any).id;

    // Re-running expiry monitor produces ZERO duplicate notifications
    const monSecond = await runInventoryExpiryMonitor(admin, { companyId: compAId, storeId: storeAId });
    expect(monSecond.notificationsCreated).toBe(0);

    const notifs = await q(db, `select recipient_type, recipient_label, alert_level, delivery_mode from public.inventory_notifications where batch_id = $1`, [batch1Id]);
    expect(notifs.map((n) => n.recipient_type).sort()).toEqual(['manager', 'supplier']);
    expect(notifs.some((n) => n.delivery_mode === 'delivery_not_configured')).toBe(true);

    // Strictly isolated: zero rows written into public.feedback or public.incidents
    const fbCount = Number((await q(db, `select count(*)::int as c from public.feedback`))[0].c);
    const incCount = Number((await q(db, `select count(*)::int as c from public.incidents`))[0].c);
    expect(fbCount).toBe(0);
    expect(incCount).toBe(0);

    // Cross-company RLS isolation: Company B Admin sees 0 Company A suppliers, batches, notifications
    const bSuppliers = await asAuthRows(COMP_B_ADMIN, `select id from public.suppliers`);
    const bBatches = await asAuthRows(COMP_B_ADMIN, `select id from public.inventory_batches`);
    const bNotifs = await asAuthRows(COMP_B_ADMIN, `select id from public.inventory_notifications`);
    expect(bSuppliers).toHaveLength(0);
    expect(bBatches).toHaveLength(0);
    expect(bNotifs).toHaveLength(0);

    // Cross-company write attempt rejected cleanly
    const crossEdit = await upsertSupplierOp(admin, otherCompanyUser, {
      id: supId,
      name: 'Hijack',
      contactPerson: 'H',
      email: 'h@x.test',
      phone: '+91111111',
    });
    expect(crossEdit.ok).toBe(false);

    // Supplier edit persists to DB
    const edited = await upsertSupplierOp(admin, mgrUser, {
      id: supId,
      name: 'ABC Food Distributors Pvt Ltd',
      contactPerson: 'Ramesh Verma Updated',
      email: 'replenish@abcfood.example',
      phone: '+91-90000-00999',
      address: 'New Grain Market',
      supportedCategories: ['Pulses & Grains', 'Rice'],
    });
    expect(edited.ok).toBe(true);
    expect((await q(db, `select name, email from public.suppliers where id = $1`, [supId]))[0]).toMatchObject({
      name: 'ABC Food Distributors Pvt Ltd',
      email: 'replenish@abcfood.example',
    });

    // Worker can update quantity, CANNOT resolve expiry alert
    const qtyUpd = await executeInventoryBatchActionOp(admin, workerUser, {
      action: 'update_quantity',
      batchId: batch1Id,
      availableQuantity: 40,
      note: 'Afternoon floor count',
    });
    expect(qtyUpd.ok).toBe(true);

    const workerResolve = await executeInventoryBatchActionOp(admin, workerUser, {
      action: 'resolve_alert',
      batchId: batch1Id,
      note: 'Unauthorized resolve attempt',
    });
    expect(workerResolve.ok).toBe(false);
    expect(workerResolve.status).toBe(403);

    // Manager requests replenishment, then resolves expiry alert -> stays resolved across re-runs!
    const repReq = await executeInventoryBatchActionOp(admin, mgrUser, {
      action: 'request_replenishment',
      batchId: batch1Id,
      note: 'Need 100kg fresh Dal batch',
    });
    expect(repReq.ok).toBe(true);

    const resOk = await executeInventoryBatchActionOp(admin, mgrUser, {
      action: 'resolve_alert',
      batchId: batch1Id,
      note: 'Stock rotated to promo shelf & replacement ordered',
    });
    expect(resOk.ok).toBe(true);

    await runInventoryExpiryMonitor(admin, { companyId: compAId, storeId: storeAId });
    const afterReRun = (await q(db, `select alert_status from public.inventory_batches where id = $1`, [batch1Id]))[0];
    expect(afterReRun.alert_status).toBe('resolved');

    // Audit log recorded every action cleanly
    const auditTypes = (await q(db, `select action_type from public.inventory_audit_log where company_id = $1`, [compAId])).map((r) => r.action_type);
    expect(auditTypes).toEqual(
      expect.arrayContaining(['supplier_created', 'batch_registered', 'supplier_edited', 'quantity_updated', 'replenishment_requested', 'alert_resolved']),
    );
  });

  it('seeds synthetic demo inventory dataset with 3d, 2d, expired, and healthy stock cleanly', async () => {
    const admin = pgInvAdmin(db);
    const res = await seedDemoInventoryForCompany(admin, {
      companyId: compAId,
      stores: [{ id: storeAId, store_code: 'INV-HYD-01', store_name: 'Hyderabad Central Store' }],
      actorId: COMP_A_MGR,
    });
    expect(res.suppliers).toBe(4);
    expect(res.batches).toBe(4);

    const demoNotifs = await q(db, `select recipient_type, delivery_mode from public.inventory_notifications where company_id = $1 and is_demo = true`, [compAId]);
    expect(demoNotifs.length).toBeGreaterThanOrEqual(4);
    expect(demoNotifs.every((n) => n.delivery_mode === 'demo_notification')).toBe(true);
  });

  it('fails loudly when no stores exist for the company instead of reporting fake demo success', async () => {
    const admin = pgInvAdmin(db);
    await expect(
      seedDemoInventoryForCompany(admin, {
        companyId: '00000000-0000-0000-0000-000000000999',
        stores: [],
        actorId: COMP_A_MGR,
      }),
    ).rejects.toThrow(/No stores found for your company/i);
  });

  it('assigns P1-P4 AI priorities and tags automatic Manager + Supplier notices cleanly', () => {
    expect(computeInventoryPriority('expired')).toMatchObject({ priority: 'P1', priorityScore: 95 });
    expect(computeInventoryPriority('critical_1d')).toMatchObject({ priority: 'P1', priorityScore: 90 });
    expect(computeInventoryPriority('urgent_2d')).toMatchObject({ priority: 'P2', priorityScore: 75 });
    expect(computeInventoryPriority('high_3d')).toMatchObject({ priority: 'P3', priorityScore: 50 });
    expect(computeInventoryPriority('warning_7d')).toMatchObject({ priority: 'P4', priorityScore: 25 });

    const msgs = buildExpiryNotificationsForBatch({
      productName: 'Farm Tomatoes',
      batchNumber: 'VEG-904',
      storeName: 'Bengaluru Central',
      supplierName: 'Fresh Harvest Suppliers',
      expiryDate: '2026-12-18',
      daysRemaining: 0,
      level: 'expired',
    });
    expect(msgs.managerTitle).toContain('[P1]');
    expect(msgs.supplierTitle).toContain('[P1]');
  });
});
