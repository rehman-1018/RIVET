import { describe, it, expect } from 'vitest';
import { computeRadar, band } from '@/lib/radar';
const inc = (o: any) => ({ id: o.id, store_code: o.s, status: o.status ?? 'new', severity: o.sev, is_signal: !!o.sig, title: 't' + o.id, priority_score: o.p ?? 0 }) as any;
const stores = [{ store_code: 'A', store_name: 'A', region: 'N' }, { store_code: 'B', store_name: 'B', region: 'N' }, { store_code: 'C', store_name: 'C', region: 'S' }];
describe('store radar', () => {
  it('applies the documented penalties, floors at 0, ignores resolved incidents, and sorts worst first', () => {
    const r = computeRadar(stores, [inc({ id: '1', s: 'A', sev: 'critical', sig: true }), inc({ id: '2', s: 'A', sev: 'high' }), inc({ id: '3', s: 'B', sev: 'low', status: 'resolved' }),
      ...[1, 2, 3, 4].map((n) => inc({ id: 'x' + n, s: 'C', sev: 'critical' }))], new Map([['2', 2]]));
    expect(r.rows.map((x) => [x.store_code, x.score, x.band])).toEqual([['C', 0, 'risk'], ['A', 100 - 30 - 5 - 15 - 8, 'risk'], ['B', 100, 'healthy']]);
    expect(r.rows[1]).toMatchObject({ active: 2, critical: 1, signals: 1, overdue: 2, top: { id: '1' } });
    expect(r.regions).toEqual([{ region: 'N', stores: 2, avg: Math.round((42 + 100) / 2), atRisk: 1 }, { region: 'S', stores: 1, avg: 0, atRisk: 1 }]);
    expect(r.counts).toEqual({ healthy: 1, watch: 0, risk: 2 });
  });
  it('band boundaries', () => { expect([band(75), band(74), band(50), band(49)]).toEqual(['healthy', 'watch', 'watch', 'risk']); });
});
