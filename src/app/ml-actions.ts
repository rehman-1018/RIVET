'use server';
import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import { getModel } from '@/ml/data';
import { predict } from '@/ml/nb';
import { classify } from '@/engine';
import { categoryLabel } from '@/lib/signals';

export type TryResult = { ok: true; rules: { label: string }; model: { label: string; probability: number }[] } | { ok: false; error: string };
/** Classifies one text with the rules engine and the learned model. Read-only; nothing is stored or sent anywhere. */
export async function tryClassifier(fd: FormData): Promise<TryResult> {
  const sb = await serverClient(); if (!(await currentUser(sb))) return { ok: false, error: 'You are not signed in.' };
  const text = String(fd.get('text') ?? '').trim();
  if (text.length < 3) return { ok: false, error: 'Enter at least a few words.' };
  if (text.length > 500) return { ok: false, error: 'Please keep it under 500 characters.' };
  const { model } = await getModel(sb);
  return { ok: true, rules: { label: categoryLabel(classify(text).category) }, model: predict(model, text, 3).map((p) => ({ label: categoryLabel(p.label), probability: p.probability })) };   // labels are resolved here so the client bundle stays free of server-only code
}
