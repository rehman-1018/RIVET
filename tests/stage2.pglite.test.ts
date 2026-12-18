import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q, pgUploadDeps, U } from './helpers/pg';
import { processEmailOutbox } from '@/lib/email-outbox';
import { submitCustomerFeedback, processStoredCustomerSubmission, retryPendingCustomerSubmissions } from '@/lib/portal-feedback';
import { processWorkloadQueue } from '@/lib/workload-auto';
import { authorize } from '@/lib/permissions';
import { registerCustomerAccount } from '@/lib/portal-auth';
import { checkRateLimit, resetRateLimitsForTest } from '@/lib/rate-limit';

let db: PGlite;
let blrStoreId: string;
let chnStoreId: string;

const CUST_A = '00000000-0000-0000-0000-0000000000e1';
const CUST_B = '00000000-0000-0000-0000-0000000000e2';
const UNVERIFIED_STAFF = '00000000-0000-0000-0000-0000000000e3';
const OAUTH_GOOGLE_USER = '00000000-0000-0000-0000-0000000000e4';
const APPROVAL_APPLICANT = '00000000-0000-0000-0000-0000000000e5';

async function asSession(userId: string, fn: () => Promise<any>) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

/** Lightweight PostgREST-like Supabase mock backed by PGlite service role for testing Stage Two Node orchestrators cleanly. */
function makePgAdminAdapter(pglite: PGlite) {
  function buildQuery(table: string) {
    const state: any = {
      op: 'select',
      cols: '*',
      wheres: [] as { col: string; op: string; val: any }[],
      orCond: null as string | null,
      order: null as { col: string; asc: boolean } | null,
      limit: null as number | null,
      payload: null as any,
      conflictCol: null as string | null,
      singleMode: null as 'single' | 'maybeSingle' | null,
    };

    const run = async () => {
      try {
        if (state.op === 'select') {
          const clauses: string[] = [];
          const params: any[] = [];
          for (const w of state.wheres) {
            if (w.op === 'eq') {
              params.push(w.val);
              clauses.push(`${w.col} = $${params.length}`);
            } else if (w.op === 'neq') {
              params.push(w.val);
              clauses.push(`${w.col} <> $${params.length}`);
            } else if (w.op === 'in') {
              clauses.push(`${w.col} in (${w.val.map((v: any) => { params.push(v); return `$${params.length}`; }).join(',')})`);
            } else if (w.op === 'is_null') {
              clauses.push(`${w.col} is null`);
            } else if (w.op === 'lte') {
              params.push(w.val);
              clauses.push(`${w.col} <= $${params.length}`);
            } else if (w.op === 'lt') {
              params.push(w.val);
              clauses.push(`${w.col} < $${params.length}`);
            } else if (w.op === 'gte') {
              params.push(w.val);
              clauses.push(`${w.col} >= $${params.length}`);
            }
          }
          let sql = '';
          if (table === 'incidents' && state.cols.includes('stores!inner(store_code)')) {
            sql = `select i.*, jsonb_build_object('store_code', s.store_code) as stores from incidents i join stores s on s.id = i.store_id`;
            if (clauses.length) sql += ` where ${clauses.map((c) => c.replace(/\b(id|status|assigned_to|created_at)\b/g, 'i.$1')).join(' and ')}`;
            if (state.order) sql += ` order by i.${state.order.col} ${state.order.asc ? 'asc' : 'desc'}`;
          } else if (table === 'feedback' && /stores(?:!feedback_store_id_fkey)?\(store_code\)/.test(state.cols)) {
            sql = `select f.*, jsonb_build_object('store_code', s.store_code) as stores from feedback f join stores s on s.id = f.store_id`;
            if (clauses.length) sql += ` where ${clauses.map((c) => c.replace(/\btimestamp\b/g, 'f."timestamp"')).join(' and ')}`;
          } else {
            if (state.orCond && table === 'feedback') {
              const mExt = state.orCond.match(/external_id\.eq\.([^,]+)/)?.[1];
              const mHash = state.orCond.match(/content_hash\.eq\.([^,]+)/)?.[1];
              params.push(mExt, mHash);
              clauses.push(`(external_id = $${params.length - 1} or content_hash = $${params.length})`);
            }
            sql = `select * from ${table}`;
            if (clauses.length) sql += ` where ${clauses.join(' and ')}`;
            if (state.order) sql += ` order by ${state.order.col} ${state.order.asc ? 'asc' : 'desc'}`;
          }
          if (state.limit) sql += ` limit ${state.limit}`;
          const res = await pglite.query(sql, params);
          if (state.singleMode === 'single') return { data: res.rows[0] ?? null, error: res.rows[0] ? null : { message: 'Not found' } };
          if (state.singleMode === 'maybeSingle') return { data: res.rows[0] ?? null, error: null };
          return { data: res.rows, error: null };
        }

        if (state.op === 'insert' || state.op === 'upsert') {
          const rows = Array.isArray(state.payload) ? state.payload : [state.payload];
          const inserted: any[] = [];
          for (const r of rows) {
            const keys = Object.keys(r);
            const vals = keys.map((k) => (typeof r[k] === 'object' && r[k] !== null && !Array.isArray(r[k]) ? JSON.stringify(r[k]) : r[k]));
            let sql = `insert into ${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')})`;
            if (state.op === 'upsert' && state.conflictCol) {
              sql += ` on conflict (${state.conflictCol}) do update set ${keys.filter((k) => k !== state.conflictCol).map((k) => `"${k}" = excluded."${k}"`).join(', ')}`;
            }
            sql += ' returning *';
            const res = await pglite.query(sql, vals);
            if (res.rows[0]) inserted.push(res.rows[0]);
          }
          if (state.singleMode) return { data: inserted[0] ?? null, error: null };
          return { data: inserted, error: null };
        }

        if (state.op === 'update') {
          const keys = Object.keys(state.payload);
          const params: any[] = keys.map((k) => state.payload[k]);
          const sets = keys.map((k, i) => `"${k}" = $${i + 1}`);
          const clauses: string[] = [];
          for (const w of state.wheres) {
            if (w.op === 'eq') {
              params.push(w.val);
              clauses.push(`"${w.col}" = $${params.length}`);
            } else if (w.op === 'neq') {
              params.push(w.val);
              clauses.push(`${w.col} <> $${params.length}`);
            } else if (w.op === 'in') {
              clauses.push(`"${w.col}" in (${w.val.map((v: any) => { params.push(v); return `$${params.length}`; }).join(',')})`);
            }
          }
          const sql = `update ${table} set ${sets.join(', ')}${clauses.length ? ` where ${clauses.join(' and ')}` : ''} returning *`;
          const res = await pglite.query(sql, params);
          if (state.singleMode) return { data: res.rows[0] ?? null, error: null };
          return { data: res.rows, error: null };
        }

        if (state.op === 'delete') {
          const params: any[] = [];
          const clauses: string[] = [];
          for (const w of state.wheres) {
            params.push(w.val);
            clauses.push(`"${w.col}" = $${params.length}`);
          }
          await pglite.query(`delete from ${table}${clauses.length ? ` where ${clauses.join(' and ')}` : ''}`, params);
          return { data: null, error: null };
        }
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
      return { data: null, error: null };
    };

    const qObj: any = {
      select: (cols = '*') => { state.cols = cols; return qObj; },
      insert: (payload: any) => { state.op = 'insert'; state.payload = payload; return qObj; },
      upsert: (payload: any, opts?: any) => { state.op = 'upsert'; state.payload = payload; state.conflictCol = opts?.onConflict ?? 'id'; return qObj; },
      update: (payload: any) => { state.op = 'update'; state.payload = payload; return qObj; },
      delete: () => { state.op = 'delete'; return qObj; },
      eq: (col: string, val: any) => { state.wheres.push({ col, op: 'eq', val }); return qObj; },
      neq: (col: string, val: any) => { state.wheres.push({ col, op: 'neq', val }); return qObj; },
      in: (col: string, val: any[]) => { state.wheres.push({ col, op: 'in', val }); return qObj; },
      is: (col: string, val: any) => { if (val === null) state.wheres.push({ col, op: 'is_null' }); return qObj; },
      lte: (col: string, val: any) => { state.wheres.push({ col, op: 'lte', val }); return qObj; },
      lt: (col: string, val: any) => { state.wheres.push({ col, op: 'lt', val }); return qObj; },
      gte: (col: string, val: any) => { state.wheres.push({ col, op: 'gte', val }); return qObj; },
      or: (cond: string) => { state.orCond = cond; return qObj; },
      order: (col: string, opts?: any) => { state.order = { col, asc: opts?.ascending !== false }; return qObj; },
      limit: (n: number) => { state.limit = n; return qObj; },
      single: () => { state.singleMode = 'single'; return run(); },
      maybeSingle: () => { state.singleMode = 'maybeSingle'; return run(); },
      then: (res: any, rej: any) => run().then(res, rej),
    };
    return qObj;
  }

  return {
    from: buildQuery,
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      try {
        const keys = Object.keys(args);
        const sql = `select to_jsonb(r) as d from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`;
        const res = await pglite.query(sql, keys.map((k) => args[k] ?? null));
        return { data: (res.rows[0] as any)?.d ?? null, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    },
  } as any;
}

beforeAll(async () => {
  ({ db } = await makeDb());
  blrStoreId = (await q(db, `select id from stores where store_code='BLR-02'`))[0].id;
  chnStoreId = (await q(db, `select id from stores where store_code='CHN-03'`))[0].id;

  await db.query(`update users set store_id=$2, department='Store Operations' where id=$1`, [U.storeops, blrStoreId]);
  await db.query(`update users set store_id=$2, department='Store Operations' where id=$1`, [U.storeops2, chnStoreId]);

  await db.query(
    `insert into auth.users(id,email,raw_user_meta_data) values ($1,'cust.a@rivet.test',$2),($3,'cust.b@rivet.test',$4)`,
    [
      CUST_A,
      JSON.stringify({ full_name: 'Customer A', city: 'Bengaluru' }),
      CUST_B,
      JSON.stringify({ full_name: 'Customer B', city: 'Chennai' }),
    ],
  );
  // Explicit server-controlled customer promotion & verified email state (no trigger metadata auto-promotion)
  await db.query(
    `update users set account_type='customer', role='viewer', account_status='approved', email_verified=true, email_verified_at=now() where id in ($1,$2)`,
    [CUST_A, CUST_B],
  );
  await db.query(
    `insert into customers(user_id,full_name,email,city) values ($1,'Customer A','cust.a@rivet.test','Bengaluru'),($2,'Customer B','cust.b@rivet.test','Chennai')`,
    [CUST_A, CUST_B],
  );

  // Approved staff whose email is UNVERIFIED yet
  await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'unverified.mgr@rivet.test','{}')`, [UNVERIFIED_STAFF]);
  await db.query(`update users set role='manager', account_status='approved', email_verified=false where id=$1`, [UNVERIFIED_STAFF]);

  // Applicant for registration + email outbox lifecycle
  await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'priya.new@rivet.test','{"city":"Bengaluru"}')`, [APPROVAL_APPLICANT]);
}, 120000);

describe('Stage Two: Customer Portal isolation, auth verification & OAuth safety', () => {
  it('enforces real customer registration without email_confirm bypass and blocks staff privilege escalation', async () => {
    resetRateLimitsForTest();
    let sentMeta: any = null;
    const promoted: any[] = [];
    const res = await registerCustomerAccount(
      { fullName: 'New Shopper', email: 'shopper@gmail.com', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'cust-ip-1',
      {
        baseUrl: 'https://rivet.test',
        preflight: async () => ({ ok: true }),
        signUp: async (args) => {
          sentMeta = args;
          return { user: { id: 'cust-temp', email_confirmed_at: null, identities: [{}] }, error: null };
        },
        promoteCustomer: async (args) => {
          promoted.push(args);
          return { ok: true };
        },
      },
    );
    expect(res).toMatchObject({ ok: true, emailVerificationRequired: true });
    expect(sentMeta.metadata.portal_customer).toBeUndefined();
    expect(sentMeta.metadata.account_type).toBeUndefined();
    expect(sentMeta.metadata.self_registered).toBe(true);
    expect(sentMeta.emailRedirectTo).toBe('https://rivet.test/auth/callback?next=/portal');
    expect(promoted).toHaveLength(1);

    // Direct customer promotion against PGlite admin adapter (without mocking promoteCustomer)
    const promotedCustId = '00000000-0000-0000-0000-0000000000ec';
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data) values ($1,'real.shopper@gmail.com','{"self_registered":true}')`,
      [promotedCustId],
    );
    const adminAdapter = makePgAdminAdapter(db);
    (adminAdapter as any).auth = { admin: { deleteUser: vi.fn() } };
    const realPromoRes = await registerCustomerAccount(
      { fullName: 'Real Shopper', email: 'real.shopper@gmail.com', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'cust-ip-real',
      {
        admin: adminAdapter as any,
        baseUrl: 'https://rivet.test',
        signUp: async () => ({ user: { id: promotedCustId, email_confirmed_at: null, identities: [{}] }, error: null }),
      },
    );
    expect(realPromoRes).toMatchObject({ ok: true, emailVerificationRequired: true });
    const custRow = (await q(db, `select account_type, account_status, role, email_verified from users where id=$1`, [promotedCustId]))[0];
    expect(custRow).toMatchObject({ account_type: 'customer', account_status: 'approved', role: 'viewer', email_verified: false });
    const custProfile = (await q(db, `select user_id, email, city from customers where user_id=$1`, [promotedCustId]))[0];
    expect(custProfile).toMatchObject({ user_id: promotedCustId, email: 'real.shopper@gmail.com', city: 'Pune' });
    expect((adminAdapter as any).auth.admin.deleteUser).not.toHaveBeenCalled();

    // In Postgres RLS, Cust A sees list_portal_stores() but ZERO operational tables or Cust B rows
    const portalStores = await asSession(CUST_A, () => q(db, `select store_code, city from public.list_portal_stores()`));
    expect(portalStores.length).toBeGreaterThanOrEqual(4);

    for (const tbl of ['incidents', 'feedback', 'actions', 'notes', 'workload_jobs', 'assignment_audit', 'email_outbox', 'registration_requests']) {
      const rows = await asSession(CUST_A, () => q(db, `select * from ${tbl}`));
      expect(rows, `customer should see 0 rows in ${tbl}`).toEqual([]);
    }

    // Customer cannot escalate own account_type or role via direct update (RLS filters out -> 0 rows changed)
    const updCust = await asSession(CUST_A, () =>
      db.query(`update users set account_type='staff', role='admin' where id=$1`, [CUST_A]),
    );
    expect(updCust.affectedRows).toBe(0);
    const custAfter = (await q(db, `select account_type, role from users where id=$1`, [CUST_A]))[0];
    expect(custAfter).toMatchObject({ account_type: 'customer', role: 'viewer' });

    // Unverified staff (even if approved) receives NULL from app_role() and is blocked by authorize()
    const unverifiedRole = await asSession(UNVERIFIED_STAFF, () => q(db, `select public.app_role() as r`));
    expect(unverifiedRole[0].r).toBeNull();

    const authCheck = await authorize(
      {
        auth: { getUser: async () => ({ data: { user: { id: UNVERIFIED_STAFF, email: 'unverified.mgr@rivet.test', email_confirmed_at: null } } }) },
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  name: 'Unverified Mgr',
                  email: 'unverified.mgr@rivet.test',
                  role: 'manager',
                  account_status: 'approved',
                  account_type: 'staff',
                  email_verified: false,
                  is_active: true,
                },
              }),
            }),
          }),
        }),
      } as any,
      'manage',
    );
    expect(authCheck).toMatchObject({ ok: false, error: expect.stringMatching(/Verify your email/i) });
  });

  it('never grants operational staff approval automatically to verified Google OAuth logins', async () => {
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data) values ($1,'google.user@gmail.com',$2)`,
      [OAUTH_GOOGLE_USER, JSON.stringify({ full_name: 'Google User', self_registered: true })],
    );
    // Even after confirming email via OAuth sync, account_status stays 'pending' and role='viewer'
    await asSession(OAUTH_GOOGLE_USER, () => q(db, `select public.sync_my_email_verification('google')`));
    const u = (await q(db, `select role, account_status from users where id=$1`, [OAUTH_GOOGLE_USER]))[0];
    expect(u.role).toBe('viewer');
    expect(u.account_status).toBe('pending');
  });
});

describe('Stage Two: Transactional email outbox, approval sync, and retries', () => {
  it('writes outbox rows on registration & decision, never rolls back approvals on SMTP error, and retries idempotently', async () => {
    const admin = makePgAdminAdapter(db);
    const req = (
      await admin.rpc('submit_registration_request', {
        p_user_id: APPROVAL_APPLICANT,
        p_full_name: 'Priya New',
        p_email: 'priya.new@rivet.test',
        p_requested_role: 'analyst',
        p_city: 'Bengaluru',
        p_requested_region: 'South',
        p_requested_store_id: blrStoreId,
        p_reason: 'Store analyst access',
      })
    ).data;
    expect(req.status).toBe('pending');

    const alerts = await q(db, `select * from email_outbox where template='registration_alert' and payload->>'request_id' = $1`, [req.id]);
    expect(alerts.length).toBeGreaterThanOrEqual(1);

    // Concurrent approval check + applicant outbox email insert
    const decided = await asSession(U.admin, () =>
      q(db, `select * from public.decide_registration_request($1, 'approved', 'analyst', 'South', $2, 'Approved for demo')`, [req.id, blrStoreId]),
    );
    expect(decided[0].status).toBe('approved');

    // Second concurrent decision fails cleanly with already_decided
    await expect(
      asSession(U.manager, () => q(db, `select * from public.decide_registration_request($1, 'rejected', null, null, null, 'Late')`, [req.id])),
    ).rejects.toThrow(/already_decided/);

    // Manager's pending registration notification was marked acknowledged
    const reads = await q(db, `select * from notification_reads nr join notifications n on n.id=nr.notification_id where n.request_id=$1`, [req.id]);
    expect(reads.length).toBeGreaterThanOrEqual(1);

    // Clear queued alert rows first or inspect approval_approved outbox delivery with simulated SMTP failure -> recovery
    const outboxFail = await processEmailOutbox(admin, {
      isConfigured: () => true,
      sendMail: async () => {
        throw new Error('550 Transient SMTP timeout');
      },
    });
    expect(outboxFail.failed).toBeGreaterThanOrEqual(1);

    // Approval status in users stayed 'approved' despite email failure!
    const prof = (await q(db, `select account_status, role from users where id=$1`, [APPROVAL_APPLICANT]))[0];
    expect(prof.account_status).toBe('approved');
    expect(prof.role).toBe('analyst');

    // Force next_retry_at due and retry with working SMTP -> sent cleanly with zero duplicates on second pass
    await db.query(`update email_outbox set next_retry_at = now() - interval '1 minute' where status='failed'`);
    const delivered: string[] = [];
    const outboxOk = await processEmailOutbox(admin, {
      isConfigured: () => true,
      sendMail: async (m) => {
        delivered.push(`${m.to}|${m.subject}`);
      },
    });
    expect(outboxOk.sent).toBeGreaterThanOrEqual(1);
    expect(delivered.some((d) => d.includes('priya.new@rivet.test'))).toBe(true);

    // Re-running outbox sends zero duplicates
    const secondRun = await processEmailOutbox(admin, {
      isConfigured: () => true,
      sendMail: async (m) => {
        delivered.push(`dup:${m.to}`);
      },
    });
    expect(secondRun.processed).toBe(0);
    expect(delivered.some((d) => d.startsWith('dup:'))).toBe(false);
  });
});

describe('Stage Two: Customer Portal -> Shared Pipeline -> Automatic Assignment -> Recipient-Only Notification', () => {
  it('stores customer submission, triggers pipeline & auto-assigns BLR-02 ops ONLY, notifying only that assignee under RLS', async () => {
    const admin = makePgAdminAdapter(db);
    const deps = pgUploadDeps(db);

    // Seed 2 existing recent billing reports at BLR-02 so the 3rd customer report triggers an incident cleanly!
    const now = Date.now();
    const baseTime1 = new Date(now - 2 * 36e5).toISOString();
    const baseTime2 = new Date(now - 1 * 36e5).toISOString();
    const { commitUpload } = await import('@/lib/upload');
    await commitUpload(
      deps,
      JSON.stringify([
        { store_code: 'BLR-02', channel: 'online_review', text: 'POS billing machine failed and charged card twice', timestamp: baseTime1, rating: 1 },
        { store_code: 'BLR-02', channel: 'staff_note', text: 'Billing counter 2 terminal error causing double charge complaints', timestamp: baseTime2, rating: 2 },
      ]),
      { fileName: 'pre-portal.json', source: 'json', historyDays: 45 },
    );

    // Clear all non-test notifications/audit first so notification isolation assertion is exact
    await db.query(`delete from workload_jobs`);
    await db.query(`delete from assignment_audit`);

    // 3rd report comes from Customer Portal in Hinglish!
    const res = await submitCustomerFeedback(
      admin,
      { id: CUST_A, name: 'Customer A', email: 'cust.a@rivet.test', city: 'Bengaluru' },
      {
        storeId: blrStoreId,
        text: 'Billing counter par machine crash ho gayi and double UPI debit ho gaya',
        rating: 1,
        idempotencyKey: 'portal-idem-unique-1',
      },
      {
        processSubmission: async (subId) => {
          const r = await processStoredCustomerSubmission(admin, subId, {
            loadStores: deps.loadStores,
            loadHistory: deps.loadHistory,
            persist: deps.ingest,
          });
          return r;
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.processingStatus).toBe('processed');

    // Duplicate retry with identical idempotency key does NOT create duplicate submission or incident
    const dupRes = await submitCustomerFeedback(
      admin,
      { id: CUST_A, name: 'Customer A', email: 'cust.a@rivet.test', city: 'Bengaluru' },
      { storeId: blrStoreId, text: 'Duplicate attempt', idempotencyKey: 'portal-idem-unique-1' },
    );
    expect(dupRes).toMatchObject({ ok: true, duplicateOfExisting: true, submissionId: res.submissionId });

    // Customer isolation: Cust B cannot read Cust A's submission under Postgres RLS
    const custAOwn = await asSession(CUST_A, () => q(db, `select id, original_text from customer_submissions`));
    const custBRead = await asSession(CUST_B, () => q(db, `select id from customer_submissions where id=$1`, [res.submissionId]));
    expect(custAOwn).toHaveLength(1);
    expect(custBRead).toHaveLength(0);

    // Verify new billing_payment incident at BLR-02 was auto-assigned to U.storeops (NOT U.storeops2 at CHN-03!)
    const inc = (
      await q(
        db,
        `select i.id, i.assigned_to, i.priority, i.title from incidents i where i.store_id=$1 and i.category='billing_payment' order by i.created_at desc limit 1`,
        [blrStoreId],
      )
    )[0];
    expect(inc).toBeTruthy();
    expect(inc.assigned_to).toBe(U.storeops);

    // Verify assignment_audit recorded the automatic assignment with source='customer_portal'
    const audits = await q(db, `select * from assignment_audit where incident_id=$1 and outcome='assigned'`, [inc.id]);
    expect(audits).toHaveLength(1);
    expect(audits[0].trigger_source).toBe('customer_portal');
    expect(audits[0].mode).toBe('auto');
    expect(audits[0].assigned_to).toBe(U.storeops);

    // CRITICAL RECIPIENT-SPECIFIC NOTIFICATION CHECK UNDER POSTGRES RLS:
    // ONLY U.storeops reads this task_assigned notification; U.storeops2, U.analyst, and CUST_A read ZERO!
    const ops1Notes = await asSession(U.storeops, () =>
      q(db, `select id, user_id, type from notifications where incident_id=$1 and type='task_assigned'`, [inc.id]),
    );
    const ops2Notes = await asSession(U.storeops2, () =>
      q(db, `select id from notifications where incident_id=$1 and type='task_assigned'`, [inc.id]),
    );
    const analystNotes = await asSession(U.analyst, () =>
      q(db, `select id from notifications where incident_id=$1 and type='task_assigned'`, [inc.id]),
    );
    const custNotes = await asSession(CUST_A, () =>
      q(db, `select id from notifications where incident_id=$1`, [inc.id]),
    );
    expect(ops1Notes.length).toBeGreaterThanOrEqual(1);
    expect(ops1Notes.every((n: any) => n.user_id === U.storeops)).toBe(true);
    expect(ops2Notes).toHaveLength(0);
    expect(analystNotes).toHaveLength(0);
    expect(custNotes).toHaveLength(0);
  });

  it('holds critical P1 incidents for human confirmation and supports failed portal processing retry without duplicate incidents', async () => {
    const admin = makePgAdminAdapter(db);
    const deps = pgUploadDeps(db);

    // 1. P1 critical incident created via ingest stays unassigned & awaits human confirmation
    await db.query(
      `insert into incidents(id,title,category,severity,confidence,store_id,region,department,status,first_detected_at,last_observed_at,dedupe_key,priority,system_priority)
       values ('00000000-0000-0000-0000-0000000000f1','Slip injury critical test','security','critical',0.95,$1,'South','Store Operations','new',now()-interval '1 hour',now(),'p1-auto-hold-test','P1','P1')
       on conflict do nothing`,
      [blrStoreId],
    );
    await processWorkloadQueue(admin, { limit: 20 });
    const p1Inc = (await q(db, `select assigned_to from incidents where id='00000000-0000-0000-0000-0000000000f1'`))[0];
    expect(p1Inc.assigned_to).toBeNull();
    const p1Job = (await q(db, `select status from workload_jobs where incident_id='00000000-0000-0000-0000-0000000000f1'`))[0];
    expect(p1Job.status).toBe('awaiting_confirmation');

    // 2. Portal submission failure preserves raw record and recovers idempotently on retry
    const failSub = await submitCustomerFeedback(
      admin,
      { id: CUST_B, name: 'Customer B', email: 'cust.b@rivet.test', city: 'Chennai' },
      { storeId: chnStoreId, text: 'Fridge unit leaking near dairy aisle', rating: 2, idempotencyKey: 'portal-retry-test-1' },
      {
        processSubmission: async (subId) => {
          return processStoredCustomerSubmission(admin, subId, {
            loadStores: async () => { throw new Error('Simulated transient processing outage'); },
          });
        },
      },
    );
    expect(failSub).toMatchObject({ ok: true, processingStatus: 'failed' });

    const beforeRetry = (await q(db, `select retry_count, processing_status from customer_submissions where id=$1`, [failSub.submissionId]))[0];
    expect(beforeRetry.processing_status).toBe('failed');
    expect(beforeRetry.retry_count).toBe(1);

    // Safe retry succeeds cleanly using the same external_id = 'portal:<id>' (no duplicate feedback created)
    const recovered = await processStoredCustomerSubmission(admin, failSub.submissionId!, {
      loadStores: deps.loadStores,
      loadHistory: deps.loadHistory,
      persist: deps.ingest,
    });
    expect(recovered.status).toBe('processed');
    const fbCount = (await q(db, `select count(*)::int as c from feedback where external_id=$1`, [`portal:${failSub.submissionId}`]))[0].c;
    expect(fbCount).toBe(1);

    const retryWorker = await retryPendingCustomerSubmissions(admin, 10);
    expect(retryWorker.attempted).toBe(0); // already processed, never re-runs unnecessarily

    // Scoped admin receives immediate portal-feedback notification even on single submission
    const adminPortalNotes = await asSession(U.admin, () =>
      q(db, `select id, title, user_id from notifications where dedupe_key = $1`, [`portal-feedback:${failSub.submissionId}:${U.admin}`]),
    );
    expect(adminPortalNotes).toHaveLength(1);
    expect(adminPortalNotes[0].title).toContain('Customer Portal · CHN-03');
  });
});
