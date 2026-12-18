import { tokens } from './nb';
/** TF-IDF vectoriser (word unigrams + bigrams, sublinear tf, smoothed idf, L2-normalised). Dense output keeps the SVM code simple; vocabulary is capped. */
export interface Vectorizer { vocab: Map<string, number>; idf: number[] }
export function fitTfidf(texts: string[], maxVocab = 3000, minDf = 1): Vectorizer {
  const df = new Map<string, number>();
  for (const t of texts) for (const w of new Set(tokens(t))) df.set(w, (df.get(w) ?? 0) + 1);
  const kept = [...df.entries()].filter(([, d]) => d >= minDf).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, maxVocab);
  const vocab = new Map(kept.map(([w], i) => [w, i]));
  const n = texts.length;
  return { vocab, idf: kept.map(([, d]) => Math.log((1 + n) / (1 + d)) + 1) };
}
export function transform(v: Vectorizer, text: string): number[] {
  const x = new Array<number>(v.vocab.size).fill(0);
  for (const w of tokens(text)) { const i = v.vocab.get(w); if (i !== undefined) x[i] += 1; }
  let norm = 0;
  for (let i = 0; i < x.length; i++) if (x[i] > 0) { x[i] = (1 + Math.log(x[i])) * v.idf[i]; norm += x[i] * x[i]; }
  norm = Math.sqrt(norm); if (norm > 0) for (let i = 0; i < x.length; i++) x[i] /= norm;
  return x;
}
