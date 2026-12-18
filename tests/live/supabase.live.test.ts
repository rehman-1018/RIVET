// REQUIRES a live Supabase project with the migration applied and `npm run seed` executed. Skipped automatically otherwise.
import { describe, it, expect } from 'vitest';
import { adminClient } from '../../src/db';
import { liveEnv } from './env';
const live = !!liveEnv();
describe.skipIf(!live)('live supabase', () => {
  it('has seeded stores and planted signals', async () => {
    const c = adminClient();
    const s = await c.from('stores').select('*', { count: 'exact', head: true }); expect(s.count).toBeGreaterThanOrEqual(30);
    const f = await c.from('feedback').select('*', { count: 'exact', head: true }); expect(f.count).toBeGreaterThanOrEqual(300);
    const sig = await c.from('incidents').select('dedupe_key').eq('is_signal', true).gte('first_detected_at', new Date(Date.now() - 10 * 864e5).toISOString());
    expect((sig.data ?? []).length).toBeGreaterThanOrEqual(3);
  });
  it('anon key cannot read incidents (RLS)', async () => {
    const { createClient } = await import('@supabase/supabase-js');
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
    const r = await anon.from('incidents').select('id').limit(1);
    expect(r.error !== null || (r.data ?? []).length === 0).toBe(true);
  });
});
