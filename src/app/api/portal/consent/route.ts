import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile, getAuthUser } from '@/lib/permissions';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed } from '@/lib/rate-limit';

const ConsentSchema = z.object({
  smsOptIn: z.boolean(),
});

export async function PATCH(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }

  const sb = await serverClient();
  const [{ data: auth }, profile] = await Promise.all([getAuthUser(sb), currentProfile(sb)]);
  if (!auth?.user) {
    return NextResponse.json({ ok: false, error: 'Your session expired. Sign in again to update preferences.' }, { status: 401 });
  }
  if (!profile || profile.account_type !== 'customer' || profile.account_status !== 'approved' || !profile.is_active) {
    return NextResponse.json({ ok: false, error: 'Customer profile required.' }, { status: 403 });
  }

  const rl = await checkRateLimitDistributed(`portal-consent:${profile.id}`, { limit: 20, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Please wait ${rl.retryAfterSec}s before updating SMS preferences again.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ConsentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Invalid smsOptIn preference.' }, { status: 400 });
  }

  // Runs under authenticated caller RLS (`customers_update`: user_id = auth.uid(); protected columns trigger preserves phone_verified)
  const { error } = await sb
    .from('customers')
    .update({ sms_opt_in: parsed.data.smsOptIn })
    .eq('user_id', profile.id);

  if (error) {
    return NextResponse.json({ ok: false, error: 'Could not update SMS notification preference.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, smsOptIn: parsed.data.smsOptIn });
}
