import { Suspense } from 'react';
import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import { isIsoDay } from '@/lib/replay';
import { loadReplayDetails } from '@/lib/replay-loader';
import { currentUser, validateRequestedScope } from '@/lib/permissions';
import { getCategoryLabel } from '@/lib/category-labels';
import { PageHeader, EmptyState, ErrorPanel, Skeleton } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import type { RivetLocale } from '@/lib/i18n-core';
import { TimeLensLazy } from '@/components/TimeLensLazy';
import { loadClosedLoopBatchSummaries } from '@/lib/closed-loop/repo';
import type { ReplayIncident } from '@/components/TimeLensPlayer';

export const dynamic = 'force-dynamic';

function TimeLensStageSkeleton({ loadingAria }: { loadingAria: string }) {
  return (
    <div aria-busy="true" aria-label={loadingAria} className="space-y-4">
      <Skeleton className="h-24 border-t-2 border-t-cobalt/50" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Skeleton className="h-20 border-t-2 border-t-cobalt/50" />
        <Skeleton className="h-20 border-t-2 border-t-amber/40" />
        <Skeleton className="h-20 border-t-2 border-t-violetaccent/40" />
        <Skeleton className="h-20 border-t-2 border-t-mint/40" />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
        <Skeleton className="min-h-[540px]" />
        <Skeleton className="min-h-[540px]" />
      </div>
    </div>
  );
}

async function ReplayWorkspace({ region, asof, locale }: { region?: string; asof?: string; locale: RivetLocale }) {
  const { t: tr } = await getServerTranslations();
  const sb = await serverClient();
  if (region) {
    const [me, stores] = await Promise.all([currentUser(sb), loadStores(sb).catch(() => [])]);
    const scopeCheck = validateRequestedScope(me, undefined, region, stores);
    if (!scopeCheck.ok) {
      return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
    }
  }
  let incidents;
  try {
    incidents = await loadIncidents(sb, { region });
  } catch (e) {
    return <ErrorPanel locale={locale} message={(e as Error).message} />;
  }
  if (!incidents.length) {
    return (
      <div className="panel">
        <EmptyState title={tr.replay.emptyTitle} />
      </div>
    );
  }

  const allIncidentIds = incidents.map((i) => i.id);
  let evidenceByIncident;
  let actionsByIncident;
  let historyByIncident;
  let feedbackByIncident;
  let clSummaries;
  try {
    [{ evidenceByIncident, actionsByIncident, historyByIncident, feedbackByIncident }, clSummaries] = await Promise.all([
      loadReplayDetails(sb, allIncidentIds),
      loadClosedLoopBatchSummaries(sb, allIncidentIds),
    ]);
  } catch {
    return <ErrorPanel locale={locale} message={tr.common.dataLoadErrorTitle} />;
  }

  const latest = incidents.map((i) => i.last_observed_at).sort().pop()!.slice(0, 10);
  const earliest = incidents.map((i) => i.first_detected_at).sort()[0].slice(0, 10);
  const initial = isIsoDay(asof) && asof >= earliest && asof <= latest ? asof : latest;
  const slim: ReplayIncident[] = incidents.map((i) => ({
    id: i.id,
    title: i.title,
    store_name: i.store_name,
    store_code: i.store_code,
    region: i.region,
    category: i.category,
    department: i.department,
    severity: i.severity,
    priority: i.priority,
    status: i.status,
    observed_count: i.observed_count,
    baseline_count: i.baseline_count,
    anomaly_score: i.anomaly_score,
    corroboration_score: i.corroboration_score,
    first_detected_at: i.first_detected_at,
    last_observed_at: i.last_observed_at,
    is_signal: i.is_signal,
    signal_detected_at: i.signal_detected_at,
    detection_lead_hours: i.detection_lead_hours,
    resolved_at: i.resolved_at,
  }));

  const categoryLabels = Object.fromEntries(incidents.map((i) => [i.category, getCategoryLabel(i.category, locale)]));

  return (
    <TimeLensLazy
      incidents={slim}
      earliest={earliest}
      latest={latest}
      initial={initial}
      categoryLabels={categoryLabels}
      evidenceByIncident={evidenceByIncident}
      actionsByIncident={actionsByIncident}
      historyByIncident={historyByIncident}
      feedbackByIncident={feedbackByIncident}
      effectivenessByIncident={clSummaries.status === 'ready' ? clSummaries.data.effectivenessByIncident : {}}
      recurrenceByIncident={clSummaries.status === 'ready' ? clSummaries.data.recurrencesByIncident : {}}
    />
  );
}

export default async function Replay(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [sp, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['2. Issues & Detection']}
        title={tr.pages.replayTitle}
        description={tr.pages.replaySub}
        locale={locale}
        helpTip={tr.pages.replaySub}
      />
      <Suspense fallback={<TimeLensStageSkeleton loadingAria={tr.replay.loadingAria} />}>
        <ReplayWorkspace region={sp.region || undefined} asof={sp.asof} locale={locale} />
      </Suspense>
    </>
  );
}
