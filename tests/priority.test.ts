import { describe, it, expect } from 'vitest';
import { decidePriority, safetyRisk, isEscalation, type PriorityInput } from '@/lib/priority';
import { assessSeverity } from '@/engine';

const base: PriorityInput = { category: 'checkout_queue', baseSeverity: 'medium', safety: false, observed: 3, channels: 1, spanHours: 6, anomalyScore: 1, isSignal: false, confidence: 0.8, storesAffected: 1, actionability: 'actionable' };
const d = (o: Partial<PriorityInput> = {}) => decidePriority({ ...base, ...o });

describe('safetyRisk (negation aware)', () => {
  it.each([['A customer slipped and was injured'], ['smoke coming from the freezer motor'], ['food poisoning after buying the chicken'], ['someone pulled a knife at billing']])('flags %s', (t) => expect(safetyRisk(t)).toBe(true));
  it.each([['no injuries, floor was just wet'], ['nobody was hurt'], ['staff avoided injury'], ['queue is long'], ['price fell this week']])('does not flag %s', (t) => expect(safetyRisk(t)).toBe(false));
  it('a negation that is far away does not hide a hazard', () => expect(safetyRisk('not a good day: the customer was badly injured near the door')).toBe(true));
});

describe('severity of a single report is not keyword-only', () => {
  it('spoilage/theft are high, never critical without a safety hazard', () => { expect(assessSeverity('milk spoil', 'refrigeration')).toBe('high'); expect(assessSeverity('theft at the gate', 'security')).toBe('high'); });
  it('a real hazard is critical in any category', () => expect(assessSeverity('child injured by falling shelf', 'facilities')).toBe('critical'));
  it('a negated hazard is not', () => expect(assessSeverity('no injury but spill', 'cleanliness')).toBe('low'));
});

describe('priority rules', () => {
  it('R0 informational/unclear feedback is P4 and never an operational priority', () => {
    expect(d({ actionability: 'informational', baseSeverity: 'critical' })).toMatchObject({ priority: 'P4', rule: 'informational' });
    expect(d({ actionability: 'unclear' })).toMatchObject({ priority: 'P4', needsHumanReview: true });
  });
  it('R1 safety hazard is P1/critical even with one report and low confidence', () => {
    const r = d({ safety: true, observed: 1, confidence: 0.1, baseSeverity: 'low' });
    expect(r).toMatchObject({ priority: 'P1', severity: 'critical', rule: 'safety_risk' });
  });
  it('R2 refrigeration: corroborated => critical P1; single report => high P2 (boundaries 2 channels / 3 reports)', () => {
    expect(d({ category: 'refrigeration', baseSeverity: 'high', observed: 3, channels: 1 })).toMatchObject({ priority: 'P1', severity: 'critical', rule: 'perishable_corroborated' });
    expect(d({ category: 'refrigeration', baseSeverity: 'high', observed: 2, channels: 2 })).toMatchObject({ priority: 'P1' });
    expect(d({ category: 'refrigeration', baseSeverity: 'high', observed: 2, channels: 1 })).toMatchObject({ priority: 'P2', severity: 'high' });
    expect(d({ category: 'refrigeration', baseSeverity: 'high', observed: 1, channels: 1 })).toMatchObject({ priority: 'P2' });
  });
  it('R3 severity maps to priority: critical P1, high P2, medium P3, low P4', () => {
    expect(d({ baseSeverity: 'critical' }).priority).toBe('P1'); expect(d({ baseSeverity: 'high' }).priority).toBe('P2');
    expect(d({ baseSeverity: 'medium' }).priority).toBe('P3'); expect(d({ baseSeverity: 'low', category: 'cleanliness' }).priority).toBe('P4');
  });
  it('scale/duration lifts severity one step, never above high, with exact boundaries', () => {
    expect(d({ observed: 8, channels: 2 })).toMatchObject({ severity: 'high', priority: 'P2' });
    expect(d({ observed: 7, channels: 2 })).toMatchObject({ severity: 'medium' });
    expect(d({ observed: 8, channels: 1 })).toMatchObject({ severity: 'medium' });
    expect(d({ observed: 5, spanHours: 48 })).toMatchObject({ severity: 'high' });
    expect(d({ observed: 5, spanHours: 47.9 })).toMatchObject({ severity: 'medium' });
    expect(d({ observed: 4, spanHours: 200 })).toMatchObject({ severity: 'medium' });
    expect(d({ baseSeverity: 'high', observed: 30, channels: 4 }).severity).toBe('high');   // never critical from volume alone
  });
  it('multi-store spread escalates one level and can reach P1 only from high', () => {
    expect(d({ storesAffected: 3 })).toMatchObject({ priority: 'P2', rule: 'multi_store' });
    expect(d({ storesAffected: 2 })).toMatchObject({ priority: 'P3' });
    expect(d({ storesAffected: 3, baseSeverity: 'high' })).toMatchObject({ priority: 'P1' });
    expect(d({ storesAffected: 9, baseSeverity: 'low', category: 'cleanliness' })).toMatchObject({ priority: 'P4' });   // low severity never escalates by spread
  });
  it('a corroborated signal lifts Normal to High only (anomaly is never double counted into Urgent)', () => {
    expect(d({ isSignal: true, channels: 2, anomalyScore: 5 })).toMatchObject({ priority: 'P2', rule: 'corroborated_signal' });
    expect(d({ isSignal: true, channels: 1 })).toMatchObject({ priority: 'P3' });
    expect(d({ isSignal: true, channels: 3, baseSeverity: 'high' })).toMatchObject({ priority: 'P2' });
  });
  it('low classifier confidence caps non-critical priority at P3 and asks for review; safety and critical impact are never capped', () => {
    expect(d({ baseSeverity: 'high', confidence: 0.39 })).toMatchObject({ priority: 'P3', needsHumanReview: true, rule: 'low_confidence_cap' });
    expect(d({ baseSeverity: 'high', confidence: 0.4 })).toMatchObject({ priority: 'P2', needsHumanReview: false });
    expect(d({ safety: true, confidence: 0 }).priority).toBe('P1');
    expect(d({ category: 'refrigeration', baseSeverity: 'high', observed: 4, channels: 3, confidence: 0.1 }).priority).toBe('P1');
  });
  it('is deterministic and every decision carries a reason built from the actual numbers', () => {
    const a = d({ category: 'refrigeration', baseSeverity: 'high', observed: 8, channels: 4 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(d({ category: 'refrigeration', baseSeverity: 'high', observed: 8, channels: 4 })));
    expect(a.reason).toMatch(/^P1 — Urgent: .*8 report\(s\) on 4 channel\(s\)/);
    expect(d({ baseSeverity: 'high' }).reason).toMatch(/^P2 — High: .*3 reports on 1 channel\)/);
    expect(a.factors.length).toBeGreaterThan(0);
  });
  it('isEscalation orders P1 as most urgent', () => { expect(isEscalation('P3', 'P1')).toBe(true); expect(isEscalation('P1', 'P3')).toBe(false); expect(isEscalation('P2', 'P2')).toBe(false); });
});
