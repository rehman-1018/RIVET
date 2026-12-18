import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Priority } from './priority';
import { ACTIVE_STATUSES, rangeBounds, type Filters } from './filters';

export interface IncidentRow {
  id: string; title: string; category: string; severity: 'low' | 'medium' | 'high' | 'critical'; status: string; region: string; department: string;
  store_id: string; store_code: string; store_name: string; first_detected_at: string; last_observed_at: string; observed_count: number;
  baseline_count: number; anomaly_score: number; corroboration_score: number; is_signal: boolean; signal_detected_at: string | null;
  detection_lead_hours: number | null; priority_score: number; resolved_at: string | null; assigned_to: string | null; summary: string | null;
  priority: Priority; system_priority: Priority; priority_reason: string | null; priority_overridden: boolean; verification_status: string;
}
export interface StoreLite { id?: string; company_id?: string | null; store_code: string; store_name: string; region: string; city?: string | null }
export interface DashboardInput { incidents: IncidentRow[]; feedback: { ts: string; region: string }[]; stores: StoreLite[]; from: Date; to: Date }

const SEV_RANK = { low: 0, medium: 1, high: 2, critical: 3 } as const;
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
const fastDay = (iso: string) =>
  iso.length >= 10 && iso.charCodeAt(4) === 45 && iso.charCodeAt(7) === 45 ? iso.slice(0, 10) : day(iso);
const isActive = (i: IncidentRow) => ACTIVE_STATUSES.includes(i.status);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export const REGION_RULE = 'Critical if any critical incident is active; Caution if any emerging signal or 3+ active incidents; otherwise Healthy.';

export interface TaskLite { id: string; incident_id: string | null; due_date: string | null; status: string }
export interface FeedbackAggregates {
  in_window_count: number;
  previous_count: number;
  min_ts: string | null;
  by_day: { day: string; count: number }[];
  by_region: { region: string; count: number }[];
}

export function computeDashboardFromAgg(inp: {
  incidents: IncidentRow[];
  feedbackAgg: FeedbackAggregates;
  stores: StoreLite[];
  from: Date;
  to: Date;
  tasks?: TaskLite[];
  today?: string;
}) {
  const { from, to, feedbackAgg } = inp;
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const prevFromMs = fromMs - (toMs - fromMs);

  const fb = new Map<string, number>();
  for (const d of feedbackAgg.by_day ?? []) {
    fb.set(d.day, Number(d.count) || 0);
  }
  const fbByRegion = new Map<string, number>();
  for (const r of feedbackAgg.by_region ?? []) {
    fbByRegion.set(r.region, Number(r.count) || 0);
  }
  const fbInWindowCount = Number(feedbackAgg.in_window_count) || 0;
  const prevFbCount = Number(feedbackAgg.previous_count) || 0;
  const minFbTs = feedbackAgg.min_ts ? Date.parse(feedbackAgg.min_ts) : Infinity;

  const scope = inp.incidents.filter((i) => Date.parse(i.first_detected_at) <= toMs && Date.parse(i.last_observed_at) >= fromMs);
  const active = scope.filter(isActive);
  const resolved = scope.filter((i) => i.status === 'resolved');
  const resTimes = resolved.filter((i) => i.resolved_at).map((i) => (Date.parse(i.resolved_at!) - Date.parse(i.first_detected_at)) / 36e5);
  const leads = scope.filter((i) => i.detection_lead_hours !== null).map((i) => i.detection_lead_hours as number);
  const signals = active.filter((i) => i.is_signal);

  const days: string[] = [];
  for (let t = Date.parse(day(from)); t <= Date.parse(day(to)); t += 864e5) days.push(new Date(t).toISOString().slice(0, 10));
  const inc = new Map<string, number>();
  scope.forEach((i) => {
    const dk = fastDay(i.first_detected_at);
    inc.set(dk, (inc.get(dk) ?? 0) + 1);
  });

  const count = <K extends string>(rows: IncidentRow[], key: (r: IncidentRow) => K) => { const m = new Map<K, number>(); rows.forEach((r) => m.set(key(r), (m.get(key(r)) ?? 0) + 1)); return m; };
  const sev = count(scope, (r) => r.severity);
  const dept = count(active, (r) => r.department);
  const storeCountByRegion = new Map<string, number>();
  for (const s of inp.stores) storeCountByRegion.set(s.region, (storeCountByRegion.get(s.region) ?? 0) + 1);
  const activeByRegion = new Map<string, { active: number; crit: number; sig: number }>();
  for (const i of active) {
    let entry = activeByRegion.get(i.region);
    if (!entry) activeByRegion.set(i.region, (entry = { active: 0, crit: 0, sig: 0 }));
    entry.active++;
    if (i.severity === 'critical') entry.crit++;
    if (i.is_signal) entry.sig++;
  }
  const regions = [...new Set([...inp.stores.map((s) => s.region), ...scope.map((s) => s.region)])].sort().map((region) => {
    const st = activeByRegion.get(region) ?? { active: 0, crit: 0, sig: 0 };
    return {
      region,
      stores: storeCountByRegion.get(region) ?? 0,
      feedback: fbByRegion.get(region) ?? 0,
      active: st.active,
      critical: st.crit,
      signals: st.sig,
      status: st.crit > 0 ? 'critical' : st.sig > 0 || st.active >= 3 ? 'caution' : 'healthy',
    } as const;
  });
  const byRecent = (a: IncidentRow, b: IncidentRow) => b.last_observed_at.localeCompare(a.last_observed_at);
  const today = inp.today ?? new Date().toISOString().slice(0, 10);
  const activeIds = new Set(active.map((i) => i.id));
  const overdueTasks = (inp.tasks ?? []).filter((t) => t.status !== 'resolved' && t.due_date && t.due_date < today && (!t.incident_id || activeIds.has(t.incident_id)));
  const rank = (p: string) => ['P1', 'P2', 'P3', 'P4'].indexOf(p);
  const attention = [...active].sort((a, b) => rank(a.priority) - rank(b.priority) || b.priority_score - a.priority_score || byRecent(a, b));
  const attentionStores = new Set(active.filter((i) => i.priority === 'P1' || i.priority === 'P2' || i.is_signal).map((i) => i.store_code));
  const priorityMix = (['P1', 'P2', 'P3', 'P4'] as const).map((name) => ({ name, value: active.filter((i) => i.priority === name).length }));
  const hotspots = [...count(active, (r) => r.store_name).entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value).slice(0, 6);
  const previousFeedback = !Number.isFinite(minFbTs) || minFbTs > prevFromMs + 36e5 * 36 ? null : prevFbCount;
  return {
    workflow: { p1: active.filter((i) => i.priority === 'P1').length, p2: active.filter((i) => i.priority === 'P2').length, overdueTasks: overdueTasks.length,
      awaitingVerification: active.filter((i) => i.verification_status === 'awaiting_verification').length, attentionStores: attentionStores.size, unassignedUrgent: active.filter((i) => (i.priority === 'P1' || i.priority === 'P2') && !i.assigned_to).length },
    dueByIncident: Object.fromEntries((inp.tasks ?? []).filter((t) => t.incident_id && t.due_date && t.status !== 'resolved').sort((a, b) => b.due_date!.localeCompare(a.due_date!)).map((t) => [t.incident_id!, t.due_date!])) as Record<string, string>,
    overdueIncidentIds: [...new Set(overdueTasks.map((t) => t.incident_id).filter(Boolean))] as string[],
    attention, priorityMix, hotspots, resolvedVsActive: [{ name: 'Active', value: active.length }, { name: 'Resolved', value: resolved.length }],
    metrics: {
      feedbackProcessed: fbInWindowCount, activeIncidents: active.length, criticalIncidents: active.filter((i) => i.severity === 'critical').length,
      emergingSignals: signals.length, affectedStores: new Set(active.map((i) => i.store_id)).size, resolvedIncidents: resolved.length,
      resolutionRate: resolved.length + active.length ? resolved.length / (resolved.length + active.length) : null,
      // Only comparable when data actually reaches back into the previous period; otherwise a half-empty period would fake a surge.
      previousFeedback,
      avgResolutionHours: avg(resTimes), resolutionSample: resTimes.length, avgLeadHours: avg(leads), leadSample: leads.length, leadPopulation: scope.filter((i) => i.is_signal).length,
    },
    network: (() => { const crit = new Set(active.filter((i) => i.severity === 'critical').map((i) => i.store_code)), any = new Set(active.map((i) => i.store_code)); const total = inp.stores.length; return { total, critical: crit.size, attention: [...any].filter((c) => !crit.has(c)).length, healthy: Math.max(0, total - any.size) }; })(),
    trend: days.map((d) => ({ date: d, feedback: fb.get(d) ?? 0, incidents: inc.get(d) ?? 0 })),
    severity: (['critical', 'high', 'medium', 'low'] as const).map((name) => ({ name, value: sev.get(name) ?? 0 })),
    departments: [...dept.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
    signals: [...signals].sort((a, b) => b.priority_score - a.priority_score || byRecent(a, b)).slice(0, 5),
    criticalFeed: active.filter((i) => i.severity === 'critical').sort(byRecent).slice(0, 6),
    regions,
  };
}

export function computeDashboard(inp: DashboardInput & { tasks?: TaskLite[]; today?: string }) {
  const { from, to } = inp;
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const prevFromMs = fromMs - (toMs - fromMs);

  const fb = new Map<string, number>();
  const fbByRegion = new Map<string, number>();
  let fbInWindowCount = 0;
  let minFbTs = Infinity;
  let prevFbCount = 0;

  for (let idx = 0; idx < inp.feedback.length; idx++) {
    const f = inp.feedback[idx];
    const t = Date.parse(f.ts);
    if (Number.isNaN(t)) continue;
    if (t < minFbTs) minFbTs = t;
    if (t >= prevFromMs && t < fromMs) prevFbCount++;
    if (t >= fromMs && t <= toMs) {
      fbInWindowCount++;
      const dk = fastDay(f.ts);
      fb.set(dk, (fb.get(dk) ?? 0) + 1);
      fbByRegion.set(f.region, (fbByRegion.get(f.region) ?? 0) + 1);
    }
  }

  return computeDashboardFromAgg({
    incidents: inp.incidents,
    stores: inp.stores,
    from,
    to,
    tasks: inp.tasks,
    today: inp.today,
    feedbackAgg: {
      in_window_count: fbInWindowCount,
      previous_count: prevFbCount,
      min_ts: minFbTs === Infinity ? null : new Date(minFbTs).toISOString(),
      by_day: [...fb.entries()].map(([dayKey, count]) => ({ day: dayKey, count })),
      by_region: [...fbByRegion.entries()].map(([region, count]) => ({ region, count })),
    },
  });
}
export type Dashboard = ReturnType<typeof computeDashboard>;
export { SEV_RANK };

// ---------- Supabase data access (RLS applies: runs with the signed-in user's session) ----------
export const INCIDENT_SELECT = 'id,title,category,severity,priority,system_priority,priority_reason,priority_overridden,verification_status,status,region,department,store_id,first_detected_at,last_observed_at,observed_count,baseline_count,anomaly_score,corroboration_score,is_signal,signal_detected_at,detection_lead_hours,priority_score,resolved_at,assigned_to,summary,stores!inner(store_code,store_name)';

/** PostgREST caps responses at 1000 rows, so page through results. */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, cap = 20000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
export const mapIncident = (r: any): IncidentRow => ({
  ...r, store_code: r.stores.store_code, store_name: r.stores.store_name, observed_count: Number(r.observed_count), baseline_count: Number(r.baseline_count),
  anomaly_score: Number(r.anomaly_score), corroboration_score: Number(r.corroboration_score), priority_score: Number(r.priority_score),
  detection_lead_hours: r.detection_lead_hours === null ? null : Number(r.detection_lead_hours),
});

const loadIncidentsCached = cache(async function loadIncidentsCached(
  sb: SupabaseClient,
  region: string,
  store: string,
  range: string,
  nowMs: number,
  onlySignals: boolean,
): Promise<IncidentRow[]> {
  const bounds = range ? rangeBounds(range as Filters['range'], new Date(nowMs)) : null;
  const rows = await fetchAll<any>((a, b) => {
    let q = sb.from('incidents').select(INCIDENT_SELECT).order('last_observed_at', { ascending: false }).range(a, b);
    if (bounds) q = q.lte('first_detected_at', bounds.to.toISOString()).gte('last_observed_at', bounds.from.toISOString());
    if (region) q = q.eq('region', region);
    if (store) q = q.eq('stores.store_code', store);
    if (onlySignals) q = q.eq('is_signal', true);
    return q;
  }, 2500);
  return rows.map(mapIncident);
});

/** `range` omitted = no date bounds (used by the Resolve queue, where open work must not age out of view). */
export async function loadIncidents(
  sb: SupabaseClient,
  f: Pick<Filters, 'region' | 'store'> & { range?: Filters['range'] },
  now?: Date,
  onlySignals = false,
): Promise<IncidentRow[]> {
  const nowMs = now ? now.getTime() : Math.floor(Date.now() / 60_000) * 60_000;
  return loadIncidentsCached(sb, f.region ?? '', f.store ?? '', f.range ?? '', nowMs, onlySignals);
}
export const loadStores = cache(async function loadStores(sb: SupabaseClient): Promise<StoreLite[]> {
  const { data, error } = await sb.from('stores').select('id,company_id,store_code,store_name,region,city').order('store_code');
  if (!error) return (data ?? []) as StoreLite[];
  if (/column .* does not exist|schema cache|42703/i.test(error.message ?? '')) {
    const legacy = await sb.from('stores').select('id,store_code,store_name,region').order('store_code');
    if (legacy.error) throw new Error(legacy.error.message);
    return (legacy.data ?? []) as StoreLite[];
  }
  throw new Error(error.message);
});
async function loadFeedbackAggregates(
  sb: SupabaseClient,
  f: Pick<Filters, 'region' | 'store'>,
  prevFrom: Date,
  from: Date,
  to: Date,
): Promise<FeedbackAggregates | null> {
  if (typeof (sb as { rpc?: unknown }).rpc !== 'function') return null;
  try {
    const { data, error } = await sb.rpc('get_dashboard_feedback_aggregates', {
      p_prev_from: prevFrom.toISOString(),
      p_from: from.toISOString(),
      p_to: to.toISOString(),
      p_region: f.region ?? null,
      p_store_code: f.store ?? null,
    });
    if (error || !data || typeof data !== 'object') return null;
    return data as FeedbackAggregates;
  } catch {
    return null;
  }
}

export const loadDashboard = cache(async function loadDashboard(
  sb: SupabaseClient,
  f: Pick<Filters, 'region' | 'store' | 'range'>,
  now?: Date,
) {
  const effNow = now ?? new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const { from, to } = rangeBounds(f.range, effNow);
  const prevFrom = new Date(from.getTime() - (to.getTime() - from.getTime()));   // one preceding period, for a real comparison
  const [incidents, stores, taskRows, rpcAgg] = await Promise.all([
    loadIncidents(sb, f, effNow),
    loadStores(sb),
    fetchAll<any>((a, b) => sb.from('actions').select('id,incident_id,due_date,status').neq('status', 'resolved').range(a, b)),
    loadFeedbackAggregates(sb, f, prevFrom, from, to),
  ]);
  const scopedStores = stores.filter((s) => (!f.region || s.region === f.region) && (!f.store || s.store_code === f.store));
  if (rpcAgg) {
    return computeDashboardFromAgg({ incidents, stores: scopedStores, feedbackAgg: rpcAgg, from, to, tasks: taskRows as TaskLite[] });
  }
  const fbRows = await fetchAll<any>((a, b) => {
    let q = sb.from('feedback').select('timestamp,stores!feedback_store_id_fkey!inner(store_code,region)').gte('timestamp', prevFrom.toISOString()).lte('timestamp', to.toISOString()).order('timestamp').range(a, b);
    if (f.region) q = q.eq('stores.region', f.region);
    if (f.store) q = q.eq('stores.store_code', f.store);
    return q;
  });
  return computeDashboard({ incidents, stores: scopedStores, feedback: fbRows.map((r) => ({ ts: r.timestamp, region: r.stores.region })), from, to, tasks: taskRows as TaskLite[] });
});
