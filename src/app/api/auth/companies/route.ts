import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { missingEnv, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { serverClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: true, companies: [], degraded: false });
  }
  const ip = clientIpFromHeaders(req.headers, 'companies');
  const rl = await checkRateLimitDistributed(`auth-companies:${ip}`, { limit: 40, windowMs: 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, companies: [], degraded: true },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  try {
    const sb = await serverClient();
    const rpcRes = await sb.rpc('list_public_companies');
    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      return NextResponse.json({ ok: true, companies: rpcRes.data, degraded: false });
    }
    if (missingEnv().length === 0) {
      const { data, error } = await adminClient()
        .from('companies')
        .select('id,name,company_code')
        .order('name')
        .abortSignal(AbortSignal.timeout(4_000));
      if (!error && Array.isArray(data)) {
        return NextResponse.json({ ok: true, companies: data, degraded: false });
      }
    }
  } catch {
    /* fallback below */
  }

  return NextResponse.json({ ok: false, companies: [], degraded: true });
}
