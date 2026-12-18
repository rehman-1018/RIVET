'use server';
import { revalidatePath } from 'next/cache';
import { serverClient } from '@/lib/supabase/server';
import { authorize, authorizeAdmin } from '@/lib/permissions';
import type { FormState, Rpc } from '@/lib/ops';
import { decideRegistration, adminManageUser, managerManageWorker, updateApprovalPolicy, mapAdminDbError } from '@/lib/users';
import { createStaffInvitation } from '@/lib/invitations';
import { checkRateLimit } from '@/lib/rate-limit';
import { adminClient } from '@/db';
import { processEmailOutbox } from '@/lib/email-outbox';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ConfigSchema } from '@/pipeline';

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : undefined;
};

export async function decideRegistrationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`decide:${auth.user.id}`, { limit: 40, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  const res = await decideRegistration(sb as unknown as Rpc, {
    requestId: str(fd, 'requestId'),
    decision: str(fd, 'decision'),
    approvedRole: str(fd, 'approvedRole'),
    region: str(fd, 'region'),
    storeId: str(fd, 'storeId'),
    reason: str(fd, 'reason'),
  });
  if (!res.ok) return { error: res.error };

  let emailNote = '';
  try {
    const outbox = await processEmailOutbox(adminClient());
    if (!outbox.configured) {
      emailNote = ' (Applicant email queued in email_outbox; configure SMTP to dispatch live emails.)';
    } else if (outbox.failed > 0) {
      emailNote = ' (Applicant email queued for automatic retry after SMTP failure.)';
    }
  } catch {
    /* approval decision already persisted atomically; email retry stays in outbox */
  }

  revalidatePath('/users');
  revalidatePath('/notifications');
  revalidatePath('/', 'layout');
  return {
    ok: true,
    message:
      (str(fd, 'decision') === 'approved' ? 'Account approved and user notified.' : 'Account request rejected.') + emailNote,
  };
}

export async function manageUserAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorizeAdmin(sb);
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`manage-user:${auth.user.id}`, { limit: 40, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  const res = await adminManageUser(sb as unknown as Rpc, {
    userId: str(fd, 'userId'),
    role: str(fd, 'role'),
    accountStatus: str(fd, 'accountStatus'),
    scopeRegion: str(fd, 'scopeRegion'),
    storeId: str(fd, 'storeId'),
    department: str(fd, 'department'),
    isActive: str(fd, 'isActive'),
    reason: str(fd, 'reason'),
    clearScope: str(fd, 'clearScope'),
    designation: str(fd, 'designation'),
  });
  if (!res.ok) return { error: res.error };

  revalidatePath('/users');
  revalidatePath('/workload');
  revalidatePath('/notifications');
  revalidatePath('/', 'layout');
  return { ok: true, message: 'User account updated.' };
}

export async function updatePolicyAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorizeAdmin(sb);
  if (!auth.ok) return { error: auth.error };

  const res = await updateApprovalPolicy(sb as unknown as Rpc, {
    roleName: str(fd, 'roleName'),
    allowManagerApproval: str(fd, 'allowManagerApproval'),
  });
  if (!res.ok) return { error: res.error };

  revalidatePath('/users');
  return { ok: true, message: 'Approval policy updated.' };
}

const StoreInputSchema = z.object({
  storeCode: z.string().trim().regex(/^[A-Za-z0-9_-]{3,16}$/, 'Store code must be 3–16 alphanumeric characters, dashes, or underscores.'),
  storeName: z.string().trim().min(2, 'Store name is required.').max(120),
  region: z.enum(['North', 'South', 'East', 'West', 'Central']),
  city: z.string().trim().min(2, 'City is required.').max(80),
  avgWeeklyFootfall: z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    z.coerce.number().int().min(100).max(250000).optional(),
  ),
});

export async function manageStoreAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorizeAdmin(sb);
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`manage-store:${auth.user.id}`, { limit: 30, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  const parsed = StoreInputSchema.safeParse({
    storeCode: str(fd, 'storeCode')?.toUpperCase(),
    storeName: str(fd, 'storeName'),
    region: str(fd, 'region'),
    city: str(fd, 'city'),
    avgWeeklyFootfall: str(fd, 'avgWeeklyFootfall'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid store fields.' };

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role key is missing; cannot update store registry.' };
  }

  // Strictly bind store creation/update to the Company Admin's own verified company_id
  const { data: actorRow } = await admin.from('users').select('company_id').eq('id', auth.user.id).maybeSingle();
  const companyId = (actorRow as { company_id?: string | null } | null)?.company_id ?? auth.user.company_id ?? null;
  if (!companyId) {
    return { error: 'Your administrator account is not linked to a company workspace.' };
  }

  const d = parsed.data;
  const { data: existing } = await admin
    .from('stores')
    .select('id,qr_token,company_id')
    .eq('company_id', companyId)
    .eq('store_code', d.storeCode)
    .maybeSingle();

  const qrToken =
    (existing as { qr_token?: string | null } | null)?.qr_token ??
    `QR-${d.storeCode}-${randomBytes(4).toString('hex').toUpperCase()}`;

  const payload: Record<string, unknown> = {
    company_id: companyId,
    store_code: d.storeCode,
    store_name: d.storeName,
    region: d.region,
    city: d.city,
    qr_token: qrToken,
    is_synthetic: false,
  };
  if (d.avgWeeklyFootfall !== undefined) {
    payload.avg_weekly_footfall = d.avgWeeklyFootfall;
  }

  const { error } = existing
    ? await admin.from('stores').update(payload).eq('id', (existing as { id: string }).id).eq('company_id', companyId)
    : await admin.from('stores').insert(payload);

  if (error) return { error: `Store update failed: ${error.message}` };

  revalidatePath('/settings');
  revalidatePath('/users');
  revalidatePath('/radar');
  revalidatePath('/portal');
  revalidatePath('/dashboard');
  return { ok: true, message: `Store ${d.storeCode} saved with QR link /qr/${qrToken}.` };
}

export async function updateDetectionConfigAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorizeAdmin(sb);
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`det-cfg:${auth.user.id}`, { limit: 20, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  const parsed = ConfigSchema.safeParse({
    minEvidence: Number(str(fd, 'minEvidence')),
    windowH: Number(str(fd, 'windowH')),
    gapH: Number(str(fd, 'gapH')),
    baselineDays: Number(str(fd, 'baselineDays')),
    minHistoryDays: Number(str(fd, 'minHistoryDays')),
    conventionalThreshold: Number(str(fd, 'conventionalThreshold')),
    nearDupSim: Number(str(fd, 'nearDupSim')),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid detection thresholds.' };

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role key is missing; cannot update detection config.' };
  }

  const { error } = await admin
    .from('detection_config')
    .upsert({ key: 'detection', value: parsed.data }, { onConflict: 'key' });

  if (error) return { error: `Threshold update failed: ${error.message}` };

  revalidatePath('/settings');
  revalidatePath('/ingestion');
  return { ok: true, message: 'Detection thresholds saved.' };
}

export async function createInvitationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`invite-create:${auth.user.id}`, { limit: 30, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  let admin = null;
  try {
    admin = adminClient();
  } catch {
    admin = null;
  }

  const res = await createStaffInvitation(sb, admin, {
    email: str(fd, 'email'),
    phone: str(fd, 'phone'),
    assignedRole: str(fd, 'assignedRole'),
    storeId: str(fd, 'storeId'),
    designation: str(fd, 'designation'),
    expiresInDays: str(fd, 'expiresInDays') ?? '7',
  });
  if (!res.ok) return { error: res.error };

  revalidatePath('/users');
  return {
    ok: true,
    message: `Invitation created. Share link: ${res.inviteUrl ?? ''}`,
    data: { inviteUrl: res.inviteUrl, invitation: res.invitation },
  } as FormState;
}

export async function revokeInvitationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const id = str(fd, 'invitationId');
  if (!id) return { error: 'Missing invitation identifier.' };

  const { error } = await sb.rpc('revoke_invitation', { p_invitation_id: id });
  if (error) return { error: mapAdminDbError(error).error };

  revalidatePath('/users');
  return { ok: true, message: 'Invitation revoked.' };
}

export async function managerManageWorkerAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const rl = checkRateLimit(`mgr-worker:${auth.user.id}`, { limit: 30, windowMs: 60_000 });
  if (!rl.ok) return { error: `Rate limit reached. Retry in ${rl.retryAfterSec}s.` };

  const res = await managerManageWorker(sb as unknown as Rpc, {
    userId: str(fd, 'userId'),
    accountStatus: str(fd, 'accountStatus'),
    reason: str(fd, 'reason'),
  });
  if (!res.ok) return { error: res.error };

  revalidatePath('/users');
  revalidatePath('/workload');
  return { ok: true, message: 'Store worker status updated.' };
}
