import Link from 'next/link';
import { ArrowRight, Boxes, Radio, ShieldCheck } from 'lucide-react';
import { PriorityBadge, StatusPill, fmtDateTime } from './ui';

export interface LiveIntelligenceIncidentItem {
  id: string;
  title: string;
  storeName: string;
  locationZone: string | null;
  matchedSku: string | null;
  matchedBatchNumber: string | null;
  observedCount: number;
  consensusScore: number | null;
  consensusConfidence: string | null;
  consensusBasis: string | null;
  firstReportedAt: string;
  latestReportedAt: string;
  ownerName: string;
  status: string;
  priority: string;
  severity: string;
  nextAction: string;
}

export function LiveIntelligenceCard({
  incidents,
  simulationCount,
  awaitingEvidenceCount,
}: {
  incidents: LiveIntelligenceIncidentItem[];
  simulationCount: number;
  awaitingEvidenceCount: number;
}) {
  const totalGroupedReports = incidents.reduce((sum, item) => sum + item.observedCount, 0);
  const matchedBatchCount = incidents.filter((item) => Boolean(item.matchedBatchNumber || item.matchedSku)).length;
  const activeOwnerCount = new Set(incidents.filter((item) => item.ownerName !== 'Unassigned').map((i) => i.ownerName)).size;

  return (
    <section
      className="panel mb-6 p-5 border-t-2 border-t-cobalt"
      aria-label="Live Store Incident Intelligence"
      data-testid="live-store-intelligence-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-cobalttext" aria-hidden />
            <h2 className="panel-title">Live Store Incident Intelligence</h2>
          </div>
          <p className="mt-0.5 text-[12.5px] text-slate">
            Connected vertical slice: QR consensus clustering → Ghost Twin batch matching → Proof-of-Fix verification → TimeLens.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/replay" className="btn-ghost !py-1.5 !text-[12px]">
            Open Time Lens <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Consensus Incidents</div>
          <div className="mt-1 text-[20px] font-extrabold text-ink">{incidents.length}</div>
        </div>
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Reports Grouped</div>
          <div className="mt-1 text-[20px] font-extrabold text-cobalttext">{totalGroupedReports}</div>
        </div>
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Matched Batches</div>
          <div className="mt-1 text-[20px] font-extrabold text-ink">{matchedBatchCount}</div>
        </div>
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Virtual Quarantines</div>
          <div className="mt-1 text-[20px] font-extrabold text-violettext">{simulationCount}</div>
        </div>
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Awaiting Evidence</div>
          <div className="mt-1 text-[20px] font-extrabold text-ambertext">{awaitingEvidenceCount}</div>
        </div>
        <div className="rounded-xl border border-line bg-elevated/55 p-3">
          <div className="eyebrow">Active Owners</div>
          <div className="mt-1 text-[20px] font-extrabold text-teal">{activeOwnerCount}</div>
        </div>
      </div>

      {incidents.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-line bg-elevated/35 p-4 text-[12.5px] text-slate">
          No active live consensus cards yet. Corroborating QR or portal complaints will group into canonical incident cards here in real time.
        </div>
      ) : (
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          {incidents.slice(0, 4).map((inc) => (
            <Link
              key={inc.id}
              href={`/incidents/${inc.id}`}
              className="group rounded-xl border border-line bg-surface p-4 transition-colors hover:border-cobalt/50"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-ink group-hover:text-cobalttext">{inc.title}</span>
                <div className="flex items-center gap-1.5">
                  <PriorityBadge priority={inc.priority as any} />
                  <StatusPill status={inc.status as any} />
                </div>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px] text-slate">
                <span><b>{inc.storeName}</b></span>
                {inc.locationZone && <span>· {inc.locationZone}</span>}
                {(inc.matchedBatchNumber || inc.matchedSku) && (
                  <span className="inline-flex items-center gap-1 rounded bg-cobalt/10 px-1.5 py-0.5 font-mono text-cobalttext">
                    <Boxes className="h-3 w-3" aria-hidden />
                    {inc.matchedBatchNumber ?? inc.matchedSku}
                  </span>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <span className="text-ink">
                  <b>{inc.observedCount}</b> report(s) · Owner: <b>{inc.ownerName}</b>
                </span>
                {inc.consensusScore !== null && (
                  <span className="font-mono font-bold text-cobalttext">
                    Consensus {Math.round(inc.consensusScore)}/100 ({inc.consensusConfidence ?? 'low'})
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate">
                <span>First: {fmtDateTime(inc.firstReportedAt)} · Latest: {fmtDateTime(inc.latestReportedAt)}</span>
                <span className="inline-flex items-center gap-1 font-semibold text-teal">
                  <ShieldCheck className="h-3 w-3" aria-hidden />
                  {inc.nextAction}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
