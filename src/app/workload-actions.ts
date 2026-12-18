'use server';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { authorize, authorizeAdmin, type CurrentUser } from '@/lib/permissions';
import type { FormState, Rpc } from '@/lib/ops';
import { executeWorkloadBatch, scopeWorkloadCandidates, WorkloadSchemas, type ScopedStoreRef, type WorkloadCandidate } from '@/lib/workload';
import { mapAdminDbError } from '@/lib/users';

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : undefined;
};

async function verifyManagerScope(
  sb: Awaited<ReturnType<typeof serverClient>>,
  user: CurrentUser,
): Promise<{ ok: true; stores: ScopedStoreRef[] } | { ok: false; error: string }> {
  const { data: storesData, error: storesErr } = await sb.from('stores').select('id,store_code,store_name,region');
  if (storesErr) return { ok: false, error: 'Could not verify manager workload scope.' };
  const stores = (storesData ?? []) as ScopedStoreRef[];
  if (user.role === 'manager') {
    const scopeCheck = scopeWorkloadCandidates([], user, stores);
    if (!scopeCheck.ok) return { ok: false, error: scopeCheck.error };
  }
  return { ok: true, stores };
}

export async function runWorkloadBatchAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const scope = await verifyManagerScope(sb, auth.user);
  if (!scope.ok) return { error: scope.error };

  const parsed = WorkloadSchemas.runBatch.safeParse({
    mode: str(fd, 'mode') ?? 'recommended',
    limit: str(fd, 'limit') ?? '50',
    includeActions: str(fd, 'includeActions') ?? 'true',
  });
  if (!parsed.success) {
    return { error: parsed.error.issues.map((i) => i.message).join('; ') };
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role key is not configured for batch workload processing.' };
  }

  try {
    const out = await executeWorkloadBatch(sb, admin, auth.user.id, parsed.data);
    revalidatePath('/workload');
    revalidatePath('/dashboard');
    revalidatePath('/resolve');
    revalidatePath('/incidents');
    revalidatePath('/notifications');
    return {
      ok: true,
      message: `Processed ${out.totalItems} item(s): ${out.assignedCount} auto-assigned, ${out.recommendedCount} recommended, ${out.failedCount} failed.`,
    };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function acceptRecommendationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const scope = await verifyManagerScope(sb, auth.user);
  if (!scope.ok) return { error: scope.error };

  const parsed = WorkloadSchemas.decideRec.safeParse({
    recommendationId: str(fd, 'recommendationId'),
    assigneeId: str(fd, 'assigneeId') || undefined,
  });
  if (!parsed.success) return { error: 'Invalid recommendation selection.' };

  const { data: rec, error: fetchErr } = await sb
    .from('workload_recommendations')
    .select('id,target_type,incident_id,action_id,recommended_user_id,reason,status')
    .eq('id', parsed.data.recommendationId)
    .maybeSingle();

  if (fetchErr || !rec) return { error: 'Recommendation not found or outside your scope.' };
  const r = rec as any;
  const assignee = parsed.data.assigneeId ?? r.recommended_user_id;
  if (!assignee) return { error: 'Select an eligible assignee.' };

  // Defense-in-depth for managers: ensure chosen assignee (including custom UI overrides) sits strictly inside caller scope.
  if (auth.user.role === 'manager') {
    const { data: candRow, error: candErr } = await sb
      .from('users')
      .select('id,name,role,account_status,is_active,scope_region,store_id,department')
      .eq('id', assignee)
      .maybeSingle();
    if (candErr || !candRow) {
      return { error: 'Selected assignee is outside your authorized store or region scope.' };
    }
    const cand: WorkloadCandidate = { ...(candRow as any), skills: [] };
    const scopedCand = scopeWorkloadCandidates([cand], auth.user, scope.stores);
    if (!scopedCand.ok || scopedCand.candidates.length === 0) {
      return { error: 'Selected assignee is outside your authorized store or region scope.' };
    }
  }

  const targetId = r.target_type === 'incident' ? r.incident_id : r.action_id;
  const { error } = await (sb as unknown as Rpc).rpc('apply_workload_assignment', {
    p_target_type: r.target_type,
    p_target_id: targetId,
    p_assignee: assignee,
    p_reason: r.reason,
    p_recommendation_id: r.id,
    p_force: true,
  });
  if (error) return { error: mapAdminDbError(error).error };

  revalidatePath('/workload');
  revalidatePath('/dashboard');
  revalidatePath('/resolve');
  revalidatePath('/incidents');
  revalidatePath('/notifications');
  return { ok: true, message: 'Assignment applied and recipient notified.' };
}

export async function rejectRecommendationAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const scope = await verifyManagerScope(sb, auth.user);
  if (!scope.ok) return { error: scope.error };

  const idParsed = z.guid().safeParse(str(fd, 'recommendationId'));
  if (!idParsed.success) return { error: 'Invalid recommendation ID.' };
  const id = idParsed.data;

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role credentials are missing.' };
  }

  // Ensure the caller can actually see this recommendation under RLS first
  const { data: visible, error: visErr } = await sb
    .from('workload_recommendations')
    .select('id,status')
    .eq('id', id)
    .maybeSingle();
  if (visErr || !visible) return { error: 'Not permitted or recommendation not found.' };
  if ((visible as { status?: string }).status !== 'pending') {
    return { error: 'This recommendation has already been decided.' };
  }

  const { error: updErr } = await admin
    .from('workload_recommendations')
    .update({ status: 'rejected', decided_by: auth.user.id, decided_at: new Date().toISOString() })
    .eq('id', id)
    .eq('status', 'pending');
  if (updErr) return { error: 'Could not dismiss recommendation. Please retry.' };

  revalidatePath('/workload');
  return { ok: true, message: 'Recommendation dismissed.' };
}

export async function retryFailedAssignmentsAction(_: FormState): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok) return { error: auth.error };

  const scope = await verifyManagerScope(sb, auth.user);
  if (!scope.ok) return { error: scope.error };

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role credentials are missing.' };
  }

  const { data: failed, error: failedErr } = await sb
    .from('workload_recommendations')
    .select('id,target_type,incident_id,action_id,recommended_user_id,reason')
    .eq('status', 'failed')
    .limit(50);

  if (failedErr) return { error: 'Could not load failed workload recommendations.' };
  const rows = (failed ?? []) as any[];
  if (!rows.length) return { ok: true, message: 'No failed assignments to retry.' };

  let allowedUserIds: Set<string> | null = null;
  if (auth.user.role === 'manager') {
    const recUserIds = [...new Set(rows.map((r) => r.recommended_user_id).filter(Boolean))];
    if (recUserIds.length > 0) {
      const { data: uRows } = await sb
        .from('users')
        .select('id,name,role,account_status,is_active,scope_region,store_id,department')
        .in('id', recUserIds);
      const cands: WorkloadCandidate[] = ((uRows ?? []) as any[]).map((u) => ({ ...u, skills: [] }));
      const scoped = scopeWorkloadCandidates(cands, auth.user, scope.stores);
      allowedUserIds = new Set(scoped.ok ? scoped.candidates.map((c) => c.id) : []);
    } else {
      allowedUserIds = new Set();
    }
  }

  let okCount = 0;
  let stillFailed = 0;
  for (const r of rows) {
    if (!r.recommended_user_id || (allowedUserIds && !allowedUserIds.has(r.recommended_user_id))) {
      stillFailed += 1;
      continue;
    }
    const targetId = r.target_type === 'incident' ? r.incident_id : r.action_id;
    const { error } = await (sb as unknown as Rpc).rpc('apply_workload_assignment', {
      p_target_type: r.target_type,
      p_target_id: targetId,
      p_assignee: r.recommended_user_id,
      p_reason: r.reason,
      p_recommendation_id: r.id,
      p_force: false,
    });
    if (error) {
      stillFailed += 1;
      await admin
        .from('workload_recommendations')
        .update({ error_message: mapAdminDbError(error).error })
        .eq('id', r.id);
    } else {
      okCount += 1;
    }
  }

  revalidatePath('/workload');
  revalidatePath('/resolve');
  revalidatePath('/notifications');
  return {
    ok: true,
    message: `Retried ${rows.length} failed assignment(s): ${okCount} succeeded, ${stillFailed} still failed.`,
  };
}

export async function updateWorkloadConfigAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const auth = await authorizeAdmin(sb);
  if (!auth.ok) return { error: auth.error };

  const parsed = WorkloadSchemas.config.safeParse({
    mode: str(fd, 'mode'),
    autoAssignCritical: str(fd, 'autoAssignCritical') ?? 'false',
    maxBatchSize: str(fd, 'maxBatchSize') ?? '50',
  });
  if (!parsed.success) return { error: 'Invalid workload configuration values.' };

  let admin;
  try {
    admin = adminClient();
  } catch {
    return { error: 'Server service-role credentials are missing.' };
  }

  const { error } = await admin.from('workload_config').upsert({
    key: 'default',
    mode: parsed.data.mode,
    auto_assign_critical: parsed.data.autoAssignCritical,
    max_batch_size: parsed.data.maxBatchSize,
    updated_by: auth.user.id,
    updated_at: new Date().toISOString(),
  });
  if (error) return { error: mapAdminDbError(error).error };

  revalidatePath('/workload');
  return { ok: true, message: 'Workload distribution settings updated.' };
}
