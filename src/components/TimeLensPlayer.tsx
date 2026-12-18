'use client';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type { StoredEffectiveness, StoredRecurrenceLink } from '@/lib/closed-loop/repo';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Radar,
  CircleDot,
  CheckCircle2,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Paperclip,
  History,
  ListChecks,
  ArrowUpRight,
  SlidersHorizontal,
  Map as MapIcon,
} from 'lucide-react';
import { IndiaGeoMap, type GeoMapItem, type GeoTimelineArc } from './IndiaGeoMap';
import {
  enumLabel,
  formatDateLocalized,
  formatDateTimeLocalized,
  formatHoursLocalized,
  getTranslations,
  tpl,
  useRivetLocale,
  type RivetLocale,
} from '@/lib/i18n';
import { localizeIncidentTitle, localizeStoreName } from '@/lib/i18n/localize-data';
import { getCategoryLabel } from '@/lib/category-labels';
import {
  buildCircularTimeline,
  buildOrbitalDisplayNodes,
  dayEnd,
  findAdjacentRingNode,
  shiftDay,
  type CircularTimelineNode,
  type ZoomWindow,
} from '@/lib/replay';
import { useRivetTheme } from './ThemeToggle';
import { PriorityBadge, SeverityBadge, StatusPill } from './ui';
import type { IncidentRow } from '@/lib/dashboard';

export type ReplayIncident = Pick<
  IncidentRow,
  | 'id'
  | 'title'
  | 'store_name'
  | 'store_code'
  | 'severity'
  | 'first_detected_at'
  | 'is_signal'
  | 'signal_detected_at'
  | 'detection_lead_hours'
  | 'resolved_at'
> & {
  region?: string;
  category?: string;
  department?: string;
  priority?: IncidentRow['priority'];
  status?: string;
  observed_count?: number;
  baseline_count?: number;
  anomaly_score?: number;
  corroboration_score?: number;
  last_observed_at?: string;
};

export interface ReplayFeedbackItem {
  id: string;
  channel: string;
  original_text: string;
  timestamp: string;
  severity: string;
  relation: string;
}

export interface ReplayEvidenceItem {
  id: string;
  kind: string;
  file_name: string;
  description: string;
  status: string;
  created_at: string;
}

export interface ReplayActionItem {
  id: string;
  title: string;
  status: string;
  priority: string;
  due_date: string | null;
}

export interface ReplayHistoryItem {
  id: string;
  event_type: string;
  description: string;
  created_at: string;
}

const KIND = {
  detected: {
    label: 'Cluster detected',
    short: 'Detected',
    Icon: CircleDot,
    tone: 'bg-cobalt/15 text-cobalttext border border-cobalt/35',
  },
  signal: {
    label: 'Signal fired',
    short: 'Signal',
    Icon: Radar,
    tone: 'bg-violetaccent/15 text-violettext border border-violetaccent/40',
  },
  resolved: {
    label: 'Resolved',
    short: 'Resolved',
    Icon: CheckCircle2,
    tone: 'bg-mint/15 text-minttext border border-mint/40',
  },
} as const;

export type EventSemanticKey = 'critical' | 'attention' | 'completed' | 'tracking';

const SEMANTIC_STYLE: Record<
  EventSemanticKey,
  {
    label: string;
    short: string;
    dark: string;
    light: string;
    pillClass: string;
  }
> = {
  critical: {
    label: 'Critical / Very Urgent',
    short: 'Critical',
    dark: '#EF4444',
    light: '#DC2626',
    pillClass: 'border-coral/45 bg-coral/15 text-coraltext',
  },
  attention: {
    label: 'Attention Required',
    short: 'Attention',
    dark: '#EAB308',
    light: '#CA8A04',
    pillClass: 'border-amber/45 bg-amber/15 text-ambertext',
  },
  completed: {
    label: 'Completed / Resolved',
    short: 'Completed',
    dark: '#22C55E',
    light: '#16A34A',
    pillClass: 'border-mint/45 bg-mint/15 text-minttext',
  },
  tracking: {
    label: 'Active Tracking / Neutral',
    short: 'Tracking',
    dark: '#65B5FF',
    light: '#2864B8',
    pillClass: 'border-cobalt/45 bg-cobalt/15 text-cobalttext',
  },
};

export function isIncidentCompletedAsOf(node: Pick<CircularTimelineNode, 'kind' | 'status' | 'resolvedAt'>, asof: string): boolean {
  if (node.kind === 'resolved') return true;
  if (node.resolvedAt) {
    return Date.parse(node.resolvedAt) <= dayEnd(asof);
  }
  const normalized = node.status.toLowerCase();
  return normalized === 'resolved' || normalized === 'closed' || normalized === 'completed';
}

export function classifyEventSemantic(
  node: Pick<CircularTimelineNode, 'kind' | 'severity' | 'priority' | 'status' | 'resolvedAt'>,
  asof: string,
): EventSemanticKey {
  const completed = isIncidentCompletedAsOf(node, asof);
  if (node.kind === 'resolved') return 'completed';
  if (node.kind === 'signal') return 'tracking';
  if (completed) return 'completed';

  if (
    node.severity === 'critical' ||
    node.severity === 'high' ||
    node.priority === 'P1' ||
    node.priority === 'P2'
  ) {
    return 'critical';
  }
  return 'attention';
}

const ORBITAL_TICKS = Array.from({ length: 60 }, (_, idx) => {
  const angle = ((idx * 6 - 90) * Math.PI) / 180;
  const major = idx % 5 === 0;
  const r1 = major ? 231 : 235;
  const r2 = 242;
  return {
    idx,
    major,
    x1: Number((280 + Math.cos(angle) * r1).toFixed(1)),
    y1: Number((280 + Math.sin(angle) * r1).toFixed(1)),
    x2: Number((280 + Math.cos(angle) * r2).toFixed(1)),
    y2: Number((280 + Math.sin(angle) * r2).toFixed(1)),
  };
});

const fmt = (iso: string, locale: RivetLocale = 'en') =>
  formatDateTimeLocalized(iso, locale);

const dayLabel = (d: string, locale: RivetLocale = 'en') =>
  formatDateLocalized(d + 'T00:00:00Z', locale);

const EMPTY_EV: ReplayEvidenceItem[] = [];
const EMPTY_ACT: ReplayActionItem[] = [];
const EMPTY_HIST: ReplayHistoryItem[] = [];
const EMPTY_FB: ReplayFeedbackItem[] = [];
const EMPTY_REC: StoredRecurrenceLink[] = [];

const OrbitalBackdrop = memo(function OrbitalBackdrop({
  isLight,
  palette,
  earliestLabel = 'EARLIEST',
  midpointLabel = 'MIDPOINT',
}: {
  isLight: boolean;
  palette: {
    hubInnerStroke: string;
    hubStroke: string;
    tickMajor: string;
    tickColor: string;
    ringStroke: string;
    ringLabel: string;
    beamLine: string;
  };
  earliestLabel?: string;
  midpointLabel?: string;
}) {
  return (
    <>
      <defs>
        <radialGradient id="tlHubGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={palette.hubInnerStroke} stopOpacity={isLight ? 0.1 : 0.16} />
          <stop offset="60%" stopColor={palette.hubStroke} stopOpacity={isLight ? 0.04 : 0.07} />
          <stop offset="100%" stopColor={palette.hubStroke} stopOpacity="0" />
        </radialGradient>
        <linearGradient id="tlSweepGrad" x1="50%" y1="50%" x2="50%" y2="0%">
          <stop offset="0%" stopColor={palette.beamLine} stopOpacity="0.48" />
          <stop offset="100%" stopColor={palette.hubInnerStroke} stopOpacity="0.06" />
        </linearGradient>
      </defs>

      <circle cx="280" cy="280" r="245" fill="url(#tlHubGlow)" className="pointer-events-none" />

      <g className="pointer-events-none" aria-hidden>
        {ORBITAL_TICKS.map((t) => (
          <line
            key={t.idx}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke={t.major ? palette.tickMajor : palette.tickColor}
            strokeOpacity={t.major ? 0.72 : 0.65}
            strokeWidth={t.major ? 1.4 : 1}
          />
        ))}
      </g>

      <circle cx="280" cy="280" r="210" fill="none" stroke={palette.hubStroke} strokeOpacity="0.34" strokeWidth="1.2" className="pointer-events-none" />
      <circle cx="280" cy="280" r="158" fill="none" stroke={palette.hubInnerStroke} strokeOpacity="0.42" strokeWidth="1.2" strokeDasharray="5 5" className="pointer-events-none" />
      <circle cx="280" cy="280" r="108" fill="none" stroke={palette.tickMajor} strokeOpacity="0.42" strokeWidth="1.15" className="pointer-events-none" />

      <g className="pointer-events-none" aria-hidden>
        <line x1="280" y1="36" x2="280" y2="524" stroke={palette.ringStroke} strokeOpacity="0.45" strokeWidth="1" />
        <line x1="36" y1="280" x2="524" y2="280" stroke={palette.ringStroke} strokeOpacity="0.45" strokeWidth="1" />
        <text x="280" y="24" textAnchor="middle" fill={palette.ringLabel} fontSize="9.5" fontWeight="700" letterSpacing="0.14em">
          {earliestLabel}
        </text>
        <text x="534" y="283" textAnchor="start" fill={palette.ringLabel} fontSize="9.5" fontWeight="700" letterSpacing="0.1em">
          Q2
        </text>
        <text x="280" y="546" textAnchor="middle" fill={palette.ringLabel} fontSize="9.5" fontWeight="700" letterSpacing="0.14em">
          {midpointLabel}
        </text>
        <text x="26" y="283" textAnchor="end" fill={palette.ringLabel} fontSize="9.5" fontWeight="700" letterSpacing="0.1em">
          Q4
        </text>
      </g>
    </>
  );
});

const TimeLensDetailPanel = memo(function TimeLensDetailPanel({
  selectedNode,
  selectedIndex,
  totalNodes,
  asof,
  categoryLabels,
  relatedNodes,
  selEvidence,
  selActions,
  selHistory,
  selFeedback,
  selIncident,
  effectiveness,
  recurrences,
  showAllEvidence,
  showAllActions,
  showAllHistory,
  onToggleEvidence,
  onToggleActions,
  onToggleHistory,
  onStepNode,
  onSelectNode,
  locale = 'en',
}: {
  selectedNode: CircularTimelineNode | null;
  selectedIndex: number;
  totalNodes: number;
  asof: string;
  categoryLabels: Record<string, string>;
  relatedNodes: CircularTimelineNode[];
  selEvidence: ReplayEvidenceItem[];
  selActions: ReplayActionItem[];
  selHistory: ReplayHistoryItem[];
  selFeedback: ReplayFeedbackItem[];
  selIncident?: ReplayIncident;
  effectiveness?: StoredEffectiveness;
  recurrences: StoredRecurrenceLink[];
  showAllEvidence: boolean;
  showAllActions: boolean;
  showAllHistory: boolean;
  onToggleEvidence: () => void;
  onToggleActions: () => void;
  onToggleHistory: () => void;
  onStepNode: (delta: -1 | 1) => void;
  onSelectNode: (id: string) => void;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const kindLabel = (k: keyof typeof KIND) =>
    k === 'detected' ? tr.replay.kindDetected : k === 'signal' ? tr.replay.kindSignal : tr.replay.kindResolved;
  const semLabel = (s: EventSemanticKey) =>
    s === 'critical'
      ? tr.replay.semCritical
      : s === 'attention'
        ? tr.replay.semAttention
        : s === 'completed'
          ? tr.replay.semCompleted
          : tr.replay.semTracking;
  return (
    <section className="panel flex min-w-0 flex-col p-5" data-testid="timelens-detail-panel" aria-label={tr.replay.eventIntelligence}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div>
          <div className="eyebrow text-cobalttext">{tr.replay.eventIntelligence}</div>
          <h2 className="panel-title mt-0.5">
            {selectedNode ? tpl(tr.replay.eventCounter, { current: selectedIndex + 1, total: totalNodes }) : tr.replay.selectNodePrompt}
          </h2>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onStepNode(-1)}
            disabled={totalNodes < 2}
            aria-label={locale === 'en' ? 'Previous event' : tr.replay.prevBtn}
            className="btn-ghost !min-h-[32px] !px-2.5 !py-1 !text-[12px]"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
            {tr.replay.prevBtn}
          </button>
          <button
            type="button"
            onClick={() => onStepNode(1)}
            disabled={totalNodes < 2}
            aria-label={locale === 'en' ? 'Next event' : tr.replay.nextBtn}
            className="btn-ghost !min-h-[32px] !px-2.5 !py-1 !text-[12px]"
          >
            {tr.replay.nextBtn}
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {!selectedNode ? (
        <p className="py-8 text-center text-[13px] text-slate">
          {tr.replay.selectNodePrompt}
        </p>
      ) : (
        <div className="space-y-4">
          <div>
            {(() => {
              const selSemantic = classifyEventSemantic(selectedNode, asof);
              const selSemStyle = SEMANTIC_STYLE[selSemantic];
              const completedAsOf = isIncidentCompletedAsOf(selectedNode, asof);
              return (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    data-testid="timelens-selected-semantic"
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${selSemStyle.pillClass}`}
                  >
                    {semLabel(selSemantic)}
                  </span>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${KIND[selectedNode.kind].tone}`}>
                    {kindLabel(selectedNode.kind)}
                  </span>
                  <PriorityBadge priority={selectedNode.priority as any} locale={locale} />
                  <SeverityBadge severity={selectedNode.severity} locale={locale} />
                  <StatusPill status={completedAsOf ? 'resolved' : selectedNode.status} locale={locale} />
                </div>
              );
            })()}

            <h3 className="mt-2.5 text-[16px] font-extrabold leading-snug text-ink">{selectedNode.title}</h3>
            <div className="mt-1 font-mono text-[11.5px] text-slate">{fmt(selectedNode.at, locale)}</div>

            <Link
              href={`/incidents/${selectedNode.incidentId}`}
              className="mt-2 inline-flex items-center gap-1 text-[12.5px] font-bold text-cobalttext hover:underline"
            >
              {tr.replay.openFullTrace}
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>

          <dl className="grid grid-cols-2 gap-2.5 rounded-xl border border-line bg-elevated/45 p-3.5 text-[12px]">
            <div>
              <dt className="eyebrow">{tr.common.storeLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">{selectedNode.store}</dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.common.regionLabel} / {tr.common.departmentLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {(tr.regions as Record<string, string>)[selectedNode.region] ?? selectedNode.region} · {enumLabel(locale, 'department', selectedNode.department)}
              </dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.common.categoryLabel}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {getCategoryLabel(selectedNode.category, locale) || categoryLabels[selectedNode.category] || selectedNode.category.replace(/_/g, ' ')}
              </dd>
            </div>
            <div>
              <dt className="eyebrow">{tr.common.reportsUnit}</dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {selectedNode.observedCount} {tr.common.reportsUnit}
                {selectedNode.leadHours !== null ? ` · +${formatHoursLocalized(selectedNode.leadHours, locale)}` : ''}
              </dd>
            </div>
          </dl>

          {(effectiveness || recurrences.length > 0) && (
            <div className="rounded-lg border border-cobalt/35 bg-cobalt/10 px-3 py-2 text-[11.5px]">
              {effectiveness && (
                <div className="font-semibold text-ink">
                  {tr.replay.postResStab}{' '}
                  <span className="text-cobalttext">
                    {enumLabel(locale, 'effectiveness', effectiveness.status)}
                  </span>{' '}
                  ({effectiveness.before_count} → {effectiveness.after_count})
                </div>
              )}
              {recurrences.map((rl) => (
                <div key={rl.id} className="mt-1 text-slate">
                  {tr.replay.recurrenceLink} ({rl.review_status}):{' '}
                  <Link href={`/incidents/${rl.prior_incident_id}`} className="font-semibold text-ambertext hover:underline">
                    {rl.prior_title ?? tr.incidents.closedLoop.priorResolved}
                  </Link>{' '}
                  · {rl.days_since_resolution}{tr.common.daysShort}
                </div>
              ))}
            </div>
          )}

          <div>
            <div className="eyebrow mb-1.5 flex items-center gap-1.5">
              <Radar className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
              {tr.replay.connectedEvents} ({relatedNodes.length})
            </div>
            {relatedNodes.length === 0 ? (
              <p className="text-[12px] text-slate">{tr.common.none}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {relatedNodes.slice(0, 6).map((rn) => (
                  <button
                    key={rn.id}
                    type="button"
                    onClick={() => onSelectNode(rn.id)}
                    className="rounded-lg border border-line bg-elevated/60 px-2.5 py-1 text-left text-[11.5px] font-semibold text-ink transition hover:border-cobalt/60 hover:bg-cobalt/10"
                  >
                    <span className="text-cobalttext">{kindLabel(rn.kind)}</span> · {rn.storeCode} · {rn.at.slice(5, 10)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="eyebrow flex items-center gap-1.5">
                <Paperclip className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                {tr.replay.evidenceAttached} ({selEvidence.length})
              </div>
              {selEvidence.length > 0 && (
                <span className="text-[11px] font-semibold text-slate" data-testid="timelens-evidence-count">
                  {showAllEvidence ? selEvidence.length : Math.min(3, selEvidence.length)} / {selEvidence.length}
                </span>
              )}
            </div>
            {selIncident && typeof selIncident.baseline_count === 'number' && typeof selIncident.anomaly_score === 'number' && (
              <div className="mb-2 rounded-lg border border-cobalt/30 bg-cobalt/10 px-3 py-2 text-[11.5px] text-ink">
                <b>{tr.signals.chartSub}:</b> {selIncident.observed_count ?? selectedNode.observedCount} / {selIncident.baseline_count.toFixed(2)} ({selIncident.anomaly_score.toFixed(1)}σ
                {typeof selIncident.corroboration_score === 'number' ? `, ${Math.round(selIncident.corroboration_score * 100)}%` : ''})
              </div>
            )}
            {selFeedback.length > 0 && (
              <div className="mb-2 rounded-lg border border-line bg-elevated/40 p-2.5 text-[11.5px]">
                <div className="eyebrow mb-1 text-cobalttext">{dayLabel(asof, locale)} ({selFeedback.length})</div>
                <ol className="max-h-[125px] space-y-1 overflow-y-auto pr-1">
                  {selFeedback.slice(0, 6).map((fb) => (
                    <li key={fb.id} className="rounded bg-surface px-2 py-1">
                      <span className="font-mono text-[10.5px] text-cobalttext">{fmt(fb.timestamp, locale)}</span>{' '}
                      <span className="font-semibold text-ink">[{enumLabel(locale, 'channel', fb.channel)}]</span>{' '}
                      <span className="text-slate">{fb.original_text.slice(0, 110)}{fb.original_text.length > 110 ? '…' : ''}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {selEvidence.length === 0 ? (
              <p className="text-[12px] text-slate">{tr.common.none}</p>
            ) : (
              <>
                <ul className="space-y-1.5">
                  {(showAllEvidence ? selEvidence : selEvidence.slice(0, 3)).map((ev) => (
                    <li key={ev.id} className="rounded-lg border border-line bg-elevated/40 px-3 py-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">{ev.file_name}</span>
                        <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-bold uppercase text-cobalttext">
                          {enumLabel(locale, 'verification', ev.status)}
                        </span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-slate">{fmt(ev.created_at, locale)}</div>
                      <p className="mt-0.5 text-[11.5px] text-slate">{ev.description}</p>
                    </li>
                  ))}
                </ul>
                {selEvidence.length > 3 && (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px]">
                    <button
                      type="button"
                      onClick={onToggleEvidence}
                      className="font-semibold text-cobalttext hover:underline"
                    >
                      {showAllEvidence ? tr.common.close : `${tr.common.viewAll} (${selEvidence.length})`}
                    </button>
                    <Link href={`/incidents/${selectedNode.incidentId}#resolution`} className="text-slate hover:text-cobalttext hover:underline">
                      {tr.replay.inspectAllFiles}
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="eyebrow flex items-center gap-1.5">
                <ListChecks className="h-3.5 w-3.5 text-ambertext" aria-hidden />
                {tr.replay.correctiveActions} ({selActions.length})
              </div>
              {selActions.length > 0 && (
                <span className="text-[11px] font-semibold text-slate" data-testid="timelens-actions-count">
                  {showAllActions ? selActions.length : Math.min(3, selActions.length)} / {selActions.length}
                </span>
              )}
            </div>
            {selActions.length === 0 ? (
              <p className="text-[12px] text-slate">{tr.common.none}</p>
            ) : (
              <>
                <ul className="space-y-1.5">
                  {(showAllActions ? selActions : selActions.slice(0, 3)).map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-line bg-elevated/40 px-3 py-1.5 text-[12px]">
                      <span className="truncate font-semibold text-ink">{a.title}</span>
                      <StatusPill status={a.status} locale={locale} />
                    </li>
                  ))}
                </ul>
                {selActions.length > 3 && (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px]">
                    <button
                      type="button"
                      onClick={onToggleActions}
                      className="font-semibold text-cobalttext hover:underline"
                    >
                      {showAllActions ? tr.common.close : `${tr.common.viewAll} (${selActions.length})`}
                    </button>
                    <Link href={`/incidents/${selectedNode.incidentId}#assign`} className="text-slate hover:text-cobalttext hover:underline">
                      {tr.replay.manageActions}
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="eyebrow flex items-center gap-1.5">
                <History className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                {tr.replay.investigationHistory} ({selHistory.length})
              </div>
              {selHistory.length > 0 && (
                <span className="text-[11px] font-semibold text-slate" data-testid="timelens-history-count">
                  {showAllHistory ? selHistory.length : Math.min(5, selHistory.length)} / {selHistory.length}
                </span>
              )}
            </div>
            {selHistory.length === 0 ? (
              <p className="text-[12px] text-slate">{tr.common.none}</p>
            ) : (
              <>
                <ol className="max-h-[180px] space-y-1.5 overflow-y-auto pr-1">
                  {(showAllHistory ? selHistory : selHistory.slice(0, 5)).map((h) => (
                    <li key={h.id} className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11.5px]">
                      <div className="flex items-center justify-between text-[10.5px] text-slate">
                        <span className="font-bold uppercase text-cobalttext">{h.event_type.replace(/_/g, ' ')}</span>
                        <span className="font-mono">{fmt(h.created_at, locale)}</span>
                      </div>
                      <div className="mt-0.5 text-ink">{h.description}</div>
                    </li>
                  ))}
                </ol>
                {selHistory.length > 5 && (
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-[11.5px]">
                    <button
                      type="button"
                      onClick={onToggleHistory}
                      className="font-semibold text-cobalttext hover:underline"
                    >
                      {showAllHistory ? tr.common.close : `${tr.common.viewAll} (${selHistory.length})`}
                    </button>
                    <Link href={`/incidents/${selectedNode.incidentId}`} className="text-slate hover:text-cobalttext hover:underline">
                      {tr.replay.fullAuditTrail}
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
});

export function TimeLensPlayer({
  incidents,
  earliest,
  latest,
  initial,
  categoryLabels = {},
  evidenceByIncident = {},
  actionsByIncident = {},
  historyByIncident = {},
  feedbackByIncident = {},
  effectivenessByIncident = {},
  recurrenceByIncident = {},
}: {
  incidents: ReplayIncident[];
  earliest: string;
  latest: string;
  initial: string;
  categoryLabels?: Record<string, string>;
  evidenceByIncident?: Record<string, ReplayEvidenceItem[]>;
  actionsByIncident?: Record<string, ReplayActionItem[]>;
  historyByIncident?: Record<string, ReplayHistoryItem[]>;
  feedbackByIncident?: Record<string, ReplayFeedbackItem[]>;
  effectivenessByIncident?: Record<string, StoredEffectiveness>;
  recurrenceByIncident?: Record<string, StoredRecurrenceLink[]>;
}) {
  const { resolved } = useRivetTheme();
  const isLight = resolved === 'light';
  const activeLocale = useRivetLocale();
  const tr = getTranslations(activeLocale);

  const days = useMemo(() => {
    const out: string[] = [];
    for (let d = earliest; d <= latest; d = shiftDay(d, 1)) out.push(d);
    return out.length ? out : [latest];
  }, [earliest, latest]);

  const initialIdx = Math.max(0, days.indexOf(initial));
  const [idx, setIdx] = useState(initialIdx);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  // Filters
  const [storeFilter, setStoreFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [sevFilter, setSevFilter] = useState('');
  const [priFilter, setPriFilter] = useState('');
  const [zoom, setZoom] = useState<ZoomWindow>('all');

  // Interactive orbital selection & hover
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredNode, setHoveredNode] = useState<CircularTimelineNode | null>(null);
  const [hoveredClusterCount, setHoveredClusterCount] = useState<number>(0);
  const [expandedClusterId, setExpandedClusterId] = useState<string | null>(null);
  const [lensMode, setLensMode] = useState<'orbital' | 'geo'>('orbital');
  const [showAllEvidence, setShowAllEvidence] = useState(false);
  const [showAllActions, setShowAllActions] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );

  // Refs for zero-rerender requestAnimationFrame tracking beam & signal pulses
  const beamRef = useRef<SVGGElement | null>(null);
  const ringOrbitRef = useRef<SVGCircleElement | null>(null);
  const pulsePathsRef = useRef<SVGGElement | null>(null);
  const nodeRefs = useRef<Map<string, SVGGElement>>(new Map());

  const asof = days[Math.min(idx, days.length - 1)] ?? latest;

  const storeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const i of incidents) map.set(i.store_code, `${i.store_code} · ${i.store_name.replace('Demo Mart ', '')}`);
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [incidents]);

  const categoryOptions = useMemo(() => {
    const set = new Set(incidents.map((i) => i.category).filter(Boolean) as string[]);
    return [...set].sort();
  }, [incidents]);

  const normalized = useMemo(
    () =>
      incidents.map((i) => ({
        ...i,
        region: i.region ?? 'Network',
        category: i.category ?? 'other',
        department: i.department ?? 'Store Operations',
        priority: i.priority ?? 'P3',
        system_priority: i.priority ?? 'P3',
        status: i.status ?? 'new',
        store_id: i.id,
        baseline_count: 0,
        anomaly_score: 0,
        corroboration_score: 0,
        priority_score: 0,
        observed_count: i.observed_count ?? 1,
        last_observed_at: i.last_observed_at ?? i.first_detected_at,
        assigned_to: null,
        summary: null,
        priority_reason: null,
        priority_overridden: false,
        verification_status: 'not_submitted',
      })) as IncidentRow[],
    [incidents],
  );

  const timeline = useMemo(
    () =>
      buildCircularTimeline(normalized, asof, earliest, {
        storeCode: storeFilter || undefined,
        category: catFilter || undefined,
        severity: sevFilter || undefined,
        priority: priFilter || undefined,
        zoom,
      }),
    [normalized, asof, earliest, storeFilter, catFilter, sevFilter, priFilter, zoom],
  );

  const displayItems = useMemo(
    () => buildOrbitalDisplayNodes(timeline.nodes, expandedClusterId),
    [timeline.nodes, expandedClusterId],
  );

  const geoTimelineItems = useMemo<GeoMapItem[]>(() => {
    const mapTone = (sem: EventSemanticKey) =>
      sem === 'critical' ? 'critical' : sem === 'attention' ? 'attention' : sem === 'completed' ? 'healthy' : 'tracking';
    const byStore = new Map<
      string,
      { lead: CircularTimelineNode; incidentIds: Set<string>; totalReports: number; worstSev: number }
    >();
    const sevWeight: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
    const kindRank = { detected: 1, signal: 2, resolved: 3 } as const;

    for (const node of timeline.nodes) {
      const code = node.storeCode || node.id;
      const sem = classifyEventSemantic(node, asof);
      const sevScore =
        (sem === 'critical' ? 100 : sem === 'attention' ? 60 : sem === 'tracking' ? 30 : 10) +
        (sevWeight[node.severity] ?? 1) * 4 +
        kindRank[node.kind];
      const existing = byStore.get(code);
      if (!existing) {
        byStore.set(code, {
          lead: node,
          incidentIds: new Set([node.incidentId]),
          totalReports: node.observedCount,
          worstSev: sevScore,
        });
      } else {
        const isNewInc = !existing.incidentIds.has(node.incidentId);
        existing.incidentIds.add(node.incidentId);
        if (isNewInc) existing.totalReports += node.observedCount;
        if (sevScore > existing.worstSev || (sevScore === existing.worstSev && node.id === selectedId)) {
          existing.lead = node;
          existing.worstSev = sevScore;
        }
      }
    }

    return [...byStore.values()].map(({ lead: node, incidentIds, totalReports }) => {
      const shortKind =
        node.kind === 'detected'
          ? tr.replay.kindDetected
          : node.kind === 'signal'
            ? tr.replay.kindSignal
            : tr.replay.kindResolved;
      const displayStore = localizeStoreName(node.store, activeLocale);
      const displayTitle = localizeIncidentTitle(node.title, activeLocale, node.category);
      return {
        id: node.id,
        store_code: node.storeCode,
        store_name: displayStore,
        region: node.region,
        tone: mapTone(classifyEventSemantic(node, asof)),
        headline: `${node.storeCode} · ${displayTitle}`,
        metricBadge: `${enumLabel(activeLocale, 'priority', node.priority)} · ${shortKind}`,
        subline:
          incidentIds.size > 1
            ? `${incidentIds.size} ${tr.common.incidentsUnit} · ${totalReports} ${tr.common.reportsUnit}`
            : `${node.observedCount} ${tr.common.reportsUnit}`,
      };
    });
  }, [timeline.nodes, asof, activeLocale, tr, selectedId]);

  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null;
    if (!mq) return;
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (!playing) return;
    if (idx >= days.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setIdx((i) => Math.min(i + 1, days.length - 1)), 900 / speed);
    return () => clearTimeout(t);
  }, [playing, idx, speed, days.length]);

  // Smooth, leak-free rAF scanner beam & orbital pulse propagation
  useEffect(() => {
    const mqReduced =
      typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || mqReduced || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    let rafId = 0;
    let startTs = 0;

    const tick = (now: number) => {
      if (document.hidden) {
        rafId = 0;
        return;
      }
      if (!startTs) startTs = now;
      const elapsedSec = (now - startTs) / 1000;
      const beamRate = playing ? 36 * speed : 12;
      const angle = (elapsedSec * beamRate) % 360;

      if (beamRef.current) {
        beamRef.current.setAttribute('transform', `rotate(${angle.toFixed(1)} 280 280)`);
      }
      if (ringOrbitRef.current) {
        ringOrbitRef.current.setAttribute('transform', `rotate(${(-angle * 0.4).toFixed(1)} 280 280)`);
      }
      if (pulsePathsRef.current) {
        pulsePathsRef.current.style.strokeDashoffset = String(-((elapsedSec * (playing ? 32 : 16)) % 40));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const onVis = () => {
      if (!document.hidden && !rafId) {
        startTs = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (!document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [reduced, playing, speed]);

  const selectedNode = useMemo(() => {
    if (!timeline.nodes.length) return null;
    if (selectedId) {
      const exact = timeline.nodes.find((n) => n.id === selectedId);
      if (exact) return exact;
    }
    const fresh = [...timeline.nodes].reverse().find((n) => n.isFreshDay);
    return fresh ?? timeline.nodes[timeline.nodes.length - 1];
  }, [timeline.nodes, selectedId]);

  const selectedIndex = selectedNode ? timeline.nodes.findIndex((n) => n.id === selectedNode.id) : -1;

  const selectAndResetExpanded = useCallback((id: string) => {
    setSelectedId(id);
    setShowAllEvidence(false);
    setShowAllActions(false);
    setShowAllHistory(false);
  }, []);

  const stepNode = useCallback(
    (delta: -1 | 1, focusTarget = false) => {
      if (!timeline.nodes.length) return;
      const nextIdx =
        selectedIndex === -1 ? 0 : (selectedIndex + delta + timeline.nodes.length) % timeline.nodes.length;
      const target = timeline.nodes[nextIdx];
      selectAndResetExpanded(target.id);
      if (focusTarget) nodeRefs.current.get(target.id)?.focus();
    },
    [timeline.nodes, selectedIndex, selectAndResetExpanded],
  );

  const handleStepNode = useCallback((delta: -1 | 1) => stepNode(delta), [stepNode]);
  const toggleEvidence = useCallback(() => setShowAllEvidence((v) => !v), []);
  const toggleActions = useCallback(() => setShowAllActions((v) => !v), []);
  const toggleHistory = useCallback(() => setShowAllHistory((v) => !v), []);

  const stepRing = (current: CircularTimelineNode, direction: 'outward' | 'inward') => {
    const next = findAdjacentRingNode(timeline.nodes, current, direction);
    if (!next) return;
    selectAndResetExpanded(next.id);
    nodeRefs.current.get(next.id)?.focus();
  };

  const connectedNodeIds = useMemo(() => {
    const ids = new Set<string>();
    if (!selectedNode) return ids;
    ids.add(selectedNode.id);
    for (const c of timeline.connections) {
      if (c.fromId === selectedNode.id) ids.add(c.toId);
      if (c.toId === selectedNode.id) ids.add(c.fromId);
    }
    return ids;
  }, [timeline.connections, selectedNode]);

  const relatedNodes = useMemo(() => {
    if (!selectedNode) return [];
    return timeline.nodes.filter((n) => n.id !== selectedNode.id && connectedNodeIds.has(n.id));
  }, [timeline.nodes, selectedNode, connectedNodeIds]);

  const activeFiltersCount = [storeFilter, catFilter, sevFilter, priFilter, zoom !== 'all' ? zoom : ''].filter(Boolean).length;
  const resetView = () => {
    setPlaying(false);
    setIdx(initialIdx);
    setStoreFilter('');
    setCatFilter('');
    setSevFilter('');
    setPriFilter('');
    setZoom('all');
    setSelectedId(null);
    setHoveredNode(null);
    setHoveredClusterCount(0);
    setExpandedClusterId(null);
  };

  const atEnd = idx >= days.length - 1;
  const palette = useMemo(
    () =>
      isLight
        ? {
            stageBg: 'bg-[#F5F3ED]',
            hubFill: '#ECE9E0',
            hubStroke: '#213A46',
            hubInnerStroke: '#77858B',
            ringStroke: '#E2E5E0',
            tickColor: '#D6D9D4',
            tickMajor: '#213A46',
            ringLabel: '#77858B',
            arcBase: 'rgba(33, 58, 70, 0.2)',
            arcActive: '#213A46',
            pulseStroke: '#A8E0CF',
            beamFill: 'rgba(33, 58, 70, 0.08)',
            beamLine: '#213A46',
            textMain: '#172D38',
            subMetric: '#77858B',
            nodeRingFill: '#F5F3ED',
          }
        : {
            stageBg: 'bg-[#070D19]',
            hubFill: '#101B30',
            hubStroke: '#3979D8',
            hubInnerStroke: '#65B5FF',
            ringStroke: '#293B56',
            tickColor: '#1E2D45',
            tickMajor: '#65B5FF',
            ringLabel: '#B7C7E0',
            arcBase: 'rgba(101, 181, 255, 0.24)',
            arcActive: '#65B5FF',
            pulseStroke: '#A9C9FF',
            beamFill: 'rgba(57, 121, 216, 0.12)',
            beamLine: '#65B5FF',
            textMain: '#F1F6FF',
            subMetric: '#B7C7E0',
            nodeRingFill: '#070D19',
          },
    [isLight],
  );

  const selEvidence = selectedNode ? evidenceByIncident[selectedNode.incidentId] ?? EMPTY_EV : EMPTY_EV;
  const selActions = selectedNode ? actionsByIncident[selectedNode.incidentId] ?? EMPTY_ACT : EMPTY_ACT;
  const selHistory = selectedNode ? historyByIncident[selectedNode.incidentId] ?? EMPTY_HIST : EMPTY_HIST;
  const selIncident = selectedNode ? incidents.find((i) => i.id === selectedNode.incidentId) : undefined;
  const cutoffMs = dayEnd(asof);
  const selFeedback = useMemo(
    () =>
      selectedNode
        ? (feedbackByIncident[selectedNode.incidentId] ?? EMPTY_FB).filter((fb) => Date.parse(fb.timestamp) <= cutoffMs)
        : EMPTY_FB,
    [selectedNode, feedbackByIncident, cutoffMs],
  );
  const selEffectiveness = selectedNode ? effectivenessByIncident[selectedNode.incidentId] : undefined;
  const selRecurrences = selectedNode ? recurrenceByIncident[selectedNode.incidentId] ?? EMPTY_REC : EMPTY_REC;

  const kindText = (k: keyof typeof KIND) =>
    k === 'detected' ? tr.replay.kindDetected : k === 'signal' ? tr.replay.kindSignal : tr.replay.kindResolved;
  const semText = (s: EventSemanticKey) =>
    s === 'critical'
      ? tr.replay.semCritical
      : s === 'attention'
        ? tr.replay.semAttention
        : s === 'completed'
          ? tr.replay.semCompleted
          : tr.replay.semTracking;

  const geoTimelineArcs = useMemo<GeoTimelineArc[]>(() => {
    const byId = new Map(timeline.nodes.map((n) => [n.id, n]));
    const out: GeoTimelineArc[] = [];
    const seen = new Set<string>();
    const mapTone = (sem: EventSemanticKey): GeoTimelineArc['tone'] =>
      sem === 'critical' ? 'critical' : sem === 'attention' ? 'attention' : sem === 'completed' ? 'healthy' : 'tracking';

    for (const c of timeline.connections) {
      const a = byId.get(c.fromId);
      const b = byId.get(c.toId);
      if (!a || !b || !a.storeCode || !b.storeCode || a.storeCode === b.storeCode) continue;
      const pairKey = [a.storeCode, b.storeCode].sort().join('::');
      if (seen.has(pairKey)) continue;
      seen.add(pairKey);
      out.push({
        id: `conn-${c.id}`,
        fromStoreCode: a.storeCode,
        toStoreCode: b.storeCode,
        tone: mapTone(classifyEventSemantic(a, asof)),
        active: Boolean(selectedNode && (selectedNode.incidentId === a.incidentId || selectedNode.incidentId === b.incidentId)),
      });
      if (out.length >= 16) return out;
    }

    // Supplement with same-category cross-store network timelines when connection arcs are sparse
    const byCategory = new Map<string, CircularTimelineNode[]>();
    for (const n of timeline.nodes) {
      if (!n.storeCode) continue;
      const arr = byCategory.get(n.category) ?? [];
      if (!arr.some((x) => x.storeCode === n.storeCode)) arr.push(n);
      byCategory.set(n.category, arr);
    }
    for (const [, nodesInCat] of byCategory) {
      for (let i = 0; i < nodesInCat.length - 1; i++) {
        const a = nodesInCat[i];
        const b = nodesInCat[i + 1];
        const pairKey = [a.storeCode, b.storeCode].sort().join('::');
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        out.push({
          id: `cat-${a.id}-${b.id}`,
          fromStoreCode: a.storeCode,
          toStoreCode: b.storeCode,
          tone: mapTone(classifyEventSemantic(a, asof)),
          active: Boolean(selectedNode && (selectedNode.category === a.category)),
        });
        if (out.length >= 16) return out;
      }
    }
    return out;
  }, [timeline.connections, timeline.nodes, selectedNode, asof]);

  return (
    <div className="space-y-4">
      {/* Compact Playback, Scrubber & Filter Controls */}
      <section className="panel border-t-2 border-t-cobalt p-4" aria-label={tr.replay.circularLensTitle}>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className="btn"
            data-testid="timelens-play"
            onClick={() => {
              if (atEnd) setIdx(0);
              setPlaying((p) => !p);
            }}
            aria-pressed={playing}
          >
            {playing ? (
              <>
                <Pause className="h-4 w-4" aria-hidden />
                {tr.replay.pause}
              </>
            ) : (
              <>
                <Play className="h-4 w-4" aria-hidden />
                {atEnd ? tr.replay.replay : tr.replay.play}
              </>
            )}
          </button>

          <button
            type="button"
            className="btn-ghost !px-2.5"
            onClick={() => {
              setPlaying(false);
              setIdx((i) => Math.max(0, i - 1));
            }}
            aria-label={tr.replay.prevBtn}
            disabled={idx === 0}
          >
            <SkipBack className="h-4 w-4" />
          </button>

          <button
            type="button"
            className="btn-ghost !px-2.5"
            onClick={() => {
              setPlaying(false);
              setIdx((i) => Math.min(days.length - 1, i + 1));
            }}
            aria-label={tr.replay.nextBtn}
            disabled={atEnd}
          >
            <SkipForward className="h-4 w-4" />
          </button>

          <label className="flex items-center gap-1.5 text-[12px] text-slate">
            {tr.replay.speedLabel}
            <select
              aria-label={tr.replay.speedLabel}
              className="field !min-h-[34px] !py-1 !text-[12px]"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[1, 2, 4].map((s) => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[12px] text-slate">
            {tr.replay.windowLabel}
            <select
              aria-label={tr.replay.windowLabel}
              className="field !min-h-[34px] !py-1 !text-[12px]"
              value={zoom}
              onChange={(e) => setZoom(e.target.value as ZoomWindow)}
            >
              <option value="all">{tr.replay.fullTimeline}</option>
              <option value="14d">{tr.replay.days14}</option>
              <option value="7d">{tr.replay.days7}</option>
              <option value="day">{tr.replay.selectedDay}</option>
            </select>
          </label>

          <button
            type="button"
            onClick={resetView}
            className="btn-ghost !min-h-[34px] !px-3 !py-1 !text-[12px]"
            aria-label={tr.common.reset}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            {tr.common.reset}
          </button>

          <div className="w-full text-left sm:ml-auto sm:w-auto sm:text-right">
            <div className="eyebrow">{tr.replay.activeLensTs}</div>
            <div className="text-[20px] font-extrabold tracking-tight text-cobalttext" aria-live="polite">
              {dayLabel(asof, activeLocale)}
            </div>
          </div>
        </div>

        <div className="mt-3.5">
          <input
            type="range"
            min={0}
            max={Math.max(0, days.length - 1)}
            value={idx}
            onChange={(e) => {
              setPlaying(false);
              setIdx(Number(e.target.value));
            }}
            aria-label={tr.replay.activeLensTs}
            aria-valuetext={dayLabel(asof, activeLocale)}
            className="w-full accent-[#3979D8]"
          />
          <div className="flex justify-between text-[11px] text-slate">
            <span>{tr.replay.windowStart} {dayLabel(timeline.zoomStartDay, activeLocale)}</span>
            <span>{tr.replay.latestObs} {dayLabel(latest, activeLocale)}</span>
          </div>
        </div>

        {/* Store / Category / Severity / Priority Filters */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line/80 pt-3">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-wider text-slate">
            <SlidersHorizontal className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
            {tr.common.filtersAria}
          </span>
          <select
            aria-label={tr.common.storeLabel}
            value={storeFilter}
            onChange={(e) => setStoreFilter(e.target.value)}
            className="field min-w-0 max-w-full flex-1 basis-[140px] !min-h-[36px] !py-1 !text-[12px] sm:flex-initial"
          >
            <option value="">{tr.replay.allStoresOpt}</option>
            {storeOptions.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <select
            aria-label={tr.common.categoryLabel}
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="field min-w-0 max-w-full flex-1 basis-[140px] !min-h-[36px] !py-1 !text-[12px] sm:flex-initial"
          >
            <option value="">{tr.replay.allCatsOpt}</option>
            {categoryOptions.map((c) => (
              <option key={c} value={c}>
                {getCategoryLabel(c, activeLocale) || categoryLabels[c] || c.replace(/_/g, ' ')}
              </option>
            ))}
          </select>

          <select
            aria-label={tr.common.severityLabel}
            value={sevFilter}
            onChange={(e) => setSevFilter(e.target.value)}
            className="field min-w-0 max-w-full flex-1 basis-[120px] !min-h-[36px] !py-1 !text-[12px] sm:flex-initial"
          >
            <option value="">{tr.replay.allSevsOpt}</option>
            {(['critical', 'high', 'medium', 'low'] as const).map((s) => (
              <option key={s} value={s}>
                {enumLabel(activeLocale, 'severity', s)}
              </option>
            ))}
          </select>

          <select
            aria-label={tr.incidents.cols.priority}
            value={priFilter}
            onChange={(e) => setPriFilter(e.target.value)}
            className="field min-w-0 max-w-full flex-1 basis-[120px] !min-h-[36px] !py-1 !text-[12px] sm:flex-initial"
          >
            <option value="">{tr.replay.allPrisOpt}</option>
            {(['P1', 'P2', 'P3', 'P4'] as const).map((p) => (
              <option key={p} value={p}>
                {p} · {enumLabel(activeLocale, 'priority', p)}
              </option>
            ))}
          </select>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={resetView}
              className="text-[12px] font-semibold text-cobalttext hover:underline"
            >
              {tr.common.clear} ({activeFiltersCount})
            </button>
          )}
        </div>
      </section>

      {/* Summary Telemetry Tiles */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={tr.replay.circularLensTitle}>
        {[
          [tr.replay.incidentsKnown, timeline.summary.known, 'border-t-cobalt'],
          [tr.replay.stillOpen, timeline.summary.open, 'border-t-amber'],
          [tr.replay.signalsFired, timeline.summary.signals, 'border-t-violetaccent'],
          [tr.replay.kindResolved, timeline.summary.resolved, 'border-t-mint'],
        ].map(([k, v, border]) => (
          <div key={k as string} className={`panel border-t-2 ${border} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className="stat mt-2">{v}</div>
          </div>
        ))}
      </section>

      {/* Main Split Workspace: Midnight Intelligence Circular Timeline + Event Intelligence Panel */}
      <div className="grid min-w-0 gap-5 xl:grid-cols-[1.35fr_1fr]" style={{ overflowAnchor: 'none' }}>
        <section
          className={`panel relative min-w-0 overflow-hidden p-4 sm:p-5 ${palette.stageBg}`}
          data-testid="timelens-orbital-stage"
          aria-label={tr.replay.orbitalTrackerSub}
        >
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
                <Radar className="h-3.5 w-3.5" aria-hidden />
                {tr.replay.circularLensTitle}
              </div>
              <h2 className="panel-title mt-0.5">
                {tr.replay.orbitalTrackerSub} (
                {timeline.totalMatchingEvents > timeline.nodes.length
                  ? `${timeline.nodes.length} / ${timeline.totalMatchingEvents}`
                  : `${timeline.nodes.length}`}
                )
              </h2>
              <p className="mt-0.5 text-[11px] text-slate">
                {tr.replay.kindDetected} · {tr.replay.kindSignal} · {tr.replay.kindResolved}
              </p>
              {expandedClusterId && (
                <button
                  type="button"
                  onClick={() => setExpandedClusterId(null)}
                  className="mt-1 inline-flex items-center gap-1 rounded-full border border-cobalt/40 bg-cobalt/15 px-2.5 py-0.5 text-[11px] font-semibold text-cobalttext hover:bg-cobalt/25"
                >
                  {tr.replay.collapseBack}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-line bg-surface/90 p-0.5 text-[11.5px]" role="tablist" aria-label={tr.geoMap.orbitalLens}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lensMode === 'orbital'}
                  onClick={() => setLensMode('orbital')}
                  className={`rounded-md px-2.5 py-1 font-semibold transition ${
                    lensMode === 'orbital' ? 'bg-cobalt text-white shadow-card' : 'text-slate hover:text-ink'
                  }`}
                >
                  {tr.geoMap.orbitalLens}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lensMode === 'geo'}
                  onClick={() => setLensMode('geo')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                    lensMode === 'geo' ? 'bg-cobalt text-white shadow-card' : 'text-slate hover:text-ink'
                  }`}
                >
                  <MapIcon className="h-3 w-3" aria-hidden />
                  {tr.geoMap.indiaGeoMap}
                </button>
              </div>
              <div
                className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface/85 px-3 py-1.5 text-[11px] font-semibold text-ink"
                data-testid="timelens-semantic-legend"
                aria-label={tr.geoMap.incidentStatus}
              >
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-coral" aria-hidden /> {tr.replay.semCritical}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-amber" aria-hidden /> {tr.replay.semAttention}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-mint" aria-hidden /> {tr.replay.semCompleted}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-cobalt" aria-hidden /> {tr.replay.semTracking}
              </span>
            </div>
            </div>
          </div>

          {lensMode === 'geo' ? (
            <IndiaGeoMap
              items={geoTimelineItems}
              timelineArcs={geoTimelineArcs}
              selectedId={selectedNode?.id}
              onSelectItem={(item) => selectAndResetExpanded(item.id)}
              dark={!isLight}
              heightClass="min-h-[480px]"
              emptyMessage={`${tr.geoMap.emptyStores} (${dayLabel(asof, activeLocale)})`}
              locale={activeLocale}
            />
          ) : timeline.nodes.length === 0 ? (
            <div className="flex min-h-[460px] flex-col items-center justify-center rounded-xl border border-dashed border-line p-8 text-center">
              <Radar className="h-10 w-10 text-cobalttext opacity-75" aria-hidden />
              <h3 className="mt-3 text-[16px] font-bold text-ink">{tr.replay.emptyTitle}</h3>
              <p className="mt-1 max-w-md text-[13px] text-slate">
                {dayLabel(asof, activeLocale)} · {tr.replay.selectNodePrompt}
              </p>
              <button type="button" onClick={resetView} className="btn mt-4">
                {tr.common.reset}
              </button>
            </div>
          ) : (
            /* Fixed padding below the SVG reserves permanent room for the out-of-flow hover overlay so parent height NEVER shifts */
            <div className="relative mx-auto max-w-[580px] pb-[76px] sm:pb-16">
              <svg
                viewBox="0 0 560 560"
                className="block h-auto w-full select-none overflow-visible"
                role="group"
                aria-label={tr.replay.circularLensTitle}
              >
                <OrbitalBackdrop
                  isLight={isLight}
                  palette={palette}
                  earliestLabel={tr.replay.earliest}
                  midpointLabel={tr.replay.midpoint}
                />

                {/* Rotating subtle orbital reticle */}
                <circle
                  ref={ringOrbitRef}
                  cx="280"
                  cy="280"
                  r="184"
                  fill="none"
                  stroke={palette.hubInnerStroke}
                  strokeOpacity="0.24"
                  strokeWidth="1"
                  strokeDasharray="14 22"
                  className="pointer-events-none"
                />

                {/* Animated Tracking Scanner Beam (rotated on DOM ref via rAF) */}
                <g ref={beamRef} className="pointer-events-none">
                  <path d="M280 280 L280 46 A234 234 0 0 1 346 55 Z" fill={palette.beamFill} />
                  <line x1="280" y1="280" x2="280" y2="44" stroke="url(#tlSweepGrad)" strokeWidth="1.75" />
                </g>

                {/* Related Event Connections (Lifecycle + Real Store Links) */}
                <g className="pointer-events-none" aria-hidden>
                  {timeline.connections.map((c) => {
                    const active = selectedNode && (c.fromId === selectedNode.id || c.toId === selectedNode.id);
                    return (
                      <path
                        key={c.id}
                        d={`M ${c.x1} ${c.y1} Q ${c.cx} ${c.cy} ${c.x2} ${c.y2}`}
                        fill="none"
                        stroke={active ? palette.arcActive : palette.arcBase}
                        strokeWidth={active ? 2.1 : 1}
                        strokeOpacity={active ? 0.95 : c.kind === 'lifecycle' ? 0.6 : 0.35}
                      />
                    );
                  })}
                  {selectedNode && !reduced && (
                    <g ref={pulsePathsRef} strokeDasharray="6 14">
                      {timeline.connections
                        .filter((c) => c.fromId === selectedNode.id || c.toId === selectedNode.id)
                        .map((c) => (
                          <path
                            key={`pulse-${c.id}`}
                            d={`M ${c.x1} ${c.y1} Q ${c.cx} ${c.cy} ${c.x2} ${c.y2}`}
                            fill="none"
                            stroke={palette.pulseStroke}
                            strokeWidth="2.1"
                            strokeLinecap="round"
                          />
                        ))}
                    </g>
                  )}
                </g>

                {/* Central Intelligence Hub */}
                <g className="pointer-events-none">
                  <circle cx="280" cy="280" r="66" fill={palette.hubFill} stroke={palette.hubStroke} strokeWidth="1.9" strokeOpacity="0.85" />
                  <circle cx="280" cy="280" r="56" fill="none" stroke={palette.hubInnerStroke} strokeOpacity="0.55" strokeWidth="1" strokeDasharray="3 4" />
                  <circle cx="280" cy="280" r="46" fill="none" stroke={palette.tickMajor} strokeOpacity="0.35" strokeWidth="0.9" />
                  <text x="280" y="262" textAnchor="middle" fill={palette.tickMajor} fontSize="9.5" fontWeight="800" letterSpacing="0.18em">
                    RIVET · LENS
                  </text>
                  <text x="280" y="285" textAnchor="middle" fill={palette.textMain} fontSize="18" fontWeight="800">
                    {timeline.summary.open} {tr.common.open}
                  </text>
                  <text x="280" y="303" textAnchor="middle" fill={palette.subMetric} fontSize="10.5" fontWeight="700">
                    {timeline.summary.signals} {tr.common.signalsUnit} · {timeline.summary.resolved} {tr.replay.kindResolved}
                  </text>
                </g>

                {/* Interactive Circular Event Nodes & Smart Orbital Clusters */}
                {displayItems.map((item) => {
                  if (item.isCluster) {
                    const rep = item.representative;
                    const semantic = classifyEventSemantic(rep, asof);
                    const semStyle = SEMANTIC_STYLE[semantic];
                    const nodeColor = isLight ? semStyle.light : semStyle.dark;
                    const orbR = Math.min(15, 9 + Math.floor(Math.log2(item.nodes.length)));
                    return (
                      <g
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        data-testid="timelens-cluster"
                        aria-label={`Expand ${item.nodes.length} clustered events on ${item.ring} ring, top priority ${rep.title}`}
                        className="cursor-pointer outline-none"
                        onClick={() => {
                          setExpandedClusterId(item.id);
                          selectAndResetExpanded(rep.id);
                        }}
                        onMouseEnter={() => {
                          setHoveredNode(rep);
                          setHoveredClusterCount(item.nodes.length);
                        }}
                        onMouseLeave={() => {
                          setHoveredNode((prev) => (prev?.id === rep.id ? null : prev));
                          setHoveredClusterCount(0);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setExpandedClusterId(item.id);
                            selectAndResetExpanded(rep.id);
                          }
                        }}
                      >
                        <circle cx={item.x} cy={item.y} r={orbR + 7} fill="transparent" />
                        <circle
                          cx={item.x}
                          cy={item.y}
                          r={orbR + 3.5}
                          fill={nodeColor}
                          fillOpacity="0.18"
                          stroke={nodeColor}
                          strokeOpacity="0.65"
                          strokeWidth="1.2"
                          className="pointer-events-none"
                        />
                        <circle
                          cx={item.x}
                          cy={item.y}
                          r={orbR}
                          fill={nodeColor}
                          stroke={palette.nodeRingFill}
                          strokeWidth="1.6"
                          className="pointer-events-none"
                        />
                        <text
                          x={item.x}
                          y={item.y + 3.2}
                          textAnchor="middle"
                          fill="#FFFFFF"
                          fontSize="9"
                          fontWeight="800"
                          className="pointer-events-none select-none"
                        >
                          {item.nodes.length}
                        </text>
                      </g>
                    );
                  }

                  const node = item.representative;
                  const isSelected = selectedNode?.id === node.id;
                  const isConnected = connectedNodeIds.has(node.id);
                  const isHovered = hoveredNode?.id === node.id;
                  const semantic = classifyEventSemantic(node, asof);
                  const semStyle = SEMANTIC_STYLE[semantic];
                  const nodeColor = isLight ? semStyle.light : semStyle.dark;
                  const dotR = isSelected ? 7.8 : isHovered ? 6.8 : node.isFreshDay ? 5.8 : 4.8;

                  return (
                    <g
                      key={node.id}
                      ref={(el) => {
                        if (el) nodeRefs.current.set(node.id, el);
                        else nodeRefs.current.delete(node.id);
                      }}
                      role="button"
                      tabIndex={0}
                      data-testid="timelens-node"
                      data-ring={node.ring}
                      data-semantic={semantic}
                      aria-pressed={isSelected}
                      aria-label={`${semText(semantic)} (${kindText(node.kind)}): ${node.title} · ${node.storeCode} (${fmt(node.at, activeLocale)})`}
                      className="cursor-pointer outline-none"
                      onClick={() => selectAndResetExpanded(node.id)}
                      onMouseEnter={() => {
                        setHoveredClusterCount(0);
                        setHoveredNode((prev) => (prev?.id === node.id ? prev : node));
                      }}
                      onMouseLeave={() => setHoveredNode((prev) => (prev?.id === node.id ? null : prev))}
                      onFocus={() => {
                        setHoveredClusterCount(0);
                        setHoveredNode(node);
                      }}
                      onBlur={() => setHoveredNode((prev) => (prev?.id === node.id ? null : prev))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectAndResetExpanded(node.id);
                        } else if (e.key === 'ArrowRight') {
                          e.preventDefault();
                          stepNode(1, true);
                        } else if (e.key === 'ArrowLeft') {
                          e.preventDefault();
                          stepNode(-1, true);
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          stepRing(node, 'outward');
                        } else if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          stepRing(node, 'inward');
                        }
                      }}
                    >
                      {/* Fixed-size stable hit-target circle (touch-friendly radius without shifting visual dot geometry) */}
                      <circle cx={item.x} cy={item.y} r="18" fill="transparent" />

                      {/* Purely visual layers use pointer-events-none so hover geometry never shifts under cursor */}
                      {(isSelected || isConnected || node.isFreshDay || isHovered) && (
                        <circle
                          cx={item.x}
                          cy={item.y}
                          r={isSelected ? 14 : 10.5}
                          fill={nodeColor}
                          fillOpacity={isSelected ? 0.22 : 0.13}
                          stroke={isSelected ? palette.tickMajor : nodeColor}
                          strokeOpacity={isSelected ? 0.95 : 0.5}
                          strokeWidth={isSelected ? 1.6 : 1}
                          className="pointer-events-none"
                        />
                      )}
                      <circle
                        cx={item.x}
                        cy={item.y}
                        r={dotR}
                        fill={nodeColor}
                        stroke={palette.nodeRingFill}
                        strokeWidth={isSelected ? 2 : 1.3}
                        className="pointer-events-none"
                      />
                      {(isSelected || isHovered) && (
                        <text
                          x={item.x}
                          y={item.y - 14}
                          textAnchor="middle"
                          fill={palette.textMain}
                          fontSize="10"
                          fontWeight="800"
                          letterSpacing="0.06em"
                          className="pointer-events-none select-none"
                        >
                          {node.storeCode}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* Out-of-flow Hover Preview Strip: anchored in reserved space so hover NEVER causes layout shift, blur, or scroll jump */}
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[66px] overflow-hidden sm:h-[56px]"
                aria-live="polite"
              >
                {hoveredNode ? (
                  <div
                    role="status"
                    data-testid="timelens-hover-preview"
                    className="flex h-full flex-col justify-center rounded-xl border border-cobalt/45 bg-surface px-3.5 py-2 text-[12px] shadow-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-bold text-ink">
                        {hoveredClusterCount > 1 ? `(${hoveredClusterCount}) ` : ''}
                        {hoveredNode.title}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-cobalttext">{fmt(hoveredNode.at, activeLocale)}</span>
                    </div>
                    <div className="truncate text-[11.5px] text-slate">
                      {hoveredClusterCount > 1
                        ? `${hoveredNode.store} · ${hoveredClusterCount}`
                        : `${hoveredNode.store} · ${semText(classifyEventSemantic(hoveredNode, asof))} · ${kindText(hoveredNode.kind)} · ${enumLabel(activeLocale, 'priority', hoveredNode.priority)} (${enumLabel(activeLocale, 'severity', hoveredNode.severity)})`}
                    </div>
                  </div>
                ) : selectedNode ? (
                  <div
                    role="status"
                    data-testid="timelens-selected-preview"
                    className="flex h-full flex-col justify-center rounded-xl border border-line bg-elevated/60 px-3.5 py-2 text-[12px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-bold text-ink">{selectedNode.title}</span>
                      <span className="shrink-0 font-mono text-[11px] text-cobalttext">{fmt(selectedNode.at, activeLocale)}</span>
                    </div>
                    <div className="truncate text-[11.5px] text-slate">
                      {selectedNode.store} · {kindText(selectedNode.kind)} · ←/→ · ↑/↓
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center rounded-xl border border-line/60 bg-elevated/45 px-3 text-[11.5px] text-slate">
                    {tr.replay.selectNodePrompt}
                  </div>
                )}
              </div>
            </div>
          )}

          {timeline.totalMatchingEvents > timeline.nodes.length && (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-center text-[11.5px] text-slate" data-testid="timelens-orbital-cap">
              <span>
                {timeline.nodes.length} / {timeline.totalMatchingEvents}
              </span>
              {zoom !== '7d' && (
                <button type="button" onClick={() => setZoom('7d')} className="font-semibold text-cobalttext underline">
                  {tr.replay.focus7Days}
                </button>
              )}
              {zoom !== 'day' && (
                <button type="button" onClick={() => setZoom('day')} className="font-semibold text-cobalttext underline">
                  {tr.replay.focusSelectedDay}
                </button>
              )}
            </div>
          )}
        </section>

        {/* Right: Detailed Event Intelligence Panel (memoized so orbital hover never re-renders lists) */}
        <TimeLensDetailPanel
          selectedNode={selectedNode}
          selectedIndex={selectedIndex}
          totalNodes={timeline.nodes.length}
          asof={asof}
          categoryLabels={categoryLabels}
          relatedNodes={relatedNodes}
          selEvidence={selEvidence}
          selActions={selActions}
          selHistory={selHistory}
          selFeedback={selFeedback}
          selIncident={selIncident}
          effectiveness={selEffectiveness}
          recurrences={selRecurrences}
          showAllEvidence={showAllEvidence}
          showAllActions={showAllActions}
          showAllHistory={showAllHistory}
          onToggleEvidence={toggleEvidence}
          onToggleActions={toggleActions}
          onToggleHistory={toggleHistory}
          onStepNode={handleStepNode}
          onSelectNode={selectAndResetExpanded}
          locale={activeLocale}
        />
      </div>
    </div>
  );
}
