// One command to a clean, judge-ready demo: demo accounts -> remove ONLY demo rows -> reseed deterministic data. Safe to re-run.
import { adminClient } from '../src/db';
import { ensureDemoUsers, resetDemo, seedDemo } from '../src/demo';
try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
const c = adminClient();
console.log('users :', await ensureDemoUsers(c));
console.log('reset :', await resetDemo(c));
console.log('seed  :', await seedDemo(c, process.env.DEMO_END_DATE ? Date.parse(process.env.DEMO_END_DATE) : undefined));
console.log('\nDemo ready. Sign in as admin@ / manager@ / analyst@ / viewer@ / ops@ / ops2@ rivet.demo (password: configured via DEMO_PASSWORD).');
