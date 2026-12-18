import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { authorize, currentProfile, currentUser } from '@/lib/permissions';
import { registerCustomerAccount } from '@/lib/portal-auth';
import { resetRateLimitsForTest } from '@/lib/rate-limit';

/**
 * Sets up a realistic Stage 1–8 database FIRST (with existing confirmed + unconfirmed accounts,
 * including an approved store_ops account whose auth.users.email_confirmed_at is NULL),
 * then applies the patched Stage 9 migration (20261211000001) on top, verifying backfill safety.
 */
async function setupPreStage9Db() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb,
      email_confirmed_at timestamptz
    );
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    create schema storage;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now());
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:greatest(array_length(string_to_array(name,'/'),1)-1,0)] $$;
    grant usage on schema storage to authenticated, service_role;
  `);

  const preStage9Migrations = readdirSync('supabase/migrations')
    .filter((f) => f < '20261211000001')
    .sort();
  for (const f of preStage9Migrations) {
    await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  }

  const storeRes = await db.query(
    `insert into stores(store_code,store_name,region,city,timezone,metadata,is_demo)
     values ('BLR-02','Demo Mart Bengaluru','South','Bengaluru','Asia/Kolkata','{}',false)
     returning id`,
  );
  const blrStoreId = (storeRes.rows[0] as any).id as string;

  await db.query(
    `insert into incidents(title,category,severity,confidence,store_id,region,department,status,first_detected_at,last_observed_at,dedupe_key)
     values ('Chiller drift','refrigeration','high',0.9,$1,'South','Store Operations','new','2026-12-01T00:00:00Z','2026-12-01T02:00:00Z','a23-inc-1')`,
    [blrStoreId],
  );

  return { db, blrStoreId };
}

async function asSession(db: PGlite, userId: string, fn: () => Promise<any>) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
  }
}

describe('Stage A23 — Stage 9 Email Verification Safety & Non-Promoting Backfill', () => {
  it('backfills confirmed users to true, preserves unconfirmed store_ops as false & blocked, and is idempotent on re-run', async () => {
    const { db, blrStoreId } = await setupPreStage9Db();

    const ID_CONFIRMED_ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001';
    const ID_UNCONFIRMED_OPS = 'aaaaaaaa-0000-4000-8000-000000000002';

    // Existing Stage 8 users BEFORE Stage 9 migration runs:
    // 1. Confirmed admin
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at)
       values ($1,'admin@rivet.test','{"name":"Asha Admin"}','2026-12-01T10:00:00Z')`,
      [ID_CONFIRMED_ADMIN],
    );
    await db.query(
      `update users set role='admin', account_status='approved', is_active=true, city='Mumbai', department='Store Operations' where id=$1`,
      [ID_CONFIRMED_ADMIN],
    );

    // 2. Existing UNCONFIRMED approved store_ops account (mirrors Rivet1 live user)
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at)
       values ($1,'unconf.ops@rivet.test','{"name":"Unconfirmed Ops"}',NULL)`,
      [ID_UNCONFIRMED_OPS],
    );
    await db.query(
      `update users set role='store_ops', account_status='approved', is_active=true, store_id=$2, scope_region='South', city='Bengaluru' where id=$1`,
      [ID_UNCONFIRMED_OPS, blrStoreId],
    );

    // Apply patched Stage 9 migration on top of Stage 1–8 database
    const stage9Sql = readFileSync('supabase/migrations/20261211000001_stage2_portal_auth_outbox_jobs.sql', 'utf8');
    await db.exec(stage9Sql);

    // 1. Existing confirmed Auth user gets email_verified=true & timestamp preserved without touching role/status
    const adminRow = (
      await db.query(
        `select role, account_status, account_type, email_verified, email_verified_at, city, department from users where id=$1`,
        [ID_CONFIRMED_ADMIN],
      )
    ).rows[0] as any;
    expect(adminRow.role).toBe('admin');
    expect(adminRow.account_status).toBe('approved');
    expect(adminRow.account_type).toBe('staff');
    expect(adminRow.email_verified).toBe(true);
    expect(adminRow.email_verified_at).not.toBeNull();
    expect(adminRow.city).toBe('Mumbai');
    expect(adminRow.department).toBe('Store Operations');

    // 2. Existing unconfirmed Auth store_ops gets email_verified=false (NOT defaulted to true!)
    const opsRow = (
      await db.query(
        `select role, account_status, account_type, email_verified, email_verified_at, store_id, scope_region from users where id=$1`,
        [ID_UNCONFIRMED_OPS],
      )
    ).rows[0] as any;
    expect(opsRow.role).toBe('store_ops');
    expect(opsRow.account_status).toBe('approved');
    expect(opsRow.email_verified).toBe(false);
    expect(opsRow.email_verified_at).toBeNull();
    expect(opsRow.store_id).toBe(blrStoreId);

    // 3. Existing unconfirmed store_ops remains blocked in both Postgres RLS (app_role() = NULL) and TS authorize/currentUser
    expect((await asSession(db, ID_UNCONFIRMED_OPS, () => db.query(`select public.app_role() as r`))).rows[0]).toEqual({ r: null });
    expect((await asSession(db, ID_UNCONFIRMED_OPS, () => db.query(`select id from incidents`))).rows).toHaveLength(0);

    const fakeSb: any = {
      auth: {
        getUser: async () => ({
          data: { user: { id: ID_UNCONFIRMED_OPS, email: 'unconf.ops@rivet.test', email_confirmed_at: null } },
        }),
      },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opsRow, error: null }) }) }),
      }),
    };
    expect((await currentProfile(fakeSb))?.email_verified).toBe(false);
    expect(await currentUser(fakeSb)).toBeNull();
    expect(await authorize(fakeSb, 'operate')).toMatchObject({ ok: false, error: expect.stringMatching(/Verify your email/i) });

    // 4. New unconfirmed signup stays pending and unverified
    const ID_NEW_UNCONF = 'aaaaaaaa-0000-4000-8000-000000000003';
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at)
       values ($1,'fresh.unconf@rivet.test','{"full_name":"Fresh User"}',NULL)`,
      [ID_NEW_UNCONF],
    );
    const newUnconf = (await db.query(`select role, account_status, account_type, email_verified from users where id=$1`, [ID_NEW_UNCONF])).rows[0];
    expect(newUnconf).toEqual({ role: 'viewer', account_status: 'pending', account_type: 'staff', email_verified: false });

    // 5. Forged client metadata cannot set email_verified=true, role=admin, or account_status=approved
    const ID_FORGED = 'aaaaaaaa-0000-4000-8000-000000000004';
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at)
       values ($1,'forged@rivet.test','{"email_verified":true,"email_confirmed_at":"2026-12-01T00:00:00Z","role":"admin","account_status":"approved","portal_customer":true}',NULL)`,
      [ID_FORGED],
    );
    const forgedRow = (await db.query(`select role, account_status, account_type, email_verified from users where id=$1`, [ID_FORGED])).rows[0];
    expect(forgedRow).toEqual({ role: 'viewer', account_status: 'pending', account_type: 'staff', email_verified: false });

    // 6. Calling sync_my_email_verification BEFORE email_confirmed_at is set returns false and leaves email_verified=false;
    // confirming in auth.users and calling sync_my_email_verification sets email_verified=true WITHOUT changing role or account_status!
    const syncBefore = (await asSession(db, ID_NEW_UNCONF, () => db.query(`select public.sync_my_email_verification('email') as ok`))).rows[0];
    expect(syncBefore.ok).toBe(false);
    expect(((await db.query(`select email_verified from users where id=$1`, [ID_NEW_UNCONF])).rows[0] as any).email_verified).toBe(false);

    await db.query(`update auth.users set email_confirmed_at='2026-12-13T10:00:00Z' where id=$1`, [ID_NEW_UNCONF]);
    const syncAfter = (await asSession(db, ID_NEW_UNCONF, () => db.query(`select public.sync_my_email_verification('email') as ok`))).rows[0];
    expect(syncAfter.ok).toBe(true);
    const postSyncRow = (await db.query(`select role, account_status, account_type, email_verified from users where id=$1`, [ID_NEW_UNCONF])).rows[0];
    expect(postSyncRow).toEqual({ role: 'viewer', account_status: 'pending', account_type: 'staff', email_verified: true });

    // 7. Customer and staff registration flows remain isolated
    resetRateLimitsForTest();
    const ID_CUST = 'aaaaaaaa-0000-4000-8000-000000000005';
    await db.query(
      `insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at)
       values ($1,'portal.shopper@rivet.test','{}',NULL)`,
      [ID_CUST],
    );
    const custReg = await registerCustomerAccount(
      { fullName: 'Portal Shopper', email: 'portal.shopper@rivet.test', password: 'Password!2026', confirmPassword: 'Password!2026', city: 'Pune' },
      'ip-a23-cust',
      {
        baseUrl: 'https://rivet.test',
        preflight: async () => ({ ok: true }),
        signUp: async () => ({ user: { id: ID_CUST, email_confirmed_at: null, identities: [{}] }, error: null }),
        promoteCustomer: async ({ userId, fullName, email, city, emailConfirmedAt }) => {
          await db.query(
            `update users set account_type='customer', role='viewer', account_status='approved', email_verified=$2, email_verified_at=$3, city=$4 where id=$1`,
            [userId, Boolean(emailConfirmedAt), emailConfirmedAt, city],
          );
          await db.query(
            `insert into customers(user_id,full_name,email,city) values ($1,$2,$3,$4) on conflict (user_id) do nothing`,
            [userId, fullName, email, city],
          );
          return { ok: true };
        },
      },
    );
    expect(custReg).toMatchObject({ ok: true, emailVerificationRequired: true });
    expect((await db.query(`select account_type, email_verified from users where id=$1`, [ID_CUST])).rows[0]).toEqual({
      account_type: 'customer',
      email_verified: false,
    });
    expect((await asSession(db, ID_CUST, () => db.query(`select public.app_role() as r`))).rows[0]).toEqual({ r: null });

    // 8. Re-running Stage 9 migration (backfill + triggers + policies) is completely idempotent and alters zero unrelated profile fields
    await db.exec(stage9Sql);
    const adminAfterRerun = (
      await db.query(
        `select role, account_status, account_type, email_verified, email_verified_at, city, department from users where id=$1`,
        [ID_CONFIRMED_ADMIN],
      )
    ).rows[0] as any;
    expect(adminAfterRerun).toEqual(adminRow);
    const opsAfterRerun = (
      await db.query(
        `select role, account_status, account_type, email_verified, email_verified_at, store_id, scope_region from users where id=$1`,
        [ID_UNCONFIRMED_OPS],
      )
    ).rows[0] as any;
    expect(opsAfterRerun).toEqual(opsRow);
  }, 120000);
});
