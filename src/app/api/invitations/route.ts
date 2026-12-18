import { NextResponse, type NextRequest } from 'next/server';
import { adminClient } from '@/db';
import { authorize } from '@/lib/permissions';
import { createStaffInvitation } from '@/lib/invitations';
import { mapAdminDbError } from '@/lib/users';
import { serverClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  const { data, error } = await sb
    .from('invitations')
    .select(
      'id,company_id,store_id,invited_email,invited_phone,assigned_role,designation,expires_at,accepted_at,revoked_at,created_at,stores(store_code,store_name,city)',
    )
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    return NextResponse.json({ ok: false, error: 'Unable to load invitations.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, invitations: data ?? [] });
}

export async function POST(req: NextRequest) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  let admin = null;
  try {
    admin = adminClient();
  } catch {
    admin = null;
  }

  const res = await createStaffInvitation(sb, admin, body);
  if (!res.ok) {
    const status = /not permitted|outside|manager|escalat|scope|mismatch/i.test(res.error ?? '') ? 403 : 400;
    return NextResponse.json({ ok: false, error: res.error }, { status });
  }
  return NextResponse.json({ ok: true, invitation: res.invitation, inviteUrl: res.inviteUrl });
}

export async function DELETE(req: NextRequest) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  const id = req.nextUrl.searchParams.get('id');
  if (!id) return NextResponse.json({ ok: false, error: 'Missing invitation ID.' }, { status: 400 });

  const { error } = await sb.rpc('revoke_invitation', { p_invitation_id: id });
  if (error) {
    const mapped = mapAdminDbError(error);
    return NextResponse.json({ ok: false, error: mapped.error }, { status: mapped.kind === 'permission' ? 403 : 400 });
  }
  return NextResponse.json({ ok: true });
}
