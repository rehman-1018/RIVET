import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb } from './helpers/pg';

let db: PGlite;

const OPS_ID = '00000000-0000-4000-8000-000000000022';
const STORE_SOUTH = '00000000-0000-4000-8000-000000000101';
const STORE_NORTH = '00000000-0000-4000-8000-000000000102';

describe('Phase 2 database schema & image-assisted incident RPC (PGlite)', () => {
  beforeAll(async () => {
    const built = await makeDb({ seed: false });
    db = built.db;
    await db.exec(`
      insert into public.stores(id, store_code, store_name, region, city, state) values
        ('${STORE_SOUTH}', 'BLR-91', 'RIVET South 91', 'South', 'Bengaluru', 'KA'),
        ('${STORE_NORTH}', 'DEL-91', 'RIVET North 91', 'North', 'Delhi', 'DL');

      insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at) values
        ('${OPS_ID}', 'ops91@rivet.test', '{}', now());

      update public.users
        set role = 'store_ops', account_status = 'approved', is_active = true, scope_region = 'South', email_verified = true
        where id = '${OPS_ID}';
    `);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it('seeds category-specific verification_window_policies (3d-14d)', async () => {
    const res = await db.query<{ category: string; window_days: number }>(
      `select category, window_days from public.verification_window_policies where category in ('refrigeration', 'checkout_queue', 'loyalty') order by category`,
    );
    const map = Object.fromEntries(res.rows.map((r) => [r.category, Number(r.window_days)]));
    expect(map.refrigeration).toBe(3);
    expect(map.checkout_queue).toBe(5);
    expect(map.loyalty).toBe(14);
  });

  it('creates an image-assisted incident + initial task + scoped notification under authenticated RLS, and rejects out-of-scope stores', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${OPS_ID}',false);`);
    let inc: { id: string; category: string; priority: string; assigned_to: string | null };
    try {
      const r = await db.query<{
        id: string;
        category: string;
        priority: string;
        assigned_to: string | null;
      }>(
        `select id, category::text, priority::text, assigned_to
         from public.create_image_assisted_incident(
           $1::uuid, $2, 'refrigeration'::feedback_category, 'high'::severity_level,
           'Store Operations'::department_type, 'P2'::priority_level,
           $3, $4, $5::uuid, null, 'image/png', 2048, 'anthropic:claude-sonnet-4-5', false, null
         )`,
        [
          STORE_SOUTH,
          'Dairy chiller condensation leak',
          'Water pooling near dairy chiller unit.',
          'Check chiller drain line and move milk crates.',
          OPS_ID,
        ],
      );
      inc = r.rows[0];
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    }

    expect(inc.id).toBeTruthy();
    expect(inc.category).toBe('refrigeration');
    expect(inc.priority).toBe('P2');
    expect(inc.assigned_to).toBe(OPS_ID);

    const actionsRes = await db.query<{ title: string; assigned_to: string }>(
      `select title, assigned_to from public.actions where incident_id = $1`,
      [inc.id],
    );
    expect(actionsRes.rows).toHaveLength(1);
    expect(actionsRes.rows[0].assigned_to).toBe(OPS_ID);

    const notifRes = await db.query<{ type: string; user_id: string }>(
      `select type, user_id from public.notifications where incident_id = $1`,
      [inc.id],
    );
    expect(notifRes.rows.some((n) => n.type === 'task_assigned' && n.user_id === OPS_ID)).toBe(true);

    // Out-of-scope store must be refused fail-closed
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${OPS_ID}',false);`);
    let scopeErr: Error | null = null;
    try {
      await db.query(
        `select public.create_image_assisted_incident(
          $1::uuid, 'Out of scope', 'facilities'::feedback_category, 'medium'::severity_level,
          'Store Operations'::department_type, 'P3'::priority_level,
          'Test description', 'Check door', null, null, null, 0, null, true, null
        )`,
        [STORE_NORTH],
      );
    } catch (e) {
      scopeErr = e as Error;
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    }
    expect(scopeErr?.message ?? '').toMatch(/not_permitted|policy/i);
  });
});
