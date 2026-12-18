import { NextResponse, type NextRequest } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { decideRegistration } from '@/lib/users';
import type { Rpc } from '@/lib/ops';
import { adminClient } from '@/db';
import { processEmailOutbox } from '@/lib/email-outbox';
import { scopeWorkloadCandidates, type ScopedStoreRef } from '@/lib/workload';

export async function GET() {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  if (auth.user.role === 'manager') {
    const { data: storesData, error: storesErr } = await sb.from('stores').select('id,store_code,store_name,region');
    if (storesErr) {
      return NextResponse.json({ ok: false, error: 'Could not verify manager approval scope.' }, { status: 403 });
    }
    const scopeCheck = scopeWorkloadCandidates([], auth.user, (storesData ?? []) as ScopedStoreRef[]);
    if (!scopeCheck.ok) {
      return NextResponse.json({ ok: false, error: scopeCheck.error }, { status: 403 });
    }
  }

  const { data, error } = await sb
    .from('registration_requests')
    .select(
      'id,user_id,full_name,email,requested_role,city,requested_region,requested_store_id,reason,status,approved_role,assigned_region,assigned_store_id,decided_by,decided_at,decision_reason,created_at,stores!registration_requests_requested_store_id_fkey(store_code,store_name)',
    )
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) return NextResponse.json({ ok: false, error: 'Unable to load registration requests.' }, { status: 500 });
  return NextResponse.json({ ok: true, requests: data ?? [] });
}

export async function POST(req: NextRequest) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  if (auth.user.role === 'manager') {
    const { data: storesData, error: storesErr } = await sb.from('stores').select('id,store_code,store_name,region');
    if (storesErr) {
      return NextResponse.json({ ok: false, error: 'Could not verify manager approval scope.' }, { status: 403 });
    }
    const scopeCheck = scopeWorkloadCandidates([], auth.user, (storesData ?? []) as ScopedStoreRef[]);
    if (!scopeCheck.ok) {
      return NextResponse.json({ ok: false, error: scopeCheck.error }, { status: 403 });
    }
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const res = await decideRegistration(sb as unknown as Rpc, body);
  if (!res.ok) {
    const status = res.kind === 'permission' ? 403 : res.kind === 'notfound' ? 404 : 400;
    return NextResponse.json({ ok: false, error: res.error }, { status });
  }

  let outbox: { configured: boolean; sent: number; failed: number; deferred: number } | null = null;
  try {
    outbox = await processEmailOutbox(adminClient());
  } catch {
    /* non-fatal */
  }
  return NextResponse.json({ ok: true, request: res.data, outbox });
}
