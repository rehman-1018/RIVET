import type { SupabaseClient } from '@supabase/supabase-js';
import { AnswerSchema, type Answer } from './types';
import { isSuspicious } from './validate';

export const RATE = { max: 20, windowMinutes: 10 };
export const MAX_MESSAGES = 100;
/** Everything here runs under the caller's session; scout_messages RLS (user_id = auth.uid()) isolates conversations between users. */
export async function checkRate(sb: SupabaseClient, userId: string): Promise<{ ok: boolean; used: number }> {
  const since = new Date(Date.now() - RATE.windowMinutes * 60_000).toISOString();
  const { count, error } = await sb.from('scout_messages').select('*', { count: 'exact', head: true }).eq('user_id', userId).eq('role', 'user').gte('created_at', since);
  if (error) throw new Error(error.message);
  return { ok: (count ?? 0) < RATE.max, used: count ?? 0 };
}
/** Stores the question and the structured answer. The answer holds evidence REFERENCES only; excerpts are re-read from the database when displayed. */
export async function saveTurn(sb: SupabaseClient, userId: string, conversationId: string | null, question: string, answer: Answer) {
  const session = conversationId ?? crypto.randomUUID();
  if (conversationId) {
    const { count, error } = await sb.from('scout_messages').select('*', { count: 'exact', head: true }).eq('session_id', conversationId);
    if (error) throw new Error(error.message);
    if (!count) throw new Error('conversation_not_found');
    if (count >= MAX_MESSAGES) throw new Error('conversation_full');
  }
  // Atomic: the database re-checks the rate limit under a per-user lock and inserts both messages in one transaction.
  const { data, error } = await sb.rpc('scout_record_turn', { p_session: session, p_question: question, p_answer_summary: answer.summary, p_answer: answer, p_max: RATE.max, p_window_minutes: RATE.windowMinutes });
  if (error) throw new Error(/rate_limited/.test(error.message) ? 'rate_limited' : error.message);
  return { conversationId: session, assistantMessageId: data as string };
}
export interface ConversationSummary { id: string; title: string; updatedAt: string }
export async function listConversations(sb: SupabaseClient, userId: string, limit = 12): Promise<ConversationSummary[]> {
  const { data, error } = await sb.from('scout_messages').select('session_id,role,content,created_at').eq('user_id', userId).eq('role', 'user').order('created_at', { ascending: false }).limit(300);
  if (error) throw new Error(error.message);
  const seen = new Map<string, ConversationSummary>();
  for (const r of ((data ?? []) as any[]).reverse()) { const c = seen.get(r.session_id); seen.set(r.session_id, { id: r.session_id, title: c?.title ?? String(r.content).slice(0, 70), updatedAt: r.created_at }); }
  return [...seen.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}
export interface Message { id: string; role: 'user' | 'assistant'; content: string; createdAt: string; answer: Answer | null }
export async function loadConversation(sb: SupabaseClient, conversationId: string): Promise<Message[]> {
  const { data, error } = await sb.from('scout_messages').select('id,role,content,sources,created_at').eq('session_id', conversationId).order('created_at').limit(MAX_MESSAGES * 2);
  if (error) throw new Error(error.message);
  return ((data ?? []) as any[]).map((r) => { const p = r.role === 'assistant' ? AnswerSchema.safeParse(r.sources) : null; return { id: r.id, role: r.role, content: r.content, createdAt: r.created_at, answer: p?.success ? p.data : null }; });
}
export interface Hydrated { feedback: Map<string, { text: string; channel: string; ts: string; language: string | null; suspicious: boolean }>; incidents: Map<string, { title: string; status: string; severity: string; store_code: string }> }
/** Re-reads cited records at display time, so RLS applies again and no feedback text is duplicated in storage. */
export async function hydrate(sb: SupabaseClient, answers: Answer[]): Promise<Hydrated> {
  const fb = [...new Set(answers.flatMap((a) => a.findings.flatMap((f) => f.evidence.excerptIds)))];
  const inc = [...new Set(answers.flatMap((a) => a.findings.flatMap((f) => f.evidence.incidentIds.slice(0, 12))))];
  const out: Hydrated = { feedback: new Map(), incidents: new Map() };
  const fbChunks = Array.from({ length: Math.ceil(fb.length / 100) }, (_, k) => fb.slice(k * 100, (k + 1) * 100));
  const incChunks = Array.from({ length: Math.ceil(inc.length / 100) }, (_, k) => inc.slice(k * 100, (k + 1) * 100));
  await Promise.all([
    ...fbChunks.map(async (chunk) => {
      const { data } = await sb.from('feedback').select('id,original_text,channel,timestamp,language').in('id', chunk);
      for (const r of (data ?? []) as any[]) out.feedback.set(r.id, { text: String(r.original_text).slice(0, 280), channel: r.channel, ts: r.timestamp, language: r.language, suspicious: isSuspicious(r.original_text) });
    }),
    ...incChunks.map(async (chunk) => {
      const { data } = await sb.from('incidents').select('id,title,status,severity,stores(store_code)').in('id', chunk);
      for (const r of (data ?? []) as any[]) out.incidents.set(r.id, { title: r.title, status: r.status, severity: r.severity, store_code: r.stores?.store_code ?? '' });
    }),
  ]);
  return out;
}
export async function rate(sb: SupabaseClient, userId: string, messageId: string, rating: 'useful' | 'not_useful', comment?: string) {
  const { error } = await sb.from('scout_feedback').upsert({ message_id: messageId, user_id: userId, rating, comment: comment?.slice(0, 1000) || null }, { onConflict: 'message_id,user_id' });
  if (error) throw new Error(error.message);
}
export async function loadRatings(sb: SupabaseClient, userId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { data } = await sb.from('scout_feedback').select('message_id,rating').eq('user_id', userId).in('message_id', ids);
  return new Map(((data ?? []) as any[]).map((r) => [r.message_id, r.rating]));
}
