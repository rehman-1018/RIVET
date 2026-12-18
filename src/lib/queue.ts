import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVE_STATUSES, type Filters } from './filters';
import type { IncidentRow } from './dashboard';

export const VIEWS = ['open', 'investigating', 'action', 'resolved'] as const;
export type View = (typeof VIEWS)[number];
export const VIEW_LABEL: Record<View, string> = { open: 'Open', investigating: 'Investigating', action: 'Action required', resolved: 'Resolved / dismissed' };
export const VIEW_RULE: Record<View, string> = {
  open: 'Status new or acknowledged.', investigating: 'Status investigating.',
  action: 'Active incidents that are escalated, have an overdue action, or are P1/P2 priority with no owner.', resolved: 'Status resolved or dismissed.',
};
export const parseView = (v: string | undefined): View => ((VIEWS as readonly string[]).includes(v ?? '') ? (v as View) : 'open');
export const isOverdue = (due: string | null, status: string, today: string) => !!due && status !== 'resolved' && due < today;

export function overdueByIncident(actions: { incident_id: string | null; due_date: string | null; status: string }[], today: string) {
  const m = new Map<string, number>();
  for (const a of actions) if (a.incident_id && isOverdue(a.due_date, a.status, today)) m.set(a.incident_id, (m.get(a.incident_id) ?? 0) + 1);
  return m;
}
export function inView(i: IncidentRow, view: View, overdue: Map<string, number>): boolean {
  const active = ACTIVE_STATUSES.includes(i.status);
  switch (view) {
    case 'open': return i.status === 'new' || i.status === 'acknowledged';
    case 'investigating': return i.status === 'investigating';
    case 'action': return active && (i.status === 'escalated' || (overdue.get(i.id) ?? 0) > 0 || (!i.assigned_to && (i.priority === 'P1' || i.priority === 'P2')));
    case 'resolved': return i.status === 'resolved' || i.status === 'dismissed';
  }
}
export type QueueSort = 'priority' | 'detected' | 'count' | 'anomaly';
const SORT: Record<QueueSort, (r: IncidentRow) => number> = { priority: (r) => (4 - ['P1', 'P2', 'P3', 'P4'].indexOf(r.priority)) * 1000 + r.priority_score, detected: (r) => Date.parse(r.last_observed_at), count: (r) => r.observed_count, anomaly: (r) => r.anomaly_score };
export const QUEUE_SORTS = [{ value: 'priority', label: 'Priority' }, { value: 'detected', label: 'Latest report' }, { value: 'count', label: 'Report count' }, { value: 'anomaly', label: 'Anomaly score' }];

/** Filters (except status) apply first; tab counts are real counts of those filtered rows, so they always match the list. */
export function buildQueue(rows: IncidentRow[], overdue: Map<string, number>, f: Pick<Filters, 'severity' | 'department' | 'category' | 'q'>, view: View, sort: QueueSort = 'priority', unassignedOnly = false, range?: { from: Date; to: Date }) {
  const q = f.q?.trim().toLowerCase();
  const base = rows.filter((r) => (!f.severity || r.severity === f.severity) && (!f.department || r.department === f.department) && (!f.category || r.category === f.category)
    && (!unassignedOnly || !r.assigned_to) && (!q || [r.title, r.store_name, r.store_code, r.region, r.category].some((s) => s.toLowerCase().includes(q)))
    && (view !== 'resolved' || !range || (Date.parse(r.last_observed_at) >= range.from.getTime() && Date.parse(r.first_detected_at) <= range.to.getTime())));
  const tabs = Object.fromEntries(VIEWS.map((v) => [v, base.filter((r) => inView(r, v, overdue)).length])) as Record<View, number>;
  return { tabs, rows: base.filter((r) => inView(r, view, overdue)).sort((a, b) => SORT[sort](b) - SORT[sort](a) || a.id.localeCompare(b.id)) };
}

export const loadOpenActions = cache(async function loadOpenActions(sb: SupabaseClient) {
  const { data, error } = await sb.from('actions').select('incident_id,due_date,status').neq('status', 'resolved').not('due_date', 'is', null).limit(10000);
  if (error) throw new Error(error.message);
  return (data ?? []) as { incident_id: string | null; due_date: string | null; status: string }[];
});

export const BOARD_COLUMNS = ['new', 'acknowledged', 'investigating', 'escalated', 'resolved'] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
export const BOARD_LABEL: Record<BoardColumn, string> = { new: 'New', acknowledged: 'Acknowledged', investigating: 'In progress', escalated: 'Escalated', resolved: 'Resolved' };
/** Kanban columns by incident status, using the same filters as the queue (dismissed incidents are not shown). */
export function boardColumns(rows: IncidentRow[], f: Pick<Filters, 'severity' | 'department' | 'category' | 'q'>, opts: { unassignedOnly?: boolean; mineId?: string } = {}) {
  const q = f.q?.trim().toLowerCase();
  const base = rows.filter((r) => (!f.severity || r.severity === f.severity) && (!f.department || r.department === f.department) && (!f.category || r.category === f.category)
    && (!opts.unassignedOnly || !r.assigned_to) && (!opts.mineId || r.assigned_to === opts.mineId) && (!q || [r.title, r.store_name, r.store_code, r.region, r.category].some((s) => s.toLowerCase().includes(q))));
  return Object.fromEntries(BOARD_COLUMNS.map((c) => [c, base.filter((r) => r.status === c).sort((a, b) => b.priority_score - a.priority_score || a.id.localeCompare(b.id))])) as Record<BoardColumn, IncidentRow[]>;
}
