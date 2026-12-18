import type { SupabaseClient } from '@supabase/supabase-js';
import { evaluateResolutionEffectiveness } from './effectiveness';
import { detectRecurrenceCandidates, type ResolvedIncidentInput } from './recurrence';
import { detectCrossStoreClusters, type CrossStoreIncidentInput } from './cross-store';
import { recommendCorrectiveActions, type AdvisorHistoricalOutcome } from './action-advisor';
import { verificationWindowForCategory } from './verification';
import { isClosedLoopActive, isMissingStage10SchemaError } from './config';

export interface ClosedLoopSyncSummary {
  status: 'disabled' | 'unavailable' | 'completed' | 'failed';
  recurrencesInserted: number;
  clustersUpserted: number;
  recommendationsInserted: number;
  effectivenessUpdated: number;
  errorCode?: string;
  error?: string;
}

const emptySummary = (
  status: ClosedLoopSyncSummary['status'],
  errorCode?: string,
  error?: string,
): ClosedLoopSyncSummary => ({
  status,
  recurrencesInserted: 0,
  clustersUpserted: 0,
  recommendationsInserted: 0,
  effectivenessUpdated: 0,
  ...(errorCode ? { errorCode } : {}),
  ...(error ? { error } : {}),
});

function logClosedLoopFailure(operation: string, err: unknown) {
  const rec = (err ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof rec.code === 'string' ? rec.code : 'UNKNOWN';
  const msg = err instanceof Error ? err.message : typeof rec.message === 'string' ? rec.message : 'Unexpected failure';
  console.error(`[closed-loop] ${operation} failed (${code}): ${msg.slice(0, 200)}`);
}

function isPendingRecommendationConflict(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err || err.code !== '23505') return false;
  const msg = err.message ?? '';
  return !msg || /action_recs_pending_uniq|duplicate key|unique constraint/i.test(msg);
}

/** Single fast probe so background jobs never retry or fail loudly when Stage 10 tables are absent. */
async function probeStage10Available(admin: SupabaseClient): Promise<boolean> {
  try {
    const { error } = await admin.from('incident_effectiveness').select('incident_id').limit(1);
    return !error || !isMissingStage10SchemaError(error);
  } catch {
    return false;
  }
}

/**
 * Persists recurrence candidates, cross-store clusters, and evidence-backed action recommendations
 * idempotently after ingestion/portal commits. Never throws and never auto-reopens/auto-approves.
 */
export async function syncClosedLoopAfterIngest(
  admin: SupabaseClient,
  opts: { env?: Record<string, string | undefined>; maxActive?: number } = {},
): Promise<ClosedLoopSyncSummary> {
  if (!isClosedLoopActive(opts.env)) return emptySummary('disabled');
  if (!(await probeStage10Available(admin))) return emptySummary('unavailable');

  const summary = emptySummary('completed');

  try {
    const maxActive = Math.max(10, Math.min(100, opts.maxActive ?? 50));
    const lookbackSince = new Date(Date.now() - 95 * 86_400_000).toISOString();

    const [{ data: activeIncs }, { data: resolvedIncs }, { data: stores }, { data: actionsData }, { data: effData }] =
      await Promise.all([
        admin
          .from('incidents')
          .select('id,title,category,severity,priority,department,status,store_id,region,observed_count,first_detected_at,last_observed_at,summary,stores!inner(store_code,store_name)')
          .in('status', ['new', 'acknowledged', 'investigating', 'escalated'])
          .order('last_observed_at', { ascending: false })
          .limit(maxActive),
        admin
          .from('incidents')
          .select('id,title,category,department,status,store_id,region,first_detected_at,resolved_at,verified_by,resolution_note,resolution_exception,verification_status,summary,stores!inner(store_code)')
          .eq('status', 'resolved')
          .gte('resolved_at', lookbackSince)
          .order('resolved_at', { ascending: false })
          .limit(150),
        admin.from('stores').select('id,store_code,store_name,region,city,metadata'),
        admin
          .from('actions')
          .select('id,incident_id,title,description,department')
          .order('created_at', { ascending: false })
          .limit(400),
        admin.from('incident_effectiveness').select('incident_id,status').limit(200),
      ]);

    const active = (activeIncs ?? []) as any[];
    const resolved = (resolvedIncs ?? []) as any[];
    const resolvedStoreById = new Map<string, string>(resolved.map((r) => [r.id, r.store_id]));
    const resolvedIds = resolved.map((r) => r.id).filter(Boolean);
    const confirmedRecurredPriorIds = new Set<string>();
    if (resolvedIds.length > 0) {
      try {
        const { data: recHist, error: recHistErr } = await admin
          .from('recurrence_links')
          .select('prior_incident_id,store_id,review_status')
          .in('prior_incident_id', resolvedIds)
          .eq('review_status', 'confirmed');
        if (!recHistErr && Array.isArray(recHist)) {
          for (const row of recHist as { prior_incident_id?: string; store_id?: string; review_status?: string }[]) {
            if (
              row?.prior_incident_id &&
              row.review_status === 'confirmed' &&
              (!row.store_id || row.store_id === resolvedStoreById.get(row.prior_incident_id))
            ) {
              confirmedRecurredPriorIds.add(row.prior_incident_id);
            }
          }
        } else if (recHistErr && !isMissingStage10SchemaError(recHistErr)) {
          logClosedLoopFailure('confirmed_recurrence_lookup', recHistErr);
        }
      } catch (lookupErr) {
        logClosedLoopFailure('confirmed_recurrence_lookup', lookupErr);
      }
    }
    const actByInc = new Map<string, { id: string; title: string; description?: string; department?: string }[]>();
    for (const a of (actionsData ?? []) as any[]) {
      if (!a.incident_id) continue;
      const arr = actByInc.get(a.incident_id) ?? [];
      arr.push(a);
      actByInc.set(a.incident_id, arr);
    }
    const effByInc = new Map<string, any>((effData ?? []).map((e: any) => [e.incident_id, e.status]));

    const allIds = [...active.map((i) => i.id), ...resolved.map((i) => i.id)].slice(0, 120);
    const fbSamplesByInc = new Map<string, { id: string; text: string; channel: string; timestamp: string }[]>();
    if (allIds.length > 0) {
      const { data: links } = await admin
        .from('incident_feedback')
        .select('incident_id,relation,feedback(id,original_text,channel,timestamp)')
        .in('incident_id', allIds)
        .neq('relation', 'duplicate')
        .limit(400);
      for (const l of (links ?? []) as any[]) {
        if (!l.feedback) continue;
        const arr = fbSamplesByInc.get(l.incident_id) ?? [];
        if (arr.length < 4) {
          arr.push({
            id: l.feedback.id,
            text: l.feedback.original_text,
            channel: l.feedback.channel,
            timestamp: l.feedback.timestamp,
          });
          fbSamplesByInc.set(l.incident_id, arr);
        }
      }
    }

    // 1. Recurrence candidates (insert-once with ignoreDuplicates; never auto-reopens)
    const resolvedHistory: ResolvedIncidentInput[] = resolved.map((r) => ({
      id: r.id,
      title: r.title,
      storeId: r.store_id,
      storeCode: r.stores?.store_code,
      category: r.category,
      department: r.department,
      status: r.status,
      firstDetectedAt: r.first_detected_at,
      resolvedAt: r.resolved_at,
      resolutionNote: r.resolution_note,
      resolutionException: r.resolution_exception,
      verificationStatus: r.verification_status,
      summary: r.summary,
      feedbackTexts: (fbSamplesByInc.get(r.id) ?? []).map((f) => f.text),
      actions: (actByInc.get(r.id) ?? []).map((a) => ({ id: a.id, title: a.title, department: a.department })),
    }));

    const recRows: any[] = [];
    for (const inc of active) {
      const recRes = detectRecurrenceCandidates(
        {
          id: inc.id,
          title: inc.title,
          storeId: inc.store_id,
          storeCode: inc.stores?.store_code,
          category: inc.category,
          department: inc.department,
          firstDetectedAt: inc.first_detected_at,
          lastObservedAt: inc.last_observed_at,
          summary: inc.summary,
          feedbackTexts: (fbSamplesByInc.get(inc.id) ?? []).map((f) => f.text),
        },
        resolvedHistory,
        { maxCandidates: 2 },
      );
      for (const c of recRes.candidates) {
        const priorIntervention = c.priorActions.map((a) => a.title).slice(0, 2).join('; ') || null;
        const recommendedNext = c.priorActions.length
          ? `Re-inspect root cause & escalate: prior action (${c.priorActions[0].title}) did not prevent repeat reports within ${c.daysSinceResolution}d.`
          : `Confirm repeat issue at ${c.storeId ? 'store' : 'branch'} and assign root-cause fix.`;
        recRows.push({
          incident_id: c.targetIncidentId,
          prior_incident_id: c.priorIncidentId,
          store_id: c.storeId,
          category: inc.category,
          prior_department: c.priorDepartment,
          prior_resolved_at: c.resolvedAt,
          days_since_resolution: c.daysSinceResolution,
          score: c.score,
          confidence: c.confidence,
          text_similarity: c.textSimilarity,
          shared_terms: c.sharedTerms,
          match_reasons: c.matchReasons,
          explanation: c.explanation,
          prior_intervention: priorIntervention,
          recommended_next_action: recommendedNext,
        });
      }
    }
    if (recRows.length > 0) {
      let { error: rErr } = await admin
        .from('recurrence_links')
        .upsert(recRows, { onConflict: 'incident_id,prior_incident_id', ignoreDuplicates: true });
      if (rErr && isMissingStage10SchemaError(rErr)) {
        const legacyRows = recRows.map(({ prior_intervention: _pi, recommended_next_action: _rn, ...rest }) => rest);
        ({ error: rErr } = await admin
          .from('recurrence_links')
          .upsert(legacyRows, { onConflict: 'incident_id,prior_incident_id', ignoreDuplicates: true }));
      }
      if (!rErr) {
        summary.recurrencesInserted = recRows.length;
        // Deduplicated operational notification for recurring issue detection (best effort)
        for (const r of recRows.slice(0, 5)) {
          try {
            await admin
              .from('notifications')
              .insert({
                type: 'recurrence_detected',
                title: `Possible repeat issue (${String(r.category).replace(/_/g, ' ')})`,
                body: r.explanation,
                incident_id: r.incident_id,
                dedupe_key: `recurrence:${r.incident_id}:${r.prior_incident_id}`,
                action_required: 'Confirm or dismiss recurrence link on Incident Trace.',
              });
          } catch {
            /* ignore conflict / non-fatal notification error */
          }
        }
      }
    }

    // 2. Cross-store clusters
    const csInput: CrossStoreIncidentInput[] = active.map((i) => ({
      id: i.id,
      title: i.title,
      storeId: i.store_id,
      storeCode: i.stores?.store_code ?? '',
      storeName: i.stores?.store_name ?? '',
      region: i.region,
      category: i.category,
      department: i.department,
      severity: i.severity,
      status: i.status,
      firstDetectedAt: i.first_detected_at,
      lastObservedAt: i.last_observed_at,
      observedCount: Number(i.observed_count ?? 0),
      summary: i.summary,
      feedbackSamples: fbSamplesByInc.get(i.id) ?? [],
    }));
    const storeInput = ((stores ?? []) as any[]).map((s) => ({
      id: s.id,
      storeCode: s.store_code,
      storeName: s.store_name,
      region: s.region,
      city: s.city,
      metadata: s.metadata ?? {},
    }));
    const csRes = detectCrossStoreClusters(csInput, storeInput);
    for (const cl of csRes.clusters) {
      const { data: upCl, error: clErr } = await admin
        .from('cross_store_clusters')
        .upsert(
          {
            cluster_key: cl.clusterId,
            category: cl.category,
            department: cl.department,
            store_count: cl.storeCount,
            window_start_at: cl.windowStartAt,
            window_end_at: cl.windowEndAt,
            avg_text_similarity: cl.avgTextSimilarity,
            shared_terms: cl.sharedTerms,
            available_metadata_matches: cl.availableMetadataMatches,
            channels_observed: cl.channelsObserved,
            confidence: cl.confidence,
            possible_shared_causes: cl.possibleSharedCauses,
            limitations: cl.limitations,
            status: 'active',
          },
          { onConflict: 'cluster_key' },
        )
        .select('id')
        .maybeSingle();
      if (!clErr && upCl?.id) {
        summary.clustersUpserted++;
        const incById = new Map(active.map((i) => [i.id, i]));
        const memRows = cl.incidentIds
          .map((incId) => ({ cluster_id: upCl.id, incident_id: incId, store_id: incById.get(incId)?.store_id }))
          .filter((m) => m.store_id);
        if (memRows.length > 0) {
          await admin
            .from('cross_store_cluster_members')
            .upsert(memRows, { onConflict: 'cluster_id,incident_id', ignoreDuplicates: true });
        }
      }
    }

    // 3. Action recommendations (for active incidents without existing recommendations)
    const advisorHistory: AdvisorHistoricalOutcome[] = resolved.map((r) => ({
      id: r.id,
      title: r.title,
      storeId: r.store_id,
      region: r.region,
      category: r.category,
      department: r.department,
      resolvedAt: r.resolved_at,
      verifiedBy: r.verified_by,
      resolutionException: r.resolution_exception,
      summary: r.summary,
      feedbackTexts: (fbSamplesByInc.get(r.id) ?? []).map((f) => f.text),
      actions: actByInc.get(r.id) ?? [],
      effectivenessStatus: effByInc.get(r.id),
      hadRecurrence: confirmedRecurredPriorIds.has(r.id),
      hoursToResolve:
        r.resolved_at && r.first_detected_at
          ? Math.max(0, (Date.parse(r.resolved_at) - Date.parse(r.first_detected_at)) / 3_600_000)
          : null,
    }));

    const activeIds = active.map((i) => i.id);
    const { data: existingRecs } = activeIds.length
      ? await admin.from('action_recommendations').select('incident_id').in('incident_id', activeIds)
      : { data: [] as any[] };
    const hasRecs = new Set((existingRecs ?? []).map((r: any) => r.incident_id));

    const newActionRecs: any[] = [];
    for (const inc of active) {
      if (hasRecs.has(inc.id)) continue;
      const advice = recommendCorrectiveActions(
        {
          id: inc.id,
          title: inc.title,
          storeId: inc.store_id,
          region: inc.region,
          category: inc.category,
          department: inc.department,
          severity: inc.severity,
          summary: inc.summary,
          feedbackTexts: (fbSamplesByInc.get(inc.id) ?? []).map((f) => f.text),
        },
        advisorHistory,
        { maxRecommendations: 2 },
      );
      for (const rec of advice.recommendations) {
        newActionRecs.push({
          incident_id: inc.id,
          recommendation_key: rec.key,
          source_type: rec.sourceType,
          title: rec.title.slice(0, 200),
          description: rec.description.slice(0, 4000),
          department: rec.department,
          priority: inc.severity,
          why_suggested: rec.whySuggested,
          support_count: rec.supportCount,
          verified_count: rec.verifiedCount,
          non_recurrence_count: rec.nonRecurrenceCount,
          effective_count: rec.effectiveCount,
          median_resolution_hours: rec.medianResolutionHours,
          evidence_incident_ids: rec.evidenceIncidentIds,
          score: rec.score,
          limitations: rec.limitations,
          status: 'pending',
        });
      }
    }

    let recWriteFailed = false;
    for (const rec of newActionRecs) {
      const { error: aErr } = await admin.from('action_recommendations').insert(rec);
      if (!aErr) {
        summary.recommendationsInserted++;
      } else if (!isPendingRecommendationConflict(aErr)) {
        recWriteFailed = true;
        logClosedLoopFailure('recommendation_insert', aErr);
      }
    }
    if (recWriteFailed) {
      summary.status = 'failed';
      summary.errorCode = 'CL_RECOMMENDATION_WRITE_FAILED';
      summary.error = 'Some recommendation records could not be saved.';
    }

    return summary;
  } catch (e) {
    logClosedLoopFailure('ingest_sync', e);
    return emptySummary(
      'failed',
      'CL_INGEST_SYNC_FAILED',
      'Closed-Loop post-ingest synchronization could not be completed.',
    );
  }
}

/**
 * Evaluates and persists post-resolution effectiveness for a specific incident (e.g. immediately on resolve
 * and via worker refresh once post-resolution days accumulate). Safe when Stage 10 tables are missing.
 */
export async function syncClosedLoopOnResolution(
  admin: SupabaseClient,
  incidentId: string,
  opts: { env?: Record<string, string | undefined> } = {},
): Promise<ClosedLoopSyncSummary> {
  if (!isClosedLoopActive(opts.env)) return emptySummary('disabled');
  if (!(await probeStage10Available(admin))) return emptySummary('unavailable');

  try {
    const { data: inc } = await admin
      .from('incidents')
      .select('id,title,store_id,category,department,first_detected_at,resolved_at,status,verification_status,verified_by,resolution_exception,is_demo,stores!inner(store_code)')
      .eq('id', incidentId)
      .maybeSingle();

    if (!inc) return emptySummary('completed');

    const row = inc as any;
    const since = new Date((Date.parse(row.first_detected_at) || Date.now()) - 31 * 86_400_000).toISOString();
    const [{ data: fbRows }, { data: actRows }, winPolicyRes] = await Promise.all([
      admin
        .from('feedback')
        .select('id,store_id,category,timestamp,duplicate_of,actionable')
        .eq('store_id', row.store_id)
        .gte('timestamp', since)
        .limit(5000),
      admin.from('actions').select('id,title,status').eq('incident_id', row.id),
      (async () => {
        try {
          return await admin
            .from('verification_window_policies')
            .select('window_days')
            .eq('category', row.category)
            .maybeSingle();
        } catch {
          return { data: null, error: null };
        }
      })(),
    ]);

    const policyDays = !winPolicyRes?.error ? Number((winPolicyRes?.data as any)?.window_days) : NaN;
    const windowDays = Number.isFinite(policyDays) && policyDays >= 1
      ? policyDays
      : verificationWindowForCategory(row.category);

    const assessment = evaluateResolutionEffectiveness(
      {
        id: row.id,
        title: row.title,
        storeId: row.store_id,
        storeCode: row.stores?.store_code,
        category: row.category,
        department: row.department,
        firstDetectedAt: row.first_detected_at,
        resolvedAt: row.resolved_at,
        status: row.status,
        verificationStatus: row.verification_status,
        verifiedBy: row.verified_by,
        resolutionException: row.resolution_exception,
        isDemo: row.is_demo,
      },
      ((fbRows ?? []) as any[]).map((f) => ({
        id: f.id,
        storeId: f.store_id,
        category: f.category,
        timestamp: f.timestamp,
        isDuplicate: Boolean(f.duplicate_of),
        actionable: f.actionable,
      })),
      ((actRows ?? []) as any[]).map((a) => ({ id: a.id, title: a.title, status: a.status })),
      { windowDays },
    );

    const actionSummary = ((actRows ?? []) as any[]).map((a) => a.title).slice(0, 3).join('; ') || null;
    const baseEffPayload = {
      incident_id: assessment.incidentId,
      window_days: assessment.facts.windowDays,
      status: assessment.status,
      confidence: assessment.confidence,
      summary: assessment.summary,
      pre_start_at: assessment.facts.preStartAt,
      resolved_at: assessment.facts.resolvedAt,
      post_end_at: assessment.facts.postEndAt,
      observed_pre_days: assessment.facts.observedPreDays,
      observed_post_days: assessment.facts.observedPostDays,
      before_count: assessment.facts.beforeCount,
      after_count: assessment.facts.afterCount,
      before_daily_rate: assessment.facts.beforeDailyRate,
      after_daily_rate: assessment.facts.afterDailyRate,
      relative_change_pct: assessment.facts.relativeChangePct,
      store_post_activity_count: assessment.facts.storePostActivityCount,
      linked_action_count: assessment.facts.linkedActionCount,
      manager_verified: assessment.facts.managerVerified,
      used_exception: assessment.facts.usedException,
      supporting_feedback_ids: assessment.facts.supportingFeedbackIds,
      limitations: assessment.limitations,
      causal_claim_made: assessment.causalClaimMade,
      is_demo: assessment.isDemo,
      evaluated_at: new Date().toISOString(),
    };

    let { error } = await admin.from('incident_effectiveness').upsert(
      {
        ...baseEffPayload,
        category: row.category,
        store_id: row.store_id,
        corrective_action_summary: actionSummary,
      },
      { onConflict: 'incident_id' },
    );
    if (error && isMissingStage10SchemaError(error)) {
      ({ error } = await admin.from('incident_effectiveness').upsert(baseEffPayload, { onConflict: 'incident_id' }));
    }

    if (error) {
      logClosedLoopFailure('effectiveness_upsert', error);
      return emptySummary(
        'failed',
        'CL_EFFECTIVENESS_WRITE_FAILED',
        'Closed-Loop effectiveness record could not be saved.',
      );
    }
    return { ...emptySummary('completed'), effectivenessUpdated: 1 };
  } catch (e) {
    logClosedLoopFailure('resolution_sync', e);
    return emptySummary(
      'failed',
      'CL_EFFECTIVENESS_SYNC_FAILED',
      'Closed-Loop effectiveness evaluation could not be completed.',
    );
  }
}

/** Worker batch entry: refreshes closed-loop findings and recent resolved effectiveness rows safely. */
export async function runClosedLoopWorkerTick(
  admin: SupabaseClient,
  opts: { env?: Record<string, string | undefined>; effectivenessLimit?: number } = {},
): Promise<ClosedLoopSyncSummary> {
  if (!isClosedLoopActive(opts.env)) return emptySummary('disabled');
  if (!(await probeStage10Available(admin))) return emptySummary('unavailable');

  const ingestRes = await syncClosedLoopAfterIngest(admin, { env: opts.env, maxActive: 40 });
  if (ingestRes.status === 'unavailable' || ingestRes.status === 'disabled') return ingestRes;

  let effUpdated = 0;
  try {
    const limit = Math.max(1, Math.min(20, opts.effectivenessLimit ?? 10));
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: recentResolved } = await admin
      .from('incidents')
      .select('id')
      .eq('status', 'resolved')
      .gte('resolved_at', since)
      .order('resolved_at', { ascending: false })
      .limit(limit);

    for (const r of (recentResolved ?? []) as { id: string }[]) {
      const res = await syncClosedLoopOnResolution(admin, r.id, { env: opts.env });
      effUpdated += res.effectivenessUpdated;
    }
  } catch {
    /* keep ingest summary even if effectiveness loop hits a transient error */
  }

  return { ...ingestRes, effectivenessUpdated: effUpdated };
}
