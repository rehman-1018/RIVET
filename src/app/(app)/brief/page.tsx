import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile, validateRequestedScope } from '@/lib/permissions';
import { getCategoryLabel } from '@/lib/category-labels';
import { loadIncidents } from '@/lib/dashboard';
import { loadOpenActions, overdueByIncident } from '@/lib/queue';
import {
  buildBrief,
  buildRegionalWeeklyBrief,
  mondayIsoOf,
  R5_REGIONS,
  sortIncidentsByPriorityOrder,
  type WeeklyFeedbackInput,
  type WeeklyFlagInput,
} from '@/lib/brief';
import { getTaxonomyEntry } from '@/lib/r5-taxonomy';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import { ACTIVE_STATUSES } from '@/lib/filters';
import { PageHeader, PriorityBadge, SeverityBadge, StatusPill, EmptyState, ErrorPanel } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import {
  localizeBrief,
  localizeIncidentTitle,
  localizeRecommendedAction,
  localizeStoreName,
} from '@/lib/i18n/localize-data';
import { LocValue } from '@/components/Loc';
import { formatDateLocalized, tpl } from '@/lib/i18n-core';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { BriefCharts } from '@/components/BriefCharts';
import { BriefClosedLoopSection, RecommendationSourceBadge } from '@/components/ClosedLoopPanels';
import { loadClosedLoopBatchSummaries } from '@/lib/closed-loop/repo';
import { AsyncAiBriefPanel } from '@/components/AsyncAiBriefPanel';
import { PrintButton } from '@/components/PrintButton';
import { Download, FileText, ArrowRight, TrendingUp, TrendingDown, Minus, Radio } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function Brief(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [sp, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const reqRegion = sp.region || undefined;
  const reqWeek = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? sp.week : undefined;

  let b;
  let byRegion: { name: string; active: number; resolved: number }[] = [];
  let clStatus: Awaited<ReturnType<typeof loadClosedLoopBatchSummaries>>;
  let weeklyBriefs: ReturnType<typeof buildRegionalWeeklyBrief>[] = [];
  let orderedRegister: ReturnType<typeof sortIncidentsByPriorityOrder> = [];
  let briefUserId = 'brief-user';
  let effectiveRegionForClient: string | undefined;
  let availableWeeks: { week_start: string; week_end: string }[] = [];
  let activeWeek = reqWeek;
  let allowedRegions: string[] = [...R5_REGIONS];

  try {
    const sb = await serverClient();
    const [profile, inc, acts, storesRes, weeksRes] = await Promise.all([
      currentProfile(sb),
      loadIncidents(sb, { region: reqRegion }),
      loadOpenActions(sb),
      sb.from('stores').select('id,store_code,store_name,region').order('store_code'),
      sb.from('r5_week_calendar').select('week_start,week_end').order('week_start', { ascending: false }).limit(26),
    ]);

    const visibleStores = (storesRes.data ?? []) as { id: string; store_code: string; store_name: string; region: string }[];
    if (profile && reqRegion) {
      const scopeCheck = validateRequestedScope(
        {
          id: profile.id,
          name: profile.name,
          role: profile.role,
          account_status: profile.account_status,
          account_type: profile.account_type,
          email_verified: profile.email_verified,
          company_id: profile.company_id,
          designation: profile.designation,
          scope_review_required: profile.scope_review_required,
          scope_region: profile.scope_region,
          store_id: profile.store_id,
        },
        undefined,
        reqRegion,
        visibleStores,
      );
      if (!scopeCheck.ok) {
        return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
      }
    }
    const visibleRegions = [...new Set(visibleStores.map((s) => s.region))];
    if (profile && profile.role !== 'admin') {
      if (profile.scope_region) allowedRegions = visibleRegions.filter((r) => r === profile.scope_region);
      else if (profile.store_id) allowedRegions = visibleRegions;
    }

    const effectiveRegionFilter = reqRegion && allowedRegions.includes(reqRegion) ? reqRegion : undefined;
    effectiveRegionForClient = effectiveRegionFilter;
    briefUserId = profile?.id ?? 'brief-user';
    const scopedIncidents = (effectiveRegionFilter ? inc.filter((i) => i.region === effectiveRegionFilter) : inc).filter(
      (i) => i.status !== 'dismissed',
    );
    orderedRegister = sortIncidentsByPriorityOrder(scopedIncidents).slice(0, 40);
    b = buildBrief(inc, overdueByIncident(acts, new Date().toISOString().slice(0, 10)), { region: effectiveRegionFilter });
    clStatus = await loadClosedLoopBatchSummaries(sb, inc.slice(0, 100).map((i) => i.id));

    const regMap = new Map<string, { active: number; resolved: number }>();
    for (const i of inc) {
      if (effectiveRegionFilter && i.region !== effectiveRegionFilter) continue;
      const entry = regMap.get(i.region) ?? { active: 0, resolved: 0 };
      if (ACTIVE_STATUSES.includes(i.status)) entry.active++;
      else if (i.status === 'resolved') entry.resolved++;
      regMap.set(i.region, entry);
    }
    byRegion = [...regMap.entries()]
      .sort(([a], [b2]) => a.localeCompare(b2))
      .map(([name, v]) => ({ name, ...v }));

    availableWeeks = ((weeksRes.data ?? []) as { week_start: string; week_end: string }[]);
    if (!activeWeek) {
      if (availableWeeks.length) {
        activeWeek = availableWeeks[0].week_start;
      } else {
        const latestRes = await sb.from('feedback').select('timestamp').order('timestamp', { ascending: false }).limit(1);
        const latestTs = (latestRes.data?.[0] as { timestamp?: string } | undefined)?.timestamp;
        activeWeek = latestTs ? mondayIsoOf(latestTs) : mondayIsoOf(new Date());
      }
    }

    // Load feedback within strictly [prevWeekStart, weekEnd] for this brief
    const curStartMs = Date.parse(`${activeWeek}T00:00:00Z`);
    const prevStartIso = new Date(curStartMs - 7 * 864e5).toISOString();
    const curEndIso = new Date(curStartMs + 7 * 864e5 - 1).toISOString();

    const [fbRes, flagsRes] = await Promise.all([
      sb
        .from('feedback')
        .select('id,external_id,original_text,channel,timestamp,issue_type_id,severity,actionable_flag,rating,stores!feedback_store_id_fkey(store_code,store_name,region)')
        .gte('timestamp', prevStartIso)
        .lte('timestamp', curEndIso)
        .order('timestamp', { ascending: false })
        .limit(3000),
      sb
        .from('r5_emerging_flags')
        .select('as_of_week_start,store_code,issue_type_id,confidence,evidence_feedback_ids,stores(store_name,region)')
        .eq('as_of_week_start', activeWeek)
        .limit(50),
    ]);

    interface BriefPageFeedbackRow {
      id: string;
      external_id: string | null;
      original_text: string;
      channel: string;
      timestamp: string;
      issue_type_id: string | null;
      severity: string | null;
      actionable_flag: number | null;
      rating: number | null;
      stores:
        | { store_code: string; store_name: string; region: string }
        | { store_code: string; store_name: string; region: string }[]
        | null;
    }
    interface BriefPageFlagRow {
      as_of_week_start: string;
      store_code: string;
      issue_type_id: string;
      confidence: number | null;
      evidence_feedback_ids: string[] | null;
      stores: { store_name: string; region: string } | { store_name: string; region: string }[] | null;
    }

    const fbInputs: WeeklyFeedbackInput[] = [];
    for (const r of (fbRes.data ?? []) as BriefPageFeedbackRow[]) {
      const storeObj = Array.isArray(r.stores) ? r.stores[0] : r.stores;
      const cls = !r.issue_type_id
        ? classifyR5Feedback({ text: r.original_text, channel: r.channel, rating: r.rating, storeCode: storeObj?.store_code, stores: visibleStores })
        : null;
      const iid = r.issue_type_id ?? cls?.issue_type_id ?? null;
      const resolvedStoreCode = storeObj?.store_code ?? cls?.inferred_store_code ?? null;
      const matchedStore = resolvedStoreCode ? visibleStores.find((s) => s.store_code === resolvedStoreCode) : undefined;
      const regionName = storeObj?.region ?? matchedStore?.region;
      if (!regionName) continue;
      fbInputs.push({
        feedback_id: r.external_id ?? r.id,
        created_at: r.timestamp,
        store_code: resolvedStoreCode,
        store_name: storeObj?.store_name ?? matchedStore?.store_name ?? resolvedStoreCode,
        region: regionName,
        channel: r.channel,
        issue_type_id: iid,
        severity: (r.severity ?? cls?.severity ?? null) as WeeklyFeedbackInput['severity'],
        actionable_flag: r.actionable_flag ?? cls?.actionable_flag ?? null,
        original_text: r.original_text,
      });
    }

    const flagInputs: WeeklyFlagInput[] = ((flagsRes.data ?? []) as BriefPageFlagRow[])
      .map((fl) => {
        const st = Array.isArray(fl.stores) ? fl.stores[0] : fl.stores;
        return {
          as_of_week_start: fl.as_of_week_start,
          store_code: fl.store_code,
          store_name: st?.store_name ?? fl.store_code,
          region: st?.region ?? '',
          issue_type_id: fl.issue_type_id,
          confidence: Number(fl.confidence ?? 0.5),
          evidence_feedback_ids: (fl.evidence_feedback_ids ?? []) as string[],
        };
      })
      .filter((fl) => !!fl.region);

    const regionsToBuild = effectiveRegionFilter ? [effectiveRegionFilter] : allowedRegions;
    weeklyBriefs = regionsToBuild.map((reg) =>
      buildRegionalWeeklyBrief({
        region: reg,
        weekStart: activeWeek!,
        feedback: fbInputs,
        flags: flagInputs,
      }),
    );
  } catch (e) {
    return (
      <>
        <PageHeader eyebrow={tr.navSections['4. Insights']} title={tr.pages.briefTitle} />
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }

  const csvParams = new URLSearchParams();
  if (reqRegion) csvParams.set('region', reqRegion);
  if (activeWeek) csvParams.set('week', activeWeek);
  const qs = csvParams.toString() ? `?${csvParams.toString()}` : '';
  const csvUrl = `/brief/export${qs}`;
  const mdUrl = `/brief/export${qs ? `${qs}&format=md` : '?format=md'}`;

  const generated = formatDateLocalized(new Date(), locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });

  return (
    <div className="print:text-black">
      <PageHeader
        eyebrow={tr.navSections['4. Insights']}
        title={reqRegion ? `${tr.regions[reqRegion] ?? reqRegion} · ${tr.navLabels['/brief']}` : tr.pages.briefTitle}
        description={tr.pages.briefSub}
        locale={locale}
      >
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <span className="rounded-full border border-line bg-elevated/70 px-3 py-1 text-[11.5px] font-medium text-slate">
            {tr.brief.preparedLabel} {generated}
          </span>
          <a className="btn-ghost" href={csvUrl}>
            <Download className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.brief.exportCsv}
          </a>
          <a className="btn-ghost" href={mdUrl}>
            <FileText className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.brief.downloadMd}
          </a>
          <PrintButton />
        </div>
      </PageHeader>

      <div className="print:hidden">
        <WorkflowJourneyStrip
          current="insights"
          filter={{ region: reqRegion }}
          counts={{
            insights: `${b.facts.resolved} ${tr.enums.status.resolved}`,
          }}
        />
        <NextStepBanner
          className="mb-5"
          recommendation={{
            eyebrow: tr.pages.recommendedNext,
            title:
              b.facts.overdueActions > 0
                ? `${b.facts.overdueActions} ${tr.common.overdueUnit} · ${b.facts.resolved} ${tr.enums.status.resolved}`
                : `${b.facts.resolved} ${tr.enums.status.resolved}`,
            detail: tr.pages.briefSub,
            tone: b.facts.overdueActions > 0 ? 'warn' : 'ok',
            primary: { label: tr.brief.exportCsv, href: csvUrl },
            secondary: [
              { label: tr.navLabels['/radar'], href: `/radar${reqRegion ? `?region=${encodeURIComponent(reqRegion)}` : ''}` },
              { label: tr.navLabels['/resolve'], href: `/resolve${reqRegion ? `?region=${encodeURIComponent(reqRegion)}` : ''}` },
              { label: tr.navLabels['/ingestion'], href: '/ingestion' },
            ],
          }}
        />
      </div>

      {/* Region & Week Filter Bar */}
      <nav aria-label={tr.common.regionLabel} className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-surface p-3.5 print:hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          <Link
            href={activeWeek ? `/brief?week=${activeWeek}` : '/brief'}
            className={`rounded-lg px-3 py-1.5 text-[12.5px] font-semibold transition ${!reqRegion ? 'bg-cobalt text-white' : 'text-slate hover:bg-elevated hover:text-ink'}`}
          >
            {tr.brief.allAuthorizedRegions} ({allowedRegions.length})
          </Link>
          {allowedRegions.map((reg) => (
            <Link
              key={reg}
              href={`/brief?region=${encodeURIComponent(reg)}${activeWeek ? `&week=${activeWeek}` : ''}`}
              className={`rounded-lg px-3 py-1.5 text-[12.5px] font-semibold transition ${reqRegion === reg ? 'bg-cobalt text-white' : 'text-slate hover:bg-elevated hover:text-ink'}`}
            >
              {tr.regions[reg] ?? reg}
            </Link>
          ))}
        </div>
        {availableWeeks.length > 0 && (
          <form method="GET" action="/brief" className="flex items-center gap-2">
            {reqRegion && <input type="hidden" name="region" value={reqRegion} />}
            <label htmlFor="brief-week" className="text-[12px] font-semibold text-slate">{tr.brief.weekLabel}</label>
            <select
              id="brief-week"
              name="week"
              defaultValue={activeWeek}
              className="rounded-lg border border-line bg-elevated px-2.5 py-1.5 text-[12.5px] text-ink"
            >
              {availableWeeks.map((w) => (
                <option key={w.week_start} value={w.week_start}>
                  {w.week_start} → {w.week_end}
                </option>
              ))}
            </select>
            <button type="submit" className="btn-ghost !py-1 !px-2.5 text-[12px]">{tr.common.applyFilters}</button>
          </form>
        )}
      </nav>

      {/* Hero Summary */}
      <section className="panel-accent reveal border-l-4 !border-l-cobalt p-6 sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <FileText className="h-3.5 w-3.5" aria-hidden />
            {tr.brief.execSummary}
          </div>
          <span className="text-[11.5px] font-semibold uppercase tracking-wider text-slate">
            {tr.brief.scopePrefix} {reqRegion ? (tr.regions[reqRegion] ?? reqRegion) : tr.shell.allRegions} · {tr.brief.weekLabel} {activeWeek}
          </span>
        </div>
        <p className="mt-3 max-w-4xl text-[22px] font-extrabold leading-snug tracking-tight text-ink sm:text-[26px]">
          <LocValue kind="signal" value={b.headline} initialLocale={locale} />
        </p>
        {b.themes.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <span className="eyebrow mr-1">{tr.brief.topThemesPrefix}</span>
            {b.themes.map((t) => (
              <span key={t.category} className="chip border-cobalt/30 bg-cobalt/10 text-ink">
                {getCategoryLabel(t.category, locale)} · <b className="text-cobalttext">{t.count}</b>
              </span>
            ))}
          </div>
        )}
      </section>

      <div className="mt-5 print:hidden">
        <AsyncAiBriefPanel
          userId={briefUserId}
          surface="dashboard"
          region={effectiveRegionForClient}
          title={tr.brief.aiExecSynthesis}
          compact
        />
      </div>

      {/* Regional One-Page Weekly Intelligence Cards */}
      <section className="mt-6 space-y-6" aria-label={tr.brief.onePageWeeklyBrief}>
        {weeklyBriefs.map((rb) => (
          <article key={rb.region} className="panel p-6 [break-after:page] print:border print:shadow-none">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-4">
              <div>
                <div className="eyebrow text-cobalttext">{tr.regions[rb.region] ?? rb.region} · {tr.brief.onePageWeeklyBrief}</div>
                <h2 className="mt-1 text-[20px] font-extrabold text-ink">
                  {tr.brief.weekLabel} {rb.weekStart} – {rb.weekEnd}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[12px] text-slate">
                <span>{tr.brief.actionableReports} <b className="text-ink">{rb.actionableCount}</b> ({rb.prevActionableCount})</span>
                <span>{tr.brief.emergingFlags} <b className="text-ink">{rb.emergingFlags.length}</b></span>
              </div>
            </div>

            <p className="mt-3 text-[13.5px] text-ink">
              <LocValue kind="signal" value={rb.headline} initialLocale={locale} />
            </p>

            {rb.emergingFlags.length > 0 && (
              <div className="mt-4 rounded-lg border border-amber/35 bg-amber/10 p-3.5">
                <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wide text-ambertext">
                  <Radio className="h-3.5 w-3.5" aria-hidden />
                  {tr.dashboard.emergingSignalsTitle} ({rb.emergingFlags.length})
                </div>
                <ul className="space-y-1 text-[12.5px] text-ink">
                  {rb.emergingFlags.map((fl) => {
                    const tax = getTaxonomyEntry(fl.issue_type_id);
                    return (
                      <li key={`${fl.store_code}-${fl.issue_type_id}`}>
                        <b>{localizeStoreName(fl.store_name, locale)} ({fl.store_code})</b> — {fl.issue_type_id} ({localizeIncidentTitle(tax?.issue_type ?? fl.issue_type_id, locale)}) · {Math.round(fl.confidence * 100)}% · <span className="font-mono text-[11.5px]">{fl.evidence_feedback_ids.join(', ')}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {rb.topIssues.length === 0 ? (
              <div className="mt-4 rounded-lg border border-line bg-elevated/40 p-4 text-[13px] text-slate">
                {tr.brief.noActionableIssues}
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {rb.topIssues.map((it) => (
                  <div key={it.issue_type_id} className="rounded-lg border border-line bg-elevated/45 p-4 [break-inside:avoid]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="grid h-6 w-6 place-items-center rounded-full bg-cobalt/15 text-[11.5px] font-extrabold text-cobalttext">
                          {it.rank}
                        </span>
                        <SeverityBadge locale={locale} severity={it.severity} />
                        <span className="font-mono text-[11.5px] font-bold text-cobalttext">{it.issue_type_id}</span>
                        <span className="text-[14.5px] font-bold text-ink">{localizeIncidentTitle(it.issue_type, locale)}</span>
                        {it.emergingFlagged && (
                          <span className="rounded-full bg-amber/20 px-2 py-0.5 text-[11px] font-bold text-ambertext">
                            {tr.incidents.signalBadge}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-[12px]">
                        <span className="rounded-md border border-line bg-surface px-2 py-0.5 font-semibold text-ink">
                          {tr.common.ownerLabel}: {tr.enums.department[it.owner_function] ?? it.owner_function}
                        </span>
                        <span className="inline-flex items-center gap-1 font-semibold text-slate">
                          {it.trend === 'up' && <TrendingUp className="h-3.5 w-3.5 text-coraltext" aria-hidden />}
                          {it.trend === 'down' && <TrendingDown className="h-3.5 w-3.5 text-teal" aria-hidden />}
                          {it.trend === 'flat' && <Minus className="h-3.5 w-3.5 text-slate" aria-hidden />}
                          {it.trendLabel}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2 text-[12.5px] text-slate">
                      <b>{tr.brief.affectedStores}</b>{' '}
                      {it.affectedStores.length
                        ? it.affectedStores.map((s) => `${localizeStoreName(s.store_name, locale)} (${s.store_code}: ${s.count})`).join(', ')
                        : tr.brief.digitalChainWide}
                    </div>
                    <div className="mt-2 space-y-1 text-[12.5px] text-ink">
                      {it.evidenceQuotes.map((q) => (
                        <div key={q.feedback_id} className="border-l-2 border-cobalt/40 pl-2.5 text-slate">
                          <span className="font-mono text-[11px] font-semibold text-cobalttext">[{q.feedback_id}]</span>{' '}
                          “{q.quote}”
                        </div>
                      ))}
                    </div>
                    <div className="mt-2.5 text-[12.5px] text-ink">
                      <b className="text-cobalttext">{tr.pages.recommendedNext}:</b> {localizeRecommendedAction(it.recommendedAction, locale)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>
        ))}
      </section>

      {/* Executive KPI Strip */}
      <section className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-5" aria-label={tr.brief.execSummary}>
        {[
          [tr.common.active, b.facts.active, 'border-t-indigoaccent', b.facts.active ? 'text-violettext' : ''],
          [tr.enums.severity.critical, b.facts.critical, 'border-t-coral', b.facts.critical ? 'text-coraltext' : ''],
          [tr.common.signalsUnit, b.facts.signals, 'border-t-cobalt', 'text-cobalttext'],
          [tr.resolve.summaryOverdue, b.facts.overdueActions, 'border-t-amber', b.facts.overdueActions ? 'text-ambertext' : ''],
          [tr.enums.status.resolved, b.facts.resolved, 'border-t-mint', 'text-teal'],
        ].map(([k, v, border, tone]) => (
          <div key={k as string} className={`panel border-t-2 ${border} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className={`stat mt-2 ${tone}`}>{v}</div>
          </div>
        ))}
      </section>

      {/* Supporting Charts */}
      <div className="mt-5">
        <BriefCharts facts={b.facts} byRegion={byRegion} />
      </div>

      <BriefClosedLoopSection
        effectiveness={clStatus.status === 'ready' ? clStatus.data.effectivenessByIncident : {}}
        recurrences={clStatus.status === 'ready' ? clStatus.data.recurrencesByIncident : {}}
        recommendations={clStatus.status === 'ready' ? clStatus.data.recommendationsByIncident : {}}
        status={clStatus}
        locale={locale}
      />

      {/* Priority Findings & Playbook Next Steps */}
      <section className="mt-6">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="panel-title">{tr.brief.prioritiesTitle}</h2>
          <span className="text-[12px] text-slate">{tpl(tr.brief.topRankedSub, { count: b.priority.length })}</span>
        </div>
        {b.priority.length === 0 ? (
          <div className="panel">
            <EmptyState title={tr.brief.noActionableIssues} />
          </div>
        ) : (
          <ol className="space-y-3">
            {b.priority.map((p, n) => (
              <li key={p.id} className="panel p-5 [break-inside:avoid]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="grid h-7 w-7 place-items-center rounded-full border border-cobalt/40 bg-cobalt/15 text-[12px] font-extrabold text-cobalttext">
                      {n + 1}
                    </span>
                    <SeverityBadge locale={locale} severity={p.severity} />
                    <Link href={`/incidents/${p.id}`} className="text-[15.5px] font-bold text-ink hover:text-cobalttext hover:underline">
                      <LocValue kind="title" value={p.title} category={p.category} initialLocale={locale} />
                    </Link>
                  </div>
                  <Link href={`/incidents/${p.id}`} className="inline-flex items-center gap-1 text-[12px] font-semibold text-cobalttext hover:underline print:hidden">
                    {tr.common.inspect}
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                </div>
                <div className="mt-1.5 text-[12.5px] text-slate">
                  <LocValue kind="store" value={p.store} initialLocale={locale} /> · <LocValue kind="category" value={p.category} initialLocale={locale} /> · {p.reports} {tr.common.reportsUnit} · {tr.enums.status[p.status as keyof typeof tr.enums.status] ?? p.status}
                  {p.overdue ? (
                    <span className="ml-1.5 font-bold text-coraltext">
                      · {p.overdue} {tr.common.overdueUnit}
                    </span>
                  ) : (
                    ''
                  )}
                </div>
                <div className="mt-3 rounded-lg border border-violetaccent/30 bg-elevated/55 p-3 text-[13px] text-ink">
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                    <b className="text-violettext">{tr.pages.recommendedNext}</b>
                    <RecommendationSourceBadge
                      locale={locale}
                      recommendations={
                        clStatus.status === 'ready' ? clStatus.data.recommendationsByIncident[p.id] : undefined
                      }
                    />
                  </div>
                  <p><LocValue kind="action" value={p.recommendation} initialLocale={locale} /></p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      {/* Complete Priority-Ordered Register (Including Resolved Issues for PDF / Print & Audit) */}
      <section className="mt-6" aria-label="Priority Order & Resolution Register">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="panel-title">Priority-Ordered Incident &amp; Resolution Register</h2>
            <p className="text-[12px] text-slate">
              Ordered strictly by priority ({orderedRegister.length} in scope: active issues followed by resolved issues). Included identically in CSV and Print/PDF exports.
            </p>
          </div>
          <span className="text-[11.5px] font-semibold text-teal">
            {b.facts.resolved} {tr.enums.status.resolved}
          </span>
        </div>
        {orderedRegister.length === 0 ? (
          <div className="panel">
            <EmptyState title={tr.brief.noActionableIssues} />
          </div>
        ) : (
          <div className="panel overflow-hidden [break-inside:avoid-page]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12.5px]">
                <thead>
                  <tr>
                    <th className="th">#</th>
                    <th className="th">Priority</th>
                    <th className="th">Status</th>
                    <th className="th">Issue &amp; Store</th>
                    <th className="th">Severity</th>
                    <th className="th">Reports</th>
                    <th className="th">Resolution</th>
                  </tr>
                </thead>
                <tbody>
                  {orderedRegister.map((incItem, idx) => (
                    <tr key={incItem.id} className="[break-inside:avoid]">
                      <td className="td font-mono text-[11.5px] text-slate">{idx + 1}</td>
                      <td className="td">
                        <PriorityBadge priority={incItem.priority ?? 'P3'} locale={locale} />
                      </td>
                      <td className="td">
                        <StatusPill status={incItem.status} locale={locale} />
                      </td>
                      <td className="td">
                        <div className="font-bold text-ink">
                          <LocValue kind="title" value={incItem.title} category={incItem.category} initialLocale={locale} />
                        </div>
                        <div className="text-[11px] text-slate">
                          <LocValue kind="store" value={`${incItem.store_name} (${incItem.store_code})`} initialLocale={locale} /> ·{' '}
                          <LocValue kind="region" value={incItem.region} initialLocale={locale} />
                        </div>
                      </td>
                      <td className="td">
                        <SeverityBadge severity={incItem.severity} locale={locale} />
                      </td>
                      <td className="td font-mono tabular-nums">{incItem.observed_count}</td>
                      <td className="td text-[11.5px]">
                        {incItem.status === 'resolved' ? (
                          <span className="font-semibold text-teal">
                            Resolved{incItem.resolved_at ? ` · ${incItem.resolved_at.slice(0, 10)}` : ''}
                          </span>
                        ) : (
                          <span className="text-slate">Active / Open</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
