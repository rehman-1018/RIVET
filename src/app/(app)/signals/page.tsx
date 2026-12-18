import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import { parseFilters } from '@/lib/filters';
import { CATEGORIES, type Category } from '@/engine';
import { applySignalFilters, paginate, loadEvidence, RECOMMENDATION } from '@/lib/signals';
import { getCategoryLabel } from '@/lib/category-labels';
import { getTaxonomyEntry } from '@/lib/r5-taxonomy';
import { loadR5EmergingFlags } from '@/lib/r5-flags';
import { qs } from '@/lib/qs';
import { PageHeader, SeverityBadge, StatusPill, EmptyState, ErrorPanel, fmtHours, fmtDateTime } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import { localizeIncidentTitle, localizeRecommendedAction, localizeStoreName } from '@/lib/i18n/localize-data';
import { LocValue } from '@/components/Loc';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { currentUser, can, validateRequestedScope } from '@/lib/permissions';
import { ActionForm } from '@/components/ActionForm';
import { statusAction } from '@/app/ops-actions';
import { BaselineBar, ScoreMeter } from '@/components/SignalViz';
import { InspectSignalButton, SignalAnomalyChart, SignalInspectorPanel, type SignalItem } from '@/components/SignalWatchClient';
import { SignalsClosedLoopSection } from '@/components/ClosedLoopPanels';
import { AsyncAiBriefPanel } from '@/components/AsyncAiBriefPanel';
import { loadClosedLoopBatchSummaries, loadCrossStoreAdvisories, loadOperationalRiskWatch } from '@/lib/closed-loop/repo';
import { Radar, Radio, Lightbulb, Layers, Clock3, Activity } from 'lucide-react';
import { ListFilters } from '@/components/ListFilters';
import { Pager } from '@/components/Pager';

export const dynamic = 'force-dynamic';
const SORTS = [
  { value: 'detected', label: 'Detection time' },
  { value: 'anomaly', label: 'Anomaly score' },
  { value: 'priority', label: 'Priority' },
  { value: 'lead', label: 'Lead time' },
  { value: 'count', label: 'Report count' },
];

export default async function SignalWatch(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [searchParams, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const f = parseFilters(searchParams, CATEGORIES);
  const head = (
    <PageHeader
      eyebrow={tr.navSections['2. Issues & Detection']}
      title={tr.pages.signalsTitle}
      description={tr.pages.signalsSub}
    />
  );
  const sb = await serverClient();
  let data;
  let me: Awaited<ReturnType<typeof currentUser>> = null;
  try {
    const [resolvedMe, authStores] = await Promise.all([currentUser(sb), loadStores(sb).catch(() => [])]);
    me = resolvedMe;
    const scopeCheck = validateRequestedScope(me, f.store, f.region, authStores);
    if (!scopeCheck.ok) {
      return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
    }
    const rawIncidents = await loadIncidents(sb, f, undefined, true);
    const all = applySignalFilters(rawIncidents, f);
    const pg = paginate(all, f.page);
    const [evidence, clSummaries, riskWatch, advisories, r5Flags] = await Promise.all([
      loadEvidence(sb, pg.rows.map((r) => r.id)),
      loadClosedLoopBatchSummaries(sb, pg.rows.map((r) => r.id)),
      loadOperationalRiskWatch(sb, { region: f.region, storeCode: f.store }),
      loadCrossStoreAdvisories(sb),
      loadR5EmergingFlags(sb, { store: f.store, region: f.region, category: f.category, stores: authStores, limit: 75 }),
    ]);
    data = { all, ...pg, evidence, clSummaries, riskWatch, advisories, r5Flags };
  } catch (e) {
    return (
      <>
        {head}
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }
  const { all, rows, pages, evidence } = data;
  const canOperate = !!me && can(me.role, 'operate');
  const canManage = !!me && can(me.role, 'manage');
  const crit = all.filter((r) => r.severity === 'critical').length;
  const stores = new Set(all.map((r) => r.store_code)).size;
  const leads = all.filter((r) => r.detection_lead_hours !== null).map((r) => r.detection_lead_hours as number);
  const stat = (label: string, value: string | number, tone = '', border = 'border-t-cobalt') => (
    <div className={`panel border-t-2 ${border} p-4`}>
      <div className="eyebrow">{label}</div>
      <div className={`stat mt-2 ${tone}`}>{value}</div>
    </div>
  );

  const localizedSorts = [
    { value: 'detected', label: tr.incidents.detail.detectedLabel },
    { value: 'anomaly', label: tr.signals.howUnusual },
    { value: 'priority', label: tr.incidents.cols.priority },
    { value: 'lead', label: tr.signals.kpiAvgLead },
    { value: 'count', label: tr.incidents.cols.reports },
  ];
  const items: SignalItem[] = rows.map((r) => ({
    row: r,
    label: getCategoryLabel(r.category, locale),
    recommendation: localizeRecommendedAction(RECOMMENDATION[r.category as Category] ?? RECOMMENDATION.other, locale),
    evidence: evidence[r.id] ?? [],
  }));

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['2. Issues & Detection']}
        title={tr.pages.signalsTitle}
        description={tr.pages.signalsSub}
        locale={locale}
        helpTip={tr.signals.chartSub}
      >
        <div className="rounded-full border border-line bg-elevated/70 px-3 py-1 text-[12px] font-semibold text-slate">
          {all.length} {tr.signals.detectedSuffix}
        </div>
      </PageHeader>

      <WorkflowJourneyStrip
        current="issues"
        filter={{ region: f.region, store: f.store, range: f.range }}
        counts={{
          issues: `${all.length} ${tr.common.signalsUnit}`,
        }}
      />

      <NextStepBanner
        className="mb-5"
        recommendation={
          rows[0]
            ? {
                eyebrow: tr.pages.recommendedNext,
                title: `${getCategoryLabel(rows[0].category, locale)} · ${rows[0].store_code}`,
                detail: tr.signals.chartSub,
                tone: crit > 0 ? 'critical' : 'warn',
                primary: { label: tr.common.investigate, href: `/incidents/${rows[0].id}` },
                secondary: [
                  { label: tr.signals.createActionBtn, href: `/incidents/${rows[0].id}#actions` },
                  { label: tr.navLabels['/resolve'], href: `/resolve${qs(f)}` },
                ],
              }
            : {
                eyebrow: tr.pages.recommendedNext,
                title: tr.signals.chartEmpty,
                detail: tr.pages.ingestionSub,
                tone: 'ok',
                primary: { label: tr.navLabels['/incidents'], href: `/incidents${qs(f)}` },
                secondary: [{ label: tr.navLabels['/ingestion'], href: '/ingestion' }],
              }
        }
      />

      <section className="reveal mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={tr.signals.kpiMatching}>
        {stat(tr.signals.kpiMatching, all.length, 'text-cobalttext', 'border-t-cobalt')}
        {stat(tr.signals.kpiCritical, crit, crit ? 'text-coraltext' : '', crit ? 'border-t-coral' : 'border-t-line')}
        {stat(tr.signals.kpiStoresAffected, stores, '', 'border-t-amber')}
        {stat(
          tr.signals.kpiAvgLead,
          leads.length ? fmtHours(leads.reduce((a, b) => a + b, 0) / leads.length, locale) : '—',
          'text-violettext',
          'border-t-violetaccent',
        )}
      </section>

      <div className="mb-4">
        <AsyncAiBriefPanel
          userId={me?.id ?? 'anon'}
          surface="signals"
          region={f.region}
          store={f.store}
          range={f.range}
          title={tr.signals.aiSynthesis}
          compact
        />
      </div>

      {/* Pre-Incident Risk Watch & Multi-Store Patterns */}
      <SignalsClosedLoopSection riskWatch={data.riskWatch} advisories={data.advisories} locale={locale} />

      {/* Persisted R5 Weekly Emerging Flags (causal <= 3 flags/week budget) */}
      {data.r5Flags.length > 0 && (
        <section data-testid="r5-emerging-flags" className="panel reveal mb-4 border-amber/40 bg-amber/5 p-5" aria-label={tr.dashboard.emergingSignalsTitle}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="eyebrow flex items-center gap-1.5 text-ambertext">
                <Radio className="h-3.5 w-3.5" aria-hidden />
                {tr.dashboard.emergingSignalsTitle} ({data.r5Flags.length})
              </div>
              <h2 className="panel-title mt-0.5">{tr.brief.emergingFlags.replace(/:\s*$/, '')}</h2>
            </div>
            <Link href={`/brief?week=${data.r5Flags[0].as_of_week_start}`} className="btn-ghost !text-[12px]">
              {tr.navLabels['/brief']}
            </Link>
          </div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.r5Flags.slice(0, 12).map((fl) => {
              const tax = getTaxonomyEntry(fl.issue_type_id);
              return (
                <article key={fl.id} className="rounded-lg border border-line bg-surface p-3.5 text-[12.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-bold text-cobalttext">
                      {fl.issue_type_id}
                    </span>
                    <span className="rounded-full border border-amber/40 bg-amber/15 px-2 py-0.5 text-[10.5px] font-bold text-ambertext">
                      {Math.round(fl.confidence * 100)}%
                      {fl.z_score !== null ? ` · ${fl.z_score.toFixed(1)}σ` : ''}
                    </span>
                  </div>
                  <div className="mt-1 font-bold text-ink">
                    {localizeIncidentTitle(tax?.issue_type ?? fl.issue_type_id, locale)}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-slate">
                    {localizeStoreName(fl.store_name, locale)} ({fl.store_code})
                    {fl.region ? ` · ${tr.regions[fl.region] ?? fl.region}` : ''} · {fl.as_of_week_start}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-1">
                    {fl.evidence_feedback_ids.slice(0, 4).map((evId) => (
                      <code key={evId} className="rounded border border-line bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] text-ink">
                        {evId}
                      </code>
                    ))}
                    {fl.evidence_feedback_ids.length > 4 && (
                      <span className="text-[10.5px] text-slate">+{fl.evidence_feedback_ids.length - 4}</span>
                    )}
                  </div>
                  <div className="mt-2.5 flex items-center gap-2 border-t border-line pt-2 text-[11.5px]">
                    <Link href={`/brief?week=${fl.as_of_week_start}${fl.region ? `&region=${encodeURIComponent(fl.region)}` : ''}`} className="font-semibold text-cobalttext hover:underline">
                      {tr.navLabels['/brief']}
                    </Link>
                    <span className="text-line">·</span>
                    <Link href={`/incidents?store=${encodeURIComponent(fl.store_code)}`} className="font-semibold text-ink hover:underline">
                      {tr.navLabels['/incidents']}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Anomaly Monitoring Chart */}
      <section className="panel reveal mb-4 p-5" aria-label={tr.signals.chartTitle}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
              <Activity className="h-3.5 w-3.5" aria-hidden />
              {tr.signals.chartTitle}
            </div>
            <h2 className="panel-title mt-0.5">{tr.signals.chartSub}</h2>
          </div>
          <span className="text-[12px] text-slate">{tr.signals.chartHint}</span>
        </div>
        <SignalAnomalyChart items={items} />
      </section>

      <div className="panel mb-5 p-4 pb-1">
        <ListFilters f={f} action="/signals" sorts={localizedSorts} locale={locale} />
      </div>

      {rows.length === 0 ? (
        <div className="panel">
          <EmptyState title={tr.signals.chartEmpty} />
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr] xl:items-start">
          <ul className="min-w-0 space-y-4">
            {rows.map((r, n) => {
              const ev = evidence[r.id] ?? [];
              const channels = new Set(ev.map((e) => e.channel));
              return (
                <li
                  key={r.id}
                  className="panel reveal flex flex-col p-5"
                  style={{ ['--i' as string]: Math.min(n, 8) }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <SeverityBadge locale={locale} severity={r.severity} />
                        <StatusPill locale={locale} status={r.status} />
                        {data.clSummaries.status === 'ready' &&
                          (data.clSummaries.data.recurrencesByIncident[r.id]?.length ?? 0) > 0 && (
                            <span className="rounded-full border border-amber/40 bg-amber/15 px-2 py-0.5 text-[10.5px] font-bold text-ambertext">
                              {tr.signals.possibleRecurrence}
                            </span>
                          )}
                      </div>
                      <Link
                        href={`/incidents/${r.id}`}
                        className="mt-2 block text-[20px] font-extrabold leading-tight tracking-tight text-ink hover:text-cobalttext hover:underline"
                      >
                        {getCategoryLabel(r.category, locale)}
                      </Link>
                      <div className="mt-1 text-[12.5px] text-slate">
                        <LocValue kind="store" value={r.store_name} initialLocale={locale} /> ({r.store_code}) ·{' '}
                        <LocValue kind="region" value={r.region} initialLocale={locale} /> ·{' '}
                        <LocValue kind="dept" value={r.department} initialLocale={locale} />
                      </div>
                    </div>
                    <div className="text-right text-[11.5px] text-slate">
                      <div className="flex items-center justify-end gap-1">
                        <Clock3 className="h-3 w-3" aria-hidden />
                        {tr.signals.detectedAt}
                      </div>
                      <div className="font-semibold text-ink">{fmtDateTime(r.signal_detected_at, locale)}</div>
                      <div className="mt-1">
                        {r.detection_lead_hours === null ? (
                          tr.signals.leadPending
                        ) : (
                          <>
                            {tr.signals.earlyBy} <b className="text-cobalttext">{fmtHours(r.detection_lead_hours, locale)}</b>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="mt-4 grid gap-4 sm:grid-cols-[1.2fr_1fr] sm:items-end">
                    <BaselineBar locale={locale} observed={r.observed_count} expected={r.baseline_count} />
                    <div className="space-y-2">
                      <ScoreMeter
                        value={r.anomaly_score}
                        max={6}
                        label={tr.signals.howUnusual}
                        text={`${r.anomaly_score.toFixed(1)}σ${r.anomaly_score >= 5.95 ? '+' : ''}`}
                      />
                      <br />
                      <ScoreMeter value={r.corroboration_score} label={tr.signals.corroboratedSources} />
                      <div className="flex items-center gap-1.5 text-[11.5px] text-slate">
                        <Layers className="h-3 w-3 text-cobalttext" aria-hidden />
                        {channels.size
                          ? `${channels.size} ${tr.scout.channelsLabel}: ${[...channels].map((c) => tr.enums.channel[c] ?? c.replace('_', ' ')).join(', ')}`
                          : tr.signals.noChannels}
                      </div>
                    </div>
                  </div>
                  <details className="group mt-4 text-[12.5px]">
                    <summary className="cursor-pointer select-none text-[11.5px] font-bold uppercase tracking-wider text-slate group-open:text-cobalttext">
                      {tr.signals.supportingFeedback} ({ev.length})
                    </summary>
                    <div className="mt-2 space-y-2">
                      {ev.map((e, i) => (
                        <blockquote key={i} className="rounded-lg border-l-2 border-l-cobalt bg-elevated/55 px-3 py-2 text-ink">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold uppercase tracking-wider text-slate">
                            <span>
                              {tr.enums.channel[e.channel] ?? e.channel.replace('_', ' ')} · {fmtDateTime(e.timestamp, locale)}
                            </span>
                            {e.language && (
                              <span className="rounded-full border border-cobalt/35 bg-cobalt/10 px-2 py-0.5 text-[10px] font-bold text-cobalttext">
                                {e.language}
                              </span>
                            )}
                          </div>
                          <p className="mt-1">{e.original_text}</p>
                        </blockquote>
                      ))}
                      {!ev.length && <div className="text-slate">{tr.scout.noLinkedFeedback}</div>}
                    </div>
                  </details>
                  <div className="mt-4 flex items-start gap-2 rounded-lg border border-violetaccent/35 bg-violetaccent/10 px-3 py-2.5 text-[12.5px]">
                    <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-violettext" aria-hidden />
                    <div>
                      <span className="text-[10.5px] font-bold uppercase tracking-wider text-violettext">
                        {tr.signals.suggestedPlaybook}
                      </span>
                      <br />
                      <span className="text-ink/95">
                        <LocValue kind="action" value={RECOMMENDATION[r.category as Category] ?? RECOMMENDATION.other} initialLocale={locale} />
                      </span>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap items-start gap-2 border-t border-line pt-4">
                    <Link href={`/incidents/${r.id}`} className="btn">
                      <Radar className="h-4 w-4" aria-hidden />
                      {tr.common.investigate}
                    </Link>
                    <InspectSignalButton id={r.id} />
                    {canOperate && (
                      <>
                        {r.status === 'new' && (
                          <ActionForm
                            action={statusAction}
                            label={tr.common.acknowledge}
                            ghost
                            nextStep={{ label: tr.common.investigate, href: `/incidents/${r.id}` }}
                          >
                            <input type="hidden" name="incidentId" value={r.id} />
                            <input type="hidden" name="status" value="acknowledged" />
                          </ActionForm>
                        )}
                        {canManage && r.status !== 'resolved' && r.status !== 'dismissed' && (
                          <Link href={`/incidents/${r.id}#assign`} className="btn-ghost">
                            {tr.common.assignOwner}
                          </Link>
                        )}
                        {r.status !== 'resolved' && r.status !== 'dismissed' && (
                          <Link href={`/incidents/${r.id}#resolution`} className="btn-ghost">
                            {tr.incidents.workflow.verifyResolve}
                          </Link>
                        )}
                        {canManage && r.status !== 'dismissed' && r.status !== 'resolved' && (
                          <ActionForm action={statusAction} label={tr.common.dismiss} ghost confirmMessage={tr.signals.dismissConfirm}>
                            <input type="hidden" name="incidentId" value={r.id} />
                            <input type="hidden" name="status" value="dismissed" />
                          </ActionForm>
                        )}
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <SignalInspectorPanel items={items} />
        </div>
      )}
      <div className="panel mt-5">
        <Pager locale={locale} page={f.page} pages={pages} href={(p) => `/signals${qs(f, { page: String(p) })}`} />
      </div>
    </>
  );
}
