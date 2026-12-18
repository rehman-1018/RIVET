'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { acknowledgeNotification, type FormState, type Rpc } from '@/lib/ops';

export async function markNotificationsReadAction(_: FormState, fd: FormData): Promise<FormState> {
  const ids = z.array(z.string().uuid()).min(1).max(200).safeParse(fd.getAll('id'));
  if (!ids.success) {
    return { error: 'No valid notifications selected to mark as read.' };
  }

  const sb = await serverClient();
  const { data } = await sb.auth.getUser();
  if (!data?.user) {
    return { error: 'You are not signed in.' };
  }

  const { error } = await sb
    .from('notification_reads')
    .upsert(
      ids.data.map((id) => ({ notification_id: id, user_id: data.user!.id })),
      { onConflict: 'notification_id,user_id', ignoreDuplicates: true },
    );

  if (error) {
    return { error: 'Could not mark notifications as read. Please retry.' };
  }

  revalidatePath('/', 'layout');
  revalidatePath('/notifications');
  return {
    ok: true,
    message: `Marked ${ids.data.length} notification${ids.data.length === 1 ? '' : 's'} as read.`,
  };
}

export async function acknowledgeNotificationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) {
    return { error: auth.error };
  }

  const notificationId = fd.get('notificationId');
  const res = await acknowledgeNotification(sb as unknown as Rpc, {
    notificationId: typeof notificationId === 'string' ? notificationId : undefined,
  });

  if (!res.ok) {
    return { error: res.error };
  }

  revalidatePath('/', 'layout');
  revalidatePath('/notifications');
  return { ok: true, message: 'Alert acknowledged.' };
}
