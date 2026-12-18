import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Info,
  Layers,
  Lightbulb,
  Network,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { Stage10Result } from '@/lib/closed-loop/config';
import type {
  CrossStoreAdvisoryRow,
  IncidentClosedLoopContext,
  StoredActionRecommendation,
  StoredEffectiveness,
  StoredRecurrenceLink,
} from '@/lib/closed-loop/repo';
import type { RiskWatchResult } from '@/lib/closed-loop/risk-watch';
import { ActionForm } from '@/components/ActionForm';
import { RecurrenceConfirmFields } from '@/components/RecurrenceConfirmFields';
import { reviewRecurrenceAction, decideRecommendationAction } from '@/app/closed-loop-actions';
import { fmtDateTime } from '@/components/ui';
import { getCategoryLabel } from '@/lib/category-labels';
import { getTranslations, tpl, type RivetLocale } from '@/lib/i18n-core';
import { localizeRiskBadge, localizeSharedCause, localizeStoreName } from '@/lib/i18n/localize-data';

type TeamMember = { id: string; name: string; role: string };

const EFFECTIVENESS_CLS: Record<StoredEffectiveness['status'], { key: 'improved' | 'flat' | 'relapsed' | 'insufficient_data'; cls: string }> = {
  observed_improvement: { key: 'improved', cls: 'border-mint/40 bg-mint/15 text-teal' },
  no_significant_change: { key: 'flat', cls: 'border-cobalt/40 bg-cobalt/10 text-cobalttext' },
  possible_relapse: { key: 'relapsed', cls: 'border-coral/40 bg-coral/15 text-coraltext' },
  insufficient_data: { key: 'insufficient_data', cls: 'border-amber/40 bg-amber/15 text-ambertext' },
};

export function ClosedLoopStateBanner({
  title,
  status,
  reason,
}: {
  title: string;
  status: 'disabled' | 'unavailable';
  reason: string;
}) {
  return (
    <section className="panel p-4" aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-cobalttext" aria-hidden />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-cobalttext">{title}</span>
              <span className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[10px] font-bold uppercase text-slate">
                {status === 'disabled' ? 'Stage 10 disabled' : 'Migration not active'}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-slate">{reason}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function IncidentClosedLoopPanels({
  incidentId,
  result,
  isManager,
  team,
  locale = 'en',
}: {
  incidentId: string;
  result: Stage10Result<IncidentClosedLoopContext>;
  isManager: boolean;
  team: TeamMember[];
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  if (result.status !== 'ready') {
    return (
      <ClosedLoopStateBanner
        title={tr.incidents.closedLoop.heading}
        status={result.status}
        reason={result.reason}
      />
    );
  }

  const { effectiveness, recurrences, recommendations } = result.data;
  const effMeta = effectiveness ? EFFECTIVENESS_CLS[effectiveness.status] : null;
  const evidenceRecs = recommendations.filter((r) => r.source_type === 'evidence_backed');
  const playbookRecs = recommendations.filter((r) => r.source_type === 'rule_playbook');

  return (
    <div className="space-y-4">
      {/* Did the fix work? */}
      <section className="panel p-5" aria-label={tr.incidents.closedLoop.didFixWork}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="panel-title flex items-center gap-2">
            <Activity className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.incidents.closedLoop.didFixWork}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {effectiveness && (
              <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[10.5px] font-semibold text-slate">
                {tpl(tr.incidents.closedLoop.checkWindowDays, { days: effectiveness.window_days })}
              </span>
            )}
            {effMeta && (
              <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${effMeta.cls}`}>
                {tr.enums.effectiveness[effMeta.key]}
              </span>
            )}
          </div>
        </div>

        {!effectiveness ? (
          <p className="mt-2.5 text-[12.5px] text-slate">{tr.enums.effectiveness.insufficient_data}</p>
        ) : (
          <div className="mt-3 space-y-3 text-[12.5px]">
            <p className="leading-relaxed text-ink">{effectiveness.summary}</p>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-line bg-elevated/45 p-2.5">
                <div className="eyebrow">{tr.incidents.closedLoop.beforeLabel} ({effectiveness.observed_pre_days}d)</div>
                <div className="mt-0.5 text-[15px] font-extrabold text-ink">{effectiveness.before_count}</div>
              </div>
              <div className="rounded-lg border border-line bg-elevated/45 p-2.5">
                <div className="eyebrow">{tr.incidents.closedLoop.afterLabel} ({effectiveness.observed_post_days}d)</div>
                <div className="mt-0.5 text-[15px] font-extrabold text-ink">{effectiveness.after_count}</div>
              </div>
              <div className="rounded-lg border border-line bg-elevated/45 p-2.5">
                <div className="eyebrow">{tr.incidents.closedLoop.deltaLabel}</div>
                <div className="mt-0.5 text-[15px] font-extrabold text-ink">
                  {effectiveness.relative_change_pct !== null ? `${effectiveness.relative_change_pct > 0 ? '+' : ''}${effectiveness.relative_change_pct}%` : 'n/a'}
                </div>
              </div>
              <div className="rounded-lg border border-line bg-elevated/45 p-2.5">
                <div className="eyebrow">{tr.incidents.closedLoop.confidenceLabel}</div>
                <div className="mt-0.5 text-[13px] font-bold capitalize text-ink">{effectiveness.confidence}</div>
              </div>
            </div>
            <p className="flex items-start gap-1.5 rounded-lg border border-line/80 bg-surface px-3 py-2 text-[11.5px] text-slate">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cobalttext" aria-hidden />
              <span>
                {tr.incidents.closedLoop.observationalBadge}
                {effectiveness.limitations.length ? ` · ${effectiveness.limitations.join(' ')}` : ''}
              </span>
            </p>
          </div>
        )}
      </section>

      {/* Is this problem happening again? */}
      <section className="panel p-5" aria-label={tr.incidents.closedLoop.happeningAgain}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="panel-title flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-ambertext" aria-hidden />
            {tr.incidents.closedLoop.happeningAgain} ({recurrences.length})
          </h2>
          <span className="text-[11px] text-slate">{tr.incidents.closedLoop.managerConfirmRequired}</span>
        </div>

        {recurrences.length === 0 ? (
          <p className="mt-2.5 text-[12.5px] text-slate">{tr.common.none}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {recurrences.map((r: StoredRecurrenceLink) => (
              <li key={r.id} className="rounded-xl border border-line bg-elevated/40 p-3.5 text-[12.5px]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/incidents/${r.prior_incident_id}`} className="font-bold text-ink hover:text-cobalttext hover:underline">
                        {r.prior_title ?? tr.incidents.closedLoop.priorResolved}
                      </Link>
                      <span className="rounded-full border border-amber/40 bg-amber/15 px-2 py-0.5 text-[10px] font-bold uppercase text-ambertext">
                        {Math.round(r.score * 100)}{tr.incidents.closedLoop.matchPct} · {r.confidence}
                      </span>
                      <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] font-bold uppercase text-slate">
                        {r.review_status}
                      </span>
                    </div>
                    <div className="mt-1 text-[11.5px] text-slate">
                      {tr.enums.status.resolved} {fmtDateTime(r.prior_resolved_at, locale)} ({r.days_since_resolution}d)
                      {r.shared_terms.length > 0 ? ` · ${tr.incidents.closedLoop.sharedClues} ${r.shared_terms.join(', ')}` : ''}
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-ink/90">{r.explanation}</p>
                {(r.prior_intervention || r.recommended_next_action) && (
                  <div className="mt-2 space-y-1 rounded-lg border border-line/70 bg-surface px-3 py-2 text-[11.5px]">
                    {r.prior_intervention && (
                      <div>
                        <span className="font-semibold text-slate">{tr.incidents.closedLoop.priorFixTried}</span>{' '}
                        <span className="text-ink">{r.prior_intervention}</span>
                      </div>
                    )}
                    {r.recommended_next_action && (
                      <div>
                        <span className="font-semibold text-cobalttext">{tr.incidents.closedLoop.suggestedNext}</span>{' '}
                        <span className="text-ink">{r.recommended_next_action}</span>
                      </div>
                    )}
                  </div>
                )}
                {isManager && r.review_status === 'pending' && (
                  <div className="mt-3 flex flex-wrap items-start gap-2 border-t border-line/70 pt-3">
                    <ActionForm action={reviewRecurrenceAction} label={tr.incidents.closedLoop.confirmRecurrence} className="flex flex-wrap items-start gap-2">
                      <input type="hidden" name="linkId" value={r.id} />
                      <input type="hidden" name="incidentId" value={incidentId} />
                      <input type="hidden" name="decision" value="confirmed" />
                      <RecurrenceConfirmFields />
                    </ActionForm>
                    <ActionForm action={reviewRecurrenceAction} label={tr.incidents.closedLoop.notRelatedDismiss} ghost className="inline-flex flex-wrap items-center gap-1.5">
                      <input type="hidden" name="linkId" value={r.id} />
                      <input type="hidden" name="incidentId" value={incidentId} />
                      <input type="hidden" name="decision" value="dismissed" />
                      <input type="hidden" name="reopenPrior" value="false" />
                      <input
                        name="note"
                        maxLength={200}
                        placeholder={tr.common.optional}
                        aria-label={tr.common.optional}
                        className="field !min-h-[30px] !w-40 !py-1 !text-[12px]"
                      />
                    </ActionForm>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Recommended Next Steps */}
      <section className="panel p-5" aria-label={tr.incidents.closedLoop.recommendedSteps}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="panel-title flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.incidents.closedLoop.recommendedSteps} ({recommendations.length})
          </h2>
          <span className="text-[11px] text-slate">
            {evidenceRecs.length} {tr.incidents.closedLoop.provenPastFixes} · {playbookRecs.length} {tr.incidents.closedLoop.standardPlaybook}
          </span>
        </div>

        {recommendations.length === 0 ? (
          <p className="mt-2.5 text-[12.5px] text-slate">{tr.common.none}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {recommendations.map((rec: StoredActionRecommendation) => {
              const isEvidence = rec.source_type === 'evidence_backed';
              return (
                <li key={rec.id} className="rounded-xl border border-line bg-elevated/40 p-3.5 text-[12.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                          isEvidence
                            ? 'border-mint/45 bg-mint/15 text-teal'
                            : 'border-violetaccent/40 bg-violetaccent/15 text-violettext'
                        }`}
                      >
                        {isEvidence ? `${tr.incidents.closedLoop.provenPastFixes} (${rec.support_count})` : tr.incidents.closedLoop.rulePlaybookBadge}
                      </span>
                      <span className="font-bold text-ink">{rec.title}</span>
                    </div>
                    <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] font-bold uppercase text-slate">
                      {rec.status}
                    </span>
                  </div>
                  <p className="mt-1.5 text-ink/90">{rec.description}</p>
                  <p className="mt-1 text-[11.5px] text-slate">{rec.why_suggested}</p>
                  {isEvidence && (
                    <div className="mt-1.5 text-[11px] text-slate">
                      {rec.verified_count} {tr.common.verified} · {rec.effective_count} {tr.enums.effectiveness.improved}
                      {rec.median_resolution_hours !== null ? ` · ${rec.median_resolution_hours}${tr.common.hoursShort}` : ''}
                    </div>
                  )}
                  {isManager && rec.status === 'pending' && (
                    <div className="mt-3 flex flex-wrap items-start gap-2 border-t border-line/70 pt-3">
                      <ActionForm action={decideRecommendationAction} label={tr.incidents.closedLoop.approveCreateAction} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="recommendationId" value={rec.id} />
                        <input type="hidden" name="incidentId" value={incidentId} />
                        <input type="hidden" name="decision" value="approved" />
                        <input type="hidden" name="priority" value={rec.priority} />
                        <select name="assigneeId" defaultValue="" className="field !min-h-[30px] !w-auto !py-1 !text-[12px]">
                          <option value="">{tr.common.unassigned}</option>
                          {team.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      </ActionForm>
                      <ActionForm action={decideRecommendationAction} label={tr.incidents.workflow.reject} ghost className="inline-flex items-center">
                        <input type="hidden" name="recommendationId" value={rec.id} />
                        <input type="hidden" name="incidentId" value={incidentId} />
                        <input type="hidden" name="decision" value="rejected" />
                      </ActionForm>
                    </div>
                  )}
                  {rec.created_action_id && (
                    <div className="mt-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-teal">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      {tr.incidents.closedLoop.approvedByMgr}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export function SignalsClosedLoopSection({
  riskWatch,
  advisories,
  locale = 'en',
}: {
  riskWatch: Stage10Result<RiskWatchResult>;
  advisories: Stage10Result<CrossStoreAdvisoryRow[]>;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  if (riskWatch.status !== 'ready' && advisories.status !== 'ready') {
    const status = riskWatch.status === 'unavailable' || advisories.status === 'unavailable' ? 'unavailable' : 'disabled';
    const reason = status === 'unavailable' && advisories.status === 'unavailable' ? advisories.reason : riskWatch.reason;
    return <ClosedLoopStateBanner title={tr.incidents.closedLoop.riskWatchHeading} status={status} reason={reason} />;
  }

  const flagged =
    riskWatch.status === 'ready'
      ? riskWatch.data.indicators.filter((ind) => ind.riskLevel === 'elevated' || ind.riskLevel === 'watch')
      : [];
  const advisoryList = advisories.status === 'ready' ? advisories.data : [];

  return (
    <section className="mb-5 grid gap-4 lg:grid-cols-2" aria-label={tr.incidents.closedLoop.riskWatchHeading}>
      <div className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="eyebrow flex items-center gap-1.5 text-ambertext">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden />
              {tr.incidents.closedLoop.riskWatchHeading}
            </div>
            <h2 className="panel-title mt-0.5">{tr.incidents.closedLoop.earlyRiskIndicators}</h2>
          </div>
          <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[10.5px] font-bold text-slate">
            {tr.incidents.closedLoop.feedbackPatternsBadge}
          </span>
        </div>

        {riskWatch.status !== 'ready' ? (
          <p className="mt-3 text-[12px] text-slate">{riskWatch.reason}</p>
        ) : flagged.length === 0 ? (
          <p className="mt-3 text-[12.5px] text-slate">{tr.incidents.closedLoop.emptyRiskWatch}</p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {flagged.slice(0, 4).map((ind) => (
              <li key={`${ind.storeId}-${ind.category}`} className="rounded-xl border border-line bg-elevated/45 p-3 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-ink">
                    {localizeStoreName(ind.storeName, locale)} ({ind.storeCode}) · {getCategoryLabel(ind.category, locale)}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                      ind.riskLevel === 'elevated'
                        ? 'border-coral/40 bg-coral/15 text-coraltext'
                        : 'border-amber/40 bg-amber/15 text-ambertext'
                    }`}
                  >
                    {localizeRiskBadge(ind.riskLevel, locale)}
                  </span>
                </div>
                <p className="mt-1 text-[12px] text-slate">{localizeSharedCause(ind.reasons[0], locale) || tr.signals.chartSub}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
              <Network className="h-3.5 w-3.5" aria-hidden />
              {tr.incidents.closedLoop.sharedPatternsHeading}
            </div>
            <h2 className="panel-title mt-0.5">{tr.incidents.closedLoop.sharedIssuesAcrossStores}</h2>
          </div>
          <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[10.5px] font-bold text-slate">
            {tr.incidents.closedLoop.scopeFilteredBadge}
          </span>
        </div>

        {advisories.status !== 'ready' ? (
          <p className="mt-3 text-[12px] text-slate">{advisories.reason}</p>
        ) : advisoryList.length === 0 ? (
          <p className="mt-3 text-[12.5px] text-slate">{tr.incidents.closedLoop.emptySharedPatterns}</p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {advisoryList.slice(0, 4).map((adv) => (
              <li key={adv.cluster_id} className="rounded-xl border border-line bg-elevated/45 p-3 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-ink">
                    {getCategoryLabel(adv.category, locale)} · {adv.visible_store_codes.join(', ')}
                  </span>
                  <span className="rounded-full border border-cobalt/40 bg-cobalt/10 px-2 py-0.5 text-[10px] font-bold uppercase text-cobalttext">
                    {localizeRiskBadge(adv.confidence, locale)} · {adv.total_store_count} {tr.common.storesUnit}
                  </span>
                </div>
                <p className="mt-1 text-[12px] text-slate">
                  {localizeSharedCause(adv.possible_shared_causes[0], locale) || tr.incidents.closedLoop.sharedIssuesAcrossStores}
                  {adv.out_of_scope_peer_count > 0 ? ` (+${adv.out_of_scope_peer_count} ${tr.common.storesUnit})` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function RadarClosedLoopSection({
  riskWatch,
  advisories,
  locale = 'en',
}: {
  riskWatch: Stage10Result<RiskWatchResult>;
  advisories: Stage10Result<CrossStoreAdvisoryRow[]>;
  locale?: RivetLocale;
}) {
  return <SignalsClosedLoopSection riskWatch={riskWatch} advisories={advisories} locale={locale} />;
}

export function BriefClosedLoopSection({
  effectiveness,
  recurrences,
  recommendations,
  status: result,
  locale = 'en',
}: {
  effectiveness: Record<string, StoredEffectiveness>;
  recurrences: Record<string, StoredRecurrenceLink[]>;
  recommendations: Record<string, StoredActionRecommendation[]>;
  status: Stage10Result<unknown>;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  if (result.status !== 'ready') {
    return (
      <div className="mt-5">
        <ClosedLoopStateBanner title={tr.incidents.closedLoop.briefOutcomesHeading} status={result.status} reason={result.reason} />
      </div>
    );
  }

  const effList = Object.values(effectiveness);
  const improved = effList.filter((e) => e.status === 'observed_improvement').length;
  const relapse = effList.filter((e) => e.status === 'possible_relapse').length;
  const pendingRecurrence = Object.values(recurrences)
    .flat()
    .filter((r) => r.review_status === 'pending').length;
  const evidenceBacked = Object.values(recommendations)
    .flat()
    .filter((r) => r.source_type === 'evidence_backed').length;

  return (
    <section className="panel mt-5 p-5" aria-label={tr.incidents.closedLoop.summaryHeading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <Layers className="h-3.5 w-3.5" aria-hidden />
            {tr.incidents.closedLoop.summaryHeading}
          </div>
          <h2 className="panel-title mt-0.5">{tr.incidents.closedLoop.briefOutcomesHeading}</h2>
        </div>
        <span className="text-[11.5px] text-slate">{tr.incidents.closedLoop.observationalBadge}</span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.enums.effectiveness.improved}</div>
          <div className="stat mt-1 text-teal">{improved}</div>
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.enums.effectiveness.relapsed}</div>
          <div className={`stat mt-1 ${relapse ? 'text-coraltext' : 'text-ink'}`}>{relapse}</div>
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.common.pending}</div>
          <div className={`stat mt-1 ${pendingRecurrence ? 'text-ambertext' : 'text-ink'}`}>{pendingRecurrence}</div>
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.incidents.closedLoop.provenPastFixes}</div>
          <div className="stat mt-1 text-cobalttext">{evidenceBacked}</div>
        </div>
      </div>
      {effList.length === 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-[12px] text-slate">
          <AlertTriangle className="h-3.5 w-3.5 text-ambertext" aria-hidden />
          {tr.enums.effectiveness.insufficient_data}
        </p>
      )}
    </section>
  );
}

export function RecommendationSourceBadge({
  recommendations,
  locale = 'en',
}: {
  recommendations?: StoredActionRecommendation[];
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const ev = recommendations?.find((r) => r.source_type === 'evidence_backed');
  if (ev) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-mint/45 bg-mint/15 px-2 py-0.5 text-[10px] font-bold uppercase text-teal">
        <Sparkles className="h-3 w-3" aria-hidden />
        {tpl(tr.incidents.closedLoop.evidenceBacked, { count: ev.support_count })}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-violetaccent/40 bg-violetaccent/10 px-2 py-0.5 text-[10px] font-bold uppercase text-violettext">
      <Lightbulb className="h-3 w-3" aria-hidden />
      {tr.incidents.closedLoop.rulePlaybookBadge}
    </span>
  );
}
