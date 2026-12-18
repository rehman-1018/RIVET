import { describe, it, expect } from 'vitest';
import { makeDb, asUser, q, U } from './helpers/pg';
import { R5_TAXONOMY, extractStoreLocality, inferStoreCodeFromText, mapR5ChannelToLegacy } from '@/lib/r5-taxonomy';
import {
  importR5DatasetBatched,
  parseR5FeedbackCsv,
  parseR5TrainingLabelsCsv,
  parseStoreMasterCsv,
  parseWeekCalendarCsv,
} from '@/lib/r5-import';

const R5_SAMPLE_STORES_CSV = [
  'store_id,store_name,city,state,region,format,size_sqft,avg_weekly_footfall,opened_date',
  'ST-NWRDO,Saffron Hyper Kothrud,Pune,Maharashtra,West,Saffron Hyper,74100,62500,2016-04-10',
  'ST-EVSEI,Saffron Express Vashi,Navi Mumbai,Maharashtra,West,Saffron Express,2800,4050,2022-05-09',
  'ST-D69EG,Saffron Market Kankarbagh,Patna,Bihar,East,Saffron Market,22500,14550,2024-09-28',
].join('\n');

const R5_SAMPLE_WEEKS_CSV = [
  'week_index,week_start,week_end,labelled_period',
  '1,2026-03-30,2026-04-05,train',
  '5,2026-04-27,2026-05-03,train',
  '14,2026-06-29,2026-07-05,test',
].join('\n');

const R5_SAMPLE_FEEDBACK_CSV = [
  'feedback_id,channel,created_at,store_id,rating,text',
  'FB-75VVYV2S,in_app,2026-03-30T09:03:08,,3,"para sakali 9 lach dudh sampla, shelf rikama. store: kothrud."',
  'FB-VGEVR4DH,call_centre_ticket,2026-03-30T09:00:58,ST-EVSEI,,"curd expire zala hota saffron express vashi"',
  'FB-DIGI0001,online_review,2026-06-30T11:10:00,,1,"Money debited Rs 950 but order failed on app"',
].join('\n');

const R5_SAMPLE_LABELS_CSV = [
  'feedback_id,issue_type_id,severity,actionable',
  'FB-75VVYV2S,IT14,medium,1',
  'FB-VGEVR4DH,IT16,critical,1',
].join('\n');

describe('Phase 2 — R5 Dataset Mapping, Taxonomy & Strict RLS', () => {
  it('verifies all 33 official R5 taxonomy rows, locality extraction, and channel mapping', () => {
    expect(R5_TAXONOMY).toHaveLength(33);
    expect(R5_TAXONOMY.filter((t) => t.issue_type_id.startsWith('IT'))).toHaveLength(30);
    expect(R5_TAXONOMY.filter((t) => t.issue_type_id.startsWith('NI'))).toHaveLength(3);
    expect(extractStoreLocality('Saffron Hyper Kothrud')).toBe('Kothrud');
    expect(extractStoreLocality('Saffron Express T. Nagar')).toBe('T. Nagar');
    expect(mapR5ChannelToLegacy('call_centre_ticket')).toEqual({
      channel: 'call_transcript',
      sourceChannel: 'call_centre_ticket',
    });
    expect(mapR5ChannelToLegacy('qr_feedback')).toEqual({
      channel: 'app_feedback',
      sourceChannel: 'qr_feedback',
    });
  });

  it('imports R5 stores, weeks, feedback (preserving empty store_id + inferring locality), and labels idempotently in Postgres', async () => {
    const { db } = await makeDb({ seed: false });
    const taxRows = await q(db, 'select issue_type_id, owner_function, policy_severity_floor, is_actionable_category from public.issue_taxonomy order by issue_type_id');
    expect(taxRows).toHaveLength(33);
    expect(taxRows.find((r) => r.issue_type_id === 'IT27')).toMatchObject({
      owner_function: 'Digital',
      policy_severity_floor: 'medium',
      is_actionable_category: 1,
    });
    expect(taxRows.find((r) => r.issue_type_id === 'NI01')).toMatchObject({
      owner_function: 'None (not actionable)',
      is_actionable_category: 0,
    });

    const stores = parseStoreMasterCsv(R5_SAMPLE_STORES_CSV);
    const weeks = parseWeekCalendarCsv(R5_SAMPLE_WEEKS_CSV);
    const feedback = parseR5FeedbackCsv(R5_SAMPLE_FEEDBACK_CSV, stores, weeks);
    const rawById = new Map(feedback.map((f) => [f.feedback_id, { week_index: f.week_index }]));
    const labels = parseR5TrainingLabelsCsv(R5_SAMPLE_LABELS_CSV, rawById);

    expect(feedback[0].raw_store_id).toBe('');
    expect(feedback[0].inferred_store_code).toBe('ST-NWRDO');
    expect(feedback[2].inferred_store_code).toBeNull();

    const pgliteRpc = {
      async rpc(fn: string, args: Record<string, unknown>) {
        const res = await db.query(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(args.p_rows)]);
        return { data: (res.rows[0] as any).r, error: null };
      },
    };

    const first = await importR5DatasetBatched(pgliteRpc, { stores, weeks, feedback, labels }, 2);
    expect(first).toMatchObject({
      storesUpserted: 3,
      weeksUpserted: 3,
      feedbackUpserted: 3,
      labelsUpserted: 2,
      inferredStoreMatches: 1,
    });

    // Repeatable import test: running twice must preserve exact row counts without duplicates
    await importR5DatasetBatched(pgliteRpc, { stores, weeks, feedback, labels }, 2);
    const [{ count: rawCnt }] = await q(db, 'select count(*)::int as count from public.r5_raw_feedback');
    const [{ count: lblCnt }] = await q(db, 'select count(*)::int as count from public.r5_training_labels');
    expect(rawCnt).toBe(3);
    expect(lblCnt).toBe(2);

    // Enforce RLS: restrict training labels strictly to admin/analyst, scope store_ops strictly to their assigned store
    const vashiId = (await q(db, `select id from public.stores where store_code='ST-EVSEI'`))[0].id;
    await db.query(`update public.users set store_id=$1 where id=$2`, [vashiId, U.storeops]);

    // store_ops can only see ST-EVSEI raw feedback, NEVER training labels or ST-NWRDO/digital unassigned feedback
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.storeops}',false);`);
    const opsRaw = await q(db, 'select feedback_id from public.r5_raw_feedback order by feedback_id');
    const opsLabels = await q(db, 'select feedback_id from public.r5_training_labels');
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(opsRaw.map((r) => r.feedback_id)).toEqual(['FB-VGEVR4DH']);
    expect(opsLabels).toHaveLength(0);

    // viewer (even approved) has NULL app_role() -> zero access to training labels, raw feedback, or flags
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.viewer}',false);`);
    const viewerRaw = await q(db, 'select feedback_id from public.r5_raw_feedback');
    const viewerLabels = await q(db, 'select feedback_id from public.r5_training_labels');
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(viewerRaw).toHaveLength(0);
    expect(viewerLabels).toHaveLength(0);

    // analyst CAN read r5_training_labels and all r5_raw_feedback
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.analyst}',false);`);
    const analystLabels = await q(db, 'select feedback_id from public.r5_training_labels order by feedback_id');
    const analystRaw = await q(db, 'select feedback_id from public.r5_raw_feedback order by feedback_id');
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(analystLabels.map((r) => r.feedback_id)).toEqual(['FB-75VVYV2S', 'FB-VGEVR4DH']);
    expect(analystRaw).toHaveLength(3);

    // Verify phone-only Auth user insertion succeeds in handle_new_user()
    const phoneUid = '00000000-0000-0000-0000-0000000000f9';
    await db.query(
      `alter table auth.users add column if not exists phone text, add column if not exists phone_confirmed_at timestamptz`,
    );
    await db.query(
      `insert into auth.users(id, email, phone, phone_confirmed_at, raw_user_meta_data) values ($1, null, '+919876543210', now(), '{}')`,
      [phoneUid],
    );
    const phoneUser = await q(db, `select phone_e164, phone_verified, email from public.users where id=$1`, [phoneUid]);
    expect(phoneUser[0]).toMatchObject({ phone_e164: '+919876543210', phone_verified: true, email: null });

    // Unused helper check to ensure asUser stays compatible with Stage 11 schema
    const rpcCheck = await asUser(db, U.admin).rpc('list_assignable_users');
    expect(rpcCheck.error).toBeNull();
  });

  it('infers multi-word store localities cleanly without false positives', () => {
    const stores = parseStoreMasterCsv(
      [
        R5_SAMPLE_STORES_CSV,
        'ST-NPYQ5,Saffron Hyper Sohna Road,Gurugram,Haryana,North,Saffron Hyper,72400,53150,2010-03-14',
        'ST-L4ISR,Saffron Market Dwarka,Delhi,Delhi,North,Saffron Market,20800,15050,2024-10-24',
      ].join('\n'),
    );
    expect(stores).toHaveLength(5);
    expect(inferStoreCodeFromText('milk finished at saffron market kothrud again', stores)).toBe('ST-NWRDO');
    expect(inferStoreCodeFromText('ac not working near sohna road counter', stores)).toBe('ST-NPYQ5');
    expect(inferStoreCodeFromText('worst store ever on planet', stores)).toBeNull();
  });
});
