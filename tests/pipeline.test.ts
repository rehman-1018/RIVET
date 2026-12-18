import { describe, it, expect } from 'vitest';
import { generateDataset, PLANTED, ORGANIC } from '../src/seed';
import { processFeedback, ConfigSchema, DEFAULT_CONFIG } from '../src/pipeline';

const END = Date.UTC(2026, 10, 20, 12);
const { stores, rows } = generateDataset(END);
const res = processFeedback(rows, stores);
const H = 36e5;

describe('demo dataset', () => {
  it('meets size/diversity requirements', () => {
    expect(stores.length).toBeGreaterThanOrEqual(30);
    expect(new Set(stores.map((s) => s.region)).size).toBeGreaterThanOrEqual(5);
    expect(rows.length).toBeGreaterThanOrEqual(300);
    expect(new Set(rows.map((r) => r.channel)).size).toBe(4);
    const langs = new Set(res.items.map((i) => i.language));
    for (const l of ['english', 'hinglish', 'tamil_translit', 'marathi_translit']) expect(langs.has(l)).toBe(true);
    const span = (Math.max(...res.items.map((i) => i.t)) - Math.min(...res.items.map((i) => i.t))) / 864e5;
    expect(span).toBeGreaterThan(28);
    expect(new Set(rows.map((r) => r.external_id)).size).toBe(rows.length);
  });
});

describe('pipeline accounting and data quality', () => {
  it('accounts for every input row; nothing silently dropped', () => {
    expect(res.items.length + res.rejected.length + res.exactDuplicates).toBe(rows.length);
    expect(res.rejected.length).toBe(0);
    expect(res.exactDuplicates).toBe(3);
    expect(res.nearDuplicates).toBeGreaterThanOrEqual(3);
  });
  it('rejects bad rows with reasons', () => {
    const bad = [
      { store_code: 'NOPE-01', channel: 'staff_note', text: 'x y', timestamp: '2026-11-01T00:00:00Z' },
      { store_code: 'DEL-01', channel: 'fax', text: 'hello', timestamp: '2026-11-01T00:00:00Z' },
      { store_code: 'DEL-01', channel: 'staff_note', text: '   ', timestamp: '2026-11-01T00:00:00Z' },
      { store_code: 'DEL-01', channel: 'staff_note', text: 'ok text', timestamp: 'not-a-date' },
      { store_code: 'DEL-01', channel: 'staff_note', text: '😡😡', timestamp: '2026-11-01T00:00:00Z' },
      { store_code: 'DEL-01', channel: 'staff_note', text: 'POS down', timestamp: '2026-11-01T00:00:00Z' },
    ];
    const r = processFeedback(bad, stores);
    expect(r.rejected.map((x) => x.index)).toEqual([0, 1, 2, 3, 4]);
    expect(r.rejected.every((x) => x.reason.length > 0)).toBe(true);
    expect(r.items.length).toBe(1);
  });
  it('classification accuracy on seeded rows >= 85%', () => {
    const truth = new Map(rows.map((r) => [r.external_id, r._truth]));
    const scored = res.items.filter((i) => i.external_id && truth.has(i.external_id));
    const ok = scored.filter((i) => i.category === truth.get(i.external_id!)).length;
    expect(ok / scored.length).toBeGreaterThanOrEqual(0.85);
  });
  it('config validation blocks pipeline-breaking settings', () => {
    expect(ConfigSchema.safeParse({ ...DEFAULT_CONFIG, minEvidence: 1 }).success).toBe(false);
    expect(ConfigSchema.safeParse({ ...DEFAULT_CONFIG, conventionalThreshold: 3 }).success).toBe(false);
    expect(ConfigSchema.safeParse(DEFAULT_CONFIG).success).toBe(true);
  });
  it('is deterministic (same hashes on re-run)', () => {
    const again = processFeedback(rows, stores);
    expect(again.items.map((i) => i.content_hash)).toEqual(res.items.map((i) => i.content_hash));
    expect(again.incidents.map((i) => i.dedupe_key)).toEqual(res.incidents.map((i) => i.dedupe_key));
  });
});

describe('planted incidents are discovered by the engine', () => {
  for (const p of PLANTED) {
    it(`planted ${p.id}: ${p.store_code} ${p.category}`, () => {
      const inc = res.incidents.find((i) => i.store_code === p.store_code && i.category === p.category);
      expect(inc, 'incident found').toBeDefined();
      expect(inc!.is_signal).toBe(true);
      expect(inc!.baseline_count).toBeLessThan(0.5);               // unusual for this store
      expect(inc!.channels.length).toBe(p.channels);               // cross-channel corroboration
      expect(inc!.corroboration_score).toBe(1);
      expect(inc!.observed_count).toBe(p.offsets.length);
      // signal time is derived from the 3rd report's timestamp, i.e. the engine's minimum-evidence rule
      const third = res.items.filter((i) => i.store_code === p.store_code && i.category === p.category).sort((a, b) => a.t - b.t)[2];
      expect(inc!.signal_detected_at).toBe(third.ts);
      expect(inc!.conventional_threshold_at).not.toBeNull();
      const lead = (Date.parse(inc!.conventional_threshold_at!) - Date.parse(inc!.signal_detected_at!)) / H;
      expect(lead).toBeGreaterThan(24);                            // earlier than a volume threshold by >1 day
      expect(inc!.detection_lead_hours).toBeCloseTo(lead, 1);
    });
  }
  it('B (refrigeration with spoilage) is critical; A is high', () => {
    expect(res.incidents.find((i) => i.store_code === 'CHN-03' && i.category === 'refrigeration')!.severity).toBe('critical');
    expect(res.incidents.find((i) => i.store_code === 'BLR-02' && i.category === 'billing_payment')!.severity).toBe('high');
  });
  it('no false-positive signals: signals == planted + known organic bursts only', () => {
    const got = res.incidents.filter((i) => i.is_signal).map((i) => `${i.store_code}|${i.category}`).sort();
    const want = [...PLANTED, ...ORGANIC].map((p) => `${p.store_code}|${p.category}`).sort();
    expect(got).toEqual(want);
  });
  it('organic burst with short history uses regional fallback baseline', () => {
    expect(res.incidents.find((i) => i.store_code === 'DEL-02' && i.category === 'stock_shortage')!.baseline_source).toBe('regional');
    expect(res.incidents.find((i) => i.store_code === 'MUM-01' && i.category === 'cleanliness')!.baseline_source).toBe('store');
  });
  it('priority score always carries its explanation factors', () => {
    for (const i of res.incidents) {
      expect(i.priority_factors.length).toBeGreaterThan(0);
      expect(Math.min(100, i.priority_factors.reduce((s, f) => s + f.points, 0))).toBe(i.priority_score);
    }
  });
  it('every incident feedback link is traceable and unique', () => {
    const seen = new Set<string>(); const hashes = new Set(res.items.map((i) => i.content_hash));
    for (const i of res.incidents) for (const f of i.feedback) { expect(hashes.has(f.hash)).toBe(true); expect(seen.has(f.hash)).toBe(false); seen.add(f.hash); }
  });
});
