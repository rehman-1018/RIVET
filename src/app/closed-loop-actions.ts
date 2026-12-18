'use server';
import { revalidatePath } from 'next/cache';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import {
  decideActionRecommendation,
  reviewRecurrenceLink,
  type FormState,
  type Result,
  type Rpc,
} from '@/lib/ops';
import { closedLoopEnabled } from '@/lib/env';
import { CLOSED_LOOP_DISABLED_REASON } from '@/lib/closed-loop/config';

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : undefined;
};

const done = (r: Result, ok: string, paths: string[]): FormState => {
  if (!r.ok) return { error: r.error };
  paths.forEach((p) => revalidatePath(p));
  return { ok: true, message: ok };
};

export async function reviewRecurrenceAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!closedLoopEnabled()) return { error: CLOSED_LOOP_DISABLED_REASON };
  const sb = await serverClient();
  const a = await authorize(sb, 'manage');
  if (!a.ok) return { error: a.error };
  const r = await reviewRecurrenceLink(sb as unknown as Rpc, {
    linkId: str(fd, 'linkId'),
    decision: str(fd, 'decision'),
    reopenPrior: str(fd, 'reopenPrior') === 'true',
    reason: str(fd, 'reason'),
  });
  return done(r, str(fd, 'decision') === 'confirmed' ? 'Recurrence review recorded.' : 'Recurrence candidate dismissed.', [
    '/signals',
    '/replay',
    '/radar',
    '/incidents',
    `/incidents/${str(fd, 'incidentId') ?? ''}`,
  ]);
}

export async function decideRecommendationAction(_: FormState, fd: FormData): Promise<FormState> {
  if (!closedLoopEnabled()) return { error: CLOSED_LOOP_DISABLED_REASON };
  const sb = await serverClient();
  const a = await authorize(sb, 'manage');
  if (!a.ok) return { error: a.error };
  const r = await decideActionRecommendation(sb as unknown as Rpc, {
    recommendationId: str(fd, 'recommendationId'),
    decision: str(fd, 'decision'),
    assigneeId: str(fd, 'assigneeId'),
    priority: str(fd, 'priority'),
    dueDate: str(fd, 'dueDate'),
    note: str(fd, 'note'),
  });
  return done(
    r,
    str(fd, 'decision') === 'approved' ? 'Recommendation approved and corrective action created.' : 'Recommendation dismissed.',
    ['/resolve', '/dashboard', '/brief', '/incidents', `/incidents/${str(fd, 'incidentId') ?? ''}`, '/notifications'],
  );
}
