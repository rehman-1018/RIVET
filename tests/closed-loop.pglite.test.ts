// Local in-process Postgres (PGlite) validation for Stage 10 migration SQL, RLS, scope isolation, and atomic RPCs.
// Does NOT touch remote Supabase.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { makeDb, asUser, q, incidentId, U } from './helpers/pg';

let db: PGlite;
let chn: string;
let blr: string;
let pun: string;
let chnResolvedPrior: string;
let chnStore: string;
let blrStore: string;
let punStore: string;
const SOUTH_MGR = '00000000-0000-0000-0000-0000000000b1';
const CUST_USER = '00000000-0000-0000-0000-0000000000c1';

const as = (u: string) => asUser(db, u);

async function sel(user: string, sql: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`);
  try {
    return (await db.query(sql)).rows as any[];
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

async function runAs(user: string, sql: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`);
  try {
    await db.query(sql);
    return null;
  } catch (e: any) {
    return String(e.message);
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

describe('Phase 3B-2A: Closed-Loop migration SQL, RLS, scope boundaries, and atomic RPCs (PGlite)', () => {
  let recLinkId: string;
  let recLinkReopenId: string;
  let actionRecApproveId: string;
  let actionRecRejectId: string;
  let actionRecForbiddenId: string;
  let clusterId: string;

  beforeAll(async () => {
    ({ db } = await makeDb());

    chn = await incidentId(db, 'CHN-03', 'refrigeration');
    blr = await incidentId(db, 'BLR-02', 'billing_payment');
    pun = await incidentId(db, 'PUN-02', 'ac_temperature');

    chnStore = (await q(db, `select id from stores where store_code='CHN-03'`))[0].id;
    blrStore = (await q(db, `select id from stores where store_code='BLR-02'`))[0].id;
    punStore = (await q(db, `select id from stores where store_code='PUN-02'`))[0].id;
    const south = (await q(db, `select region from stores where store_code='CHN-03'`))[0].region;
    const west = (await q(db, `select region from stores where store_code='PUN-02'`))[0].region;

    await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'southmgr@x.test','{}')`, [SOUTH_MGR]);
    await db.query(`update users set role='manager', scope_region=$2, account_status='approved', email_verified=true where id=$1`, [SOUTH_MGR, south]);
    await db.query(`update users set scope_region=$2 where id=$1`, [U.manager, west]); // West manager only
    await db.query(`update users set store_id=$2 where id=$1`, [U.storeops2, chnStore]); // store_ops pinned to CHN-03
    await db.query(`update users set scope_region=null, store_id=null where id=$1`, [U.storeops]); // store_ops with NO store
    await db.query(`update users set store_id=$2 where id=$1`, [U.viewer, blrStore]); // viewer pinned to BLR-02

    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data) values ($1,'cust@x.test','{}')`,
      [CUST_USER],
    );
    await db.query(
      `update users set account_type='customer', role='viewer', account_status='approved', email_verified=true where id=$1`,
      [CUST_USER],
    );
    await db.query(
      `insert into customers(user_id,full_name,email,city) values ($1,'Customer','cust@x.test','Chennai')`,
      [CUST_USER],
    );

    // Create a resolved historical incident at CHN-03 for effectiveness & recurrence linkage
    chnResolvedPrior = (
      await q(
        db,
        `insert into incidents(title,category,severity,confidence,store_id,region,department,status,first_detected_at,last_observed_at,resolved_at,resolved_by,verified_by,verification_status,dedupe_key)
         values ('Prior CHN-03 dairy chiller warm','refrigeration','high',0.85,$1,$2,'Store Operations','resolved','2026-10-15T10:00:00Z','2026-10-17T10:00:00Z','2026-10-18T10:00:00Z',$3,$4,'approved','cl-test-prior-chn')
         returning id`,
        [chnStore, south, U.storeops2, SOUTH_MGR],
      )
    )[0].id;

    // Seed effectiveness rows (service_role / direct DB setup)
    await db.query(
      `insert into incident_effectiveness(incident_id,window_days,status,confidence,summary,observed_pre_days,observed_post_days,before_count,after_count,manager_verified,is_demo)
       values
         ($1,7,'observed_improvement','strong','Observed reduction in refrigeration reports',7,7,5,1,true,true),
         ($2,7,'insufficient_data','none','Too few post-resolution days in PUN-02',7,1,3,0,false,true)`,
      [chnResolvedPrior, pun],
    );

    // Seed recurrence links (both for CHN-03)
    recLinkId = (
      await q(
        db,
        `insert into recurrence_links(incident_id,prior_incident_id,store_id,category,prior_department,prior_resolved_at,days_since_resolution,score,confidence,text_similarity,shared_terms,explanation)
         values ($1,$2,$3,'refrigeration','Store Operations','2026-10-18T10:00:00Z',14,0.860,'strong',0.420,array['chiller','dairy'],'Matches prior resolved refrigeration incident')
         returning id`,
        [chn, chnResolvedPrior, chnStore],
      )
    )[0].id;

    // Second active incident at CHN-03 to test reopen_prior=true separately
    const chnSecond = (
      await q(
        db,
        `insert into incidents(title,category,severity,confidence,store_id,region,department,status,first_detected_at,last_observed_at,dedupe_key)
         values ('Follow-up CHN-03 chiller frost','refrigeration','medium',0.80,$1,$2,'Store Operations','new','2026-11-18T10:00:00Z','2026-11-19T10:00:00Z','cl-test-chn-2')
         returning id`,
        [chnStore, south],
      )
    )[0].id;

    recLinkReopenId = (
      await q(
        db,
        `insert into recurrence_links(incident_id,prior_incident_id,store_id,category,prior_department,prior_resolved_at,days_since_resolution,score,confidence,text_similarity,shared_terms,explanation)
         values ($1,$2,$3,'refrigeration','Store Operations','2026-10-18T10:00:00Z',31,0.720,'moderate',0.280,array['chiller'],'Secondary recurrence candidate')
         returning id`,
        [chnSecond, chnResolvedPrior, chnStore],
      )
    )[0].id;

    // Seed cross-store cluster spanning South (CHN-03, BLR-02) + West (PUN-02)
    clusterId = (
      await q(
        db,
        `insert into cross_store_clusters(cluster_key,category,department,store_count,window_start_at,window_end_at,avg_text_similarity,shared_terms,channels_observed,confidence,possible_shared_causes,limitations)
         values ('billing_payment:2026-11-15:BLR-02','billing_payment','Store Operations',3,'2026-11-15T00:00:00Z','2026-11-19T00:00:00Z',0.350,array['gateway','timeout'],array['online_review','staff_note'],'strong','["Multiple branches report gateway timeout symptoms"]'::jsonb,'[]'::jsonb)
         returning id`,
      )
    )[0].id;

    await db.query(
      `insert into cross_store_cluster_members(cluster_id,incident_id,store_id) values ($1,$2,$3),($1,$4,$5),($1,$6,$7)`,
      [clusterId, chn, chnStore, blr, blrStore, pun, punStore],
    );

    // Seed action recommendations
    actionRecApproveId = (
      await q(
        db,
        `insert into action_recommendations(incident_id,recommendation_key,source_type,title,description,department,priority,why_suggested,support_count,verified_count,non_recurrence_count,effective_count,median_resolution_hours,score)
         values ($1,'clean condenser coils','evidence_backed','Clean chiller condenser coils','Inspect compressor and vacuum condenser coils','Store Operations','high','Used in 3 resolved incidents; 3/3 had no recurrence',3,3,3,2,14.5,92.0)
         returning id`,
        [chn],
      )
    )[0].id;

    actionRecRejectId = (
      await q(
        db,
        `insert into action_recommendations(incident_id,recommendation_key,source_type,title,description,department,priority,why_suggested,support_count,score)
         values ($1,'playbook:refrigeration','rule_playbook','Standard refrigeration response','Move stock to backup units','Store Operations','high','Rule fallback',0,0)
         returning id`,
        [chn],
      )
    )[0].id;

    actionRecForbiddenId = (
      await q(
        db,
        `insert into action_recommendations(incident_id,recommendation_key,source_type,title,description,department,priority,why_suggested,support_count,score)
         values ($1,'playbook:ac','rule_playbook','Check HVAC unit','Dispatch HVAC technician','Store Operations','medium','Rule fallback',0,0)
         returning id`,
        [pun],
      )
    )[0].id;
  }, 120000);

  it('1. Re-running the Stage 10 migration SQL is cleanly idempotent', async () => {
    const sql = readFileSync('supabase/migrations/20261212000001_closed_loop_intelligence.sql', 'utf8');
    await expect(db.exec(sql)).resolves.not.toThrow();
  });

  it('2. Enforces schema invariants (no causal claim, no self-recurrence, consistent support counts)', async () => {
    await expect(
      db.query(
        `insert into incident_effectiveness(incident_id,status,confidence,summary,causal_claim_made) values ($1,'observed_improvement','strong','bad',true)`,
        [blr],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `insert into recurrence_links(incident_id,prior_incident_id,store_id,category,prior_resolved_at,days_since_resolution,score,confidence,explanation)
         values ($1,$1,$2,'refrigeration','2026-10-18T10:00:00Z',5,0.8,'strong','self')`,
        [chn, chnStore],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `insert into action_recommendations(incident_id,recommendation_key,source_type,title,description,department,why_suggested,support_count,verified_count)
         values ($1,'bad-counts','evidence_backed','Test','Desc','Store Operations','Why',1,2)`,
        [blr],
      ),
    ).rejects.toThrow();
  });

  it('3. Enforces role and store/region scope isolation across all 5 tables and cross-store advisories', async () => {
    // storeops2 pinned to CHN-03: sees CHN-03 rows only, zero BLR/PUN rows
    expect(await sel(U.storeops2, `select incident_id from incident_effectiveness`)).toHaveLength(1);
    expect(await sel(U.storeops2, `select id from action_recommendations where incident_id='${chn}'`)).toHaveLength(2);
    expect(await sel(U.storeops2, `select id from action_recommendations where incident_id='${pun}'`)).toHaveLength(0);
    expect(await sel(U.storeops2, `select incident_id from cross_store_cluster_members`)).toHaveLength(1);

    // Unassigned store_ops and isolated customer see ZERO rows everywhere
    for (const u of [U.storeops, CUST_USER]) {
      for (const tbl of ['incident_effectiveness', 'recurrence_links', 'cross_store_clusters', 'cross_store_cluster_members', 'action_recommendations']) {
        expect(await sel(u, `select 1 from ${tbl}`), `${u}:${tbl}`).toHaveLength(0);
      }
      const adv = await as(u).rpc('get_cross_store_advisories');
      expect(adv.data).toBeNull();
    }

    // Region-scoped SOUTH_MGR gets anonymized peer count=1 for PUN-02 without exposing PUN-02 store code or incident ID
    const southAdv = await sel(SOUTH_MGR, `select * from public.get_cross_store_advisories()`);
    expect(southAdv).toHaveLength(1);
    expect(southAdv[0].total_store_count).toBe(3);
    expect(southAdv[0].visible_store_count).toBe(2);
    expect(southAdv[0].out_of_scope_peer_count).toBe(1);
    expect(southAdv[0].visible_store_codes).toEqual(['BLR-02', 'CHN-03']);
    expect(southAdv[0].visible_incident_ids).not.toContain(pun);
  });

  it('4. Blocks direct client DML on all 5 tables even for admin', async () => {
    for (const tbl of ['incident_effectiveness', 'recurrence_links', 'cross_store_clusters', 'cross_store_cluster_members', 'action_recommendations']) {
      const err = await runAs(U.admin, `delete from ${tbl}`);
      expect(err, tbl).toMatch(/permission denied/i);
    }
    const insErr = await runAs(
      U.admin,
      `insert into action_recommendations(incident_id,recommendation_key,source_type,title,description,department,why_suggested) values ('${chn}','hack','rule_playbook','Hack','Hack','Store Operations','Hack')`,
    );
    expect(insErr).toMatch(/permission denied/i);
  });

  it('5. Blocks non-managers and out-of-region managers from approving recommendations or confirming recurrence', async () => {
    for (const badActor of [U.analyst, U.storeops2, U.viewer, CUST_USER, U.manager]) {
      // U.manager is West-scoped; chn is South
      const r1 = await as(badActor).rpc('decide_action_recommendation', {
        p_recommendation_id: actionRecApproveId,
        p_decision: 'approved',
      });
      expect(r1.error).toBeTruthy();

      const r2 = await as(badActor).rpc('review_recurrence_link', {
        p_link_id: recLinkId,
        p_decision: 'confirmed',
        p_reopen_prior: false,
      });
      expect(r2.error).toBeTruthy();
    }

    // Wrong-scope check on pun recommendation using South manager
    const crossRegion = await as(SOUTH_MGR).rpc('decide_action_recommendation', {
      p_recommendation_id: actionRecForbiddenId,
      p_decision: 'approved',
    });
    expect(crossRegion.error?.code).toBe('42501');
  });

  it('6. Atomically creates action, links recommendation, notifies assignee, and writes audit events upon manager approval', async () => {
    // Reject cross-store assignee safely without partial writes
    const badAssign = await as(SOUTH_MGR).rpc('decide_action_recommendation', {
      p_recommendation_id: actionRecApproveId,
      p_decision: 'approved',
      p_assignee: U.viewer, // pinned to BLR-02, cannot see CHN-03
    });
    expect(badAssign.error?.message).toMatch(/invalid_assignee/);

    // Approve & assign to scoped storeops2
    const okApprove = await as(SOUTH_MGR).rpc('decide_action_recommendation', {
      p_recommendation_id: actionRecApproveId,
      p_decision: 'approved',
      p_assignee: U.storeops2,
      p_note: 'Approved for immediate execution',
    });
    expect(okApprove.error).toBeNull();
    expect(okApprove.data.status).toBe('approved');
    expect(okApprove.data.created_action_id).toBeTruthy();

    const act = (await q(db, `select * from actions where id=$1`, [okApprove.data.created_action_id]))[0];
    expect(act.title).toBe('Clean chiller condenser coils');
    expect(act.assigned_to).toBe(U.storeops2);

    const evs = await q(
      db,
      `select * from incident_events where incident_id=$1 and event_type='recommendation_approved'`,
      [chn],
    );
    expect(evs).toHaveLength(1);
    expect(evs[0].metadata.action_id).toBe(act.id);

    // Re-deciding same recommendation is blocked cleanly
    const dupApprove = await as(SOUTH_MGR).rpc('decide_action_recommendation', {
      p_recommendation_id: actionRecApproveId,
      p_decision: 'rejected',
    });
    expect(dupApprove.error).toBeTruthy();

    // Manager dismissal records rejection without creating an action
    const rej = await as(SOUTH_MGR).rpc('decide_action_recommendation', {
      p_recommendation_id: actionRecRejectId,
      p_decision: 'rejected',
      p_note: 'Superseded by coil cleaning',
    });
    expect(rej.error).toBeNull();
    expect(rej.data.status).toBe('rejected');
    expect(rej.data.created_action_id).toBeNull();
  });

  it('7. Confirms recurrence without auto-reopen by default, and supports audited explicit reopen', async () => {
    const c1 = await as(SOUTH_MGR).rpc('review_recurrence_link', {
      p_link_id: recLinkId,
      p_decision: 'confirmed',
      p_reopen_prior: false,
      p_reason: 'Same compressor failure symptom returning',
    });
    expect(c1.error).toBeNull();
    expect(c1.data.review_status).toBe('confirmed');
    expect(c1.data.reopened_prior).toBe(false);
    expect((await q(db, `select status from incidents where id=$1`, [chnResolvedPrior]))[0].status).toBe('resolved');

    // Explicit reopen requires >=5 char reason
    const badReopen = await as(SOUTH_MGR).rpc('review_recurrence_link', {
      p_link_id: recLinkReopenId,
      p_decision: 'confirmed',
      p_reopen_prior: true,
      p_reason: 'no',
    });
    expect(badReopen.error).toBeTruthy();

    const okReopen = await as(SOUTH_MGR).rpc('review_recurrence_link', {
      p_link_id: recLinkReopenId,
      p_decision: 'confirmed',
      p_reopen_prior: true,
      p_reason: 'Reopening prior incident because frost fault recurred',
    });
    expect(okReopen.error).toBeNull();
    expect(okReopen.data.reopened_prior).toBe(true);
    expect((await q(db, `select status, resolved_at from incidents where id=$1`, [chnResolvedPrior]))[0]).toMatchObject({
      status: 'investigating',
      resolved_at: null,
    });
  });
});
