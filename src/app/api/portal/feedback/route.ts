import { NextResponse, type NextRequest } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { currentProfile, getAuthUser } from '@/lib/permissions';
import { supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed } from '@/lib/rate-limit';
import { submitCustomerFeedback } from '@/lib/portal-feedback';
import { isSchemaMissingError } from '@/lib/users';

async function requireApprovedCustomer() {
  const sb = await serverClient();
  const [{ data: auth }, profile] = await Promise.all([getAuthUser(sb), currentProfile(sb)]);
  if (!auth?.user) {
    return { ok: false as const, response: NextResponse.json({ ok: false, error: 'Please sign in first.' }, { status: 401 }) };
  }
  if (!profile) {
    return {
      ok: false as const,
      response: NextResponse.json({ ok: false, error: 'No RIVET customer profile exists for this account.' }, { status: 403 }),
    };
  }
  if (profile.account_type !== 'customer') {
    return {
      ok: false as const,
      response: NextResponse.json({ ok: false, error: 'Only Customer Portal accounts can access customer feedback.' }, { status: 403 }),
    };
  }
  if (profile.account_status !== 'approved' || !profile.is_active) {
    return {
      ok: false as const,
      response: NextResponse.json({ ok: false, error: 'Your customer account is not active.' }, { status: 403 }),
    };
  }
  const { data: custRow } = await sb
    .from('customers')
    .select('phone_verified,phone_e164')
    .eq('user_id', profile.id)
    .maybeSingle();
  const phoneVerified = Boolean((custRow as { phone_verified?: boolean } | null)?.phone_verified);
  const verifiedPhone = (custRow as { phone_e164?: string | null } | null)?.phone_e164 ?? null;

  if (!profile.email_verified && !phoneVerified) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { ok: false, error: 'Verify your email address or phone OTP before submitting feedback.' },
        { status: 403 },
      ),
    };
  }
  return { ok: true as const, sb, profile, phoneE164: phoneVerified ? verifiedPhone : null };
}

export async function GET() {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const gate = await requireApprovedCustomer();
  if (!gate.ok) return gate.response;

  // Prefer customer-safe RPC returning non-PII incident resolution summary; fall back cleanly if migration 20261217 is unapplied
  const rpcRes = await gate.sb.rpc('list_customer_submissions_with_status');
  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    const mapped = (rpcRes.data as any[]).map((r) => ({
      id: r.id,
      tracking_code: r.tracking_code ?? null,
      store_id: r.store_id,
      city: r.city,
      original_text: r.original_text,
      rating: r.rating,
      optional_category: r.optional_category ?? null,
      processing_status: r.processing_status,
      created_at: r.created_at,
      incident_status: r.incident_status ?? null,
      incident_resolved_at: r.incident_resolved_at ?? null,
      incident_summary_status: r.incident_summary_status ?? null,
      stores: r.store_code ? { store_code: r.store_code, store_name: r.store_name } : null,
    }));
    return NextResponse.json({ ok: true, submissions: mapped });
  }

  // Fallback runs strictly under caller session RLS (customer_submissions_own_select: customer_id = auth.uid())
  const { data, error } = await gate.sb
    .from('customer_submissions')
    .select('id,tracking_code,store_id,city,original_text,rating,optional_category,processing_status,created_at,stores(store_code,store_name)')
    .eq('customer_id', gate.profile.id)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    if (isSchemaMissingError(error)) {
      return NextResponse.json({ ok: false, error: 'Customer portal tables are not initialized on this database yet.' }, { status: 503 });
    }
    return NextResponse.json({ ok: false, error: 'Unable to load your submissions.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, submissions: data ?? [] });
}

export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const gate = await requireApprovedCustomer();
  if (!gate.ok) return gate.response;

  const rl = await checkRateLimitDistributed(`portal-sub:${gate.profile.id}`, { limit: 15, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Rate limit reached. Please wait ${rl.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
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
    return NextResponse.json({ ok: false, error: 'Server processing credentials are missing.' }, { status: 503 });
  }

  const res = await submitCustomerFeedback(
    admin,
    {
      id: gate.profile.id,
      name: gate.profile.name,
      email: gate.profile.email || '',
      city: gate.profile.city,
      phoneE164: gate.phoneE164,
    },
    body,
  );

  if (!res.ok) {
    return NextResponse.json(res, { status: 400 });
  }
  return NextResponse.json(res, { status: res.duplicateOfExisting ? 200 : 201 });
}
