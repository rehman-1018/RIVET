import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile } from '@/lib/permissions';
import { loadIncidentTrackingThread, postStaffTrackingMessage } from '@/lib/customer-tracking-staff';

const PostStaffMsgSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('message').optional().default('message'),
    trackingCode: z.string().trim().max(32).optional(),
    visibility: z.enum(['public', 'internal']),
    message: z.string().trim().min(2, 'Enter a reply or internal note (min 2 chars).').max(2000),
  }),
  z.object({
    mode: z.literal('toggle_public_handler'),
    publicHandlerNames: z.boolean(),
  }),
]);

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const { id } = await context.params;
  const sb = await serverClient();
  const profile = await currentProfile(sb);
  if (!profile || profile.account_type !== 'staff' || profile.account_status !== 'approved' || !profile.is_active) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }

  const { data: inc, error: incErr } = await sb
    .from('incidents')
    .select('id,store_id')
    .eq('id', id)
    .maybeSingle();

  if (incErr || !inc) {
    return NextResponse.json({ ok: false, error: 'Incident not found or access denied.' }, { status: 404 });
  }

  const thread = await loadIncidentTrackingThread(adminClient(), {
    incidentId: inc.id as string,
    companyId: profile.company_id ?? null,
    storeId: inc.store_id as string,
  });

  return NextResponse.json({ ok: true, thread }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const { id } = await context.params;
  const sb = await serverClient();
  const profile = await currentProfile(sb);
  if (!profile || profile.account_type !== 'staff' || profile.account_status !== 'approved' || !profile.is_active) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const normalized =
    raw && typeof raw === 'object' && !('mode' in raw)
      ? { mode: 'message', ...(raw as Record<string, unknown>) }
      : raw;

  const parsed = PostStaffMsgSchema.safeParse(normalized);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid request payload.' },
      { status: 400 },
    );
  }

  const admin = adminClient();

  if (parsed.data.mode === 'toggle_public_handler') {
    if (profile.role !== 'admin') {
      return NextResponse.json({ ok: false, error: 'Only a Company Admin can change handler display settings.' }, { status: 403 });
    }
    const { data: inc } = await sb.from('incidents').select('id,store_id').eq('id', id).maybeSingle();
    if (!inc) {
      return NextResponse.json({ ok: false, error: 'Incident not found or access denied.' }, { status: 404 });
    }
    const storeRow = await admin.from('stores').select('company_id').eq('id', inc.store_id as string).maybeSingle();
    const targetCompanyId = (storeRow.data as { company_id?: string | null } | null)?.company_id ?? profile.company_id;
    if (!targetCompanyId) {
      return NextResponse.json({ ok: false, error: 'No company associated with this incident.' }, { status: 400 });
    }
    const upd = await admin
      .from('companies')
      .update({ public_handler_names: parsed.data.publicHandlerNames })
      .eq('id', targetCompanyId);
    if (upd.error) {
      return NextResponse.json({ ok: false, error: 'Could not update company handler display setting.' }, { status: 500 });
    }
    const thread = await loadIncidentTrackingThread(admin, {
      incidentId: id,
      companyId: targetCompanyId,
      storeId: inc.store_id as string,
    });
    return NextResponse.json({ ok: true, thread });
  }

  const res = await postStaffTrackingMessage(sb, admin, profile, {
    incidentId: id,
    trackingCode: parsed.data.trackingCode,
    visibility: parsed.data.visibility,
    body: parsed.data.message,
  });

  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
  }

  const { data: inc } = await sb.from('incidents').select('store_id').eq('id', id).maybeSingle();
  const thread = await loadIncidentTrackingThread(admin, {
    incidentId: id,
    companyId: profile.company_id ?? null,
    storeId: (inc as { store_id?: string | null } | null)?.store_id ?? null,
  });

  return NextResponse.json({ ok: true, created: res.message, thread }, { status: 201 });
}
