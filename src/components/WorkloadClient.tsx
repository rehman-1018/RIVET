'use client';
import Link from 'next/link';
import { ActionForm } from './ActionForm';
import {
  runWorkloadBatchAction,
  acceptRecommendationAction,
  rejectRecommendationAction,
  retryFailedAssignmentsAction,
  updateWorkloadConfigAction,
} from '@/app/workload-actions';
import { fmtDateTime } from './ui';
import { enumLabel, getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { Sparkles, Check, X, RotateCcw, Users, Sliders } from 'lucide-react';

export interface WorkloadRecView {
  id: string;
  target_type: 'incident' | 'action';
  incident_id: string | null;
  action_id: string | null;
  recommended_user_id: string | null;
  status: 'pending' | 'accepted' | 'rejected' | 'applied' | 'failed';
  score: number;
  reason: string;
  explanation: {
    department?: string;
    storeCode?: string;
    region?: string;
    priority?: string;
    openLoad?: number;
    overdueActions?: number;
    reasons?: string[];
    selectedOwner?: string;
    ownerRole?: string;
    recommendedAction?: string;
  };
  alternatives: { userId: string; name: string; role: string; score: number; openLoad: number }[];
  error_message: string | null;
  created_at: string;
  targetTitle: string;
}

export interface TeamWorkloadView {
  id: string;
  name: string;
  role: string;
  department: string | null;
  scope_region: string | null;
  openIncidents: number;
  openActions: number;
  overdueActions: number;
  highPriorityCount: number;
}

export interface BatchRow {
  id: string;
  mode: string;
  status: string;
  total_items: number;
  assigned_count: number;
  recommended_count: number;
  failed_count: number;
  error_summary: string | null;
  created_at: string;
}

export interface AutoJobRow {
  id: string;
  incident_id: string;
  source: string;
  status: string;
  attempts: number;
  reason: string | null;
  last_error: string | null;
  assigned_to: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface AssignmentAuditRow {
  id: string;
  incident_id: string | null;
  assigned_to: string | null;
  previous_assignee: string | null;
  mode: string;
  score: number | null;
  reason: string | null;
  trigger_source: string;
  actor_type: string;
  outcome: string;
  created_at: string;
}

export function WorkloadClient({
  isAdmin,
  canManage,
  recommendations,
  teamLoad,
  batches,
  config,
  assignable,
  jobs = [],
  audits = [],
}: {
  isAdmin: boolean;
  canManage: boolean;
  recommendations: WorkloadRecView[];
  teamLoad: TeamWorkloadView[];
  batches: BatchRow[];
  config: { mode: string; auto_assign_critical: boolean; max_batch_size: number };
  assignable: { id: string; name: string; role: string }[];
  jobs?: AutoJobRow[];
  audits?: AssignmentAuditRow[];
}) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const pendingRecs = recommendations.filter((r) => r.status === 'pending');
  const failedRecs = recommendations.filter((r) => r.status === 'failed');

  return (
    <div className="space-y-6">
      {/* Batch Controls + Admin Mode Config */}
      {canManage && (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="panel-accent p-5" aria-label={tr.workload.runDistributionTitle}>
            <h2 className="panel-title flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-cobalttext" aria-hidden />
              {tr.workload.runDistributionTitle}
            </h2>
            <p className="mt-1 text-[13px] text-slate">
              {tr.workload.sub}
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <ActionForm action={runWorkloadBatchAction} label={tr.workload.runRecsBtn} className="flex items-center gap-2">
                <input type="hidden" name="mode" value="recommended" />
                <input type="hidden" name="limit" value={String(config.max_batch_size)} />
                <input type="hidden" name="includeActions" value="true" />
              </ActionForm>
              <ActionForm
                action={runWorkloadBatchAction}
                label={tr.workload.autoAssignBtn}
                ghost
                confirmMessage={tr.workload.autoAssignBtn}
                className="flex items-center gap-2"
              >
                <input type="hidden" name="mode" value="auto" />
                <input type="hidden" name="limit" value={String(config.max_batch_size)} />
                <input type="hidden" name="includeActions" value="true" />
              </ActionForm>
              {failedRecs.length > 0 && (
                <ActionForm action={retryFailedAssignmentsAction} label={tpl(tr.workload.retryFailedBtn, { count: failedRecs.length })} ghost>
                  <input type="hidden" name="retry" value="1" />
                </ActionForm>
              )}
            </div>
            <p className="mt-3 text-[11.5px] text-slate">
              {tr.workload.autoAssignP1Label}
            </p>
          </section>

          {isAdmin && (
            <section className="panel p-5" aria-label={tr.workload.policyTitle}>
              <h2 className="panel-title flex items-center gap-2">
                <Sliders className="h-4 w-4 text-violettext" aria-hidden />
                {tr.workload.policyTitle}
              </h2>
              <ActionForm action={updateWorkloadConfigAction} label={tr.workload.savePolicyBtn} className="mt-3 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="eyebrow">{tr.workload.modeLabel}</span>
                    <select name="mode" defaultValue={config.mode} className="field mt-1 w-full !py-1.5 !text-[12.5px]">
                      <option value="manual">{tr.workload.modeManual}</option>
                      <option value="recommended">{tr.workload.modeRec}</option>
                      <option value="auto">{tr.workload.modeAuto}</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="eyebrow">{tr.workload.maxBatchLabel}</span>
                    <input
                      name="maxBatchSize"
                      type="number"
                      min={1}
                      max={500}
                      defaultValue={config.max_batch_size}
                      className="field mt-1 w-full !py-1.5 !text-[12.5px]"
                    />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-[12.5px] text-ink">
                  <input type="checkbox" name="autoAssignCritical" value="true" defaultChecked={config.auto_assign_critical} />
                  {tr.workload.autoAssignP1Label}
                </label>
              </ActionForm>
            </section>
          )}
        </div>
      )}

      {/* Pending AI Recommendations */}
      <section className="panel overflow-hidden border-t-2 border-t-cobalt" aria-label={tr.workload.recsTitle}>
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.workload.recsTitle} ({pendingRecs.length})</h2>
          <p className="mt-0.5 text-[12px] text-slate">
            {tr.workload.sub}
          </p>
        </div>
        {pendingRecs.length === 0 ? (
          <div className="p-6 text-center text-[13px] text-slate">
            {tr.workload.emptyRecs}
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {pendingRecs.map((r) => (
              <li key={r.id} className="p-5" data-testid="recommendation-row">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full border border-cobalt/35 bg-cobalt/15 px-2 py-0.5 text-[10.5px] font-bold uppercase text-cobalttext">
                        {r.target_type}
                      </span>
                      {r.explanation.priority && (
                        <span className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[10.5px] font-bold text-ink">
                          {enumLabel(locale, 'priority', r.explanation.priority)}
                        </span>
                      )}
                      {r.incident_id ? (
                        <Link href={`/incidents/${r.incident_id}`} className="text-[15px] font-bold text-ink hover:text-cobalttext hover:underline">
                          {r.targetTitle}
                        </Link>
                      ) : (
                        <span className="text-[15px] font-bold text-ink">{r.targetTitle}</span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-slate">
                      <span>
                        {r.explanation.storeCode} · {(r.explanation.region ? (tr.regions as Record<string, string>)[r.explanation.region] ?? r.explanation.region : '')} ·{' '}
                        {r.explanation.department ? enumLabel(locale, 'department', r.explanation.department) : ''} · {tr.workload.scoreLabel}{' '}
                        <b className="text-ink">{Number(r.score).toFixed(1)}</b>
                      </span>
                      {(() => {
                        const matched = r.recommended_user_id ? assignable.find((u) => u.id === r.recommended_user_id) : undefined;
                        const ownerName = r.explanation.selectedOwner ?? matched?.name;
                        const ownerRole = r.explanation.ownerRole ?? matched?.role;
                        if (!ownerName) return null;
                        return (
                          <span className="rounded border border-teal/40 bg-teal/10 px-2 py-0.5 text-[11px] font-semibold text-teal">
                            {ownerName}
                            {ownerRole ? ` (${enumLabel(locale, 'role', ownerRole)})` : ''}
                          </span>
                        );
                      })()}
                      {r.explanation.recommendedAction && (
                        <span className="rounded border border-line bg-elevated px-2 py-0.5 text-[11px] text-ink">
                          {r.explanation.recommendedAction}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 rounded-lg border border-line bg-elevated/50 px-3 py-2 text-[12.5px] text-ink">
                      {r.reason}
                    </p>
                    {r.alternatives.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px] text-slate">
                        <span className="font-semibold">{tr.workload.alternativesLabel}</span>
                        {r.alternatives.map((alt) => (
                          <span key={alt.userId} className="chip !py-0.5 text-[11px]">
                            {alt.name} ({enumLabel(locale, 'role', alt.role)} · {alt.openLoad})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {canManage && (
                    <div className="flex flex-col gap-2">
                      <ActionForm action={acceptRecommendationAction} label={tr.workload.acceptAssignBtn} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="recommendationId" value={r.id} />
                        <select
                          name="assigneeId"
                          defaultValue={r.recommended_user_id ?? ''}
                          aria-label={`${tr.common.ownerLabel}: ${r.targetTitle}`}
                          className="field !min-h-[34px] !py-1 !text-[12px]"
                        >
                          <option value="">{tr.common.chooseOwner}</option>
                          {assignable.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name} ({enumLabel(locale, 'role', u.role)})
                            </option>
                          ))}
                        </select>
                        <Check className="hidden" aria-hidden />
                      </ActionForm>
                      <ActionForm action={rejectRecommendationAction} label={tr.common.dismiss} ghost className="flex justify-end">
                        <input type="hidden" name="recommendationId" value={r.id} />
                        <X className="hidden" aria-hidden />
                      </ActionForm>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Failed Assignments */}
      {failedRecs.length > 0 && (
        <section className="panel overflow-hidden border-t-2 border-t-coral" aria-label={tr.common.overdue}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-elevated/50 px-5 py-4">
            <div>
              <h2 className="panel-title text-coraltext">{tpl(tr.workload.retryFailedBtn, { count: failedRecs.length })}</h2>
            </div>
            {canManage && (
              <ActionForm action={retryFailedAssignmentsAction} label={tpl(tr.workload.retryFailedBtn, { count: failedRecs.length })} ghost>
                <RotateCcw className="hidden" aria-hidden />
              </ActionForm>
            )}
          </div>
          <ul className="divide-y divide-line">
            {failedRecs.map((f) => (
              <li key={f.id} className="px-5 py-3 text-[12.5px]">
                <div className="font-bold text-ink">{f.targetTitle}</div>
                <div className="text-coraltext">{f.error_message ?? tr.common.none}</div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Team Workload Balance */}
      <section className="panel overflow-hidden" aria-label={tr.workload.teamWorkloadTitle}>
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title flex items-center gap-2">
            <Users className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.workload.teamWorkloadTitle} ({teamLoad.length})
          </h2>
          <p className="mt-0.5 text-[12px] text-slate">{tr.workload.sub}</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr>
                {[
                  tr.common.ownerLabel,
                  tr.users.colRole,
                  `${tr.common.departmentLabel} / ${tr.common.regionLabel}`,
                  tr.workload.openIncidents,
                  tr.common.open,
                  tr.enums.priority.P2,
                  tr.workload.overdueTasks,
                ].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teamLoad.map((t) => (
                <tr key={t.id}>
                  <td className="td font-bold text-ink">{t.name}</td>
                  <td className="td text-[12px] uppercase text-slate">{enumLabel(locale, 'role', t.role)}</td>
                  <td className="td text-[12.5px] text-slate">
                    {(t.department ? enumLabel(locale, 'department', t.department) : tr.workload.allDepts)} ·{' '}
                    {(t.scope_region ? ((tr.regions as Record<string, string>)[t.scope_region] ?? t.scope_region) : tr.workload.allRegions)}
                  </td>
                  <td className="td tabular-nums">{t.openIncidents}</td>
                  <td className="td tabular-nums">{t.openActions}</td>
                  <td className="td tabular-nums">{t.highPriorityCount}</td>
                  <td className={`td tabular-nums ${t.overdueActions ? 'font-bold text-coraltext' : 'text-slate'}`}>
                    {t.overdueActions}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Batch History */}
      <section className="panel overflow-hidden" aria-label={tr.workload.recentBatchesTitle}>
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.workload.recentBatchesTitle}</h2>
        </div>
        {batches.length === 0 ? (
          <div className="p-5 text-[13px] text-slate">{tr.workload.emptyBatches}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr>
                  {[
                    tr.ingestion.colWhen,
                    tr.workload.modeLabel,
                    tr.common.statusLabel,
                    tr.ingestion.colSaved,
                    tr.common.assigned,
                    tr.workload.modeRec,
                    tr.ingestion.statRejected,
                  ].map((h) => (
                    <th key={h} className="th">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="td whitespace-nowrap font-mono text-[12px] text-slate">{fmtDateTime(b.created_at, locale)}</td>
                    <td className="td uppercase text-[12px] font-semibold">{b.mode}</td>
                    <td className="td text-[12px] font-semibold">{b.status}</td>
                    <td className="td tabular-nums">{b.total_items}</td>
                    <td className="td font-bold tabular-nums text-teal">{b.assigned_count}</td>
                    <td className="td font-bold tabular-nums text-cobalttext">{b.recommended_count}</td>
                    <td className={`td tabular-nums ${b.failed_count ? 'font-bold text-coraltext' : ''}`}>{b.failed_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Stage Two Automatic Assignment Jobs & Audit Trail */}
      {(jobs.length > 0 || audits.length > 0) && (
        <section className="panel overflow-hidden" aria-label={tr.workload.autoQueueTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{tr.workload.autoQueueTitle}</h2>
          </div>
          <div className="grid gap-0 divide-y divide-line lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            <div className="p-5">
              <div className="eyebrow mb-2">{tr.workload.recentJobsTitle} ({jobs.length})</div>
              {jobs.length === 0 ? (
                <div className="text-[12.5px] text-slate">{tr.common.none}</div>
              ) : (
                <ul className="space-y-2.5 text-[12.5px]">
                  {jobs.slice(0, 10).map((j) => (
                    <li key={j.id} className="rounded-lg border border-line bg-elevated/45 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold uppercase text-cobalttext">{j.source.replace('_', ' ')}</span>
                        <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[10.5px] font-bold uppercase text-ink">
                          {j.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="mt-1 text-slate">{j.last_error || j.reason || tr.workload.autoQueueTitle}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="p-5">
              <div className="eyebrow mb-2">{tr.workload.assignmentAuditTitle} ({audits.length})</div>
              {audits.length === 0 ? (
                <div className="text-[12.5px] text-slate">{tr.common.none}</div>
              ) : (
                <ul className="space-y-2.5 text-[12.5px]">
                  {audits.slice(0, 10).map((a) => (
                    <li key={a.id} className="rounded-lg border border-line bg-elevated/45 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-ink">
                          {a.outcome.replace(/_/g, ' ')} · {a.mode.toUpperCase()}
                        </span>
                        <span className="font-mono text-[11px] text-slate">{fmtDateTime(a.created_at, locale)}</span>
                      </div>
                      {a.reason && <div className="mt-1 text-slate">{a.reason}</div>}
                      <div className="mt-1 text-[11px] text-slate">
                        {a.trigger_source} · {a.actor_type}
                        {a.score != null ? ` · ${tr.workload.scoreLabel} ${a.score}` : ''}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
