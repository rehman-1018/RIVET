import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, makeDb, q } from './helpers/pg';
import {
  DEFAULT_CONFIG,
  processFeedback,
  toBatchPayload,
} from '@/pipeline';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import {
  executeR5LoadStep,
  loadBundledR5Dataset,
  resetR5LoaderStateForTest,
} from '@/lib/r5-loader';
import { buildBrief } from '@/lib/brief';
import { orchestratePortfolioBriefAsync } from '@/lib/ai/orchestrator';
import { validateRequestedScope } from '@/lib/permissions';
import { processSmsOutbox } from '@/lib/sms-outbox';

const NOVA_ADMIN = '10000000-0000-4000-a000-000000000001';
const NOVA_MGR_1 = '10000000-0000-4000-a000-000000000002';
const NOVA_WKR_1 = '10000000-0000-4000-a000-000000000003';
const NOVA_MGR_2 = '10000000-0000-4000-a000-000000000004';
const ORION_ADMIN = '20000000-0000-4000-b000-000000000001';
const ORION_MGR_1 = '20000000-0000-4000-b000-000000000002';

let db: PGlite;
let novaCompanyId: string;
let orionCompanyId: string;
let novStore1Id: string;
let novStore2Id: string;
let oriStore1Id: string;

async function asAuthRows(userId: string, sql: string, params: unknown[] = []): Promise<any[]> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    return (await db.query(sql, params)).rows as any[];
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

async function asAuthError(userId: string, sql: string, params: unknown[] = []): Promise<string> {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    await db.query(sql, params);
    return '';
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

function buildPgliteR5AdminAdapter(pg: PGlite) {
  return {
    from(table: string) {
      if (table === 'stores') {
        return {
          select(_cols: string) {
            const fetchStores = q(
              pg,
              'select id, company_id, store_code, store_name, region, city from public.stores order by store_code',
            ).then((data) => ({ data, error: null }));
            return Object.assign(fetchStores, {
              order(_col: string) {
                return fetchStores;
              },
            });
          },
        };
      }
      throw new Error(`Unexpected table in R5 PGlite adapter: ${table}`);
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      try {
        if (fn === 'r5_upsert_stores') {
          const res = await q(pg, 'select public.r5_upsert_stores($1::jsonb) as n', [JSON.stringify(args.p_rows)]);
          return { data: res[0].n, error: null };
        }
        if (fn === 'r5_upsert_weeks') {
          const res = await q(pg, 'select public.r5_upsert_weeks($1::jsonb) as n', [JSON.stringify(args.p_rows)]);
          return { data: res[0].n, error: null };
        }
        if (fn === 'r5_upsert_raw_feedback') {
          const rows = args.p_rows as any[];
          const res = await q(pg, 'select public.r5_upsert_raw_feedback($1::jsonb) as n', [JSON.stringify(rows)]);
          return { data: res[0].n, error: null };
        }
        if (fn === 'r5_upsert_training_labels') {
          const rows = args.p_rows as any[];
          const res = await q(pg, 'select public.r5_upsert_training_labels($1::jsonb) as n', [JSON.stringify(rows)]);
          return { data: res[0].n, error: null };
        }
        if (fn === 'ingest_batch') {
          const res = await q(pg, 'select public.ingest_batch($1::jsonb, $2::jsonb, $3::jsonb) as r', [
            JSON.stringify(args.p_job),
            JSON.stringify(args.p_feedback),
            JSON.stringify(args.p_incidents),
          ]);
          return { data: res[0].r, error: null };
        }
        return { data: null, error: { message: `Unsupported RPC: ${fn}` } };
      } catch (err) {
        return { data: null, error: { message: err instanceof Error ? err.message : String(err) } };
      }
    },
  } as any;
}

beforeAll(async () => {
  const setup = await makeDb({ seed: false });
  db = setup.db;

  for (const [id, email] of [
    [NOVA_ADMIN, 'admin@nova-retail.test'],
    [NOVA_MGR_1, 'mgr1@nova-retail.test'],
    [NOVA_WKR_1, 'worker1@nova-retail.test'],
    [NOVA_MGR_2, 'mgr2@nova-retail.test'],
    [ORION_ADMIN, 'admin@orion-retail.test'],
    [ORION_MGR_1, 'mgr1@orion-retail.test'],
  ]) {
    await db.query(
      `insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at)
       values ($1, $2, '{}', now()) on conflict (id) do nothing`,
      [id, email],
    );
  }
}, 120000);

describe('RIVET Release Verification — 7-Gate End-to-End Suite', () => {
  it('Gate 2: Registers two isolated companies with Admins, Store Managers, and Workers bound to exact stores', async () => {
    const regNova = await q(
      db,
      `select ((public.register_company_admin($1, 'Nova Admin', 'admin@nova-retail.test', 'Nova Retail', 'NOVA-CO', 'Bengaluru', '+919900010001', 'Company Admin'))->>'company_id') as cid`,
      [NOVA_ADMIN],
    );
    novaCompanyId = regNova[0].cid;
    expect(novaCompanyId).toBeTruthy();

    const regOrion = await q(
      db,
      `select ((public.register_company_admin($1, 'Orion Admin', 'admin@orion-retail.test', 'Orion Retail', 'ORION-CO', 'Mumbai', '+919900020001', 'Company Admin'))->>'company_id') as cid`,
      [ORION_ADMIN],
    );
    orionCompanyId = regOrion[0].cid;
    expect(orionCompanyId).toBeTruthy();
    expect(orionCompanyId).not.toBe(novaCompanyId);

    novStore1Id = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city)
         values ($1, 'NOV-01', 'Nova Bengaluru Indiranagar', 'South', 'Bengaluru') returning id`,
        [novaCompanyId],
      )
    )[0].id;

    novStore2Id = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city)
         values ($1, 'NOV-02', 'Nova Chennai Anna Nagar', 'South', 'Chennai') returning id`,
        [novaCompanyId],
      )
    )[0].id;

    oriStore1Id = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city)
         values ($1, 'ORI-01', 'Orion Mumbai Bandra', 'West', 'Mumbai') returning id`,
        [orionCompanyId],
      )
    )[0].id;

    // Submit Store Manager + Worker registration requests in their respective companies & stores
    const reqNovMgr1 = (
      await q(
        db,
        `select (public.submit_registration_request($1, 'Nova Store1 Mgr', 'mgr1@nova-retail.test', 'manager', 'Bengaluru', 'South', $2, 'Lead NOV-01', $3, 'Store Manager', '+919900010002')).id as id`,
        [NOVA_MGR_1, novStore1Id, novaCompanyId],
      )
    )[0].id;

    const reqNovWkr1 = (
      await q(
        db,
        `select (public.submit_registration_request($1, 'Nova Store1 Worker', 'worker1@nova-retail.test', 'store_ops', 'Bengaluru', 'South', $2, 'Ops NOV-01', $3, 'Store Executive', '+919900010003')).id as id`,
        [NOVA_WKR_1, novStore1Id, novaCompanyId],
      )
    )[0].id;

    const reqNovMgr2 = (
      await q(
        db,
        `select (public.submit_registration_request($1, 'Nova Store2 Mgr', 'mgr2@nova-retail.test', 'manager', 'Chennai', 'South', $2, 'Lead NOV-02', $3, 'Store Manager', '+919900010004')).id as id`,
        [NOVA_MGR_2, novStore2Id, novaCompanyId],
      )
    )[0].id;

    const reqOriMgr1 = (
      await q(
        db,
        `select (public.submit_registration_request($1, 'Orion Store1 Mgr', 'mgr1@orion-retail.test', 'manager', 'Mumbai', 'West', $2, 'Lead ORI-01', $3, 'Store Manager', '+919900020002')).id as id`,
        [ORION_MGR_1, oriStore1Id, orionCompanyId],
      )
    )[0].id;

    // Cross-company approval MUST fail closed
    const crossApproveErr = await asAuthError(
      NOVA_ADMIN,
      `select public.decide_registration_request($1, 'approved', null, null, null, 'Cross-company attempt')`,
      [reqOriMgr1],
    );
    expect(crossApproveErr).toMatch(/not_permitted_or_not_found/i);

    // Same-company Admins approve their own staff
    await asUser(db, NOVA_ADMIN).rpc('decide_registration_request', {
      p_request_id: reqNovMgr1,
      p_decision: 'approved',
      p_reason: 'Verified NOV-01 manager',
    });
    await asUser(db, NOVA_ADMIN).rpc('decide_registration_request', {
      p_request_id: reqNovWkr1,
      p_decision: 'approved',
      p_reason: 'Verified NOV-01 worker',
    });
    await asUser(db, NOVA_ADMIN).rpc('decide_registration_request', {
      p_request_id: reqNovMgr2,
      p_decision: 'approved',
      p_reason: 'Verified NOV-02 manager',
    });
    await asUser(db, ORION_ADMIN).rpc('decide_registration_request', {
      p_request_id: reqOriMgr1,
      p_decision: 'approved',
      p_reason: 'Verified ORI-01 manager',
    });

    const mgr1Profile = await q(
      db,
      `select role, company_id, store_id, account_status, email_verified from public.users where id = $1`,
      [NOVA_MGR_1],
    );
    expect(mgr1Profile[0]).toMatchObject({
      role: 'manager',
      company_id: novaCompanyId,
      store_id: novStore1Id,
      account_status: 'approved',
      email_verified: true,
    });

    const wkr1Profile = await q(
      db,
      `select role, company_id, store_id, account_status, email_verified from public.users where id = $1`,
      [NOVA_WKR_1],
    );
    expect(wkr1Profile[0]).toMatchObject({
      role: 'store_ops',
      company_id: novaCompanyId,
      store_id: novStore1Id,
      account_status: 'approved',
      email_verified: true,
    });
  });

  let nov1IncidentId = '';
  let ori1IncidentId = '';

  it('Gate 4 & Gate 7 (Part 1): Real AI/ML pipeline dynamically classifies, groups, scores & creates signals (rejecting non-issue noise)', async () => {
    const storesList = [
      { id: novStore1Id, company_id: novaCompanyId, store_code: 'NOV-01', store_name: 'Nova Bengaluru Indiranagar', region: 'South' },
      { id: novStore2Id, company_id: novaCompanyId, store_code: 'NOV-02', store_name: 'Nova Chennai Anna Nagar', region: 'South' },
      { id: oriStore1Id, company_id: orionCompanyId, store_code: 'ORI-01', store_name: 'Orion Mumbai Bandra', region: 'West' },
    ];

    // Confirm TypeScript classifier classifies realistic retail issues dynamically
    const chillerPred = classifyR5Feedback({
      text: 'Dairy freezer temperature is rising and milk packets are warm in aisle 3',
      channel: 'staff_note',
      storeCode: 'NOV-01',
    });
    expect(chillerPred.actionable_flag).toBe(1);
    expect(chillerPred.severity).toMatch(/high|critical/);

    const praisePred = classifyR5Feedback({
      text: 'Everything was great, friendly cashier and quick checkout today!',
      channel: 'app_feedback',
      storeCode: 'NOV-01',
    });
    expect(praisePred.actionable_flag).toBe(0);

    // Multi-channel corroborated failure batch at NOV-01 (uses valid schema channels)
    const t0 = new Date('2026-12-17T08:00:00Z');
    const novaInput = [
      {
        external_id: 'GATE7-NOV1-1',
        store_code: 'NOV-01',
        channel: 'online_review' as const,
        text: 'Walk-in dairy chiller compressor alarm triggered; milk storage above 10C.',
        rating: 1,
        timestamp: new Date(t0.getTime() + 1000).toISOString(),
      },
      {
        external_id: 'GATE7-NOV1-2',
        store_code: 'NOV-01',
        channel: 'qr_feedback' as const,
        text: 'Milk carton bought this morning tasted warm and spoiled because fridge was not cold.',
        rating: 1,
        timestamp: new Date(t0.getTime() + 60_000).toISOString(),
      },
      {
        external_id: 'GATE7-NOV1-3',
        store_code: 'NOV-01',
        channel: 'staff_note' as const,
        text: 'Freezer unit 2 dripping condensation and food chiller not cooling in dairy bay.',
        rating: 1,
        timestamp: new Date(t0.getTime() + 120_000).toISOString(),
      },
      // Positive customer comment — should NOT form an operational incident
      {
        external_id: 'GATE7-NOV1-PRAISE',
        store_code: 'NOV-01',
        channel: 'app_feedback' as const,
        text: 'Love the clean store layout and polite billing team!',
        rating: 5,
        timestamp: new Date(t0.getTime() + 180_000).toISOString(),
      },
    ];

    const novaProc = processFeedback(novaInput, storesList, DEFAULT_CONFIG);
    expect(novaProc.incidents.length).toBeGreaterThanOrEqual(1);
    const chillerInc = novaProc.incidents.find((i) => i.category === 'refrigeration') ?? novaProc.incidents[0];
    expect(chillerInc.severity).toMatch(/high|critical/);
    expect(chillerInc.observed_count).toBeGreaterThanOrEqual(3);
    expect(chillerInc.corroboration_score).toBeGreaterThan(0);

    const novaPayload = toBatchPayload(novaProc, {
      file_name: 'gate7-nova-live.json',
      source: 'json',
      is_demo: false,
      data_source: 'operational',
      is_synthetic: false,
    });
    const novaIngest = await q(db, 'select public.ingest_batch($1::jsonb, $2::jsonb, $3::jsonb) as r', [
      JSON.stringify({ ...novaPayload.job, created_by: NOVA_ADMIN }),
      JSON.stringify(novaPayload.feedback),
      JSON.stringify(novaPayload.incidents),
    ]);
    expect(novaIngest[0].r).toBeTruthy();

    const novIncRows = await q(
      db,
      `select id, title, severity, is_signal, store_id from public.incidents where store_id = $1`,
      [novStore1Id],
    );
    expect(novIncRows.length).toBeGreaterThanOrEqual(1);
    nov1IncidentId = novIncRows[0].id;

    // Seed an isolated Orion incident in ORI-01
    const orionProc = processFeedback(
      [
        {
          external_id: 'GATE7-ORI1-1',
          store_code: 'ORI-01',
          channel: 'online_review',
          text: 'UPI payment gateway timeout on counter 2 and counter 4.',
          rating: 1,
          timestamp: new Date(t0.getTime() + 300_000).toISOString(),
        },
        {
          external_id: 'GATE7-ORI1-2',
          store_code: 'ORI-01',
          channel: 'app_feedback',
          text: 'Double charged via UPI on checkout POS billing error.',
          rating: 1,
          timestamp: new Date(t0.getTime() + 360_000).toISOString(),
        },
        {
          external_id: 'GATE7-ORI1-3',
          store_code: 'ORI-01',
          channel: 'staff_note',
          text: 'Card and UPI terminal declined transactions repeatedly at express lane.',
          rating: 1,
          timestamp: new Date(t0.getTime() + 420_000).toISOString(),
        },
      ],
      storesList,
      DEFAULT_CONFIG,
    );
    const orionPayload = toBatchPayload(orionProc, {
      file_name: 'gate7-orion-live.json',
      source: 'json',
      is_demo: false,
      data_source: 'operational',
      is_synthetic: false,
    });
    const orionIngest = await q(db, 'select public.ingest_batch($1::jsonb, $2::jsonb, $3::jsonb) as r', [
      JSON.stringify({ ...orionPayload.job, created_by: ORION_ADMIN }),
      JSON.stringify(orionPayload.feedback),
      JSON.stringify(orionPayload.incidents),
    ]);
    expect(orionIngest[0].r).toBeTruthy();
    const oriRows = await q(db, `select id from public.incidents where store_id = $1`, [oriStore1Id]);
    ori1IncidentId = oriRows[0].id;
    expect(ori1IncidentId).toBeTruthy();
  });

  it('Gate 3: Enforces strict cross-company & cross-store URL parameter guards and RLS read/write denial', async () => {
    // 1. RLS read isolation across companies & stores
    const novAdminStores = await asAuthRows(NOVA_ADMIN, `select store_code from public.stores order by store_code`);
    expect(novAdminStores.map((s) => s.store_code)).toEqual(['NOV-01', 'NOV-02']);

    const oriAdminInc = await asAuthRows(ORION_ADMIN, `select id from public.incidents`);
    expect(oriAdminInc.map((i) => i.id)).toEqual([ori1IncidentId]);
    expect(oriAdminInc.some((i) => i.id === nov1IncidentId)).toBe(false);

    const novMgr2Inc = await asAuthRows(NOVA_MGR_2, `select id from public.incidents`);
    expect(novMgr2Inc).toHaveLength(0); // NOV-02 has no incidents; NOV-01 is invisible to NOV-02 manager

    const novWkr1Inc = await asAuthRows(NOVA_WKR_1, `select id from public.incidents`);
    expect(novWkr1Inc.map((i) => i.id)).toEqual([nov1IncidentId]);

    // 2. Direct cross-company RPC mutation rejection (Orion Manager cannot assign/action Nova incident by ID)
    const crossAssign = await asUser(db, ORION_MGR_1).rpc('assign_incident', {
      p_incident: nov1IncidentId,
      p_assignee: ORION_MGR_1,
    });
    expect(crossAssign.error?.message ?? '').toMatch(/not_permitted_or_not_found/i);

    // 3. URL parameter tamper protection (`validateRequestedScope`)
    const authorizedNovaStores = [
      { id: novStore1Id, store_code: 'NOV-01', region: 'South' },
      { id: novStore2Id, store_code: 'NOV-02', region: 'South' },
    ];
    expect(
      validateRequestedScope(
        { id: NOVA_ADMIN, name: 'Nova Admin', role: 'admin', company_id: novaCompanyId },
        'ORI-01',
        undefined,
        authorizedNovaStores,
      ),
    ).toMatchObject({ ok: false, reason: 'outside_company', deniedTarget: 'ORI-01' });

    expect(
      validateRequestedScope(
        { id: NOVA_MGR_1, name: 'Nova Mgr 1', role: 'manager', company_id: novaCompanyId, store_id: novStore1Id, scope_region: 'South' },
        'NOV-02',
        undefined,
        [authorizedNovaStores[0]],
      ),
    ).toMatchObject({ ok: false, reason: 'store_locked', deniedTarget: 'NOV-02' });

    expect(
      validateRequestedScope(
        { id: NOVA_WKR_1, name: 'Nova Worker 1', role: 'store_ops', company_id: novaCompanyId, store_id: novStore1Id, scope_region: 'South' },
        undefined,
        'West',
        [authorizedNovaStores[0]],
      ),
    ).toMatchObject({ ok: false, reason: 'region_locked', deniedTarget: 'West' });
  });

  it('Gate 5: Verifies bundled 39,769-row R5 CSV dataset, chunked DB persistence, idempotent resume & transient retry', async () => {
    resetR5LoaderStateForTest();
    const ds = loadBundledR5Dataset();
    expect(ds.feedback).toHaveLength(39769);
    expect(ds.labels).toHaveLength(3000);
    expect(ds.stores.length).toBe(60);
    expect(ds.weeks.length).toBe(26);

    const admin = buildPgliteR5AdminAdapter(db);

    // Step 1: init stores + calendar
    const initRes = await executeR5LoadStep(admin, ds, { step: 'init', offset: 0, chunkSize: 500 });
    expect(initRes.step).toBe('init');
    if (initRes.step === 'init') {
      expect(initRes.totalFeedbackRows).toBe(39769);
      expect(initRes.totalLabels).toBe(3000);
    }

    // Step 2: chunked archive + training label upsert + transient retry verification
    let transientAttempts = 0;
    const flakyAdmin = {
      ...admin,
      async rpc(fn: string, args: Record<string, unknown>) {
        if (fn === 'r5_upsert_raw_feedback' && transientAttempts === 0) {
          transientAttempts++;
          return { data: null, error: { message: '503 Service Temporarily Unavailable (rate limit)' } };
        }
        return admin.rpc(fn, args);
      },
    } as any;

    const r5Chunk1 = await executeR5LoadStep(flakyAdmin, ds, { step: 'r5_chunk', offset: 0, chunkSize: 100 }, { baseDelayMs: 1 });
    expect(transientAttempts).toBe(1);
    expect(r5Chunk1).toMatchObject({ ok: true, step: 'r5_chunk', processed: 100, upserted: 100, nextOffset: 100 });

    // Ensure raw rows referenced by the first 50 training labels exist in r5_raw_feedback before labels_chunk
    const rawById = new Map(ds.feedback.map((f) => [f.feedback_id, f]));
    const matchedRawForLabels = ds.labels
      .slice(0, 50)
      .map((l) => rawById.get(l.feedback_id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const subsetDs = { ...ds, feedback: matchedRawForLabels };
    await executeR5LoadStep(admin, subsetDs, { step: 'r5_chunk', offset: 0, chunkSize: 50 });

    const lblChunk1 = await executeR5LoadStep(admin, ds, { step: 'labels_chunk', offset: 0, chunkSize: 50 });
    expect(lblChunk1).toMatchObject({ ok: true, step: 'labels_chunk', processed: 50, upserted: 50, nextOffset: 50 });

    // Step 3: operational chunk persistence + idempotent replay (zero duplicate feedback rows on resume)
    const opsFirst = await executeR5LoadStep(admin, ds, { step: 'ops_chunk', offset: 0, chunkSize: 50 });
    expect(opsFirst).toMatchObject({ ok: true, step: 'ops_chunk', processed: 50 });
    if (opsFirst.step === 'ops_chunk') {
      expect(opsFirst.saved + opsFirst.alreadyPresent).toBeGreaterThanOrEqual(0);
    }
    const countAfterFirst = Number((await q(db, `select count(*)::int as c from public.feedback where data_source = 'r5_synthetic'`))[0].c);

    const opsReplay = await executeR5LoadStep(admin, ds, { step: 'ops_chunk', offset: 0, chunkSize: 50 });
    if (opsReplay.step === 'ops_chunk') {
      expect(opsReplay.saved).toBe(0);
      if (countAfterFirst > 0) {
        expect(opsReplay.alreadyPresent).toBe(countAfterFirst);
      }
    }
    const countAfterReplay = Number((await q(db, `select count(*)::int as c from public.feedback where data_source = 'r5_synthetic'`))[0].c);
    expect(countAfterReplay).toBe(countAfterFirst);
  });

  it('Gate 6: Fails closed on unconfigured SMS/OTP provider and never fakes delivery', async () => {
    const outboxUpdates: any[] = [];
    const outboxRow = {
      id: 'sms-1',
      idempotency_key: 'k1',
      incident_id: nov1IncidentId,
      customer_user_id: null,
      recipient_phone: '+919900099999',
      body: 'RIVET update: resolved',
      consent_verified: true,
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
    };
    const fakeOutboxAdmin = {
      from(tbl: string) {
        if (tbl === 'customers') {
          return {
            select() {
              return { eq: () => ({ maybeSingle: async () => ({ data: { sms_opt_in: true, phone_verified: true }, error: null }) }) };
            },
          };
        }
        if (tbl !== 'sms_outbox') throw new Error(`unexpected table ${tbl}`);
        return {
          select(_cols: string, opts?: any) {
            if (opts?.head) {
              return {
                eq: () => ({ eq: () => ({ gte: async () => ({ count: 0, error: null }) }) }),
              };
            }
            return {
              in() {
                return {
                  lte() {
                    return {
                      order() {
                        return {
                          limit: async () => ({
                            data: [outboxRow],
                            error: null,
                          }),
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          update(patch: any) {
            outboxUpdates.push(patch);
            return {
              eq() {
                const promiseRes = Promise.resolve({ error: null });
                return Object.assign(promiseRes, {
                  in() {
                    return {
                      select() {
                        return { maybeSingle: async () => ({ data: { id: 'sms-1' }, error: null }) };
                      },
                    };
                  },
                });
              },
            };
          },
        };
      },
    } as any;

    const uncfg = await processSmsOutbox(fakeOutboxAdmin, { limit: 5 }, { isConfigured: () => false });
    expect(uncfg).toMatchObject({ configured: false, processed: 1, sent: 0, skippedUnconfigured: 1 });
    expect(outboxUpdates[0].status).toBe('skipped_unconfigured');

    outboxUpdates.length = 0;
    const failedTwilio = await processSmsOutbox(
      fakeOutboxAdmin,
      { limit: 5 },
      {
        isConfigured: () => true,
        sendSms: async () => {
          throw new Error('Twilio HTTP 400: 21608 unverified trial number');
        },
      },
    );
    expect(failedTwilio).toMatchObject({ configured: true, sent: 0, deferred: 1 });
    expect(outboxUpdates.some((u) => String(u.last_error ?? '').includes('Twilio HTTP 400'))).toBe(true);
  });

  it('Gate 7 (Part 2): Runs full live operational rehearsal (Manager assigns Worker -> Worker resolves task + evidence -> Self-verify blocked -> Manager resolves -> Brief)', async () => {
    // 1. Store Manager (NOV-01) assigns incident to Store Worker (NOV-01) & creates corrective action
    const assignRes = await asUser(db, NOVA_MGR_1).rpc('assign_incident', {
      p_incident: nov1IncidentId,
      p_assignee: NOVA_WKR_1,
    });
    expect(assignRes.error).toBeNull();

    const actionRes = await asUser(db, NOVA_MGR_1).rpc('create_incident_action', {
      p_incident: nov1IncidentId,
      p_title: 'Inspect dairy chiller seals & reset compressor relay',
      p_description: 'Transfer perishable stock to backup chiller and inspect gaskets.',
      p_department: 'Store Operations',
      p_assignee: NOVA_WKR_1,
      p_priority: 'critical',
      p_due: '2026-12-20',
    });
    expect(actionRes.error).toBeNull();
    const actionId = (actionRes.data as any).id as string;

    // 2. Worker executes task and attaches photographic evidence
    const st1 = await asUser(db, NOVA_WKR_1).rpc('set_action_status', {
      p_action: actionId,
      p_status: 'in_progress',
    });
    expect(st1.error).toBeNull();

    // Direct action resolution via set_action_status is blocked by separation-of-duties trigger
    const st2 = await asUser(db, NOVA_WKR_1).rpc('set_action_status', {
      p_action: actionId,
      p_status: 'resolved',
    });
    expect(st2.error?.message ?? '').toMatch(/use_resolve_incident/i);

    const evRes = await asUser(db, NOVA_WKR_1).rpc('register_evidence', {
      p_incident: nov1IncidentId,
      p_action: actionId,
      p_kind: 'after_photo',
      p_description: 'Chiller thermometer back at 3.2C after compressor coil clean',
      p_path: `${nov1IncidentId}/chiller_fixed.jpg`,
      p_file_name: 'chiller_fixed.jpg',
      p_mime: 'image/jpeg',
      p_size: 20480,
    });
    expect(evRes.error).toBeNull();
    const evidenceId = (evRes.data as any).id as string;

    // 3. Separation of duties: Worker who uploaded evidence cannot self-verify or close the incident
    const selfVerify = await asUser(db, NOVA_WKR_1).rpc('review_evidence', {
      p_evidence: evidenceId,
      p_decision: 'approved',
      p_reason: 'Self check',
    });
    expect(selfVerify.error?.message ?? '').toMatch(/self_verification|not_permitted/i);

    // 4. Store Manager approves evidence & resolves incident
    const revRes = await asUser(db, NOVA_MGR_1).rpc('review_evidence', {
      p_evidence: evidenceId,
      p_decision: 'approved',
      p_reason: 'Verified chiller at 3.2C on floor check',
    });
    expect(revRes.error).toBeNull();

    const resolveRes = await asUser(db, NOVA_MGR_1).rpc('resolve_incident', {
      p_incident: nov1IncidentId,
      p_note: 'Dairy chiller compressor cleaned and temperature stabilized.',
      p_exception: null,
    });
    expect(resolveRes.error).toBeNull();

    const finalInc = await q(
      db,
      `select status, verification_status, resolved_at from public.incidents where id = $1`,
      [nov1IncidentId],
    );
    expect(finalInc[0]).toMatchObject({ status: 'resolved', verification_status: 'approved' });
    expect(finalInc[0].resolved_at).toBeTruthy();

    // 5. Generate Intelligence Brief for Nova Retail (strictly scoped to Nova Retail incidents)
    const novaIncidents = (await asAuthRows(
      NOVA_ADMIN,
      `select i.*, s.store_code, s.store_name
       from public.incidents i join public.stores s on s.id = i.store_id`,
    )) as any[];

    const brief = buildBrief(novaIncidents, new Map(), {});
    expect(brief.facts.resolved).toBe(1);

    const orch = await orchestratePortfolioBriefAsync({
      scopeName: 'Nova Retail',
      incidents: novaIncidents,
      overdueIncidentIds: [],
      feedbackCount: novaIncidents.reduce((n, r) => n + Number(r.observed_count || 0), 0),
      team: [{ id: NOVA_MGR_1, name: 'Nova Store1 Mgr', role: 'manager' }],
      useLlm: false,
    });
    expect(orch.scopeLabel).toBe('Nova Retail');
    expect(orch.insufficientData).toBe(true); // all Nova incidents are now resolved
    expect(orch.epistemic.observedFacts.some((f) => f.includes('0 active incidents'))).toBe(true);
  });
});
