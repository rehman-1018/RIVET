// Authorization tests for store/region-scoped access and for the evidence storage POLICIES, on the real migrations in PGlite.
// Storage here is a minimal stand-in schema (storage.buckets/objects + RLS) so the policy SQL is executed; it is not Supabase Storage.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { makeDb, asUser, q, incidentId, U } from './helpers/pg';
import { assignIncident, registerEvidence, resolveIncident, changeStatus, setPriority, addNote } from '@/lib/ops';

let db: PGlite; let blr: string; let pun: string; let chn: string; let blrStore: string; let chnStore: string;
const SOUTH_MGR = '00000000-0000-0000-0000-0000000000b1';   // manager scoped to the region of BLR-02 / CHN-03
const as = (u: string) => asUser(db, u);
async function sel(user: string, sql: string) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`);
  try { return (await db.query(sql)).rows as any[]; } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`); }
}
async function run(user: string, sql: string) {   // returns error text or null
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`);
  try { await db.query(sql); return null; } catch (e: any) { return String(e.message); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`); }
}
const png = { mime: 'image/png', size: 10, fileName: 'a.png', kind: 'after_photo', description: 'Repaired, display reads 3C' };
const ev = (incident: string) => ({ ...png, incidentId: incident, actionId: null, path: `${incident}/${randomUUID()}-a.png` });

beforeAll(async () => {
  ({ db } = await makeDb());
  blr = await incidentId(db, 'BLR-02', 'billing_payment'); pun = await incidentId(db, 'PUN-02', 'ac_temperature'); chn = await incidentId(db, 'CHN-03', 'refrigeration');
  blrStore = (await q(db, `select id from stores where store_code='BLR-02'`))[0].id; chnStore = (await q(db, `select id from stores where store_code='CHN-03'`))[0].id;
  const south = (await q(db, `select region from stores where store_code='BLR-02'`))[0].region; const punRegion = (await q(db, `select region from stores where store_code='PUN-02'`))[0].region;
  expect(south).not.toBe(punRegion);
  await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,'southmgr@x.test','{}')`, [SOUTH_MGR]);
  await db.query(`update users set role='manager', scope_region=$2, account_status='approved', email_verified=true where id=$1`, [SOUTH_MGR, south]);
  await db.query(`update users set scope_region=$2 where id=$1`, [U.manager, punRegion]);          // manager of the OTHER region
  await db.query(`update users set store_id=$2 where id=$1`, [U.viewer, blrStore]);                  // viewer pinned to one store
  await db.query(`update users set store_id=$2 where id=$1`, [U.storeops2, chnStore]);               // store staff pinned to CHN-03
  await db.query(`update users set scope_region=null, store_id=null where id=$1`, [U.storeops]);     // store staff with NO store: sees nothing
  const b = (await q(db, `select * from storage.buckets where id='evidence'`))[0];   // created by the migration
  expect(b).toMatchObject({ public: false, file_size_limit: 10485760 }); expect(b.allowed_mime_types.sort()).toEqual(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain']);
}, 120000);

describe('read scope', () => {
  const total = async () => (await q(db, 'select count(*)::int c from incidents'))[0].c;
  it('admin and unscoped analyst see the whole network (existing behaviour preserved)', async () => {
    const all = await total();
    expect((await sel(U.admin, 'select id from incidents')).length).toBe(all);
    expect((await sel(U.analyst, 'select id from incidents')).length).toBe(all);
    expect((await sel(U.admin, 'select id from stores')).length).toBe((await q(db, 'select count(*)::int c from stores'))[0].c);
  });
  it('admin is never restricted, even with a scope set', async () => {
    await db.query(`update users set store_id=$2 where id=$1`, [U.admin, blrStore]);
    expect((await sel(U.admin, 'select id from incidents')).length).toBe(await total());
    await db.query(`update users set store_id=null where id=$1`, [U.admin]);
  });
  it('a region-scoped manager sees only their region across incidents, feedback, events, stores', async () => {
    const regions = async (sql: string, user: string) => new Set((await sel(user, sql)).map((r) => r.region));
    expect([...(await regions('select s.region from incidents i join stores s on s.id=i.store_id', SOUTH_MGR))]).toEqual([(await q(db, `select region from stores where store_code='BLR-02'`))[0].region]);
    expect((await sel(SOUTH_MGR, `select id from incidents where id='${pun}'`))).toHaveLength(0);
    expect((await sel(SOUTH_MGR, `select id from incidents where id='${blr}'`))).toHaveLength(1);
    expect((await sel(SOUTH_MGR, `select id from incident_events where incident_id='${pun}'`))).toHaveLength(0);
    expect((await sel(SOUTH_MGR, `select 1 from feedback f join stores s on s.id=f.store_id where s.store_code='PUN-02'`))).toHaveLength(0);
    expect((await sel(SOUTH_MGR, `select 1 from stores where store_code='PUN-02'`))).toHaveLength(0);
  });
  it('a store-pinned user sees exactly one store, and its incidents/feedback only', async () => {
    expect((await sel(U.viewer, 'select store_code from stores')).map((r) => r.store_code)).toEqual(['BLR-02']);
    const codes = new Set((await sel(U.viewer, 'select s.store_code from incidents i join stores s on s.id=i.store_id')).map((r) => r.store_code));
    expect([...codes]).toEqual(['BLR-02']);
    expect((await sel(U.viewer, `select 1 from feedback f join stores s on s.id=f.store_id where s.store_code <> 'BLR-02'`))).toHaveLength(0);
    expect((await sel(U.viewer, `select 1 from incident_feedback where incident_id='${chn}'`))).toHaveLength(0);
  });
  it('store staff without an assigned store see nothing and cannot act', async () => {
    for (const t of ['stores', 'incidents', 'feedback', 'incident_events', 'actions', 'reports', 'ingestion_jobs']) expect((await sel(U.storeops, `select 1 from ${t}`)), t).toHaveLength(0);
    expect(await changeStatus(as(U.storeops), { incidentId: blr, status: 'investigating' })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('regional reports are visible only inside their region; network-level reports only to unscoped users', async () => {
    const south = (await q(db, `select region from stores where store_code='BLR-02'`))[0].region;
    await db.query(`insert into reports(report_name, region, date_range, report_content) values ('south','${south}','[2026-11-01,2026-11-10)','{}'), ('network',null,'[2026-11-01,2026-11-10)','{}')`);
    const names = async (u: string) => (await sel(u, 'select report_name from reports order by 1')).map((r) => r.report_name);
    expect(await names(SOUTH_MGR)).toEqual(['south']); expect(await names(U.analyst)).toEqual(['network', 'south']); expect(await names(U.viewer)).toEqual(['south']); expect(await names(U.storeops)).toEqual([]);
  });
  it('broadcast notifications (user_id null) follow the incident scope, so signal titles do not leak across stores or regions', async () => {
    const all = (await q(db, `select count(*)::int c from notifications where user_id is null and incident_id is not null`))[0].c; expect(all).toBeGreaterThan(0);
    expect((await sel(U.analyst, `select 1 from notifications where user_id is null and incident_id is not null`)).length).toBe(all);          // unscoped: all
    const viewerRows = await sel(U.viewer, `select n.incident_id from notifications n where n.user_id is null and n.incident_id is not null`);   // pinned to BLR-02
    expect(viewerRows.length).toBeGreaterThan(0); expect(viewerRows.length).toBeLessThan(all);
    for (const r of viewerRows) expect(await sel(U.viewer, `select 1 from incidents where id='${r.incident_id}'`)).toHaveLength(1);              // every visible broadcast belongs to a visible incident
    expect(await sel(SOUTH_MGR, `select 1 from notifications where incident_id='${pun}'`)).toHaveLength(0);
    expect(await sel(U.storeops, `select 1 from notifications where user_id is null`)).toHaveLength(0);                                          // store staff with no store
  });
  it('ingestion history is hidden from store staff', async () => { expect(await sel(U.storeops2, 'select 1 from ingestion_jobs')).toHaveLength(0); expect((await sel(U.analyst, 'select 1 from ingestion_jobs')).length).toBeGreaterThan(0); });
  it('direct feedback edits outside scope affect no rows', async () => {
    const e = await run(U.analyst, `update feedback set severity='low' where store_id='${blrStore}'`); expect(e).toBeNull();                    // unscoped analyst: allowed
    await db.query(`update users set scope_region=(select region from stores where store_code='PUN-02') where id=$1`, [U.analyst]);
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.analyst}',false);`);
    const r = await db.query(`update feedback set severity='high' where store_id='${blrStore}' returning id`); await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(r.rows).toHaveLength(0); await db.query(`update users set scope_region=null where id=$1`, [U.analyst]);
  });
});

describe('write scope (the functions are SECURITY DEFINER, so scope is enforced by triggers)', () => {
  it('a manager of another region cannot assign, change priority/status, add notes, or resolve', async () => {
    const m = as(U.manager);   // PUN region manager acting on a BLR (South) incident
    expect(await assignIncident(m, { incidentId: blr, assigneeId: U.admin })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await setPriority(m, { incidentId: blr, priority: 'P1', reason: 'should not be allowed' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await changeStatus(m, { incidentId: blr, status: 'investigating' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await addNote(m, { incidentId: blr, content: 'x' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await resolveIncident(m, { incidentId: blr, exception: 'long enough exception text' })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('the right-region manager can, and an admin can anywhere', async () => {
    expect((await changeStatus(as(SOUTH_MGR), { incidentId: blr, status: 'investigating' })).ok).toBe(true);
    expect((await addNote(as(U.admin), { incidentId: pun, content: 'admin note anywhere' })).ok).toBe(true);
  });
  it('work cannot be assigned to a user who cannot see the incident', async () => {
    expect(await assignIncident(as(U.admin), { incidentId: blr, assigneeId: U.storeops2 })).toMatchObject({ ok: false });   // storeops2 is pinned to CHN-03
    expect((await assignIncident(as(U.admin), { incidentId: chn, assigneeId: U.storeops2 })).ok).toBe(true);
    expect((await q(db, 'select assigned_to from incidents where id=$1', [blr]))[0].assigned_to).not.toBe(U.storeops2);
  });
  it('store staff cannot upload evidence for another store, even if guessed ids are used', async () => {
    expect(await registerEvidence(as(U.storeops2), ev(blr))).toMatchObject({ ok: false, kind: 'permission' });
  });
});

describe('evidence rows and storage policies', () => {
  let evBlr: string; let evChn: string;
  beforeAll(async () => {
    evBlr = ((await registerEvidence(as(U.admin), ev(blr))) as any).data.id; evChn = ((await registerEvidence(as(U.storeops2), ev(chn))) as any).data.id;
  });
  it('evidence rows: uploader/assignee and in-scope managers only', async () => {
    expect((await sel(U.storeops2, `select 1 from evidence where id='${evChn}'`))).toHaveLength(1);       // uploader and assignee
    expect((await sel(SOUTH_MGR, `select 1 from evidence where id='${evChn}'`))).toHaveLength(1);         // in-scope manager
    expect((await sel(U.manager, `select 1 from evidence where id in ('${evChn}','${evBlr}')`))).toHaveLength(0);   // other-region manager
    expect((await sel(U.analyst, `select 1 from evidence`))).toHaveLength(0);
    expect((await sel(U.viewer, `select 1 from evidence where id='${evBlr}'`))).toHaveLength(0);          // same store but neither manager nor assignee
    expect((await sel(U.storeops, `select 1 from evidence`))).toHaveLength(0);
  });
  const put = (user: string, incident: string, name = `${randomUUID()}-a.png`, bucket = 'evidence') => run(user, `insert into storage.objects(bucket_id,name,owner) values ('${bucket}','${incident}/${name}','${user}')`);
  it('upload: assignee/manager in scope only; wrong store, wrong bucket, nested or traversal paths are refused', async () => {
    expect(await put(U.storeops2, chn)).toBeNull();                                                         // assigned store staff
    expect(await put(SOUTH_MGR, chn)).toBeNull();                                                           // in-scope manager
    expect(await put(U.storeops2, blr)).toMatch(/row-level security/);                                      // other store
    expect(await put(U.manager, chn)).toMatch(/row-level security/);                                        // manager of another region
    expect(await put(U.analyst, chn)).toMatch(/row-level security/);                                        // not assigned
    expect(await put(U.viewer, blr)).toMatch(/row-level security/);                                         // read-only role
    expect(await put(U.storeops, chn)).toMatch(/row-level security/);                                       // store staff without a store
    expect(await put(U.storeops2, chn, 'a.png', 'avatars')).toMatch(/row-level security|foreign key/);     // other bucket
    expect(await run(U.storeops2, `insert into storage.objects(bucket_id,name,owner) values ('evidence','${chn}/sub/dir/a.png','${U.storeops2}')`)).toMatch(/row-level security/);
    expect(await run(U.storeops2, `insert into storage.objects(bucket_id,name,owner) values ('evidence','${chn}/../${blr}/a.png','${U.storeops2}')`)).toMatch(/row-level security/);
    expect(await run(U.storeops2, `insert into storage.objects(bucket_id,name,owner) values ('evidence','not-a-uuid/a.png','${U.storeops2}')`)).toMatch(/row-level security/);
  });
  it('download (select): uploader/assignee and in-scope managers; nobody else, including same-store read-only roles', async () => {
    const n = (await q(db, `select count(*)::int c from storage.objects where name like '${chn}/%'`))[0].c; expect(n).toBeGreaterThan(0);
    expect((await sel(U.storeops2, `select 1 from storage.objects where name like '${chn}/%'`)).length).toBe(n);
    expect((await sel(SOUTH_MGR, `select 1 from storage.objects where name like '${chn}/%'`)).length).toBe(n);
    expect((await sel(U.admin, `select 1 from storage.objects where name like '${chn}/%'`)).length).toBe(n);
    for (const u of [U.manager, U.analyst, U.viewer, U.storeops]) expect((await sel(u, `select 1 from storage.objects`)), u).toHaveLength(0);
  });
  it('deletion and overwrite are denied for everyone: evidence is write-once (no UPDATE/DELETE policy)', async () => {
    for (const u of [U.storeops2, SOUTH_MGR, U.admin]) {
      await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${u}',false);`);
      const d = await db.query(`delete from storage.objects where name like '${chn}/%' returning 1`); const up = await db.query(`update storage.objects set name = name || 'x' where name like '${chn}/%' returning 1`);
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
      expect(d.rows, `delete by ${u}`).toHaveLength(0); expect(up.rows, `update by ${u}`).toHaveLength(0);
    }
    expect((await q(db, `select count(*)::int c from storage.objects where name like '${chn}/%'`))[0].c).toBeGreaterThan(0);
  });
  it('evidence metadata cannot be deleted or edited directly (audit)', async () => {
    expect(await run(U.admin, `delete from evidence`)).toMatch(/permission denied/);
    expect(await run(U.admin, `update evidence set status='approved'`)).toMatch(/permission denied/);
  });
});
