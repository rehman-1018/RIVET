'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BadgePercent,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  HeartHandshake,
  History,
  PackageSearch,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { RetailSignalRecord, RetailSnapshotResult } from '@/lib/retail/service';

interface StoreOpt {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
}

const SIGNAL_META: Record<
  RetailSignalRecord['signal_type'],
  { label: string; Icon: typeof PackageSearch; badgeCls: string }
> = {
  stockout_risk: {
    label: 'Stockout Radar',
    Icon: PackageSearch,
    badgeCls: 'border-coral/40 bg-coral/15 text-coraltext',
  },
  markdown_rescue: {
    label: 'Markdown Rescue',
    Icon: BadgePercent,
    badgeCls: 'border-amber/40 bg-amber/15 text-ambertext',
  },
  customer_recovery: {
    label: 'Promise Recovery',
    Icon: HeartHandshake,
    badgeCls: 'border-cobalt/40 bg-cobalt/15 text-cobalttext',
  },
  store_autopilot: {
    label: 'Action Autopilot',
    Icon: ClipboardCheck,
    badgeCls: 'border-violetaccent/40 bg-violetaccent/15 text-violettext',
  },
};

const RISK_CLS: Record<string, string> = {
  critical: 'border-coral bg-coral text-white',
  high: 'border-coral/45 bg-coral/15 text-coraltext',
  moderate: 'border-amber/45 bg-amber/15 text-ambertext',
  low: 'border-mint/45 bg-mint/15 text-teal',
  insufficient_data: 'border-line bg-elevated text-slate',
};

function fmtCurrencyOrUnavailable(v: number | null | undefined, label = ''): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return 'Not available';
  return `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}${label ? ` ${label}` : ''}`;
}

export function RetailIntelligenceClient({
  initialSnapshot,
  stores,
  userRole,
  userStoreId,
}: {
  initialSnapshot: RetailSnapshotResult;
  stores: StoreOpt[];
  userRole: string;
  userStoreId?: string | null;
}) {
  const [snapshot, setSnapshot] = useState<RetailSnapshotResult>(initialSnapshot);
  const [tab, setTab] = useState<'all' | 'stockout_risk' | 'markdown_rescue' | 'customer_recovery' | 'store_autopilot' | 'timeline'>('all');
  const [storeFilter, setStoreFilter] = useState<string>(userRole !== 'admin' && userStoreId ? userStoreId : '');
  const [riskFilter, setRiskFilter] = useState<string>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rejectDrafts, setRejectDrafts] = useState<Record<string, string>>({});
  const [discountOverrides, setDiscountOverrides] = useState<Record<string, number>>({});
  const [outcomeNotes, setOutcomeNotes] = useState<Record<string, string>>({});
  const [wasteSavedInputs, setWasteSavedInputs] = useState<Record<string, string>>({});

  const canApprove = userRole === 'admin' || userRole === 'manager';

  const refresh = useCallback(async () => {
    const qs = new URLSearchParams();
    if (storeFilter) qs.set('storeId', storeFilter);
    const res = await fetch(`/api/retail-intelligence?${qs.toString()}`);
    const data = await res.json();
    if (res.ok && data.ok) {
      setSnapshot({
        schemaReady: data.schemaReady,
        reason: data.reason,
        summary: data.summary,
        signals: data.signals ?? [],
        timelineEvents: data.timelineEvents ?? [],
      });
    }
  }, [storeFilter]);

  async function callApi(actionKey: string, payload: Record<string, unknown>, successText: string) {
    setBusy(actionKey);
    setStatusMsg(null);
    try {
      const res = await fetch('/api/retail-intelligence', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setStatusMsg({ ok: false, text: json.error ?? 'Operation could not be completed.' });
        return;
      }
      setStatusMsg({ ok: true, text: json.message ?? successText });
      await refresh();
    } catch {
      setStatusMsg({ ok: false, text: 'Network error while updating Retail Intelligence.' });
    } finally {
      setBusy(null);
    }
  }

  const visibleSignals = useMemo(() => {
    return snapshot.signals.filter((s) => {
      if (storeFilter && s.store_id !== storeFilter) return false;
      if (riskFilter !== 'all' && s.risk_level !== riskFilter) return false;
      if (tab === 'all' || tab === 'timeline') return true;
      if (tab === 'store_autopilot') return Boolean(s.linked_action_id || s.actions);
      return s.signal_type === tab;
    });
  }, [snapshot.signals, storeFilter, riskFilter, tab]);

  if (!snapshot.schemaReady) {
    return (
      <div className="panel border-amber/50 bg-amber/10 p-6" data-testid="retail-schema-pending">
        <div className="flex items-center gap-2 text-[15px] font-extrabold text-ambertext">
          <AlertTriangle className="h-5 w-5" aria-hidden />
          Database Migration Required
        </div>
        <p className="mt-2 text-[13.5px] text-ink">
          {snapshot.reason ?? 'Apply supabase/migrations/20261218000004_systematic_retail_expansion.sql in Supabase SQL Editor to enable Retail Signal tables.'}
        </p>
      </div>
    );
  }

  const sum = snapshot.summary;

  return (
    <div className="space-y-6" data-testid="retail-intelligence-workspace">
      {sum.hasDemoData && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber/45 bg-amber/10 px-4 py-2.5 text-[12.5px] font-semibold text-ink"
          data-testid="retail-demo-banner"
        >
          <span className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-ambertext" aria-hidden />
            <span>
              <b>DEMO DATA:</b> Seeded demonstration inventory, markdown simulations, and courtesy recovery items are active alongside live records and clearly labeled.
            </span>
          </span>
        </div>
      )}

      {statusMsg && (
        <div
          role={statusMsg.ok ? 'status' : 'alert'}
          className={`rounded-xl border px-4 py-3 text-[13px] font-semibold ${
            statusMsg.ok ? 'border-mint/50 bg-mint/10 text-teal' : 'border-coral/50 bg-coral/10 text-coraltext'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Honest Summary Strip: Explicitly Separates Estimated vs Verified Metrics */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label="Retail Intelligence Summary">
        <div className="panel border-t-2 border-t-coral p-4">
          <div className="eyebrow">Active Stockout Risks</div>
          <div className="stat mt-2 text-coraltext" data-testid="metric-stockout-risks">{sum.activeStockoutRisks}</div>
          <div className="mt-1 text-[11.5px] text-slate">Deterministic velocity baseline</div>
        </div>
        <div className="panel border-t-2 border-t-amber p-4">
          <div className="eyebrow">Near-Expiry Exposure</div>
          <div className="stat mt-2 text-[22px] text-ambertext" data-testid="metric-expiry-value">
            {fmtCurrencyOrUnavailable(sum.nearExpiryValueAtRisk)}
          </div>
          <div className="mt-1 text-[11.5px] text-slate">Estimated retail value at risk</div>
        </div>
        <div className="panel border-t-2 border-t-cobalt p-4">
          <div className="eyebrow">Pending Approvals</div>
          <div className="stat mt-2 text-cobalttext" data-testid="metric-pending-approvals">
            {sum.pendingMarkdownApprovals + sum.pendingRecoveryCases}
          </div>
          <div className="mt-1 text-[11.5px] text-slate">
            {sum.pendingMarkdownApprovals} markdown · {sum.pendingRecoveryCases} recovery
          </div>
        </div>
        <div className="panel border-t-2 border-t-indigoaccent p-4">
          <div className="eyebrow">Open Autopilot Tasks</div>
          <div className="stat mt-2 text-violettext" data-testid="metric-open-tasks">{sum.openAutopilotTasks}</div>
          <div className="mt-1 text-[11.5px] text-slate">Scoped in-store floor tasks</div>
        </div>
        <div className="panel border-t-2 border-t-mint p-4">
          <div className="eyebrow">Verified Waste &amp; Recovery</div>
          <div className="stat mt-2 text-[22px] text-teal" data-testid="metric-verified-impact">
            {fmtCurrencyOrUnavailable(sum.verifiedWasteRescue)}
          </div>
          <div className="mt-1 text-[11.5px] text-slate">
            Verified only · {sum.verifiedRecoveryOutcomes} recovery closed
          </div>
        </div>
      </section>

      {/* Connected Navigation Tabs + Filters + Demo / Run Controls */}
      <section className="panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {(
              [
                ['all', 'All Signals'],
                ['stockout_risk', '1. Stockout Radar'],
                ['markdown_rescue', '2. Markdown Rescue'],
                ['customer_recovery', '3. Promise Recovery'],
                ['store_autopilot', '4. Action Autopilot'],
                ['timeline', '5. TimeLens Outcomes'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                data-testid={`retail-tab-${k}`}
                onClick={() => setTab(k)}
                className={`rounded-lg px-3 py-1.5 text-[12px] font-bold transition ${
                  tab === k ? 'bg-cobalt text-white' : 'bg-elevated/70 text-slate hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {userRole === 'admin' && (
              <select
                aria-label="Filter by store"
                value={storeFilter}
                onChange={(e) => setStoreFilter(e.target.value)}
                className="field !min-h-[34px] !py-1 !text-[12px]"
              >
                <option value="">All Authorized Stores ({stores.length})</option>
                {stores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.store_code} · {st.store_name}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Filter by risk level"
              value={riskFilter}
              onChange={(e) => setRiskFilter(e.target.value)}
              className="field !min-h-[34px] !py-1 !text-[12px]"
            >
              <option value="all">All Risk Levels</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="moderate">Moderate</option>
              <option value="low">Low</option>
              <option value="insufficient_data">Insufficient Data</option>
            </select>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                callApi(
                  'run',
                  { action: 'run_pipeline', storeId: storeFilter || undefined },
                  'Shared retail signal pipeline finished cleanly.',
                )
              }
              data-testid="run-retail-pipeline-btn"
              className="btn !min-h-[34px] !py-1.5 !text-[12px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'run' ? 'animate-spin' : ''}`} aria-hidden />
              Evaluate Signals
            </button>
            {canApprove && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  callApi(
                    'seed',
                    { action: 'seed_demo', storeId: storeFilter || undefined },
                    'End-to-end demo scenario seeded.',
                  )
                }
                data-testid="seed-retail-demo-btn"
                className="btn-ghost !min-h-[34px] !py-1.5 !text-[12px]"
              >
                <Sparkles className="h-3.5 w-3.5 text-ambertext" aria-hidden />
                Load E2E Demo Scenario
              </button>
            )}
          </div>
        </div>
      </section>

      {tab === 'timeline' ? (
        <section className="panel p-5" data-testid="retail-timeline-view">
          <div className="mb-3 flex items-center gap-2 text-[14px] font-extrabold text-ink">
            <History className="h-4 w-4 text-cobalttext" aria-hidden />
            TimeLens Retail Signal, Approval &amp; Outcome Audit Trail
          </div>
          {snapshot.timelineEvents.length === 0 ? (
            <p className="text-[13px] text-slate">
              No TimeLens outcome events linked yet. Evaluate signals or approve a recommendation to start recording end-to-end outcomes.
            </p>
          ) : (
            <ol className="space-y-2.5">
              {snapshot.timelineEvents.map((ev) => (
                <li key={ev.id} className="rounded-lg border border-line bg-elevated/45 px-3.5 py-2.5 text-[12.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-bold uppercase text-cobalttext">{ev.event_type}</span>
                    <span className="text-[11px] text-slate">{ev.created_at.slice(0, 16).replace('T', ' ')} UTC</span>
                  </div>
                  <p className="mt-1 text-ink">{ev.description}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : visibleSignals.length === 0 ? (
        <div className="panel p-8 text-center text-[13px] text-slate">
          No signals match your active filters. Click <b>Evaluate Signals</b> or <b>Load E2E Demo Scenario</b> to run detection.
        </div>
      ) : (
        <section className="space-y-4" aria-label="Unified Risk & Action Feed">
          {visibleSignals.map((sig) => {
            const meta = SIGNAL_META[sig.signal_type] ?? SIGNAL_META.stockout_risk;
            const Icon = meta.Icon;
            const snap = sig.metrics_snapshot ?? {};
            const act = sig.actions;

            return (
              <article key={sig.id} className="panel p-5" data-testid={`retail-signal-card-${sig.signal_type}`}>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${meta.badgeCls}`}>
                        <Icon className="h-3 w-3" aria-hidden />
                        {meta.label}
                      </span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold uppercase ${RISK_CLS[sig.risk_level] ?? RISK_CLS.low}`}>
                        {sig.risk_level.replace('_', ' ')}
                      </span>
                      <span className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-slate">
                        Confidence: {sig.confidence_level}
                      </span>
                      {sig.is_demo && (
                        <span className="rounded-full border border-amber/45 bg-amber/15 px-2 py-0.5 text-[10.5px] font-bold text-ambertext">
                          DEMO DATA
                        </span>
                      )}
                      {sig.customer_tracking_code && (
                        <span className="rounded-full border border-cobalt/35 bg-cobalt/10 px-2 py-0.5 font-mono text-[10.5px] font-bold text-cobalttext">
                          {sig.customer_tracking_code}
                        </span>
                      )}
                    </div>
                    <h2 className="text-[16px] font-extrabold text-ink">{sig.title}</h2>
                    <div className="text-[12px] text-slate">
                      {sig.stores ? `${sig.stores.store_code} · ${sig.stores.store_name}` : sig.store_id}
                      {sig.aisle_zone ? ` · ${sig.aisle_zone}` : ''}
                      {sig.sku ? ` · SKU ${sig.sku}` : ''}
                      {sig.batch_number ? ` · Batch ${sig.batch_number}` : ''}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-bold ${
                        sig.approval_status === 'approved'
                          ? 'border-mint/50 bg-mint/15 text-teal'
                          : sig.approval_status === 'rejected'
                            ? 'border-coral/50 bg-coral/15 text-coraltext'
                            : sig.approval_status === 'pending_approval'
                              ? 'border-amber/50 bg-amber/15 text-ambertext'
                              : 'border-line bg-elevated text-slate'
                      }`}
                    >
                      {sig.approval_status === 'approved' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      ) : sig.approval_status === 'rejected' ? (
                        <XCircle className="h-3.5 w-3.5" aria-hidden />
                      ) : (
                        <Clock className="h-3.5 w-3.5" aria-hidden />
                      )}
                      Approval: {sig.approval_status.replace('_', ' ')}
                    </span>
                  </div>
                </div>

                {/* Telemetry & Rationale Grid */}
                <div className="mt-3 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
                  <div className="space-y-2 text-[13px]">
                    <div>
                      <span className="eyebrow">Why Detected:</span>{' '}
                      <span className="text-ink">{sig.reason}</span>
                    </div>
                    <div>
                      <span className="eyebrow text-cobalttext">Recommended Action:</span>{' '}
                      <span className="font-semibold text-ink">{sig.recommended_action}</span>
                    </div>
                    {sig.signal_type === 'markdown_rescue' && (
                      <div className="rounded-lg border border-line bg-elevated/45 p-2.5 text-[12px]">
                        <div>
                          <b>Price Simulation:</b>{' '}
                          {snap.current_unit_price != null
                            ? `₹${snap.current_unit_price} → ₹${snap.suggested_markdown_price ?? snap.current_unit_price} (${snap.approved_discount_pct ?? snap.suggested_discount_pct ?? 0}% off)`
                            : 'Unit price Not available'}
                          {' · '}
                          <b>Est. Value at Risk:</b> {fmtCurrencyOrUnavailable(snap.estimated_value_at_risk)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate">
                          Estimated only (simulated pricing workflow — requires manager approval).
                        </div>
                      </div>
                    )}
                    {sig.signal_type === 'customer_recovery' && (
                      <div className="rounded-lg border border-cobalt/30 bg-cobalt/5 p-2.5 text-[12px]">
                        <div>
                          <b>Recovery Stage:</b> <span className="font-bold uppercase text-cobalttext">{sig.recovery_status.replace('_', ' ')}</span>
                        </div>
                        {sig.customer_safe_status && (
                          <div className="mt-1 text-slate">
                            <b>Customer-Safe Portal View:</b> “{sig.customer_safe_status}”
                          </div>
                        )}
                      </div>
                    )}
                    {sig.data_limitations && (
                      <div className="text-[11.5px] text-slate">
                        <b>Limitations:</b> {sig.data_limitations}
                      </div>
                    )}
                  </div>

                  {/* Linked Autopilot Task + Approval / Outcome Controls */}
                  <div className="space-y-3 rounded-xl border border-line bg-elevated/45 p-3.5 text-[12px]">
                    {act && (
                      <div className="border-b border-line pb-2.5">
                        <div className="eyebrow text-violettext">Autopilot Floor Task</div>
                        <div className="mt-0.5 font-bold text-ink">{act.title}</div>
                        <div className="mt-0.5 text-[11px] text-slate">
                          Status: <b>{act.status}</b> · Verification: <b>{act.verification_state ?? 'pending'}</b>
                          {act.due_date ? ` · Due ${act.due_date}` : ''}
                        </div>
                      </div>
                    )}

                    {/* Impact Separation: Staff Reported vs Manager Verified */}
                    {sig.verified_impact?.kind === 'manager_verified' ? (
                      <div className="rounded-lg border border-mint/45 bg-mint/10 p-2.5 text-teal">
                        <div className="flex items-center gap-1.5 font-bold">
                          <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
                          Manager Verified Outcome ({sig.verified_impact.verified_by})
                        </div>
                        <div className="mt-0.5 text-[11.5px]">
                          {sig.verified_impact.notes}
                          {sig.verified_impact.waste_saved_value ? ` · Verified Waste Saved: ₹${sig.verified_impact.waste_saved_value}` : ''}
                        </div>
                      </div>
                    ) : sig.actual_impact?.kind === 'reported_by_staff' ? (
                      <div className="rounded-lg border border-amber/40 bg-amber/10 p-2 text-ambertext">
                        <b>Reported Completed (Unverified):</b> {sig.actual_impact.notes}
                      </div>
                    ) : null}

                    {/* Manager Approval Bar */}
                    {canApprove && sig.approval_status === 'pending_approval' && (
                      <div className="space-y-2">
                        {sig.signal_type === 'markdown_rescue' && Number(snap.suggested_discount_pct ?? 0) > 0 && (
                          <label className="flex items-center gap-2 text-[11.5px]">
                            <span>Discount %:</span>
                            <input
                              type="number"
                              min={0}
                              max={80}
                              value={discountOverrides[sig.id] ?? snap.suggested_discount_pct ?? 20}
                              onChange={(e) =>
                                setDiscountOverrides((prev) => ({ ...prev, [sig.id]: Number(e.target.value) }))
                              }
                              className="field !min-h-[28px] w-20 !py-0.5 !text-[12px]"
                            />
                          </label>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              callApi(
                                `app-${sig.id}`,
                                {
                                  action: 'approve_signal',
                                  signalId: sig.id,
                                  markdownDiscountPct: discountOverrides[sig.id],
                                },
                                'Recommendation approved and Autopilot task created.',
                              )
                            }
                            data-testid={`approve-signal-${sig.signal_type}`}
                            className="btn !min-h-[30px] flex-1 !py-1 !text-[11.5px]"
                          >
                            Approve &amp; Dispatch
                            <ArrowRight className="h-3 w-3" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() =>
                              callApi(
                                `rej-${sig.id}`,
                                {
                                  action: 'reject_signal',
                                  signalId: sig.id,
                                  rejectionReason: rejectDrafts[sig.id]?.trim() || 'Not needed at this store right now.',
                                },
                                'Recommendation rejected cleanly.',
                              )
                            }
                            className="btn-ghost !min-h-[30px] !py-1 !text-[11.5px] text-coraltext"
                          >
                            Decline
                          </button>
                        </div>
                        <input
                          value={rejectDrafts[sig.id] ?? ''}
                          onChange={(e) => setRejectDrafts((prev) => ({ ...prev, [sig.id]: e.target.value }))}
                          placeholder="Rejection reason (optional on decline)"
                          className="field !min-h-[28px] w-full !py-0.5 !text-[11.5px]"
                        />
                      </div>
                    )}

                    {/* Task Execution & Verification Bar */}
                    {sig.linked_action_id && sig.verified_impact?.kind !== 'manager_verified' && (
                      <div className="space-y-2 pt-1">
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            value={outcomeNotes[sig.id] ?? ''}
                            onChange={(e) => setOutcomeNotes((prev) => ({ ...prev, [sig.id]: e.target.value }))}
                            placeholder="Outcome / floor note..."
                            className="field !min-h-[28px] w-full !py-0.5 !text-[11.5px]"
                          />
                          <input
                            type="number"
                            min={0}
                            value={wasteSavedInputs[sig.id] ?? ''}
                            onChange={(e) => setWasteSavedInputs((prev) => ({ ...prev, [sig.id]: e.target.value }))}
                            placeholder="Verified saved ₹"
                            className="field !min-h-[28px] w-full !py-0.5 !text-[11.5px]"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {act?.verification_state !== 'completed' && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                callApi(
                                  `exec-${sig.id}`,
                                  {
                                    action: 'complete_execution',
                                    signalId: sig.id,
                                    outcomeNotes: outcomeNotes[sig.id],
                                  },
                                  'Task marked complete; ready for manager verification.',
                                )
                              }
                              data-testid={`complete-task-${sig.signal_type}`}
                              className="btn-ghost !min-h-[30px] flex-1 !py-1 !text-[11.5px]"
                            >
                              Mark Done
                            </button>
                          )}
                          {canApprove && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                callApi(
                                  `ver-${sig.id}`,
                                  {
                                    action: 'verify_outcome',
                                    signalId: sig.id,
                                    outcomeNotes: outcomeNotes[sig.id] || 'Outcome verified in store.',
                                    wasteSavedValue: wasteSavedInputs[sig.id] ? Number(wasteSavedInputs[sig.id]) : undefined,
                                  },
                                  'Manager verification recorded in TimeLens.',
                                )
                              }
                              data-testid={`verify-outcome-${sig.signal_type}`}
                              className="btn !min-h-[30px] flex-1 !py-1 !text-[11.5px]"
                            >
                              Verify Outcome
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}
