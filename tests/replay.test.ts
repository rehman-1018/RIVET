import { describe, it, expect } from 'vitest';
import { replayAsOf, buildCircularTimeline, isIsoDay, shiftDay } from '@/lib/replay';
const i = (o: any) => ({
  id: o.id,
  title: 'T' + o.id,
  store_name: o.store ?? 'Store',
  store_code: o.code ?? 'S1',
  region: o.region ?? 'South',
  category: o.cat ?? 'refrigeration',
  department: o.dept ?? 'Store Operations',
  severity: o.sev ?? 'high',
  priority: o.pri ?? 'P2',
  status: o.st ?? 'investigating',
  observed_count: 5,
  first_detected_at: o.d,
  last_observed_at: o.rs ?? o.sd ?? o.d,
  is_signal: !!o.sig,
  signal_detected_at: o.sd ?? null,
  detection_lead_hours: o.lead ?? null,
  resolved_at: o.rs ?? null,
}) as any;
const data = [i({ id: '1', d: '2026-11-10T08:00:00Z', sig: 1, sd: '2026-11-11T08:00:00Z', lead: 30, rs: '2026-11-15T10:00:00Z' }), i({ id: '2', d: '2026-11-12T08:00:00Z' })];
describe('time lens', () => {
  it('only shows what was knowable on the chosen day, newest first', () => {
    const a = replayAsOf(data, '2026-11-11'); expect(a.events.map((e) => e.kind + e.incidentId)).toEqual(['signal1', 'detected1']);
    expect(a.summary).toMatchObject({ known: 1, open: 1, signals: 1, resolved: 0, avgLead: 30, leadSample: 1 });
    const b = replayAsOf(data, '2026-11-16'); expect(b.summary).toMatchObject({ known: 2, open: 1, resolved: 1 }); expect(b.events[0]).toMatchObject({ kind: 'resolved' });
    expect(replayAsOf(data, '2026-11-09').events).toEqual([]);
  });
  it('validates and shifts days', () => { expect([isIsoDay('2026-11-01'), isIsoDay('11/01/2026'), isIsoDay(undefined)]).toEqual([true, false, false]); expect(shiftDay('2026-11-30', 1)).toBe('2026-12-01'); });
  it('builds chronological circular orbital nodes, filters, and lifecycle connections cleanly', () => {
    const rich = [
      i({ id: 'inc-1', code: 'BLR-02', cat: 'billing_payment', sev: 'critical', pri: 'P1', d: '2026-11-10T08:00:00Z', sig: 1, sd: '2026-11-11T08:00:00Z', lead: 24, rs: '2026-11-15T10:00:00Z' }),
      i({ id: 'inc-2', code: 'CHN-03', cat: 'refrigeration', sev: 'medium', pri: 'P3', d: '2026-11-12T08:00:00Z' }),
    ];
    const all = buildCircularTimeline(rich, '2026-11-16', '2026-11-10');
    expect(all.nodes).toHaveLength(4);
    expect(all.nodes.map((n) => n.ring)).toEqual(['outer', 'mid', 'outer', 'inner']);
    expect(all.connections.some((c) => c.kind === 'lifecycle')).toBe(true);

    const blrOnly = buildCircularTimeline(rich, '2026-11-16', '2026-11-10', { storeCode: 'BLR-02', severity: 'critical' });
    expect(blrOnly.nodes).toHaveLength(3);
    expect(blrOnly.nodes.every((n) => n.storeCode === 'BLR-02')).toBe(true);

    const dayZoom = buildCircularTimeline(rich, '2026-11-15', '2026-11-10', { zoom: 'day' });
    expect(dayZoom.nodes.map((n) => n.kind)).toEqual(['resolved']);
  });
});
