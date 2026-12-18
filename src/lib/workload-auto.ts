import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildAiAssignmentExplanation,
  computeUserStats,
  evaluateCandidate,
  findCanonicalActiveOwner,
  isCandidateEligible,
  type WorkloadCandidate,
  type WorkloadTarget,
} from './workload';

export interface WorkloadQueueSummary {
  claimed: number;
  assigned: number;
  awaitingConfirmation: number;
  unassignedNoEligible: number;
  skipped: number;
  failed: number;
  errors: string[];
}

export async function enqueueWorkloadJobsForUnassigned(
  admin: SupabaseClient,
  source: 'customer_portal' | 'qr_feedback' | 'csv' | 'json' | 'manual' | 'api' | 'ingest' = 'ingest',
  sinceIso?: string,
) {
  let q = admin
    .from('incidents')
    .select('id')
    .is('assigned_to', null)
    .in('status', ['new', 'acknowledged', 'investigating', 'escalated'])
    .order('created_at', { ascending: false })
    .limit(50);

  if (sinceIso) q = q.gte('created_at', sinceIso);
  const { data } = await q;
  const rows = (data ?? []) as { id: string }[];
  if (!rows.length) return 0;

  // Update existing 'ingest' queued jobs triggered by the DB insert trigger to reflect accurate source
  await admin
    .from('workload_jobs')
    .update({ source })
    .in('incident_id', rows.map((r) => r.id))
    .eq('status', 'queued')
    .eq('source', 'ingest');

  let enqueued = 0;
  for (const r of rows) {
    const { error } = await admin.from('workload_jobs').insert({
      incident_id: r.id,
      source,
      idempotency_key: `autoassign:inc:${r.id}`,
      status: 'queued',
    });
    if (!error) enqueued += 1;
  }
  return enqueued;
}

/**
 * Processes queued automatic workload assignment jobs safely and idempotently:
 * - Atomically locks jobs via worker_lock_id so concurrent workers cannot double-assign the same incident.
 * - Reuses Stage One eligibility & fair-load scoring (isCandidateEligible, computeUserStats, evaluateCandidate).
 * - Honors critical P1 human confirmation safety policy (auto_assign_critical=false).
 * - Records every outcome in assignment_audit and alerts Admins/Managers when no eligible assignee exists.
 */
export async function processWorkloadQueue(
  admin: SupabaseClient,
  opts: { limit?: number; workerId?: string } = {},
): Promise<WorkloadQueueSummary> {
  const limit = Math.min(opts.limit ?? 20, 50);
  const workerId = opts.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const todayIso = nowIso.slice(0, 10);

  const summary: WorkloadQueueSummary = {
    claimed: 0,
    assigned: 0,
    awaitingConfirmation: 0,
    unassignedNoEligible: 0,
    skipped: 0,
    failed: 0,
    errors: [],
  };

  // Recover stale processing locks older than 10 minutes so crashed workers never stall future runs
  const staleBeforeIso = new Date(Date.now() - 10 * 60_000).toISOString();
  await admin
    .from('workload_jobs')
    .update({ status: 'failed', reason: 'Worker lock expired; requeued automatically.', next_retry_at: nowIso })
    .eq('status', 'processing')
    .lt('locked_at', staleBeforeIso);

  const { data: dueJobs, error: jobsErr } = await admin
    .from('workload_jobs')
    .select('id,incident_id,source,status,attempts,max_attempts')
    .in('status', ['queued', 'failed'])
    .lte('next_retry_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (jobsErr || !dueJobs?.length) {
    if (jobsErr) summary.errors.push(jobsErr.message);
    return summary;
  }

  const eligibleJobs = (dueJobs as any[]).filter((j) => j.attempts < j.max_attempts);
  if (!eligibleJobs.length) return summary;

  const [{ data: cfgRow }, { data: usersData }, { data: openIncAll }, { data: openActAll }] = await Promise.all([
    admin.from('workload_config').select('mode,auto_assign_critical,max_batch_size').eq('key', 'default').maybeSingle(),
    admin
      .from('users')
      .select('id,name,role,account_status,account_type,email_verified,is_active,scope_region,store_id,department,skills')
      .eq('account_type', 'staff')
      .eq('account_status', 'approved')
      .eq('is_active', true)
      .eq('email_verified', true),
    admin.from('incidents').select('id,store_id,category,title,assigned_to,priority,status').in('status', ['new', 'acknowledged', 'investigating', 'escalated']),
    admin.from('actions').select('assigned_to,priority,due_date').neq('status', 'resolved'),
  ]);

  const mode = ((cfgRow as any)?.mode ?? 'auto') as 'manual' | 'recommended' | 'auto';
  const autoAssignCritical = Boolean((cfgRow as any)?.auto_assign_critical);
  const candidates = ((usersData ?? []) as any[]).map((u) => ({
    ...u,
    skills: Array.isArray(u.skills) ? u.skills : [],
  })) as WorkloadCandidate[];

  const baseStats = computeUserStats(candidates, (openIncAll ?? []) as any[], (openActAll ?? []) as any[], todayIso);
  const projectedExtra = new Map<string, number>();

  for (const job of eligibleJobs) {
    const { data: claimed, error: claimErr } = await admin
      .from('workload_jobs')
      .update({ status: 'processing', worker_lock_id: workerId, locked_at: nowIso })
      .eq('id', job.id)
      .in('status', ['queued', 'failed'])
      .select('*')
      .maybeSingle();

    if (claimErr || !claimed) continue;
    summary.claimed += 1;

    try {
      const { data: incRow, error: incErr } = await admin
        .from('incidents')
        .select('id,title,category,severity,priority,department,store_id,region,is_signal,assigned_to,status,stores!inner(store_code)')
        .eq('id', job.incident_id)
        .maybeSingle();

      if (incErr || !incRow) {
        await admin
          .from('workload_jobs')
          .update({ status: 'skipped', reason: 'Incident missing', completed_at: new Date().toISOString() })
          .eq('id', job.id);
        summary.skipped += 1;
        continue;
      }

      const inc = incRow as any;
      if (inc.assigned_to || inc.status === 'resolved' || inc.status === 'dismissed') {
        await admin
          .from('workload_jobs')
          .update({
            status: 'skipped',
            assigned_to: inc.assigned_to ?? null,
            reason: 'Incident already assigned or closed.',
            completed_at: new Date().toISOString(),
          })
          .eq('id', job.id);
        summary.skipped += 1;
        continue;
      }

      if (mode === 'manual') {
        await admin
          .from('workload_jobs')
          .update({
            status: 'skipped',
            reason: 'Automatic assignment skipped because workload_config.mode is manual.',
            completed_at: new Date().toISOString(),
          })
          .eq('id', job.id);
        summary.skipped += 1;
        continue;
      }

      const target: WorkloadTarget = {
        targetType: 'incident',
        targetId: inc.id,
        incidentId: inc.id,
        title: inc.title,
        category: inc.category,
        severity: inc.severity,
        priority: inc.priority,
        department: inc.department,
        storeId: inc.store_id,
        storeCode: inc.stores?.store_code ?? '',
        region: inc.region,
        isSignal: Boolean(inc.is_signal),
      };

      const eligible = candidates.filter((u) => isCandidateEligible(u, target));

      // Duplicate active problem guard: keep one canonical owner for matching active issues in same store
      const canonicalMatch = findCanonicalActiveOwner(target, (openIncAll ?? []) as any[]);
      const canonicalEval = canonicalMatch
        ? evalOrNull(
            eligible.find((u) => u.id === canonicalMatch.ownerId) ?? null,
            target,
            baseStats,
            projectedExtra,
          )
        : null;

      function evalOrNull(
        cand: WorkloadCandidate | null,
        tgt: WorkloadTarget,
        statsMap: typeof baseStats,
        extraMap: typeof projectedExtra,
      ) {
        if (!cand) return null;
        const ev = evaluateCandidate(
          cand,
          tgt,
          statsMap.get(cand.id) ?? { userId: cand.id, openIncidents: 0, openActions: 0, overdueActions: 0, highPriorityCount: 0 },
          extraMap.get(cand.id) ?? 0,
        );
        return {
          ...ev,
          reasons: [`Canonical active owner from related issue in ${tgt.storeCode}`, ...ev.reasons],
        };
      }

      const evals = eligible
        .map((u) =>
          evaluateCandidate(
            u,
            target,
            baseStats.get(u.id) ?? { userId: u.id, openIncidents: 0, openActions: 0, overdueActions: 0, highPriorityCount: 0 },
            projectedExtra.get(u.id) ?? 0,
          ),
        )
        .sort((a, b) => b.score - a.score || a.openLoad - b.openLoad || a.name.localeCompare(b.name));

      const best = canonicalEval ?? evals[0] ?? null;

      if (!best) {
        const noReason = `No eligible approved staff in store ${target.storeCode} or ${target.region} region.`;
        await admin
          .from('workload_jobs')
          .update({
            status: 'unassigned_no_eligible',
            reason: noReason,
            attempts: job.attempts + 1,
            completed_at: new Date().toISOString(),
          })
          .eq('id', job.id);

        await admin.from('assignment_audit').insert({
          incident_id: inc.id,
          assigned_to: null,
          previous_assignee: null,
          mode: mode,
          score: null,
          reason: noReason,
          trigger_source: job.source,
          actor_id: null,
          actor_type: 'system',
          outcome: 'unassigned_no_eligible',
        });

        await admin.rpc('notify_recipients', {
          p_incident: inc.id,
          p_type: 'workload_failed',
          p_title: `No eligible assignee for ${target.title}`,
          p_body: noReason,
          p_key: `workload:no_eligible:${inc.id}`,
          p_emergency: false,
          p_action_required: 'Approve or assign a Store Operator or Manager for this store.',
        });

        summary.unassignedNoEligible += 1;
        continue;
      }

      const confidence = Math.max(0.1, Math.min(0.99, best.score / 110));
      const lowConfidence = confidence < 0.55;
      const reason = `Auto-evaluated (${job.source}, conf ${Math.round(confidence * 100)}%): ${best.name} (${best.role}, score ${best.score}) — ${best.reasons.join(' · ')}.`;
      const requiresConfirmation = mode !== 'auto' || lowConfidence || (target.priority === 'P1' && !autoAssignCritical);
      const aiExplanation = buildAiAssignmentExplanation({
        target,
        selected: best,
        confidence,
        mode: requiresConfirmation ? 'manual_review' : 'automatic',
        fallbackUsed: Boolean(canonicalMatch),
      });

      // Replace stale pending recommendation cleanly
      await admin
        .from('workload_recommendations')
        .delete()
        .eq('target_type', 'incident')
        .eq('incident_id', inc.id)
        .eq('status', 'pending');

      const { data: recRow, error: recErr } = await admin
        .from('workload_recommendations')
        .insert({
          target_type: 'incident',
          incident_id: inc.id,
          recommended_user_id: best.userId,
          score: best.score,
          reason,
          explanation: {
            ...aiExplanation,
            department: target.department,
            storeCode: target.storeCode,
            region: target.region,
            priority: target.priority,
            triggerSource: job.source,
            requiresConfirmation,
            openLoad: best.openLoad,
            overdueActions: best.overdueActions,
            reasons: best.reasons,
          },
          alternatives: evals.slice(1, 4),
          status: 'pending',
        })
        .select('id')
        .single();

      if (recErr || !recRow) {
        throw new Error(recErr?.message ?? 'Could not record recommendation.');
      }

      if (requiresConfirmation) {
        await admin
          .from('workload_jobs')
          .update({
            status: 'awaiting_confirmation',
            recommendation_id: recRow.id,
            reason: target.priority === 'P1' ? 'Critical P1 incident requires human confirmation before assignment.' : reason,
            attempts: job.attempts + 1,
            completed_at: new Date().toISOString(),
          })
          .eq('id', job.id);

        await admin.from('assignment_audit').insert({
          incident_id: inc.id,
          assigned_to: null,
          previous_assignee: null,
          mode: 'recommended',
          score: best.score,
          reason:
            target.priority === 'P1'
              ? `P1 safety hold — recommended ${best.name}: ${best.reasons.join(' · ')}`
              : reason,
          trigger_source: job.source,
          actor_id: null,
          actor_type: 'system',
          outcome: 'awaiting_confirmation',
        });

        await admin.rpc('notify_recipients', {
          p_incident: inc.id,
          p_type: 'ai_recommendation',
          p_title: `${target.priority} confirmation required: ${target.title}`,
          p_body: reason,
          p_key: `workload:confirm:${inc.id}`,
          p_emergency: false,
          p_action_required: 'Confirm or override the recommended assignee in AI Workload.',
        });

        summary.awaitingConfirmation += 1;
        continue;
      }

      const { error: assignErr } = await admin.rpc('apply_workload_assignment', {
        p_target_type: 'incident',
        p_target_id: inc.id,
        p_assignee: best.userId,
        p_reason: reason,
        p_recommendation_id: recRow.id,
        p_force: false,
        p_trigger_source: job.source,
        p_mode: 'auto',
        p_score: best.score,
      });

      if (assignErr) {
        if (/already_assigned/.test(assignErr.message ?? '')) {
          await admin
            .from('workload_jobs')
            .update({ status: 'skipped', reason: 'Incident assigned concurrently.', completed_at: new Date().toISOString() })
            .eq('id', job.id);
          summary.skipped += 1;
          continue;
        }
        throw new Error(assignErr.message);
      }

      projectedExtra.set(best.userId, (projectedExtra.get(best.userId) ?? 0) + 1);
      await admin
        .from('workload_jobs')
        .update({
          status: 'assigned',
          assigned_to: best.userId,
          recommendation_id: recRow.id,
          reason,
          attempts: job.attempts + 1,
          last_error: null,
          completed_at: new Date().toISOString(),
        })
        .eq('id', job.id);
      summary.assigned += 1;
    } catch (e) {
      const nextAttempts = job.attempts + 1;
      const delaySec = Math.min(900, 15 * Math.pow(2, nextAttempts));
      const msg = (e as Error).message?.slice(0, 400) || 'Workload job failed';
      await admin
        .from('workload_jobs')
        .update({
          status: 'failed',
          attempts: nextAttempts,
          next_retry_at: new Date(Date.now() + delaySec * 1000).toISOString(),
          last_error: msg,
        })
        .eq('id', job.id);
      summary.failed += 1;
      summary.errors.push(`${job.incident_id}: ${msg}`);
    }
  }

  return summary;
}
