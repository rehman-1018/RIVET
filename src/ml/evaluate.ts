import { normalize, classify } from '@/engine';
import { train, predict, type Example } from './nb';

export type Trainer = (train: Example[]) => (text: string) => string;

export interface ClassStat { label: string; support: number; precision: number; recall: number; f1: number }
export interface Evaluation { folds: number; examples: number; distinctTexts: number; accuracy: number; macroF1: number; rulesAccuracy: number; classes: ClassStat[]; confusions: { actual: string; predicted: string; count: number }[] }
const mulberry = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/**
 * Grouped k-fold cross-validation: all rows with the same normalised text stay in the same fold, so a text is never
 * both trained on and tested on. Every model and the rules engine are scored on exactly the same folds and rows.
 */
export function crossValidateWith(examples: Example[], trainer: Trainer, folds = 5, seed = 7): Evaluation {
  const groups = new Map<string, Example[]>(); for (const e of examples) { const k = normalize(e.text); (groups.get(k) ?? groups.set(k, []).get(k)!).push(e); }
  const keys = [...groups.keys()].sort(); const r = mulberry(seed);
  for (let i = keys.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [keys[i], keys[j]] = [keys[j], keys[i]]; }
  const fold = new Map(keys.map((k, i) => [k, i % folds]));
  const labels = [...new Set(examples.map((e) => e.label))].sort();
  const tp = new Map<string, number>(), fp = new Map<string, number>(), fn = new Map<string, number>(), conf = new Map<string, number>();
  let ok = 0, rulesOk = 0, n = 0;
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (let f = 0; f < folds; f++) {
    const tr = examples.filter((e) => fold.get(normalize(e.text)) !== f), te = examples.filter((e) => fold.get(normalize(e.text)) === f);
    if (!tr.length || !te.length) continue;
    const predictFn = trainer(tr);
    for (const e of te) {
      const p = predictFn(e.text); n++;
      if (p === e.label) { ok++; bump(tp, e.label); } else { bump(fp, p); bump(fn, e.label); bump(conf, e.label + '\u0000' + p); }
      if (classify(e.text).category === e.label) rulesOk++;
    }
  }
  const classes: ClassStat[] = labels.map((label) => {
    const t = tp.get(label) ?? 0, p = t + (fp.get(label) ?? 0), s = t + (fn.get(label) ?? 0);
    const precision = p ? t / p : 0, recall = s ? t / s : 0;
    return { label, support: s, precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0 };
  });
  const confusions = [...conf.entries()].map(([k, count]) => { const [actual, predicted] = k.split('\u0000'); return { actual, predicted, count }; }).sort((a, b) => b.count - a.count || a.actual.localeCompare(b.actual)).slice(0, 6);
  return { folds, examples: n, distinctTexts: groups.size, accuracy: n ? ok / n : 0, macroF1: classes.length ? classes.reduce((a, c) => a + c.f1, 0) / classes.length : 0, rulesAccuracy: n ? rulesOk / n : 0, classes, confusions };
}
export const crossValidate = (examples: Example[], folds = 5, seed = 7) => crossValidateWith(examples, (tr) => { const m = train(tr); return (t) => predict(m, t, 1)[0].label; }, folds, seed);
