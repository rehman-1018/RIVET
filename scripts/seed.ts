import { adminClient } from '../src/db';
import { seedDemo } from '../src/demo';
try { process.loadEnvFile('.env.local'); } catch { /* env may come from the shell */ }
console.log(await seedDemo(adminClient(), process.env.DEMO_END_DATE ? Date.parse(process.env.DEMO_END_DATE) : undefined));
