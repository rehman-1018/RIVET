// Real-migration PGlite integration tests for Stage 11:
// Strict Company, Store & Role Isolation + Account Creation & Single-Use Invitations.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q, U } from './helpers/pg';
import { generateInvitationToken, hashInvitationToken } from '@/lib/invitations';

let db: PGlite;

const COMP_A_ADMIN = '00000000-0000-4000-b000-000000000101';
const COMP_B_ADMIN = '00000000-0000-4000-b000-000000000201';
const COMP_B_MGR_S1 = '00000000-0000-4000-b000-000000000202';
const COMP_B_WORKER_S1 = '00000000-0000-4000-b000-000000000203';
const COMP_B_WORKER_S2 = '00000000-0000-4000-b000-000000000204';
const PENDING_REG_USER = '00000000-0000-4000-b000-000000000205';
const INVITEE_USER = '00000000-0000-4000-b000-000000000206';
const INVITEE_USER_2 = '00000000-0000-4000-b000-000000000207';
const LEGACY_UNPINNED_MGR = '00000000-0000-4000-b000-000000000208';

let compAId = '';
let compBId = '';
let storeA1Id = '';
let storeB1Id = '';
let storeB2Id = '';
let incA1Id = '';
let incB1Id = '';
let incB2Id = '';

async function asAuthRows(userId: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    return (await db.query(sql, params)).rows as any[];
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

async function asAuthError(userId: string, sql: string, params: unknown[] = []) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`);
  try {
    await db.query(sql, params);
    return null;
  } catch (e: any) {
    return String(e?.message ?? e);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

beforeAll(async () => {
  ({ db } = await makeDb());

  // Seed auth.users rows for multi-company isolation scenarios
  const seedUsers: [string, string][] = [
    [COMP_A_ADMIN, 'alpha-admin@company-a.test'],
    [COMP_B_ADMIN, 'beta-admin@company-b.test'],
    [COMP_B_MGR_S1, 'mgr-b1@company-b.test'],
    [COMP_B_WORKER_S1, 'worker-b1@company-b.test'],
    [COMP_B_WORKER_S2, 'worker-b2@company-b.test'],
    [PENDING_REG_USER, 'pending-applicant@company-b.test'],
    [INVITEE_USER, 'invited-worker@company-b.test'],
    [INVITEE_USER_2, 'wrong-person@company-b.test'],
    [LEGACY_UNPINNED_MGR, 'legacy-mgr@company-a.test'],
  ];
  for (const [uid, email] of seedUsers) {
    await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, $2, '{}')`, [uid, email]);
  }

  // Register Company A and Company B via official SECURITY DEFINER RPC
  const regA = (
    await db.query(
      `select public.register_company_admin($1, 'Alpha Admin', 'alpha-admin@company-a.test', 'Alpha Retail Pvt Ltd', 'ALPHA-CO', 'Bengaluru', '+919900000101', 'VP Retail') as res`,
      [COMP_A_ADMIN],
    )
  ).rows[0] as any;
  compAId = regA.res.company_id;
  await db.query(`update public.users set email_verified = true where id = $1`, [COMP_A_ADMIN]);

  const regB = (
    await db.query(
      `select public.register_company_admin($1, 'Beta Admin', 'beta-admin@company-b.test', 'Beta Stores India', 'BETA-CO', 'Mumbai', '+919900000201', 'Director') as res`,
      [COMP_B_ADMIN],
    )
  ).rows[0] as any;
  compBId = regB.res.company_id;
  await db.query(`update public.users set email_verified = true where id = $1`, [COMP_B_ADMIN]);

  // Create isolated stores in Company A and Company B
  storeA1Id = (
    (await db.query(
      `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ALP-01', 'Alpha Bengaluru Central', 'South', 'Bengaluru') returning id`,
      [compAId],
    )).rows[0] as any
  ).id as string;

  storeB1Id = (
    (await db.query(
      `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'BET-01', 'Beta Mumbai West', 'West', 'Mumbai') returning id`,
      [compBId],
    )).rows[0] as any
  ).id as string;

  storeB2Id = (
    (await db.query(
      `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'BET-02', 'Beta Delhi North', 'North', 'Delhi') returning id`,
      [compBId],
    )).rows[0] as any
  ).id as string;

  // Bind Company B staff to strictly one store each (handle_new_auth_user auto-creates stub rows)
  await db.exec(`select set_config('rivet.trusted_op', '1', false);`);
  await db.query(
    `insert into public.users(id, name, email, role, account_status, account_type, company_id, store_id, scope_region, designation, email_verified, is_active, scope_review_required)
     values
       ($1, 'Beta Store1 Manager', 'mgr-b1@company-b.test', 'manager', 'approved', 'staff', $4, $5, 'West', 'Branch Manager', true, true, false),
       ($2, 'Beta Store1 Worker', 'worker-b1@company-b.test', 'store_ops', 'approved', 'staff', $4, $5, 'West', 'Cashier Lead', true, true, false),
       ($3, 'Beta Store2 Worker', 'worker-b2@company-b.test', 'store_ops', 'approved', 'staff', $4, $6, 'North', 'Floor Associate', true, true, false)
     on conflict (id) do update set
       name = excluded.name,
       role = excluded.role,
       account_status = 'approved',
       account_type = 'staff',
       company_id = excluded.company_id,
       store_id = excluded.store_id,
       scope_region = excluded.scope_region,
       designation = excluded.designation,
       email_verified = true,
       is_active = true,
       scope_review_required = false`,
    [COMP_B_MGR_S1, COMP_B_WORKER_S1, COMP_B_WORKER_S2, compBId, storeB1Id, storeB2Id],
  );
  // Seed legacy unpinned Company A manager to verify backfill safety + admin review queue clearing
  await db.query(
    `insert into public.users(id, name, email, role, account_status, account_type, company_id, store_id, scope_region, email_verified, is_active, scope_review_required)
     values ($1, 'Legacy Unpinned Mgr', 'legacy-mgr@company-a.test', 'manager', 'approved', 'staff', $2, null, 'South', true, true, true)
     on conflict (id) do update set
       name = excluded.name,
       role = 'manager',
       account_status = 'approved',
       account_type = 'staff',
       company_id = excluded.company_id,
       store_id = null,
       scope_region = 'South',
       email_verified = true,
       is_active = true,
       scope_review_required = true`,
    [LEGACY_UNPINNED_MGR, compAId],
  );
  await db.exec(`select set_config('rivet.trusted_op', '', false);`);

  // Seed company-isolated incidents & feedback rows (company scope flows through store_id -> stores.company_id)
  incA1Id = (
    (await db.query(
      `insert into public.incidents(store_id, region, category, department, title, severity, confidence, priority, status, first_detected_at, last_observed_at, observed_count, dedupe_key, is_signal)
       values ($1, 'South', 'billing_payment', 'Store Operations', 'Alpha POS timeout', 'critical', 0.92, 'P1', 'new', now(), now(), 4, 'alp-01|billing|1', true) returning id`,
      [storeA1Id],
    )).rows[0] as any
  ).id as string;

  incB1Id = (
    (await db.query(
      `insert into public.incidents(store_id, region, category, department, title, severity, confidence, priority, status, first_detected_at, last_observed_at, observed_count, dedupe_key, is_signal)
       values ($1, 'West', 'refrigeration', 'Store Operations', 'Beta1 Chiller fault', 'high', 0.88, 'P2', 'new', now(), now(), 3, 'bet-01|refrig|1', true) returning id`,
      [storeB1Id],
    )).rows[0] as any
  ).id as string;

  incB2Id = (
    (await db.query(
      `insert into public.incidents(store_id, region, category, department, title, severity, confidence, priority, status, first_detected_at, last_observed_at, observed_count, dedupe_key, is_signal)
       values ($1, 'North', 'cleanliness', 'Store Operations', 'Beta2 Floor spill', 'medium', 0.81, 'P3', 'new', now(), now(), 3, 'bet-02|clean|1', false) returning id`,
      [storeB2Id],
    )).rows[0] as any
  ).id as string;

  await db.query(
    `insert into public.feedback(store_id, company_id, channel, original_text, normalized_text, "timestamp", content_hash, data_source)
     values
       ($1, $4, 'staff_note', 'Alpha payment machine down', 'alpha payment machine down', now(), md5('alpha-fb-1'), 'operational'),
       ($2, $5, 'staff_note', 'Beta1 milk chiller warm', 'beta1 milk chiller warm', now(), md5('beta1-fb-1'), 'operational'),
       ($3, $5, 'staff_note', 'Beta2 aisle sticky floor', 'beta2 aisle sticky floor', now(), md5('beta2-fb-1'), 'operational')`,
    [storeA1Id, storeB1Id, storeB2Id, compAId, compBId],
  );

  await db.query(
    `insert into public.notifications(user_id, company_id, incident_id, type, title, body, dedupe_key)
     values
       (null, $1, $3, 'critical_incident', 'Alpha Alert', 'Alpha POS alert', 'alpha-alert-1'),
       (null, $2, $4, 'critical_incident', 'Beta1 Alert', 'Beta1 Chiller alert', 'beta1-alert-1'),
       (null, $2, $5, 'critical_incident', 'Beta2 Alert', 'Beta2 Spill alert', 'beta2-alert-1')`,
    [compAId, compBId, incA1Id, incB1Id, incB2Id],
  );

  await db.query(
    `insert into public.workload_batches(company_id, created_by, mode, status, total_items)
     values ($1, $3, 'recommended', 'completed', 1), ($2, $4, 'recommended', 'completed', 2)`,
    [compAId, compBId, COMP_A_ADMIN, COMP_B_ADMIN],
  );
}, 120000);

describe('Stage 11 — Company Admin registration & uniqueness', () => {
  it('binds a new Company Admin strictly to their new company and rejects duplicate company_code', async () => {
    const uRows = await q(db, `select role, account_status, company_id, store_id, scope_review_required from public.users where id = $1`, [COMP_A_ADMIN]);
    expect(uRows[0]).toMatchObject({
      role: 'admin',
      account_status: 'approved',
      company_id: compAId,
      store_id: null,
      scope_review_required: false,
    });

    const dupUid = '00000000-0000-4000-b000-000000000199';
    await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, 'dup@test.in', '{}')`, [dupUid]);
    await expect(
      db.query(
        `select public.register_company_admin($1, 'Dup Admin', 'dup@test.in', 'Duplicate Corp', 'ALPHA-CO', 'Delhi', null, 'Admin')`,
        [dupUid],
      ),
    ).rejects.toThrow(/company_already_exists/i);
  });
});

describe('Stage 11 — Store Manager & Worker registration rules', () => {
  it('requires mandatory store selection for manager/store_ops when registering for a company', async () => {
    await expect(
      db.query(
        `select public.submit_registration_request($1, 'Pending User', 'pending-applicant@company-b.test', 'manager', 'Mumbai', null, null, 'Managing Beta1', $2, 'Store Manager', '+919900000205')`,
        [PENDING_REG_USER, compBId],
      ),
    ).rejects.toThrow(/store_required_for_role/i);
  });

  it('rejects cross-company store selection mismatch on registration and accepts matching company store', async () => {
    // Attempt to register into Company B using Company A's store
    await expect(
      db.query(
        `select public.submit_registration_request($1, 'Pending User', 'pending-applicant@company-b.test', 'store_ops', 'Bengaluru', 'South', $2, 'Floor', $3, 'Cashier', '+919900000205')`,
        [PENDING_REG_USER, storeA1Id, compBId],
      ),
    ).rejects.toThrow(/cross_company_store_mismatch/i);

    // Register legitimately into Company B + Store B1
    const res = await db.query(
      `select (public.submit_registration_request($1, 'Pending User', 'pending-applicant@company-b.test', 'store_ops', 'Mumbai', null, $2, 'Morning shift', $3, 'Associate', '+919900000205')).id as req_id`,
      [PENDING_REG_USER, storeB1Id, compBId],
    );
    expect((res.rows[0] as any).req_id).toBeTruthy();

    // Pending account starts unprivileged with company_id pinned and cannot query incidents
    const pendingInc = await asAuthRows(PENDING_REG_USER, `select id from public.incidents`);
    expect(pendingInc).toHaveLength(0);
  });
});

describe('Stage 11 — Strict cross-company & single-store RLS isolation', () => {
  it('Company A Admin sees Company A data ONLY and cannot see Company B stores, incidents, feedback, users, batches, or notifications', async () => {
    const aStores = await asAuthRows(COMP_A_ADMIN, `select store_code from public.stores order by store_code`);
    expect(aStores.map((s) => s.store_code)).toEqual(['ALP-01']);

    const aInc = await asAuthRows(COMP_A_ADMIN, `select id, title from public.incidents`);
    expect(aInc.map((r) => r.id)).toEqual([incA1Id]);

    const aFb = await asAuthRows(COMP_A_ADMIN, `select original_text from public.feedback`);
    expect(aFb.map((r) => r.original_text)).toEqual(['Alpha payment machine down']);

    const aUsers = await asAuthRows(COMP_A_ADMIN, `select company_id from public.users`);
    expect(aUsers.length).toBeGreaterThan(0);
    expect(aUsers.every((u) => u.company_id === compAId)).toBe(true);

    const aBatches = await asAuthRows(COMP_A_ADMIN, `select company_id from public.workload_batches`);
    expect(aBatches.every((b) => b.company_id === compAId)).toBe(true);

    const aNotes = await asAuthRows(COMP_A_ADMIN, `select title from public.notifications`);
    expect(aNotes.some((n) => n.title === 'Beta1 Alert' || n.title === 'Beta2 Alert')).toBe(false);
  });

  it('Company B Store 1 Manager is locked to BET-01 ONLY and cannot see BET-02 or Company A rows', async () => {
    const mgrStores = await asAuthRows(COMP_B_MGR_S1, `select store_code from public.stores`);
    expect(mgrStores.map((s) => s.store_code)).toEqual(['BET-01']);

    const mgrInc = await asAuthRows(COMP_B_MGR_S1, `select id from public.incidents`);
    expect(mgrInc.map((r) => r.id)).toEqual([incB1Id]);

    const mgrFb = await asAuthRows(COMP_B_MGR_S1, `select original_text from public.feedback`);
    expect(mgrFb.map((f) => f.original_text)).toEqual(['Beta1 milk chiller warm']);

    const mgrNotes = await asAuthRows(COMP_B_MGR_S1, `select title from public.notifications`);
    expect(mgrNotes.some((n) => n.title === 'Beta2 Alert' || n.title === 'Alpha Alert')).toBe(false);

    // Company B Admin (owner of Company B) sees both BET-01 and BET-02, still never ALP-01
    const bAdminStores = await asAuthRows(COMP_B_ADMIN, `select store_code from public.stores order by store_code`);
    expect(bAdminStores.map((s) => s.store_code)).toEqual(['BET-01', 'BET-02']);
  });

  it('Workers see strictly their assigned store and cannot escalate their own role, company, or store_id', async () => {
    expect((await asAuthRows(COMP_B_WORKER_S1, `select id from public.incidents`)).map((r) => r.id)).toEqual([incB1Id]);
    expect((await asAuthRows(COMP_B_WORKER_S2, `select id from public.incidents`)).map((r) => r.id)).toEqual([incB2Id]);

    const escRoleErr = await asAuthError(
      COMP_B_WORKER_S1,
      `update public.users set role = 'admin' where id = $1`,
      [COMP_B_WORKER_S1],
    );
    expect(escRoleErr).toMatch(/row-level security|not_permitted|privilege_escalation_forbidden|permission denied/i);

    const escCompErr = await asAuthError(
      COMP_B_WORKER_S1,
      `update public.users set company_id = $2 where id = $1`,
      [COMP_B_WORKER_S1, compAId],
    );
    expect(escCompErr).toMatch(/row-level security|not_permitted|privilege_escalation_forbidden|cross_company_store_mismatch|permission denied/i);

    const escStoreErr = await asAuthError(
      COMP_B_WORKER_S1,
      `update public.users set store_id = $2 where id = $1`,
      [COMP_B_WORKER_S1, storeB2Id],
    );
    expect(escStoreErr).toMatch(/row-level security|not_permitted|privilege_escalation_forbidden|cross_company_store_mismatch|permission denied/i);
  });
});

describe('Stage 11 — Single-use & scoped staff invitations', () => {
  it('enforces store & role restrictions on creation, email binding on acceptance, and single-use consumption', async () => {
    const token1 = generateInvitationToken();
    const hash1 = hashInvitationToken(token1);

    // Store B1 Manager CANNOT invite another Store Manager or invite into Store B2
    const mgrEscErr = await asAuthError(
      COMP_B_MGR_S1,
      `select public.create_invitation('invited-mgr@company-b.test', null, 'manager', $1, 'Mgr', $2, now() + interval '7 days')`,
      [storeB1Id, hash1],
    );
    expect(mgrEscErr).toMatch(/not_permitted|forbidden/i);

    const mgrCrossStoreErr = await asAuthError(
      COMP_B_MGR_S1,
      `select public.create_invitation('invited-w2@company-b.test', null, 'store_ops', $1, 'Cashier', $2, now() + interval '7 days')`,
      [storeB2Id, hash1],
    );
    expect(mgrCrossStoreErr).toMatch(/not_permitted/i);

    // Store B1 Manager CAN invite a worker strictly to Store B1
    const invRows = await asAuthRows(
      COMP_B_MGR_S1,
      `select (public.create_invitation('invited-worker@company-b.test', '+919900000206', 'store_ops', $1, 'Floor Ops', $2, now() + interval '7 days')).id as inv_id`,
      [storeB1Id, hash1],
    );
    expect(invRows[0].inv_id).toBeTruthy();

    // Another email CANNOT redeem this invitation
    await expect(
      db.query(
        `select public.accept_invitation($1, $2, 'Wrong Person', 'wrong-person@company-b.test', '+919900000207')`,
        [INVITEE_USER_2, hash1],
      ),
    ).rejects.toThrow(/invitation_identity_mismatch/i);

    // Intended invitee accepts and gets pinned to Company B + Store B1 + store_ops
    const accRes = (
      await db.query(
        `select public.accept_invitation($1, $2, 'Invited Worker', 'invited-worker@company-b.test', '+919900000206') as res`,
        [INVITEE_USER, hash1],
      )
    ).rows[0] as any;
    expect(accRes.res).toMatchObject({
      company_id: compBId,
      store_id: storeB1Id,
      assigned_role: 'store_ops',
      account_status: 'approved',
    });

    // Token cannot be reused a second time
    await expect(
      db.query(
        `select public.accept_invitation($1, $2, 'Invited Worker', 'invited-worker@company-b.test', '+919900000206')`,
        [INVITEE_USER, hash1],
      ),
    ).rejects.toThrow(/invitation_already_used/i);

    // Revoked token cannot be accepted
    const token2 = generateInvitationToken();
    const hash2 = hashInvitationToken(token2);
    const inv2 = await asAuthRows(
      COMP_B_ADMIN,
      `select (public.create_invitation('wrong-person@company-b.test', null, 'manager', $1, 'Deputy Manager', $2, now() + interval '7 days')).id as inv_id`,
      [storeB2Id, hash2],
    );
    await asAuthRows(COMP_B_ADMIN, `select public.revoke_invitation($1)`, [inv2[0].inv_id]);
    await expect(
      db.query(
        `select public.accept_invitation($1, $2, 'Wrong Person', 'wrong-person@company-b.test', null)`,
        [INVITEE_USER_2, hash2],
      ),
    ).rejects.toThrow(/invitation_revoked/i);
  });
});

describe('Stage 11 — Legacy unpinned manager backfill & admin review resolution', () => {
  it('flags legacy unpinned manager for review and clears scope_review_required once Company Admin assigns a store', async () => {
    const before = await q(db, `select scope_review_required, store_id from public.users where id = $1`, [LEGACY_UNPINNED_MGR]);
    expect(before[0]).toMatchObject({ scope_review_required: true, store_id: null });

    // Cross-company store assignment is rejected
    const crossErr = await asAuthError(
      COMP_A_ADMIN,
      `select public.admin_manage_user($1, null, null, null, $2, null, null, 'Assign wrong company', false, null)`,
      [LEGACY_UNPINNED_MGR, storeB1Id],
    );
    expect(crossErr).toMatch(/cross_company_store_mismatch/i);

    // Same-company assignment succeeds and clears review flag
    await asAuthRows(
      COMP_A_ADMIN,
      `select public.admin_manage_user($1, null, null, null, $2, null, null, 'Pinned to ALP-01', false, 'Branch Lead')`,
      [LEGACY_UNPINNED_MGR, storeA1Id],
    );
    const after = await q(db, `select scope_review_required, store_id, designation from public.users where id = $1`, [LEGACY_UNPINNED_MGR]);
    expect(after[0]).toMatchObject({
      scope_review_required: false,
      store_id: storeA1Id,
      designation: 'Branch Lead',
    });

    // Core legacy core account U.admin stays intact
    const legacyAdmin = await q(db, `select role, account_status, company_id from public.users where id = $1`, [U.admin]);
    expect(legacyAdmin[0]).toMatchObject({ role: 'admin', account_status: 'approved' });
  });
});
