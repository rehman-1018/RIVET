import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { asUser, makeDb, q } from './helpers/pg';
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

const COMP_ADMIN = '61000000-0000-4000-a000-000000000001';
const HYD_MGR = '61000000-0000-4000-a000-000000000002';
const HYD_INV_SPEC = '61000000-0000-4000-a000-000000000003';
const HYD_BILL_SPEC = '61000000-0000-4000-a000-000000000004';
const HYD_MAINT_SPEC = '61000000-0000-4000-a000-000000000005';
const BLR_OTHER_WKR = '61000000-0000-4000-a000-000000000006';

let db: PGlite;
let compId = '';
let hydStoreId = '';
let blrStoreId = '';

beforeAll(async () => {
  const setup = await makeDb({ seed: false });
  db = setup.db;

  for (const [id, email] of [
    [COMP_ADMIN, 'ai-admin@test.in'],
    [HYD_MGR, 'ai-mgr@test.in'],
    [HYD_INV_SPEC, 'ai-inv@test.in'],
    [HYD_BILL_SPEC, 'ai-bill@test.in'],
    [HYD_MAINT_SPEC, 'ai-maint@test.in'],
    [BLR_OTHER_WKR, 'ai-blr@test.in'],
  ]) {
    await db.query(
      `insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at) values ($1, $2, '{}', now()) on conflict do nothing`,
      [id, email],
    );
  }

  compId = (
    await q(
      db,
      `select ((public.register_company_admin($1, 'AI Admin', 'ai-admin@test.in', 'AI Retail Corp', 'AI-RET', 'Hyderabad', '+919900060001', 'Admin'))->>'company_id') as cid`,
      [COMP_ADMIN],
    )
  )[0].cid;

  hydStoreId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'HYD-10', 'Hyderabad Jubilee', 'South', 'Hyderabad') returning id`,
      [compId],
    )
  )[0].id;

  blrStoreId = (
    await q(
      db,
      `insert into public.stores(company_id, store_code, store_name, region, city)
       values ($1, 'BLR-10', 'Bengaluru Whitefield', 'South', 'Bengaluru') returning id`,
      [compId],
    )
  )[0].id;

  await db.exec(`select set_config('rivet.trusted_op', '1', false);`);
  await db.query(
    `insert into public.users(id, name, email, role, account_status, account_type, company_id, store_id, scope_region, department, skills, email_verified, is_active)
     values
       ($1, 'Hyd Store Manager', 'ai-mgr@test.in', 'manager', 'approved', 'staff', $6, $7, 'South', 'Store Operations', array['hr','escalation'], true, true),
       ($2, 'Inventory Lead Priya', 'ai-inv@test.in', 'store_ops', 'approved', 'staff', $6, $7, 'South', 'Supply Chain', array['inventory','replenishment','stock'], true, true),
       ($3, 'Billing Lead Arjun', 'ai-bill@test.in', 'store_ops', 'approved', 'staff', $6, $7, 'South', 'Store Operations', array['billing','pos','checkout'], true, true),
       ($4, 'Maintenance Tech Ravi', 'ai-maint@test.in', 'store_ops', 'approved', 'staff', $6, $7, 'South', 'Store Operations', array['maintenance','refrigeration','chiller'], true, true),
       ($5, 'BLR Worker Unauthorized for HYD', 'ai-blr@test.in', 'store_ops', 'approved', 'staff', $6, $8, 'South', 'Supply Chain', array['inventory'], true, true)
     on conflict (id) do update set
       role = excluded.role, company_id = excluded.company_id, store_id = excluded.store_id, department = excluded.department, skills = excluded.skills, account_status = 'approved', account_type = 'staff', email_verified = true, is_active = true`,
    [HYD_MGR, HYD_INV_SPEC, HYD_BILL_SPEC, HYD_MAINT_SPEC, BLR_OTHER_WKR, compId, hydStoreId, blrStoreId],
  );
  await db.exec(`select set_config('rivet.trusted_op', '', false);`);
}, 120000);

describe('Part 3 & Part 5 — AI Owner Assignment, Deduplication & Explanation', () => {
  const buildCandidates = (): WorkloadCandidate[] => [
    {
      id: HYD_MGR,
      name: 'Hyd Store Manager',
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
      id: HYD_INV_SPEC,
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
      id: HYD_BILL_SPEC,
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
      id: HYD_MAINT_SPEC,
      name: 'Maintenance Tech Ravi',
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
      id: BLR_OTHER_WKR,
      name: 'BLR Worker Unauthorized for HYD',
      role: 'store_ops',
      account_status: 'approved',
      account_type: 'staff',
      email_verified: true,
      is_active: true,
      scope_region: 'South',
      store_id: blrStoreId,
      department: 'Supply Chain',
      skills: ['inventory'],
    },
  ];

  it('routes distinct feedback categories to the right specialist instead of defaulting every problem to Store Manager', () => {
    const candidates = buildCandidates();
    const pickBest = (target: WorkloadTarget, openIncs: any[] = []) => {
      const stats = computeUserStats(candidates, openIncs, [], '2026-12-18');
      return candidates
        .filter((c) => isCandidateEligible(c, target))
        .map((c) => evaluateCandidate(c, target, stats.get(c.id)!))
        .sort((a, b) => b.score - a.score);
    };

    const dalOut: WorkloadTarget = {
      targetType: 'incident',
      targetId: 'inc-dal',
      incidentId: 'inc-dal',
      title: 'Toor Dal repeatedly out of stock in aisle 2',
      category: 'stock_shortage',
      severity: 'high',
      priority: 'P2',
      department: 'Supply Chain',
      storeId: hydStoreId,
      storeCode: 'HYD-10',
      region: 'South',
      isSignal: false,
    };
    const dalRanked = pickBest(dalOut);
    // Out-of-store BLR worker is strictly ineligible
    expect(dalRanked.some((r) => r.userId === BLR_OTHER_WKR)).toBe(false);
    expect(dalRanked[0].userId).toBe(HYD_INV_SPEC);

    const billingQueue: WorkloadTarget = {
      ...dalOut,
      targetId: 'inc-bill',
      incidentId: 'inc-bill',
      title: 'Slow billing counter queue & POS timeout',
      category: 'checkout_queue',
      department: 'Store Operations',
    };
    expect(pickBest(billingQueue)[0].userId).toBe(HYD_BILL_SPEC);

    const fridgeFault: WorkloadTarget = {
      ...dalOut,
      targetId: 'inc-fridge',
      incidentId: 'inc-fridge',
      title: 'Dairy refrigerator temperature warm',
      category: 'refrigeration',
      severity: 'critical',
      priority: 'P1',
      department: 'Store Operations',
    };
    expect(pickBest(fridgeFault)[0].userId).toBe(HYD_MAINT_SPEC);

    // Workload balancing shifts load if specialist already holds heavy open/high-priority workload
    const heavyIncs = Array.from({ length: 8 }, () => ({ assigned_to: HYD_BILL_SPEC, priority: 'P1' }));
    const rebalanced = pickBest(billingQueue, heavyIncs);
    expect(rebalanced[0].userId).not.toBe(HYD_BILL_SPEC);

    // Builds clear human-readable explanation
    const explanation = buildAiAssignmentExplanation({
      target: fridgeFault,
      selected: pickBest(fridgeFault)[0],
      confidence: 0.91,
      mode: 'automatic',
      fallbackUsed: false,
    });
    expect(explanation).toMatchObject({
      selectedOwner: 'Maintenance Tech Ravi',
      ownerRole: 'store_ops',
      confidence: 0.91,
      mode: 'automatic',
    });
  });

  it('prevents duplicate ownership for the same active problem while keeping unrelated issues separate', () => {
    const active = [
      {
        id: 'inc-1',
        store_id: hydStoreId,
        category: 'billing_payment',
        title: 'POS UPI gateway timeout on express lane',
        assigned_to: HYD_BILL_SPEC,
        status: 'investigating',
      },
    ];

    // Same recurring problem -> reuses canonical active owner
    const sameProblem = findCanonicalActiveOwner(
      { incidentId: 'inc-2', storeId: hydStoreId, category: 'billing_payment', title: 'Express lane UPI payment timeout' },
      active,
    );
    expect(sameProblem).toEqual({ matchedIncidentId: 'inc-1', ownerId: HYD_BILL_SPEC });

    // Unrelated issue in the same category -> stays separate (not wrongly merged!)
    const unrelatedProblem = findCanonicalActiveOwner(
      { incidentId: 'inc-3', storeId: hydStoreId, category: 'billing_payment', title: 'Carry bag fee printed incorrectly on receipt' },
      active,
    );
    expect(unrelatedProblem).toBeNull();
  });
});

describe('Part 4 & Part 5 — End-to-End Work Completion & Rejection Lifecycle in Postgres', () => {
  it('executes Feedback -> AI Analysis -> Specialist Owner -> Start Work -> Evidence -> Approval/Rejection -> Resolution -> Audit Log', async () => {
    const stores = [{ store_code: 'HYD-10', store_name: 'Hyderabad Jubilee', region: 'South' }];
    const t0 = Date.now();
    const proc = processFeedback(
      [
        {
          external_id: 'E2E-HYD-1',
          store_code: 'HYD-10',
          channel: 'online_review',
          text: 'Dairy freezer not cooling and milk warm in chiller bay.',
          rating: 1,
          timestamp: new Date(t0 - 120_000).toISOString(),
        },
        {
          external_id: 'E2E-HYD-2',
          store_code: 'HYD-10',
          channel: 'qr_feedback',
          text: 'Ice cream freezer melting and chiller alarm beeping.',
          rating: 1,
          timestamp: new Date(t0 - 60_000).toISOString(),
        },
        {
          external_id: 'E2E-HYD-3',
          store_code: 'HYD-10',
          channel: 'staff_note',
          text: 'Freezer unit 1 compressor running hot, stock moved to backup.',
          rating: 1,
          timestamp: new Date(t0).toISOString(),
        },
      ],
      stores,
      DEFAULT_CONFIG,
    );

    expect(proc.incidents.length).toBeGreaterThanOrEqual(1);
    const payload = toBatchPayload(proc, { file_name: 'e2e-hyd.json', source: 'json', is_demo: false });
    await q(db, `select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb)`, [
      JSON.stringify({ ...payload.job, created_by: HYD_MGR }),
      JSON.stringify(payload.feedback),
      JSON.stringify(payload.incidents),
    ]);

    const inc = (await q(db, `select id, title, priority from public.incidents where store_id = $1`, [hydStoreId]))[0];
    expect(inc).toBeTruthy();

    // Assign to Maintenance specialist & create action
    const assign = await asUser(db, HYD_MGR).rpc('assign_incident', { p_incident: inc.id, p_assignee: HYD_MAINT_SPEC });
    expect(assign.error).toBeNull();

    // DB partial unique index check: second pending workload_recommendation on same incident is rejected by Postgres
    await q(
      db,
      `insert into public.workload_recommendations(target_type, incident_id, recommended_user_id, score, reason, status)
       values ('incident', $1, $2, 92, 'Specialist match', 'pending')`,
      [inc.id, HYD_MAINT_SPEC],
    );
    await expect(
      q(
        db,
        `insert into public.workload_recommendations(target_type, incident_id, recommended_user_id, score, reason, status)
         values ('incident', $1, $2, 85, 'Duplicate owner attempt', 'pending')`,
        [inc.id, HYD_MGR],
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    const actRes = await asUser(db, HYD_MGR).rpc('create_incident_action', {
      p_incident: inc.id,
      p_title: 'Clean condenser coils & stabilize chiller to 3C',
      p_description: 'Verify compressor relay and log thermometer reading.',
      p_department: 'Store Operations',
      p_assignee: HYD_MAINT_SPEC,
      p_priority: 'critical',
      p_due: '2026-12-22',
    });
    expect(actRes.error).toBeNull();
    const actionId = (actRes.data as any).id;

    // Owner sees assignment, starts work & uploads initial evidence
    await asUser(db, HYD_MAINT_SPEC).rpc('set_action_status', { p_action: actionId, p_status: 'in_progress' });
    const ev1 = await asUser(db, HYD_MAINT_SPEC).rpc('register_evidence', {
      p_incident: inc.id,
      p_action: actionId,
      p_kind: 'after_photo',
      p_description: 'Blurry initial thermometer photo',
      p_path: `${inc.id}/initial.jpg`,
      p_file_name: 'initial.jpg',
      p_mime: 'image/jpeg',
      p_size: 12000,
    });
    expect(ev1.error).toBeNull();
    const ev1Id = (ev1.data as any).id;

    // Manager REJECTS blurry evidence -> incident returns to active re-upload state (NOT completed!)
    const rejRes = await asUser(db, HYD_MGR).rpc('review_evidence', {
      p_evidence: ev1Id,
      p_decision: 'rejected',
      p_reason: 'Photo unreadable; retake clear thermometer reading',
    });
    expect(rejRes.error).toBeNull();
    const afterReject = (await q(db, `select status, verification_status from public.incidents where id = $1`, [inc.id]))[0];
    expect(afterReject.status).not.toBe('resolved');
    expect(afterReject.verification_status).toBe('rejected');

    // Specialist uploads clear verification photo -> Manager approves & resolves -> active workload clears
    const ev2 = await asUser(db, HYD_MAINT_SPEC).rpc('register_evidence', {
      p_incident: inc.id,
      p_action: actionId,
      p_kind: 'after_photo',
      p_description: 'Clear 3.1C digital display reading after repair',
      p_path: `${inc.id}/clear_reading.jpg`,
      p_file_name: 'clear_reading.jpg',
      p_mime: 'image/jpeg',
      p_size: 18500,
    });
    expect(ev2.error).toBeNull();

    await asUser(db, HYD_MGR).rpc('review_evidence', {
      p_evidence: (ev2.data as any).id,
      p_decision: 'approved',
      p_reason: 'Temperature verified stable at 3.1C',
    });
    const resolved = await asUser(db, HYD_MGR).rpc('resolve_incident', {
      p_incident: inc.id,
      p_note: 'Chiller coil cleaned and verified.',
      p_exception: null,
    });
    expect(resolved.error).toBeNull();

    const finalInc = (await q(db, `select status, verification_status from public.incidents where id = $1`, [inc.id]))[0];
    expect(finalInc).toMatchObject({ status: 'resolved', verification_status: 'approved' });

    // Audit history captured every lifecycle transition
    const events = (await q(db, `select event_type from public.incident_events where incident_id = $1`, [inc.id])).map((e) => e.event_type);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events).toEqual(expect.arrayContaining(['evidence_submitted', 'evidence_rejected', 'evidence_approved', 'resolved']));
  });
});
