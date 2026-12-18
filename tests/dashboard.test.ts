import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { generateDataset, applyDemoResolution, PLANTED } from '@/seed';
import { processFeedback, toBatchPayload } from '@/pipeline';
import { computeDashboard, loadDashboard, loadIncidents, fetchAll, type IncidentRow } from '@/lib/dashboard';
import { applySignalFilters, applyIncidentFilters, paginate, PAGE_SIZE } from '@/lib/signals';
import { parseFilters } from '@/lib/filters';

const END = Date.UTC(2026, 10, 20, 12), NOW = new Date(END + 864e5 * 0.5);
const { stores, rows } = generateDataset(END);
const res = processFeedback(rows, stores);
res.incidents = applyDemoResolution(res.incidents, END);
const sm = new Map(stores.map((s) => [s.store_code, s]));
const toRow = (c: (typeof res.incidents)[number], i: number): IncidentRow => ({
  id: `i${i}`, title: c.title, category: c.category, severity: c.severity, priority: c.priority, system_priority: c.system_priority, priority_reason: c.priority_reason, priority_overridden: false, verification_status: 'not_submitted', status: c.status, region: c.region, department: c.department, store_id: c.store_code,
  store_code: c.store_code, store_name: sm.get(c.store_code)!.store_name, first_detected_at: c.first_detected_at, last_observed_at: c.last_observed_at,
  observed_count: c.observed_count, baseline_count: c.baseline_count, anomaly_score: c.anomaly_score, corroboration_score: c.corroboration_score, is_signal: c.is_signal,
  signal_detected_at: c.signal_detected_at, detection_lead_hours: c.detection_lead_hours, priority_score: c.priority_score, resolved_at: c.resolved_at, assigned_to: null, summary: c.summary,
});
const incidents = res.incidents.map(toRow);
const feedback = res.items.map((i) => ({ ts: i.ts, region: i.region }));
const storeLite = stores.map(({ store_code, store_name, region }) => ({ store_code, store_name, region }));
const range = (days: number) => ({ from: new Date(NOW.getTime() - days * 864e5), to: NOW });
const dash = (days: number, inc = incidents, fb = feedback, st = storeLite) => computeDashboard({ incidents: inc, feedback: fb, stores: st, ...range(days) });

describe('dashboard metrics from real pipeline output', () => {
  const d = dash(90);
  it('feedback processed equals persisted feedback in range', () => expect(d.metrics.feedbackProcessed).toBe(feedback.length));
  it('active/critical/signals/resolved are independently recomputable', () => {
    const act = incidents.filter((i) => ['new', 'acknowledged', 'investigating', 'escalated'].includes(i.status));
    expect(d.metrics.activeIncidents).toBe(act.length);
    expect(d.metrics.criticalIncidents).toBe(act.filter((i) => i.severity === 'critical').length);
    expect(d.metrics.emergingSignals).toBe(act.filter((i) => i.is_signal).length);
    expect(d.metrics.resolvedIncidents).toBe(incidents.filter((i) => i.status === 'resolved').length);
    expect(d.metrics.affectedStores).toBe(new Set(act.map((i) => i.store_code)).size);
    expect(d.metrics.avgResolutionHours).toBeCloseTo(20 * 0 + (incidents.filter((i) => i.resolved_at).reduce((s, i) => s + (Date.parse(i.resolved_at!) - Date.parse(i.first_detected_at)) / 36e5, 0) / incidents.filter((i) => i.resolved_at).length), 5);
  });
  it('planted signals appear in the emerging-signals panel', () => {
    const keys = d.signals.map((s) => `${s.store_code}|${s.category}`);
    for (const p of PLANTED) expect(keys).toContain(`${p.store_code}|${p.category}`);
  });
  it('detection lead time is averaged from measured per-incident values', () => {
    const leads = incidents.filter((i) => i.detection_lead_hours !== null).map((i) => i.detection_lead_hours!);
    expect(d.metrics.leadSample).toBe(leads.length);
    expect(d.metrics.avgLeadHours).toBeCloseTo(leads.reduce((a, b) => a + b, 0) / leads.length, 6);
    expect(d.metrics.avgLeadHours!).toBeGreaterThan(24);
  });
  it('trend sums match totals and severity covers all incidents', () => {
    expect(d.trend.reduce((s, t) => s + t.feedback, 0)).toBe(d.metrics.feedbackProcessed);
    expect(d.severity.reduce((s, x) => s + x.value, 0)).toBeGreaterThan(0);
  });
  it('filters change the numbers: shorter range and region subset', () => {
    expect(dash(7).metrics.feedbackProcessed).toBeLessThan(d.metrics.feedbackProcessed);
    const south = dash(90, incidents.filter((i) => i.region === 'South'), feedback.filter((f) => f.region === 'South'), storeLite.filter((s) => s.region === 'South'));
    expect(south.metrics.feedbackProcessed).toBeLessThan(d.metrics.feedbackProcessed);
    expect(south.regions.map((r) => r.region)).toEqual(['South']);
    expect(south.signals.every((s) => s.region === 'South')).toBe(true);
  });
  it('regional status follows the stated rule', () => {
    const south = d.regions.find((r) => r.region === 'South')!;
    expect(south.critical).toBeGreaterThan(0); expect(south.status).toBe('critical'); // CHN-03 refrigeration is critical
    for (const r of d.regions) if (r.critical === 0 && r.signals === 0 && r.active < 3) expect(r.status).toBe('healthy');
  });
  it('empty data yields zeros and no NaN', () => {
    const e = dash(30, [], [], []);
    expect(e.metrics).toMatchObject({ feedbackProcessed: 0, activeIncidents: 0, avgResolutionHours: null, avgLeadHours: null });
  });
});

describe('signal watch filtering', () => {
  const f = (o: Record<string, string>) => parseFilters(o);
  it('only signals; severity/department/search/sort apply', () => {
    const all = applySignalFilters(incidents, f({ status: 'all' }));
    expect(all.every((i) => i.is_signal)).toBe(true);
    expect(applySignalFilters(incidents, f({ status: 'all', severity: 'critical' })).every((i) => i.severity === 'critical')).toBe(true);
    expect(applySignalFilters(incidents, f({ q: 'chennai' }))[0].store_code).toBe('CHN-03');
    const byAnomaly = applySignalFilters(incidents, f({ status: 'all', sort: 'anomaly' }));
    expect(byAnomaly.map((i) => i.anomaly_score)).toEqual([...byAnomaly.map((i) => i.anomaly_score)].sort((a, b) => b - a));
  });
  it('active status hides resolved organic bursts', () => {
    expect(applySignalFilters(incidents, f({})).map((i) => i.store_code).sort()).toEqual(PLANTED.map((p) => p.store_code).sort());
  });
  it('incident list filter and pagination', () => {
    expect(applyIncidentFilters(incidents, f({ status: 'all' })).length).toBe(incidents.length);
    const p = paginate(Array.from({ length: PAGE_SIZE * 2 + 1 }, (_, i) => i), 3);
    expect(p.pages).toBe(3); expect(p.rows).toEqual([PAGE_SIZE * 2]);
  });
});

describe('Supabase query construction (stubbed client)', () => {
  function stub(tables: Record<string, any[]>) {
    const calls: { table: string; op: string; args: any[] }[] = [];
    const client: any = { from(table: string) {
      const b: any = new Proxy({}, { get(_t, op: string) {
        if (op === 'then') return (res: any) => res({ data: tables[table] ?? [], error: null });
        return (...args: any[]) => { calls.push({ table, op, args }); return b; };
      } });
      return b;
    } };
    return { client, calls };
  }
  it('pushes region/store/range filters into the queries', async () => {
    const { client, calls } = stub({ incidents: [], feedback: [], stores: [] });
    await loadDashboard(client, { region: 'South', store: 'CHN-03', range: '7d' }, NOW);
    const eq = calls.filter((c) => c.op === 'eq').map((c) => `${c.table}.${c.args[0]}=${c.args[1]}`);
    expect(eq).toEqual(expect.arrayContaining(['incidents.region=South', 'incidents.stores.store_code=CHN-03', 'feedback.stores.region=South', 'feedback.stores.store_code=CHN-03']));
    expect(calls.some((c) => c.table === 'feedback' && c.op === 'gte' && c.args[0] === 'timestamp')).toBe(true);
  });
  it('signals query adds is_signal filter', async () => {
    const { client, calls } = stub({ incidents: [] });
    await loadIncidents(client, { range: '30d' }, NOW, true);
    expect(calls.some((c) => c.op === 'eq' && c.args[0] === 'is_signal' && c.args[1] === true)).toBe(true);
  });
  it('pages past the 1000-row PostgREST cap', async () => {
    let n = 0;
    const out = await fetchAll<number>(async (a) => { n++; return { data: Array.from({ length: a < 2000 ? 1000 : 5 }, (_, i) => a + i), error: null }; });
    expect(out.length).toBe(2005); expect(n).toBe(3);
  });
  it('surfaces database errors instead of swallowing them', async () => {
    await expect(fetchAll(async () => ({ data: null, error: { message: 'permission denied' } }))).rejects.toThrow('permission denied');
  });
});

describe('dashboard over the real SQL schema (PGlite)', () => {
  it('rows read back from Postgres produce identical metrics', async () => {
    const db = new PGlite();
    await db.exec(`create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;`);
    await db.exec(readFileSync('supabase/migrations/20261125000001_rivet_schema.sql', 'utf8'));
    for (const s of stores) await db.query('insert into stores(store_code,store_name,region,city,is_demo) values ($1,$2,$3,$4,true)', [s.store_code, s.store_name, s.region, s.city]);
    const p = toBatchPayload(res, { file_name: 't', source: 'demo', is_demo: true });
    await db.query('select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb)', [JSON.stringify(p.job), JSON.stringify(p.feedback), JSON.stringify(p.incidents)]);
    const inc = await db.query(`select i.id,i.title,i.category::text,i.severity::text,i.status::text,i.region,i.department::text,i.store_id::text,s.store_code,s.store_name,
      i.first_detected_at,i.last_observed_at,i.observed_count,i.baseline_count::float8,i.anomaly_score::float8,i.corroboration_score::float8,i.is_signal,i.signal_detected_at,
      i.detection_lead_hours::float8,i.priority_score,i.resolved_at,i.assigned_to,i.summary from incidents i join stores s on s.id=i.store_id`);
    const iso = (v: any) => (v ? new Date(v).toISOString() : null);
    const dbInc: IncidentRow[] = (inc.rows as any[]).map((r) => ({ ...r, first_detected_at: iso(r.first_detected_at)!, last_observed_at: iso(r.last_observed_at)!, signal_detected_at: iso(r.signal_detected_at), resolved_at: iso(r.resolved_at) }));
    const fb = await db.query(`select f."timestamp", s.region from feedback f join stores s on s.id=f.store_id`);
    const dbFb = (fb.rows as any[]).map((r) => ({ ts: iso(r.timestamp)!, region: r.region }));
    const a = computeDashboard({ incidents: dbInc, feedback: dbFb, stores: storeLite, ...range(90) });
    const b = dash(90);
    expect(a.metrics).toEqual(b.metrics);
    expect(a.signals.map((s) => s.title)).toEqual(b.signals.map((s) => s.title));
    expect(a.regions).toEqual(b.regions);
  }, 60000);
});

describe('command center additions', () => {
  const to = new Date('2026-12-01T00:00:00Z'), from = new Date('2026-11-01T00:00:00Z');   // 30-day window; previous = Oct 2 .. Nov 1
  const mk = (id: string, o: any) => ({ id, title: id, category: 'refrigeration', severity: 'high', status: 'new', region: 'N', department: 'Ops', store_id: o.s, store_code: o.s, store_name: o.s, first_detected_at: '2026-11-10T00:00:00Z', last_observed_at: '2026-11-12T00:00:00Z', observed_count: 3, baseline_count: 0.5, anomaly_score: 4, corroboration_score: 1, is_signal: false, signal_detected_at: null, detection_lead_hours: null, priority_score: 1, resolved_at: null, assigned_to: null, summary: null, ...o }) as any;
  const incs = [mk('a', { s: 'S1', severity: 'critical' }), mk('b', { s: 'S2' }), mk('c', { s: 'S3', status: 'resolved', resolved_at: '2026-11-11T00:00:00Z' })];
  const stores = ['S1', 'S2', 'S3', 'S4'].map((c) => ({ store_code: c, store_name: c, region: 'N' }));
  it('computes resolution rate and a store-level network health breakdown', () => {
    const d = computeDashboard({ incidents: incs, feedback: [], stores, from, to });
    expect(d.metrics.resolutionRate).toBeCloseTo(1 / 3, 5);
    expect(d.network).toEqual({ total: 4, critical: 1, attention: 1, healthy: 2 });
    expect(computeDashboard({ incidents: [], feedback: [], stores, from, to }).metrics.resolutionRate).toBeNull();
  });
  it('only reports a previous-period feedback count when data reaches back into that period', () => {
    const fb = (d: string) => ({ ts: d, region: 'N' });
    const covered = computeDashboard({ incidents: [], stores, from, to, feedback: [fb('2026-10-03T00:00:00Z'), fb('2026-10-20T00:00:00Z'), fb('2026-11-05T00:00:00Z')] });
    expect(covered.metrics.previousFeedback).toBe(2); expect(covered.metrics.feedbackProcessed).toBe(1);
    const notCovered = computeDashboard({ incidents: [], stores, from, to, feedback: [fb('2026-10-25T00:00:00Z'), fb('2026-11-05T00:00:00Z')] });
    expect(notCovered.metrics.previousFeedback).toBeNull();   // data starts mid-period: a comparison would be misleading
  });
});
