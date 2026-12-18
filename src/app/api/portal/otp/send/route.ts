import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { normalizeE164, PhoneSendSchema } from '@/lib/portal-otp';

export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = PhoneSendSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid phone input.' }, { status: 400 });
  }

  let e164: string;
  try {
    e164 = normalizeE164(parsed.data.countryCode, parsed.data.phone);
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }

  const ip = clientIpFromHeaders(req.headers);
  const [rlPhone, rlIp] = await Promise.all([
    checkRateLimitDistributed(`otp-send:${e164}`, { limit: 4, windowMs: 10 * 60_000 }),
    checkRateLimitDistributed(`otp-send-ip:${ip}`, { limit: 12, windowMs: 10 * 60_000 }),
  ]);
  if (!rlPhone.ok || !rlIp.ok) {
    const wait = Math.max(!rlPhone.ok ? rlPhone.retryAfterSec : 0, !rlIp.ok ? rlIp.retryAfterSec : 0, 30);
    return NextResponse.json(
      { ok: false, error: `OTP rate limit reached. Please wait ${wait}s.` },
      { status: 429, headers: { 'Retry-After': String(wait) } },
    );
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });

  const { error } = await sb.auth.signInWithOtp({ phone: e164 });
  if (error) {
    const raw = error.message || '';
    const msg = /phone.*disable|unsupported phone provider|phone logins are disabled/i.test(raw)
      ? 'SMS OTP delivery is not enabled in Supabase Phone Auth yet.'
      : /twilio|572002|trial|verified recipient|https?:\/\//i.test(raw)
        ? 'SMS delivery could not reach this number right now. Trial SMS accounts only send to verified recipient numbers, or contact store support.'
        : 'Could not send SMS OTP. Check the phone number format and try again.';
    return NextResponse.json({ ok: false, error: msg }, { status: 400 });
  }

  return NextResponse.json({ ok: true, phone: e164, message: `Verification code sent via SMS to ${e164}.` });
}
