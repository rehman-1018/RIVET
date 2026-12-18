import { normalize } from '@/engine';
/** Multinomial Naive Bayes over word unigrams + bigrams with Laplace smoothing. Pure TypeScript, deterministic, no dependencies. */
export interface Example { text: string; label: string }
export interface Model { labels: string[]; logPrior: number[]; logLik: Map<string, number[]>; logUnseen: number[]; vocab: number; n: number }

export function tokens(text: string): string[] {
  const w = normalize(text).split(' ').filter((t) => t.length > 1);
  const out = [...w]; for (let i = 0; i + 1 < w.length; i++) out.push(w[i] + '_' + w[i + 1]);
  return out;
}
export function train(examples: Example[], alpha = 0.5): Model {
  const labels = [...new Set(examples.map((e) => e.label))].sort();
  const idx = new Map(labels.map((l, i) => [l, i]));
  const counts = new Map<string, number[]>(); const totals = labels.map(() => 0); const docs = labels.map(() => 0);
  for (const e of examples) {
    const k = idx.get(e.label)!; docs[k]++;
    for (const t of tokens(e.text)) { let c = counts.get(t); if (!c) counts.set(t, (c = labels.map(() => 0))); c[k]++; totals[k]++; }
  }
  const V = counts.size;
  const logLik = new Map<string, number[]>();
  for (const [t, c] of counts) logLik.set(t, c.map((x, k) => Math.log((x + alpha) / (totals[k] + alpha * V))));
  return { labels, n: examples.length, vocab: V, logPrior: docs.map((d) => Math.log(d / examples.length)), logLik, logUnseen: totals.map((tt) => Math.log(alpha / (tt + alpha * V))) };
}
export interface Prediction { label: string; probability: number }
/** Top-k labels with softmax-normalised Naive Bayes SCORES. These are NOT calibrated probabilities (NB is overconfident); use them to rank labels only. Tokens never seen in training are ignored. */
export function predict(m: Model, text: string, k = 3): Prediction[] {
  const scores = [...m.logPrior]; const seen = tokens(text).filter((t) => m.logLik.has(t));
  for (const t of seen) { const l = m.logLik.get(t)!; for (let i = 0; i < scores.length; i++) scores[i] += l[i]; }
  const max = Math.max(...scores); const exp = scores.map((s) => Math.exp(s - max)); const z = exp.reduce((a, b) => a + b, 0);
  return m.labels.map((label, i) => ({ label, probability: seen.length ? exp[i] / z : 0 })).sort((a, b) => b.probability - a.probability || a.label.localeCompare(b.label)).slice(0, k);
}
