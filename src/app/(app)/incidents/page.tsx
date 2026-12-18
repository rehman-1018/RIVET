import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores, type IncidentRow } from '@/lib/dashboard';
import { parseFilters, ACTIVE_STATUSES } from '@/lib/filters';
import { CATEGORIES } from '@/engine';
import { paginate, applyIncidentFilters } from '@/lib/signals';
import { getCategoryLabel } from '@/lib/category-labels';
import { currentUser, validateRequestedScope } from '@/lib/permissions';
import { qs } from '@/lib/qs';
import { PageHeader, SeverityBadge, PriorityBadge, StatusPill, VerificationPill, EmptyState, ErrorPanel, fmtDateTime } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import { localizeIncidentTitle, localizeStoreName } from '@/lib/i18n/localize-data';
import { LocValue } from '@/components/Loc';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { ListFilters } from '@/components/ListFilters';
import { Pager } from '@/components/Pager';
import { PhotoIssueButton } from '@/components/PhotoIssueButton';

export const dynamic = 'force-dynamic';

export default async function Incidents(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [searchParams, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const f = parseFilters(searchParams, CATEGORIES);
  let all: IncidentRow[];
  let team: { id: string; name: string; role: string }[] = [];
  try {
    const sb = await serverClient();
    const [me, authStores] = await Promise.all([currentUser(sb), loadStores(sb).catch(() => [])]);
    const scopeCheck = validateRequestedScope(me, f.store, f.region, authStores);
    if (!scopeCheck.ok) {
      return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
    }
    const [incidents, people] = await Promise.all([
      loadIncidents(sb, f),
      sb.rpc('list_assignable_users'),
    ]);
    all = applyIncidentFilters(incidents, f);
    team = (people.data ?? []) as { id: string; name: string; role: string }[];
  } catch (e) {
    return (
      <>
        <PageHeader eyebrow={tr.navSections['2. Issues & Detection']} title={tr.pages.incidentsTitle} />
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }
  const ownerName = (id: string | null) => (id ? team.find((p) => p.id === id)?.name ?? tr.common.assigned : null);
  const { rows, pages } = paginate(all, f.page);
  const critCount = all.filter((r) => r.severity === 'critical').length;
  const sigCount = all.filter((r) => r.is_signal).length;
  const activeCount = all.filter((r) => ACTIVE_STATUSES.includes(r.status)).length;

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['2. Issues & Detection']}
        title={tr.pages.incidentsTitle}
        description={tr.pages.incidentsSub}
        locale={locale}
        helpTip={tr.pages.incidentsSub}
      >
        <div className="flex flex-wrap items-center gap-2">
          <PhotoIssueButton />
          <div className="rounded-full border border-line bg-elevated/70 px-3 py-1 text-[12px] font-semibold text-slate">
            {all.length} {tr.incidents.matchingSuffix}
          </div>
        </div>
      </PageHeader>

      <WorkflowJourneyStrip
        current="issues"
        filter={{ region: f.region, store: f.store, range: f.range }}
        counts={{
          issues: `${all.length} ${tr.common.incidentsUnit}`,
          actions: `${activeCount} ${tr.common.active}`,
        }}
      />

      {rows[0] && (
        <NextStepBanner
          className="mb-5"
          recommendation={{
            eyebrow: tr.pages.recommendedNext,
            title: localizeIncidentTitle(rows[0].title, locale, rows[0].category),
            detail: `${rows[0].store_code} (${localizeStoreName(rows[0].store_name, locale)}) · ${rows[0].observed_count} ${tr.common.reportsUnit} · ${ownerName(rows[0].assigned_to) ? `${tr.common.ownerLabel}: ${ownerName(rows[0].assigned_to)}` : tr.common.unassigned}.`,
            tone: rows[0].severity === 'critical' ? 'critical' : 'warn',
            primary: { label: tr.common.investigate, href: `/incidents/${rows[0].id}` },
            secondary: [
              { label: tr.navLabels['/resolve'], href: `/resolve${qs(f)}` },
              { label: tr.navLabels['/signals'], href: `/signals${qs(f)}` },
            ],
          }}
        />
      )}

      <section className="reveal mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={tr.incidents.summaryMatching}>
        <div className="panel border-t-2 border-t-cobalt p-4">
          <div className="eyebrow">{tr.incidents.summaryMatching}</div>
          <div className="stat mt-2 text-cobalttext">{all.length}</div>
        </div>
        <div className="panel border-t-2 border-t-coral p-4">
          <div className="eyebrow">{tr.incidents.summaryCritical}</div>
          <div className={`stat mt-2 ${critCount ? 'text-coraltext' : ''}`}>{critCount}</div>
        </div>
        <div className="panel border-t-2 border-t-violetaccent p-4">
          <div className="eyebrow">{tr.incidents.summarySignalBacked}</div>
          <div className="stat mt-2 text-violettext">{sigCount}</div>
        </div>
        <div className="panel border-t-2 border-t-indigoaccent p-4">
          <div className="eyebrow">{tr.incidents.summaryActive}</div>
          <div className="stat mt-2 text-ink">{activeCount}</div>
        </div>
      </section>

      <div className="panel mb-5 p-4 pb-1">
        <ListFilters f={f} action="/incidents" locale={locale} />
      </div>

      <div className="panel overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState title={tr.dashboard.charts.noIncidentsPeriod} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px]">
              <thead>
                <tr>
                  {[
                    tr.incidents.cols.incident,
                    tr.incidents.cols.store,
                    tr.incidents.cols.severity,
                    tr.incidents.cols.priority,
                    tr.incidents.cols.reports,
                    tr.incidents.cols.firstReport,
                    tr.incidents.cols.owner,
                    tr.incidents.cols.status,
                  ].map((h) => (
                    <th key={h} className="th">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const owner = ownerName(r.assigned_to);
                  return (
                    <tr key={r.id}>
                      <td className="td">
                        <Link className="font-bold text-ink hover:text-cobalttext hover:underline" href={`/incidents/${r.id}`}>
                          <LocValue kind="title" value={r.title} category={r.category} initialLocale={locale} />
                        </Link>
                        {r.is_signal && (
                          <span className="ml-2 rounded-full border border-violetaccent/40 bg-violetaccent/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violettext">
                            {tr.incidents.signalBadge}
                          </span>
                        )}
                        <div className="mt-0.5 text-[12px] text-slate">
                          <LocValue kind="category" value={r.category} initialLocale={locale} /> ·{' '}
                          <LocValue kind="dept" value={r.department} initialLocale={locale} />
                        </div>
                      </td>
                      <td className="td">
                        <div className="font-semibold text-ink">{r.store_code}</div>
                        <div className="text-[11.5px] text-slate">
                          <LocValue kind="region" value={r.region} initialLocale={locale} />
                        </div>
                      </td>
                      <td className="td">
                        <SeverityBadge locale={locale} severity={r.severity} />
                      </td>
                      <td className="td">
                        <div className="flex items-center gap-1.5">
                          <PriorityBadge locale={locale} priority={r.priority} overridden={r.priority_overridden} />
                          <span className="text-[11.5px] tabular-nums text-slate">({r.priority_score})</span>
                        </div>
                      </td>
                      <td className="td">
                        <div className="font-semibold tabular-nums">{r.observed_count}</div>
                        <div className="text-[11.5px] text-slate">{Math.round(r.corroboration_score * 100)}{tr.incidents.corrobSuffix}</div>
                      </td>
                      <td className="td whitespace-nowrap font-mono text-[12px] text-slate">
                        {fmtDateTime(r.first_detected_at, locale)}
                      </td>
                      <td className="td text-[12.5px]">
                        {owner ? (
                          <span className="font-semibold text-ink">{owner}</span>
                        ) : (
                          <span className="text-ambertext">{tr.common.unassigned}</span>
                        )}
                      </td>
                      <td className="td">
                        <div className="flex flex-col items-start gap-1">
                          <StatusPill locale={locale} status={r.status} />
                          {owner && r.status === 'new' && (
                            <span className="inline-flex items-center rounded-full border border-cobalt/35 bg-cobalt/10 px-2 py-0.5 text-[10.5px] font-semibold text-cobalttext">
                              {tr.common.assigned}
                            </span>
                          )}
                          <VerificationPill locale={locale} status={r.verification_status} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager locale={locale} page={f.page} pages={pages} href={(p) => `/incidents${qs(f, { page: String(p) })}`} />
      </div>
    </>
  );
}
