import type { Example } from './nb';
import type { Trainer } from './evaluate';
import { trainRbfSvm, scoreRbf } from './svm';

/**
 * Sentence embeddings: paraphrase-multilingual-MiniLM-L12-v2 (384-dim, 50+ languages) through Transformers.js.
 * OPTIONAL and OFF by default: it needs `npm i @huggingface/transformers` and a one-time model download from huggingface.co,
 * and runs only when ML_EMBEDDINGS=1. The package is imported dynamically, so it is never bundled and the app runs without it.
 * NOT VERIFIED against the real model in the build environment (no access to huggingface.co); the wiring is tested with a stand-in embedder.
 */
export interface Embedder { name: string; embed(texts: string[]): Promise<number[][]> }
export const MODEL_ID = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';

export async function loadSentenceTransformer(): Promise<Embedder | null> {
  if (process.env.ML_EMBEDDINGS !== '1') return null;
  try {
    const spec = '@huggingface/transformers';
    const mod: any = await import(/* webpackIgnore: true */ spec);
    const pipe = await mod.pipeline('feature-extraction', MODEL_ID);
    return { name: MODEL_ID, async embed(texts) { const out: number[][] = []; for (const t of texts) { const r = await pipe(t, { pooling: 'mean', normalize: true }); out.push(Array.from(r.data as Float32Array)); } return out; } };
  } catch { return null; }
}

/** Embeds every distinct text once, so cross-validation can reuse the vectors. */
export async function embedAll(e: Embedder, texts: string[]): Promise<Map<string, number[]>> {
  const uniq = [...new Set(texts)]; const vecs = await e.embed(uniq);
  return new Map(uniq.map((t, i) => [t, vecs[i]]));
}
/** RBF-SVM on sentence embeddings (the intended production configuration). Unknown texts are embedded ahead of time via `cache`. */
export const embeddingRbfTrainer = (cache: Map<string, number[]>): Trainer => (tr: Example[]) => {
  const m = trainRbfSvm(tr.map((e) => cache.get(e.text)!), tr.map((e) => e.label), { C: 10 });
  return (t) => { const v = cache.get(t); return v ? scoreRbf(m, v)[0].label : m.labels[0]; };
};
