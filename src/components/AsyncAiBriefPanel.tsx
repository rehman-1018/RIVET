'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import type { OrchestratedBrief } from '@/lib/ai/orchestrator';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { localizeBrief } from '@/lib/i18n/localize-data';
import { AiBriefPanel } from './AiBriefPanel';

export function AsyncAiBriefPanel({
  userId,
  surface = 'dashboard',
  region,
  store,
  range,
  title,
  compact = false,
}: {
  userId: string;
  surface?: 'dashboard' | 'signals';
  region?: string;
  store?: string;
  range?: string;
  title?: string;
  compact?: boolean;
}) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const heading = title ?? tr.dashboard.aiBriefTitle;
  const scopeKey = `${userId}:${surface}:${region ?? ''}:${store ?? ''}:${range ?? ''}`;
  const [brief, setBrief] = useState<OrchestratedBrief | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const loadBrief = useCallback(
    async (signal: AbortSignal, forceRefresh: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/ai/portfolio-brief', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ surface, region, store, range, refresh: forceRefresh }),
          signal,
        });
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok || !data.ok || !data.brief) {
          setError(data.error ?? 'Unable to load AI brief.');
          setBrief(null);
        } else {
          setBrief(data.brief as OrchestratedBrief);
        }
      } catch {
        if (signal.aborted) return;
        setError('Could not load AI brief due to a network or timeout error.');
        setBrief(null);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [surface, region, store, range],
  );

  useEffect(() => {
    setBrief(null);
    const controller = new AbortController();
    void loadBrief(controller.signal, retryToken > 0);
    return () => controller.abort();
  }, [scopeKey, retryToken, loadBrief]);

  const localizedBrief = useMemo(
    () => (brief ? localizeBrief(brief, locale) : null),
    [brief, locale],
  );

  if (loading) {
    return (
      <section
        className="panel p-5"
        aria-busy="true"
        aria-label={heading}
        data-testid="ai-brief-skeleton"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line pb-3">
          <div className="space-y-1.5">
            <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
              <Sparkles className="h-3.5 w-3.5 animate-pulse" aria-hidden />
              {heading} · {tr.common.loading}
            </div>
            <div className="h-3.5 w-64 animate-pulse rounded bg-elevated/70" />
          </div>
          <div className="h-5 w-24 animate-pulse rounded-full bg-elevated/70" />
        </div>
        <div className={`mt-4 grid gap-3 ${compact ? 'lg:grid-cols-2' : ''}`}>
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-20 animate-pulse rounded-lg border border-line bg-elevated/45" />
          ))}
        </div>
      </section>
    );
  }

  if (error || !localizedBrief) {
    return (
      <section className="panel border-amber/40 bg-amber/10 p-5" aria-label={heading} data-testid="ai-brief-error">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-ambertext" aria-hidden />
            <div>
              <div className="text-[13.5px] font-bold text-ink">{heading}</div>
              <p className="mt-0.5 text-[12.5px] text-slate">{error ?? tr.common.dataLoadErrorTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRetryToken((t) => t + 1)}
            className="btn-ghost !py-1.5 !text-[12px]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            {tr.common.retry}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-1.5">
      <AiBriefPanel brief={localizedBrief} title={heading} compact={compact} locale={locale} />
      <div className="flex justify-end px-1">
        <button
          type="button"
          onClick={() => setRetryToken((t) => t + 1)}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate hover:text-cobalttext"
        >
          <RefreshCw className="h-3 w-3" aria-hidden />
          {tr.common.refresh}
        </button>
      </div>
    </div>
  );
}
