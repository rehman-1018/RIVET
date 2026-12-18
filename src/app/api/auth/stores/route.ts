import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { missingEnv, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { currentProfile } from '@/lib/permissions';
import { serverClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const STORE_FETCH_TIMEOUT_MS = 4_000;

export async function GET(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: true, stores: [], degraded: false });
  }
  const ip = clientIpFromHeaders(req.headers, 'stores');
  const rl = await checkRateLimitDistributed(`auth-stores:${ip}`, { limit: 60, windowMs: 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, stores: [], degraded: true },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  const requestedCompanyId = req.nextUrl.searchParams.get('companyId')?.trim() || null;
  const search = req.nextUrl.searchParams.get('q')?.trim().toLowerCase() || '';

  try {
    const sb = await serverClient();
    const profile = await currentProfile(sb);

    // Authenticated operational staff: strictly restricted via RLS + verified company/store scope!
    if (profile && profile.account_type === 'staff' && profile.account_status === 'approved' && profile.role !== 'viewer') {
      if (requestedCompanyId && profile.company_id && requestedCompanyId !== profile.company_id) {
        return NextResponse.json(
          { ok: false, stores: [], degraded: false, error: 'You are not authorized to list stores for another company.' },
          { status: 403 },
        );
      }
      const { data, error } = await sb
        .from('stores')
        .select('id,company_id,store_code,store_name,region,city')
        .order('store_code');
      if (!error && Array.isArray(data)) {
        const filtered = search
          ? data.filter((s: any) => `${s.store_name} ${s.store_code} ${s.city} ${s.region}`.toLowerCase().includes(search))
          : data;
        return NextResponse.json({ ok: true, stores: filtered, degraded: false });
      }
    }

    // Registration flow: company-filtered directory
    if (requestedCompanyId) {
      const rpcRes = await sb.rpc('list_stores_for_company', { p_company_id: requestedCompanyId });
      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        const filtered = search
          ? rpcRes.data.filter((s: any) => `${s.store_name} ${s.store_code} ${s.city} ${s.region}`.toLowerCase().includes(search))
          : rpcRes.data;
        return NextResponse.json({ ok: true, stores: filtered, degraded: false });
      }
      if (missingEnv().length === 0) {
        const { data, error } = await adminClient()
          .from('stores')
          .select('id,company_id,store_code,store_name,region,city')
          .eq('company_id', requestedCompanyId)
          .order('store_code')
          .abortSignal(AbortSignal.timeout(STORE_FETCH_TIMEOUT_MS));
        if (!error && Array.isArray(data)) {
          const filtered = search
            ? data.filter((s: any) => `${s.store_name} ${s.store_code} ${s.city} ${s.region}`.toLowerCase().includes(search))
            : data;
          return NextResponse.json({ ok: true, stores: filtered, degraded: false });
        }
      }
    }

    const rpcRes = await sb.rpc('list_portal_stores');
    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      const filtered = search
        ? rpcRes.data.filter((s: any) => `${s.store_name} ${s.store_code} ${s.city} ${s.region}`.toLowerCase().includes(search))
        : rpcRes.data;
      return NextResponse.json(
        { ok: true, stores: filtered, degraded: false },
        { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } },
      );
    }

    if (missingEnv().length === 0) {
      const { data, error } = await adminClient()
        .from('stores')
        .select('id,store_code,store_name,region,city')
        .order('store_code')
        .abortSignal(AbortSignal.timeout(STORE_FETCH_TIMEOUT_MS));
      if (!error && Array.isArray(data)) {
        return NextResponse.json(
          { ok: true, stores: data, degraded: false },
          { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } },
        );
      }
    }
  } catch {
    /* Return graceful degraded fallback so registration remains usable offline/under transient DB timeouts */
  }

  return NextResponse.json({ ok: false, stores: [], degraded: true });
}
