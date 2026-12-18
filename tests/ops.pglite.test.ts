// Real Postgres (PGlite) with the real migrations: mutations run as the `authenticated` role so RLS is enforced.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, asUser, q, incidentId, U } from './helpers/pg';
import { changeStatus, assignIncident, addNote, createAction, setActionStatus } from '@/lib/ops';

let db: PGlite; let inc: string; let other: string;
beforeAll(async () => { ({ db } = await makeDb()); await db.query(`update users set scope_region=(select region from stores where store_code='BLR-02') where id=$1`, [U.storeops]);   // store staff must be tied to a store or region (least privilege)
  inc = await incidentId(db, 'BLR-02', 'billing_payment'); other = await incidentId(db, 'CHN-03', 'refrigeration'); }, 90000);
const manager = () => asUser(db, U.manager), analyst = () => asUser(db, U.analyst), viewer = () => asUser(db, U.viewer), stranger = () => asUser(db, U.stranger);
const events = async (id: string, type?: string) => q(db, `select * from incident_events where incident_id=$1 ${type ? `and event_type='${type}'` : ''} order by created_at`, [id]);

describe('status persistence', () => {
  it('persists status, writes an audit event with the actor, and survives re-reading', async () => {
    const before = (await events(inc, 'status_changed')).length;
    const r = await changeStatus(analyst(), { incidentId: inc, status: 'investigating' });
    expect(r.ok).toBe(true);
    expect((await q(db, 'select status from incidents where id=$1', [inc]))[0].status).toBe('investigating');
    const ev = await events(inc, 'status_changed');
    expect(ev.length).toBe(before + 1);
    expect(ev.at(-1)).toMatchObject({ actor_id: U.analyst, metadata: { from: 'new', to: 'investigating' } });
  });
  it('status change can no longer resolve or reopen: resolution goes through verification, reopening through reopen_incident', async () => {
    expect(await changeStatus(analyst(), { incidentId: inc, status: 'resolved' })).toMatchObject({ ok: false, kind: 'validation' });
    expect((await q(db, 'select status from incidents where id=$1', [inc]))[0].status).toBe('investigating');
  });
  it('setting the same status is a no-op and adds no duplicate event', async () => {
    const n = (await events(inc)).length;
    await changeStatus(analyst(), { incidentId: inc, status: 'investigating' });
    expect((await events(inc)).length).toBe(n);
  });
  it('store_ops can operate; admin too', async () => {
    expect((await changeStatus(asUser(db, U.storeops), { incidentId: other, status: 'acknowledged' })).ok).toBe(true);
    expect((await changeStatus(asUser(db, U.admin), { incidentId: other, status: 'escalated' })).ok).toBe(true);
  });
});

describe('assignment persistence', () => {
  it('assigns, logs the change, and unassigns', async () => {
    expect(await assignIncident(analyst(), { incidentId: inc, assigneeId: U.storeops })).toMatchObject({ ok: false, kind: 'permission' });   // only managers/admins assign
    expect((await assignIncident(manager(), { incidentId: inc, assigneeId: U.storeops })).ok).toBe(true);
    expect((await q(db, 'select assigned_to from incidents where id=$1', [inc]))[0].assigned_to).toBe(U.storeops);
    expect((await events(inc, 'owner_assigned')).at(-1)).toMatchObject({ actor_id: U.manager, metadata: { to: U.storeops } });
    expect((await assignIncident(manager(), { incidentId: inc, assigneeId: '' })).ok).toBe(true);
    expect((await q(db, 'select assigned_to from incidents where id=$1', [inc]))[0].assigned_to).toBeNull();
  });
  it('rejects a viewer as assignee or a nonexistent user, atomically (no change, no event)', async () => {
    const n = (await events(inc, 'owner_assigned')).length;
    for (const bad of [U.viewer, '11111111-1111-1111-1111-111111111111']) {
      const r = await assignIncident(manager(), { incidentId: inc, assigneeId: bad });
      expect(r).toMatchObject({ ok: false, kind: 'validation' });
    }
    expect((await events(inc, 'owner_assigned')).length).toBe(n);
    expect((await q(db, 'select assigned_to from incidents where id=$1', [inc]))[0].assigned_to).toBeNull();
  });
});

describe('notes and actions persistence', () => {
  it('stores a note with author and timestamp, plus an event', async () => {
    const r = await addNote(analyst(), { incidentId: inc, content: '  Technician booked for 3pm.  ' });
    expect(r.ok).toBe(true);
    const n = (await q(db, 'select * from notes where incident_id=$1', [inc]))[0];
    expect(n).toMatchObject({ user_id: U.analyst, content: 'Technician booked for 3pm.' }); expect(n.created_at).toBeTruthy();
    expect((await events(inc, 'note_added')).length).toBe(1);
  });
  it('creates an action with owner and due date, then updates its status', async () => {
    const r: any = await createAction(manager(), { incidentId: inc, title: 'Replace POS terminal 2', description: 'Vendor visit', department: 'Digital', assigneeId: U.storeops, priority: 'high', dueDate: '2026-12-01' });
    expect(r.ok).toBe(true);
    const a = (await q(db, `select *, to_char(due_date,'YYYY-MM-DD') as due from actions where incident_id=$1`, [inc]))[0];
    expect(a).toMatchObject({ title: 'Replace POS terminal 2', assigned_to: U.storeops, department: 'Digital', priority: 'high', status: 'new', created_by: U.manager });
    expect(a.due).toBe('2026-12-01');
    expect((await setActionStatus(asUser(db, U.storeops), { actionId: a.id, status: 'in_progress' })).ok).toBe(true);
    expect((await q(db, 'select status from actions where id=$1', [a.id]))[0].status).toBe('in_progress');
    expect((await events(inc, 'action_started')).length).toBe(1);
  });
});

describe('action status audit event', () => {
  it('records action id, previous/new status, actor and timestamp atomically; a no-op writes nothing; a rolled-back update leaves no event', async () => {
    const a = (await createAction(manager(), { incidentId: other, title: 'Audit me', department: 'Store Operations', priority: 'low' })) as any;
    expect(a.ok).toBe(true);
    const id = a.data.id as string;
    await assignIncident(manager(), { incidentId: other, assigneeId: U.storeops });
    await db.query(`update actions set assigned_to=$1 where id=$2`, [U.storeops, id]);   // fixture (service role): action owned by store_ops
    expect((await setActionStatus(asUser(db, U.storeops), { actionId: id, status: 'acknowledged' })).ok).toBe(true);
    const evs2 = await q(db, `select * from incident_events where incident_id=$1 and event_type='task_acknowledged' and metadata->>'action_id'=$2`, [other, id]);
    const [e] = evs2;
    expect(e).toMatchObject({ actor_id: U.storeops, incident_id: other });
    expect(e.metadata).toEqual({ action_id: id, from: 'new', to: 'acknowledged' });
    expect(e.created_at).toBeTruthy(); expect(e.description).toContain('Audit me');
    expect((await setActionStatus(asUser(db, U.storeops), { actionId: id, status: 'acknowledged' })).ok).toBe(true);   // no-op
    expect((await q(db, `select 1 from incident_events where incident_id=$1 and event_type='task_acknowledged' and metadata->>'action_id'=$2`, [other, id])).length).toBe(1);
    // atomicity: if the event insert fails, the status update rolls back with it
    await db.exec(`create function public.boom_fn() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
      create trigger boom_t before insert on incident_events for each row execute function public.boom_fn();`);
    const bad = await setActionStatus(asUser(db, U.storeops), { actionId: id, status: 'in_progress' });
    await db.exec('drop trigger boom_t on incident_events; drop function public.boom_fn();');
    expect(bad.ok).toBe(false);
    expect((await q(db, 'select status from actions where id=$1', [id]))[0].status).toBe('acknowledged');
    expect((await q(db, `select 1 from incident_events where incident_id=$1 and event_type='work_started' and metadata->>'action_id'=$2`, [other, id])).length).toBe(0);
  });
  it('a viewer cannot change an action status and no event is written', async () => {
    const id = ((await createAction(manager(), { incidentId: other, title: 'Viewer target', department: 'HR', priority: 'low' })) as any).data.id;
    const before = (await q(db, `select count(*)::int c from incident_events where metadata ? 'action_id'`))[0].c;
    expect(await setActionStatus(viewer(), { actionId: id, status: 'escalated' })).toMatchObject({ ok: false, kind: 'permission' });
    expect((await q(db, `select count(*)::int c from incident_events where metadata ? 'action_id'`))[0].c).toBe(before);
  });
});

describe('authorization (server-side, RLS-enforced)', () => {
  it('viewer cannot change status, assign, note, create actions or update actions', async () => {
    const actionId = (await q(db, 'select id from actions limit 1'))[0].id;
    const before = { s: (await q(db, 'select status from incidents where id=$1', [inc]))[0].status, n: (await q(db, 'select count(*)::int c from notes'))[0].c, a: (await q(db, 'select count(*)::int c from actions'))[0].c };
    const rs = [
      await changeStatus(viewer(), { incidentId: inc, status: 'dismissed' }), await assignIncident(viewer(), { incidentId: inc, assigneeId: U.analyst }),
      await addNote(viewer(), { incidentId: inc, content: 'sneaky' }),
      await createAction(viewer(), { incidentId: inc, title: 'x', department: 'HR', priority: 'low' }), await setActionStatus(viewer(), { actionId, status: 'resolved' }),
    ];
    for (const r of rs) expect(r).toMatchObject({ ok: false, kind: 'permission' });
    expect({ s: (await q(db, 'select status from incidents where id=$1', [inc]))[0].status, n: (await q(db, 'select count(*)::int c from notes'))[0].c, a: (await q(db, 'select count(*)::int c from actions'))[0].c }).toEqual(before);
  });
  it('an unprovisioned (profile-less) account cannot mutate anything', async () => {
    expect(await changeStatus(stranger(), { incidentId: inc, status: 'dismissed' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await addNote(stranger(), { incidentId: inc, content: 'x' })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('direct table writes bypassing the functions are still blocked for viewers', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.viewer}',false);`);
    await expect(db.query(`update incidents set status='dismissed' returning id`)).rejects.toThrow(/permission denied/); await db.exec('reset role');
  });
  it('even operators cannot write protected tables directly (priority, status, audit events)', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.analyst}',false);`);
    await expect(db.query(`update incidents set priority='P4', status='resolved'`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`insert into incident_events(incident_id,event_type,description,actor_id) values ($1,'note_added','forged',$2)`, [inc, U.analyst])).rejects.toThrow(/permission denied/);
    await expect(db.query(`insert into actions(incident_id,title,department) values ($1,'x','HR')`, [inc])).rejects.toThrow(/permission denied/);
    await db.exec('reset role');
  });
  it('cannot forge authorship or audit actor via direct inserts', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.analyst}',false);`);
    await expect(db.query(`insert into notes(incident_id,user_id,content) values ($1,$2,'forged')`, [inc, U.admin])).rejects.toThrow(/permission denied|row-level security/);
    await expect(db.query(`insert into incident_events(incident_id,event_type,description,actor_id) values ($1,'note_added','forged',$2)`, [inc, U.admin])).rejects.toThrow(/permission denied|row-level security/);
    await db.exec('reset role');
  });
  it('list_assignable_users shows writers only, to any provisioned user', async () => {
    const r: any = await viewer().rpc('list_assignable_users');
    expect(r.data.map((u: any) => u.id).sort()).toEqual([U.admin, U.analyst, U.storeops, U.manager, U.storeops2].sort());
    expect((await stranger().rpc('list_assignable_users')).data).toEqual([]);
  });
});

describe('invalid input', () => {
  it('is rejected before reaching the database (validation) or by it', async () => {
    expect(await changeStatus(analyst(), { incidentId: 'nope', status: 'resolved' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await changeStatus(analyst(), { incidentId: inc, status: 'bogus' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await addNote(analyst(), { incidentId: inc, content: '   ' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await addNote(analyst(), { incidentId: inc, content: 'x'.repeat(4001) })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await createAction(analyst(), { incidentId: inc, title: 'ok', department: 'HR', priority: 'low', dueDate: '31/12/2026' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await createAction(analyst(), { incidentId: inc, title: 'ok', department: 'Legal', priority: 'low' })).toMatchObject({ ok: false, kind: 'validation' });
  });
  it('unknown incident id returns a not-found/permission error, not a crash or leak', async () => {
    const r = await changeStatus(analyst(), { incidentId: '22222222-2222-2222-2222-222222222222', status: 'investigating' });
    expect(r).toMatchObject({ ok: false, kind: 'permission' });
    expect((r as any).error).not.toMatch(/select|from|incidents/i);
  });
});
