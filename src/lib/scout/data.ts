import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAll, loadIncidents, type IncidentRow } from '@/lib/dashboard';
import type { Stage10Result } from '@/lib/closed-loop/config';
import {
  loadClosedLoopBatchSummaries,
  loadCrossStoreAdvisories,
  type CrossStoreAdvisoryRow,
  type StoredActionRecommendation,
  type StoredEffectiveness,
  type StoredRecurrenceLink,
} from '@/lib/closed-loop/repo';
import type { Plan } from './types';
import type { StoreInfo } from './plan';

/** Hard caps keep retrieval and context bounded. */
export const CAPS = { feedbackRows: 8000, evidenceIncidents: 60, excerptChars: 280 };
export interface FbRow { id: string; store_code: string; region: string; channel: string; category: string; severity: string; ts: string; text: string; language: string | null; duplicate: boolean }
export interface LinkRow { incident_id: string; relation: string; fb: Omit<FbRow, 'store_code' | 'region' | 'duplicate'> }
export interface EventRow { incident_id: string; event_type: string; description: string; at: string }
export interface ActionRow { id: string; incident_id: string | null; title: string; status: string; due_date: string | null; assigned_to: string | null; department: string }
export interface ClosedLoopScoutSlice {
  effectivenessByIncident: Record<string, StoredEffectiveness>;
  recurrencesByIncident: Record<string, StoredRecurrenceLink[]>;
  recommendationsByIncident: Record<string, StoredActionRecommendation[]>;
  advisories: CrossStoreAdvisoryRow[];
}
export interface ScoutData { now: string; stores: StoreInfo[]; scopeCodes: string[] | null; incidents: IncidentRow[]; feedback: FbRow[]; links: LinkRow[]; events: EventRow[]; actions: ActionRow[]; truncated: boolean; closedLoop?: Stage10Result<ClosedLoopScoutSlice> }

export async function loadScoutStores(sb: SupabaseClient): Promise<StoreInfo[]> {
  const { data, error } = await sb.from('stores').select('store_code,store_name,region,city').order('store_code');
  if (error) throw new Error(error.message);
  return (data ?? []) as StoreInfo[];
}
export const scopeCodesFor = (plan: Plan, stores: StoreInfo[]): string[] | null => {
  if (plan.storeCodes?.length) return plan.storeCodes;
  if (plan.region) return stores.filter((s) => s.region === plan.region).map((s) => s.store_code);
  return null;
};
const chunk = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const trunc = (s: string) => (s.length > CAPS.excerptChars ? s.slice(0, CAPS.excerptChars) + '…' : s);

/** All reads go through the caller's own session, so RLS decides what Scout can see. Nothing here accepts SQL from the model or the user. */
export async function fetchScoutData(sb: SupabaseClient, plan: Plan, stores: StoreInfo[], now = new Date()): Promise<ScoutData> {
  const scopeCodes = scopeCodesFor(plan, stores);
  const from = new Date(now.getTime() - 2 * plan.days * 864e5).toISOString();
  const allIncidents = await loadIncidents(sb, { region: plan.region }, now);
  const incidents = scopeCodes ? allIncidents.filter((i) => scopeCodes.includes(i.store_code)) : allIncidents;
  const fbRaw = await fetchAll<any>((a, b) => {
    let q = sb.from('feedback').select('id,original_text,channel,category,severity,timestamp,language,duplicate_of,stores!feedback_store_id_fkey!inner(store_code,region)').gte('timestamp', from).lte('timestamp', now.toISOString()).order('timestamp').range(a, b);
    if (scopeCodes) q = q.in('stores.store_code', scopeCodes);
    return q;
  }, CAPS.feedbackRows);
  const truncated = fbRaw.length >= CAPS.feedbackRows;
  const feedback: FbRow[] = fbRaw.map((r) => ({ id: r.id, store_code: r.stores.store_code, region: r.stores.region, channel: r.channel, category: r.category ?? 'other', severity: r.severity ?? 'low', ts: new Date(r.timestamp).toISOString(), text: trunc(r.original_text), language: r.language, duplicate: !!r.duplicate_of }));
  const top = [...incidents].sort((a, b) => b.priority_score - a.priority_score).slice(0, CAPS.evidenceIncidents).map((i) => i.id);
  const links: LinkRow[] = [], events: EventRow[] = [], actions: ActionRow[] = [];
  for (const ids of chunk(top, 40)) {
    const [l, e, a] = await Promise.all([
      sb.from('incident_feedback').select('incident_id,relation,feedback(id,original_text,channel,category,severity,timestamp,language)').in('incident_id', ids),
      sb.from('incident_events').select('incident_id,event_type,description,created_at').in('incident_id', ids),
      sb.from('actions').select('id,incident_id,title,status,due_date,assigned_to,department').in('incident_id', ids),
    ]);
    for (const r of [l, e, a]) if (r.error) throw new Error(r.error.message);
    for (const r of (l.data ?? []) as any[]) if (r.feedback) links.push({ incident_id: r.incident_id, relation: r.relation, fb: { id: r.feedback.id, channel: r.feedback.channel, category: r.feedback.category ?? 'other', severity: r.feedback.severity ?? 'low', ts: new Date(r.feedback.timestamp).toISOString(), text: trunc(r.feedback.original_text), language: r.feedback.language } });
    for (const r of (e.data ?? []) as any[]) events.push({ incident_id: r.incident_id, event_type: r.event_type, description: r.description, at: new Date(r.created_at).toISOString() });
    actions.push(...((a.data ?? []) as ActionRow[]));
  }
  const [clBatch, clAdvisories] = await Promise.all([
    loadClosedLoopBatchSummaries(sb, top),
    loadCrossStoreAdvisories(sb),
  ]);
  const closedLoop: Stage10Result<ClosedLoopScoutSlice> =
    clBatch.status !== 'ready'
      ? clBatch
      : clAdvisories.status !== 'ready'
        ? clAdvisories
        : {
            status: 'ready',
            data: {
              ...clBatch.data,
              advisories: clAdvisories.data,
            },
          };
  return { now: now.toISOString(), stores, scopeCodes, incidents, feedback, links, events, actions, truncated, closedLoop };
}
