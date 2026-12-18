import { adminClient } from '../src/db';
try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
const { data, error } = await adminClient().rpc('reset_demo_data');
if (error) throw new Error(error.message);
console.log('Demo rows removed (is_demo=true only):', data);
