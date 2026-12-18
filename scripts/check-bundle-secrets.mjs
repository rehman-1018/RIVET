// After `next build`: fail if the service-role key (value) or its variable name appears in anything shipped to browsers.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
try { process.loadEnvFile('.env.local'); } catch { /* env from shell */ }
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const walk = (d) => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const roots = ['.next/static', 'public'].filter(existsSync);
let bad = 0, scanned = 0;
for (const f of roots.flatMap(walk)) {
  if (!/\.(js|css|html|json|map|txt)$/.test(f)) continue; scanned++;
  const s = readFileSync(f, 'utf8');
  if ((key && s.includes(key)) || s.includes('SERVICE_ROLE')) { console.error('LEAK:', f); bad++; }
}
console.log(`scanned ${scanned} browser-shipped files; ${bad ? bad + ' LEAKS' : 'no service-role key or variable name found'}${key ? '' : ' (no key in env: checked for the variable name only)'}`);
process.exit(bad ? 1 : 0);
