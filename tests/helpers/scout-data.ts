import { generateDataset, applyDemoResolution } from '@/seed';
import { processFeedback } from '@/pipeline';
import type { ScoutData, FbRow, LinkRow, EventRow } from '@/lib/scout/data';
import type { IncidentRow } from '@/lib/dashboard';
import { END } from './pg';

/** ScoutData built from the REAL pipeline output over the seeded dataset (same data the app persists). */
export function scoutDataFromSeed(extraRows: { store_code: string; channel: string; text: string; timestamp: string }[] = [], end: number = END): ScoutData & { by: Map<string, string> } {
  const { stores, rows } = generateDataset(end);
  const res = processFeedback([...rows, ...extraRows], stores); res.incidents = applyDemoResolution(res.incidents, end);
  const sm = new Map(stores.map((s) => [s.store_code, s]));
  const fb: FbRow[] = res.items.map((i) => ({ id: i.content_hash, store_code: i.store_code, region: i.region, channel: i.channel, category: i.category, severity: i.severity, ts: i.ts, text: i.original_text, language: i.language, duplicate: !!i.duplicate_hash }));
  const byHash = new Map(fb.map((f) => [f.id, f]));
  const incidents: IncidentRow[] = res.incidents.map((c, n) => ({ id: `inc-${n}`, title: c.title, category: c.category, severity: c.severity, priority: c.priority, system_priority: c.system_priority, priority_reason: c.priority_reason, priority_overridden: false, verification_status: 'not_submitted', status: c.status, region: c.region, department: c.department, store_id: c.store_code, store_code: c.store_code, store_name: sm.get(c.store_code)!.store_name, first_detected_at: c.first_detected_at, last_observed_at: c.last_observed_at, observed_count: c.observed_count, baseline_count: c.baseline_count, anomaly_score: c.anomaly_score, corroboration_score: c.corroboration_score, is_signal: c.is_signal, signal_detected_at: c.signal_detected_at, detection_lead_hours: c.detection_lead_hours, priority_score: c.priority_score, resolved_at: c.resolved_at, assigned_to: null, summary: c.summary }));
  const links: LinkRow[] = res.incidents.flatMap((c, n) => c.feedback.map((f) => { const r = byHash.get(f.hash)!; return { incident_id: `inc-${n}`, relation: f.relation, fb: { id: r.id, channel: r.channel, category: r.category, severity: r.severity, ts: r.ts, text: r.text, language: r.language } }; }));
  const events: EventRow[] = res.incidents.flatMap((c, n) => [{ incident_id: `inc-${n}`, event_type: 'feedback_received', description: 'First report received', at: c.first_detected_at }, ...(c.is_signal ? [{ incident_id: `inc-${n}`, event_type: 'signal_detected', description: 'Store baseline exceeded', at: c.signal_detected_at! }] : [])]);
  return { now: new Date(end + 0.5 * 864e5).toISOString(), stores: stores.map((s) => ({ store_code: s.store_code, store_name: s.store_name, region: s.region, city: s.city })), scopeCodes: null, incidents, feedback: fb, links, events, actions: [], truncated: false, by: new Map() };
}
