import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { appBaseUrl, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';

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
  const parsed = z
    .object({
      email: z.string().trim().email(),
      next: z.string().optional(),
    })
    .safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Provide a valid email address.' }, { status: 400 });
  }

  const ip = clientIpFromHeaders(req.headers, 'api-resend');
  const rl = await checkRateLimitDistributed(`api-resend:${ip}:${parsed.data.email.toLowerCase()}`, { limit: 4, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Please wait ${rl.retryAfterSec}s before retrying.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  const next = parsed.data.next?.startsWith('/portal') ? '/portal' : '/dashboard';
  const sb = await serverClient();
  const { error } = await sb.auth.resend({
    type: 'signup',
    email: parsed.data.email.toLowerCase(),
    options: { emailRedirectTo: `${appBaseUrl(req.nextUrl.origin)}/auth/callback?next=${encodeURIComponent(next)}` },
  });

  if (error) {
    return NextResponse.json(
      { ok: false, error: 'Unable to send verification email. Check Supabase Auth SMTP settings or wait before retrying.' },
      { status: 400 },
    );
  }
  return NextResponse.json({ ok: true, message: 'Verification email dispatched. Check your inbox.' });
}
