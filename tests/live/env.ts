// Live tests are opt-in: `npm run test:live` (sets RIVET_LIVE=1). Credentials come from .env.local or the shell and are never printed.
import { existsSync } from 'node:fs';
if (process.env.RIVET_LIVE === '1' && existsSync('.env.local')) { try { process.loadEnvFile('.env.local'); } catch { /* ignore */ } }
export const liveEnv = () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return process.env.RIVET_LIVE === '1' && url && anon && service ? { url, anon, service } : null;
};
