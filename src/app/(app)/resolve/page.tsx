import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import { parseFilters, rangeBounds, STATUSES } from '@/lib/filters';
import { CATEGORIES } from '@/engine';
import { paginate } from '@/lib/signals';
import { getCategoryLabel } from '@/lib/category-labels';
import {
  buildQueue,
  boardColumns,
  BOARD_COLUMNS,
  loadOpenActions,
  overdueByIncident,
  parseView,
  VIEWS,
  QUEUE_SORTS,
  type QueueSort,
} from '@/lib/queue';
import { currentUser, can, validateRequestedScope } from '@/lib/permissions';
import { qs } from '@/lib/qs';
import { PageHeader, SeverityBadge, PriorityBadge, StatusPill, EmptyState, ErrorPanel, fmtDateTime } from '@/components/ui';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { getServerTranslations } from '@/lib/i18n-server';
import { LocValue } from '@/components/Loc';
import { tpl } from '@/lib/i18n-core';
import { WorkflowJourneyStrip, NextStepBanner, type NextStepRecommendation } from '@/components/WorkflowGuide';
import { ListFilters } from '@/components/ListFilters';
import { Pager } from '@/components/Pager';
import { ActionForm } from '@/components/ActionForm';
import { statusAction, assignAction } from '@/app/ops-actions';
import { LayoutGrid, Table2, UserRound, AlarmClock, ShieldCheck } from 'lucide-react';

export const dynamic = 'force-dynamic';

const COL_ACCENT: Record<string, string> = {
  new: 'border-t-cobalt',
  acknowledged: 'border-t-indigoaccent',
  investigating: 'border-t-amber',
  escalated: 'border-t-coral',
  resolved: 'border-t-mint',
};

export default async function Resolve(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [searchParams, { locale, t: tr }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const f = parseFilters(searchParams, CATEGORIES);
  const view = parseView(searchParams.view);
  const sort = (QUEUE_SORTS.some((s) => s.value === searchParams.sort) ? searchParams.sort : 'priority') as QueueSort;
  const unassigned = searchParams.unassigned === '1';
  const layout = searchParams.layout === 'table' ? 'table' : 'board';
  const mine = searchParams.mine === '1';
  const sb = await serverClient();
  const today = new Date().toISOString().slice(0, 10);

  let data;
  try {
    const [me, authStores] = await Promise.all([currentUser(sb), loadStores(sb).catch(() => [])]);
    const scopeCheck = validateRequestedScope(me, f.store, f.region, authStores);
    if (!scopeCheck.ok) {
      return <AccessDeniedPanel locale={locale} deniedTarget={scopeCheck.deniedTarget} reason={scopeCheck.reason} />;
    }
    const [incidents, actions, people] = await Promise.all([
      loadIncidents(sb, { region: f.region, store: f.store }),
      loadOpenActions(sb),
      sb.rpc('list_assignable_users'),
    ]);
    const overdue = overdueByIncident(actions, today);
    data = {
      overdue,
      all: incidents,
      meId: me?.id,
      q: buildQueue(incidents, overdue, f, view, sort, unassigned, rangeBounds(f.range)),
      people: (people.data ?? []) as { id: string; name: string; role: string }[],
      canOperate: can(me?.role, 'operate'),
      canManage: can(me?.role, 'manage'),
    };
  } catch (e) {
    return (
      <>
        <PageHeader eyebrow={tr.navSections['3. Actions']} title={tr.pages.resolveTitle} />
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }

  const { overdue, q, people, canOperate, canManage, all, meId } = data;
  const board = boardColumns(all, f, { unassignedOnly: unassigned, mineId: mine ? meId : undefined });
  const overdueTotal = [...overdue.values()].reduce((a, b) => a + b, 0);
  const tiles: [string, number, string, string][] = [
    [tr.resolve.summaryOpen, q.tabs.open, 'text-cobalttext', 'border-t-cobalt'],
    [tr.resolve.summaryInProgress, q.tabs.investigating, 'text-violettext', 'border-t-violetaccent'],
    [tr.resolve.summaryActionReq, q.tabs.action, q.tabs.action ? 'text-ambertext' : '', 'border-t-amber'],
    [tr.resolve.summaryOverdue, overdueTotal, overdueTotal ? 'text-coraltext' : '', 'border-t-coral'],
  ];
  const boardLabels: Record<string, string> = {
    new: tr.enums.status.new,
    acknowledged: tr.enums.status.acknowledged,
    investigating: tr.enums.status.investigating,
    escalated: tr.enums.status.escalated,
    resolved: tr.enums.status.resolved,
  };
  const viewLabels: Record<string, string> = {
    action: tr.resolve.summaryActionReq,
    all: tr.common.all,
    resolved: tr.enums.status.resolved,
  };
  const localizedSorts = QUEUE_SORTS.map((s) => ({
    value: s.value,
    label:
      s.value === 'priority'
        ? tr.incidents.cols.priority
        : s.value === 'due'
          ? tr.dashboard.targetDue
          : s.value === 'count'
            ? tr.incidents.cols.reports
            : s.value === 'recent'
              ? tr.incidents.detail.factLastReport
              : s.label,
  }));
  const keep = { ...f, status: 'active' as const };
  const L = (patch: Record<string, string | undefined>) =>
    `/resolve${qs(keep, {
      view,
      sort,
      unassigned: unassigned ? '1' : undefined,
      mine: mine ? '1' : undefined,
      layout,
      ...patch,
    })}`;
  const { rows, pages } = paginate(mine ? q.rows.filter((r) => r.assigned_to === meId) : q.rows, f.page);
  const tab = (v: string) =>
    `/resolve${qs(keep, { view: v, page: undefined, layout, unassigned: unassigned ? '1' : undefined })}`;
  const nm = (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? tr.common.assigned : null);
  const sel = 'field !min-h-[34px] !py-1 !text-[12px]';
  const awaitingVerifyRows = all.filter((r) => r.verification_status === 'awaiting_verification');
  const awaitingVerifyCount = awaitingVerifyRows.length;
  const resolveNextStep: NextStepRecommendation =
    awaitingVerifyRows[0] && view !== 'resolved'
      ? {
          eyebrow: tr.pages.recommendedNext,
          title: `${getCategoryLabel(awaitingVerifyRows[0].category, locale)} (${awaitingVerifyRows[0].store_code})`,
          detail: `${awaitingVerifyCount} · ${tr.incidents.workflow.awaitingMgrVerify}`,
          tone: 'info',
          primary: { label: tr.incidents.workflow.verifyResolve, href: `/incidents/${awaitingVerifyRows[0].id}#resolution` },
          secondary: [
            { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
            { label: tr.navLabels['/radar'], href: `/radar${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
          ],
        }
      : view === 'resolved'
        ? {
            eyebrow: tr.pages.recommendedNext,
            title: `${q.tabs.resolved} ${tr.enums.status.resolved}`,
            detail: tr.pages.briefSub,
            tone: 'ok',
            primary: { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
            secondary: [
              { label: tr.brief.exportCsv, href: '/brief/export' },
              { label: tr.navLabels['/ingestion'], href: '/ingestion' },
            ],
          }
        : overdueTotal > 0 && q.rows[0]
          ? {
              eyebrow: tr.pages.recommendedNext,
              title: `${overdueTotal} ${tr.common.overdueUnit}`,
              detail: tr.dashboard.tiles.overdueHint,
              tone: 'critical',
              primary: { label: tr.incidents.detail.actionsTitle, href: `/incidents/${q.rows[0].id}#actions` },
              secondary: [
                { label: tr.resolve.summaryActionReq, href: tab('action') },
                { label: tr.navLabels['/incidents'], href: `/incidents${qs(f)}` },
              ],
            }
          : q.rows[0]
            ? {
                eyebrow: tr.pages.recommendedNext,
                title: `${getCategoryLabel(q.rows[0].category, locale)} (${q.rows[0].store_code})`,
                detail: tr.pages.resolveSub,
                tone: 'info',
                primary: { label: tr.incidents.detail.actionsTitle, href: `/incidents/${q.rows[0].id}#actions` },
                secondary: [
                  { label: tr.incidents.workflow.uploadEvidence, href: `/incidents/${q.rows[0].id}#resolution` },
                  { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                ],
              }
            : {
                eyebrow: tr.pages.recommendedNext,
                title: tr.resolve.nothingHere,
                detail: tr.pages.briefSub,
                tone: 'ok',
                primary: { label: tr.navLabels['/brief'], href: `/brief${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                secondary: [
                  { label: tr.navLabels['/radar'], href: `/radar${f.region ? `?region=${encodeURIComponent(f.region)}` : ''}` },
                  { label: tr.navLabels['/ingestion'], href: '/ingestion' },
                ],
              };

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['3. Actions']}
        title={tr.pages.resolveTitle}
        description={tr.pages.resolveSub}
        locale={locale}
        helpTip={tr.pages.resolveSub}
      >
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tr.resolve.boardView}>
          {canManage && (
            <Link href="/workload" className="btn-ghost border-cobalt/40 text-cobalttext hover:bg-cobalt/10">
              {tr.resolve.aiWorkloadBtn}
            </Link>
          )}
          <Link href={L({ layout: 'board' })} aria-current={layout === 'board' ? 'true' : undefined} className={layout === 'board' ? 'btn' : 'btn-ghost'}>
            <LayoutGrid className="h-4 w-4" aria-hidden />
            {tr.resolve.boardView}
          </Link>
          <Link href={L({ layout: 'table' })} aria-current={layout === 'table' ? 'true' : undefined} className={layout === 'table' ? 'btn' : 'btn-ghost'}>
            <Table2 className="h-4 w-4" aria-hidden />
            {tr.resolve.tableView}
          </Link>
        </div>
      </PageHeader>

      <WorkflowJourneyStrip
        current={awaitingVerifyCount > 0 ? 'resolution' : view === 'resolved' ? 'insights' : 'actions'}
        filter={{ region: f.region, store: f.store, range: f.range }}
        counts={{
          actions: overdueTotal > 0 ? `${overdueTotal} ${tr.common.overdue}` : `${q.tabs.action} ${tr.common.pending}`,
          resolution: `${awaitingVerifyCount} ${tr.workflow.stages.resolution.label}`,
          insights: `${q.tabs.resolved} ${tr.enums.status.resolved}`,
        }}
      />

      <NextStepBanner className="mb-5" recommendation={resolveNextStep} />

      <section className="reveal mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={tr.resolve.summaryOpen}>
        {tiles.map(([k, v, t, border]) => (
          <div key={k} className={`panel border-t-2 ${border} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className={`stat mt-2 ${t}`}>{v}</div>
          </div>
        ))}
      </section>

      {layout === 'table' && (
        <>
          <nav aria-label={tr.resolve.tableView} className="mb-3 flex flex-wrap overflow-hidden rounded-card border border-line bg-surface">
            {VIEWS.map((v) => (
              <Link
                key={v}
                href={tab(v)}
                aria-current={v === view ? 'page' : undefined}
                className={`border-r border-line px-4 py-2.5 text-[13px] font-semibold transition-colors last:border-r-0 ${
                  v === view ? 'bg-cobalt/15 text-ink shadow-[inset_0_-2px_0_rgb(var(--c-primary))]' : 'text-slate hover:bg-elevated/60 hover:text-ink'
                }`}
              >
                {viewLabels[v] ?? v}{' '}
                <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[11px] font-bold ${v === view ? 'bg-cobalt text-white' : 'bg-elevated text-slate'}`}>
                  {q.tabs[v]}
                </span>
              </Link>
            ))}
          </nav>
          {view === 'resolved' && <p className="mb-3 text-[12.5px] text-slate">{tr.resolve.dateScopeNote}</p>}
        </>
      )}

      <div className="panel mb-4 p-4">
        <ListFilters
          f={f}
          action="/resolve"
          hideStatus
          locale={locale}
          sorts={localizedSorts}
          sortValue={sort}
          hidden={{
            view,
            layout,
            ...(unassigned ? { unassigned: '1' } : {}),
            ...(mine ? { mine: '1' } : {}),
          }}
        />
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <Link className={`chip ${mine ? '!border-cobalt !bg-cobalt !text-white' : ''}`} href={L({ mine: mine ? undefined : '1' })}>
            <UserRound className="h-3.5 w-3.5" aria-hidden />
            {tr.resolve.myTasks}
          </Link>
          <Link
            className={`chip ${unassigned ? '!border-cobalt !bg-cobalt !text-white' : ''}`}
            href={L({ unassigned: unassigned ? undefined : '1' })}
          >
            {tr.resolve.unassignedOnly}
          </Link>
          {overdueTotal > 0 && (
            <span className="chip !border-coral/50 !bg-coral/15 text-coraltext">
              <AlarmClock className="h-3.5 w-3.5" aria-hidden />
              {overdueTotal} {tr.common.overdueUnit}
            </span>
          )}
        </div>
      </div>

      {layout === 'board' ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5" aria-label={tr.resolve.boardView}>
          {BOARD_COLUMNS.map((c) => {
            const col = board[c];
            const shown = c === 'resolved' ? col.slice(0, 8) : col.slice(0, 20);
            const colLabel = boardLabels[c] ?? c;
            return (
              <section
                key={c}
                className={`min-w-0 rounded-card border border-line border-t-2 ${COL_ACCENT[c]} bg-elevated/55 p-3`}
                aria-label={colLabel}
              >
                <h2 className="mb-3 flex items-center justify-between px-0.5 text-[11.5px] font-bold uppercase tracking-wider text-ink">
                  <span>{colLabel}</span>
                  <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] tabular-nums text-slate">
                    {col.length}
                  </span>
                </h2>
                <ul className="space-y-2.5">
                  {shown.map((r) => (
                    <li
                      key={r.id}
                      className="rounded-lg border border-line bg-surface p-3 text-[12.5px] shadow-card transition-all hover:border-cobalt/50 hover:shadow-lift"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <PriorityBadge locale={locale} priority={r.priority} overridden={r.priority_overridden} />
                        {(overdue.get(r.id) ?? 0) > 0 && (
                          <span className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-wider text-coraltext">
                            <AlarmClock className="h-3 w-3" aria-hidden />
                            {overdue.get(r.id)} {tr.common.overdue}
                          </span>
                        )}
                      </div>
                      <Link href={`/incidents/${r.id}`} className="mt-2 block text-[13.5px] font-bold leading-snug text-ink hover:text-cobalttext hover:underline">
                        {getCategoryLabel(r.category, locale)}
                      </Link>
                      <div className="mt-0.5 text-[11.5px] text-slate">
                        <LocValue kind="store" value={r.store_name} stripDemoPrefix initialLocale={locale} /> ·{' '}
                        <LocValue kind="dept" value={r.department} initialLocale={locale} />
                      </div>
                      {r.verification_status === 'awaiting_verification' && (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded bg-amber/15 px-1.5 py-0.5 text-[10.5px] font-bold text-ambertext">
                          <ShieldCheck className="h-3 w-3" aria-hidden />
                          {tr.resolve.pendingVerification}
                        </div>
                      )}
                      <div className="mt-2.5 flex items-center justify-between border-t border-line/60 pt-2 text-[11.5px] text-slate">
                        <span>{nm(r.assigned_to) ?? <b className="text-ambertext">{tr.common.unassigned}</b>}</span>
                        <span className="tabular-nums">
                          {r.observed_count} {tr.common.reportsUnit}
                        </span>
                      </div>
                      {canOperate && r.status !== 'resolved' && r.status !== 'dismissed' && (
                        <ActionForm
                          action={statusAction}
                          label={tr.resolve.moveLabel}
                          ghost
                          nextStep={{ label: tr.incidents.workflow.uploadEvidence, href: `/incidents/${r.id}#resolution` }}
                          className="mt-2.5 flex flex-col gap-1.5 [&>button]:w-full [&>button]:!py-1 [&>button]:!text-[12px]"
                        >
                          <input type="hidden" name="incidentId" value={r.id} />
                          <select name="status" aria-label={`${tr.common.statusLabel} · ${r.title}`} defaultValue={r.status} className={`${sel} w-full`}>
                            {STATUSES.filter((s) => s !== 'resolved' && (canManage || (s !== 'dismissed' && s !== 'new') || s === r.status)).map((s) => (
                              <option key={s} value={s}>{tr.enums.status[s as keyof typeof tr.enums.status] ?? s}</option>
                            ))}
                          </select>
                        </ActionForm>
                      )}
                    </li>
                  ))}
                  {col.length === 0 && (
                    <li className="rounded-lg border border-dashed border-line p-4 text-center text-[12px] text-slate">
                      {tr.resolve.nothingHere}
                    </li>
                  )}
                  {col.length > shown.length && (
                    <li className="px-1 text-[11.5px] text-slate">
                      {tpl(tr.resolve.switchTableHint, { count: col.length - shown.length })}
                    </li>
                  )}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="panel overflow-hidden">
          {rows.length === 0 ? (
            <EmptyState title={tr.resolve.nothingHere} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px]">
                <thead>
                  <tr>
                    {[
                      tr.incidents.cols.priority,
                      tr.incidents.cols.incident,
                      tr.incidents.cols.store,
                      tr.incidents.cols.reports,
                      tr.incidents.detail.factLastReport,
                      tr.incidents.cols.owner,
                      tr.incidents.cols.status,
                      ...(canOperate ? [tr.incidents.detail.updateStatus] : []),
                    ].map((h, k) => (
                      <th key={k} className="th">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="td">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <PriorityBadge locale={locale} priority={r.priority} overridden={r.priority_overridden} />
                          <SeverityBadge locale={locale} severity={r.severity} />
                        </div>
                      </td>
                      <td className="td max-w-[260px]">
                        <Link href={`/incidents/${r.id}`} className="font-bold text-ink hover:text-cobalttext hover:underline">
                          {getCategoryLabel(r.category, locale)}
                        </Link>
                        {r.is_signal && (
                          <span className="ml-2 text-[10px] font-bold uppercase tracking-wider text-violettext">{tr.incidents.signalBadge}</span>
                        )}
                        {(overdue.get(r.id) ?? 0) > 0 && (
                          <div className="mt-1 inline-block rounded border border-coral/50 bg-coral/15 px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-coraltext">
                            {overdue.get(r.id)} {tr.common.overdueUnit}
                          </div>
                        )}
                      </td>
                      <td className="td">
                        <div className="font-semibold text-ink">{r.store_code}</div>
                        <div className="text-[11.5px] text-slate">
                          {tr.regions[r.region] ?? r.region} · {tr.enums.department[r.department] ?? r.department}
                        </div>
                      </td>
                      <td className="td tabular-nums">{r.observed_count}</td>
                      <td className="td whitespace-nowrap font-mono text-[12px] text-slate">
                        {fmtDateTime(r.last_observed_at, locale)}
                      </td>
                      <td className="td">{nm(r.assigned_to) ?? <span className="font-semibold text-ambertext">{tr.common.unassigned}</span>}</td>
                      <td className="td">
                        <StatusPill locale={locale} status={r.status} />
                      </td>
                      {canOperate && (
                        <td className="td">
                          <div className="space-y-1.5">
                            {r.status !== 'resolved' && r.status !== 'dismissed' ? (
                              <ActionForm
                                action={statusAction}
                                label={tr.resolve.setDue}
                                ghost
                                nextStep={{ label: tr.incidents.workflow.uploadEvidence, href: `/incidents/${r.id}#resolution` }}
                                className="flex items-center gap-1.5"
                              >
                                <input type="hidden" name="incidentId" value={r.id} />
                                <select name="status" aria-label={`${tr.common.statusLabel} · ${r.title}`} defaultValue={r.status} className={sel}>
                                  {STATUSES.filter((s) => s !== 'resolved' && (canManage || (s !== 'dismissed' && s !== 'new') || s === r.status)).map((s) => (
                                    <option key={s} value={s}>{tr.enums.status[s as keyof typeof tr.enums.status] ?? s}</option>
                                  ))}
                                </select>
                              </ActionForm>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <Link href={`/brief?region=${encodeURIComponent(r.region)}`} className="text-[12px] font-semibold text-teal underline">
                                  {tr.resolve.viewBrief}
                                </Link>
                                <Link href={`/incidents/${r.id}#resolution`} className="text-[12px] font-semibold text-slate underline">
                                  {tr.resolve.reopenBtn}
                                </Link>
                              </div>
                            )}
                            {canManage && (
                              <ActionForm
                                action={assignAction}
                                label={tr.resolve.assignBtn}
                                ghost
                                nextStep={{ label: tr.incidents.detail.createAction, href: `/incidents/${r.id}#actions` }}
                                className="flex items-center gap-1.5"
                              >
                                <input type="hidden" name="incidentId" value={r.id} />
                                <select name="assigneeId" aria-label={`${tr.common.ownerLabel} · ${r.title}`} defaultValue={r.assigned_to ?? ''} className={sel}>
                                  <option value="">{tr.common.unassigned}</option>
                                  {people.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name}
                                    </option>
                                  ))}
                                </select>
                              </ActionForm>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager
            locale={locale}
            page={f.page}
            pages={pages}
            href={(p) =>
              `/resolve${qs(keep, {
                view,
                page: String(p),
                sort,
                layout,
                unassigned: unassigned ? '1' : undefined,
                mine: mine ? '1' : undefined,
              })}`
            }
          />
        </div>
      )}
    </>
  );
}
