/* eslint-disable @next/next/no-img-element -- evidence images are private, short-lived signed URLs; next/image would need a remote loader */
import { CheckCircle2, Circle, FileText, ImageIcon, ShieldCheck, RotateCcw } from 'lucide-react';
import { ActionForm } from './ActionForm';
import { fmtDateTime, fmtHours } from './ui';
import {
  uploadEvidenceAction,
  verifyRequestAction,
  reviewEvidenceAction,
  resolveAction,
  reopenAction,
  priorityAction,
} from '@/app/ops-actions';
import { EVIDENCE_KINDS } from '@/lib/evidence';
import { PRIORITIES } from '@/lib/priority';
import { evaluateProofOfFix } from '@/lib/proof-of-fix';
import { getTranslations, localizedEvidenceKind, tpl, type RivetLocale } from '@/lib/i18n-core';
import { localizePriorityReason } from '@/lib/i18n/localize-data';

export interface EvidenceView {
  id: string;
  kind: string;
  description: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  status: string;
  uploaded_by: string;
  created_at: string;
  verified_by: string | null;
  verified_at: string | null;
  review_reason: string | null;
  url: string | null;
  measurements?: { temperature_c?: number | null; restock_qty?: number | null; byte_signature?: number[] | null } | null;
}

export interface WorkflowIncident {
  id: string;
  category?: string;
  status: string;
  priority: string;
  system_priority: string;
  priority_reason: string | null;
  priority_rule: string | null;
  priority_overridden: boolean;
  priority_override_reason: string | null;
  priority_decision: { name: string; effect: string; detail: string }[];
  verification_status: string;
  assigned_to: string | null;
  first_detected_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  verified_by: string | null;
  resolution_note: string | null;
  resolution_exception: string | null;
}

const sel = 'field w-full';
const EV_STATUS: Record<string, [string, string]> = {
  awaiting_verification: ['Awaiting verification', 'bg-amber/15 text-ambertext border border-amber/40'],
  approved: ['Approved', 'bg-mint/15 text-teal border border-mint/40'],
  rejected: ['Rejected', 'bg-coral/15 text-coraltext border border-coral/40'],
  more_requested: ['More evidence requested', 'bg-amber/15 text-ambertext border border-amber/40'],
};

/** Priority explanation (why P1..P4, with the real evidence) and the manager override. */
export function PriorityPanel({ inc, isManager, locale = 'en' }: { inc: WorkflowIncident; isManager: boolean; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  const pLabel = tr.enums.priority[inc.priority as keyof typeof tr.enums.priority] ?? inc.priority;
  return (
    <section className="panel p-5" aria-label={tr.incidents.workflow.priorityWhy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="panel-title">
          {tpl(tr.incidents.workflow.priorityWhy, { priority: inc.priority, label: pLabel })}
        </h2>
        <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 font-mono text-[11px] text-slate">
          {inc.priority_rule ?? 'n/a'}
        </span>
      </div>
      <p className="mt-2 text-[13.5px] leading-relaxed text-ink" data-testid="priority-reason">
        {inc.priority_reason ? localizePriorityReason(inc.priority_reason, locale) : tr.incidents.detail.noFactors}
      </p>
      {inc.priority_overridden && (
        <p className="mt-3 rounded-lg border border-amber/40 bg-amber/15 px-3 py-2 text-[12.5px] text-ink">
          <b>{tr.enums.priorityRule.overridden}</b> ({inc.system_priority}) · {inc.priority_override_reason}
        </p>
      )}
      {inc.priority_decision.length > 0 && (
        <ul className="mt-3 space-y-1.5 text-[12.5px]">
          {inc.priority_decision.map((f, n) => (
            <li key={n} className="flex justify-between gap-3 border-b border-line/70 pb-1.5">
              <span className="text-ink/90">
                <b className="capitalize text-ink">{f.name}</b> — {f.detail}
              </span>
              <span className="shrink-0 font-semibold text-cobalttext">{f.effect}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[12px] text-slate">
        {tr.enums.priorityRule.system}: <code>{inc.priority_rule ?? 'n/a'}</code>.
      </p>
      {isManager && (
        <details className="mt-3 border-t border-line pt-3">
          <summary className="cursor-pointer text-[12.5px] font-semibold text-cobalttext hover:underline">
            {tr.incidents.workflow.changePriority}
          </summary>
          <ActionForm action={priorityAction} label={tr.incidents.workflow.savePriority} className="mt-2.5 space-y-2">
            <input type="hidden" name="incidentId" value={inc.id} />
            <select name="priority" defaultValue={inc.priority} aria-label={tr.incidents.workflow.changePriority} className={sel}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p} — {tr.enums.priority[p]}
                </option>
              ))}
            </select>
            <textarea
              name="reason"
              required
              minLength={5}
              maxLength={1000}
              rows={2}
              placeholder={tr.incidents.workflow.priorityReasonPlaceholder}
              aria-label={tr.incidents.workflow.priorityReasonPlaceholder}
              className={sel}
            />
          </ActionForm>
        </details>
      )}
    </section>
  );
}

/** From assignment to proof: progress, evidence, verification, resolution, reopening. */
export function ResolutionPanel(p: {
  inc: WorkflowIncident;
  evidence: EvidenceView[];
  actions: { id: string; title: string; assigned_to: string | null; status: string }[];
  me: { id: string; role: string } | null;
  name: (id: string | null) => string;
  complaint: string | null;
  locale?: RivetLocale;
}) {
  const { inc, evidence, actions, me, name, locale = 'en' } = p;
  const tr = getTranslations(locale);
  const manager = me?.role === 'admin' || me?.role === 'manager';
  const admin = me?.role === 'admin';
  const operate = !!me && ['admin', 'manager', 'analyst', 'store_ops'].includes(me.role);
  const assignee = !!me && (inc.assigned_to === me.id || actions.some((a) => a.assigned_to === me.id));
  const closed = inc.status === 'resolved' || inc.status === 'dismissed';
  const needsEvidence = inc.priority === 'P1' || inc.priority === 'P2';
  const approved = evidence.filter((e) => e.status === 'approved').length;
  const pending = evidence.filter((e) => e.status === 'awaiting_verification');
  const proofGate = evaluateProofOfFix({
    category: inc.category ?? 'other',
    priority: inc.priority,
    evidence,
    resolutionNote: inc.resolution_note,
  });
  const steps: [string, boolean][] = [
    [tr.incidents.workflow.steps.assigned, !!inc.assigned_to || actions.some((a) => a.assigned_to)],
    [
      tr.incidents.workflow.steps.started,
      actions.some((a) => ['in_progress', 'escalated'].includes(a.status)) ||
        ['investigating', 'escalated', 'resolved'].includes(inc.status),
    ],
    [tr.incidents.workflow.steps.submitted, evidence.length > 0],
    [tr.incidents.workflow.steps.verified, approved > 0 || inc.verification_status === 'approved'],
    [tr.incidents.workflow.steps.resolved, inc.status === 'resolved'],
  ];
  const canUpload = operate && (manager || assignee) && !closed;

  return (
    <section id="resolution" className="panel scroll-mt-24 p-5" aria-label={tr.incidents.workflow.resolutionEvidenceTitle}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="panel-title">{tr.incidents.workflow.resolutionEvidenceTitle}</h2>
          <div className="mt-0.5 text-[12.5px] text-slate">
            {tr.common.ownerLabel}: <b className="text-ink">{name(inc.assigned_to)}</b>
          </div>
        </div>
        <span className="rounded-full border border-line bg-elevated px-2.5 py-1 text-[11.5px] font-medium text-slate">
          {needsEvidence ? tr.incidents.workflow.proofRequired : tr.incidents.workflow.proofOptional}
        </span>
      </div>

      <ol
        className="mt-3 grid grid-cols-2 gap-2 rounded-xl border border-line bg-elevated/50 p-3 sm:grid-cols-5"
        aria-label={tr.incidents.workflow.resolutionEvidenceTitle}
      >
        {steps.map(([l, done], idx) => {
          const current = !done && (idx === 0 || steps[idx - 1][1]);
          return (
            <li
              key={l}
              className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-[12px] font-semibold transition-colors ${
                done
                  ? 'border-mint/40 bg-mint/15 text-teal'
                  : current
                    ? 'border-cobalt/45 bg-cobalt/15 text-cobalttext'
                    : 'border-transparent bg-surface/60 text-slate'
              }`}
            >
              {done ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-teal" aria-hidden />
              ) : (
                <Circle className={`h-4 w-4 shrink-0 ${current ? 'text-cobalttext' : 'text-slate/60'}`} aria-hidden />
              )}
              <span className="truncate">{l}</span>
            </li>
          );
        })}
      </ol>

      {inc.status === 'resolved' && (
        <div className="mt-4 rounded-lg border border-mint/40 bg-mint/10 p-4 text-[13px]" data-testid="resolution-summary">
          <div className="flex items-center gap-2 font-bold text-teal">
            <ShieldCheck className="h-4 w-4" aria-hidden />
            {tr.enums.status.resolved} · {approved ? tr.enums.verification.approved : tr.enums.verification.not_submitted}
          </div>
          <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.originalComplaint}</dt>
              <dd className="text-ink">{p.complaint ?? '—'}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.actionTaken}</dt>
              <dd className="text-ink">{inc.resolution_note ?? '—'}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.workDoneBy}</dt>
              <dd className="text-ink">{name(inc.resolved_by)}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.verifiedBy}</dt>
              <dd className="text-ink">{name(inc.verified_by)}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.resolvedAt}</dt>
              <dd className="text-ink">{fmtDateTime(inc.resolved_at, locale)}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.incidents.workflow.timeToResolve}</dt>
              <dd className="text-ink">
                {inc.resolved_at ? fmtHours((Date.parse(inc.resolved_at) - Date.parse(inc.first_detected_at)) / 36e5, locale) : '—'}
              </dd>
            </div>
            {inc.resolution_exception && (
              <div className="sm:col-span-2">
                <dt className="eyebrow">{tr.incidents.workflow.exceptionReason}</dt>
                <dd className="text-ink">{inc.resolution_exception}</dd>
              </div>
            )}
          </dl>
        </div>
      )}

      <h3 className="mt-5 text-[11.5px] font-bold uppercase tracking-wider text-slate">
        {tpl(tr.incidents.workflow.evidenceHeading, { count: evidence.length })}
      </h3>

      {/* Proof-of-Fix Category Gate & Completeness Score */}
      <div
        data-testid="proof-of-fix-gate"
        className={`mt-2.5 rounded-xl border p-3.5 text-[12px] ${
          proofGate.meetsSubmissionPolicy ? 'border-mint/45 bg-mint/10' : 'border-amber/45 bg-amber/10'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-ink">
            Proof-of-Fix Evidence Gate · Evidence completeness: {proofGate.completenessScore}%
          </span>
          {proofGate.visualChangeScore !== null && (
            <span className="rounded-full border border-cobalt/35 bg-cobalt/15 px-2.5 py-0.5 font-mono text-[10.5px] font-bold text-cobalttext">
              Frame delta signal: {proofGate.visualChangeScore}%
            </span>
          )}
        </div>
        <p className="mt-1 text-ink/90">{proofGate.policy.summary}</p>
        <p className="mt-1 text-[11.5px] text-slate">{proofGate.explanation}</p>
      </div>
      {evidence.length === 0 ? (
        <p className="mt-1 text-[13px] text-slate">{tr.incidents.workflow.noEvidence}</p>
      ) : (
        <ul className="mt-2 space-y-3">
          {evidence.map((e) => {
            const [, cls] = EV_STATUS[e.status] ?? EV_STATUS.awaiting_verification;
            const lab = tr.enums.verification[e.status as keyof typeof tr.enums.verification] ?? e.status;
            const img = e.mime_type.startsWith('image/');
            return (
              <li key={e.id} className="rounded-lg border border-line bg-elevated/45 p-3.5 text-[12.5px]" data-testid="evidence-item">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1.5 font-bold text-ink">
                    {img ? <ImageIcon className="h-4 w-4 text-cobalttext" aria-hidden /> : <FileText className="h-4 w-4 text-cobalttext" aria-hidden />}
                    {localizedEvidenceKind(e.kind, locale)}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider ${cls}`}>{lab}</span>
                </div>
                <p className="mt-1.5 text-ink">{e.description}</p>
                <div className="mt-1 text-[11.5px] text-slate">
                  {e.file_name} · {(e.size_bytes / 1024).toFixed(0)} KB · {name(e.uploaded_by)} · {fmtDateTime(e.created_at, locale)}
                  {e.verified_by && (
                    <>
                      {' · '}
                      {name(e.verified_by)} {fmtDateTime(e.verified_at, locale)}
                    </>
                  )}
                </div>
                {e.review_reason && (
                  <p className="mt-1.5 text-[12px] text-ink">
                    <b>{tr.incidents.workflow.verifiedBy}:</b> {e.review_reason}
                  </p>
                )}
                {e.url ? (
                  img ? (
                    <a href={e.url} target="_blank" rel="noopener noreferrer" className="block max-w-full">
                      <img src={e.url} alt={e.description} className="mt-2 max-h-48 max-w-full rounded-lg border border-line object-contain" />
                    </a>
                  ) : (
                    <a className="mt-1.5 inline-block font-semibold text-cobalttext underline" href={e.url} target="_blank" rel="noopener noreferrer">
                      {tr.incidents.workflow.openFile}
                    </a>
                  )
                ) : (
                  <p className="mt-1 text-[11.5px] text-slate">{tr.incidents.workflow.fileUnavailable}</p>
                )}
                {manager && e.status === 'awaiting_verification' && me && e.uploaded_by !== me.id && (
                  <div className="mt-3 flex flex-wrap items-start gap-3 border-t border-line pt-3">
                    <ActionForm action={reviewEvidenceAction} label={tr.incidents.workflow.approve} className="flex">
                      <input type="hidden" name="evidenceId" value={e.id} />
                      <input type="hidden" name="incidentId" value={inc.id} />
                      <input type="hidden" name="decision" value="approved" />
                    </ActionForm>
                    <ActionForm action={reviewEvidenceAction} label={tr.incidents.workflow.sendBack} ghost className="flex min-w-0 flex-wrap items-center gap-2">
                      <input type="hidden" name="evidenceId" value={e.id} />
                      <input type="hidden" name="incidentId" value={inc.id} />
                      <select name="decision" aria-label={tr.incidents.workflow.sendBack} className="field min-w-0 max-w-full">
                        <option value="rejected">{tr.incidents.workflow.reject}</option>
                        <option value="more_requested">{tr.incidents.workflow.requestMore}</option>
                      </select>
                      <input
                        name="reason"
                        required
                        minLength={3}
                        maxLength={1000}
                        placeholder={tr.incidents.workflow.priorityReasonPlaceholder}
                        aria-label={tr.incidents.workflow.priorityReasonPlaceholder}
                        className="field w-full min-w-0 sm:w-auto sm:flex-1"
                      />
                    </ActionForm>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {canUpload && (
        <details className="mt-4 border-t border-line pt-3" open={evidence.length === 0}>
          <summary className="cursor-pointer text-[13px] font-semibold text-cobalttext hover:underline">{tr.incidents.workflow.uploadEvidence}</summary>
          <ActionForm
            action={uploadEvidenceAction}
            label={tr.incidents.workflow.submitEvidence}
            nextStep={{ label: tr.incidents.workflow.markReadyVerify, href: `/incidents/${inc.id}#resolution` }}
            className="mt-2.5 space-y-2.5"
          >
            <input type="hidden" name="incidentId" value={inc.id} />
            <div className="grid gap-2 sm:grid-cols-2">
              <select name="kind" required defaultValue="after_photo" aria-label={tr.incidents.workflow.uploadEvidence} className={sel}>
                {EVIDENCE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {localizedEvidenceKind(k, locale)}
                  </option>
                ))}
              </select>
              <select name="actionId" aria-label={tr.incidents.detail.actionsTitle} defaultValue="" className={sel}>
                <option value="">{tr.common.none}</option>
                {actions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="file"
              name="file"
              required
              accept="image/jpeg,image/png,image/webp,application/pdf,text/plain,.jpg,.jpeg,.png,.webp,.pdf,.txt"
              aria-label={tr.incidents.workflow.openFile}
              className={sel}
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="number"
                step="0.1"
                name="temperatureC"
                placeholder="Temperature °C (optional, e.g. 2.5)"
                aria-label="Temperature reading Celsius"
                className={sel}
              />
              <input
                type="number"
                min="0"
                step="1"
                name="restockQty"
                placeholder="Restocked qty (optional, e.g. 25)"
                aria-label="Restocked quantity"
                className={sel}
              />
            </div>
            <textarea
              name="description"
              required
              minLength={3}
              maxLength={2000}
              rows={2}
              placeholder={tr.incidents.photo.notePlaceholder}
              aria-label={tr.incidents.photo.observedDesc}
              className={sel}
            />
            <p className="text-[11.5px] text-slate">{tr.incidents.photo.safetyCheck}</p>
          </ActionForm>
        </details>
      )}

      {!closed && operate && (manager || assignee) && inc.verification_status !== 'awaiting_verification' && (
        <ActionForm
          action={verifyRequestAction}
          label={tr.incidents.workflow.markReadyVerify}
          ghost
          nextStep={{ label: tr.navLabels['/resolve'], href: '/resolve?view=action' }}
          className="mt-4 flex flex-wrap items-center gap-2"
        >
          <input type="hidden" name="incidentId" value={inc.id} />
          <input
            name="note"
            maxLength={2000}
            placeholder={tr.common.optional}
            aria-label={tr.common.optional}
            className="field w-full min-w-0 sm:min-w-[220px] sm:flex-1"
          />
        </ActionForm>
      )}
      {!closed && inc.verification_status === 'awaiting_verification' && (
        <p className="mt-4 rounded-lg border border-amber/40 bg-amber/15 px-3 py-2 text-[12.5px] font-semibold text-ambertext">
          {tr.incidents.workflow.awaitingMgrVerify} ({pending.length})
        </p>
      )}

      {manager && !closed && (
        <ActionForm
          action={resolveAction}
          label={tr.incidents.workflow.verifyResolve}
          nextStep={{ label: tr.navLabels['/brief'], href: '/brief' }}
          className="mt-4 space-y-2.5 border-t border-line pt-3"
        >
          <input type="hidden" name="incidentId" value={inc.id} />
          <div className="flex items-center justify-between gap-2">
            <div className="eyebrow">{tr.incidents.workflow.quickResolution}</div>
            <span className="text-[11px] text-slate">
              {needsEvidence && approved === 0 ? tr.incidents.workflow.proofRequired : tr.incidents.workflow.steps.resolved}
            </span>
          </div>
          <textarea
            name="note"
            rows={2}
            maxLength={2000}
            placeholder={tr.incidents.workflow.actionTaken}
            aria-label={tr.incidents.workflow.actionTaken}
            className={sel}
          />
          {needsEvidence &&
            approved === 0 &&
            (admin ? (
              <details className="rounded-lg border border-amber/35 bg-amber/10 px-3 py-2 text-[12px]">
                <summary className="cursor-pointer font-semibold text-ambertext">
                  {tr.incidents.workflow.exceptionReason}
                </summary>
                <textarea
                  name="exception"
                  rows={2}
                  maxLength={1000}
                  placeholder={tr.incidents.workflow.exceptionReason}
                  aria-label={tr.incidents.workflow.exceptionReason}
                  className={`${sel} mt-2`}
                />
              </details>
            ) : (
              <p className="text-[12px] font-semibold text-ambertext">{tr.incidents.workflow.proofRequired}</p>
            ))}
        </ActionForm>
      )}
      {manager && closed && (
        <ActionForm
          action={reopenAction}
          label={tr.incidents.workflow.reopenIncident}
          ghost
          nextStep={{ label: tr.navLabels['/resolve'], href: '/resolve?view=action' }}
          className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3"
        >
          <input type="hidden" name="incidentId" value={inc.id} />
          <RotateCcw className="h-4 w-4 text-slate" aria-hidden />
          <input
            name="reason"
            required
            minLength={5}
            maxLength={1000}
            placeholder={tr.incidents.workflow.reopenHint}
            aria-label={tr.incidents.workflow.reopenIncident}
            className="field w-full min-w-0 sm:min-w-[220px] sm:flex-1"
          />
        </ActionForm>
      )}
    </section>
  );
}
