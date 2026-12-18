'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import { investigate } from '@/lib/scout/investigate';
import { providerFromEnv } from '@/lib/scout/provider';
import { checkRate, saveTurn, rate, RATE } from '@/lib/scout/store';
import { MAX_QUESTION } from '@/lib/scout/types';
import type { FormState } from '@/lib/ops';

const Ask = z.object({ question: z.string().trim().min(3, 'Ask a question of at least a few words.').max(MAX_QUESTION, `Questions are limited to ${MAX_QUESTION} characters.`), conversationId: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.guid().optional()) });
export type Run = { ok: true; conversationId: string } | { ok: false; error: string };

/** Any signed-in user with a profile may use Scout (it only reads what their own RLS allows). Rate-limited per user from the database. */
async function run(fd: FormData): Promise<Run> {
  const sb = await serverClient(); const me = await currentUser(sb);
  if (!me) return { ok: false, error: 'You are not signed in.' };
  const p = Ask.safeParse({ question: fd.get('question'), conversationId: fd.get('conversationId') });
  if (!p.success) return { ok: false, error: p.error.issues[0].message };
  try {
    const r = await checkRate(sb, me.id);
    if (!r.ok) return { ok: false, error: `Rate limit reached: ${RATE.max} questions per ${RATE.windowMinutes} minutes. Please wait a moment.` };
    const { answer } = await investigate(sb, p.data.question, { provider: providerFromEnv().provider });
    const saved = await saveTurn(sb, me.id, p.data.conversationId ?? null, p.data.question, answer);
    return { ok: true, conversationId: saved.conversationId };
  } catch (e) {
    const m = (e as Error).message;
    if (m === 'rate_limited') return { ok: false, error: `Rate limit reached: ${RATE.max} questions per ${RATE.windowMinutes} minutes. Please wait a moment.` };
    if (m === 'conversation_not_found') return { ok: false, error: 'That conversation was not found.' };
    if (m === 'conversation_full') return { ok: false, error: 'This conversation is full. Start a new investigation.' };
    if (/^(Ask a question|Questions are limited)/.test(m)) return { ok: false, error: m };
    return { ok: false, error: 'Scout could not complete the investigation. Please try again.' };   // details are never shown to the user
  }
}
/** Returns the conversation id; the client navigates. (Server-action redirect() proved unreliable here: the page sometimes stayed blank until reload.) */
export async function askScout(fd: FormData): Promise<Run> {
  return run(fd);   // no revalidatePath: the page is dynamic, and the client navigates/refreshes itself (a concurrent revalidation payload raced the navigation)
}
export async function rateAnswerAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient(); const me = await currentUser(sb); if (!me) return { error: 'You are not signed in.' };
  const p = z.object({ messageId: z.guid(), rating: z.enum(['useful', 'not_useful']) }).safeParse({ messageId: fd.get('messageId'), rating: fd.get('rating') });
  if (!p.success) return { error: 'Invalid rating.' };
  try { await rate(sb, me.id, p.data.messageId, p.data.rating); } catch { return { error: 'Could not save your feedback.' }; }
  revalidatePath('/scout'); return { ok: true, message: p.data.rating === 'useful' ? 'Thanks — marked useful.' : 'Thanks — marked not useful.' };
}
