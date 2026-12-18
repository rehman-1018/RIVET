import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q, U } from './helpers/pg';
import { registerCustomerAccount } from '@/lib/portal-auth';
import { resetRateLimitsForTest } from '@/lib/rate-limit';

let db: PGlite;
let blrStoreId: string;

const U_NOMETA = '00000000-0000-0000-0000-0000000000f1';
const U_FORGED = '00000000-0000-0000-0000-0000000000f2';
const U_PENDING_STAFF = '00000000-0000-0000-0000-0000000000f3';
const U_VALID_STAFF = '00000000-0000-0000-0000-0000000000f4';
const U_VALID_CUST = '00000000-0000-0000-0000-0000000000f5';

async function asSession(userId: string, fn: () => Promise<any>) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

function makePgAdminClient(pglite: PGlite) {
  function queryFor(table: string) {
    const st: any = { op: 'select', wheres: [] as { col: string; val: any }[], payload: null, singleMode: null, conflictCol: null };
    const exec = async () => {
      try {
        if (st.op === 'select') {
          const params: any[] = [];
          const w = st.wheres.map((x: any) => { params.push(x.val); return `"${x.col}" = $${params.length}`; });
          const sql = `select * from ${table}${w.length ? ` where ${w.join(' and ')}` : ''}`;
          const res = await pglite.query(sql, params);
          return { data: st.singleMode ? res.rows[0] ?? null : res.rows, error: null, count: res.rows.length };
        }
        if (st.op === 'upsert') {
          const r = st.payload;
          const keys = Object.keys(r);
          const vals = keys.map((k) => r[k]);
          const sql = `insert into ${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) on conflict (${st.conflictCol}) do update set ${keys.filter((k) => k !== st.conflictCol).map((k) => `"${k}" = excluded."${k}"`).join(', ')} returning *`;
          const res = await pglite.query(sql, vals);
          return { data: res.rows[0] ?? null, error: null };
        }
        return { data: null, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    };
    const obj: any = {
      select: () => obj,
      upsert: (payload: any, opts?: any) => { st.op = 'upsert'; st.payload = payload; st.conflictCol = opts?.onConflict ?? 'id'; return obj; },
      eq: (col: string, val: any) => { st.wheres.push({ col, val }); return obj; },
      limit: () => obj,
      maybeSingle: () => { st.singleMode = 'maybeSingle'; return exec(); },
      then: (res: any, rej: any) => exec().then(res, rej),
    };
    return obj;
  }

  return {
    auth: { admin: { deleteUser: vi.fn() } },
    from: queryFor,
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      const keys = Object.keys(args);
      const sql = `select to_jsonb(r) as d from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`;
      try {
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
}, 120000);

describe('Stage A21 — Hardened Stage 9 Signup Trigger & Customer Isolation', () => {
  it('1. provisions Auth signups WITHOUT metadata strictly in least-privilege pending state', async () => {
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'nometa@rivet.test','{}')`, [U_NOMETA]);
    const row = (await q(db, `select role, account_status, account_type, email_verified from users where id=$1`, [U_NOMETA]))[0];
    expect(row).toEqual({
      role: 'viewer',
      account_status: 'pending',
      account_type: 'staff',
      email_verified: false,
    });
    expect(await asSession(U_NOMETA, () => q(db, `select public.app_role() as r`))).toEqual([{ r: null }]);
    expect(await asSession(U_NOMETA, () => q(db, `select id from incidents`))).toEqual([]);
  });

  it('2. ignores forged portal_customer / admin / approved metadata on Auth signup', async () => {
    const forgedMeta = JSON.stringify({
      full_name: 'Attacker',
      role: 'admin',
      account_status: 'approved',
      portal_customer: true,
      account_type: 'customer',
      self_registered: false,
    });
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'forged@rivet.test',$2)`, [U_FORGED, forgedMeta]);

    const userRow = (await q(db, `select role, account_status, account_type, email_verified from users where id=$1`, [U_FORGED]))[0];
    expect(userRow).toEqual({
      role: 'viewer',
      account_status: 'pending',
      account_type: 'staff',
      email_verified: false,
    });

    // No customer record auto-provisioned from client metadata!
    const custRows = await q(db, `select * from customers where user_id=$1`, [U_FORGED]);
    expect(custRows).toHaveLength(0);

    // Zero access to operational data or trigger execution via authenticated/anon
    const execPriv = (
      await q(
        db,
        `select has_function_privilege('authenticated', 'public.handle_new_user()', 'execute') as auth_exec,
                has_function_privilege('anon', 'public.handle_new_user()', 'execute') as anon_exec`,
      )
    )[0];
    expect(execPriv).toEqual({ auth_exec: false, anon_exec: false });
  });

  it('3. blocks pending staff accounts from direct PostgREST inserts into customers or customer_submissions', async () => {
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'pending.staff@rivet.test','{}')`, [U_PENDING_STAFF]);
    const admin = makePgAdminClient(db);
    await admin.rpc('submit_registration_request', {
      p_user_id: U_PENDING_STAFF,
      p_full_name: 'Pending Staff',
      p_email: 'pending.staff@rivet.test',
      p_requested_role: 'analyst',
      p_city: 'Bengaluru',
      p_requested_region: 'South',
      p_requested_store_id: blrStoreId,
      p_reason: 'Ops request',
    });

    await expect(
      asSession(U_PENDING_STAFF, () =>
        db.query(
          `insert into customers(user_id,full_name,email,city) values ($1,'Pending Staff','pending.staff@rivet.test','Bengaluru')`,
          [U_PENDING_STAFF],
        ),
      ),
    ).rejects.toThrow(/permission denied|row-level security/i);

    await expect(
      asSession(U_PENDING_STAFF, () =>
        db.query(
          `insert into customer_submissions(customer_id,store_id,idempotency_key,city,original_text,rating) values ($1,$2,'spoof-key','Bengaluru','Test spoof feedback',1)`,
          [U_PENDING_STAFF, blrStoreId],
        ),
      ),
    ).rejects.toThrow(/row-level security|permission denied|violates foreign key/i);
  });

  it('4. preserves legitimate staff registration and server-controlled Admin approval workflow', async () => {
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'staff.valid@rivet.test','{}')`, [U_VALID_STAFF]);
    const admin = makePgAdminClient(db);
    const reqRes = await admin.rpc('submit_registration_request', {
      p_user_id: U_VALID_STAFF,
      p_full_name: 'Valid Staff',
      p_email: 'staff.valid@rivet.test',
      p_requested_role: 'analyst',
      p_city: 'Bengaluru',
      p_requested_region: 'South',
      p_requested_store_id: blrStoreId,
      p_reason: 'Store telemetry analyst',
    });
    expect(reqRes.error).toBeNull();
    expect(reqRes.data.status).toBe('pending');

    const decided = await asSession(U.admin, () =>
      q(db, `select * from public.decide_registration_request($1, 'approved', 'analyst', 'South', $2, 'Approved')`, [
        reqRes.data.id,
        blrStoreId,
      ]),
    );
    expect(decided[0].status).toBe('approved');
    // Simulate email confirmation in auth.users -> verified sync RPC
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [U_VALID_STAFF]);
    await asSession(U_VALID_STAFF, () => q(db, `select public.sync_my_email_verification('email')`));
    expect(await asSession(U_VALID_STAFF, () => q(db, `select public.app_role() as r`))).toEqual([{ r: 'analyst' }]);
  });

  it('5. preserves legitimate server-side customer promotion while isolating customers from staff tables', async () => {
    resetRateLimitsForTest();
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'valid.cust@rivet.test','{}')`, [U_VALID_CUST]);
    const admin = makePgAdminClient(db);

    const reg = await registerCustomerAccount(
      { fullName: 'Valid Customer', email: 'valid.cust@rivet.test', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'ip-cust-ok',
      {
        admin,
        baseUrl: 'https://rivet.test',
        signUp: async () => ({ user: { id: U_VALID_CUST, email_confirmed_at: '2026-12-01T00:00:00Z', identities: [{}] }, error: null }),
      },
    );
    expect(reg.ok).toBe(true);
    const uRow = (await q(db, `select account_type, account_status, role, email_verified from users where id=$1`, [U_VALID_CUST]))[0];
    expect(uRow).toEqual({ account_type: 'customer', account_status: 'approved', role: 'viewer', email_verified: true });
    expect(await q(db, `select user_id, city from customers where user_id=$1`, [U_VALID_CUST])).toEqual([{ user_id: U_VALID_CUST, city: 'Pune' }]);
    expect(await asSession(U_VALID_CUST, () => q(db, `select public.app_role() as r`))).toEqual([{ r: null }]);
    expect(await asSession(U_VALID_CUST, () => q(db, `select id from incidents`))).toEqual([]);
  });

  it('6. leaves existing approved operational user records completely unaffected', async () => {
    const existingAdmin = (await q(db, `select role, account_status, account_type, email_verified, is_active from users where id=$1`, [U.admin]))[0];
    const existingMgr = (await q(db, `select role, account_status, account_type, email_verified, is_active from users where id=$1`, [U.manager]))[0];
    expect(existingAdmin).toEqual({ role: 'admin', account_status: 'approved', account_type: 'staff', email_verified: true, is_active: true });
    expect(existingMgr).toEqual({ role: 'manager', account_status: 'approved', account_type: 'staff', email_verified: true, is_active: true });
  });
});
