import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { authorize } from '@/lib/permissions';
import { upsertSupplierOp } from '@/lib/inventory-actions';

export async function GET() {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  if (!auth.user.company_id) return NextResponse.json({ ok: false, error: 'Company scope required.' }, { status: 403 });

  const { data, error } = await sb.from('suppliers').select('*').order('name', { ascending: true }).limit(200);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
  return NextResponse.json({ ok: true, suppliers: data ?? [] });
}

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }
  const res = await upsertSupplierOp(adminClient(), auth.user, body);
  return NextResponse.json(res.ok ? { ok: true, supplier: res.data } : { ok: false, error: res.error }, { status: res.status });
}

export async function PATCH(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }
  const res = await upsertSupplierOp(adminClient(), auth.user, body);
  return NextResponse.json(res.ok ? { ok: true, supplier: res.data } : { ok: false, error: res.error }, { status: res.status });
}
