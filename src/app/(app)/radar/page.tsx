import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import { loadOpenActions, overdueByIncident } from '@/lib/queue';
import { computeRadar, HEALTH_RULE, type Band } from '@/lib/radar';
import { parseFilters, ACTIVE_STATUSES } from '@/lib/filters';
import { currentUser, validateRequestedScope } from '@/lib/permissions';
import { PageHeader, SeverityBadge, EmptyState, ErrorPanel } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import { tpl } from '@/lib/i18n-core';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { RadarWorkspaceLazy } from '@/components/RadarWorkspaceLazy';
import { RadarClosedLoopSection } from '@/components/ClosedLoopPanels';
import { loadCrossStoreAdvisories, loadOperationalRiskWatch } from '@/lib/closed-loop/repo';
import { getCategoryLabel } from '@/lib/category-labels';
import { qs } from '@/lib/qs';
import { Search, Store, AlertTriangle, Award, Activity } from 'lucide-react';

export const dynamic = 'force-dynamic';
const TONE: Record<Band, { ring: string; chip: string; label: string }> = {
  healthy: { ring: '#A8E0CF', chip: 'bg-mint/15 text-teal border border-mint/40', label: 'Completed / Healthy' },
  watch: { ring: '#D99A45', chip: 'bg-amber/15 text-ambertext border border-amber/40', label: 'Watch' },
  risk: { ring: '#D76558', chip: 'bg-coral/15 text-coraltext border border-coral/40', label: 'At risk' },
};

function Ring({ score, band }: { score: number; band: Band }) {
  const r = 22,
    c = 2 * Math.PI * r;
  return (
    <svg width="60" height="60" viewBox="0 0 60 60" role="img" aria-label={`Health ${score} of 100`} className="shrink-0">
      <circle cx="30" cy="30" r={r} fill="none" stroke="currentColor" strokeOpacity="0.14" strokeWidth="6" />
      <circle
        cx="30"
        cy="30"
        r={r}
        fill="none"
        stroke={TONE[band].ring}
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={`${(score / 100) * c} ${c}`}
        transform="rotate(-90 30 30)"
      />
      <text x="30" y="34" textAnchor="middle" className="fill-ink" style={{ font: '700 14px Manrope Variable, sans-serif' }}>
        {score}
      </text>
    </svg>
  );
}

export default async function Radar(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [sp, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const f = parseFilters(sp);
  const q = (sp.q ?? '').trim().toLowerCase().slice(0, 40);
  const focus = sp.focus;
  const bandSel = (['risk', 'watch', 'healthy'] as string[]).includes(sp.band ?? '') ? (sp.band as Band) : undefined;

  let d;
  let inc: Awaited<ReturnType<typeof loadIncidents>> = [];
  let riskWatch: Awaited<ReturnType<typeof loadOperationalRiskWatch>>;
  let advisories: Awaited<ReturnType<typeof loadCrossStoreAdvisories>>;
  try {
    const sb = await serverClient();
    const today = new Date().toISOString().slice(0, 10);
    const [me, stores] = await Promise.all([currentUser(sb), loadStores(sb)]);
    const scopeCheck = validateRequestedScope(me, f.store, f.region, stores);
    if (!scopeCheck.ok) {
      return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
    }
    const [incidents, actions, rw, adv] = await Promise.all([
      loadIncidents(sb, { region: f.region, store: f.store }),
      loadOpenActions(sb),
      loadOperationalRiskWatch(sb, { region: f.region, storeCode: f.store }),
      loadCrossStoreAdvisories(sb),
    ]);
    inc = incidents;
    riskWatch = rw;
    advisories = adv;
    d = computeRadar(
      stores.filter((s) => (!f.region || s.region === f.region) && (!f.store || s.store_code === f.store)),
      incidents,
      overdueByIncident(actions, today),
    );
  } catch (e) {
    return (
      <>
        <PageHeader eyebrow={tr.navSections['4. Insights']} title={tr.pages.radarTitle} />
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }

  const keep = { region: f.region, range: f.range };
  const link = (patch: Record<string, string | undefined>) =>
    `/radar${qs(keep, { q: q || undefined, band: bandSel, focus, ...patch })}`;
  const rows = d.rows.filter(
    (r) => (!q || `${r.store_name} ${r.store_code} ${r.region}`.toLowerCase().includes(q)) && (!bandSel || r.band === bandSel),
  );
  const activeIncidents = inc.filter((i) => ACTIVE_STATUSES.includes(i.status));
  const categoryLabels = Object.fromEntries(activeIncidents.map((i) => [i.category, getCategoryLabel(i.category, locale)]));
  const bestStore = [...d.rows].sort((a, b) => b.score - a.score || a.active - b.active)[0];
  const withIssues = d.rows.filter((r) => r.active > 0).length;

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['4. Insights']}
        title={tr.pages.radarTitle}
        description={tr.pages.radarSub}
        locale={locale}
        helpTip={HEALTH_RULE}
      >
        <div className="flex flex-wrap gap-2 text-[12px]" role="group" aria-label={tr.common.filtersAria}>
          <Link
            href={link({ band: undefined })}
            aria-current={!bandSel ? 'true' : undefined}
            className={`chip ${!bandSel ? '!border-cobalt !bg-cobalt !text-white' : ''}`}
          >
            {tr.common.all} {d.rows.length}
          </Link>
          {(['risk', 'watch', 'healthy'] as Band[]).map((b) => (
            <Link
              key={b}
              href={link({ band: bandSel === b ? undefined : b })}
              aria-current={bandSel === b ? 'true' : undefined}
              className={`chip ${TONE[b].chip} ${bandSel === b ? 'ring-2 ring-cobalt/60' : ''}`}
            >
              {d.counts[b]} {tr.bands[b]}
            </Link>
          ))}
        </div>
      </PageHeader>

      <WorkflowJourneyStrip
        current="insights"
        filter={{ region: f.region, range: f.range }}
        counts={{
          insights: `${d.counts.risk} ${tr.bands.risk} · ${d.counts.healthy} ${tr.bands.healthy}`,
        }}
      />

      <NextStepBanner
        className="mb-5"
        recommendation={
          d.counts.risk > 0 && d.rows[0]?.top
            ? {
                eyebrow: tr.pages.recommendedNext,
                title: `${d.rows[0].store_code} (${d.rows[0].store_name}) · ${d.rows[0].score}/100`,
                detail: `${d.counts.risk} ${tr.bands.risk} · ${tr.radar.requiringAttention}`,
                tone: 'critical',
                primary: { label: tr.incidents.detail.whatHappened, href: `/incidents/${d.rows[0].top.id}` },
                secondary: [
                  { label: tr.radar.viewAllStoreIncidents, href: `/incidents?store=${encodeURIComponent(d.rows[0].store_code)}` },
                  { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                ],
              }
            : {
                eyebrow: tr.pages.recommendedNext,
                title: `${d.counts.healthy}/${d.rows.length} ${tr.bands.healthy}`,
                detail: tr.pages.briefSub,
                tone: 'ok',
                primary: { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                secondary: [
                  { label: tr.navLabels['/resolve'], href: `/resolve${qs(keep)}` },
                  { label: tr.navLabels['/ingestion'], href: '/ingestion' },
                ],
              }
        }
      />

      {/* Executive Summary Cards */}
      <section className="reveal mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={tr.radar.monitoredStores}>
        <div className="panel border-t-2 border-t-cobalt p-4">
          <div className="flex items-center justify-between">
            <span className="eyebrow">{tr.radar.monitoredStores}</span>
            <Store className="h-4 w-4 text-cobalttext" aria-hidden />
          </div>
          <div className="stat mt-2 text-cobalttext">{d.rows.length}</div>
          <div className="mt-1 text-[11.5px] text-slate">{d.regions.length} {tr.common.regionLabel}</div>
        </div>
        <div className="panel border-t-2 border-t-coral p-4">
          <div className="flex items-center justify-between">
            <span className="eyebrow">{tr.radar.requiringAttention}</span>
            <AlertTriangle className="h-4 w-4 text-coraltext" aria-hidden />
          </div>
          <div className={`stat mt-2 ${d.counts.risk + d.counts.watch > 0 ? 'text-coraltext' : 'text-teal'}`}>
            {d.counts.risk + d.counts.watch}
          </div>
          <div className="mt-1 text-[11.5px] text-slate">
            {d.counts.risk} {tr.bands.risk} · {d.counts.watch} {tr.bands.watch}
          </div>
        </div>
        <div className="panel border-t-2 border-t-mint p-4">
          <div className="flex items-center justify-between">
            <span className="eyebrow">{tr.radar.topHealthScore}</span>
            <Award className="h-4 w-4 text-teal" aria-hidden />
          </div>
          <div className="stat mt-2 text-teal">{bestStore ? bestStore.score : '—'}</div>
          <div className="mt-1 truncate text-[11.5px] text-slate">
            {bestStore ? `${bestStore.store_code} · ${bestStore.store_name.replace('Demo Mart ', '')}` : tr.common.none}
          </div>
        </div>
        <div className="panel border-t-2 border-t-violetaccent p-4">
          <div className="flex items-center justify-between">
            <span className="eyebrow">{tr.radar.storesWithIssues}</span>
            <Activity className="h-4 w-4 text-violettext" aria-hidden />
          </div>
          <div className="stat mt-2 text-violettext">{withIssues}</div>
          <div className="mt-1 text-[11.5px] text-slate">
            {activeIncidents.length} {tr.common.incidentsUnit}
          </div>
        </div>
      </section>

      {/* Interactive Store Network Radar & Inspector */}
      <RadarWorkspaceLazy
        allStores={d.rows}
        regions={d.regions}
        activeIncidents={activeIncidents}
        categoryLabels={categoryLabels}
        initialFocus={focus}
        clearHref={link({ focus: undefined })}
      />

      <RadarClosedLoopSection riskWatch={riskWatch} advisories={advisories} locale={locale} />

      {/* Search & Regional Comparison */}
      <form action="/radar" method="get" role="search" className="mb-5 flex flex-wrap gap-2">
        {f.region && <input type="hidden" name="region" value={f.region} />}
        {bandSel && <input type="hidden" name="band" value={bandSel} />}
        <label className="sr-only" htmlFor="radar-q">
          {tr.common.search}
        </label>
        <input
          id="radar-q"
          name="q"
          defaultValue={sp.q}
          placeholder={tr.radar.searchPlaceholder}
          className="field w-full max-w-sm"
        />
        <button className="btn">
          <Search className="h-4 w-4" aria-hidden />
          {tr.common.search}
        </button>
        {(q || bandSel) && (
          <Link href={link({ q: undefined, band: undefined })} className="btn-ghost">
            {tr.common.clear}
          </Link>
        )}
      </form>

      <section aria-label={tr.common.regionLabel} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {d.regions.map((r) => (
          <Link key={r.region} href={`/radar?region=${encodeURIComponent(r.region)}`} className="panel p-4">
            <div className="flex items-center justify-between">
              <div className="eyebrow text-cobalttext">{tr.regions[r.region] ?? r.region}</div>
              {r.atRisk > 0 && (
                <span className="rounded-full border border-coral/40 bg-coral/15 px-2 py-0.5 text-[10.5px] font-bold uppercase text-coraltext">
                  {r.atRisk} {tr.bands.risk}
                </span>
              )}
            </div>
            <div className="stat mt-2">{r.avg}</div>
            <div className="mt-1 text-[12px] text-slate">
              {tpl(tr.radar.avgHealthSub, { score: r.avg, count: r.stores })}
            </div>
          </Link>
        ))}
      </section>

      <section aria-label={tr.radar.allStoresTitle} className="mt-6">
        <h2 className="panel-title mb-3">{tr.radar.allStoresTitle}</h2>
        {rows.length === 0 ? (
          <div className="panel">
            <EmptyState title={tr.radar.noStoresMatch} />
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
            {rows.map((s, n) => (
              <article
                key={s.store_code}
                className={`panel reveal min-w-0 p-4 ${s.store_code === focus ? 'ring-2 ring-cobalt' : ''}`}
                style={{ ['--i' as string]: Math.min(n, 10) }}
                data-testid="radar-store"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Ring score={s.score} band={s.band} />
                  <div className="min-w-0">
                    <Link
                      href={link({ focus: s.store_code })}
                      scroll={false}
                      className="block truncate text-[14.5px] font-bold text-ink hover:text-cobalttext hover:underline"
                      aria-label={s.store_name}
                    >
                      {s.store_name}
                    </Link>
                    <div className="text-[12px] text-slate">
                      {s.store_code} · {tr.regions[s.region] ?? s.region}
                    </div>
                    <span className={`chip mt-1 !py-0.5 text-[10.5px] ${TONE[s.band].chip}`}>{tr.bands[s.band]}</span>
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-4 gap-2 text-center text-[11px] text-slate">
                  {[
                    [tr.common.active, s.active],
                    [tr.enums.severity.critical, s.critical],
                    [tr.common.signalsUnit, s.signals],
                    [tr.common.overdue, s.overdue],
                  ].map(([k, v]) => (
                    <div key={k as string} className="rounded-lg border border-line bg-elevated/55 py-1.5">
                      <dd className="text-[15px] font-bold tabular-nums text-ink">{v}</dd>
                      <dt>{k}</dt>
                    </div>
                  ))}
                </dl>
                {s.top ? (
                  <Link
                    href={`/incidents/${s.top.id}`}
                    className="mt-3 flex min-w-0 items-center gap-2 text-[12.5px] font-semibold text-ink hover:text-cobalttext hover:underline"
                  >
                    <SeverityBadge locale={locale} severity={s.top.severity} />
                    <span className="truncate">{s.top.title}</span>
                  </Link>
                ) : (
                  <div className="mt-3 text-[12px] text-slate">{tr.radar.noActiveAtStore}</div>
                )}
                <div className="mt-3 flex flex-wrap gap-2 border-t border-line/60 pt-2.5 text-[11.5px] font-semibold">
                  <Link href={`/incidents?store=${encodeURIComponent(s.store_code)}`} className="text-cobalttext hover:underline">
                    {tr.radar.viewIncidents}
                  </Link>
                  <span className="text-line">·</span>
                  <Link href={`/signals?store=${encodeURIComponent(s.store_code)}`} className="text-slate hover:text-cobalttext hover:underline">
                    {tr.navLabels['/signals']}
                  </Link>
                </div>
              </article>
            ))}
          </div>
        )}
        <p className="mt-4 text-[12px] text-slate">{HEALTH_RULE}</p>
      </section>
    </>
  );
}
