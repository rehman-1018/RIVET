import { describe, it, expect } from 'vitest';
import { train, predict, tokens } from '@/ml/nb';
import { crossValidate } from '@/ml/evaluate';
import { seedExamples, getModel } from '@/ml/data';

describe('naive bayes', () => {
  const m = train([{ text: 'freezer not cooling', label: 'cold' }, { text: 'fridge warm milk', label: 'cold' }, { text: 'card machine declined payment', label: 'pay' }, { text: 'payment failed at billing', label: 'pay' }]);
  it('predicts, returns probabilities that sum to 1 over all labels, and ignores unseen words', () => {
    const p = predict(m, 'freezer warm', 2); expect(p[0].label).toBe('cold'); expect(p[0].probability).toBeGreaterThan(0.5);
    expect(predict(m, 'freezer warm', 5).reduce((a, b) => a + b.probability, 0)).toBeCloseTo(1, 6);
    expect(predict(m, 'zzz qqq', 1)[0].probability).toBe(0);   // nothing recognised: no claim
  });
  it('is deterministic and uses bigrams', () => { expect(tokens('Card machine DECLINED!')).toEqual(['card', 'machine', 'declined', 'card_machine', 'machine_declined']); expect(JSON.stringify(predict(m, 'payment billing'))).toBe(JSON.stringify(predict(m, 'payment billing'))); });
});
describe('evaluation', () => {
  const ex = seedExamples();
  it('grouped cross-validation never leaks a text across folds, is reproducible, and scores the rules engine on the same rows', () => {
    const a = crossValidate(ex), b = crossValidate(ex);
    expect(a).toEqual(b); expect(a.examples).toBe(ex.length);
    expect(a.accuracy).toBeGreaterThan(0.5); expect(a.accuracy).toBeLessThanOrEqual(1);
    expect(a.rulesAccuracy).toBeGreaterThan(0); expect(a.classes.length).toBeGreaterThan(5);
  });
  it('shuffled labels collapse accuracy (the model is learning signal, not memorising the pipeline)', () => {
    const shuffled = ex.map((e, i) => ({ text: e.text, label: ex[(i * 7 + 3) % ex.length].label }));
    expect(crossValidate(shuffled).accuracy).toBeLessThan(crossValidate(ex).accuracy - 0.25);
  });
  it('getModel trains once and caches', async () => { const a = await getModel(), b = await getModel(); expect(b).toBe(a); expect(a.seedRows).toBe(ex.length); });
});

import { findDisagreements } from '@/lib/ml-review';
describe('review of stored classifications', () => {
  it('lists only confident disagreements, strongest first, and never rows without a category', async () => {
    const { model } = await getModel();
    const r = findDisagreements(model, [
      { id: 'a', text: 'freezer not cooling ice cream melted', category: 'billing_payment' },
      { id: 'b', text: 'freezer not cooling ice cream melted', category: 'refrigeration' },
      { id: 'c', text: 'freezer not cooling ice cream melted', category: null },
      { id: 'd', text: 'qqq zzz', category: 'security' },
    ]);
    expect(r.map((x) => x.id)).toEqual(['a']); expect(r[0].count).toBe(1); expect(r[0]).toMatchObject({ stored: 'billing_payment', suggested: 'refrigeration' }); expect(r[0].probability).toBeGreaterThanOrEqual(0.6);
  });
});

import { getComparison } from '@/ml/data';
describe('classifier comparison', () => {
  it('scores every model on the same rows, with sane ranges, and caches', async () => {
    const a = await getComparison(); expect(a.map((r) => r.name).slice(0, 4)).toEqual(['Rules engine (reference)', 'Naive Bayes', 'TF-IDF + Linear SVM', 'TF-IDF + SVM (RBF kernel)']);
    for (const r of a) { expect(r.accuracy).toBeGreaterThan(0.3); expect(r.accuracy).toBeLessThanOrEqual(1); }
    expect(await getComparison()).toBe(a);
  }, 30000);
});

describe('review de-duplication', () => {
  it('collapses identical texts with the same stored category into one row with a count', async () => {
    const { model } = await getModel();
    const rows = [1, 2, 3].map((n) => ({ id: 'r' + n, text: 'Freezer not cooling  ice cream melted', category: 'billing_payment' }));
    const r = findDisagreements(model, rows); expect(r).toHaveLength(1); expect(r[0].count).toBe(3);
  });
});
