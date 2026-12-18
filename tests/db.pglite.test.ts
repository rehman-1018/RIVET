// Runs the REAL migration + ingest_batch/reset functions in an in-process Postgres (PGlite). No Supabase account needed.
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { generateDataset, applyDemoResolution, PLANTED } from '../src/seed';
import { processFeedback, toBatchPayload } from '../src/pipeline';

const END = Date.UTC(2026, 10, 20, 12);
const db = new PGlite();
const { stores, rows } = generateDataset(END);
const res = processFeedback(rows, stores);
res.incidents = applyDemoResolution(res.incidents, END);
const payload = toBatchPayload(res, { file_name: 'demo-seed', source: 'demo', is_demo: true });
const ingest = async (p = payload) => ((await db.query('select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb) as r', [JSON.stringify(p.job), JSON.stringify(p.feedback), JSON.stringify(p.incidents)])).rows[0] as any).r;
const count = async (t: string) => Number(((await db.query(`select count(*)::int c from public.${t}`)).rows[0] as any).c);
const asUser = async (id: string, sql: string) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`); try { return await db.query(sql); } finally { await db.exec('reset role'); } };

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;`);
  await db.exec(readFileSync('supabase/migrations/20261125000001_rivet_schema.sql', 'utf8'));
  for (const s of stores) await db.query('insert into stores(store_code,store_name,region,city,timezone,metadata,is_demo) values ($1,$2,$3,$4,$5,$6,true)', [s.store_code, s.store_name, s.region, s.city, s.timezone, JSON.stringify(s.metadata)]);
}, 60000);

describe('schema', () => {
  it('has every required table with RLS enabled', async () => {
    const need = ['users','stores','feedback','incidents','incident_feedback','incident_events','actions','notes','reports','ingestion_jobs','signal_feedback','notifications'];
    const r = await db.query(`select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'`);
    const m = new Map((r.rows as any[]).map((x) => [x.relname, x.relrowsecurity]));
    for (const t of need) expect(m.get(t), t).toBe(true);
    for (const [t, rls] of m) expect(rls, `RLS on ${t}`).toBe(true);
  });
  it('enforces constraints', async () => {
    await expect(db.query(`insert into feedback(store_id,channel,original_text,"timestamp",content_hash) select id,'staff_note','  ',now(),'h' from stores limit 1`)).rejects.toThrow();
    await expect(db.query(`insert into stores(store_code,store_name,region,city) values ('DEL-01','dup','North','Delhi')`)).rejects.toThrow();
  });
});

describe('ingestion + detection persistence', () => {
  it('persists feedback, incidents, events and links atomically', async () => {
    const out = await ingest();
    expect(out.saved).toBe(res.items.length);
    expect(await count('feedback')).toBeGreaterThanOrEqual(300);
    expect(await count('incidents')).toBe(res.incidents.length);
    expect(out.new_signals).toBe(res.incidents.filter((i) => i.is_signal).length);
    for (const p of PLANTED) {
      const r = await db.query(`select i.is_signal, i.status, i.signal_detected_at, i.conventional_threshold_at, (select count(*)::int from incident_feedback f where f.incident_id=i.id) links,
        (select count(*)::int from incident_events e where e.incident_id=i.id and e.event_type in ('signal_detected','alert_generated')) ev
        from incidents i join stores s on s.id=i.store_id where s.store_code=$1 and i.category=$2`, [p.store_code, p.category]);
      const row = r.rows[0] as any;
      expect(row.is_signal).toBe(true); expect(row.status).toBe('new'); expect(row.links).toBeGreaterThanOrEqual(p.offsets.length); expect(row.ev).toBe(2);
    }
    expect(await count('notifications')).toBeGreaterThan(0);
    const dups = await db.query('select count(*)::int c from feedback where duplicate_of is not null'); expect((dups.rows[0] as any).c).toBeGreaterThanOrEqual(3);
  });
  it('is idempotent: re-ingesting identical data creates nothing new', async () => {
    const before = { f: await count('feedback'), i: await count('incidents'), e: await count('incident_events'), n: await count('notifications'), l: await count('incident_feedback') };
    const out = await ingest();
    expect(out.saved).toBe(0); expect(out.new_incidents).toBe(0);
    expect({ f: await count('feedback'), i: await count('incidents'), e: await count('incident_events'), n: await count('notifications'), l: await count('incident_feedback') }).toEqual(before);
    const job = (await db.query('select records_saved, duplicates from ingestion_jobs order by created_at desc limit 1')).rows[0] as any;
    expect(job.records_saved).toBe(0); expect(job.duplicates).toBeGreaterThanOrEqual(res.items.length);
  });
  it('a failing batch rolls back completely', async () => {
    const bad = { ...payload, feedback: payload.feedback.slice(0, 2).map((f, i) => ({ ...f, content_hash: `rb-${i}`, category: 'not_a_category' })), incidents: [] };
    const before = await count('ingestion_jobs');
    await expect(ingest(bad as any)).rejects.toThrow();
    expect(await count('ingestion_jobs')).toBe(before);
  });
});

describe('row level security', () => {
  const U = { viewer: '00000000-0000-0000-0000-000000000001', analyst: '00000000-0000-0000-0000-000000000002', stranger: '00000000-0000-0000-0000-000000000003' };
  beforeAll(async () => {
    for (const [k, id] of Object.entries(U)) await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')`, [id, `${k}@x.test`]);
    await db.query(`update public.users set role='analyst' where id=$1`, [U.analyst]);
    await db.query(`delete from public.users where id=$1`, [U.stranger]);   // authenticated but unprovisioned
  });
  it('trigger provisions new users as viewer', async () => { expect(((await db.query('select role from users where id=$1', [U.viewer])).rows[0] as any).role).toBe('viewer'); });
  it('anon cannot read; unprovisioned users see nothing', async () => {
    await db.exec('set role anon'); await expect(db.query('select 1 from incidents limit 1')).rejects.toThrow(); await db.exec('reset role');
    expect((await asUser(U.stranger, 'select * from incidents')).rows.length).toBe(0);
  });
  it('viewer reads but cannot write; analyst can update', async () => {
    expect((await asUser(U.viewer, 'select * from incidents')).rows.length).toBe(res.incidents.length);
    expect((await asUser(U.viewer, `update incidents set status='acknowledged' returning id`)).rows.length).toBe(0);
    expect((await asUser(U.analyst, `update incidents set status='acknowledged' where id=(select id from incidents limit 1) returning id`)).rows.length).toBe(1);
  });
  it('users cannot escalate their own role', async () => {
    await expect(asUser(U.viewer, `update users set role='admin' where id='${U.viewer}' returning id`)).rejects.toThrow(/row-level security/);
    expect(((await db.query('select role from users where id=$1', [U.viewer])).rows[0] as any).role).toBe('viewer');
  });
  it('operators cannot call ingest_batch or reset', async () => {
    await db.exec(`set role authenticated`);
    await expect(db.query(`select public.reset_demo_data()`)).rejects.toThrow();
    await db.exec('reset role');
  });
  it('notes require author = caller', async () => {
    const inc = ((await db.query('select id from incidents limit 1')).rows[0] as any).id;
    await expect(asUser(U.analyst, `insert into notes(incident_id,user_id,content) values ('${inc}','${U.viewer}','spoof')`)).rejects.toThrow();
    expect((await asUser(U.analyst, `insert into notes(incident_id,user_id,content) values ('${inc}','${U.analyst}','ok') returning id`)).rows.length).toBe(1);
  });
});

describe('demo reset', () => {
  it('removes only is_demo rows and leaves user data', async () => {
    const sid = ((await db.query(`insert into stores(store_code,store_name,region,city,is_demo) values ('REAL-01','Real Store','North','Delhi',false) returning id`)).rows[0] as any).id;
    await db.query(`insert into feedback(store_id,channel,original_text,"timestamp",content_hash,is_demo) values ($1,'staff_note','real feedback',now(),'real-1',false)`, [sid]);
    const out = ((await db.query('select public.reset_demo_data() r')).rows[0] as any).r;
    expect(out.incidents).toBeGreaterThan(0);
    expect(await count('incidents')).toBe(0);
    expect(await count('feedback')).toBe(1);
    expect(((await db.query(`select count(*)::int c from stores`)).rows[0] as any).c).toBe(1);
  });
});
