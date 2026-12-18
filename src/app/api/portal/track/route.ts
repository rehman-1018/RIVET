import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { lookupPublicTrackingByCode } from '@/lib/customer-tracking';

export async function GET(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Service is not configured.' }, { status: 503 });
  }

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimitDistributed(`track-lookup:${ip}`, { limit: 45, windowMs: 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Too many tracking requests. Please wait ${rl.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  const url = new URL(req.url);
  const rawId = url.searchParams.get('id') ?? url.searchParams.get('trackingId') ?? url.searchParams.get('code') ?? '';

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Tracking service unavailable.' }, { status: 503 });
  }

  const result = await lookupPublicTrackingByCode(admin, rawId);
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    { ok: true, tracking: result.tracking },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
