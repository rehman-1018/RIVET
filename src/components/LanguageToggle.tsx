'use client';

import { useContext, useEffect, useRef, useTransition } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { Languages } from 'lucide-react';
import {
  LOCALES,
  getTranslations,
  normalizeLocale,
  setClientLocale,
  useRivetLocale,
  type RivetLocale,
} from '@/lib/i18n';

export function LanguageToggle({
  initialLocale = 'en',
  compact = false,
}: {
  initialLocale?: RivetLocale;
  compact?: boolean;
}) {
  const router = useContext(AppRouterContext);
  const [, startTransition] = useTransition();
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locale = useRivetLocale(initialLocale);
  const t = getTranslations(locale);

  useEffect(() => {
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const onChange = (nextRaw: string) => {
    const next = normalizeLocale(nextRaw);
    // Synchronous client state + cookie update (<5ms flip across all interactive UI without blocking)
    setClientLocale(next);
    // Silent non-blocking server re-sync only when user pauses long enough so rapid language switches never stall
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      startTransition(() => {
        router?.refresh();
      });
    }, 350);
  };

  return (
    <label
      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-line bg-elevated/70 px-2 py-1 text-[12px] font-semibold text-ink transition-colors hover:border-cobalt/50"
      title={t.common.languageTooltip}
      data-testid="language-selector"
    >
      <Languages className="h-3.5 w-3.5 shrink-0 text-cobalttext" aria-hidden />
      <span className="sr-only">{t.common.languageLabel}</span>
      <select
        aria-label={t.common.languageLabel}
        value={locale}
        onChange={(e) => onChange(e.target.value)}
        className="cursor-pointer bg-transparent pr-1 text-[12px] font-semibold text-ink outline-none"
      >
        {LOCALES.map((l) => (
          <option key={l.code} value={l.code} className="bg-surface text-ink">
            {compact ? l.native : `${l.native}${l.code !== 'en' ? ` (${l.label})` : ''}`}
          </option>
        ))}
      </select>
    </label>
  );
}
