import { describe, it, expect } from 'vitest';
import { normalize, detectLanguage, classify, assessSeverity, isDuplicate, baseline, detectSignal, leadTimeHours } from '../src/engine';
const H = 3600e3;
describe('engine', () => {
  it('normalizes emojis/abbr, keeps negation', () => {
    expect(normalize('UPI pmt 😡 NOT working!!')).toBe('upi payment not working');
  });
  it('detects languages', () => {
    expect(detectLanguage('payment nahi ho raha, bahut kharab hai')).toBe('hinglish');
    expect(detectLanguage('romba veyil, ac illa')).toBe('tamil_translit');
    expect(detectLanguage('khup garmi aahe')).toBe('marathi_translit');
    expect(detectLanguage('long queue at counter')).toBe('english');
  });
  it('classifies', () => {
    expect(classify('UPI payment failed again').category).toBe('billing_payment');
    expect(classify('freezer not cooling, ice cream melted').category).toBe('refrigeration');
    expect(classify('asdf').category).toBe('other');
  });
  it('severity', () => {
    expect(assessSeverity('milk spoil', 'refrigeration')).toBe('high');   // spoilage alone is high; critical needs a reported safety hazard (audit fix)
    expect(assessSeverity('customer fell down and was injured near freezer', 'facilities')).toBe('critical');
    expect(assessSeverity('no injuries but floor is wet', 'cleanliness')).not.toBe('critical');
    expect(assessSeverity('card declined', 'billing_payment')).toBe('high');
  });
  it('duplicates', () => {
    expect(isDuplicate('Payment failed at counter 2', 'payment failed at counter 2!!')).toBe(true);
    expect(isDuplicate('payment failed', 'floor is dirty')).toBe(false);
  });
  it('zero baseline: no divide-by-zero, 3 reports across 2 channels fires', () => {
    const b = baseline(Array(20).fill(0));
    expect(b.mean).toBe(0);
    const s = detectSignal(3, b, 2);
    expect(Number.isFinite(s.score)).toBe(true);
    expect(s.fire).toBe(true);
  });
  it('does not fire below min evidence or on normal noise', () => {
    expect(detectSignal(2, baseline(Array(20).fill(0)), 2).fire).toBe(false);
    expect(detectSignal(4, baseline([3,4,5,4,3,4,5,4,3,4,5,4,3,4,5]), 1).fire).toBe(false);
  });
  it('sparse store uses regional fallback', () => {
    expect(baseline([1,0], [2,2,2,2]).source).toBe('regional');
  });
  it('lead time is computed, not hardcoded', () => {
    const ev = [0, 3, 5, 9, 14, 20, 26, 30].map((h, i) => ({ t: h * H, channel: ['review','staff','call','app'][i % 4] }));
    const r = leadTimeHours(ev, baseline(Array(20).fill(0)), 6);
    expect(r.signalAt).toBe(5 * H);
    expect(r.thresholdAt).toBe(20 * H);
    expect(r.leadHours).toBe(15);
  });
});
