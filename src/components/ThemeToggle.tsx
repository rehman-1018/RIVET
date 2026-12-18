'use client';
import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

function resolveTheme(pref: ThemePreference): ResolvedTheme {
  if (pref === 'light' || pref === 'dark') return pref;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function readStoredPreference(): ThemePreference {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.themePref;
    if (attr === 'dark' || attr === 'light' || attr === 'system') return attr;
  }
  try {
    const saved = localStorage.getItem('rivet.theme');
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  } catch {
    /* storage unavailable */
  }
  return document?.documentElement?.dataset?.theme === 'light' ? 'light' : 'dark';
}

export function useRivetTheme(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setTheme: (next: ThemePreference) => void;
  cycle: () => void;
} {
  const [preference, setPreference] = useState<ThemePreference>('dark');
  const [resolved, setResolved] = useState<ResolvedTheme>('dark');

  useEffect(() => {
    const sync = () => {
      const pref = readStoredPreference();
      const res = resolveTheme(pref);
      document.documentElement.dataset.theme = res;
      document.documentElement.dataset.themePref = pref;
      setPreference(pref);
      setResolved(res);
    };
    sync();

    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSystem = () => {
      if (readStoredPreference() === 'system') sync();
    };
    mq?.addEventListener?.('change', onSystem);
    window.addEventListener('rivet:theme', sync);
    return () => {
      mq?.removeEventListener?.('change', onSystem);
      window.removeEventListener('rivet:theme', sync);
    };
  }, []);

  const setTheme = (next: ThemePreference) => {
    const res = resolveTheme(next);
    document.documentElement.dataset.theme = res;
    document.documentElement.dataset.themePref = next;
    try {
      localStorage.setItem('rivet.theme', next);
    } catch {
      /* storage unavailable */
    }
    setPreference(next);
    setResolved(res);
    window.dispatchEvent(new CustomEvent('rivet:theme', { detail: { preference: next, resolved: res } }));
  };

  const cycle = () => {
    const order: ThemePreference[] = ['dark', 'light', 'system'];
    const idx = order.indexOf(preference);
    setTheme(order[(idx + 1) % order.length]);
  };

  return { preference, resolved, setTheme, cycle };
}

import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';

export function ThemeToggle({ showLabel = false, segmented = false }: { showLabel?: boolean; segmented?: boolean }) {
  const { preference, resolved, setTheme, cycle } = useRivetTheme();
  const tr = getTranslations(useRivetLocale());
  const options: { value: ThemePreference; label: string; Icon: typeof Moon }[] = [
    { value: 'dark', label: tr.chrome.theme.dark, Icon: Moon },
    { value: 'light', label: tr.chrome.theme.light, Icon: Sun },
    { value: 'system', label: tr.chrome.theme.system, Icon: Monitor },
  ];

  if (segmented) {
    return (
      <div
        role="group"
        aria-label={tr.chrome.theme.colorTheme}
        data-testid="theme-selector"
        className="inline-flex rounded-lg border border-line bg-elevated/80 p-0.5"
      >
        {options.map(({ value, label, Icon }) => {
          const active = preference === value;
          return (
            <button
              key={value}
              type="button"
              onClick={() => setTheme(value)}
              aria-pressed={active}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                active
                  ? 'bg-cobalt text-white shadow-card'
                  : 'text-slate hover:text-ink'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  const ActiveIcon = preference === 'system' ? Monitor : resolved === 'dark' ? Moon : Sun;
  const resolvedName = resolved === 'dark' ? tr.chrome.theme.dark : tr.chrome.theme.light;
  const currentName =
    preference === 'dark'
      ? tr.chrome.theme.dark
      : preference === 'light'
        ? tr.chrome.theme.light
        : `${tr.chrome.theme.system} · ${resolvedName}`;
  const nextLabel = tpl(tr.chrome.theme.switchAria, { theme: currentName });

  return (
    <button
      type="button"
      onClick={cycle}
      aria-label={nextLabel}
      title={nextLabel}
      data-testid="theme-toggle"
      className="btn-ghost !px-2.5 !py-1.5"
    >
      <ActiveIcon className="h-4 w-4 text-cobalttext" aria-hidden />
      {showLabel && (
        <span className="text-[12px] capitalize">
          {preference === 'system' ? `${tr.chrome.theme.system} (${resolvedName})` : currentName}
        </span>
      )}
    </button>
  );
}
