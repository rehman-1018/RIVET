'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  ArrowRight,
  Compass,
  Store,
  Sparkles,
  SunMoon,
  AlertTriangle,
  X,
} from 'lucide-react';
import { ALL_NAV } from '@/lib/nav';
import { can } from '@/lib/capabilities';
import { useFocusTrap } from '@/lib/use-focus-trap';
import type { StoreLite } from '@/lib/dashboard';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { localizeStoreName } from '@/lib/i18n/localize-data';
import { useRivetTheme } from './ThemeToggle';

type PaletteGroupKey = 'pages' | 'stores' | 'actions';

type PaletteAction = {
  id: string;
  group: PaletteGroupKey;
  label: string;
  hint: string;
  keywords: string;
  run: () => void;
};

export function CommandPalette({
  stores,
  userRole,
  defaultOpen = false,
}: {
  stores: StoreLite[];
  userRole?: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const { setTheme } = useRivetTheme();
  const activeLocale = useRivetLocale();
  const tr = getTranslations(activeLocale);

  useFocusTrap(open, dialogRef, {
    initialFocusRef: inputRef,
    onEscape: () => setOpen(false),
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
    }
  }, [open]);

  const items = useMemo<PaletteAction[]>(() => {
    const go = (href: string) => {
      setOpen(false);
      router.push(href);
    };

    const pages: PaletteAction[] = ALL_NAV.map((n) => {
      const label = tr.navLabels[n.href] ?? n.label;
      const hint = tr.navDescriptions[n.href] ?? n.description;
      return {
        id: `page-${n.href}`,
        group: 'pages',
        label,
        hint,
        keywords: `${label} ${n.label} ${n.href} ${hint} ${n.description}`.toLowerCase(),
        run: () => go(n.href),
      };
    });

    const storeItems: PaletteAction[] = stores.map((s) => {
      const regionName = tr.regions[s.region] ?? s.region;
      const locStore = localizeStoreName(s.store_name.replace('Demo Mart ', ''), activeLocale);
      return {
        id: `store-${s.store_code}`,
        group: 'stores',
        label: `${s.store_code} · ${locStore}`,
        hint: tpl(tr.chrome.storeHealthHint, { region: regionName }),
        keywords: `${s.store_code} ${s.store_name} ${locStore} ${s.region} ${regionName}`.toLowerCase(),
        run: () => go(`/radar?focus=${encodeURIComponent(s.store_code)}`),
      };
    });

    const canManage = can(userRole, 'manage');
    const quick: PaletteAction[] = [
      ...(canManage
        ? [
            {
              id: 'act-users',
              group: 'pages' as const,
              label: tr.chrome.quickActions.usersLabel,
              hint: tr.chrome.quickActions.usersHint,
              keywords: `users roles approvals team permissions admin manager ${tr.chrome.quickActions.usersLabel}`.toLowerCase(),
              run: () => go('/users'),
            },
            {
              id: 'act-workload',
              group: 'pages' as const,
              label: tr.chrome.quickActions.workloadLabel,
              hint: tr.chrome.quickActions.workloadHint,
              keywords: `workload ai assignment distribution batch queue ${tr.chrome.quickActions.workloadLabel}`.toLowerCase(),
              run: () => go('/workload'),
            },
          ]
        : []),
      {
        id: 'act-intelligence',
        group: 'pages',
        label: 'Retail Intelligence Hub',
        hint: 'Stockout Radar, Smart Markdowns, Promise Recovery & Autopilot',
        keywords: 'stockout radar markdown waste rescue promise recovery autopilot intelligence hub',
        run: () => go('/intelligence'),
      },
      {
        id: 'act-urgent',
        group: 'actions',
        label: tr.chrome.quickActions.p1Label,
        hint: tr.chrome.quickActions.p1Hint,
        keywords: `critical p1 urgent alerts emergency ${tr.chrome.quickActions.p1Label}`.toLowerCase(),
        run: () => go('/dashboard?focus=p1'),
      },
      {
        id: 'act-verify',
        group: 'actions',
        label: tr.chrome.quickActions.verifyLabel,
        hint: tr.chrome.quickActions.verifyHint,
        keywords: `verify verification evidence approve ${tr.chrome.quickActions.verifyLabel}`.toLowerCase(),
        run: () => go('/resolve?view=verify'),
      },
      {
        id: 'act-tour',
        group: 'actions',
        label: tr.chrome.quickActions.tourLabel,
        hint: tr.chrome.quickActions.tourHint,
        keywords: `tour onboarding help guide welcome ${tr.chrome.quickActions.tourLabel}`.toLowerCase(),
        run: () => {
          setOpen(false);
          window.dispatchEvent(new CustomEvent('rivet:open-tour'));
        },
      },
      {
        id: 'act-replay',
        group: 'actions',
        label: tr.chrome.quickActions.introLabel,
        hint: tr.chrome.quickActions.introHint,
        keywords: `replay intro reveal cinematic animation ${tr.chrome.quickActions.introLabel}`.toLowerCase(),
        run: () => {
          setOpen(false);
          window.dispatchEvent(new CustomEvent('rivet:replay-intro'));
        },
      },
      {
        id: 'act-theme-dark',
        group: 'actions',
        label: tr.chrome.quickActions.themeDarkLabel,
        hint: tr.chrome.quickActions.themeDarkHint,
        keywords: `dark mode midnight theme ${tr.chrome.quickActions.themeDarkLabel}`.toLowerCase(),
        run: () => {
          setTheme('dark');
          setOpen(false);
        },
      },
      {
        id: 'act-theme-light',
        group: 'actions',
        label: tr.chrome.quickActions.themeLightLabel,
        hint: tr.chrome.quickActions.themeLightHint,
        keywords: `light mode arctic theme ${tr.chrome.quickActions.themeLightLabel}`.toLowerCase(),
        run: () => {
          setTheme('light');
          setOpen(false);
        },
      },
      {
        id: 'act-theme-system',
        group: 'actions',
        label: tr.chrome.quickActions.themeSystemLabel,
        hint: tr.chrome.quickActions.themeSystemHint,
        keywords: `system auto theme appearance ${tr.chrome.quickActions.themeSystemLabel}`.toLowerCase(),
        run: () => {
          setTheme('system');
          setOpen(false);
        },
      },
    ];

    return [...pages, ...quick, ...storeItems];
  }, [stores, userRole, router, setTheme, tr, activeLocale]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    const matches = items.filter((it) => it.keywords.includes(q));
    return [
      {
        id: 'search-signals',
        group: 'actions' as const,
        label: tpl(tr.chrome.searchSignalsFor, { query: query.trim() }),
        hint: tr.chrome.quickActions.p1Hint,
        keywords: '',
        run: () => {
          setOpen(false);
          router.push(`/signals?q=${encodeURIComponent(query.trim())}`);
        },
      },
      ...matches,
    ].slice(0, 16);
  }, [items, query, router, tr]);

  const safeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="command-palette-trigger"
        aria-label={tr.chrome.openSearchHint}
        className="flex min-h-[36px] items-center gap-2 rounded-lg border border-line bg-elevated/70 px-3 py-1.5 text-[12.5px] font-medium text-slate transition-colors hover:border-cobalt/50 hover:text-ink"
      >
        <Search className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
        <span className="hidden sm:inline">{tr.shell.searchPlaceholder}</span>
        <span className="sm:hidden">{tr.shell.searchShort}</span>
        <kbd className="ml-1 hidden rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate md:inline">
          ⌘K
        </kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-inknavy/70 p-4 pt-[10vh] backdrop-blur-sm"
          onClick={() => setOpen(false)}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={tr.chrome.openSearchHint}
            data-testid="command-palette"
            onClick={(e) => e.stopPropagation()}
            className="panel alert-in w-full max-w-xl overflow-hidden border-cobalt/35 shadow-lift"
          >
            <div className="flex items-center gap-2.5 border-b border-line px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-cobalttext" aria-hidden />
              <label htmlFor="rivet-cmd-input" className="sr-only">
                {tr.shell.searchPlaceholder}
              </label>
              <input
                ref={inputRef}
                id="rivet-cmd-input"
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && filtered[safeIdx]) {
                    e.preventDefault();
                    filtered[safeIdx].run();
                  }
                }}
                placeholder={tr.chrome.typeSearchPlaceholder}
                className="w-full bg-transparent text-[14px] text-ink placeholder:text-slate focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={tr.chrome.closeSearchAria}
                className="rounded-md p-1 text-slate hover:bg-elevated hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <ul className="max-h-[360px] overflow-y-auto p-2" role="listbox" aria-label={tr.chrome.groups.actions}>
              {filtered.length === 0 ? (
                <li className="px-3 py-6 text-center text-[12.5px] text-slate">{tr.chrome.commandEmpty}</li>
              ) : (
                filtered.map((item, idx) => {
                  const selected = idx === safeIdx;
                  const Icon =
                    item.group === 'pages'
                      ? Compass
                      : item.group === 'stores'
                        ? Store
                        : item.id.includes('theme')
                          ? SunMoon
                          : item.id.includes('urgent')
                            ? AlertTriangle
                            : Sparkles;
                  return (
                    <li key={item.id} role="option" aria-selected={selected}>
                      <button
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={item.run}
                        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                          selected ? 'bg-cobalt/15 text-ink' : 'text-ink/90 hover:bg-elevated/70'
                        }`}
                      >
                        <span
                          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border ${
                            selected
                              ? 'border-cobalt/40 bg-cobalt text-white'
                              : 'border-line bg-elevated text-cobalttext'
                          }`}
                        >
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-[13.5px] font-bold">{item.label}</span>
                            <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate">
                              {tr.chrome.groups[item.group]}
                            </span>
                          </span>
                          <span className="mt-0.5 block truncate text-[12px] text-slate">{item.hint}</span>
                        </span>
                        <ArrowRight className={`h-4 w-4 shrink-0 ${selected ? 'text-cobalttext' : 'text-slate/50'}`} aria-hidden />
                      </button>
                    </li>
                  );
                })
              )}
            </ul>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-elevated/50 px-4 py-2 text-[11px] text-slate">
              <span>{tr.chrome.keyboardHint}</span>
              <span>{tr.chrome.ctrlKTip}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
