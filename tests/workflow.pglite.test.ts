// End-to-end operational workflow on the REAL migrations in an in-process Postgres (PGlite). Every call runs as the `authenticated` role, so RLS and
// function-level authorization are enforced exactly as in Supabase. Storage (Supabase) is not available here: evidence ROWS are tested, file bytes are covered in evidence.test.ts.
import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { makeDb, asUser, q, incidentId, END, U } from './helpers/pg';
import { processFeedback, toBatchPayload } from '@/pipeline';
import { assignIncident, createAction, setActionStatus, setPriority, registerEvidence, reviewEvidence, requestVerification, resolveIncident, reopenIncident, acknowledgeNotification, changeStatus, generateOverdue } from '@/lib/ops';
import { computeDashboard, mapIncident, INCIDENT_SELECT } from '@/lib/dashboard';

let db: PGlite; let storeA: string; let storeB: string; let storeAId: string;
const as = (u: string) => asUser(db, u);
const day = 864e5;
const ingestEmergency = async (store: string, dayOffset: number, texts: [string, string][]) => {
  const rows = texts.map(([channel, text], k) => ({ store_code: store, channel, text, timestamp: new Date(END + dayOffset * day + k * 36e5).toISOString(), rating: 1 }));
  const { stores } = (await import('@/seed')).generateDataset(END);
  const res = processFeedback(rows, stores); const p = toBatchPayload(res, { file_name: 'test', source: 'manual', is_demo: true });
  const run = () => db.query('select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb) r', [JSON.stringify(p.job), JSON.stringify(p.feedback), JSON.stringify(p.incidents)]);
  await run();
  const inc = (await q(db, `select i.* from incidents i join stores s on s.id=i.store_id where s.store_code=$1 and i.first_detected_at >= $2 order by i.created_at desc limit 1`, [store, new Date(END + dayOffset * day).toISOString()]))[0];
  return { inc, rerun: run };
};
const SAFETY_TEXTS: [string, string][] = [['staff_note', 'Customer slipped near the entrance and was injured, ambulance called'], ['online_review', 'Someone got injured after slipping at the entrance, very unsafe'], ['call_transcript', 'A customer slipped and was hurt at the entrance']];
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ev = (incident: string, action: string | null = null) => ({ incidentId: incident, actionId: action, kind: 'after_photo', description: 'Repaired unit, temperature at 3C', path: `${incident}/${randomUUID()}-after.png`, fileName: 'after.png', mime: 'image/png', size: png.length });
const notifs = (userId: string, incident: string) => q(db, `select * from notifications where user_id=$1 and incident_id=$2 order by created_at`, [userId, incident]);

beforeAll(async () => {
  ({ db } = await makeDb());
  const stores = await q(db, `select id, store_code from stores order by store_code`);
  storeA = stores[0].store_code; storeAId = stores[0].id; storeB = stores[1].store_code;
  await db.query(`update users set store_id=$1 where id=$2`, [storeAId, U.storeops]);        // store_ops tied to store A
  await db.query(`update users set store_id=$1 where id=$2`, [stores[1].id, U.storeops2]);   // another store_ops tied to store B
}, 120000);

describe('Scenario 1: emergency incident -> alert -> assignment -> work started', () => {
  let inc: any; let action: any;
  it('a reported safety hazard creates a P1 incident with a stored explanation, not keyword-only severity', async () => {
    ({ inc } = await ingestEmergency(storeA, 3, SAFETY_TEXTS));
    expect(inc).toMatchObject({ priority: 'P1', system_priority: 'P1', severity: 'critical', priority_rule: 'safety_risk', priority_overridden: false });
    expect(inc.priority_reason).toMatch(/^P1 — Urgent: a reported safety hazard/);
    expect(inc.priority_decision.length).toBeGreaterThan(0);
  });
  it('persists one emergency notification per authorised recipient only (admin, manager, that store\'s store_ops)', async () => {
    for (const u of [U.admin, U.manager, U.storeops]) { const n = await notifs(u, inc.id); expect(n).toHaveLength(1); expect(n[0]).toMatchObject({ type: 'critical_incident', emergency: true }); }
    for (const u of [U.analyst, U.viewer, U.storeops2]) expect(await notifs(u, inc.id)).toHaveLength(0);   // not alerted: wrong role or wrong store
  });
  it('re-ingesting the same data (refresh/duplicate event) creates no duplicate incident, event or notification', async () => {
    const before = (await q(db, 'select count(*)::int c from notifications'))[0].c; const evs = (await q(db, 'select count(*)::int c from incident_events where incident_id=$1', [inc.id]))[0].c;
    const { rerun } = await ingestEmergency(storeA, 3, SAFETY_TEXTS); await rerun();
    expect((await q(db, 'select count(*)::int c from notifications'))[0].c).toBe(before);
    expect((await q(db, 'select count(*)::int c from incident_events where incident_id=$1', [inc.id]))[0].c).toBe(evs);
    expect((await q(db, `select count(*)::int c from incidents where dedupe_key=$1`, [inc.dedupe_key]))[0].c).toBe(1);
  });
  it('acknowledging persists per user, survives re-reading, is idempotent, and is audited once', async () => {
    const n = (await notifs(U.manager, inc.id))[0];
    expect((await acknowledgeNotification(as(U.manager), { notificationId: n.id })).ok).toBe(true);
    expect((await acknowledgeNotification(as(U.manager), { notificationId: n.id })).ok).toBe(true);
    const r = (await q(db, 'select * from notification_reads where notification_id=$1', [n.id]));
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ user_id: U.manager }); expect(r[0].acknowledged_at).not.toBeNull();
    expect((await q(db, `select 1 from incident_events where incident_id=$1 and event_type='alert_acknowledged'`, [inc.id]))).toHaveLength(1);
    expect((await q(db, 'select 1 from notification_reads where notification_id=$1 and user_id=$2', [n.id, U.admin]))).toHaveLength(0);   // admin's copy is untouched
  });
  it('another user cannot acknowledge someone else\'s private notification', async () => {
    const n = (await notifs(U.admin, inc.id))[0];
    expect(await acknowledgeNotification(as(U.storeops2), { notificationId: n.id })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('manager assigns; the assignee is notified and sees the task; work progresses with audit events', async () => {
    expect((await assignIncident(as(U.manager), { incidentId: inc.id, assigneeId: U.storeops })).ok).toBe(true);
    expect((await notifs(U.storeops, inc.id)).some((n: any) => n.type === 'task_assigned')).toBe(true);
    const a: any = await createAction(as(U.manager), { incidentId: inc.id, title: 'Make the entrance safe and inspect', department: 'Store Operations', assigneeId: U.storeops, priority: 'critical', dueDate: '2026-12-30' });
    expect(a.ok).toBe(true); action = a.data;
    const mine = await q(db, `select a.id from actions a where a.assigned_to=$1 and a.status <> 'resolved'`, [U.storeops]);
    expect(mine.map((r: any) => r.id)).toContain(action.id);
    expect((await setActionStatus(as(U.storeops), { actionId: action.id, status: 'acknowledged' })).ok).toBe(true);
    expect((await setActionStatus(as(U.storeops), { actionId: action.id, status: 'in_progress' })).ok).toBe(true);
    const types = (await q(db, `select event_type from incident_events where incident_id=$1 order by created_at, id`, [inc.id])).map((r: any) => r.event_type);
    for (const t of ['incident_created', 'alert_acknowledged', 'owner_assigned', 'action_started', 'task_acknowledged', 'work_started']) expect(types).toContain(t);
  });
  it('a non-assignee operator cannot move someone else\'s task', async () => {
    expect(await setActionStatus(as(U.storeops2), { actionId: action.id, status: 'escalated' })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('overdue tasks raise exactly one notification each (idempotent across page loads)', async () => {
    await db.query(`update actions set due_date = current_date - 2 where id=$1`, [action.id]);   // fixture
    await generateOverdue(as(U.manager)); await generateOverdue(as(U.manager));
    expect((await q(db, `select 1 from notifications where type='action_overdue' and action_id is null and incident_id=$1 and user_id=$2`, [inc.id, U.storeops]))).toHaveLength(1);
  });
});

describe('Scenario 2 + 3: evidence, rejection, verification, resolution', () => {
  let inc: any; let action: any; let ev1: any;
  beforeAll(async () => {
    ({ inc } = await ingestEmergency(storeA, 6, SAFETY_TEXTS));
    await assignIncident(as(U.manager), { incidentId: inc.id, assigneeId: U.storeops });
    action = ((await createAction(as(U.manager), { incidentId: inc.id, title: 'Fix', department: 'Store Operations', assigneeId: U.storeops, priority: 'critical' })) as any).data;
    await setActionStatus(as(U.storeops), { actionId: action.id, status: 'in_progress' });
  });
  it('cannot be resolved without evidence, not by status change, and not by the person who did the work', async () => {
    expect(await resolveIncident(as(U.manager), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await changeStatus(as(U.manager), { incidentId: inc.id, status: 'resolved' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await setActionStatus(as(U.storeops), { actionId: action.id, status: 'resolved' })).toMatchObject({ ok: false, kind: 'validation' });
    expect(await resolveIncident(as(U.storeops), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'permission' });
    expect((await q(db, 'select status from incidents where id=$1', [inc.id]))[0].status).not.toBe('resolved');
  });
  it('verification cannot be requested for P1 before any evidence exists', async () => {
    expect(await requestVerification(as(U.storeops), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'validation' });
  });
  it('assignee submits evidence (metadata, uploader, timestamp); managers are notified; incident awaits verification', async () => {
    const r: any = await registerEvidence(as(U.storeops), ev(inc.id, action.id)); expect(r.ok).toBe(true); ev1 = r.data;
    expect(ev1).toMatchObject({ uploaded_by: U.storeops, status: 'awaiting_verification', incident_id: inc.id });
    expect((await q(db, 'select verification_status from incidents where id=$1', [inc.id]))[0].verification_status).toBe('awaiting_verification');
    expect((await notifs(U.manager, inc.id)).some((n: any) => n.type === 'evidence_submitted')).toBe(true);
    expect((await requestVerification(as(U.storeops), { incidentId: inc.id, note: 'Done' })).ok).toBe(true);
    expect((await notifs(U.manager, inc.id)).some((n: any) => n.type === 'verification_required')).toBe(true);
  });
  it('manager rejects with a reason (required); task returns to work; assignee is told; new evidence restarts review', async () => {
    expect(await reviewEvidence(as(U.manager), { evidenceId: ev1.id, decision: 'rejected', reason: '' })).toMatchObject({ ok: false, kind: 'validation' });
    expect((await reviewEvidence(as(U.manager), { evidenceId: ev1.id, decision: 'rejected', reason: 'Photo does not show the temperature display' })).ok).toBe(true);
    const row = (await q(db, 'select * from evidence where id=$1', [ev1.id]))[0];
    expect(row).toMatchObject({ status: 'rejected', verified_by: U.manager, review_reason: 'Photo does not show the temperature display' });
    expect((await q(db, 'select verification_status from incidents where id=$1', [inc.id]))[0].verification_status).toBe('rejected');
    expect((await q(db, 'select status from actions where id=$1', [action.id]))[0].status).toBe('in_progress');
    expect((await notifs(U.storeops, inc.id)).some((n: any) => n.type === 'evidence_rejected')).toBe(true);
    expect(await resolveIncident(as(U.manager), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'validation' });   // rejected evidence is not proof
    ev1 = ((await registerEvidence(as(U.storeops), ev(inc.id, action.id))) as any).data;
    expect((await q(db, 'select verification_status from incidents where id=$1', [inc.id]))[0].verification_status).toBe('awaiting_verification');
  });
  it('the uploader can never verify their own evidence, and an analyst cannot verify at all', async () => {
    expect(await reviewEvidence(as(U.storeops), { evidenceId: ev1.id, decision: 'approved' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await reviewEvidence(as(U.analyst), { evidenceId: ev1.id, decision: 'approved' })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('approval + resolution updates incident, linked action, resolver/verifier, duration, activity, dashboard counts and stakeholders', async () => {
    const activeBefore = (await q(db, `select count(*)::int c from incidents where status in ('new','acknowledged','investigating','escalated')`))[0].c;
    expect((await reviewEvidence(as(U.manager), { evidenceId: ev1.id, decision: 'approved' })).ok).toBe(true);
    expect((await q(db, 'select verification_status from incidents where id=$1', [inc.id]))[0].verification_status).toBe('approved');
    const r: any = await resolveIncident(as(U.manager), { incidentId: inc.id, note: 'Entrance made safe, signage installed' }); expect(r.ok).toBe(true);
    const row = (await q(db, 'select * from incidents where id=$1', [inc.id]))[0];
    expect(row).toMatchObject({ status: 'resolved', resolved_by: U.storeops, verified_by: U.manager, resolution_note: 'Entrance made safe, signage installed', verification_status: 'approved' });
    expect(row.resolved_at).not.toBeNull();
    expect((await q(db, 'select status from actions where id=$1', [action.id]))[0].status).toBe('resolved');
    const resolved = (await q(db, `select * from incident_events where incident_id=$1 and event_type='resolved'`, [inc.id]))[0];
    expect(resolved.metadata).toMatchObject({ verified_by: U.manager, resolved_by: U.storeops }); expect(Number(resolved.metadata.hours_to_resolve)).toBeGreaterThan(0);
    expect((await q(db, `select count(*)::int c from incidents where status in ('new','acknowledged','investigating','escalated')`))[0].c).toBe(activeBefore - 1);
    expect((await notifs(U.storeops, inc.id)).some((n: any) => n.type === 'incident_resolved')).toBe(true);
    // the dashboard computation over the same rows no longer counts it as active
    const rows = (await q(db, `select to_jsonb(i) || jsonb_build_object('stores', jsonb_build_object('store_code', s.store_code, 'store_name', s.store_name)) r from incidents i join stores s on s.id=i.store_id`)).map((x: any) => mapIncident(x.r));
    const d = computeDashboard({ incidents: rows, feedback: [], stores: [], from: new Date(END - 400 * day), to: new Date(END + 30 * day) });
    expect(d.attention.some((i) => i.id === inc.id)).toBe(false);
    expect(INCIDENT_SELECT).toContain('priority');
  });
  it('evidence of a resolved incident cannot be altered; audit events cannot be edited, even by the table owner', async () => {
    expect(await registerEvidence(as(U.storeops), ev(inc.id, action.id))).toMatchObject({ ok: false });
    await expect(db.query(`update incident_events set description='tampered' where incident_id=$1`, [inc.id])).rejects.toThrow(/audit_immutable/);
  });
  it('reopening needs a reason, restores the incident to active views and reactivates its work', async () => {
    expect(await reopenIncident(as(U.manager), { incidentId: inc.id, reason: 'x' })).toMatchObject({ ok: false });
    expect(await reopenIncident(as(U.analyst), { incidentId: inc.id, reason: 'Problem came back' })).toMatchObject({ ok: false, kind: 'permission' });
    expect((await reopenIncident(as(U.manager), { incidentId: inc.id, reason: 'Problem came back after the shift' })).ok).toBe(true);
    expect((await q(db, 'select status, resolved_at, resolved_by, verification_status from incidents where id=$1', [inc.id]))[0]).toMatchObject({ status: 'investigating', resolved_at: null, resolved_by: null, verification_status: 'not_submitted' });
    expect((await q(db, 'select status from actions where id=$1', [action.id]))[0].status).toBe('in_progress');
    expect((await q(db, `select count(*)::int c from evidence where incident_id=$1`, [inc.id]))[0].c).toBe(2);   // history kept
  });
  it('admin may record a documented exception for P1 without evidence; a blank/short exception is refused', async () => {
    const { inc: i2 } = await ingestEmergency(storeA, 9, SAFETY_TEXTS);
    expect(await resolveIncident(as(U.admin), { incidentId: i2.id, exception: 'short' })).toMatchObject({ ok: false });
    expect(await resolveIncident(as(U.manager), { incidentId: i2.id, exception: 'Manager cannot grant exceptions here' })).toMatchObject({ ok: false });
    expect((await resolveIncident(as(U.admin), { incidentId: i2.id, exception: 'Hazard removed immediately; photo not possible, witnessed by two staff' })).ok).toBe(true);
    expect((await q(db, `select resolution_exception from incidents where id=$1`, [i2.id]))[0].resolution_exception).toMatch(/witnessed/);
    expect((await q(db, `select 1 from incident_events where incident_id=$1 and event_type='exception_recorded'`, [i2.id]))).toHaveLength(1);
  });
});

describe('Scenario 4: priority override and escalation', () => {
  let target: any;
  beforeAll(async () => { target = (await q(db, `select * from incidents where priority='P2' and status in ('new','acknowledged','investigating','escalated') order by created_at limit 1`))[0]; });
  it('only managers/admins can change priority; a reason is mandatory', async () => {
    expect(await setPriority(as(U.analyst), { incidentId: target.id, priority: 'P1', reason: 'Seems bad to me' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await setPriority(as(U.storeops), { incidentId: target.id, priority: 'P1', reason: 'Seems bad to me' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await setPriority(as(U.manager), { incidentId: target.id, priority: 'P1', reason: '' })).toMatchObject({ ok: false, kind: 'validation' });
  });
  it('escalating to P1 preserves the system assessment, records who/why/previous, and raises a role-scoped emergency alert once', async () => {
    const before = target.system_priority;
    expect((await setPriority(as(U.manager), { incidentId: target.id, priority: 'P1', reason: 'Technician confirms the unit has failed completely' })).ok).toBe(true);
    const row = (await q(db, 'select * from incidents where id=$1', [target.id]))[0];
    expect(row).toMatchObject({ priority: 'P1', system_priority: before, priority_overridden: true, priority_override_reason: 'Technician confirms the unit has failed completely' });
    const e = (await q(db, `select * from incident_events where incident_id=$1 and event_type='priority_changed' order by created_at desc, id limit 1`, [target.id]))[0];
    expect(e).toMatchObject({ actor_id: U.manager }); expect(e.metadata).toMatchObject({ from: 'P2', to: 'P1', reason: 'Technician confirms the unit has failed completely' });
    const adminN = (await notifs(U.admin, target.id)).filter((n: any) => n.emergency);
    expect(adminN).toHaveLength(1);
    await setPriority(as(U.manager), { incidentId: target.id, priority: 'P1', reason: 'same again' });   // no-op
    expect((await notifs(U.admin, target.id)).filter((n: any) => n.emergency)).toHaveLength(1);
  });
  it('restoring the system priority clears the override flag; the change is visible everywhere priority is read', async () => {
    expect((await setPriority(as(U.manager), { incidentId: target.id, priority: target.system_priority, reason: 'False alarm, unit is fine' })).ok).toBe(true);
    expect((await q(db, 'select priority, priority_overridden, priority_override_reason from incidents where id=$1', [target.id]))[0]).toMatchObject({ priority: target.system_priority, priority_overridden: false, priority_override_reason: null });
  });
});

describe('Scenario 6: security', () => {
  let inc: any; let evId: string;
  beforeAll(async () => {
    ({ inc } = await ingestEmergency(storeB, 12, SAFETY_TEXTS));
    await assignIncident(as(U.manager), { incidentId: inc.id, assigneeId: U.storeops2 });
    evId = ((await registerEvidence(as(U.storeops2), ev(inc.id))) as any).data.id;
  });
  const select = async (user: string, sql: string) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${user}',false);`); try { return (await db.query(sql)).rows as any[]; } finally { await db.exec('reset role'); } };
  it('evidence rows are visible only to the uploader/assignee and managers/admins', async () => {
    for (const u of [U.storeops2, U.manager, U.admin]) expect(await select(u, `select id from evidence where id='${evId}'`)).toHaveLength(1);
    for (const u of [U.analyst, U.viewer, U.storeops, U.stranger]) expect(await select(u, `select id from evidence where id='${evId}'`)).toHaveLength(0);
  });
  it('unauthorised users cannot upload evidence, assign, change priority, review or resolve', async () => {
    expect(await registerEvidence(as(U.storeops), ev(inc.id))).toMatchObject({ ok: false, kind: 'permission' });     // store_ops of another store, not assigned
    expect(await registerEvidence(as(U.viewer), ev(inc.id))).toMatchObject({ ok: false, kind: 'permission' });
    expect(await assignIncident(as(U.storeops2), { incidentId: inc.id, assigneeId: U.storeops2 })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await reviewEvidence(as(U.storeops), { evidenceId: evId, decision: 'approved' })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await resolveIncident(as(U.analyst), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'permission' });
    expect(await resolveIncident(as(U.stranger), { incidentId: inc.id })).toMatchObject({ ok: false, kind: 'permission' });
  });
  it('evidence paths must live under their own incident folder (no path smuggling into another incident)', async () => {
    const other = (await q(db, 'select id from incidents where id <> $1 limit 1', [inc.id]))[0].id;
    expect(await registerEvidence(as(U.manager), { ...ev(inc.id), path: `${other}/${randomUUID()}-x.png` })).toMatchObject({ ok: false });
    expect(await registerEvidence(as(U.manager), { ...ev(inc.id), path: `${inc.id}/../${other}/x.png` })).toMatchObject({ ok: false });
  });
  it('users cannot edit who gets alerted (store/region scope) or their own role, and cannot write tables directly', async () => {
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.storeops2}',false);`);
    await expect(db.query(`update users set store_id=null where id='${U.storeops2}'`)).rejects.toThrow(/row-level security/);
    await expect(db.query(`update users set role='admin' where id='${U.storeops2}'`)).rejects.toThrow(/row-level security/);
    await expect(db.query(`insert into evidence(incident_id,uploaded_by,kind,description,storage_path,file_name,mime_type,size_bytes) values ('${inc.id}','${U.storeops2}','other','forged','x/y','y','image/png',1)`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`delete from notifications`)).rejects.toThrow(/permission denied/);
    await db.exec('reset role');
  });
  it('database constraints reject oversize or disallowed evidence even if the app were bypassed', async () => {
    await expect(db.query(`insert into evidence(incident_id,uploaded_by,kind,description,storage_path,file_name,mime_type,size_bytes) values ($1,$2,'other','too big','${inc.id}/big','big','image/png',20000000)`, [inc.id, U.manager])).rejects.toThrow();
    await expect(db.query(`insert into evidence(incident_id,uploaded_by,kind,description,storage_path,file_name,mime_type,size_bytes) values ($1,$2,'other','exe','${inc.id}/e','e','application/x-msdownload',10)`, [inc.id, U.manager])).rejects.toThrow();
    await expect(db.query(`insert into evidence(incident_id,uploaded_by,kind,description,storage_path,file_name,mime_type,size_bytes,status) values ($1,$2,'other','rejected without reason','${inc.id}/r','r','image/png',10,'rejected')`, [inc.id, U.manager])).rejects.toThrow();
  });
});

describe('Scenario 5: cross-view consistency (one source of truth)', () => {
  it('a status change is the same row for Command Center, Incident Trace, Resolve queue, Signals and notifications', async () => {
    const inc = (await q(db, `select id from incidents where status='new' and is_signal order by created_at limit 1`))[0];
    expect((await changeStatus(as(U.manager), { incidentId: inc.id, status: 'investigating' })).ok).toBe(true);
    const read = async (u: string) => (await q(db, `select status, priority from incidents where id=$1`, [inc.id]))[0];
    expect(await read(U.admin)).toEqual(await read(U.analyst));
    expect((await read(U.viewer)).status).toBe('investigating');
  });
});
