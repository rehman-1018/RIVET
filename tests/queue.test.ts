import { describe, it, expect } from 'vitest';
import { generateDataset, applyDemoResolution, PLANTED } from '@/seed';
import { processFeedback } from '@/pipeline';
import { buildQueue, overdueByIncident, inView, isOverdue, parseView, VIEWS } from '@/lib/queue';
import { parseFilters } from '@/lib/filters';
import type { IncidentRow } from '@/lib/dashboard';

const END = Date.UTC(2026, 10, 20, 12);
const { stores, rows } = generateDataset(END);
const res = processFeedback(rows, stores); res.incidents = applyDemoResolution(res.incidents, END);
const sm = new Map(stores.map((s) => [s.store_code, s]));
const all: IncidentRow[] = res.incidents.map((c, i) => ({ id: `i${i}`, title: c.title, category: c.category, severity: c.severity, priority: c.priority, system_priority: c.system_priority, priority_reason: c.priority_reason, priority_overridden: false, verification_status: 'not_submitted', status: c.status, region: c.region, department: c.department, store_id: c.store_code, store_code: c.store_code, store_name: sm.get(c.store_code)!.store_name, first_detected_at: c.first_detected_at, last_observed_at: c.last_observed_at, observed_count: c.observed_count, baseline_count: c.baseline_count, anomaly_score: c.anomaly_score, corroboration_score: c.corroboration_score, is_signal: c.is_signal, signal_detected_at: c.signal_detected_at, detection_lead_hours: c.detection_lead_hours, priority_score: c.priority_score, resolved_at: c.resolved_at, assigned_to: null, summary: c.summary }));
const none = new Map<string, number>(); const F = (o: Record<string, string> = {}) => parseFilters(o);
const idOf = (store: string, cat: string) => all.find((i) => i.store_code === store && i.category === cat)!.id;

describe('Resolve queue views', () => {
  it('tab counts are real counts and partition the incidents by stored status (action view is a cross-cut)', () => {
    const q = buildQueue(all, none, F(), 'open');
    const open = all.filter((i) => ['new', 'acknowledged'].includes(i.status)).length;
    expect(q.tabs.open).toBe(open);
    expect(q.tabs.investigating).toBe(all.filter((i) => i.status === 'investigating').length);
    expect(q.tabs.resolved).toBe(all.filter((i) => ['resolved', 'dismissed'].includes(i.status)).length);
    expect(q.tabs.open + q.tabs.investigating + q.tabs.resolved).toBe(all.length);
    expect(q.rows.length).toBe(q.tabs.open);
  });
  it('action-required follows its stated rule: escalated, overdue action, or unowned high/critical', () => {
    const chn = all.find((i) => i.store_code === 'CHN-03')!;      // critical, unassigned
    const pun = { ...all.find((i) => i.store_code === 'PUN-02')!, priority: 'P3' as const, status: 'new', assigned_to: null };   // normal priority, unowned
    expect(inView(chn, 'action', none)).toBe(true);
    expect(inView(pun, 'action', none)).toBe(false);
    expect(inView({ ...pun, assigned_to: 'u' }, 'action', new Map([[pun.id, 1]]))).toBe(true);
    expect(inView({ ...pun, status: 'escalated', assigned_to: 'u' }, 'action', none)).toBe(true);
    expect(inView({ ...chn, status: 'resolved' }, 'action', none)).toBe(false);
    expect(inView({ ...chn, assigned_to: 'u' }, 'action', none)).toBe(false);
  });
  it('overdue = due before today and not resolved', () => {
    expect(isOverdue('2026-11-01', 'new', '2026-11-26')).toBe(true);
    expect(isOverdue('2026-11-01', 'resolved', '2026-11-26')).toBe(false);
    expect(isOverdue('2026-11-26', 'new', '2026-11-26')).toBe(false);
    expect(isOverdue(null, 'new', '2026-11-26')).toBe(false);
    const m = overdueByIncident([{ incident_id: 'a', due_date: '2026-11-01', status: 'new' }, { incident_id: 'a', due_date: '2026-11-02', status: 'in_progress' }, { incident_id: 'b', due_date: '2026-12-30', status: 'new' }, { incident_id: 'c', due_date: '2026-11-01', status: 'resolved' }], '2026-11-26');
    expect([...m]).toEqual([['a', 2]]);
  });
  it('filters, search and unassigned apply and change the counts', () => {
    const planted = PLANTED.map((p) => p.store_code);
    expect(buildQueue(all, none, F({ severity: 'critical' }), 'open').rows.every((r) => r.severity === 'critical')).toBe(true);
    expect(buildQueue(all, none, F({ q: 'chennai' }), 'open').rows.map((r) => r.store_code)).toContain('CHN-03');
    expect(buildQueue(all, none, F({ department: 'HR' }), 'open').rows.every((r) => r.department === 'HR')).toBe(true);
    expect(buildQueue(all, none, F({ category: 'refrigeration' }), 'open').rows.every((r) => r.category === 'refrigeration')).toBe(true);
    expect(buildQueue(all, none, F(), 'open', 'priority', true).rows.length).toBe(buildQueue(all, none, F(), 'open').rows.length);   // none assigned yet
    expect(buildQueue(all.map((r) => ({ ...r, assigned_to: 'u' })), none, F(), 'open', 'priority', true).rows.length).toBe(0);
    expect(planted.length).toBe(3);
  });
  it('sorts by priority, count and latest report', () => {
    const p = buildQueue(all, none, F(), 'open', 'priority').rows.map((r) => ['P1', 'P2', 'P3', 'P4'].indexOf(r.priority) * -1000 + r.priority_score);   // P1 first, then score
    expect(p).toEqual([...p].sort((a, b) => b - a));
    const c = buildQueue(all, none, F(), 'open', 'count').rows.map((r) => r.observed_count);
    expect(c).toEqual([...c].sort((a, b) => b - a));
    const d = buildQueue(all, none, F(), 'open', 'detected').rows.map((r) => r.last_observed_at);
    expect(d).toEqual([...d].sort().reverse());
  });
  it('date range limits only the resolved view; open work never ages out', () => {
    const tiny = { from: new Date(END), to: new Date(END + 1000) };
    expect(buildQueue(all, none, F(), 'resolved', 'priority', false, tiny).rows.length).toBe(0);
    expect(buildQueue(all, none, F(), 'open', 'priority', false, tiny).rows.length).toBe(buildQueue(all, none, F(), 'open').rows.length);
  });
  it('overdue actions pull an incident into Action required', () => {
    const pun = idOf('PUN-02', 'ac_temperature');
    const q = buildQueue(all.map((r) => (r.id === pun ? { ...r, assigned_to: 'u' } : r)), new Map([[pun, 2]]), F(), 'action');
    expect(q.rows.map((r) => r.id)).toContain(pun);
  });
  it('unknown view falls back to open', () => { expect(parseView('zzz')).toBe('open'); expect(VIEWS.map(parseView)).toEqual([...VIEWS]); });
});

import { boardColumns, BOARD_COLUMNS } from '@/lib/queue';
describe('kanban board columns', () => {
  const r = (id: string, o: any) => ({ id, title: id, category: 'refrigeration', severity: 'high', status: 'new', department: 'Ops', store_name: 'S', store_code: 'S', region: 'N', assigned_to: null, priority_score: 1, ...o }) as any;
  const rows = [r('a', { status: 'new', priority_score: 5 }), r('b', { status: 'new', priority_score: 9, assigned_to: 'u1' }), r('c', { status: 'escalated' }), r('d', { status: 'dismissed' }), r('e', { status: 'resolved', severity: 'low' })];
  const F: any = {};
  it('groups by status, sorts by priority, never shows dismissed, and honours filters', () => {
    const b = boardColumns(rows, F);
    expect(BOARD_COLUMNS.map((c) => b[c].length)).toEqual([2, 0, 0, 1, 1]); expect(b.new.map((x) => x.id)).toEqual(['b', 'a']);
    expect(Object.values(b).flat().some((x) => x.status === 'dismissed')).toBe(false);
    expect(boardColumns(rows, { severity: 'low' } as any).resolved.length).toBe(1); expect(boardColumns(rows, { severity: 'low' } as any).new.length).toBe(0);
    expect(boardColumns(rows, F, { mineId: 'u1' }).new.map((x) => x.id)).toEqual(['b']);
    expect(boardColumns(rows, F, { unassignedOnly: true }).new.map((x) => x.id)).toEqual(['a']);
  });
});
