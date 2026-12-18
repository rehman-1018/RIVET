import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, asUser, q, incidentId, U } from './helpers/pg';
import { changeStatus } from '@/lib/ops';
import { decideRegistration, adminManageUser, updateApprovalPolicy } from '@/lib/users';
import { currentProfile, currentUser, authorize } from '@/lib/permissions';
import { isCandidateEligible, computeUserStats, planWorkloadBatch, type WorkloadCandidate, type WorkloadTarget } from '@/lib/workload';
import { checkRateLimit, resetRateLimitsForTest } from '@/lib/rate-limit';

let db: PGlite;
let blrStore: string;
let chnStore: string;
let punStore: string;
let southRegion: string;
let punRegion: string;
let blrInc: string;

const SOUTH_MGR = '00000000-0000-0000-0000-0000000000c1';
const NORTH_MGR = '00000000-0000-0000-0000-0000000000c2';
const REG_ANALYST = '00000000-0000-0000-0000-0000000000d1';
const REG_ADMIN = '00000000-0000-0000-0000-0000000000d2';
const REG_STOREOPS = '00000000-0000-0000-0000-0000000000d3';
const REG_SUSPEND = '00000000-0000-0000-0000-0000000000d4';

const as = (u: string) => asUser(db, u);

async function sel(user: string, sql: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`);
  try {
    return (await db.query(sql)).rows as any[];
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

async function serviceRpc(fn: string, args: Record<string, unknown>) {
  const keys = Object.keys(args);
  const call = `select * from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
  const res = await db.query(call, keys.map((k) => args[k]));
  return res.rows[0] as any;
}

beforeAll(async () => {
  ({ db } = await makeDb());
  blrStore = (await q(db, `select id from stores where store_code='BLR-02'`))[0].id;
  chnStore = (await q(db, `select id from stores where store_code='CHN-03'`))[0].id;
  punStore = (await q(db, `select id from stores where store_code='PUN-02'`))[0].id;
  southRegion = (await q(db, `select region from stores where store_code='BLR-02'`))[0].region;
  punRegion = (await q(db, `select region from stores where store_code='PUN-02'`))[0].region;
  blrInc = await incidentId(db, 'BLR-02', 'billing_payment');

  for (const [id, email] of [
    [SOUTH_MGR, 'southmgr@rivet.test'],
    [NORTH_MGR, 'northmgr@rivet.test'],
    [REG_ANALYST, 'new.analyst@rivet.test'],
    [REG_ADMIN, 'new.admin@rivet.test'],
    [REG_STOREOPS, 'new.ops@rivet.test'],
    [REG_SUSPEND, 'suspend.test@rivet.test'],
  ]) {
    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')`, [id, email]);
  }
  await db.query(`update users set role='manager', scope_region=$2, account_status='approved', email_verified=true where id=$1`, [SOUTH_MGR, southRegion]);
  await db.query(`update users set role='manager', scope_region=$2, account_status='approved', email_verified=true where id=$1`, [NORTH_MGR, punRegion]);
  await db.query(`update users set store_id=$2 where id=$1`, [U.storeops, blrStore]);
  await db.query(`update users set store_id=$2 where id=$1`, [U.storeops2, chnStore]);
}, 120000);

describe('rate limiting', () => {
  it('enforces sliding-window request limits for registration & sensitive endpoints', () => {
    resetRateLimitsForTest();
    expect(checkRateLimit('reg:1.2.3.4', { limit: 2, windowMs: 60_000 }).ok).toBe(true);
    expect(checkRateLimit('reg:1.2.3.4', { limit: 2, windowMs: 60_000 }).ok).toBe(true);
    const blocked = checkRateLimit('reg:1.2.3.4', { limit: 2, windowMs: 60_000 });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
  });
});

describe('self-service registration & pending access denial', () => {
  it('keeps self-registered user pending as viewer, notifies Admin + scoped Manager, and blocks operational reads/writes', async () => {
    const reqRow = await serviceRpc('submit_registration_request', {
      p_user_id: REG_ANALYST,
      p_full_name: 'Neha Rao',
      p_email: 'new.analyst@rivet.test',
      p_requested_role: 'analyst',
      p_city: 'Bengaluru',
      p_requested_region: southRegion,
      p_requested_store_id: blrStore,
      p_reason: 'Store telemetry analyst',
    });

    expect(reqRow.status).toBe('pending');
    expect(reqRow.requested_role).toBe('analyst');

    const profile = (await q(db, `select role, account_status from users where id=$1`, [REG_ANALYST]))[0];
    expect(profile.role).toBe('viewer');
    expect(profile.account_status).toBe('pending');

    // Operational tables are completely hidden from pending user
    for (const tbl of ['stores', 'incidents', 'feedback', 'actions', 'ingestion_jobs']) {
      expect(await sel(REG_ANALYST, `select id from ${tbl}`), tbl).toHaveLength(0);
    }
    expect(await changeStatus(as(REG_ANALYST), { incidentId: blrInc, status: 'investigating' })).toMatchObject({
      ok: false,
      kind: 'permission',
    });

    // Applicant CAN view their own pending registration request
    const ownReq = await sel(REG_ANALYST, `select status, requested_role from registration_requests where id='${reqRow.id}'`);
    expect(ownReq).toHaveLength(1);
    expect(ownReq[0].status).toBe('pending');

    // Notifications: Admin & scoped SOUTH_MGR receive account_registration; NORTH_MGR & U.analyst do not
    const adminNotes = await sel(U.admin, `select type, request_id from notifications where user_id='${U.admin}' and type='account_registration'`);
    expect(adminNotes.some((n) => n.request_id === reqRow.id)).toBe(true);

    const southNotes = await sel(SOUTH_MGR, `select type, request_id from notifications where user_id='${SOUTH_MGR}' and type='account_registration'`);
    expect(southNotes.some((n) => n.request_id === reqRow.id)).toBe(true);

    const northNotes = await sel(NORTH_MGR, `select request_id from notifications where user_id='${NORTH_MGR}' and type='account_registration'`);
    expect(northNotes.some((n) => n.request_id === reqRow.id)).toBe(false);

    const analystNotes = await sel(U.analyst, `select request_id from notifications where type='account_registration'`);
    expect(analystNotes).toHaveLength(0);
  });

  it('never leaks direct registration notifications or admin requests to wrong-scope managers', async () => {
    const adminReq = await serviceRpc('submit_registration_request', {
      p_user_id: REG_ADMIN,
      p_full_name: 'Vikram Dev',
      p_email: 'new.admin@rivet.test',
      p_requested_role: 'admin',
      p_city: 'Mumbai',
      p_requested_region: punRegion,
      p_requested_store_id: null,
      p_reason: 'Requested admin access',
    });

    // Profile stays viewer + pending even when admin role was requested
    const p = (await q(db, `select role, account_status from users where id=$1`, [REG_ADMIN]))[0];
    expect(p).toEqual({ role: 'viewer', account_status: 'pending' });

    // Managers cannot see or decide an Admin request
    expect(await sel(NORTH_MGR, `select id from registration_requests where id='${adminReq.id}'`)).toHaveLength(0);
    expect(await sel(SOUTH_MGR, `select id from registration_requests where id='${adminReq.id}'`)).toHaveLength(0);

    // Direct notifications strictly isolated per recipient
    const adminNotif = (await q(db, `select id from notifications where user_id='${U.admin}' and request_id='${adminReq.id}'`))[0];
    expect(adminNotif).toBeTruthy();
    expect(await sel(SOUTH_MGR, `select id from notifications where id='${adminNotif.id}'`)).toHaveLength(0);
  });
});

describe('approval workflow, conflict prevention & role escalation guardrails', () => {
  it('blocks self-approval, out-of-scope approval, and role escalation by managers', async () => {
    const analystReqId = (await q(db, `select id from registration_requests where user_id=$1`, [REG_ANALYST]))[0].id;
    const adminReqId = (await q(db, `select id from registration_requests where user_id=$1`, [REG_ADMIN]))[0].id;

    // Wrong-region manager blocked
    expect(
      await decideRegistration(as(NORTH_MGR), {
        requestId: analystReqId,
        decision: 'approved',
        approvedRole: 'analyst',
        region: southRegion,
        storeId: blrStore,
        reason: null,
      }),
    ).toMatchObject({ ok: false, kind: 'permission' });

    // Scoped manager trying to escalate analyst request to manager/admin is blocked
    expect(
      await decideRegistration(as(SOUTH_MGR), {
        requestId: analystReqId,
        decision: 'approved',
        approvedRole: 'manager',
        region: southRegion,
        storeId: blrStore,
        reason: null,
      }),
    ).toMatchObject({ ok: false, kind: 'permission' });

    // Manager cannot approve an admin request
    expect(
      await decideRegistration(as(NORTH_MGR), {
        requestId: adminReqId,
        decision: 'approved',
        approvedRole: 'admin',
        region: null,
        storeId: null,
        reason: null,
      }),
    ).toMatchObject({ ok: false, kind: 'permission' });

    // Approval policy cannot be changed to let managers approve admins
    expect(
      await updateApprovalPolicy(as(U.admin), { roleName: 'admin', allowManagerApproval: true }),
    ).toMatchObject({ ok: false });

    // Self-approval is always blocked even if actor somehow held manager role
    await db.query(`update users set role='manager', account_status='approved' where id=$1`, [REG_SUSPEND]);
    const selfReq = await serviceRpc('submit_registration_request', {
      p_user_id: REG_SUSPEND,
      p_full_name: 'Self Tester',
      p_email: 'suspend.test@rivet.test',
      p_requested_role: 'analyst',
      p_city: 'Bengaluru',
      p_requested_region: southRegion,
      p_requested_store_id: null,
      p_reason: null,
    });
    // Temporarily give approved role to test self_approval_forbidden directly inside decide_registration_request
    await db.query(`update users set role='admin', account_status='approved' where id=$1`, [REG_SUSPEND]);
    expect(
      await decideRegistration(as(REG_SUSPEND), {
        requestId: selfReq.id,
        decision: 'approved',
        approvedRole: 'admin',
        region: null,
        storeId: null,
        reason: null,
      }),
    ).toMatchObject({ ok: false, kind: 'permission' });
    // Restore to pending viewer for later tests
    await db.query(`update users set role='viewer', account_status='pending' where id=$1`, [REG_SUSPEND]);
  });

  it('approves scoped request once, prevents concurrent duplicate decision, notifies applicant, and grants access', async () => {
    const analystReqId = (await q(db, `select id from registration_requests where user_id=$1`, [REG_ANALYST]))[0].id;

    // Scoped manager accepts analyst request
    const okRes = await decideRegistration(as(SOUTH_MGR), {
      requestId: analystReqId,
      decision: 'approved',
      approvedRole: 'analyst',
      region: southRegion,
      storeId: blrStore,
      reason: 'Approved for BLR-02',
    });
    expect(okRes.ok).toBe(true);

    // Concurrent/second attempt by Admin sees already_decided conflict
    const conflictRes = await decideRegistration(as(U.admin), {
      requestId: analystReqId,
      decision: 'rejected',
      approvedRole: null,
      region: null,
      storeId: null,
      reason: 'Duplicate click',
    });
    expect(conflictRes).toMatchObject({ ok: false, kind: 'validation' });
    expect((conflictRes as any).error).toMatch(/already been handled/i);

    // Approved analyst confirms email in auth.users, syncs via sync_my_email_verification RPC, then sees BLR-02 and account_approved notification
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [REG_ANALYST]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${REG_ANALYST}',false);`);
    await db.query(`select public.sync_my_email_verification('email')`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect((await sel(REG_ANALYST, `select id from stores`)).length).toBe(1);
    const decNote = await sel(REG_ANALYST, `select type, title from notifications where user_id='${REG_ANALYST}' and type='account_approved'`);
    expect(decNote).toHaveLength(1);
  });

  it('allows Admin to reject requests and enforce immediate suspension / reactivation & last-admin protection', async () => {
    const adminReqId = (await q(db, `select id from registration_requests where user_id=$1`, [REG_ADMIN]))[0].id;
    const rej = await decideRegistration(as(U.admin), {
      requestId: adminReqId,
      decision: 'rejected',
      approvedRole: null,
      region: null,
      storeId: null,
      reason: 'Use existing SSO admin account',
    });
    expect(rej.ok).toBe(true);
    expect(await sel(REG_ADMIN, `select id from incidents`)).toHaveLength(0);
    const rejNote = await sel(REG_ADMIN, `select type from notifications where user_id='${REG_ADMIN}' and type='account_rejected'`);
    expect(rejNote).toHaveLength(1);

    // Approve REG_STOREOPS then suspend & reactivate via Admin
    const opsReq = await serviceRpc('submit_registration_request', {
      p_user_id: REG_STOREOPS,
      p_full_name: 'Kiran Store',
      p_email: 'new.ops@rivet.test',
      p_requested_role: 'store_ops',
      p_city: 'Chennai',
      p_requested_region: southRegion,
      p_requested_store_id: chnStore,
      p_reason: 'Shift lead',
    });
    expect(
      (
        await decideRegistration(as(U.admin), {
          requestId: opsReq.id,
          decision: 'approved',
          approvedRole: 'store_ops',
          region: southRegion,
          storeId: chnStore,
          reason: null,
        })
      ).ok,
    ).toBe(true);
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [REG_STOREOPS]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${REG_STOREOPS}',false);`);
    await db.query(`select public.sync_my_email_verification('email')`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect((await sel(REG_STOREOPS, `select id from stores`)).length).toBe(1);

    // Suspend -> immediate operational access denial
    const sus = await adminManageUser(as(U.admin), {
      userId: REG_STOREOPS,
      role: null,
      accountStatus: 'suspended',
      scopeRegion: null,
      storeId: null,
      department: 'Store Operations',
      isActive: false,
      reason: 'Left shift',
      clearScope: false,
    });
    expect(sus.ok).toBe(true);
    expect(await sel(REG_STOREOPS, `select id from stores`)).toHaveLength(0);
    expect(await changeStatus(as(REG_STOREOPS), { incidentId: blrInc, status: 'investigating' })).toMatchObject({
      ok: false,
      kind: 'permission',
    });

    // Reactivate -> access restored
    expect(
      (
        await adminManageUser(as(U.admin), {
          userId: REG_STOREOPS,
          role: 'store_ops',
          accountStatus: 'approved',
          scopeRegion: southRegion,
          storeId: chnStore,
          department: 'Store Operations',
          isActive: true,
          reason: 'Returned',
          clearScope: false,
        })
      ).ok,
    ).toBe(true);
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [REG_STOREOPS]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${REG_STOREOPS}',false);`);
    await db.query(`select public.sync_my_email_verification('email')`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect((await sel(REG_STOREOPS, `select id from stores`)).length).toBe(1);

    // Cannot suspend the last active admin
    expect(
      await adminManageUser(as(U.admin), {
        userId: U.admin,
        role: null,
        accountStatus: 'suspended',
        scopeRegion: null,
        storeId: null,
        department: null,
        isActive: false,
        reason: null,
        clearScope: false,
      }),
    ).toMatchObject({ ok: false, kind: 'validation' });

    // Audit log recorded role & suspension events
    const audits = await sel(U.admin, `select action from user_role_audit where target_user_id='${REG_STOREOPS}'`);
    expect(audits.length).toBeGreaterThanOrEqual(3);
  });
});

describe('AI workload distribution & server assignment validation', () => {
  it('excludes ineligible users, balances fair workload across eligible team members, and validates server RPC', async () => {
    const candidates: WorkloadCandidate[] = [
      {
        id: 'u-pending',
        name: 'Pending User',
        role: 'store_ops',
        account_status: 'pending',
        is_active: true,
        scope_region: southRegion,
        store_id: blrStore,
        department: 'Store Operations',
        skills: ['refrigeration'],
      },
      {
        id: 'u-suspended',
        name: 'Suspended User',
        role: 'store_ops',
        account_status: 'approved',
        is_active: false,
        scope_region: southRegion,
        store_id: blrStore,
        department: 'Store Operations',
        skills: [],
      },
      {
        id: 'u-wrong-store',
        name: 'Other Store',
        role: 'store_ops',
        account_status: 'approved',
        is_active: true,
        scope_region: southRegion,
        store_id: chnStore,
        department: 'Store Operations',
        skills: [],
      },
      {
        id: 'u-ops-heavy',
        name: 'Heavy Load Ops',
        role: 'store_ops',
        account_status: 'approved',
        is_active: true,
        scope_region: southRegion,
        store_id: blrStore,
        department: 'Store Operations',
        skills: ['refrigeration'],
      },
      {
        id: 'u-ops-fresh',
        name: 'Fresh Ops',
        role: 'store_ops',
        account_status: 'approved',
        is_active: true,
        scope_region: southRegion,
        store_id: blrStore,
        department: 'Store Operations',
        skills: ['refrigeration'],
      },
      {
        id: 'u-mgr',
        name: 'South Manager',
        role: 'manager',
        account_status: 'approved',
        is_active: true,
        scope_region: southRegion,
        store_id: null,
        department: 'Store Operations',
        skills: [],
      },
    ];

    const targets: WorkloadTarget[] = [
      {
        targetType: 'incident',
        targetId: 't-1',
        incidentId: 't-1',
        title: 'Chiller compressor alarm',
        category: 'refrigeration',
        severity: 'critical',
        priority: 'P1',
        department: 'Store Operations',
        storeId: blrStore,
        storeCode: 'BLR-02',
        region: southRegion,
        isSignal: false,
      },
      {
        targetType: 'action',
        targetId: 't-2',
        incidentId: 't-1',
        actionId: 't-2',
        title: 'Inspect dairy chiller seals',
        category: 'refrigeration',
        severity: 'medium',
        priority: 'P3',
        department: 'Store Operations',
        storeId: blrStore,
        storeCode: 'BLR-02',
        region: southRegion,
        isSignal: false,
      },
    ];

    expect(isCandidateEligible(candidates[0], targets[0])).toBe(false);
    expect(isCandidateEligible(candidates[1], targets[0])).toBe(false);
    expect(isCandidateEligible(candidates[2], targets[0])).toBe(false);
    expect(isCandidateEligible(candidates[4], targets[0])).toBe(true);

    const stats = computeUserStats(
      candidates,
      [
        { assigned_to: 'u-ops-heavy', priority: 'P1' },
        { assigned_to: 'u-ops-heavy', priority: 'P2' },
        { assigned_to: 'u-ops-heavy', priority: 'P2' },
      ],
      [{ assigned_to: 'u-ops-heavy', priority: 'high', due_date: '2020-01-01' }],
      '2026-12-10',
    );

    const plans = planWorkloadBatch(targets, candidates, stats, { mode: 'auto', autoAssignCritical: false });
    expect(plans).toHaveLength(2);
    // P1 critical incident requires human confirmation when autoAssignCritical=false
    expect(plans[0].target.priority).toBe('P1');
    expect(plans[0].requiresConfirmation).toBe(true);
    // P3 action picks u-ops-fresh over u-ops-heavy because heavy has open + overdue penalty
    expect(plans[1].best?.userId).toBe('u-ops-fresh');
    expect(plans[1].requiresConfirmation).toBe(false);

    // Server RPC blocks assigning an out-of-scope store user (U.storeops2 is pinned to CHN-03, incident is BLR-02)
    await expect(
      as(U.admin).rpc('apply_workload_assignment', {
        p_target_type: 'incident',
        p_target_id: blrInc,
        p_assignee: U.storeops2,
        p_reason: 'Cross-store test',
        p_recommendation_id: null,
        p_force: false,
      }),
    ).resolves.toMatchObject({ error: expect.objectContaining({ message: expect.stringMatching(/invalid_assignee/) }) });

    // Clear assignee first if seeded, then assign valid U.storeops (BLR-02) and verify notification + audit
    await db.query(`update incidents set assigned_to=null where id=$1`, [blrInc]);
    const assigned = await as(U.admin).rpc('apply_workload_assignment', {
      p_target_type: 'incident',
      p_target_id: blrInc,
      p_assignee: U.storeops,
      p_reason: 'Matched BLR-02 refrigeration ops',
      p_recommendation_id: null,
      p_force: false,
    });
    expect(assigned.error).toBeNull();

    // Duplicate non-forced assignment blocked
    const dup = await as(U.admin).rpc('apply_workload_assignment', {
      p_target_type: 'incident',
      p_target_id: blrInc,
      p_assignee: SOUTH_MGR,
      p_reason: 'Duplicate test',
      p_recommendation_id: null,
      p_force: false,
    });
    expect(dup.error?.message).toMatch(/already_assigned/);
  });
});

describe('pre-Stage-8 schema backward compatibility in currentProfile/currentUser', () => {
  it('preserves confirmed operational roles when Stage 8/9 columns do not exist while blocking viewer classification as staff', async () => {
    const preStage8AnalystSb: any = {
      auth: { getUser: async () => ({ data: { user: { id: U.analyst, email: 'analyst@rivet.test', email_confirmed_at: '2026-12-01T00:00:00Z' } } }) },
      from: () => ({
        select: (cols: string) => ({
          eq: () => ({
            maybeSingle: async () =>
              cols.includes('account_status')
                ? { data: null, error: { code: '42703', message: 'column users.account_status does not exist' } }
                : { data: { name: 'Analyst', email: 'analyst@rivet.test', role: 'analyst', scope_region: null, store_id: null }, error: null },
          }),
        }),
      }),
    };

    const analystProfile = await currentProfile(preStage8AnalystSb);
    expect(analystProfile).toMatchObject({ id: U.analyst, role: 'analyst', account_type: 'staff', account_status: 'approved', is_active: true, email_verified: true });
    const analystCu = await currentUser(preStage8AnalystSb);
    expect(analystCu).toMatchObject({ id: U.analyst, role: 'analyst' });
    expect(await authorize(preStage8AnalystSb, 'ingest')).toMatchObject({ ok: true });

    const preStage8ViewerSb: any = {
      auth: { getUser: async () => ({ data: { user: { id: U.viewer, email: 'viewer@rivet.test', email_confirmed_at: '2026-12-01T00:00:00Z' } } }) },
      from: () => ({
        select: (cols: string) => ({
          eq: () => ({
            maybeSingle: async () =>
              cols.includes('account_status')
                ? { data: null, error: { code: '42703', message: 'column users.account_status does not exist' } }
                : { data: { name: 'Viewer', email: 'viewer@rivet.test', role: 'viewer', scope_region: null, store_id: null }, error: null },
          }),
        }),
      }),
    };

    const viewerProfile = await currentProfile(preStage8ViewerSb);
    expect(viewerProfile).toMatchObject({ id: U.viewer, role: 'viewer', account_type: 'unassigned' });
    expect(await currentUser(preStage8ViewerSb)).toBeNull();
    expect(await authorize(preStage8ViewerSb, 'operate')).toMatchObject({ ok: false });
  });

  it('still returns null when no user row exists even on legacy fallback query', async () => {
    const missingSb: any = {
      auth: { getUser: async () => ({ data: { user: { id: U.viewer, email: 'missing@rivet.test', email_confirmed_at: '2026-12-01T00:00:00Z' } } }) },
      from: () => ({
        select: (cols: string) => ({
          eq: () => ({
            maybeSingle: async () =>
              cols.includes('account_status')
                ? { data: null, error: { code: '42703', message: 'column users.account_status does not exist' } }
                : { data: null, error: null },
          }),
        }),
      }),
    };
    expect(await currentProfile(missingSb)).toBeNull();
  });
});
