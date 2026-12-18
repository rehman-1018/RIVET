import { adminClient } from '../../src/db';
import { ensureDemoUsers, resetDemo, seedDemo } from '../../src/demo';
export default async function setup() {
  try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
  const c = adminClient();
  await ensureDemoUsers(c); await resetDemo(c); await seedDemo(c);
  const { data: users } = await c.from('users').select('id').like('email', '%@rivet.demo');   // Scout history is per-user data, not demo-flagged: clear the demo accounts' history for a clean start
  if (users?.length) await c.from('scout_messages').delete().in('user_id', users.map((u: any) => u.id));
}
