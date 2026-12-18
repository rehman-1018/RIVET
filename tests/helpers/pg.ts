import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { generateDataset, applyDemoResolution } from '@/seed';
import { processFeedback, toBatchPayload } from '@/pipeline';
import type { Rpc } from '@/lib/ops';
import type { UploadDeps } from '@/lib/upload';

export const END = Date.UTC(2026, 10, 20, 12);
export const U = {
  admin: '00000000-0000-0000-0000-0000000000a1', analyst: '00000000-0000-0000-0000-0000000000a2', storeops: '00000000-0000-0000-0000-0000000000a3',
  viewer: '00000000-0000-0000-0000-0000000000a4', stranger: '00000000-0000-0000-0000-0000000000a5', manager: '00000000-0000-0000-0000-0000000000a6', storeops2: '00000000-0000-0000-0000-0000000000a7',
};
/** Fresh in-process Postgres with ALL migrations applied, demo stores, and the seeded dataset ingested through ingest_batch. */
export async function makeDb(opts: { seed?: boolean } = { seed: true }) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role; grant execute on function auth.uid() to anon, authenticated, service_role;
    -- minimal stand-in for Supabase's storage schema so the storage POLICIES in the migration are created and can be exercised (not Supabase itself)
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now());
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:greatest(array_length(string_to_array(name,'/'),1)-1,0)] $$;
    grant usage on schema storage to authenticated, service_role; grant select, insert, update, delete on storage.objects to authenticated; grant select on storage.buckets to authenticated;`);   // mirrors Supabase defaults
  for (const f of readdirSync('supabase/migrations').sort()) await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  const { stores, rows } = generateDataset(END);
  for (const s of stores) await db.query('insert into stores(store_code,store_name,region,city,timezone,metadata,is_demo) values ($1,$2,$3,$4,$5,$6,true)', [s.store_code, s.store_name, s.region, s.city, s.timezone, JSON.stringify(s.metadata)]);
  if (opts.seed) {
    const res = processFeedback(rows, stores); res.incidents = applyDemoResolution(res.incidents, END);
    const p = toBatchPayload(res, { file_name: 'demo', source: 'demo', is_demo: true });
    await db.query('select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb)', [JSON.stringify(p.job), JSON.stringify(p.feedback), JSON.stringify(p.incidents)]);
  }
  for (const [k, id] of Object.entries(U)) await db.query(`insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')`, [id, `${k}@x.test`]);
  await db.query(`update users set role='admin', account_status='approved', email_verified=true where id=$1`, [U.admin]);
  await db.query(`update users set role='analyst', account_status='approved', email_verified=true where id=$1`, [U.analyst]);
  await db.query(`update users set role='store_ops', account_status='approved', email_verified=true where id=$1`, [U.storeops]);
  await db.query(`update users set role='manager', account_status='approved', email_verified=true where id=$1`, [U.manager]);
  await db.query(`update users set role='store_ops', account_status='approved', email_verified=true where id=$1`, [U.storeops2]);
  await db.query(`update users set account_status='approved', email_verified=true where id=$1`, [U.viewer]);
  await db.query(`delete from users where id=$1`, [U.stranger]);
  return { db, stores, rows };
}
/** Rpc adapter that executes the SAME functions the app calls, as the `authenticated` role with the user's JWT subject, so RLS applies. */
export function asUser(db: PGlite, userId: string): Rpc {
  return {
    async rpc(fn, args = {}) {
      const keys = Object.keys(args);
      const sql = `select to_jsonb(r) as d from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`;
      await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
      try {
        const res = await db.query(sql, keys.map((k) => args[k] ?? null));
        return { data: fn.startsWith('list_') ? res.rows.map((r: any) => r.d) : (res.rows[0] as any)?.d ?? null, error: null };
      } catch (e: any) { return { data: null, error: { message: e.message, code: e.code } }; }
      finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`); }
    },
  };
}
export const q = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as any[];
export const incidentId = async (db: PGlite, store: string, category: string) => (await q(db, `select i.id from incidents i join stores s on s.id=i.store_id where s.store_code=$1 and i.category=$2`, [store, category]))[0].id as string;
export function pgUploadDeps(db: PGlite, opts: { failIngest?: boolean } = {}): UploadDeps {
  return {
    loadStores: async () => q(db, 'select store_code,store_name,region from stores'),
    loadHistory: async (since) => (await q(db, `select f.external_id, s.store_code, f.channel::text channel, f.original_text text, f.rating, f."timestamp" from feedback f join stores s on s.id=f.store_id where f."timestamp" >= $1`, [since]))
      .map((r) => ({ ...r, external_id: r.external_id ?? undefined, timestamp: new Date(r.timestamp).toISOString() })),
    existingHashes: async (h) => new Set((await q(db, 'select content_hash from feedback where content_hash = any($1::text[])', [h])).map((r) => r.content_hash)),
    async ingest(p) {
      if (opts.failIngest) throw new Error('simulated failure');
      return (await q(db, 'select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb) r', [JSON.stringify(p.job), JSON.stringify(p.feedback), JSON.stringify(p.incidents)]))[0].r;
    },
  };
}
