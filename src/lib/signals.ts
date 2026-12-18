import type { SupabaseClient } from '@supabase/supabase-js';
import { CATEGORY_LABEL } from './category-labels';
import type { Category } from '@/engine';
import type { IncidentRow } from './dashboard';
import type { Filters } from './filters';
import { ACTIVE_STATUSES } from './filters';

/** Rule-based suggestions keyed by category. They are suggestions, not completed actions or AI output. */
export const RECOMMENDATION: Record<Category, string> = {
  billing_payment: 'Check POS terminals and payment-gateway connectivity at the store; move customers to a working lane and log the outage window.',
  checkout_queue: 'Open additional counters at peak hours and review the rota for the affected shifts.',
  staff_behavior: 'Have the store manager review the reports with the team and follow up with the affected customers.',
  product_availability: 'Confirm range and planogram compliance with Merchandising for the affected items.',
  stock_shortage: 'Review the replenishment and truck schedule for the affected lines; escalate to Supply Chain if repeated.',
  product_quality: 'Pull the affected batch from the shelf, record batch details and notify Supply Chain.',
  pricing_mismatch: 'Audit shelf tags against the price master for the affected items.',
  promotions: 'Verify the promotion is configured at POS and that shelf signage matches.',
  cleanliness: 'Run a housekeeping inspection and check the cleaning roster for the store.',
  facilities: 'Raise a facilities maintenance ticket and set an interim safety measure if needed.',
  ac_temperature: 'Dispatch an HVAC technician and monitor store temperature; consider customer communication if prolonged.',
  refrigeration: 'Check cold-chain equipment now and move stock to working units; quarantine anything above safe temperature.',
  delivery: 'Review rider allocation and delivery slots for the affected area.',
  app_website: 'Check app/website error logs and release history with the Digital team.',
  loyalty: 'Check the loyalty points sync for the affected transactions.',
  returns_refunds: 'Review refund processing queue and clarify the returns policy with the store.',
  security: 'Alert the store security lead immediately and review CCTV for the reported window.',
  other: 'Review the underlying feedback and classify manually.',
};
export const categoryLabel = (c: string) => CATEGORY_LABEL[c as Category] ?? c;

export function applySignalFilters(rows: IncidentRow[], f: Filters): IncidentRow[] {
  const q = f.q?.trim().toLowerCase();
  const out = rows.filter((r) => r.is_signal
    && (f.status === 'all' || (f.status === 'active' ? ACTIVE_STATUSES.includes(r.status) : r.status === f.status))
    && (!f.severity || r.severity === f.severity) && (!f.department || r.department === f.department) && (!f.category || r.category === f.category)
    && (!q || [r.title, r.store_name, r.store_code, r.region, categoryLabel(r.category), r.summary ?? ''].some((s) => s.toLowerCase().includes(q))));
  const key: Record<Filters['sort'], (r: IncidentRow) => number> = {
    detected: (r) => Date.parse(r.signal_detected_at ?? r.first_detected_at), anomaly: (r) => r.anomaly_score, priority: (r) => r.priority_score,
    lead: (r) => r.detection_lead_hours ?? -1, count: (r) => r.observed_count,
  };
  return out.sort((a, b) => key[f.sort](b) - key[f.sort](a));
}
export const PAGE_SIZE = 12;
export const paginate = <T,>(xs: T[], page: number) => ({ rows: xs.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), pages: Math.max(1, Math.ceil(xs.length / PAGE_SIZE)) });

export interface Evidence { incident_id: string; relation: string; original_text: string; channel: string; timestamp: string; language: string | null }
export async function loadEvidence(sb: SupabaseClient, ids: string[], perIncident = 3): Promise<Record<string, Evidence[]>> {
  if (!ids.length) return {};
  const { data, error } = await sb.from('incident_feedback').select('incident_id,relation,feedback(original_text,channel,timestamp,language)').in('incident_id', ids).neq('relation', 'duplicate');
  if (error) throw new Error(error.message);
  const out: Record<string, Evidence[]> = {};
  for (const r of (data ?? []) as any[]) {
    if (!r.feedback) continue;
    (out[r.incident_id] ??= []).push({ incident_id: r.incident_id, relation: r.relation, ...r.feedback });
  }
  for (const k of Object.keys(out)) out[k] = out[k].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(0, perIncident);
  return out;
}

export function applyIncidentFilters(rows: IncidentRow[], f: Filters) {
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r) => (f.status === 'all' || (f.status === 'active' ? ACTIVE_STATUSES.includes(r.status) : r.status === f.status))
    && (!f.severity || r.severity === f.severity) && (!f.department || r.department === f.department) && (!f.category || r.category === f.category)
    && (!q || [r.title, r.store_name, r.store_code, r.region, categoryLabel(r.category)].some((s) => s.toLowerCase().includes(q))))
    .sort((a, b) => b.priority_score - a.priority_score || b.last_observed_at.localeCompare(a.last_observed_at));
}
