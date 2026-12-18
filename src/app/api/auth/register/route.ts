import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { registerUserAccount } from '@/lib/auth-register';
import { clientIpFromHeaders } from '@/lib/rate-limit';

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
  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Server registration credentials are not configured.' },
      { status: 503 },
    );
  }
  const ip = clientIpFromHeaders(req.headers, 'local');
  const res = await registerUserAccount(admin, body, ip);
  const status = res.ok ? 201 : /too many/i.test(res.error ?? '') ? 429 : 400;
  return NextResponse.json(res, { status });
}
