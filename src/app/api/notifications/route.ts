import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile, toCurrentUser } from '@/lib/permissions';
import { isMissingColumnError, isSchemaFeatureMissing, markSchemaFeatureMissing } from '@/lib/schema-probe';

const NOTIF_META_FEATURE = 'notifications.extended';

async function requireStaffNotificationsUser() {
  const sb = await serverClient();
  const profile = await currentProfile(sb);
  const staff = toCurrentUser(profile);
  if (!profile) {
    return { ok: false as const, response: NextResponse.json({ ok: false, error: 'Not signed in.' }, { status: 401 }) };
  }
  if (!staff) {
    return {
      ok: false as const,
      response: NextResponse.json({ ok: false, error: 'Authorized active staff access is required for notifications.' }, { status: 403 }),
    };
  }
  return { ok: true as const, sb, user: staff };
}

export async function GET() {
  const gate = await requireStaffNotificationsUser();
  if (!gate.ok) return gate.response;
  const { sb, user } = gate;

  const cols = isSchemaFeatureMissing(NOTIF_META_FEATURE)
    ? 'id,title,body,type,incident_id,action_id,created_at,emergency,action_required'
    : 'id,title,body,type,incident_id,action_id,request_id,created_at,emergency,action_required,metadata';

  const [notesRes, readsRes] = await Promise.all([
    sb
      .from('notifications')
      .select(cols)
      .order('created_at', { ascending: false })
      .limit(50),
    sb.from('notification_reads').select('notification_id,acknowledged_at').eq('user_id', user.id),
  ]);

  let { data: notes, error } = notesRes;
  if (error && isMissingColumnError(error)) {
    markSchemaFeatureMissing(NOTIF_META_FEATURE);
    const fb = await sb
      .from('notifications')
      .select('id,title,body,type,incident_id,action_id,created_at,emergency,action_required')
      .order('created_at', { ascending: false })
      .limit(50);
    notes = fb.data as any;
    error = fb.error;
  }

  if (error || readsRes.error) {
    return NextResponse.json({ ok: false, error: 'Unable to load notifications right now.' }, { status: 500 });
  }
  const readMap = new Map((readsRes.data ?? []).map((r: any) => [r.notification_id, !!r.acknowledged_at]));
  const items = (notes ?? []).map((n: any) => ({
    ...n,
    read: readMap.has(n.id),
    acknowledged: readMap.get(n.id) === true,
  }));
  const unreadCount = items.filter((i) => !i.read && !i.acknowledged).length;

  return NextResponse.json({ ok: true, unreadCount, notifications: items });
}

export async function PATCH(req: NextRequest) {
  const gate = await requireStaffNotificationsUser();
  if (!gate.ok) return gate.response;
  const { sb, user } = gate;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON.' }, { status: 400 });
  }
  const parsed = z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).safeParse(body);
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'Provide valid notification IDs.' }, { status: 400 });

  const { error } = await sb
    .from('notification_reads')
    .upsert(
      parsed.data.ids.map((id) => ({ notification_id: id, user_id: user.id })),
      { onConflict: 'notification_id,user_id', ignoreDuplicates: true },
    );
  if (error) return NextResponse.json({ ok: false, error: 'Unable to update notifications right now.' }, { status: 500 });
  return NextResponse.json({ ok: true });
}
