// The Scout migration under the `authenticated` role (RLS enforced), in an in-process Postgres.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, U } from './helpers/pg';

let db: PGlite; let msgA: string; const sess = '11111111-1111-4111-8111-111111111111';
const as = async (id: string, sql: string, params: unknown[] = []) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${id}',false);`);
  try { return (await db.query(sql, params)).rows as any[]; } finally { await db.exec('reset role'); }
};
beforeAll(async () => {
  ({ db } = await makeDb({ seed: false }));
  const r = await as(U.analyst, `insert into scout_messages(user_id,session_id,role,content,sources) values ($1,$2,'assistant','summary','{"x":1}') returning id`, [U.analyst, sess]);
  msgA = r[0].id;
}, 90000);

describe('conversation isolation (scout_messages)', () => {
  it('owners read their own; other users and strangers see nothing', async () => {
    expect((await as(U.analyst, 'select id from scout_messages')).length).toBe(1);
    expect((await as(U.viewer, 'select id from scout_messages')).length).toBe(0);
    expect((await as(U.admin, 'select id from scout_messages where session_id=$1', [sess])).length).toBe(0);
    expect((await as(U.stranger, 'select id from scout_messages')).length).toBe(0);
  });
  it('cannot write into, edit or delete someone else\'s conversation', async () => {
    await expect(as(U.viewer, `insert into scout_messages(user_id,session_id,role,content) values ($1,$2,'user','spoof')`, [U.analyst, sess])).rejects.toThrow(/row-level security/);
    expect((await as(U.viewer, `update scout_messages set content='x' where id=$1 returning id`, [msgA])).length).toBe(0);
    expect((await as(U.viewer, `delete from scout_messages where id=$1 returning id`, [msgA])).length).toBe(0);
    expect((await as(U.analyst, 'select content from scout_messages'))[0].content).toBe('summary');
  });
  it('enforces size limits on stored content and answers', async () => {
    await expect(as(U.analyst, `insert into scout_messages(user_id,session_id,role,content) values ($1,$2,'user',repeat('x',20001))`, [U.analyst, sess])).rejects.toThrow(/scout_messages_size/);
    await expect(as(U.analyst, `insert into scout_messages(user_id,session_id,role,content,sources) values ($1,$2,'assistant','ok',to_jsonb(repeat('y',300000)))`, [U.analyst, sess])).rejects.toThrow(/scout_messages_size/);
    await expect(as(U.analyst, `insert into scout_messages(user_id,session_id,role,content) values ($1,$2,'system','x')`, [U.analyst, sess])).rejects.toThrow();
  });
});

describe('answer ratings (scout_feedback)', () => {
  it('the owner can rate once (upsert updates), invalid ratings and long comments are rejected', async () => {
    const up = (r: string, c: string | null = null) => as(U.analyst, `insert into scout_feedback(message_id,user_id,rating,comment) values ($1,$2,$3,$4) on conflict (message_id,user_id) do update set rating=excluded.rating returning rating`, [msgA, U.analyst, r, c]);
    expect((await up('useful'))[0].rating).toBe('useful'); expect((await up('not_useful'))[0].rating).toBe('not_useful');
    expect((await as(U.analyst, 'select count(*)::int c from scout_feedback'))[0].c).toBe(1);
    await expect(up('amazing')).rejects.toThrow(); await expect(up('useful', 'x'.repeat(1001))).rejects.toThrow();
  });
  it('others cannot rate, read or alter ratings on messages they do not own', async () => {
    await expect(as(U.viewer, `insert into scout_feedback(message_id,user_id,rating) values ($1,$2,'useful')`, [msgA, U.viewer])).rejects.toThrow(/row-level security/);
    await expect(as(U.viewer, `insert into scout_feedback(message_id,user_id,rating) values ($1,$2,'useful')`, [msgA, U.analyst])).rejects.toThrow(/row-level security/);
    expect((await as(U.viewer, 'select * from scout_feedback')).length).toBe(0);
    expect((await as(U.viewer, `delete from scout_feedback returning id`)).length).toBe(0);
  });
  it('deleting a message removes its ratings', async () => {
    const m = (await as(U.admin, `insert into scout_messages(user_id,session_id,role,content) values ($1,$2,'assistant','t') returning id`, [U.admin, '22222222-2222-4222-8222-222222222222']))[0].id;
    await as(U.admin, `insert into scout_feedback(message_id,user_id,rating) values ($1,$2,'useful')`, [m, U.admin]);
    await as(U.admin, `delete from scout_messages where id=$1`, [m]);
    expect((await as(U.admin, 'select count(*)::int c from scout_feedback'))[0].c).toBe(0);
  });
  it('anon has no access to either table', async () => {
    await db.exec('set role anon'); const r = await db.query('select 1 from scout_messages').then((x) => x.rows.length, () => 'denied'); await db.exec('reset role');
    expect([0, 'denied']).toContain(r);
  });
});

describe('atomic rate limit (scout_record_turn)', () => {
  const ans = JSON.stringify({ x: 1 });
  const rec = (id: string, session: string, max = 20, win = 10) => as(id, 'select public.scout_record_turn($1,$2,$3,$4::jsonb,$5,$6) as id', [session, 'q', 'a', ans, max, win]);
  const ses = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
  it('stores the question/answer pair, returns the assistant message id, and refuses once the limit is reached', async () => {
    const id = (await rec(U.admin, ses(1), 2))[0].id;
    expect((await as(U.admin, `select role from scout_messages where id=$1`, [id]))[0].role).toBe('assistant');
    await rec(U.admin, ses(2), 2);
    await expect(rec(U.admin, ses(3), 2)).rejects.toThrow(/rate_limited/);
    expect((await as(U.admin, `select count(*)::int c from scout_messages`))[0].c).toBe(4);   // the refused turn wrote nothing
  });
  it('the limit is per user and respects the window', async () => {
    await rec(U.viewer, ses(4), 1);
    await expect(rec(U.viewer, ses(5), 1)).rejects.toThrow(/rate_limited/);
    await expect(rec(U.analyst, ses(6), 5)).resolves.toBeTruthy();
    await db.exec(`update scout_messages set created_at = now() - interval '11 minutes' where user_id='${U.viewer}'`);
    await expect(rec(U.viewer, ses(7), 1)).resolves.toBeTruthy();
  });
  it('requires a signed-in user', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','',false);`);
    try { await expect(db.query(`select public.scout_record_turn($1,'q','a','{}'::jsonb,5,10)`, [ses(8)])).rejects.toThrow(/not_permitted_or_not_found/); } finally { await db.exec('reset role'); }
  });
});
