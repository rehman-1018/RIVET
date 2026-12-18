import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { processFeedback, toBatchPayload, DEFAULT_CONFIG, type StoreRef, type Config } from './pipeline';

const Env = z.object({ NEXT_PUBLIC_SUPABASE_URL: z.string().url(), SUPABASE_SERVICE_ROLE_KEY: z.string().min(20) });
const DEFAULT_ADMIN_TIMEOUT_MS = 10_000;
export const BULK_ADMIN_TIMEOUT_MS = 30_000;
const HISTORY_PAGE_SIZE = 2000;
const HISTORY_CONTEXT_CAP = 8000;

/** Server-side only. Throws a readable message listing missing variables (never prints their values). */
export function adminClient(env: NodeJS.ProcessEnv = process.env, timeoutMs = DEFAULT_ADMIN_TIMEOUT_MS): SupabaseClient {
  const p = Env.safeParse(env);
  if (!p.success) throw new Error(`Missing/invalid env: ${p.error.issues.map((i) => i.path.join('.')).join(', ')} (see .env.example)`);
  return createClient(p.data.NEXT_PUBLIC_SUPABASE_URL, p.data.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) }),
    },
  });
}

export async function loadStores(c: SupabaseClient): Promise<StoreRef[]> {
  const { data, error } = await c.from('stores').select('store_code,store_name,region');
  if (error) throw new Error(`loadStores: ${error.message}`);
  return data as StoreRef[];
}

/** Atomic persist with bounded retry on transient network/5xx errors: one RPC = one DB transaction. Re-sending identical data is a no-op (content_hash / dedupe_key uniqueness). */
export async function persistBatch(c: SupabaseClient, payload: ReturnType<typeof toBatchPayload>) {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await c.rpc('ingest_batch', { p_job: payload.job, p_feedback: payload.feedback, p_incidents: payload.incidents });
    if (!error) return data as { job_id: string; saved: number; already_present: number; new_incidents: number; new_signals: number };
    lastErr = new Error(`ingest_batch failed: ${error.message}`);
    const transient = /timeout|abort|429|502|503|504|temporar|deadlock/i.test(error.message);
    if (!transient || attempt === 2) break;
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  throw lastErr ?? new Error('ingest_batch failed');
}

async function fetchBoundedHistory(c: SupabaseClient, since: string): Promise<unknown[]> {
  const out: any[] = [];
  for (let from = 0; from < HISTORY_CONTEXT_CAP; from += HISTORY_PAGE_SIZE) {
    const q = c
      .from('feedback')
      .select('external_id,channel,original_text,rating,timestamp,stores!feedback_store_id_fkey(store_code)')
      .gte('timestamp', since)
      .order('timestamp', { ascending: false });
    const paged = typeof q.range === 'function' ? q.range(from, from + HISTORY_PAGE_SIZE - 1) : q.limit(HISTORY_PAGE_SIZE);
    const { data, error } = await paged;
    if (error) throw new Error(`history: ${error.message}`);
    const batch = data ?? [];
    for (const f of batch as any[]) {
      const storeCode = f.stores?.store_code;
      if (!storeCode) continue;
      out.push({
        external_id: f.external_id ?? undefined,
        store_code: storeCode,
        channel: f.channel,
        text: f.original_text,
        rating: f.rating,
        timestamp: f.timestamp,
      });
    }
    if (typeof q.range !== 'function' || batch.length < HISTORY_PAGE_SIZE) break;
  }
  return out;
}

/** Re-process new rows together with bounded stored history so baselines see real context without OOM/timeouts. */
export async function ingestWithHistory(c: SupabaseClient, rows: unknown[], opts: { file_name: string; source: string; is_demo: boolean; historyDays?: number; cfg?: Config }) {
  const stores = await loadStores(c);
  const since = new Date(Date.now() - (opts.historyDays ?? 45) * 864e5).toISOString();
  const hist = await fetchBoundedHistory(c, since);
  const res = processFeedback([...hist, ...rows], stores, opts.cfg ?? DEFAULT_CONFIG);
  return persistBatch(c, toBatchPayload(res, opts));
}

/** Supabase-backed storage for the CSV upload flow. Pass the SERVICE-ROLE client for commits (server only) or a user client for previews. */
export function supabaseUploadDeps(c: SupabaseClient): import('./lib/upload').UploadDeps {
  return {
    loadStores: () => loadStores(c),
    loadHistory: (since) => fetchBoundedHistory(c, since),
    async existingHashes(hashes) {
      const out = new Set<string>();
      for (let i = 0; i < hashes.length; i += 200) {
        const { data, error } = await c.from('feedback').select('content_hash').in('content_hash', hashes.slice(i, i + 200));
        if (error) throw new Error(`dedupe lookup: ${error.message}`);
        (data ?? []).forEach((r: any) => out.add(r.content_hash));
      }
      return out;
    },
    ingest: (payload) => persistBatch(c, payload),
  };
}
