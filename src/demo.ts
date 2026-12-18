import type { SupabaseClient } from '@supabase/supabase-js';
import { generateDataset, applyDemoResolution } from './seed';
import { processFeedback, toBatchPayload } from './pipeline';
import { persistBatch } from './db';

export const DEMO_USERS = [
  { email: 'admin@rivet.demo', name: 'Asha Admin', role: 'admin' },
  { email: 'manager@rivet.demo', name: 'Meera Manager', role: 'manager' },
  { email: 'analyst@rivet.demo', name: 'Arjun Analyst', role: 'analyst' },
  { email: 'viewer@rivet.demo', name: 'Vikram Viewer', role: 'viewer' },
  { email: 'ops@rivet.demo', name: 'Sanjay Store-Ops', role: 'store_ops', store: 'CHN-03' },     // the assignee in the demo journey (Chennai refrigeration)
  { email: 'ops2@rivet.demo', name: 'Priya Store-Ops', role: 'store_ops', store: 'BLR-02' },
] as const;
/** Demo accounts only. Requires `DEMO_PASSWORD` in environment; never falls back to a hardcoded password literal. */
export const demoPassword = (env: Record<string, string | undefined> = process.env): string => {
  const pw = env.DEMO_PASSWORD?.trim();
  if (!pw) {
    throw new Error('DEMO_PASSWORD is not set. Configure DEMO_PASSWORD in .env.local before running demo setup or live tests.');
  }
  return pw;
};
export const defaultEnd = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12) - 864e5; };

/** Deterministic content (fixed PRNG); only the calendar anchor moves with `endMs`. Idempotent: re-running adds nothing. */
export async function seedDemo(c: SupabaseClient, endMs: number = defaultEnd()) {
  const { stores, rows } = generateDataset(endMs);
  const { error } = await c.from('stores').upsert(stores.map((s) => ({ ...s, is_demo: true })), { onConflict: 'store_code' });
  if (error) throw new Error(`stores upsert: ${error.message}`);
  await applyDemoScopes(c);   // store-level staff are tied to their store BEFORE ingest, so P1 alerts reach them
  const res = processFeedback(rows, stores);
  res.incidents = applyDemoResolution(res.incidents, endMs);
  return { ...(await persistBatch(c, toBatchPayload(res, { file_name: 'demo-seed', source: 'demo', is_demo: true }))), incidents: res.incidents.length, signals: res.incidents.filter((i) => i.is_signal).length };
}
/** Removes ONLY rows flagged is_demo (database function). User-imported data is untouched. */
export async function resetDemo(c: SupabaseClient) {
  const { data, error } = await c.rpc('reset_demo_data');
  if (error) throw new Error(`reset_demo_data: ${error.message}`);
  return data as { incidents: number; feedback: number; jobs: number; stores: number };
}
/** Ties store-level demo accounts to their store (this is what decides who is alerted for a store). */
export async function applyDemoScopes(c: SupabaseClient) {
  for (const u of DEMO_USERS) {
    const code = (u as { store?: string }).store; if (!code) continue;
    const { data: st } = await c.from('stores').select('id').eq('store_code', code).maybeSingle();
    if (st) { const { error } = await c.from('users').update({ store_id: st.id }).eq('email', u.email); if (error) throw new Error(`scope ${u.email}: ${error.message}`); }
  }
}
/** Presentation helper: injects three clearly synthetic, safety-related reports (is_demo) at BLR-02. The engine, not this function, decides P1 and raises the alerts. Idempotent per day; removed by reset. */
export async function triggerDemoEmergency(c: SupabaseClient, now = Date.now()) {
  const { stores } = generateDataset(now);
  const rows = [['staff_note', 'DEMO: customer slipped near the entrance and was injured, ambulance called'], ['online_review', 'DEMO: someone got injured after slipping at the entrance, very unsafe'], ['call_transcript', 'DEMO: a customer slipped and was hurt at the entrance']]
    .map(([channel, text], k) => ({ store_code: 'BLR-02', channel: channel as 'staff_note', text, timestamp: new Date(now - (3 - k) * 6e4).toISOString(), rating: 1 }));
  const res = processFeedback(rows, stores);
  return { ...(await persistBatch(c, toBatchPayload(res, { file_name: 'demo-emergency', source: 'demo', is_demo: true }))), incidents: res.incidents.map((i) => ({ title: i.title, priority: i.priority, reason: i.priority_reason })) };
}
export async function ensureDemoUsers(c: SupabaseClient, password = demoPassword()) {
  const out: { email: string; role: string; created: boolean }[] = [];
  for (const u of DEMO_USERS) {
    const { error } = await c.auth.admin.createUser({ email: u.email, password, email_confirm: true, user_metadata: { name: u.name } });
    const created = !error;
    if (error && !/already|exists|registered/i.test(error.message)) throw new Error(`createUser ${u.email}: ${error.message}`);
    const { error: e2 } = await c.from('users').update({ role: u.role, name: u.name }).eq('email', u.email);
    if (e2) throw new Error(`set role ${u.email}: ${e2.message}`);
    out.push({ email: u.email, role: u.role, created });
  }
  return out;
}
