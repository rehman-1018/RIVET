// Runs against a REAL running stack (Supabase project, or the local PostgREST+Postgres stand-in). Opt-in: npm run test:live
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { liveEnv } from './env';
import { adminClient } from '@/db';
import { DEMO_USERS, demoPassword, ensureDemoUsers, resetDemo, seedDemo } from '@/demo';
import { loadDashboard } from '@/lib/dashboard';
import { PLANTED } from '@/seed';
import { TEMPLATE_CSV } from '@/lib/csv';

const env = liveEnv();
let current: SupabaseClient | null = null;                       // the "session" the mocked cookie layer hands to server actions
vi.mock('@/lib/supabase/server', () => ({ serverClient: async () => { if (!current) throw new Error('no client'); return current; } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const ROLES = ['admin', 'manager', 'analyst', 'viewer'] as const;
const TARGET_STATUS = { admin: 'acknowledged', manager: 'investigating', analyst: 'escalated', viewer: 'dismissed' } as const;   // distinct per role: re-setting the same status is (correctly) a no-op with no audit event
type Role = (typeof ROLES)[number];
const WRITERS: Role[] = ['admin', 'manager', 'analyst'];
const MANAGERS: Role[] = ['admin', 'manager'];   // assigning owners and creating tasks are manager decisions
const run = Math.random().toString(36).slice(2, 8);

describe.skipIf(!env)('live integration', () => {
  let svc: SupabaseClient; const clients = {} as Record<Role, SupabaseClient>; let anon: SupabaseClient; const ids = {} as Record<Role, string>;
  const mk = (key: string) => createClient(env!.url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const incident = async (store: string, cat: string) => { const { data } = await svc.from('incidents').select('id,status,assigned_to,stores!inner(store_code)').eq('stores.store_code', store).eq('category', cat).single(); return data as any; };
  const fd = (o: Record<string, string | File>) => { const f = new FormData(); Object.entries(o).forEach(([k, v]) => f.set(k, v)); return f; };

  beforeAll(async () => {
    svc = adminClient(); anon = mk(env!.anon);
    await ensureDemoUsers(svc); await resetDemo(svc); await seedDemo(svc);
    for (const r of ROLES) {
      const c = mk(env!.anon); const { data, error } = await c.auth.signInWithPassword({ email: `${r}@rivet.demo`, password: demoPassword() });
      if (error) throw new Error(`sign-in ${r}: ${error.message}`); clients[r] = c; ids[r] = data.user!.id;
    }
  }, 120000);
  afterAll(async () => { if (!svc) return; await svc.from('feedback').delete().eq('is_demo', false); await svc.from('incidents').delete().eq('is_demo', false); await svc.from('ingestion_jobs').delete().eq('is_demo', false); });

  describe('seed and demo data', () => {
    it('has 30+ stores, 300+ feedback and exactly the three planted signals active, with measured lead time', async () => {
      expect((await svc.from('stores').select('*', { count: 'exact', head: true })).count).toBeGreaterThanOrEqual(30);
      expect((await svc.from('feedback').select('*', { count: 'exact', head: true })).count).toBeGreaterThanOrEqual(300);
      const { data } = await svc.from('incidents').select('category,detection_lead_hours,is_signal,status,stores!inner(store_code)').eq('is_signal', true).neq('status', 'resolved');
      const got = (data as any[]).map((r) => `${r.stores.store_code}|${r.category}`).sort();
      expect(got).toEqual(PLANTED.map((p) => `${p.store_code}|${p.category}`).sort());
      for (const r of data as any[]) expect(Number(r.detection_lead_hours)).toBeGreaterThan(24);
    });
  });

  describe('authentication', () => {
    it('rejects bad credentials, accepts good ones, returns the user, and refreshes the session', async () => {
      const bad = await mk(env!.anon).auth.signInWithPassword({ email: 'admin@rivet.demo', password: 'wrong-password' });
      expect(bad.error).not.toBeNull(); expect(bad.data.session).toBeNull();
      const { data: u } = await clients.analyst.auth.getUser(); expect(u.user?.email).toBe('analyst@rivet.demo');
      const before = (await clients.analyst.auth.getSession()).data.session!.access_token;
      await new Promise((r) => setTimeout(r, 1100));
      const { data: r, error } = await clients.analyst.auth.refreshSession(); expect(error).toBeNull();
      expect(r.session!.access_token).not.toBe(before);
      expect((await clients.analyst.from('incidents').select('id').limit(1)).data!.length).toBe(1);   // refreshed token still authorizes queries
    });
    it('sign-out succeeds client-side', async () => { const c = mk(env!.anon); await c.auth.signInWithPassword({ email: 'viewer@rivet.demo', password: demoPassword() }); expect((await c.auth.signOut()).error).toBeNull(); expect((await c.auth.getSession()).data.session).toBeNull(); });
  });

  describe('RLS: unauthenticated callers', () => {
    it('see nothing and cannot call privileged functions', async () => {
      for (const t of ['stores', 'feedback', 'incidents', 'incident_events', 'notes', 'actions', 'notifications', 'users', 'reports', 'ingestion_jobs']) {
        const r = await anon.from(t).select('*').limit(5); expect(r.error?.message ?? null, t).toBeNull(); expect(r.data, t).toEqual([]);
      }
      const inc = await incident('BLR-02', 'billing_payment');
      for (const [fn, args] of [['set_incident_status', { p_incident: inc.id, p_status: 'dismissed' }], ['assign_incident', { p_incident: inc.id, p_assignee: null }], ['add_incident_note', { p_incident: inc.id, p_content: 'x' }], ['ingest_batch', { p_job: {}, p_feedback: [], p_incidents: [] }], ['reset_demo_data', {}]] as const)
        expect((await anon.rpc(fn, args as any)).error, fn).not.toBeNull();
      expect((await anon.rpc('list_assignable_users')).data ?? []).toEqual([]);
      expect((await incident('BLR-02', 'billing_payment')).status).toBe('new');
    });
    it('authenticated users (any role) cannot call ingest_batch or reset_demo_data directly', async () => {
      for (const r of ROLES) { expect((await clients[r].rpc('ingest_batch', { p_job: {}, p_feedback: [], p_incidents: [] })).error, r).not.toBeNull(); expect((await clients[r].rpc('reset_demo_data')).error, r).not.toBeNull(); }
    });
  });

  describe('reads: dashboard and incident detail (all roles)', () => {
    it('dashboard metrics via the real loader equal ground truth from the service role, for every role', async () => {
      const total = (await svc.from('feedback').select('*', { count: 'exact', head: true })).count!;
      const { count: active } = await svc.from('incidents').select('*', { count: 'exact', head: true }).in('status', ['new', 'acknowledged', 'investigating', 'escalated']);
      for (const r of ROLES) {
        const d = await loadDashboard(clients[r], { range: '90d' });
        expect(d.metrics.feedbackProcessed, r).toBe(total); expect(d.metrics.activeIncidents, r).toBe(active); expect(d.metrics.emergingSignals, r).toBe(3);
        expect(d.metrics.criticalIncidents, r).toBeGreaterThanOrEqual(1); expect(d.metrics.avgLeadHours, r).toBeGreaterThan(24); expect(d.signals.length, r).toBe(3);
      }
      const s = await loadDashboard(clients.viewer, { range: '90d', region: 'South' }); expect(s.regions.map((x) => x.region)).toEqual(['South']);
    });
    it('incident detail joins return evidence, audit events, owner picker and notes/actions tables for every role', async () => {
      const inc = await incident('CHN-03', 'refrigeration');
      for (const r of ROLES) {
        const fb = await clients[r].from('incident_feedback').select('relation,feedback(original_text,channel,timestamp)').eq('incident_id', inc.id); expect(fb.error, r).toBeNull(); expect(fb.data!.length, r).toBeGreaterThanOrEqual(8);
        const ev = await clients[r].from('incident_events').select('event_type').eq('incident_id', inc.id); expect(ev.data!.map((e: any) => e.event_type), r).toEqual(expect.arrayContaining(['signal_detected', 'alert_generated']));
        const people = await clients[r].rpc('list_assignable_users'); expect(people.data.map((p: any) => p.name).sort(), r).toEqual(['Arjun Analyst', 'Asha Admin', 'Meera Manager', 'Priya Store-Ops', 'Sanjay Store-Ops']);
        expect((await clients[r].from('notes').select('id').eq('incident_id', inc.id)).error, r).toBeNull(); expect((await clients[r].from('actions').select('id').eq('incident_id', inc.id)).error, r).toBeNull();
      }
    });
  });

  describe('database-layer authorization matrix (RPC through supabase-js)', () => {
    for (const role of ROLES) {
      it(`${role}: ${WRITERS.includes(role) ? 'can' : 'cannot'} change status, assign, note and create/update actions`, async () => {
        const inc = await incident('PUN-02', 'ac_temperature'); const c = clients[role]; const ok = WRITERS.includes(role); const okMgr = MANAGERS.includes(role);
        const st = await c.rpc('set_incident_status', { p_incident: inc.id, p_status: TARGET_STATUS[role] });
        const as = await c.rpc('assign_incident', { p_incident: inc.id, p_assignee: ids.analyst });
        const nt = await c.rpc('add_incident_note', { p_incident: inc.id, p_content: `note by ${role} ${run}` });
        const ac = await c.rpc('create_incident_action', { p_incident: inc.id, p_title: `action by ${role} ${run}`, p_description: null, p_department: 'Store Operations', p_assignee: null, p_priority: 'low', p_due: null });
        for (const r of [st, nt]) expect(r.error === null, role).toBe(ok);
        for (const r of [as, ac]) expect(r.error === null, role).toBe(okMgr);
        if (ok) {
          const now = await incident('PUN-02', 'ac_temperature'); expect(now.status).toBe(TARGET_STATUS[role]); if (okMgr) expect(now.assigned_to).toBe(ids.analyst);
          if (okMgr) expect((await c.rpc('set_action_status', { p_action: ac.data.id, p_status: 'in_progress' })).error).toBeNull();
          const { data: ev } = await svc.from('incident_events').select('event_type,actor_id').eq('incident_id', inc.id).eq('actor_id', ids[role]); expect(ev!.map((e: any) => e.event_type)).toEqual(expect.arrayContaining(['status_changed', 'note_added', ...(okMgr ? ['action_started'] : [])]));
          const { data: note } = await svc.from('notes').select('user_id').eq('incident_id', inc.id).eq('content', `note by ${role} ${run}`).single(); expect(note!.user_id).toBe(ids[role]);
        } else {
          const { data: n } = await svc.from('notes').select('id').eq('content', `note by ${role} ${run}`); expect(n).toEqual([]);
          const { data: a } = await svc.from('actions').select('id').eq('title', `action by ${role} ${run}`); expect(a).toEqual([]);
        }
      });
    }
    it('viewer direct table writes are blocked; assignee must be a writer', async () => {
      const inc = await incident('AMD-01', 'refrigeration').catch(() => null); const target = inc ?? (await incident('BLR-02', 'billing_payment'));
      const u = await clients.viewer.from('incidents').update({ status: 'dismissed' }).eq('id', target.id).select(); expect(u.data ?? []).toEqual([]);
      expect((await incident('BLR-02', 'billing_payment')).status).toBe('new');
      expect((await clients.admin.rpc('assign_incident', { p_incident: target.id, p_assignee: ids.viewer })).error).not.toBeNull();
    });
  });

  describe('server-action layer (real action code; only cookie plumbing mocked)', () => {
    it('operations actions enforce authentication and role, and persist for writers', async () => {
      const { statusAction, assignAction, noteAction, createActionAction, actionStatusAction } = await import('@/app/ops-actions');
      const inc = await incident('BLR-02', 'billing_payment'); const base = { incidentId: inc.id };
      current = anon;
      for (const r of [await statusAction({}, fd({ ...base, status: 'resolved' })), await noteAction({}, fd({ ...base, content: 'anon' }))]) expect(r.error).toMatch(/not signed in/i);
      current = clients.viewer;
      for (const r of [await statusAction({}, fd({ ...base, status: 'resolved' })), await assignAction({}, fd({ ...base, assigneeId: ids.analyst })), await noteAction({}, fd({ ...base, content: 'viewer' })), await createActionAction({}, fd({ ...base, title: 't', department: 'HR', priority: 'low' }))]) expect(r.error).toMatch(/not permitted/i);
      expect((await incident('BLR-02', 'billing_payment')).status).toBe('new');
      current = clients.manager;
      expect(await statusAction({}, fd({ ...base, status: 'investigating' }))).toMatchObject({ ok: true });
      expect(await assignAction({}, fd({ ...base, assigneeId: ids.manager }))).toMatchObject({ ok: true });
      expect(await noteAction({}, fd({ ...base, content: `server note ${run}` }))).toMatchObject({ ok: true });
      expect(await createActionAction({}, fd({ ...base, title: `server action ${run}`, department: 'Digital', priority: 'high', assigneeId: ids.analyst, dueDate: '2026-12-31' }))).toMatchObject({ ok: true });
      const { data: a } = await svc.from('actions').select('id,assigned_to,due_date').eq('title', `server action ${run}`).single(); expect(a).toMatchObject({ assigned_to: ids.analyst, due_date: '2026-12-31' });
      expect(await actionStatusAction({}, fd({ ...base, actionId: a!.id, status: 'in_progress' }))).toMatchObject({ ok: true });
      expect(await actionStatusAction({}, fd({ ...base, actionId: a!.id, status: 'resolved' }))).toMatchObject({ error: expect.stringMatching(/verification/) });   // resolution only via verification
      expect(await statusAction({}, fd({ ...base, status: 'bogus' }))).toMatchObject({ error: expect.stringMatching(/status/) });
      const now = await incident('BLR-02', 'billing_payment'); expect(now).toMatchObject({ status: 'investigating', assigned_to: ids.manager });
    });
    const csv = (n: string) => `store_code,channel,text,timestamp,rating,external_id\nDEL-01,staff_note,"Lift stuck again ${run} ${n}",${new Date().toISOString()},,LT-${run}-${n}\n`;
    const file = (text: string) => fd({ file: new File([text], 'live.csv', { type: 'text/csv' }) });
    it('CSV import: viewer and anonymous are refused; writers preview then commit; re-commit is idempotent; bad files are refused', async () => {
      const { previewCsvAction, commitCsvAction } = await import('@/app/ops-actions');
      for (const who of [anon, clients.viewer]) { current = who; expect(await previewCsvAction(file(csv('a')))).toMatchObject({ ok: false }); expect(await commitCsvAction(file(csv('a')))).toMatchObject({ ok: false }); }
      expect((await svc.from('feedback').select('id').like('original_text', `%${run}%`)).data).toEqual([]);
      for (const r of ['analyst', 'manager', 'admin'] as const) {
        current = clients[r]; const text = csv(r);
        const p: any = await previewCsvAction(file(text)); expect(p).toMatchObject({ ok: true, willSave: 1, rejectedCount: 0 });
        const c: any = await commitCsvAction(file(text)); expect(c).toMatchObject({ ok: true, saved: 1 });
        const { data: job } = await svc.from('ingestion_jobs').select('created_by,records_saved,source').eq('id', c.jobId).single(); expect(job).toMatchObject({ created_by: ids[r], records_saved: 1, source: 'csv' });
        expect(await commitCsvAction(file(text))).toMatchObject({ ok: true, saved: 0 });
        expect(((await previewCsvAction(file(text))) as any).alreadyInDb).toBe(1);
      }
      expect((await svc.from('feedback').select('id').like('original_text', `%${run}%`)).data!.length).toBe(3);
      current = clients.analyst;
      expect(await previewCsvAction(file('a,b\n1,2'))).toMatchObject({ ok: false, errors: [expect.stringContaining('Missing required')] });
      const bad = await previewCsvAction(file(`store_code,channel,text,timestamp\nNOPE,fax,x,not-a-date\n`)) as any; expect(bad.rejected[0].reason).toMatch(/store_code|channel|timestamp/);
      expect(await commitCsvAction(fd({ file: new File(['x'], 'notes.txt') }))).toMatchObject({ ok: false });
      expect(await previewCsvAction(file(TEMPLATE_CSV))).toMatchObject({ ok: true, totalRows: 2 });
    });
  });

  describe('notifications', () => {
    it('broadcast notifications are readable; mark-read persists per user and is idempotent', async () => {
      const { markNotificationsRead } = await import('@/app/actions');
      const { data: all } = await clients.viewer.from('notifications').select('id,type'); expect(all!.length).toBeGreaterThanOrEqual(4);
      const ids2 = all!.slice(0, 2).map((n: any) => n.id); const body = () => { const f = new FormData(); ids2.forEach((i) => f.append('id', i)); return f; };
      current = clients.viewer; await markNotificationsRead(body()); await markNotificationsRead(body());
      const mine = await clients.viewer.from('notification_reads').select('notification_id'); expect(mine.data!.map((r: any) => r.notification_id).sort()).toEqual([...ids2].sort());
      expect((await clients.analyst.from('notification_reads').select('notification_id')).data).toEqual([]);                 // other users' read state is independent
      expect((await clients.viewer.from('notification_reads').insert({ notification_id: ids2[0], user_id: ids.analyst })).error).not.toBeNull();   // cannot mark-read as someone else
    });
  });

  describe('demo reset safety and determinism', () => {
    it('reset removes only demo rows, keeps imported data, and a reseed reproduces identical incidents', async () => {
      const keys = async () => ((await svc.from('incidents').select('dedupe_key').eq('is_demo', true)).data as any[]).map((r) => r.dedupe_key).sort();
      const before = await keys(); const real = (await svc.from('feedback').select('*', { count: 'exact', head: true }).eq('is_demo', false)).count!;
      expect(real).toBeGreaterThanOrEqual(3);
      const out = await resetDemo(svc);
      expect(out.incidents).toBeGreaterThan(0);
      expect((await svc.from('feedback').select('*', { count: 'exact', head: true }).eq('is_demo', false)).count).toBe(real);
      expect((await svc.from('feedback').select('*', { count: 'exact', head: true }).eq('is_demo', true)).count).toBe(0);
      await seedDemo(svc);
      expect(await keys()).toEqual(before);
      expect((await incident('BLR-02', 'billing_payment')).status).toBe('new');            // operator changes on demo incidents are cleared by reset
    });
  });
});
