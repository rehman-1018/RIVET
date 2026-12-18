import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { normalizeTrackingCode, postCustomerTrackingQuery } from '@/lib/customer-tracking';

const TrackMessageSchema = z.object({
  trackingId: z.string().trim().min(4).max(32),
  message: z.string().trim().min(2, 'Please write a short message (at least 2 characters).').max(1000),
});

export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Service is not configured.' }, { status: 503 });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = TrackMessageSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid message payload.' },
      { status: 400 },
    );
  }

  const ip = clientIpFromHeaders(req.headers);
  const codeNorm = normalizeTrackingCode(parsed.data.trackingId);
  const rl = await checkRateLimitDistributed(`track-msg:${ip}:${codeNorm}`, { limit: 12, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Please wait ${rl.retryAfterSec}s before sending another message.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Tracking service unavailable.' }, { status: 503 });
  }

  const outcome = await postCustomerTrackingQuery(admin, codeNorm, parsed.data.message);
  if (!outcome.ok) {
    return NextResponse.json({ ok: false, error: outcome.error }, { status: outcome.status });
  }

  return NextResponse.json(
    { ok: true, tracking: outcome.tracking },
    { status: 201, headers: { 'Cache-Control': 'no-store' } },
  );
}
