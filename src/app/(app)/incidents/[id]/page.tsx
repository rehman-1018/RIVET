import { notFound } from 'next/navigation';
import Link from 'next/link';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { mapIncident, INCIDENT_SELECT, loadStores } from '@/lib/dashboard';
import { getCategoryLabel } from '@/lib/category-labels';
import { RECOMMENDATION } from '@/lib/signals';
import { currentUser, can, validateRequestedScope } from '@/lib/permissions';
import { getServerTranslations } from '@/lib/i18n-server';
import { localizeBrief, localizeStoreName } from '@/lib/i18n/localize-data';
import { LocValue } from '@/components/Loc';
import { tpl } from '@/lib/i18n-core';
import { isOverdue } from '@/lib/queue';
import { ACTION_STATUSES } from '@/lib/ops';
import { STATUSES, SEVERITIES, DEPARTMENTS } from '@/lib/filters';
import type { Category } from '@/engine';
import { SeverityBadge, PriorityBadge, StatusPill, ErrorPanel, EmptyState, fmtDateTime, fmtHours } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { WorkflowJourneyStrip, NextStepBanner, type NextStepRecommendation } from '@/components/WorkflowGuide';
import { ActionForm } from '@/components/ActionForm';
import { PriorityPanel, ResolutionPanel, type EvidenceView, type WorkflowIncident } from '@/components/IncidentWorkflow';
import { BaselineBar, ScoreMeter } from '@/components/SignalViz';
import { IncidentClosedLoopPanels } from '@/components/ClosedLoopPanels';
import { IncidentTrackingPanel } from '@/components/IncidentTrackingPanel';
import { GhostTwinPanel } from '@/components/GhostTwinPanel';
import { AiBriefPanel } from '@/components/AiBriefPanel';
import { adminClient } from '@/db';
import { loadIncidentTrackingThread } from '@/lib/customer-tracking-staff';
import { loadGhostTwinContext } from '@/lib/ghost-twin';
import { mapToCustomerStage } from '@/lib/customer-tracking';
import { orchestrateIncidentBrief } from '@/lib/ai/orchestrator';
import { loadIncidentClosedLoopContext } from '@/lib/closed-loop/repo';
import { detectCrossChannelDuplicates } from '@/lib/dedupe';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import { MessageSquare, Radar, CircleDot, UserCheck, Flag, ArrowLeft, Lightbulb, ShieldCheck, Info } from 'lucide-react';
import { statusAction, assignAction, noteAction, createActionAction, actionStatusAction } from '@/app/ops-actions';
import { escalateIncidentAction } from '@/app/escalation-actions';

export const dynamic = 'force-dynamic';
type Person = { id: string; name: string; role: string };

export default async function IncidentPage(props: { params: Promise<{ id: string }> }) {
  const [params, { locale, t: tr }] = await Promise.all([props.params, getServerTranslations()]);
  if (!z.string().uuid().safeParse(params.id).success) notFound();
  const sb = await serverClient();
  const [inc, fb, ev, notes, actions, people, me, authStores, evRows, closedLoopCtx] = await Promise.all([
    sb
      .from('incidents')
      .select(
        INCIDENT_SELECT +
          ',confidence,baseline_source,priority_factors,priority_rule,priority_decision,priority_override_reason,resolved_by,verified_by,resolution_note,resolution_exception',
      )
      .eq('id', params.id)
      .maybeSingle(),
    sb
      .from('incident_feedback')
      .select('relation,feedback(id,original_text,normalized_text,channel,language,category,severity,actionable,confidence,timestamp)')
      .eq('incident_id', params.id),
    sb.from('incident_events').select('id,event_type,description,metadata,created_at,actor_id').eq('incident_id', params.id).order('created_at'),
    sb.from('notes').select('id,user_id,content,created_at').eq('incident_id', params.id).order('created_at', { ascending: false }),
    sb.from('actions').select('id,title,description,department,assigned_to,priority,due_date,status,created_at').eq('incident_id', params.id).order('created_at'),
    sb.rpc('list_assignable_users'),
    currentUser(sb),
    loadStores(sb).catch(() => []),
    (async () => {
      const fullEv = await sb
        .from('evidence')
        .select('id,kind,description,file_name,mime_type,size_bytes,status,uploaded_by,created_at,verified_by,verified_at,review_reason,storage_path,measurements')
        .eq('incident_id', params.id)
        .order('created_at');
      if (!fullEv.error) return fullEv;
      return sb
        .from('evidence')
        .select('id,kind,description,file_name,mime_type,size_bytes,status,uploaded_by,created_at,verified_by,verified_at,review_reason,storage_path')
        .eq('incident_id', params.id)
        .order('created_at');
    })(),
    loadIncidentClosedLoopContext(sb, params.id),
  ]);
  if (inc.error) return <ErrorPanel locale={locale} message={inc.error.message} />;
  if (!inc.data) notFound();

  const rawEvRows = (evRows.data ?? []) as any[];
  const signedMap = new Map<string, string>();
  if (rawEvRows.length > 0) {
    const paths = rawEvRows.map((e) => e.storage_path).filter(Boolean);
    const bucket = sb.storage.from('evidence');
    if (paths.length > 0 && typeof bucket.createSignedUrls === 'function') {
      const { data: batchUrls } = await bucket.createSignedUrls(paths, 300);
      for (const item of batchUrls ?? []) {
        if (item.path && item.signedUrl) signedMap.set(item.path, item.signedUrl);
      }
    } else {
      await Promise.all(
        paths.map(async (p) => {
          const { data } = await bucket.createSignedUrl(p, 300);
          if (data?.signedUrl) signedMap.set(p, data.signedUrl);
        }),
      );
    }
  }
  const evidenceViews: EvidenceView[] = rawEvRows.map(({ storage_path, ...rest }) => ({
    ...rest,
    url: signedMap.get(storage_path) ?? null,
  })) as EvidenceView[];

  const i = mapIncident(inc.data);
  const scopeCheck = validateRequestedScope(me, i.store_code, i.region, authStores);
  if (!scopeCheck.ok) {
    return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
  }
  const raw = inc.data as any;
  const team = (people.data ?? []) as Person[];
  const name = (id: string | null) => (id ? team.find((p) => p.id === id)?.name ?? tr.common.assigned : tr.common.unassigned);
  const canOperate = can(me?.role, 'operate');
  const isManager = can(me?.role, 'manage');
  const wf: WorkflowIncident = {
    id: i.id,
    category: i.category,
    status: i.status,
    priority: raw.priority,
    system_priority: raw.system_priority,
    priority_reason: raw.priority_reason,
    priority_rule: raw.priority_rule,
    priority_overridden: raw.priority_overridden,
    priority_override_reason: raw.priority_override_reason,
    priority_decision: raw.priority_decision ?? [],
    verification_status: raw.verification_status,
    assigned_to: i.assigned_to,
    first_detected_at: i.first_detected_at,
    resolved_at: i.resolved_at,
    resolved_by: raw.resolved_by,
    verified_by: raw.verified_by,
    resolution_note: raw.resolution_note,
    resolution_exception: raw.resolution_exception,
  };
  const complaint =
    (((fb.data ?? []) as any[])
      .filter((r) => r.feedback)
      .sort((a, b) => a.feedback.timestamp.localeCompare(b.feedback.timestamp))[0]?.feedback?.original_text as
      | string
      | undefined) ?? null;
  const actionRows = (actions.data ?? []) as any[];
  const today = new Date().toISOString().slice(0, 10);
  const evidence = ((fb.data ?? []) as any[])
    .filter((r) => r.feedback)
    .sort((a, b) => a.feedback.timestamp.localeCompare(b.feedback.timestamp));
  const independent = evidence.filter((e) => e.relation !== 'duplicate');
  const channels = [...new Set(independent.map((e) => e.feedback.channel))];
  const dedupeResult = detectCrossChannelDuplicates(
    evidence.map((e, idx) => ({
      id: e.feedback.id ?? `ev-${idx}`,
      store_code: i.store_code,
      issue_type_id: classifyR5Feedback({ text: e.feedback.original_text, channel: e.feedback.channel, storeCode: i.store_code }).issue_type_id,
      channel: e.feedback.channel,
      timestamp: e.feedback.timestamp,
      text: e.feedback.original_text,
    })),
  );
  const factors = (raw.priority_factors ?? []) as { name: string; points: number; reason: string }[];
  const facts: [string, string][] = [
    [tr.incidents.detail.factStore, `${localizeStoreName(i.store_name, locale)} (${i.store_code})`],
    [tr.incidents.detail.factRegion, tr.regions[i.region] ?? i.region],
    [tr.incidents.detail.factType, getCategoryLabel(i.category, locale)],
    [tr.incidents.detail.factConfidence, `${Math.round(Number(raw.confidence) * 100)}%`],
    [tr.incidents.detail.factFirstReport, fmtDateTime(i.first_detected_at, locale)],
    [tr.incidents.detail.factLastReport, fmtDateTime(i.last_observed_at, locale)],
    [tr.incidents.detail.factSignalDetected, fmtDateTime(i.signal_detected_at, locale)],
    [tr.incidents.detail.factLeadTime, i.detection_lead_hours === null ? tr.signals.leadPending : fmtHours(i.detection_lead_hours, locale)],
  ];
  const sel = 'field w-full';
  const sevCls: Record<string, string> = { critical: 'text-coraltext', high: 'text-ambertext', medium: 'text-cobalttext', low: 'text-slate' };
  const items = [
    ...evidence.map((r) => ({ at: r.feedback.timestamp as string, kind: 'report' as const, r })),
    ...((ev.data ?? []) as any[]).map((e) => ({ at: e.created_at as string, kind: 'event' as const, e })),
    ...(i.signal_detected_at ? [{ at: i.signal_detected_at, kind: 'signal' as const }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const firstReport = items.findIndex((x) => x.kind === 'report');
  const EVICON: Record<string, typeof CircleDot> = {
    owner_assigned: UserCheck,
    status_changed: Flag,
    priority_changed: Flag,
    evidence_submitted: ShieldCheck,
    evidence_approved: ShieldCheck,
    resolved: ShieldCheck,
  };
  const overdueActionsCount = ((actions.data ?? []) as { due_date: string | null; status: string }[]).filter((a) =>
    isOverdue(a.due_date, a.status, today),
  ).length;
  const [aiBrief, trackingThread, consensusMetaRes, ghostTwinCtx] = await Promise.all([
    orchestrateIncidentBrief({
      incident: { ...i, baseline_source: raw.baseline_source, confidence: raw.confidence },
      evidence: evidence.map((r) => ({
        id: r.feedback.id,
        original_text: r.feedback.original_text,
        channel: r.feedback.channel,
        timestamp: r.feedback.timestamp,
        rating: r.feedback.rating,
      })),
      actions: (actions.data ?? []) as { id: string; title: string; status: string; department?: string; assigned_to?: string; due_date?: string }[],
      ownerName: i.assigned_to ? name(i.assigned_to) : null,
      overdueCount: overdueActionsCount,
      useLlm: true,
    }),
    (() => {
      try {
        return loadIncidentTrackingThread(adminClient(), {
          incidentId: i.id,
          companyId: me?.company_id ?? null,
          storeId: i.store_id,
          ensureCode: canOperate,
        });
      } catch {
        return Promise.resolve({
          primaryTrackingCode: null,
          trackingCodes: [],
          publicHandlerNames: false,
          unreadCustomerQueries: 0,
          messages: [],
          schemaReady: false,
        });
      }
    })().catch(() => ({
      primaryTrackingCode: null,
      trackingCodes: [],
      publicHandlerNames: false,
      unreadCustomerQueries: 0,
      messages: [],
      schemaReady: false,
    })),
    (async () => {
      try {
        const res = await sb
          .from('incidents')
          .select('location_zone,matched_sku,matched_batch_number,consensus_score,consensus_confidence,consensus_basis,consensus_independent_count,customer_broadcast_message')
          .eq('id', i.id)
          .maybeSingle();
        return res.error ? null : (res.data as any);
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        const admin = adminClient();
        return loadGhostTwinContext(admin, {
          incidentId: i.id,
          companyId: me?.company_id ?? '00000000-0000-4000-a000-000000000001',
          storeId: i.store_id,
          category: i.category,
          severity: i.severity,
          title: i.title,
          observedCount: i.observed_count,
          firstDetectedAt: i.first_detected_at,
          feedbackTexts: evidence.map((e) => e.feedback.original_text),
        });
      } catch {
        return Promise.resolve({
          schemaReady: false,
          matchFound: false,
          unavailableReason: 'Batch match unavailable — manager investigation required.',
          matches: [],
          blastRadius: {
            observedAffectedStores: 1,
            observedAffectedBatches: 0,
            potentiallyAffectedStores: 0,
            reportRatePerHour: 1,
            estimatedRiskLevel: 'low' as const,
            confidenceLevel: 'low' as const,
            disclaimer: 'Illustrative risk estimate — not a calibrated forecast.' as const,
            dataLimitations: 'Server credentials unavailable.',
          },
          simulations: [],
        });
      }
    })().catch(() => ({
      schemaReady: false,
      matchFound: false,
      unavailableReason: 'Batch match unavailable — manager investigation required.',
      matches: [],
      blastRadius: {
        observedAffectedStores: 1,
        observedAffectedBatches: 0,
        potentiallyAffectedStores: 0,
        reportRatePerHour: 1,
        estimatedRiskLevel: 'low' as const,
        confidenceLevel: 'low' as const,
        disclaimer: 'Illustrative risk estimate — not a calibrated forecast.' as const,
        dataLimitations: 'Ghost Twin context unavailable.',
      },
      simulations: [],
    })),
  ]);
  const customerStage = mapToCustomerStage({
    incidentStatus: i.status,
    verificationStatus: wf.verification_status,
    hasOwner: Boolean(i.assigned_to || actionRows.some((a) => Boolean(a.assigned_to))),
    actionStatuses: actionRows.map((a) => a.status as string),
    resolvedAt: i.resolved_at,
  });
  const span = Date.parse(i.last_observed_at) - Date.parse(i.first_detected_at);
  const actionsList = (actions.data ?? []) as { id: string; status: string }[];
  const incidentStage =
    i.status === 'resolved'
      ? 'insights'
      : i.verification_status === 'awaiting_verification'
        ? 'resolution'
        : actionsList.length > 0 || i.assigned_to
          ? 'actions'
          : 'issues';
  const incidentNextStep: NextStepRecommendation =
    i.status === 'resolved'
      ? {
          eyebrow: tr.pages.recommendedNext,
          title: tr.navLabels['/brief'],
          detail: tr.pages.briefSub,
          tone: 'ok',
          primary: { label: tr.navLabels['/brief'], href: `/brief?region=${encodeURIComponent(i.region)}` },
          secondary: [
            { label: tr.navLabels['/radar'], href: `/radar?region=${encodeURIComponent(i.region)}` },
          ],
        }
      : i.verification_status === 'awaiting_verification'
        ? {
            eyebrow: tr.pages.recommendedNext,
            title: tr.incidents.workflow.awaitingMgrVerify,
            detail: tr.incidents.workflow.proofRequired,
            tone: 'info',
            primary: { label: tr.incidents.workflow.verifyResolve, href: '#resolution' },
            secondary: [{ label: tr.navLabels['/resolve'], href: '/resolve?view=action' }],
          }
        : !i.assigned_to
          ? {
              eyebrow: tr.pages.recommendedNext,
              title: tr.common.assignOwner,
              detail: tr.dashboard.tiles.criticalHint,
              tone: 'warn',
              primary: { label: tr.common.assignOwner, href: '#assign' },
              secondary: [{ label: tr.incidents.detail.createAction, href: '#actions' }],
            }
          : actionsList.length === 0
            ? {
                eyebrow: tr.pages.recommendedNext,
                title: tr.incidents.detail.createAction,
                detail: `${name(i.assigned_to)} · ${tr.incidents.detail.noActionsYet}`,
                tone: 'warn',
                primary: { label: tr.incidents.detail.createAction, href: '#actions' },
                secondary: [{ label: tr.incidents.workflow.uploadEvidence, href: '#resolution' }],
              }
            : i.observed_count < 2
              ? {
                  eyebrow: tr.pages.recommendedNext,
                  title: tr.navLabels['/resolve'],
                  detail: tr.pages.resolveSub,
                  tone: 'info',
                  primary: { label: tr.navLabels['/resolve'], href: '/resolve' },
                  secondary: [{ label: tr.incidents.workflow.uploadEvidence, href: '#resolution' }],
                }
              : {
                  eyebrow: tr.pages.recommendedNext,
                  title: tr.incidents.workflow.markReadyVerify,
                  detail: tr.incidents.workflow.proofRequired,
                  tone: 'info',
                  primary: { label: tr.incidents.workflow.uploadEvidence, href: '#resolution' },
                  secondary: [{ label: tr.navLabels['/resolve'], href: '/resolve' }],
                };

  return (
    <>
      <Link href={`/incidents?store=${encodeURIComponent(i.store_code)}`} className="mb-3 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-slate hover:text-cobalttext">
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        {tpl(tr.incidents.detail.backToAllStore, { store: i.store_code })}
      </Link>

      <WorkflowJourneyStrip
        current={incidentStage}
        filter={{ region: i.region, store: i.store_code }}
        counts={{
          issues: `${i.observed_count} ${tr.common.reportsUnit}`,
          actions: `${actionsList.length} ${tr.incidents.detail.actionsTitle}`,
        }}
      />

      <NextStepBanner className="mb-5" recommendation={incidentNextStep} />

      <header className="reveal panel mb-6 border-t-2 border-t-cobalt p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <PriorityBadge locale={locale} priority={raw.priority} overridden={raw.priority_overridden} />
              <SeverityBadge locale={locale} severity={i.severity} />
              <StatusPill locale={locale} status={i.status} />
              <span className="rounded border border-line bg-elevated px-2 py-0.5 font-mono text-[11px] text-slate">
                ID {i.id.slice(0, 8)}
              </span>
            </div>
            <h1 className="mt-2.5 text-[26px] leading-[1.12] tracking-tight text-ink sm:text-[30px]">
              <LocValue kind="title" value={i.title} category={i.category} initialLocale={locale} />
            </h1>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-slate">
              <span>
                <b className="text-ink"><LocValue kind="store" value={i.store_name} initialLocale={locale} /></b> ({i.store_code}) · <LocValue kind="region" value={i.region} initialLocale={locale} />
              </span>
              <span><LocValue kind="dept" value={i.department} initialLocale={locale} /></span>
              <span>
                {tr.common.ownerLabel}: <b className="text-ink">{name(i.assigned_to)}</b>
              </span>
              <span>{tr.incidents.detail.detectedLabel} {fmtDateTime(i.signal_detected_at ?? i.first_detected_at, locale)}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {canOperate && (
              <a href="#assign" className="btn">
                {tr.incidents.detail.takeActionBtn}
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Three-column Investigation Workspace on xl+ screens */}
      <div className="grid gap-5 xl:grid-cols-[1.08fr_1.32fr_0.95fr] xl:items-start">
        {/* Column 1: Assessment & Observed Facts */}
        <div className="min-w-0 space-y-5">
          <PriorityPanel inc={wf} isManager={isManager} locale={locale} />

          <AiBriefPanel brief={localizeBrief(aiBrief, locale)} title={tr.incidents.detail.centralBriefTitle} locale={locale} />

          <section className="panel reveal p-5" style={{ ['--i' as string]: 1 }}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="panel-title">{tr.incidents.detail.investigationSummary}</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-cobalt/35 bg-cobalt/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-cobalttext">
                <ShieldCheck className="h-3 w-3" aria-hidden />
                {tr.incidents.detail.computedFromRecords}
              </span>
            </div>
            <div className="mt-4 space-y-3 text-[13px]">
              <div>
                <div className="eyebrow">{tr.incidents.detail.whatHappened}</div>
                <p className="mt-1 text-ink/90">
                  {i.observed_count} {tr.common.reportsUnit} · <b className="text-ink"><LocValue kind="category" value={i.category} initialLocale={locale} /></b> · <LocValue kind="store" value={i.store_name} initialLocale={locale} /> ({i.baseline_count.toFixed(2)})
                </p>
              </div>
              <div>
                <div className="eyebrow">{tr.incidents.detail.confirmedSources}</div>
                <p className="mt-1 text-ink/90">
                  {channels.length} {tr.scout.channelsLabel} ({channels.map((c) => tr.enums.channel[String(c)] ?? String(c).replace('_', ' ')).join(', ') || tr.common.none}),{' '}
                  {Math.round(i.corroboration_score * 100)}{tr.incidents.corrobSuffix} · {Math.round(Number(raw.confidence) * 100)}%
                </p>
              </div>
              <div>
                <div className="eyebrow">{tr.incidents.detail.howChanging}</div>
                <p className="mt-1 text-ink/90">
                  {fmtDateTime(i.first_detected_at, locale)} → {fmtDateTime(i.last_observed_at, locale)}
                  {i.detection_lead_hours !== null && (
                    <>
                      {' · '}
                      <b className="text-cobalttext">{fmtHours(i.detection_lead_hours, locale)}</b>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-line bg-elevated/55 p-4">
              <BaselineBar locale={locale} observed={i.observed_count} expected={i.baseline_count} />
              <div className="mt-3 flex flex-wrap gap-3 border-t border-line/60 pt-2.5">
                <ScoreMeter
                  value={i.anomaly_score}
                  max={6}
                  label={tr.incidents.detail.howUnusual}
                  text={`${i.anomaly_score.toFixed(1)}σ${i.anomaly_score >= 5.95 ? '+' : ''}`}
                />
                <ScoreMeter value={i.corroboration_score} label={tr.incidents.detail.confirmedSources} />
              </div>
            </div>

            {dedupeResult.matches.length > 0 && (
              <div className="mt-4 rounded-lg border border-line bg-surface p-3.5 text-[12.5px]">
                <div className="eyebrow text-cobalttext">{tr.incidents.detail.crossChannelDedupe} ({dedupeResult.clusters.length})</div>
                <ul className="mt-2 space-y-1.5 text-slate">
                  {dedupeResult.matches.slice(0, 4).map((m) => (
                    <li key={`${m.primaryId}-${m.matchedId}`} className="flex flex-wrap items-center justify-between gap-2">
                      <span>{m.reasons.join(' · ')}</span>
                      <span className={`rounded px-2 py-0.5 text-[11px] font-bold ${m.needsReview ? 'bg-amber/15 text-ambertext' : 'bg-mint/20 text-teal'}`}>
                        {Math.round(m.confidence * 100)}% {m.needsReview ? tr.incidents.detail.needsReview : tr.incidents.detail.linkedDuplicate}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="mt-4 flex items-start gap-2 rounded-lg border border-violetaccent/35 bg-violetaccent/10 px-3 py-2.5 text-[12.5px]">
              <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-violettext" aria-hidden />
              <div>
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-violettext">
                  {tr.incidents.detail.recommendedPlaybook}
                </span>
                <br />
                <span className="text-ink/95">{RECOMMENDATION[i.category as Category] ?? RECOMMENDATION.other}</span>
              </div>
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-[11.5px] text-slate">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {tr.scout.confirmedFacts}
            </p>
          </section>

          <GhostTwinPanel
            incidentId={i.id}
            initialGhostTwin={ghostTwinCtx}
            consensus={{
              consensusScore: consensusMetaRes?.consensus_score ?? null,
              consensusConfidence: consensusMetaRes?.consensus_confidence ?? null,
              consensusBasis: consensusMetaRes?.consensus_basis ?? null,
              independentCount: consensusMetaRes?.consensus_independent_count ?? null,
              locationZone: consensusMetaRes?.location_zone ?? null,
              matchedSku: consensusMetaRes?.matched_sku ?? null,
              matchedBatchNumber: consensusMetaRes?.matched_batch_number ?? null,
              customerBroadcast: consensusMetaRes?.customer_broadcast_message ?? null,
              observedCount: i.observed_count,
            }}
            isManager={isManager}
          />

          <IncidentClosedLoopPanels
            incidentId={i.id}
            result={closedLoopCtx}
            isManager={isManager}
            team={team}
            locale={locale}
          />

          <section className="panel p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="panel-title">{tr.incidents.detail.confirmedFactsTitle}</h2>
              <span className="text-[11px] text-slate">{tr.incidents.detail.directRecordsOnly}</span>
            </div>
            <dl className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
              {facts.map(([k, v]) => (
                <div key={k} className="border-b border-line/70 pb-1.5">
                  <dt className="eyebrow">{k}</dt>
                  <dd className="text-[12.5px] font-semibold text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>

        {/* Column 2: Resolution Workflow & Evidence Timeline */}
        <div className="min-w-0 space-y-5">
          <ResolutionPanel
            inc={wf}
            evidence={evidenceViews}
            actions={actionRows}
            me={me ? { id: me.id, role: me.role } : null}
            name={(id) => name(id)}
            complaint={complaint}
            locale={locale}
          />

          <section className="panel p-5" aria-label={tr.incidents.detail.timelineTitle}>
            <h2 className="panel-title mb-4">
              {tr.incidents.detail.timelineTitle}{' '}
              <span className="ml-1 font-sans text-[13px] font-semibold text-slate">· {evidence.length} {tr.common.reportsUnit}</span>
            </h2>
            {fb.error ? (
              <ErrorPanel locale={locale} message={fb.error.message} />
            ) : items.length === 0 ? (
              <EmptyState title={tr.scout.noLinkedFeedback} />
            ) : (
              <ol className="relative ml-3 space-y-5 border-l-2 border-line pl-7">
                {items.map((it, n) => {
                  if (it.kind === 'report') {
                    const f = it.r.feedback;
                    const dup = it.r.relation === 'duplicate';
                    return (
                      <li key={n} className={`relative ${dup ? 'opacity-70' : ''}`}>
                        <span className="absolute -left-[41px] grid h-7 w-7 place-items-center rounded-full border-2 border-surface bg-cobalt text-white">
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                        </span>
                        <div className="rounded-lg border border-line bg-elevated/45 p-3">
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="rounded-full bg-cobalt/15 px-2 py-0.5 font-bold uppercase tracking-wider text-cobalttext">
                              {tr.enums.channel[String(f.channel)] ?? String(f.channel).replace('_', ' ')}
                            </span>
                            <span className="text-slate">
                              {fmtDateTime(f.timestamp, locale)} · {f.language}
                            </span>
                            {n === firstReport && (
                              <span className="rounded-full bg-amber/20 px-2 py-0.5 font-bold uppercase tracking-wider text-ambertext">
                                {tr.incidents.detail.firstObservation}
                              </span>
                            )}
                            {dup && (
                              <span className="rounded-full border border-line bg-canvas px-2 py-0.5 font-bold uppercase tracking-wider text-slate">
                                {tr.incidents.detail.duplicateTag}
                              </span>
                            )}
                          </div>
                          <p className="mt-2 text-[13.5px] text-ink">{f.original_text}</p>
                          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-slate">
                            <span>
                              {tr.common.categoryLabel} <b className="text-ink">{getCategoryLabel(f.category, locale)}</b>
                            </span>
                            <span>
                              {tr.common.severityLabel} <b className={sevCls[f.severity] ?? 'text-ink'}>{tr.enums.severity[f.severity as keyof typeof tr.enums.severity] ?? f.severity}</b>
                            </span>
                            <span>
                              {tr.incidents.detail.factConfidence} <b className="text-ink">{Math.round(Number(f.confidence) * 100)}%</b>
                            </span>
                          </div>
                        </div>
                      </li>
                    );
                  }
                  if (it.kind === 'signal') {
                    return (
                      <li key={n} className="relative">
                        <span className="absolute -left-[41px] grid h-7 w-7 place-items-center rounded-full border-2 border-surface bg-coral text-white">
                          <Radar className="h-3.5 w-3.5" aria-hidden />
                        </span>
                        <div className="text-[11px] font-semibold text-slate">{fmtDateTime(it.at, locale)}</div>
                        <div className="text-[13.5px] font-bold text-coraltext">{tr.incidents.detail.factSignalDetected}</div>
                        <div className="text-[12.5px] text-slate">
                          {i.observed_count} / {i.baseline_count.toFixed(2)}
                        </div>
                      </li>
                    );
                  }
                  const e = it.e;
                  const Icon = EVICON[e.event_type] ?? CircleDot;
                  return (
                    <li key={n} className="relative">
                      <span className="absolute -left-[41px] grid h-7 w-7 place-items-center rounded-full border-2 border-surface bg-elevated text-cobalttext">
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                      </span>
                      <div className="text-[11px] font-semibold text-slate">
                        {fmtDateTime(e.created_at, locale)}
                        {e.actor_id ? ` · ${name(e.actor_id)}` : ''}
                      </div>
                      <div className="text-[13px] text-ink">
                        {e.description}
                        {e.event_type === 'owner_assigned' && e.metadata?.to ? `: ${name(e.metadata.to)}` : ''}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>

        {/* Column 3: Operations Controls, Actions, Notes & Technical Score */}
        <div className="min-w-0 space-y-5">
          <section id="assign" className="panel scroll-mt-24 p-5">
            <h2 className="panel-title mb-3">{tr.incidents.detail.operationsTitle}</h2>
            {!canOperate ? (
              <p className="text-[12.5px] text-slate">{tr.incidents.detail.readOnlyNotice}</p>
            ) : (
              <div className="space-y-4">
                {i.status === 'resolved' || i.status === 'dismissed' ? (
                  <p className="text-[12.5px] text-slate">
                    <StatusPill locale={locale} status={i.status} />
                  </p>
                ) : (
                  <ActionForm action={statusAction} label={tr.incidents.detail.updateStatus} className="space-y-2">
                    <input type="hidden" name="incidentId" value={i.id} />
                    <label className="block">
                      <span className="eyebrow">{tr.common.statusLabel}</span>
                      <select name="status" defaultValue={i.status} className={`${sel} mt-1`}>
                        {STATUSES.filter(
                          (st) => st !== 'resolved' && (isManager || (st !== 'dismissed' && st !== 'new') || st === i.status),
                        ).map((st) => (
                          <option key={st} value={st}>
                            {tr.enums.status[st as keyof typeof tr.enums.status] ?? st}
                          </option>
                        ))}
                      </select>
                    </label>
                  </ActionForm>
                )}
                {i.status !== 'resolved' && i.status !== 'dismissed' && (
                  <ActionForm action={escalateIncidentAction} label={tr.incidents.detail.escalateWithReason} ghost className="space-y-2 border-t border-line pt-3">
                    <input type="hidden" name="incidentId" value={i.id} />
                    <label className="block">
                      <span className="eyebrow">{tr.incidents.detail.escalateWithReason}</span>
                      <textarea
                        name="reason"
                        required
                        minLength={8}
                        maxLength={500}
                        rows={2}
                        placeholder={tr.incidents.detail.escalatePlaceholder}
                        className={`${sel} mt-1`}
                      />
                    </label>
                  </ActionForm>
                )}
                {isManager ? (
                  <ActionForm
                    action={assignAction}
                    label={tr.common.saveOwner}
                    nextStep={{ label: tr.incidents.detail.createAction, href: `/incidents/${i.id}#actions` }}
                    className="space-y-2 border-t border-line pt-3"
                  >
                    <input type="hidden" name="incidentId" value={i.id} />
                    <label className="block">
                      <span className="eyebrow">{tr.common.ownerLabel}</span>
                      <select name="assigneeId" defaultValue={i.assigned_to ?? ''} className={`${sel} mt-1`}>
                        <option value="">{tr.common.unassigned}</option>
                        {team.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({tr.enums.role[p.role as keyof typeof tr.enums.role] ?? p.role})
                          </option>
                        ))}
                      </select>
                    </label>
                  </ActionForm>
                ) : (
                  <p className="text-[12.5px]">
                    {tr.common.ownerLabel}: <b>{name(i.assigned_to)}</b>
                  </p>
                )}
              </div>
            )}
          </section>

          <section id="actions" className="panel scroll-mt-24 p-5">
            <h2 className="panel-title mb-3">{tr.incidents.detail.actionsTitle} ({(actions.data ?? []).length})</h2>
            {actions.error ? (
              <ErrorPanel locale={locale} message={actions.error.message} />
            ) : !(actions.data ?? []).length ? (
              <div className="mb-3 text-[12.5px] text-slate">{tr.incidents.detail.noActionsYet}</div>
            ) : (
              <ul className="mb-4 space-y-3">
                {(actions.data as any[]).map((a) => {
                  const od = isOverdue(a.due_date, a.status, today);
                  return (
                    <li
                      key={a.id}
                      className={`rounded-lg border p-3 text-[12.5px] ${
                        od ? 'border-coral/60 bg-coral/10' : 'border-line bg-elevated/45'
                      }`}
                    >
                      <div className="font-bold text-ink">{a.title}</div>
                      <div className="mt-0.5 text-slate">
                        {tr.enums.department[a.department] ?? a.department} · {name(a.assigned_to)} · {a.due_date ?? '—'}
                        {od && <span className="ml-2 font-bold text-coraltext">{tr.common.overdue}</span>}
                      </div>
                      {a.description && <p className="mt-1 text-ink/90">{a.description}</p>}
                      {canOperate && a.status !== 'resolved' && (isManager || a.assigned_to === me?.id) ? (
                        <ActionForm
                          action={actionStatusAction}
                          label={tr.common.save}
                          ghost
                          nextStep={{ label: tr.incidents.workflow.uploadEvidence, href: `/incidents/${i.id}#resolution` }}
                          className="mt-2 flex flex-wrap items-center gap-2"
                        >
                          <input type="hidden" name="incidentId" value={i.id} />
                          <input type="hidden" name="actionId" value={a.id} />
                          <select name="status" defaultValue={a.status} aria-label={tr.common.statusLabel} className="field">
                            {ACTION_STATUSES.filter((st) => st !== 'resolved' && st !== 'new').map((st) => (
                              <option key={st} value={st}>
                                {st === 'escalated' ? tr.incidents.detail.escalatedNeedHelp : (tr.enums.status[st as keyof typeof tr.enums.status] ?? st)}
                              </option>
                            ))}
                          </select>
                        </ActionForm>
                      ) : (
                        <div className="mt-1 font-semibold text-ink">{tr.enums.status[a.status as keyof typeof tr.enums.status] ?? a.status}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {isManager && (
              <ActionForm
                action={createActionAction}
                label={tr.incidents.detail.createAction}
                nextStep={{ label: tr.navLabels['/resolve'], href: `/resolve?store=${encodeURIComponent(i.store_code)}` }}
                className="space-y-2 border-t border-line pt-3"
              >
                <input type="hidden" name="incidentId" value={i.id} />
                <div className="eyebrow">{tr.incidents.detail.newAction}</div>
                <input name="title" required maxLength={200} placeholder={tr.incidents.detail.newAction} aria-label={tr.incidents.detail.newAction} className={sel} />
                <textarea name="description" rows={2} maxLength={4000} placeholder={tr.common.optional} aria-label={tr.common.optional} className={sel} />
                <div className="grid grid-cols-2 gap-2">
                  <select name="department" defaultValue={i.department} aria-label={tr.common.departmentLabel} className={sel}>
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>{tr.enums.department[d] ?? d}</option>
                    ))}
                  </select>
                  <select name="priority" defaultValue="medium" aria-label={tr.common.severityLabel} className={sel}>
                    {SEVERITIES.map((d) => (
                      <option key={d} value={d}>{tr.enums.severity[d] ?? d}</option>
                    ))}
                  </select>
                  <select name="assigneeId" defaultValue="" aria-label={tr.common.ownerLabel} className={sel}>
                    <option value="">{tr.common.unassigned}</option>
                    {team.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input name="dueDate" type="date" aria-label={tr.dashboard.targetDue} className={sel} />
                </div>
              </ActionForm>
            )}
          </section>

          <IncidentTrackingPanel
            incidentId={i.id}
            initialThread={trackingThread}
            customerStatusLabel={customerStage.label}
            canReply={canOperate}
            isAdmin={me?.role === 'admin'}
            locale={locale}
          />

          <section className="panel p-5">
            <h2 className="panel-title mb-3">{tr.incidents.detail.notesTitle} ({(notes.data ?? []).length})</h2>
            {canOperate && (
              <ActionForm action={noteAction} label={tr.incidents.detail.addNote} className="mb-4 space-y-2">
                <input type="hidden" name="incidentId" value={i.id} />
                <label className="block">
                  <span className="sr-only">{tr.incidents.detail.notesTitle}</span>
                  <textarea
                    name="content"
                    required
                    maxLength={4000}
                    rows={3}
                    className={sel}
                    placeholder={tr.incidents.detail.notePlaceholder}
                  />
                </label>
              </ActionForm>
            )}
            {notes.error ? (
              <ErrorPanel locale={locale} message={notes.error.message} />
            ) : !(notes.data ?? []).length ? (
              <div className="text-[12.5px] text-slate">{tr.incidents.detail.noNotesYet}</div>
            ) : (
              <ul className="space-y-3">
                {(notes.data as any[]).map((n) => (
                  <li key={n.id} className="border-l-2 border-cobalt pl-3 text-[13px]">
                    <div className="text-[11px] font-semibold text-slate">
                      {name(n.user_id)} · {fmtDateTime(n.created_at, locale)}
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-ink">{n.content}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel p-5">
            <details>
              <summary className="cursor-pointer text-[13px] font-semibold text-ink hover:text-cobalttext">
                {tr.incidents.detail.technicalRanking} ({i.priority_score})
              </summary>
              {factors.length === 0 ? (
                <div className="mt-2 text-[12px] text-slate">{tr.incidents.detail.noFactors}</div>
              ) : (
                <ul className="mt-2 space-y-1 text-[12.5px]">
                  {factors.map((f) => (
                    <li key={f.name} className="flex justify-between border-b border-line/70 pb-1">
                      <span className="text-ink/90">
                        <b className="capitalize text-ink">{f.name}</b> — {f.reason}
                      </span>
                      <span className="font-bold text-cobalttext">+{f.points}</span>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </section>
        </div>
      </div>
    </>
  );
}
