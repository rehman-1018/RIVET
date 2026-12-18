import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { normalizeE164, PhoneVerifySchema, promotePhoneCustomerWithAdmin } from '@/lib/portal-otp';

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

  const parsed = PhoneVerifySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid OTP submission.' }, { status: 400 });
  }

  let e164: string;
  try {
    e164 = normalizeE164(parsed.data.countryCode, parsed.data.phone);
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 400 });
  }

  const ip = clientIpFromHeaders(req.headers);
  const [rlPhone, rlIp] = await Promise.all([
    checkRateLimitDistributed(`otp-verify:${e164}`, { limit: 8, windowMs: 10 * 60_000 }),
    checkRateLimitDistributed(`otp-verify-ip:${ip}`, { limit: 20, windowMs: 10 * 60_000 }),
  ]);
  if (!rlPhone.ok || !rlIp.ok) {
    const wait = Math.max(!rlPhone.ok ? rlPhone.retryAfterSec ?? 0 : 0, !rlIp.ok ? rlIp.retryAfterSec ?? 0 : 0, 30);
    return NextResponse.json(
      { ok: false, error: `Too many OTP attempts. Wait ${wait}s.` },
      { status: 429, headers: { 'Retry-After': String(wait) } },
    );
  }

  const pendingCookies: { name: string; value: string; options?: any }[] = [];
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => {
        pendingCookies.push(...list);
      },
    },
  });

  const { data, error } = await sb.auth.verifyOtp({
    phone: e164,
    token: parsed.data.token,
    type: 'sms',
  });

  if (error || !data.user) {
    return NextResponse.json({ ok: false, error: error?.message || 'Invalid or expired OTP code.' }, { status: 401 });
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Server registration credentials are missing.' }, { status: 503 });
  }

  const confirmedAt =
    data.user.phone_confirmed_at ??
    (typeof data.user.phone === 'string' && data.user.phone.replace(/[^\d+]/g, '') === e164 && data.session
      ? new Date().toISOString()
      : null);

  const promo = await promotePhoneCustomerWithAdmin(admin, {
    userId: data.user.id,
    phoneE164: e164,
    phoneConfirmedAt: confirmedAt,
    fullName: parsed.data.fullName,
    city: parsed.data.city,
    smsOptIn: parsed.data.smsOptIn,
  });

  if (!promo.ok) {
    await sb.auth.signOut();
    return NextResponse.json({ ok: false, error: promo.error }, { status: promo.code === 'staff_crossover' ? 403 : 500 });
  }

  const res = NextResponse.json({ ok: true, phone: e164 });
  for (const c of pendingCookies) {
    res.cookies.set(c.name, c.value, c.options);
  }
  return res;
}
