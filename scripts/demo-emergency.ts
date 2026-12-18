// Presentation helper: raises a genuine P1 alert (synthetic data, flagged is_demo). The priority engine decides; this only supplies the reports.
import { adminClient } from '../src/db';
import { triggerDemoEmergency } from '../src/demo';
try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
console.log(JSON.stringify(await triggerDemoEmergency(adminClient()), null, 2));
