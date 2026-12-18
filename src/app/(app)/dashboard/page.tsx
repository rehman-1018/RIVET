import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { loadDashboard, loadStores, type IncidentRow } from '@/lib/dashboard';
import { parseFilters } from '@/lib/filters';
import { CATEGORIES } from '@/engine';
import { qs } from '@/lib/qs';
import { getServerTranslations } from '@/lib/i18n-server';
import { getCategoryLabel } from '@/lib/category-labels';
import { formatDateLocalized, tpl } from '@/lib/i18n-core';
import { PageHeader, PriorityBadge, StatusPill, HelpTip, EmptyState, ErrorPanel, fmtHours, fmtDateTime } from '@/components/ui';
import { LocHeadline, LocGreeting, LocDate, LocValue, Tr } from '@/components/Loc';
import { WorkflowJourneyStrip, NextStepBanner, type NextStepRecommendation } from '@/components/WorkflowGuide';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { KpiCard, Delta } from '@/components/KpiCard';
import { currentUser, can, validateRequestedScope } from '@/lib/permissions';
import { providerFromEnv } from '@/lib/scout/provider';
import { AsyncAiBriefPanel } from '@/components/AsyncAiBriefPanel';
import { ActionForm } from '@/components/ActionForm';
import { assignAction, statusAction } from '@/app/ops-actions';
import { TrendChart, SeverityChart, SimpleBar, DepartmentChart } from '@/components/charts';
import { NetworkHealth } from '@/components/SignalViz';
import { PhotoIssueButton } from '@/components/PhotoIssueButton';
import { StoreQrCard } from '@/components/StoreQrCard';
import { LiveIntelligenceCard, type LiveIntelligenceIncidentItem } from '@/components/LiveIntelligenceCard';
import { loadRetailIntelligenceSnapshot } from '@/lib/retail/service';
import { loadUserCompanyIdentity } from '@/lib/company-qr';
import {
  Siren,
  AlertTriangle,
  Radar,
  AlarmClock,
  Store,
  ShieldCheck,
  MessageSquareText,
  CheckCircle2,
  Clock3,
  ArrowRight,
  Activity,
} from 'lucide-react';

export const dynamic = 'force-dynamic';
const FOCUS = {
  p1: 'Urgent (P1)',
  p2: 'High (P2)',
  signals: 'Emerging signals',
  overdue: 'Overdue tasks',
  stores: 'Stores needing attention',
  verify: 'Awaiting verification',
} as const;
type Focus = keyof typeof FOCUS;

/** Plain-language next action derived strictly from stored workflow state. */
function nextStep(i: IncidentRow, overdue: boolean): string {
  if (i.status === 'resolved' || i.status === 'dismissed') return 'No action required';
  if (i.verification_status === 'awaiting_verification') return 'Manager: verify submitted evidence';
  if (i.verification_status === 'rejected' || i.verification_status === 'more_requested') return 'Assignee: upload updated evidence';
  if (!i.assigned_to) return i.priority === 'P1' || i.priority === 'P2' ? 'Assign an owner immediately' : 'Assign an owner';
  if (overdue) return 'Follow up: linked task is overdue';
  if (i.status === 'new') return 'Owner: acknowledge and start work';
  return 'Complete fix and upload evidence';
}

export default async function Dashboard(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const f = parseFilters(searchParams, CATEGORIES);
  const focus = (Object.keys(FOCUS) as Focus[]).includes(searchParams.focus as Focus)
    ? (searchParams.focus as Focus)
    : undefined;
  const sb = await serverClient();
  const [me, authStores, { locale, t: tr }] = await Promise.all([
    currentUser(sb),
    loadStores(sb).catch(() => []),
    getServerTranslations(),
  ]);
  const scopeCheck = validateRequestedScope(me, f.store, f.region, authStores);
  if (!scopeCheck.ok) {
    return (
      <AccessDeniedPanel
        locale={locale}
        deniedTarget={scopeCheck.deniedTarget}
        reason={scopeCheck.reason}
      />
    );
  }
  const canApproveOrAdmin = me?.role === 'admin' || me?.role === 'manager';
  const [dashRes, people, ev, regReqRes, jobsRes, livePortalRes, company, liveIntelRes, retailSnap] = await Promise.all([
    loadDashboard(sb, f).then(
      (res) => ({ ok: true as const, data: res }),
      (err: Error) => ({ ok: false as const, error: err.message }),
    ),
    sb.rpc('list_assignable_users'),
    sb
      .from('incident_events')
      .select('id,event_type,description,created_at,actor_id,incident_id,incidents(title)')
      .in('event_type', [
        'incident_created',
        'priority_changed',
        'owner_assigned',
        'work_started',
        'evidence_submitted',
        'evidence_approved',
        'evidence_rejected',
        'resolved',
        'reopened',
        'verification_requested',
      ])
      .order('created_at', { ascending: false })
      .limit(8),
    canApproveOrAdmin
      ? sb.from('registration_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending')
      : Promise.resolve({ count: 0 }),
    me?.role === 'admin'
      ? sb
          .from('ingestion_jobs')
          .select('id,file_name,status,records_saved,records_rejected,created_at')
          .order('created_at', { ascending: false })
          .limit(3)
      : Promise.resolve({ data: [] as any[] }),
    (async () => {
      try {
        const res = await sb
          .from('feedback')
          .select('id,original_text,category,severity,timestamp,data_source,stores!feedback_store_id_fkey(store_code,store_name)')
          .in('data_source', ['portal', 'qr'])
          .order('timestamp', { ascending: false })
          .limit(6);
        return res.error ? [] : (res.data ?? []);
      } catch {
        return [];
      }
    })(),
    loadUserCompanyIdentity(sb, me?.company_id),
    (async () => {
      try {
        const [incIntel, simCountRes] = await Promise.all([
          sb
            .from('incidents')
            .select(
              'id,title,status,priority,severity,observed_count,first_detected_at,last_observed_at,assigned_to,verification_status,location_zone,matched_sku,matched_batch_number,consensus_score,consensus_confidence,consensus_basis,stores!incidents_store_id_fkey(store_name)',
            )
            .neq('status', 'resolved')
            .neq('status', 'dismissed')
            .not('consensus_score', 'is', null)
            .order('last_observed_at', { ascending: false })
            .limit(8),
          sb.from('ghost_twin_simulations').select('id', { count: 'exact', head: true }),
        ]);
        if (incIntel.error) return { rows: [] as any[], simCount: 0 };
        return { rows: (incIntel.data ?? []) as any[], simCount: simCountRes.count ?? 0 };
      } catch {
        return { rows: [] as any[], simCount: 0 };
      }
    })(),
    loadRetailIntelligenceSnapshot(sb, {
      companyId: me?.company_id ?? null,
      storeId: me?.role !== 'admin' ? me?.store_id ?? null : null,
    }).catch(() => null),
  ]);

  if (!dashRes.ok) {
    return (
      <>
        <PageHeader eyebrow={tr.navSections.Overview} title={tr.navLabels['/dashboard']} />
        <ErrorPanel locale={locale} message={dashRes.error} />
      </>
    );
  }
  const d = dashRes.data;

  const team = (people.data ?? []) as { id: string; name: string; role: string }[];
  const nm = (id: string | null) => (id ? team.find((p) => p.id === id)?.name ?? 'Unknown' : null);
  const pendingApprovals = regReqRes.count ?? 0;
  const recentJobs = (jobsRes.data ?? []) as {
    id: string;
    file_name: string;
    status: string;
    records_saved: number;
    records_rejected: number;
    created_at: string;
  }[];
  const livePortalFeedback = (livePortalRes ?? []) as {
    id: string;
    original_text: string;
    category: string;
    severity: string;
    timestamp: string;
    data_source: string;
    stores?: { store_code: string; store_name: string } | { store_code: string; store_name: string }[] | null;
  }[];
  const aiStatus = providerFromEnv().status;
  const myAssigned = me ? d.attention.filter((i) => i.assigned_to === me.id) : [];
  const myOverdue = myAssigned.filter((i) => d.overdueIncidentIds.includes(i.id));
  const needsEvidenceFix = myAssigned.filter(
    (i) => i.verification_status === 'rejected' || i.verification_status === 'more_requested',
  );
  const w = d.workflow;
  const m = d.metrics;
  const manager = can(me?.role, 'manage');
  const operate = can(me?.role, 'operate');
  const overdueSet = new Set(d.overdueIncidentIds);
  const urgentStores = new Set(
    d.attention.filter((i) => i.priority === 'P1' || i.priority === 'P2' || i.is_signal).map((i) => i.store_code),
  );
  const filtered = d.attention.filter(
    (i) =>
      (
        {
          p1: i.priority === 'P1',
          p2: i.priority === 'P2',
          signals: i.is_signal,
          overdue: overdueSet.has(i.id),
          stores: urgentStores.has(i.store_code),
          verify: i.verification_status === 'awaiting_verification',
        } as Record<Focus, boolean>
      )[focus ?? 'p1'] ?? true,
  );
  const list = (focus ? filtered : d.attention).slice(0, focus ? 25 : 8);
  const needs = w.attentionStores;
  const headline =
    w.p1 > 0
      ? `${w.p1} urgent P1 incident${w.p1 === 1 ? ' requires' : 's require'} immediate action.`
      : needs > 0
        ? `${needs} store${needs === 1 ? ' requires' : 's require'} operational attention.`
        : m.activeIncidents > 0
          ? `${m.activeIncidents} active incident${m.activeIncidents === 1 ? '' : 's'} — none urgent right now.`
          : 'All stores in scope are operating normally.';
  const tone =
    w.p1 > 0
      ? 'border-coral/60 bg-coral/10'
      : needs > 0
        ? 'border-amber/50 bg-amber/10'
        : 'border-cobalt/40 bg-cobalt/10';
  const here = (g: Focus) => `/dashboard${qs(f, { focus: focus === g ? undefined : g })}#attention`;
  const focusLabels: Record<Focus, string> = {
    p1: tr.dashboard.tiles.critical,
    p2: tr.dashboard.tiles.high,
    signals: tr.dashboard.tiles.signals,
    overdue: tr.dashboard.tiles.overdue,
    stores: tr.dashboard.tiles.storesAttention,
    verify: tr.enums.verification.awaiting_verification,
  };
  const tiles: { k: Focus; labelKey: string; value: number; icon: typeof Siren; hot: boolean; hintKey: string }[] = [
    { k: 'p1', labelKey: 'dashboard.tiles.critical', value: w.p1, icon: Siren, hot: w.p1 > 0, hintKey: 'dashboard.tiles.criticalHint' },
    { k: 'p2', labelKey: 'dashboard.tiles.high', value: w.p2, icon: AlertTriangle, hot: false, hintKey: 'dashboard.tiles.highHint' },
    { k: 'signals', labelKey: 'dashboard.tiles.signals', value: m.emergingSignals, icon: Radar, hot: false, hintKey: 'dashboard.tiles.signalsHint' },
    { k: 'overdue', labelKey: 'dashboard.tiles.overdue', value: w.overdueTasks, icon: AlarmClock, hot: w.overdueTasks > 0, hintKey: 'dashboard.tiles.overdueHint' },
    { k: 'stores', labelKey: 'dashboard.tiles.storesAttention', value: w.attentionStores, icon: Store, hot: false, hintKey: 'dashboard.tiles.storesAttentionHint' },
  ];
  const hour = Number(
    new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()),
  );
  const fbSpark = d.trend.slice(-14).map((t) => t.feedback);
  const incSpark = d.trend.slice(-14).map((t) => t.incidents);
  const dashboardNextStep: NextStepRecommendation =
    w.unassignedUrgent > 0
      ? {
          eyebrow: <Tr k="pages.recommendedNext" initialLocale={locale} />,
          title: <>{w.unassignedUrgent} — <Tr k="dashboard.tiles.criticalHint" initialLocale={locale} /></>,
          detail: <Tr k="dashboard.rolePanels.adminDesc" initialLocale={locale} />,
          tone: 'critical',
          primary: { label: <Tr k="common.assignOwner" initialLocale={locale} />, href: `/resolve${qs(f, { unassigned: '1' })}` },
          secondary: [
            { key: 'incidents', label: <Tr k="navLabels./incidents" initialLocale={locale} />, href: `/incidents${qs(f)}` },
            { key: 'signals', label: <Tr k="navLabels./signals" initialLocale={locale} />, href: `/signals${qs(f)}` },
          ],
        }
      : w.overdueTasks > 0
        ? {
            eyebrow: <Tr k="pages.recommendedNext" initialLocale={locale} />,
            title: <>{w.overdueTasks} <Tr k="common.overdueUnit" initialLocale={locale} /></>,
            detail: <Tr k="dashboard.tiles.overdueHint" initialLocale={locale} />,
            tone: 'warn',
            primary: { label: <Tr k="navLabels./resolve" initialLocale={locale} />, href: `/resolve${qs(f, { view: 'action' })}` },
            secondary: [
              { key: 'verify', label: <Tr k="enums.verification.awaiting_verification" initialLocale={locale} />, href: `/resolve${qs(f, { view: 'verify' })}` },
              { key: 'brief', label: <Tr k="navLabels./brief" initialLocale={locale} />, href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
            ],
          }
        : w.awaitingVerification > 0
          ? {
              eyebrow: <Tr k="pages.recommendedNext" initialLocale={locale} />,
              title: <>{w.awaitingVerification} · <Tr k="enums.verification.awaiting_verification" initialLocale={locale} /></>,
              detail: <Tr k="dashboard.reviewEvidence" initialLocale={locale} />,
              tone: 'info',
              primary: { label: <Tr k="enums.verification.awaiting_verification" initialLocale={locale} />, href: `/resolve${qs(f, { view: 'action' })}` },
              secondary: [
                { key: 'brief', label: <Tr k="navLabels./brief" initialLocale={locale} />, href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
              ],
            }
          : m.emergingSignals > 0
            ? {
                eyebrow: <Tr k="pages.recommendedNext" initialLocale={locale} />,
                title: <>{m.emergingSignals} <Tr k="common.signalsUnit" initialLocale={locale} /></>,
                detail: <Tr k="dashboard.tiles.signalsHint" initialLocale={locale} />,
                tone: 'info',
                primary: { label: <Tr k="navLabels./signals" initialLocale={locale} />, href: `/signals${qs(f)}` },
                secondary: [
                  { key: 'incidents', label: <Tr k="navLabels./incidents" initialLocale={locale} />, href: `/incidents${qs(f)}` },
                  { key: 'radar', label: <Tr k="navLabels./radar" initialLocale={locale} />, href: `/radar${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                ],
              }
            : m.activeIncidents > 0
              ? {
                  eyebrow: <Tr k="pages.recommendedNext" initialLocale={locale} />,
                  title: <>{m.activeIncidents} <Tr k="common.incidentsUnit" initialLocale={locale} /></>,
                  detail: <Tr k="pages.incidentsSub" initialLocale={locale} />,
                  tone: 'info',
                  primary: { label: <Tr k="navLabels./incidents" initialLocale={locale} />, href: `/incidents${qs(f)}` },
                  secondary: [
                    { key: 'resolve', label: <Tr k="navLabels./resolve" initialLocale={locale} />, href: `/resolve${qs(f)}` },
                    { key: 'brief', label: <Tr k="navLabels./brief" initialLocale={locale} />, href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                  ],
                }
              : {
                  eyebrow: <Tr k="workflow.stages.insights.label" initialLocale={locale} />,
                  title: <Tr k="navLabels./ingestion" initialLocale={locale} />,
                  detail: <Tr k="pages.ingestionSub" initialLocale={locale} />,
                  tone: 'ok',
                  primary: { label: <Tr k="navLabels./ingestion" initialLocale={locale} />, href: '/ingestion' },
                  secondary: [
                    { key: 'brief', label: <Tr k="navLabels./brief" initialLocale={locale} />, href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                  ],
                };
  const resPct = m.resolutionRate === null ? '—' : `${Math.round(m.resolutionRate * 100)}%`;
  const totalIncidents = d.severity.reduce((s, x) => s + x.value, 0);
  const firstName = me?.name?.trim().split(/\s+/)[0] || '';
  const statusMix = [
    { name: tr.enums.status.new, value: d.attention.filter((i) => i.status === 'new').length },
    { name: tr.enums.status.acknowledged, value: d.attention.filter((i) => i.status === 'acknowledged').length },
    { name: tr.enums.status.investigating, value: d.attention.filter((i) => i.status === 'investigating').length },
    { name: tr.enums.status.escalated, value: d.attention.filter((i) => i.status === 'escalated').length },
    { name: tr.enums.status.resolved, value: m.resolvedIncidents },
  ];

  const liveIntelItems: LiveIntelligenceIncidentItem[] = liveIntelRes.rows.map((r: any) => {
    const storeObj = Array.isArray(r.stores) ? r.stores[0] : r.stores;
    return {
      id: r.id,
      title: r.title,
      storeName: storeObj?.store_name ?? 'Store',
      locationZone: r.location_zone ?? null,
      matchedSku: r.matched_sku ?? null,
      matchedBatchNumber: r.matched_batch_number ?? null,
      observedCount: r.observed_count ?? 1,
      consensusScore: r.consensus_score != null ? Number(r.consensus_score) : null,
      consensusConfidence: r.consensus_confidence ?? null,
      consensusBasis: r.consensus_basis ?? null,
      firstReportedAt: r.first_detected_at,
      latestReportedAt: r.last_observed_at,
      ownerName: nm(r.assigned_to) ?? 'Unassigned',
      status: r.status,
      priority: r.priority,
      severity: r.severity,
      nextAction: nextStep(r as IncidentRow, overdueSet.has(r.id)),
    };
  });

  return (
    <>
      {/* A. Welcome & Overview */}
      <header className="reveal mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
        <div className="max-w-2xl">
          <div className="eyebrow text-cobalttext">
            <Tr k="navLabels./dashboard" initialLocale={locale} /> · <LocDate iso={new Date().toISOString()} initialLocale={locale} />
          </div>
          <h1 className="mt-1 text-[28px] leading-[1.12] tracking-tight text-ink sm:text-[32px]">
            <LocGreeting hour={hour} name={firstName} initialLocale={locale} />
          </h1>
          <p className="mt-1.5 text-[14px] leading-relaxed text-slate">
            <Tr k="pages.dashboardSubtitle" initialLocale={locale} />
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {operate && <PhotoIssueButton />}
        </div>
      </header>

      {/* Live System Status Bar */}
      <section
        aria-label="Operational status"
        data-testid="op-status"
        className={`reveal mb-5 flex flex-wrap items-center gap-3 rounded-card border px-5 py-3.5 ${tone}`}
      >
        <span
          className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${
            w.p1 > 0 ? 'bg-coral text-white' : needs > 0 ? 'bg-amber text-inknavy' : 'bg-cobalt text-white'
          }`}
        >
          <ShieldCheck className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-extrabold text-ink">
            <LocHeadline p1={w.p1} attentionStores={needs} active={m.activeIncidents} initialLocale={locale} />
          </div>
          <div className="text-[12px] text-slate">
            <Tr
              k="dashboard.storesHealthySummary"
              vars={{ healthy: d.network.healthy, total: d.network.total, active: m.activeIncidents }}
              initialLocale={locale}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[12px]">
          {w.unassignedUrgent > 0 && (
            <span className="rounded-full border border-coral/40 bg-coral/15 px-3 py-1 font-bold text-coraltext">
              <Tr k="dashboard.unassignedUrgentBadge" vars={{ count: w.unassignedUrgent }} initialLocale={locale} />
            </span>
          )}
          <Link
            href={here('verify')}
            scroll={false}
            className="rounded-full border border-line bg-surface px-3 py-1 font-semibold text-ink transition-colors hover:border-cobalt"
          >
            <Tr k="dashboard.awaitingVerifyBadge" vars={{ count: w.awaitingVerification }} initialLocale={locale} />
          </Link>
        </div>
      </section>

      <WorkflowJourneyStrip
        current="issues"
        filter={{ region: f.region, store: f.store, range: f.range }}
        counts={{
          feedback: m.feedbackProcessed ? <>{m.feedbackProcessed.toLocaleString('en-IN')} <Tr k="common.reportsUnit" initialLocale={locale} /></> : undefined,
          issues: <>{m.activeIncidents} <Tr k="common.open" initialLocale={locale} /></>,
          actions: w.overdueTasks > 0 ? <>{w.overdueTasks} <Tr k="common.overdue" initialLocale={locale} /></> : <>{w.unassignedUrgent} <Tr k="common.unassigned" initialLocale={locale} /></>,
          resolution: <>{w.awaitingVerification} <Tr k="workflow.stages.resolution.label" initialLocale={locale} /></>,
          insights: <>{m.resolvedIncidents} <Tr k="enums.status.resolved" initialLocale={locale} /></>,
        }}
      />

      <NextStepBanner className="mb-5" recommendation={dashboardNextStep} />

      {/* B. Intelligence Overview: Interactive Focus Tiles + KPIs */}
      <section aria-label={tr.dashboard.priorityActionCenter} className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {tiles.map((t, n) => {
          const Icon = t.icon;
          const on = focus === t.k;
          return (
            <Link
              key={t.k}
              href={here(t.k)}
              scroll={false}
              aria-pressed={on}
              data-testid={`tile-${t.k}`}
              className={`panel reveal block min-w-0 p-4 transition ${
                on ? '!border-cobalt ring-2 ring-cobalt/30' : ''
              } ${t.hot ? 'border-t-2 border-t-coral' : 'border-t-2 border-t-cobalt/60'}`}
              style={{ ['--i' as string]: n }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="eyebrow"><Tr k={t.labelKey} initialLocale={locale} /></span>
                <Icon className={`h-4 w-4 ${t.hot ? 'text-coraltext' : 'text-cobalttext'}`} aria-hidden />
              </div>
              <div className={`stat mt-2.5 ${t.hot ? 'text-coraltext' : 'text-ink'}`}>{t.value}</div>
              <div className="mt-1.5 text-[11.5px] text-slate"><Tr k={t.hintKey} initialLocale={locale} /></div>
            </Link>
          );
        })}
      </section>

      <section aria-label={tr.navLabels['/dashboard']} className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <KpiCard
          i={1}
          locale={locale}
          k={{
            label: <Tr k="dashboard.kpiTotal" initialLocale={locale} />,
            value: totalIncidents,
            note: <>{d.network.healthy}/{d.network.total} <Tr k="common.storesUnit" initialLocale={locale} /></>,
            icon: Activity,
            tone: 'info',
            spark: incSpark,
            href: '/incidents?status=all',
          }}
        />
        <KpiCard
          i={2}
          locale={locale}
          k={{
            label: <Tr k="dashboard.kpiActive" initialLocale={locale} />,
            value: m.activeIncidents,
            note: `${w.p1} P1 · ${w.p2} P2`,
            icon: AlertTriangle,
            tone: w.p1 > 0 ? 'critical' : m.activeIncidents > 0 ? 'warn' : 'ok',
            href: '/resolve',
          }}
        />
        <KpiCard
          i={3}
          locale={locale}
          k={{
            label: <Tr k="dashboard.kpiResolved" initialLocale={locale} />,
            value: m.resolvedIncidents,
            note: resPct,
            icon: CheckCircle2,
            tone: 'ok',
            href: '/incidents?status=resolved',
          }}
        />
        <KpiCard
          i={4}
          locale={locale}
          k={{
            label: <Tr k="dashboard.kpiAvgResolution" initialLocale={locale} />,
            value: fmtHours(m.avgResolutionHours, locale),
            note: `${fmtHours(m.avgLeadHours, locale)} (${m.leadSample}/${m.leadPopulation})`,
            icon: Clock3,
            tone: 'violet',
            href: '/signals',
          }}
        />
        <KpiCard
          i={5}
          locale={locale}
          k={{
            label: <Tr k="dashboard.kpiFeedbackAnalyzed" initialLocale={locale} />,
            value: m.feedbackProcessed.toLocaleString('en-IN'),
            note: <Tr k="common.reportsUnit" initialLocale={locale} />,
            icon: MessageSquareText,
            tone: 'info',
            spark: fbSpark,
            delta: <Delta now={m.feedbackProcessed} before={m.previousFeedback} goodWhen="neutral" locale={locale} />,
            href: '/ingestion',
          }}
        />
      </section>

      {/* Role-Specific Operational Workspace */}
      {me?.role === 'admin' && (
        <section
          aria-label={tr.dashboard.rolePanels.adminEyebrow}
          data-testid="workspace-admin"
          className="panel reveal mt-5 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <div className="eyebrow text-cobalttext">{tr.dashboard.rolePanels.adminEyebrow}</div>
              <h2 className="panel-title mt-0.5">{tr.dashboard.rolePanels.adminTitle}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/users" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/users']} ({pendingApprovals})
              </Link>
              <Link href="/settings#org-config" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/settings']}
              </Link>
              <Link href="/workload" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/workload']}
              </Link>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.users.summaryPending}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{pendingApprovals}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.settings.scoutEngineLabel}</div>
              <div className="mt-1 text-[15px] font-extrabold text-ink">
                {aiStatus.configured ? tr.scout.aiAssistedNarrative : tr.scout.rulesEngineNarrative}
              </div>
              <div className="mt-0.5 text-[11.5px] text-slate">{aiStatus.configured ? aiStatus.model : tr.common.active}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.navLabels['/ingestion']}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{recentJobs.length}</div>
              <div className="mt-0.5 text-[11.5px] text-slate">
                {recentJobs[0] ? `${recentJobs[0].records_saved} / ${recentJobs[0].records_rejected}` : tr.common.none}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.common.storesUnit}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{d.network.total}</div>
              <div className="mt-0.5 text-[11.5px] text-slate">
                {d.network.healthy} {tr.bands.healthy} · {w.attentionStores} {tr.bands.watch}
              </div>
            </div>
          </div>
        </section>
      )}

      {canApproveOrAdmin && (
        <section className="mt-5" aria-label="Single Company QR Code">
          <StoreQrCard
            companyName={company.name}
            companyQrToken={company.qr_token}
            branchCount={authStores.length}
          />
        </section>
      )}

      {me?.role === 'manager' && (
        <section
          aria-label={tr.dashboard.rolePanels.managerEyebrow}
          data-testid="workspace-manager"
          className="panel reveal mt-5 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <div className="eyebrow text-cobalttext">{tr.dashboard.rolePanels.managerEyebrow}</div>
              <h2 className="panel-title mt-0.5">{tr.dashboard.rolePanels.managerTitle}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href={here('verify')} scroll={false} className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.enums.verification.awaiting_verification} ({w.awaitingVerification})
              </Link>
              <Link href="/workload" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/workload']}
              </Link>
              {pendingApprovals > 0 && (
                <Link href="/users" className="btn !min-h-[32px] !py-1 !text-[12px]">
                  {tr.users.summaryPending} ({pendingApprovals})
                </Link>
              )}
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.enums.verification.awaiting_verification}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{w.awaitingVerification}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.common.unassigned} (P1/P2)</div>
              <div className={`mt-1 text-[22px] font-extrabold tabular-nums ${w.unassignedUrgent > 0 ? 'text-coraltext' : 'text-ink'}`}>
                {w.unassignedUrgent}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.dashboard.tiles.overdue}</div>
              <div className={`mt-1 text-[22px] font-extrabold tabular-nums ${w.overdueTasks > 0 ? 'text-coraltext' : 'text-ink'}`}>
                {w.overdueTasks}
              </div>
            </div>
          </div>
        </section>
      )}

      {me?.role === 'analyst' && (
        <section
          aria-label={tr.dashboard.rolePanels.analystEyebrow}
          data-testid="workspace-analyst"
          className="panel reveal mt-5 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <div className="eyebrow text-cobalttext">{tr.dashboard.rolePanels.analystEyebrow}</div>
              <h2 className="panel-title mt-0.5">{tr.dashboard.rolePanels.analystTitle}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/signals" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/signals']} ({m.emergingSignals})
              </Link>
              <Link href="/ingestion" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/ingestion']}
              </Link>
              <Link href="/model" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/model']}
              </Link>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.dashboard.tiles.signals}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{m.emergingSignals}</div>
              <div className="mt-0.5 text-[11.5px] text-slate">{fmtHours(m.avgLeadHours, locale)}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.dashboard.kpiFeedbackAnalyzed}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{m.feedbackProcessed.toLocaleString('en-IN')}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.navLabels['/ingestion']}</div>
              <div className="mt-1 text-[14px] font-bold text-ink">{recentJobs[0]?.file_name ?? tr.common.none}</div>
            </div>
          </div>
        </section>
      )}

      {me?.role === 'store_ops' && (
        <section
          aria-label={tr.dashboard.rolePanels.workerEyebrow}
          data-testid="workspace-store-ops"
          className="panel reveal mt-5 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
            <div>
              <div className="eyebrow text-cobalttext">{tr.dashboard.rolePanels.workerEyebrow}</div>
              <h2 className="panel-title mt-0.5">{tr.dashboard.rolePanels.workerTitle}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/resolve?mine=1" className="btn !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/resolve']} ({myAssigned.length})
              </Link>
              <Link href="/radar" className="btn-ghost !min-h-[32px] !py-1 !text-[12px]">
                {tr.navLabels['/radar']}
              </Link>
            </div>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.common.assigned}</div>
              <div className="mt-1 text-[22px] font-extrabold tabular-nums text-ink">{myAssigned.length}</div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.common.overdue}</div>
              <div className={`mt-1 text-[22px] font-extrabold tabular-nums ${myOverdue.length > 0 ? 'text-coraltext' : 'text-ink'}`}>
                {myOverdue.length}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/45 p-3">
              <div className="eyebrow">{tr.enums.verification.more_requested}</div>
              <div className={`mt-1 text-[22px] font-extrabold tabular-nums ${needsEvidenceFix.length > 0 ? 'text-ambertext' : 'text-ink'}`}>
                {needsEvidenceFix.length}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Unified Systematic Retail Intelligence Overview */}
      {retailSnap && retailSnap.schemaReady && (
        <section className="panel reveal mt-5 flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5" aria-label="Unified Retail Intelligence">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-cobalttext">Unified Retail Intelligence</span>
              {retailSnap.summary.hasDemoData && (
                <span className="rounded-full border border-amber/45 bg-amber/15 px-2 py-0.5 text-[10px] font-bold text-ambertext">
                  DEMO DATA
                </span>
              )}
            </div>
            <div className="mt-1 text-[13px] text-slate">
              Stockout Risks: <b className="text-ink">{retailSnap.summary.activeStockoutRisks}</b> · Pending Approvals:{' '}
              <b className="text-ink">{retailSnap.summary.pendingMarkdownApprovals + retailSnap.summary.pendingRecoveryCases}</b> · Open Tasks:{' '}
              <b className="text-ink">{retailSnap.summary.openAutopilotTasks}</b> · Verified Waste Saved:{' '}
              <b className="text-teal">
                {retailSnap.summary.verifiedWasteRescue != null
                  ? `₹${retailSnap.summary.verifiedWasteRescue.toLocaleString('en-IN')}`
                  : 'Not available'}
              </b>
            </div>
          </div>
          <Link href="/intelligence" className="btn !min-h-[34px] !py-1.5 !text-[12.5px]">
            Open Retail Intelligence Hub
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </section>
      )}

      {/* Live Store Incident Intelligence (Storm-to-Story + Ghost Twin + Proof-of-Fix) */}
      <div className="mt-5">
        <LiveIntelligenceCard
          incidents={liveIntelItems}
          simulationCount={liveIntelRes.simCount}
          awaitingEvidenceCount={w.awaitingVerification}
        />
      </div>

      {/* AI Orchestrated Network Brief (non-blocking async load) */}
      <div className="mt-5">
        <AsyncAiBriefPanel
          userId={me?.id ?? 'anon'}
          surface="dashboard"
          region={f.region}
          store={f.store}
          range={f.range}
          title={tr.dashboard.aiBriefTitle}
          compact
        />
      </div>

      {/* C. Priority Action Center */}
      <section id="attention" className="panel reveal mt-5 scroll-mt-24 overflow-hidden" aria-label={tr.dashboard.priorityActionCenter}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-elevated/50 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="panel-title">{tr.dashboard.priorityActionCenter}</h2>
              <HelpTip locale={locale} text={tr.pages.incidentsSub} />
            </div>
            <div className="mt-0.5 text-[12.5px] text-slate">
              {focus ? `${tr.dashboard.showingFilter} ${focusLabels[focus]}` : tr.pages.dashboardSubtitle}
            </div>
          </div>
          <div className="flex items-center gap-3 text-[12.5px]">
            {focus && (
              <Link className="font-semibold text-cobalttext underline" href={`/dashboard${qs(f)}#attention`} scroll={false}>
                {tr.dashboard.clearFilter}
              </Link>
            )}
            <Link className="btn-ghost !min-h-[32px] !py-1 !text-[12px]" href="/resolve">
              {tr.dashboard.openFullQueue}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </div>

        {list.length === 0 ? (
          <EmptyState
            title={tr.dashboard.charts.noIncidentsPeriod}
            hint={focus ? tr.dashboard.clearFilter : tr.dashboard.charts.noActiveIncidents}
          />
        ) : (
          <ul>
            {list.map((i) => {
              const od = overdueSet.has(i.id);
              const due = d.dueByIncident[i.id];

              return (
                <li
                  key={i.id}
                  className="border-t border-line/70 px-5 py-4 transition-colors first:border-t-0 hover:bg-elevated/35"
                  data-testid="attention-row"
                >
                  <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr_auto] lg:items-start">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <PriorityBadge locale={locale} priority={i.priority} overridden={i.priority_overridden} />
                        <Link href={`/incidents/${i.id}`} className="text-[15px] font-bold text-ink hover:text-cobalttext hover:underline">
                          <LocValue kind="title" value={i.title} category={i.category} initialLocale={locale} />
                        </Link>
                        {i.is_signal && (
                          <span className="rounded-full border border-violetaccent/40 bg-violetaccent/15 px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-violettext">
                            {tr.incidents.signalBadge}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[12.5px] text-slate">
                        <LocValue kind="store" value={i.store_name} initialLocale={locale} /> ({i.store_code}) ·{' '}
                        <LocValue kind="region" value={i.region} initialLocale={locale} /> ·{' '}
                        <LocValue kind="category" value={i.category} initialLocale={locale} />
                      </div>
                      <p className="mt-2 rounded-lg border border-line bg-elevated/55 px-3 py-2 text-[12.5px] leading-relaxed text-ink/95">
                        <b className="text-cobalttext">{tr.dashboard.whyItMatters}</b>{' '}
                        {i.priority_reason ? (
                          <LocValue kind="priority" value={i.priority_reason} initialLocale={locale} />
                        ) : (
                          tr.incidents.detail.whatHappened
                        )}
                      </p>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
                      <div>
                        <dt className="eyebrow">{tr.common.ownerLabel}</dt>
                        <dd className="font-semibold text-ink">
                          {nm(i.assigned_to) ?? <span className="text-ambertext">{tr.common.unassigned}</span>}
                        </dd>
                      </div>
                      <div>
                        <dt className="eyebrow">{tr.common.statusLabel}</dt>
                        <dd>
                          <StatusPill locale={locale} status={i.status} />
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="eyebrow">{tr.pages.recommendedNext}</dt>
                        <dd className="font-semibold text-ink">
                          <LocValue kind="action" value={nextStep(i, od)} initialLocale={locale} />
                        </dd>
                      </div>
                      <div>
                        <dt className="eyebrow">{tr.dashboard.targetDue}</dt>
                        <dd className={od ? 'font-bold text-coraltext' : 'text-ink'}>
                          {due ?? '—'}
                          {od ? ` · ${tr.common.overdue}` : ''}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap items-center gap-2 lg:flex-col lg:items-stretch">
                      <Link href={`/incidents/${i.id}`} className="btn !py-1.5 !text-[12px]">
                        {tr.dashboard.openIncident}
                      </Link>
                      {i.verification_status !== 'not_submitted' && (
                        <Link href={`/incidents/${i.id}#resolution`} className="btn-ghost !py-1.5 !text-[12px]">
                          {tr.dashboard.reviewEvidence}
                        </Link>
                      )}
                      {operate && i.status === 'new' && (
                        <ActionForm
                          action={statusAction}
                          label={tr.common.acknowledge}
                          ghost
                          className="[&>button]:w-full [&>button]:!py-1.5 [&>button]:!text-[12px]"
                        >
                          <input type="hidden" name="incidentId" value={i.id} />
                          <input type="hidden" name="status" value="acknowledged" />
                        </ActionForm>
                      )}
                      {manager && !i.assigned_to && (
                        <ActionForm action={assignAction} label={tr.common.assignOwner} ghost className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <input type="hidden" name="incidentId" value={i.id} />
                          <select
                            name="assigneeId"
                            required
                            defaultValue=""
                            aria-label={`${tr.common.ownerLabel} · ${i.title}`}
                            className="field min-w-0 max-w-full flex-1 !min-h-[36px] !py-1 !text-[12px]"
                          >
                            <option value="" disabled>
                              {tr.common.chooseOwner}
                            </option>
                            {team.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </ActionForm>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* D. Intelligence Visualizations */}
      <div className="mt-5 grid gap-5 xl:grid-cols-[1.65fr_1fr]">
        <div className="min-w-0 space-y-5">
          <section className="panel reveal p-5" aria-label={tr.dashboard.charts.trendsTitle}>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="panel-title">{tr.dashboard.charts.trendsTitle}</h2>
                <div className="mt-0.5 text-[12px] text-slate">{tr.dashboard.kpiFeedbackAnalyzed} / {tr.dashboard.kpiTotal}</div>
              </div>
              <span className="rounded-full border border-line bg-elevated/70 px-3 py-1 text-[11.5px] font-medium text-slate">
                {m.feedbackProcessed.toLocaleString('en-IN')} {tr.common.reportsUnit} · {fmtHours(m.avgResolutionHours, locale)}
              </span>
            </div>
            <TrendChart data={d.trend} />
            <details className="mt-3 border-t border-line/70 pt-3 text-[12px] text-slate">
              <summary className="cursor-pointer font-semibold text-ink hover:text-cobalttext">{tr.dashboard.charts.howCalculated}</summary>
              <p className="mt-1 leading-relaxed">{tr.pages.dashboardSubtitle}</p>
            </details>
          </section>

          <div className="grid gap-5 md:grid-cols-2">
            <section className="panel reveal min-w-0 p-5">
              <h2 className="panel-title mb-0.5">{tr.dashboard.charts.resolutionProgress}</h2>
              <div className="mb-2 text-[12px] text-slate">{tr.dashboard.kpiTotal}</div>
              <SimpleBar data={statusMix} label={tr.dashboard.charts.resolutionProgress} width={92} />
            </section>
            <section className="panel reveal min-w-0 p-5">
              <h2 className="panel-title mb-0.5">{tr.dashboard.charts.activeByDept}</h2>
              <div className="mb-2 text-[12px] text-slate">{tr.common.departmentLabel}</div>
              <DepartmentChart data={d.departments} />
            </section>
          </div>
        </div>

        <div className="min-w-0 space-y-5">
          <section className="panel reveal p-5">
            <h2 className="panel-title mb-3">{tr.dashboard.charts.storeNetworkHealth}</h2>
            <NetworkHealth locale={locale} n={d.network} />
          </section>
          <section className="panel reveal p-5">
            <h2 className="panel-title mb-2">{tr.dashboard.charts.activeByPriority}</h2>
            <SimpleBar data={d.priorityMix} label={tr.dashboard.charts.activeByPriority} empty={tr.dashboard.charts.noActiveIncidents} width={40} />
          </section>
          <section className="panel reveal p-5">
            <h2 className="panel-title mb-0.5">{tr.dashboard.charts.severityDist}</h2>
            <div className="mb-1 text-[12px] text-slate">{tr.dashboard.kpiTotal}</div>
            <SeverityChart data={d.severity} />
          </section>
        </div>
      </div>

      {/* Store Comparisons, Emerging Signal Highlights & Regional Overview */}
      <div className="mt-5 grid gap-5 lg:grid-cols-3">
        <section className="panel reveal min-w-0 p-5">
          <h2 className="panel-title mb-0.5">{tr.dashboard.charts.storeComparisons}</h2>
          <div className="mb-2 text-[12px] text-slate">{tr.dashboard.kpiActive}</div>
          <SimpleBar
            data={(d.hotspots ?? []).map((h) => ({ ...h, name: String(h.name ?? '').replace('Demo Mart ', '') }))}
            label={tr.dashboard.charts.storeComparisons}
            empty={tr.dashboard.charts.noActiveIncidents}
            width={112}
          />
          <div className="mt-4 border-t border-line/70 pt-3">
            <div className="eyebrow mb-1">{tr.dashboard.charts.openVsResolved}</div>
            <SimpleBar data={d.resolvedVsActive} label={tr.dashboard.charts.openVsResolved} width={112} />
          </div>
        </section>

        <section className="panel reveal min-w-0 p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="panel-title">{tr.dashboard.emergingSignalsTitle}</h2>
              <div className="text-[12px] text-slate">{tr.dashboard.tiles.signalsHint}</div>
            </div>
            <Link href="/signals" className="text-[12px] font-semibold text-cobalttext hover:underline">
              {tr.common.viewAll}
            </Link>
          </div>
          {d.signals.length === 0 ? (
            <EmptyState title={tr.signals.chartEmpty} />
          ) : (
            <ul className="space-y-2">
              {d.signals.map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/incidents/${s.id}`}
                    className="flex items-start justify-between gap-2 rounded-lg border border-line bg-elevated/55 px-3 py-2.5 text-[12.5px] transition-colors hover:border-cobalt/50 hover:bg-elevated"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-bold text-ink">{getCategoryLabel(s.category, locale)}</div>
                      <div className="text-[11.5px] text-slate">
                        {s.store_code} · {s.observed_count} / {Number(s.baseline_count ?? 0).toFixed(1)}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full border border-violetaccent/40 bg-violetaccent/15 px-2 py-0.5 text-[11px] font-bold tabular-nums text-violettext">
                      {Number(s.anomaly_score ?? 0).toFixed(1)}σ
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel reveal min-w-0 p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="panel-title">{tr.dashboard.regionalOverviewTitle}</h2>
              <div className="text-[12px] text-slate">{tr.common.regionLabel}</div>
            </div>
            <Link href="/radar" className="text-[12px] font-semibold text-cobalttext hover:underline">
              {tr.navLabels['/radar']}
            </Link>
          </div>
          {d.regions.length === 0 ? (
            <EmptyState title={tr.common.none} />
          ) : (
            <ul className="space-y-2">
              {d.regions.map((r) => (
                <li key={r.region}>
                  <Link
                    href={`/radar?region=${encodeURIComponent(r.region)}`}
                    className="flex items-center justify-between rounded-lg border border-line bg-elevated/55 px-3 py-2.5 text-[12.5px] transition-colors hover:border-cobalt/50 hover:bg-elevated"
                  >
                    <div>
                      <div className="font-bold text-ink">{tr.regions[r.region] ?? r.region}</div>
                      <div className="text-[11.5px] text-slate">
                        {r.stores} {tr.common.storesUnit} · {r.active} {tr.common.active} · {r.signals} {tr.common.signalsUnit}
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider ${
                        r.status === 'critical'
                          ? 'bg-coral text-white'
                          : r.status === 'caution'
                            ? 'bg-amber/20 text-ambertext border border-amber/40'
                            : 'bg-mint/15 text-teal border border-mint/40'
                      }`}
                    >
                      {r.status === 'critical' ? tr.bands.risk : r.status === 'caution' ? tr.bands.watch : tr.bands.healthy}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Critical Alerts + Audit Activity */}
      <div className="mt-5 grid gap-5 xl:grid-cols-[1fr_1.45fr]">
        <section className="panel reveal min-w-0 overflow-hidden border-t-2 border-t-coral" aria-label={tr.dashboard.criticalAlertsTitle}>
          <div className="flex items-center justify-between border-b border-line bg-elevated/50 px-5 py-4">
            <div>
              <h2 className="panel-title flex items-center gap-2">
                <Siren className="h-4 w-4 text-coraltext" aria-hidden />
                {tr.dashboard.criticalAlertsTitle}
              </h2>
              <div className="mt-0.5 text-[12px] text-slate">{tr.dashboard.tiles.criticalHint}</div>
            </div>
            <Link href="/incidents?severity=critical" className="text-[12px] font-semibold text-cobalttext hover:underline">
              {tr.common.viewAll}
            </Link>
          </div>
          {d.criticalFeed.length === 0 ? (
            <EmptyState title={tr.dashboard.charts.noIncidentsPeriod} />
          ) : (
            <ul>
              {d.criticalFeed.map((c) => (
                <li
                  key={c.id}
                  className="border-t border-line/70 px-5 py-3.5 transition-colors first:border-t-0 hover:bg-elevated/35"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <PriorityBadge locale={locale} priority={c.priority} overridden={c.priority_overridden} />
                      <span className="text-[12px] font-bold text-ink">{c.store_code}</span>
                      <span className="text-[11.5px] text-slate">· {tr.regions[c.region] ?? c.region}</span>
                    </div>
                    <StatusPill locale={locale} status={c.status} />
                  </div>
                  <Link
                    href={`/incidents/${c.id}`}
                    className="mt-1.5 block text-[13.5px] font-bold text-ink hover:text-cobalttext hover:underline"
                  >
                    <LocValue kind="title" value={c.title} category={c.category} initialLocale={locale} />
                  </Link>
                  <div className="mt-1 flex items-center justify-between text-[11.5px] text-slate">
                    <span>
                      {c.observed_count} {tr.common.reportsUnit} · {nm(c.assigned_to) ?? <b className="text-ambertext">{tr.common.unassigned}</b>}
                    </span>
                    <span className="font-mono text-[11px]">{fmtDateTime(c.last_observed_at, locale)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel reveal min-w-0 overflow-hidden" aria-label={tr.dashboard.recentActivityTitle}>
          <div className="flex items-center justify-between border-b border-line bg-elevated/50 px-5 py-4">
            <div>
              <h2 className="panel-title">{tr.dashboard.recentActivityTitle}</h2>
              <div className="mt-0.5 text-[12px] text-slate">{tr.navLabels['/notifications']}</div>
            </div>
            <Link href="/notifications" className="text-[12px] font-semibold text-cobalttext hover:underline">
              {tr.dashboard.fullAuditLog}
            </Link>
          </div>
          {ev.error ? (
            <div className="p-4">
              <ErrorPanel locale={locale} message={ev.error.message} />
            </div>
          ) : (ev.data ?? []).length === 0 ? (
            <EmptyState title={tr.common.none} />
          ) : (
            <ul>
              {((ev.data ?? []) as any[]).map((e) => (
                <li
                  key={e.id}
                  className="flex flex-wrap items-baseline gap-x-2 border-t border-line/70 px-5 py-3 text-[12.5px] first:border-t-0 hover:bg-elevated/35"
                  data-testid="activity-row"
                >
                  <span className="font-mono text-[11px] font-semibold text-slate">{fmtDateTime(e.created_at, locale)}</span>
                  <span className="rounded bg-elevated px-1.5 py-0.5 text-[11px] font-semibold text-cobalttext">
                    {nm(e.actor_id) ?? tr.common.systemActor}
                  </span>
                  <Link href={`/incidents/${e.incident_id}`} className="font-semibold text-ink hover:text-cobalttext hover:underline">
                    <LocValue kind="action" value={e.description} initialLocale={locale} />
                  </Link>
                  <span className="text-slate">
                    · <LocValue kind="title" value={e.incidents?.title} initialLocale={locale} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {/* Live Customer Portal & QR Feedback */}
      <section className="panel reveal mt-5 overflow-hidden" aria-label={tr.dashboard.liveCustomerReportsTitle} data-testid="live-portal-feedback-panel">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-elevated/50 px-5 py-4">
          <div>
            <h2 className="panel-title flex items-center gap-2">
              <MessageSquareText className="h-4 w-4 text-cobalttext" aria-hidden />
              {tr.dashboard.liveCustomerReportsTitle}
            </h2>
            <div className="mt-0.5 text-[12px] text-slate">{tr.portal.heroSub}</div>
          </div>
          <Link href="/ingestion" className="text-[12px] font-semibold text-cobalttext hover:underline">
            {tr.dashboard.ingestionLogLink}
          </Link>
        </div>
        {livePortalFeedback.length === 0 ? (
          <EmptyState title={tr.portal.noSubmissionsYet} />
        ) : (
          <ul>
            {livePortalFeedback.map((fbItem) => {
              const st = Array.isArray(fbItem.stores) ? fbItem.stores[0] : fbItem.stores;

              return (
                <li key={fbItem.id} className="border-t border-line/70 px-5 py-3 text-[12.5px] first:border-t-0 hover:bg-elevated/35">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-cobalt/15 px-2 py-0.5 text-[10.5px] font-bold uppercase text-cobalttext">
                        {fbItem.data_source === 'qr' ? tr.dashboard.qrScanBadge : tr.dashboard.customerPortalBadge}
                      </span>
                      <span className="font-bold text-ink">{st?.store_code ?? tr.common.storeLabel}</span>
                      {st?.store_name && (
                        <span className="text-slate">
                          · <LocValue kind="store" value={st.store_name} initialLocale={locale} />
                        </span>
                      )}
                      <span className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10.5px] font-semibold text-slate">
                        {getCategoryLabel(fbItem.category, locale)} ·{' '}
                        {tr.enums.severity[fbItem.severity as keyof typeof tr.enums.severity] ?? fbItem.severity}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate">{fmtDateTime(fbItem.timestamp, locale)}</span>
                  </div>
                  <p className="mt-1 text-ink/95">{fbItem.original_text}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
