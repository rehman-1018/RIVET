import { describe, it, expect } from 'vitest';
import { ewma, cusum, isolationForest } from '@/ml/anomaly';
import { analyzeStores } from '@/lib/store-anomaly';
import { embeddingRbfTrainer, loadSentenceTransformer, embedAll } from '@/ml/embedding';
import { crossValidateWith } from '@/ml/evaluate';
import { seedExamples } from '@/ml/data';
import { trainLinearSvm, scoreLinear, trainRbfSvm, scoreRbf } from '@/ml/svm';

const noisy = (n: number, base: number) => Array.from({ length: n }, (_, i) => base + ((i * 7) % 3) - 1);   // deterministic, mean ~ base
describe('EWMA', () => {
  it('stays quiet on a stable series and alarms on a sustained rise', () => {
    expect(ewma(noisy(40, 5)).alarms).toEqual([]);
    const s = [...noisy(25, 5), ...Array(8).fill(9)]; const a = ewma(s).alarms; expect(a.length).toBeGreaterThan(0); expect(a[0]).toBeGreaterThanOrEqual(25);
  });
  it('is not fooled by a single quiet-store blip', () => { expect(ewma([...Array(30).fill(0), 1, 0, 0]).alarms).toEqual([]); });
});
describe('CUSUM', () => {
  it('detects a step change and locates its start; stable data gives none', () => {
    expect(cusum(noisy(40, 5)).alarms).toEqual([]);
    const s = [...noisy(25, 5), ...Array(10).fill(9)]; const c = cusum(s); expect(c.alarms.length).toBeGreaterThan(0);
    expect(c.alarms[0].startedAt).toBeGreaterThanOrEqual(23); expect(c.alarms[0].startedAt).toBeLessThanOrEqual(27);
  });
});
describe('Isolation Forest', () => {
  const cluster = Array.from({ length: 40 }, (_, i) => [10 + (i % 5), 3 + (i % 3), 2 + (i % 2)]);
  it('scores an outlier highest, in (0,1), and is deterministic', () => {
    const rows = [...cluster, [90, 40, 30]]; const s = isolationForest(rows);
    expect(s.indexOf(Math.max(...s))).toBe(40); expect(Math.max(...s)).toBeGreaterThan(0.6); expect(Math.min(...s)).toBeGreaterThan(0); expect(Math.max(...s)).toBeLessThan(1);
    expect(isolationForest(rows)).toEqual(s);
    expect(isolationForest([[1], [2]])).toEqual([0.5, 0.5]);
  });
});
describe('store analysis', () => {
  const asOf = new Date('2026-11-30T12:00:00Z');
  const mk = (code: string, perDay: (d: number) => number) => Array.from({ length: 45 }, (_, d) => Array.from({ length: perDay(d) }, () => ({ store_code: code, timestamp: new Date(Date.UTC(2026, 10, 30) - (44 - d) * 864e5 + 3600e3).toISOString(), rating: 2 }))).flat();
  it('flags the store whose volume jumps, not the steady ones', () => {
    const pts = [...mk('A', (d) => (d < 36 ? 2 : 9)), ...mk('B', () => 2), ...mk('C', () => 2), ...mk('D', () => 3), ...mk('E', () => 2)];
    const r = analyzeStores(pts, ['A', 'B', 'C', 'D', 'E'], asOf);
    expect(r[0].store_code).toBe('A'); expect(r[0].ewmaAlarm && r[0].cusumAlarm).toBe(true); expect(r[0].changeStartedDaysAgo).toBeLessThanOrEqual(10);
    expect(r.filter((x) => x.store_code !== 'A').every((x) => !x.ewmaAlarm && !x.cusumAlarm)).toBe(true);
  });
  it('handles stores with no data', () => { expect(analyzeStores([], ['Z'], asOf)[0]).toMatchObject({ ewmaAlarm: false, cusumAlarm: false, forestFlag: false }); });
});
describe('SVMs', () => {
  const X = [[0, 0], [0.1, 0.2], [0.2, 0.1], [1, 1], [0.9, 1.1], [1.1, 0.9], [0, 1], [0.1, 0.9], [-0.1, 1.1]], y = ['a', 'a', 'a', 'b', 'b', 'b', 'c', 'c', 'c'];
  it('linear and RBF machines separate a toy problem; RBF also handles XOR that no linear model can', () => {
    const l = trainLinearSvm(X, y, { epochs: 200, lambda: 1e-3 }); expect(X.map((x) => scoreLinear(l, x)[0].label)).toEqual(y);
    const r = trainRbfSvm(X, y, { C: 10, gamma: 2 }); expect(X.map((x) => scoreRbf(r, x)[0].label)).toEqual(y);
    const xo = [[0, 0], [1, 1], [0, 1], [1, 0], [0.05, 0.05], [0.95, 0.95], [0.05, 0.95], [0.95, 0.05]], yo = ['p', 'p', 'q', 'q', 'p', 'p', 'q', 'q'];
    expect(xo.map((x) => scoreRbf(trainRbfSvm(xo, yo, { C: 10, gamma: 4 }), x)[0].label)).toEqual(yo);
  });
});
describe('embedding wiring', () => {
  it('is disabled unless ML_EMBEDDINGS=1, and the RBF-SVM works on any embedder (stand-in used here, not the real model)', async () => {
    expect(await loadSentenceTransformer()).toBeNull();
    const ex = seedExamples(); const words = ['freezer', 'payment', 'queue', 'security', 'refund', 'clean', 'stock', 'staff'];
    const fake = { name: 'stand-in', embed: async (ts: string[]) => ts.map((t) => [...words.map((w) => (t.toLowerCase().includes(w) ? 1 : 0)), 0.01]) };
    const cache = await embedAll(fake, ex.map((e) => e.text));
    const e = crossValidateWith(ex, embeddingRbfTrainer(cache)); expect(e.examples).toBe(ex.length); expect(e.accuracy).toBeGreaterThan(0.1);
  });
});

import { windowEnd } from '@/lib/store-anomaly';
describe('window anchoring', () => {
  it('ends at the newest data (not the clock) so stale data does not look like a volume collapse', () => {
    const pts = [{ store_code: 'A', timestamp: '2026-11-20T10:00:00Z', rating: null }, { store_code: 'A', timestamp: '2026-11-18T10:00:00Z', rating: null }];
    expect(windowEnd(pts, new Date('2026-12-01T00:00:00Z')).toISOString()).toBe('2026-11-20T10:00:00.000Z');
    expect(windowEnd([], new Date('2026-12-01T00:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(windowEnd([{ ...pts[0], timestamp: '2027-01-01T00:00:00Z' }], new Date('2026-12-01T00:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');   // never in the future
  });
});

describe('sparse and short histories', () => {
  const asOf = new Date('2026-11-30T12:00:00Z');
  const day = (d: number, n: number, code = 'A') => Array.from({ length: n }, () => ({ store_code: code, timestamp: new Date(Date.UTC(2026, 10, 30) - d * 864e5 + 3600e3).toISOString(), rating: 3 as number | null }));
  it('does not alarm on a store with only a few reports', () => {
    const pts = [...day(1, 2), ...day(2, 1)];   // 3 reports, after a quiet start
    const r = analyzeStores([...pts, ...day(28, 1)], ['A'], asOf)[0]; expect(r.ewmaAlarm || r.cusumAlarm).toBe(false);
  });
  it('starts the window at the first data so the baseline is real (28 days of data, not 45)', () => {
    const pts = [...Array.from({ length: 28 }, (_, i) => day(27 - i + 0, 3)).flat(), ...day(1, 12), ...day(0, 12)];   // steady 3/day then a jump
    const r = analyzeStores(pts, ['A'], asOf)[0]; expect(r.series.length).toBe(28); expect(r.baseline).toBeGreaterThan(15);   // ~21/week typical, not ~0
  });
});
