import { adminClient } from '../../src/db';
export default async function teardown() {
  try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
  const c = adminClient();   // remove data created by the CSV journey (never demo rows)
  await c.from('feedback').delete().eq('is_demo', false); await c.from('incidents').delete().eq('is_demo', false); await c.from('ingestion_jobs').delete().eq('is_demo', false);
}
