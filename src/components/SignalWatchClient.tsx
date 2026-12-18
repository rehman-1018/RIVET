'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { Clock3, Layers, Lightbulb, Radar, Sparkles, ArrowUpRight, Eye } from 'lucide-react';
import type { IncidentRow } from '@/lib/dashboard';
import type { Evidence } from '@/lib/signals';
import { BaselineBar, ScoreMeter } from './SignalViz';
import { SeverityBadge, StatusPill, fmtDateTime, fmtHours } from './ui';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { localizeRecommendedAction, localizeStoreName } from '@/lib/i18n/localize-data';

export interface SignalItem {
  row: IncidentRow;
  label: string;
  recommendation: string;
  evidence: Evidence[];
}

export function InspectSignalButton({ id }: { id: string }) {
  const tr = getTranslations(useRivetLocale());
  return (
    <button
      type="button"
      onClick={() => {
        window.dispatchEvent(new CustomEvent('rivet:select-signal', { detail: id }));
        if (window.innerWidth < 1280) {
          document.getElementById('signal-inspector')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }
      }}
      className="btn-ghost !py-1.5 !text-[12px]"
    >
      <Eye className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
      {tr.common.inspect}
    </button>
  );
}

export const SignalAnomalyChart = dynamic(
  () => import('./SignalAnomalyChartImpl').then((m) => m.SignalAnomalyChartImpl),
  {
    ssr: false,
    loading: () => <div className="h-[210px] animate-pulse rounded-lg bg-elevated/45" aria-hidden="true" />,
  },
);

export function SignalInspectorPanel({ items }: { items: SignalItem[] }) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const [selectedId, setSelectedId] = useState<string | undefined>(items[0]?.row.id);
  const [pulse, setPulse] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setSelectedId((prev) => (prev && items.some((i) => i.row.id === prev) ? prev : items[0]?.row.id));
    const onSelect = (e: Event) => {
      setSelectedId((e as CustomEvent<string>).detail);
      setPulse(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setPulse(false), 600);
    };
    window.addEventListener('rivet:select-signal', onSelect);
    return () => {
      window.removeEventListener('rivet:select-signal', onSelect);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [items]);

  const item = items.find((i) => i.row.id === selectedId) ?? items[0];
  if (!item) return null;

  const r = item.row;
  const ev = item.evidence;
  const channels = [...new Set(ev.map((e) => e.channel))];

  return (
    <aside
      id="signal-inspector"
      className={`panel min-w-0 p-5 transition-all xl:sticky xl:top-[140px] ${
        pulse ? 'ring-2 ring-cobalt/60' : ''
      }`}
      aria-label={tr.signals.inspectorTitle}
    >
      <div className="flex items-start justify-between gap-2 border-b border-line pb-4">
        <div className="min-w-0">
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {tr.signals.inspectorTitle}
          </div>
          <h2 className="mt-1 text-[21px] font-extrabold leading-tight text-ink">{item.label}</h2>
          <div className="mt-1 text-[12px] text-slate">
            {localizeStoreName(r.store_name, locale)} ({r.store_code}) · {tr.regions[r.region] ?? r.region} · {tr.enums.department[r.department] ?? r.department}
          </div>
        </div>
        <SeverityBadge locale={locale} severity={r.severity} />
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-elevated/55 px-3 py-2 text-[12px]">
        <StatusPill locale={locale} status={r.status} />
        <span className="flex items-center gap-1 text-slate">
          <Clock3 className="h-3.5 w-3.5" aria-hidden />
          {fmtDateTime(r.signal_detected_at, locale)}
        </span>
      </div>

      <div className="mt-4 space-y-3 rounded-lg border border-line bg-elevated/40 p-3.5">
        <BaselineBar locale={locale} observed={r.observed_count} expected={r.baseline_count} />
        <div className="flex flex-wrap gap-4 border-t border-line/60 pt-2.5">
          <ScoreMeter
            value={r.anomaly_score}
            max={6}
            label={tr.signals.howUnusual}
            text={`${r.anomaly_score.toFixed(1)}σ${r.anomaly_score >= 5.95 ? '+' : ''}`}
          />
          <ScoreMeter value={r.corroboration_score} label={tr.signals.corroboratedSources} />
        </div>
        <div className="flex items-center gap-1.5 text-[11.5px] text-slate">
          <Layers className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
          {channels.length
            ? `${channels.length} ${tr.scout.channelsLabel}: ${channels.map((ch) => tr.enums.channel[ch] ?? ch.replace('_', ' ')).join(', ')}`
            : tr.signals.noChannels}
        </div>
      </div>

      <div className="mt-4">
        <div className="eyebrow mb-2">{tr.signals.supportingFeedback} ({ev.length})</div>
        {ev.length === 0 ? (
          <p className="text-[12px] text-slate">{tr.scout.noLinkedFeedback}</p>
        ) : (
          <ul className="space-y-2">
            {ev.map((e, idx) => (
              <li key={idx} className="rounded-lg border-l-2 border-l-cobalt bg-elevated/55 px-3 py-2 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold uppercase tracking-wider text-slate">
                  <span>
                    {tr.enums.channel[e.channel] ?? e.channel.replace('_', ' ')} · {fmtDateTime(e.timestamp, locale)}
                  </span>
                  {e.language && (
                    <span className="rounded-full border border-cobalt/35 bg-cobalt/10 px-2 py-0.5 text-[10px] font-bold text-cobalttext">
                      {e.language}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-ink/95">{e.original_text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-4 flex items-start gap-2 rounded-lg border border-violetaccent/35 bg-violetaccent/10 px-3 py-2.5 text-[12.5px]">
        <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-violettext" aria-hidden />
        <div>
          <span className="text-[10.5px] font-bold uppercase tracking-wider text-violettext">
            {tr.signals.suggestedPlaybook}
          </span>
          <p className="mt-0.5 text-ink/90">{item.recommendation}</p>
        </div>
      </div>

      <div className="mt-4 space-y-2 border-t border-line pt-3">
        <div className="text-[11.5px] text-slate">
          {r.detection_lead_hours === null ? (
            tr.signals.leadPending
          ) : (
            <>
              {tr.signals.leadTitle} <b className="text-ink">{fmtHours(r.detection_lead_hours, locale)}</b>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/incidents/${r.id}`} className="btn !py-1.5 !text-[12px]">
            <Radar className="h-3.5 w-3.5" aria-hidden />
            {tr.common.investigate}
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
          <Link href={`/incidents/${r.id}#assign`} className="btn-ghost !py-1.5 !text-[12px]">
            {tr.signals.assignOwnerBtn}
          </Link>
          <Link href={`/incidents/${r.id}#actions`} className="btn-ghost !py-1.5 !text-[12px]">
            {tr.signals.createActionBtn}
          </Link>
        </div>
      </div>
    </aside>
  );
}
