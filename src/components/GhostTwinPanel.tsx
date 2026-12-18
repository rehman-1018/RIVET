'use client';

import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Boxes,
  CheckCircle2,
  FileCheck2,
  Layers,
  Radio,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { GhostTwinContext } from '@/lib/ghost-twin';

export interface ConsensusOverviewProps {
  consensusScore?: number | null;
  consensusConfidence?: string | null;
  consensusBasis?: string | null;
  independentCount?: number | null;
  locationZone?: string | null;
  matchedSku?: string | null;
  matchedBatchNumber?: string | null;
  customerBroadcast?: string | null;
  observedCount: number;
}

export function GhostTwinPanel({
  incidentId,
  initialGhostTwin,
  consensus,
  isManager,
}: {
  incidentId: string;
  initialGhostTwin: GhostTwinContext;
  consensus: ConsensusOverviewProps;
  isManager: boolean;
}) {
  const [gt, setGt] = useState<GhostTwinContext>(initialGhostTwin);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [realConfirmChecked, setRealConfirmChecked] = useState(false);
  const [realReason, setRealReason] = useState('');

  async function refreshContext() {
    const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/ghost-twin`, { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      if (json.ok && json.ghostTwin) setGt(json.ghostTwin as GhostTwinContext);
    }
  }

  async function runAction(key: string, payload: Record<string, unknown>, successText: string) {
    setErr(null);
    setOkMsg(null);
    setBusyKey(key);
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/ghost-twin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErr(json.error || 'Action could not be completed.');
        return;
      }
      await refreshContext();
      setOkMsg(successText);
    } catch {
      setErr('Network error while contacting Ghost Twin service.');
    } finally {
      setBusyKey(null);
    }
  }

  const leadBatch = gt.matches[0] ?? null;
  const latestSim = gt.simulations[0] ?? null;

  return (
    <section className="panel p-5 space-y-4 border-t-2 border-t-cobalt" data-testid="ghost-twin-panel">
      {/* 1. Storm-to-Story Consensus Summary */}
      <div className="space-y-2.5 border-b border-line pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-cobalttext" aria-hidden />
            <h2 className="panel-title">Live Incident Intelligence · Consensus & Ghost Twin</h2>
          </div>
          {consensus.consensusScore != null && (
            <span className="rounded-full border border-cobalt/40 bg-cobalt/15 px-2.5 py-0.5 font-mono text-[11px] font-bold text-cobalttext">
              Consensus: {Math.round(consensus.consensusScore)}/100 ({consensus.consensusConfidence ?? 'low'})
            </span>
          )}
        </div>

        <p className="text-[12.5px] text-ink/90" data-testid="consensus-basis-text">
          {consensus.consensusBasis ??
            `${consensus.observedCount} report(s) consolidated on this canonical incident.`}
        </p>

        <div className="flex flex-wrap gap-2 text-[11.5px]">
          {consensus.locationZone && (
            <span className="rounded-lg border border-line bg-elevated/60 px-2.5 py-1 text-ink">
              Zone: <b>{consensus.locationZone}</b>
            </span>
          )}
          {consensus.matchedSku && (
            <span className="rounded-lg border border-line bg-elevated/60 px-2.5 py-1 font-mono text-ink">
              SKU: <b>{consensus.matchedSku}</b>
            </span>
          )}
          {consensus.matchedBatchNumber && (
            <span className="rounded-lg border border-line bg-elevated/60 px-2.5 py-1 font-mono text-ink">
              Batch: <b>{consensus.matchedBatchNumber}</b>
            </span>
          )}
          <span className="rounded-lg border border-line bg-elevated/60 px-2.5 py-1 text-ink">
            Grouped reports: <b>{consensus.independentCount ?? consensus.observedCount}</b>
          </span>
        </div>

        {consensus.customerBroadcast && (
          <div className="rounded-lg border border-mint/40 bg-mint/10 px-3 py-2 text-[12px] text-ink">
            <span className="font-bold text-teal">Shared Customer Tracking Broadcast: </span>
            {consensus.customerBroadcast}
          </div>
        )}
      </div>

      {err && (
        <div role="alert" className="rounded-lg border border-coral/55 bg-coral/10 px-3 py-2 text-[12.5px] font-semibold text-coraltext">
          {err}
        </div>
      )}
      {okMsg && (
        <div role="status" className="rounded-lg border border-mint/55 bg-mint/10 px-3 py-2 text-[12.5px] font-semibold text-teal">
          {okMsg}
        </div>
      )}

      {/* 2. Blast Radius Heuristic Estimator */}
      <div className="rounded-xl border border-line bg-elevated/45 p-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-bold text-ink">
            <Activity className="h-3.5 w-3.5 text-ambertext" aria-hidden />
            Blast-Radius Estimate
          </div>
          <span className="rounded-full border border-amber/45 bg-amber/15 px-2 py-0.5 text-[10.5px] font-extrabold uppercase text-ambertext">
            Risk: {gt.blastRadius.estimatedRiskLevel} · Confidence: {gt.blastRadius.confidenceLevel}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-[12px]">
          <div className="rounded-lg border border-line/70 bg-surface p-2">
            <div className="eyebrow">Observed Stores</div>
            <div className="mt-0.5 text-[15px] font-extrabold text-ink">{gt.blastRadius.observedAffectedStores}</div>
          </div>
          <div className="rounded-lg border border-line/70 bg-surface p-2">
            <div className="eyebrow">Matched Batches</div>
            <div className="mt-0.5 text-[15px] font-extrabold text-ink">{gt.blastRadius.observedAffectedBatches}</div>
          </div>
          <div className="rounded-lg border border-line/70 bg-surface p-2">
            <div className="eyebrow">Sibling Exposed</div>
            <div className="mt-0.5 text-[15px] font-extrabold text-ink">{gt.blastRadius.potentiallyAffectedStores}</div>
          </div>
          <div className="rounded-lg border border-line/70 bg-surface p-2">
            <div className="eyebrow">Report Rate</div>
            <div className="mt-0.5 text-[15px] font-extrabold text-ink">{gt.blastRadius.reportRatePerHour}/hr</div>
          </div>
        </div>
        <p className="text-[11px] text-slate">
          <b>{gt.blastRadius.disclaimer}</b> {gt.blastRadius.dataLimitations}
        </p>
      </div>

      {/* 3. Ghost Twin SKU/Batch Match & Virtual Quarantine Simulation */}
      {!gt.schemaReady && (
        <p className="text-[12px] text-ambertext">
          Apply <code className="font-mono">20261218000003_live_store_incident_intelligence.sql</code> to persist Ghost Twin simulations.
        </p>
      )}

      {!gt.matchFound ? (
        <div
          data-testid="ghost-twin-no-match"
          className="flex items-start gap-2.5 rounded-xl border border-line bg-elevated/40 p-4 text-[12.5px] text-slate"
        >
          <Boxes className="mt-0.5 h-4 w-4 shrink-0 text-slate" aria-hidden />
          <div>
            <div className="font-bold text-ink">{gt.unavailableReason}</div>
            <p className="mt-0.5 text-[11.5px]">
              RIVET never guesses inventory batch IDs when complaint text lacks verifiable SKU, batch, or product matches.
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-3" data-testid="ghost-twin-batch-card">
          {leadBatch && (
            <div className="rounded-xl border border-cobalt/35 bg-cobalt/10 p-4 space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="eyebrow text-cobalttext">Ghost Twin Potentially Affected Batch</div>
                  <div className="mt-0.5 text-[15px] font-extrabold text-ink">
                    {leadBatch.productName} · <span className="font-mono">{leadBatch.batchNumber}</span>
                  </div>
                </div>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold uppercase ${
                    leadBatch.saleBlocked
                      ? 'border-coral/50 bg-coral/15 text-coraltext'
                      : 'border-mint/45 bg-mint/15 text-teal'
                  }`}
                >
                  Stock: {leadBatch.stockStatus} {leadBatch.saleBlocked ? '(Sale Blocked)' : '(Active)'}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                <div>
                  <dt className="eyebrow">Store</dt>
                  <dd className="font-semibold text-ink">{leadBatch.storeName}</dd>
                </div>
                <div>
                  <dt className="eyebrow">Available Stock</dt>
                  <dd className="font-semibold text-ink">
                    {leadBatch.availableQuantity} {leadBatch.unit}
                  </dd>
                </div>
                <div>
                  <dt className="eyebrow">Supplier</dt>
                  <dd className="font-semibold text-ink">{leadBatch.supplierName}</dd>
                </div>
                <div>
                  <dt className="eyebrow">Expiry Date</dt>
                  <dd className="font-semibold text-ink">{leadBatch.expiryDate}</dd>
                </div>
              </dl>

              <p className="text-[11.5px] text-slate">
                Match signal: {leadBatch.matchReasons.join(' · ')} —{' '}
                <i>Consider a virtual quarantine of this batch pending manager verification.</i>
              </p>

              {isManager && gt.schemaReady && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() =>
                      runAction(
                        'sim',
                        { action: 'simulate', batchId: leadBatch.batchId },
                        `Virtual quarantine simulated for ${leadBatch.batchNumber} (real stock untouched).`,
                      )
                    }
                    className="btn !py-1.5 !text-[12px]"
                    data-testid="simulate-quarantine-btn"
                  >
                    <Layers className="h-3.5 w-3.5" aria-hidden />
                    {busyKey === 'sim' ? 'Simulating…' : 'Simulate Quarantine (Virtual)'}
                  </button>

                  {latestSim && latestSim.status === 'simulated' && (
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction(
                          'confirm-sim',
                          { action: 'confirm_virtual', batchId: leadBatch.batchId },
                          `Virtual quarantine confirmed on ${leadBatch.batchNumber} (real stock still active).`,
                        )
                      }
                      className="btn-violet !py-1.5 !text-[12px]"
                      data-testid="confirm-virtual-btn"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      Confirm Virtual Simulation
                    </button>
                  )}

                  {latestSim && latestSim.dispute_status === 'not_drafted' && (
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() =>
                        runAction(
                          'gen-dispute',
                          { action: 'generate_dispute', simulationId: latestSim.id },
                          'Supplier dispute evidence draft prepared (requires approval; NOT sent).',
                        )
                      }
                      className="btn-ghost !py-1.5 !text-[12px]"
                    >
                      <FileCheck2 className="h-3.5 w-3.5" aria-hidden />
                      Draft Supplier Dispute
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Latest Simulation Impact & Approval-Gated Supplier Dispute Draft */}
          {latestSim && (
            <div className="rounded-xl border border-line bg-surface p-3.5 space-y-2.5 text-[12px]" data-testid="ghost-twin-sim-result">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-ink">
                  Latest Simulation ({latestSim.status.toUpperCase()}) · {latestSim.batch_number}
                </span>
                <span className="rounded border border-mint/45 bg-mint/10 px-2 py-0.5 text-[10.5px] font-bold text-teal">
                  Real stock unchanged ({latestSim.available_quantity_snapshot} {latestSim.unit} active)
                </span>
              </div>
              <p className="text-ink/90">{latestSim.proposed_action}</p>

              {latestSim.dispute_draft && (
                <div className="rounded-lg border border-amber/40 bg-amber/10 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Supplier Dispute Evidence Draft ({latestSim.dispute_status.toUpperCase()})
                    </span>
                    {isManager && latestSim.dispute_status === 'draft' && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            runAction(
                              'approve-dispute',
                              { action: 'approve_dispute', simulationId: latestSim.id },
                              'Supplier dispute draft approved by manager.',
                            )
                          }
                          className="btn !py-1 !px-2.5 !text-[11px]"
                        >
                          Approve Draft
                        </button>
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            runAction(
                              'reject-dispute',
                              { action: 'reject_dispute', simulationId: latestSim.id },
                              'Supplier dispute draft rejected.',
                            )
                          }
                          className="btn-ghost !py-1 !px-2.5 !text-[11px]"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="text-[11.5px] text-ink/90">
                    {String((latestSim.dispute_draft as { summaryNote?: string }).summaryNote ?? '')}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Separate Controlled Real Quarantine (requires explicit manager confirmation + reason) */}
          {isManager && leadBatch && (
            <details className="rounded-xl border border-coral/35 bg-coral/5 p-3 text-[12px]">
              <summary className="cursor-pointer font-bold text-coraltext flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden />
                Controlled Real Quarantine (Modifies Actual Inventory Sale Block)
              </summary>
              <div className="mt-2.5 space-y-2">
                <p className="text-[11.5px] text-slate">
                  Separate from virtual Ghost Twin simulation. Executing real quarantine blocks POS sales on batch{' '}
                  <b>{leadBatch.batchNumber}</b> and writes to <code className="font-mono">inventory_audit_log</code>.
                </p>
                <label className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                  <input
                    type="checkbox"
                    checked={realConfirmChecked}
                    onChange={(e) => setRealConfirmChecked(e.target.checked)}
                  />
                  <span>
                    I confirm I want to {leadBatch.saleBlocked ? 'release quarantine on' : 'block sales on'} real batch{' '}
                    {leadBatch.batchNumber}.
                  </span>
                </label>
                <input
                  type="text"
                  value={realReason}
                  onChange={(e) => setRealReason(e.target.value)}
                  maxLength={300}
                  placeholder="Enter verified inspection reason (min 5 chars)…"
                  className="field w-full"
                />
                <button
                  type="button"
                  disabled={busyKey !== null || !realConfirmChecked || realReason.trim().length < 5}
                  onClick={() =>
                    runAction(
                      'real-quarantine',
                      {
                        action: 'execute_real_quarantine',
                        batchId: leadBatch.batchId,
                        confirmRealQuarantine: realConfirmChecked,
                        revert: leadBatch.saleBlocked,
                        reason: realReason.trim(),
                      },
                      leadBatch.saleBlocked
                        ? `Released real quarantine on ${leadBatch.batchNumber}.`
                        : `Real quarantine applied to ${leadBatch.batchNumber}.`,
                    )
                  }
                  className="btn-ghost border-coral/50 text-coraltext !py-1.5 !text-[11.5px]"
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
                  {leadBatch.saleBlocked ? 'Release Real Quarantine' : 'Execute Controlled Real Quarantine'}
                </button>
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
