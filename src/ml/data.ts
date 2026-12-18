import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateDataset } from '@/seed';
import { fetchAll } from '@/lib/dashboard';
import { train, type Example, type Model } from './nb';
import { crossValidate, crossValidateWith, type Evaluation } from './evaluate';
import { tfidfLinearSvm, tfidfRbfSvm } from './models';
import { loadSentenceTransformer, embedAll, embeddingRbfTrainer } from './embedding';

/** Labelled training set: the seed generator's independent ground-truth labels (synthetic, templated text). Human corrections from the database are added when readable. */
export function seedExamples(): Example[] { return generateDataset().rows.map((r) => ({ text: r.text, label: r._truth })); }
export const correctionExamples = cache(async function correctionExamples(sb: SupabaseClient): Promise<Example[]> {
  try {
    const rows = await fetchAll<any>((a, b) => sb.from('classification_corrections').select('new_category,feedback(original_text)').order('created_at').range(a, b));
    return rows.filter((r) => r.feedback?.original_text).map((r) => ({ text: String(r.feedback.original_text), label: String(r.new_category) }));
  } catch { return []; }   // unreadable (e.g. RLS): train on the seed set only
});
export interface Trained { model: Model; evaluation: Evaluation; seedRows: number; correctionRows: number }
export interface ComparisonRow { name: string; accuracy: number; macroF1: number; note: string }

interface MlStore {
  model: { key: number; v: Trained } | null;
  modelInFlight: { key: number; p: Promise<Trained> } | null;
  cmp: { key: number; v: ComparisonRow[] } | null;
  cmpInFlight: { key: number; p: Promise<ComparisonRow[]> } | null;
}

const g = globalThis as typeof globalThis & { __rivetMlStore?: MlStore };
const store: MlStore = (g.__rivetMlStore ??= { model: null, modelInFlight: null, cmp: null, cmpInFlight: null });
const yieldTick = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function getModel(sb?: SupabaseClient): Promise<Trained> {
  const corr = sb ? await correctionExamples(sb) : [];
  if (store.model && store.model.key === corr.length) return store.model.v;
  if (store.modelInFlight && store.modelInFlight.key === corr.length) return store.modelInFlight.p;
  const p = (async () => {
    const seed = seedExamples();
    const all = [...seed, ...corr];
    const v = { model: train(all), evaluation: crossValidate(all), seedRows: seed.length, correctionRows: corr.length };
    store.model = { key: corr.length, v };
    return v;
  })().finally(() => {
    if (store.modelInFlight?.key === corr.length) store.modelInFlight = null;
  });
  store.modelInFlight = { key: corr.length, p };
  return p;
}

/** Every classifier on identical grouped folds, plus the rules engine as the reference. Cached across requests and dev reloads. */
export async function getComparison(sb?: SupabaseClient): Promise<ComparisonRow[]> {
  const corr = sb ? await correctionExamples(sb) : [];
  if (store.cmp && store.cmp.key === corr.length) return store.cmp.v;
  if (store.cmpInFlight && store.cmpInFlight.key === corr.length) return store.cmpInFlight.p;
  const p = (async () => {
    const trained = await getModel(sb);
    const all = [...seedExamples(), ...corr];
    const base = trained.evaluation;
    await yieldTick();
    const lin = crossValidateWith(all, tfidfLinearSvm);
    await yieldTick();
    const rbf = crossValidateWith(all, tfidfRbfSvm);
    const rows: ComparisonRow[] = [
      { name: 'Rules engine (reference)', accuracy: base.rulesAccuracy, macroF1: NaN, note: 'hand-written keyword rules' },
      { name: 'Naive Bayes', accuracy: base.accuracy, macroF1: base.macroF1, note: 'word + word-pair counts' },
      { name: 'TF-IDF + Linear SVM', accuracy: lin.accuracy, macroF1: lin.macroF1, note: 'baseline classifier' },
      { name: 'TF-IDF + SVM (RBF kernel)', accuracy: rbf.accuracy, macroF1: rbf.macroF1, note: 'kernel SVM on TF-IDF features' },
    ];
    const emb = await loadSentenceTransformer();
    if (emb) {
      const cache = await embedAll(emb, all.map((e) => e.text));
      const r = crossValidateWith(all, embeddingRbfTrainer(cache));
      rows.push({ name: 'Sentence embeddings + SVM (RBF)', accuracy: r.accuracy, macroF1: r.macroF1, note: 'paraphrase-multilingual-MiniLM-L12-v2' });
    }
    store.cmp = { key: corr.length, v: rows };
    return rows;
  })().finally(() => {
    if (store.cmpInFlight?.key === corr.length) store.cmpInFlight = null;
  });
  store.cmpInFlight = { key: corr.length, p };
  return p;
}
