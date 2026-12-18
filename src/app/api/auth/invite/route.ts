import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { missingEnv, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { inspectInvitationToken } from '@/lib/invitations';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!supabaseConfigured() || missingEnv().length > 0) {
    return NextResponse.json({ ok: false, status: 'not_found', error: 'Invitation inspection unavailable.' }, { status: 503 });
  }
  const ip = clientIpFromHeaders(req.headers, 'invite-inspect');
  const rl = await checkRateLimitDistributed(`invite-inspect:${ip}`, { limit: 30, windowMs: 60_000 });
  if (!rl.ok) {
    return NextResponse.json({ ok: false, status: 'not_found', error: 'Too many requests.' }, { status: 429 });
  }

  const token = req.nextUrl.searchParams.get('token') ?? '';
  const res = await inspectInvitationToken(adminClient(), token);
  const status = res.ok ? 200 : res.status === 'not_found' ? 404 : 400;
  return NextResponse.json(res, { status });
}
