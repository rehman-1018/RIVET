'use client';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  Radar,
  GitBranch,
  Store,
  ListChecks,
  FileText,
  Upload,
  Sparkles,
  History,
  Settings,
  BrainCircuit,
  Bell,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronDown,
  ChevronRight,
  Users,
  Cpu,
  PackageCheck,
  Truck,
  QrCode,
} from 'lucide-react';
import { SIDEBAR_SECTIONS } from '@/lib/nav';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { Wordmark, LogoMark, ScoutMascotIcon } from './Logo';

const ICONS = {
  LayoutDashboard,
  Radar,
  GitBranch,
  Store,
  ListChecks,
  FileText,
  Upload,
  Sparkles,
  ScoutMascot: ScoutMascotIcon,
  History,
  Settings,
  BrainCircuit,
  Bell,
  Users,
  Cpu,
  PackageCheck,
  Truck,
  QrCode,
} as const;

type Item = { label: string; href: string; icon: string; status: string; description?: string };
type PillMetrics = { top: number; height: number; visible: boolean };

const initials = (n: string) =>
  n
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?';

export const Sidebar = memo(function Sidebar({
  onNavigate,
  collapsed = false,
  onToggle,
  user,
}: {
  onNavigate?: () => void;
  collapsed?: boolean;
  onToggle?: () => void;
  user?: { name: string; role: string };
}) {
  const path = usePathname();
  const router = useRouter();
  const prefetchedRef = useRef<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
  const [activePill, setActivePill] = useState<PillMetrics>({ top: 0, height: 0, visible: false });
  const [hoverPill, setHoverPill] = useState<PillMetrics>({ top: 0, height: 0, visible: false });
  const activeLocale = useRivetLocale();
  const tr = getTranslations(activeLocale);

  const measureElementInScroll = useCallback((el: HTMLElement | null): PillMetrics => {
    const container = scrollRef.current;
    if (!container || !el) return { top: 0, height: 0, visible: false };
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (eRect.height <= 0) return { top: 0, height: 0, visible: false };
    return {
      top: eRect.top - cRect.top + container.scrollTop,
      height: eRect.height,
      visible: true,
    };
  }, []);

  const syncActivePill = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-sidebar-active="true"]');
    const next = measureElementInScroll(activeEl);
    setActivePill((prev) =>
      prev.top === next.top && prev.height === next.height && prev.visible === next.visible ? prev : next,
    );
  }, [measureElementInScroll]);

  useLayoutEffect(() => {
    syncActivePill();
    const raf = requestAnimationFrame(syncActivePill);
    const t = setTimeout(syncActivePill, 280);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [path, collapsed, closedGroups, user?.role, activeLocale, syncActivePill]);

  useEffect(() => {
    const onResize = () => syncActivePill();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncActivePill]);

  const warmRoute = useCallback(
    (href: string) => {
      if (href === path || prefetchedRef.current.has(href)) return;
      prefetchedRef.current.add(href);
      router.prefetch?.(href);
    },
    [path, router],
  );

  // Fast staggered background prefetch after hydration makes feature switching instantaneous
  useEffect(() => {
    if (typeof navigator !== 'undefined' && (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) {
      return;
    }
    const coreRoutes = [
      '/dashboard',
      '/incidents',
      '/signals',
      '/resolve',
      '/brief',
      '/radar',
      '/replay',
      '/scout',
      '/inventory',
      '/suppliers',
      '/intelligence',
      '/store-qr',
    ];
    let idx = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const step = () => {
      while (idx < coreRoutes.length) {
        const next = coreRoutes[idx++];
        if (next && next !== path && !prefetchedRef.current.has(next)) {
          prefetchedRef.current.add(next);
          router.prefetch?.(next);
          break;
        }
      }
      if (idx < coreRoutes.length) {
        timer = setTimeout(step, 90);
      }
    };
    timer = setTimeout(step, 120);
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [path, router]);

  const toggleGroup = (label: string) => {
    setHoverPill((prev) => ({ ...prev, visible: false }));
    setClosedGroups((prev) => ({ ...prev, [label]: !prev[label] }));
  };

  const handleLinkHover = useCallback(
    (e: React.SyntheticEvent<HTMLAnchorElement>, href: string) => {
      warmRoute(href);
      const next = measureElementInScroll(e.currentTarget);
      if (!next.visible) return;
      setHoverPill((prev) =>
        prev.top === next.top && prev.height === next.height && prev.visible === next.visible ? prev : next,
      );
    },
    [measureElementInScroll, warmRoute],
  );

  const link = (n: Item, itemIndex = 0, nested = false) => {
    const Icon = ICONS[n.icon as keyof typeof ICONS];
    const active = path === n.href || path.startsWith(n.href + '/');
    const displayLabel = tr.navLabels[n.href] ?? n.label;
    return (
      <Link
        key={n.href}
        href={n.href}
        prefetch={false}
        onClick={onNavigate}
        onMouseEnter={(e) => handleLinkHover(e, n.href)}
        onPointerDown={(e) => handleLinkHover(e, n.href)}
        onFocus={(e) => handleLinkHover(e, n.href)}
        data-sidebar-active={active ? 'true' : undefined}
        aria-current={active ? 'page' : undefined}
        style={{ '--nav-i': itemIndex } as CSSProperties}
        className={`rivet-nav-item-enter group relative z-10 flex min-h-[38px] items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] font-semibold transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'mx-1.5 justify-center px-0' : nested ? 'mx-2' : 'mx-2.5'
        } ${
          active
            ? activePill.visible
              ? 'text-ink'
              : 'bg-cobalt/15 text-ink shadow-[inset_0_0_0_1px_rgba(59,130,246,0.32)]'
            : hoverPill.visible
              ? 'text-slate hover:text-ink'
              : 'text-slate hover:bg-elevated/80 hover:text-ink'
        }`}
      >
        {active && !activePill.visible && (
          <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r bg-cobalt" aria-hidden />
        )}
        <Icon
          className={`h-[17px] w-[17px] shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110 ${
            active ? 'text-cobalttext scale-105' : 'text-slate group-hover:text-ink'
          }`}
          aria-hidden
        />
        {!collapsed && (
          <span className="flex-1 truncate whitespace-nowrap transition-transform duration-200 group-hover:translate-x-0.5">
            {displayLabel}
          </span>
        )}
        {collapsed && <span className="sr-only">{displayLabel}</span>}
      </Link>
    );
  };

  const isManagerOrAdmin = user?.role === 'admin' || user?.role === 'manager';
  const configSection = SIDEBAR_SECTIONS.find((g) => g.label === 'Configuration');
  const mainSections = [
    ...SIDEBAR_SECTIONS.filter((g) => g.label !== 'Configuration').map((g) => {
      if (g.label === '1. Feedback') {
        return {
          ...g,
          items: [
            ...g.items,
            {
              label: 'Store QR Codes',
              href: '/store-qr',
              icon: 'QrCode',
              status: 'live' as const,
              description: 'Scannable store QR posters for customer checkout feedback.',
            },
          ],
        };
      }
      if (!isManagerOrAdmin) return g;
      if (g.label === 'Actions' || g.label === '3. Actions') {
        return {
          ...g,
          items: [
            ...g.items,
            {
              label: 'AI Workload',
              href: '/workload',
              icon: 'Cpu',
              status: 'live' as const,
              description: 'Review AI assignment recommendations, workload balance, and auto-assign batches.',
            },
          ],
        };
      }
      return g;
    }),
    {
      label: 'Inventory & Supply',
      items: [
        {
          label: 'Inventory & Expiry',
          href: '/inventory',
          icon: 'PackageCheck',
          status: 'live' as const,
          description: 'Track store batch expiries independently from customer feedback.',
        },
        {
          label: 'Supplier Management',
          href: '/suppliers',
          icon: 'Truck',
          status: 'live' as const,
          description: 'Edit approved store suppliers and replenish expiring batches.',
        },
      ],
    },
  ];
  const effectiveConfig =
    isManagerOrAdmin && configSection
      ? {
          ...configSection,
          items: [
            {
              label: 'Team & Approvals',
              href: '/users',
              icon: 'Users',
              status: 'live' as const,
              description: 'Approve pending account requests and manage roles and store scopes.',
            },
            ...configSection.items,
          ],
        }
      : configSection;

  return (
    <nav
      aria-label={tr.chrome.breadcrumbAria}
      data-testid="rivet-sidebar-v11"
      className={`relative flex h-full flex-col border-line bg-sidebar transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        collapsed
          ? 'border-r lg:my-2.5 lg:ml-2.5 lg:h-[calc(100vh-20px)] lg:rounded-[24px] lg:border lg:shadow-card'
          : 'border-r'
      }`}
    >
      {/* V11 floating capsule edge toggle for quick collapse/expand */}
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          aria-label="Toggle sidebar rail"
          className="absolute -right-3 top-6 z-20 hidden h-6 w-6 place-items-center rounded-full border border-line bg-surface text-slate shadow-sm transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:scale-110 hover:border-cobalt/50 hover:text-cobalttext lg:grid"
        >
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              collapsed ? '' : 'rotate-180'
            }`}
            aria-hidden
          />
        </button>
      )}

      <div
        className={`flex items-center transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          collapsed ? 'justify-center px-0 pb-3 pt-4' : 'justify-between px-5 pb-3.5 pt-5'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            router.push('/dashboard');
            onNavigate?.();
          }}
          aria-label={tr.chrome.homeAria}
          className="cursor-pointer rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-cobalt"
        >
          {collapsed ? <LogoMark /> : <Wordmark adaptive locale={activeLocale} />}
        </button>
      </div>

      <div
        ref={scrollRef}
        onMouseLeave={() => setHoverPill((prev) => ({ ...prev, visible: false }))}
        className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3"
      >
        {/* Sliding Hover Capsule (follows pointer smoothly across sections) */}
        <div
          aria-hidden
          data-testid="sidebar-hover-pill"
          style={{
            transform: `translate3d(0, ${hoverPill.top}px, 0)`,
            height: `${hoverPill.height}px`,
            opacity: hoverPill.visible ? 1 : 0,
          }}
          className={`pointer-events-none absolute z-0 rounded-xl bg-elevated/85 shadow-[inset_0_0_0_1px_rgba(var(--c-line),0.75)] transition-[transform,height,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            collapsed ? 'left-1.5 right-1.5' : 'left-2.5 right-2.5'
          }`}
        />

        {/* Sliding Active Spotlight Pill (springs smoothly to active route) */}
        <div
          aria-hidden
          data-testid="sidebar-active-pill"
          style={{
            transform: `translate3d(0, ${activePill.top}px, 0)`,
            height: `${activePill.height}px`,
            opacity: activePill.visible ? 1 : 0,
          }}
          className={`pointer-events-none absolute z-0 rounded-xl bg-cobalt/15 shadow-[inset_0_0_0_1px_rgba(59,130,246,0.35)] transition-[transform,height,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            collapsed ? 'left-1.5 right-1.5' : 'left-2.5 right-2.5'
          }`}
        >
          <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r bg-cobalt" />
        </div>

        {mainSections.map((g) => {
          const isOverview = g.label === 'Overview';
          const isOpen = isOverview || !closedGroups[g.label];
          return (
            <div key={g.label} className={isOverview ? 'mt-1' : 'mt-3'}>
              {!isOverview &&
                (collapsed ? (
                  <div className="mx-4 my-2.5 border-t border-line/80 transition-opacity duration-200" />
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleGroup(g.label)}
                    aria-expanded={isOpen}
                    className="relative z-10 flex w-full items-center justify-between px-5 pb-1.5 pt-2 text-[10.5px] font-bold uppercase tracking-[0.14em] text-slate/85 transition-colors duration-200 hover:text-ink"
                  >
                    <span>{tr.navSections[g.label] ?? g.label}</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                        isOpen ? '' : '-rotate-90'
                      }`}
                      aria-hidden
                    />
                  </button>
                ))}
              {isOpen && (
                <div
                  className={`rivet-nav-group-enter space-y-0.5 ${
                    !isOverview && !collapsed ? 'ml-3.5 border-l border-line/65 pl-0.5' : ''
                  }`}
                >
                  {g.items.map((item, idx) => link(item, idx, !isOverview))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div>
        {effectiveConfig && (
          <div className="border-t border-line pt-2">
            {!collapsed && (
              <div className="px-5 pb-1 text-[10.5px] font-bold uppercase tracking-[0.14em] text-slate/85">
                {tr.navSections[effectiveConfig.label] ?? effectiveConfig.label}
              </div>
            )}
            <div className="space-y-0.5 pb-1">{effectiveConfig.items.map((item, idx) => link(item, idx))}</div>
          </div>
        )}
        {user && (
          <div
            className={`mt-1 flex items-center gap-3 border-t border-line px-4 py-3 transition-all duration-200 ${
              collapsed ? 'justify-center px-0' : ''
            }`}
          >
            <div
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-cobalt/40 bg-cobalt/15 text-[11px] font-extrabold text-cobalttext transition-transform duration-200 hover:scale-105"
              aria-hidden
            >
              {initials(user.name)}
            </div>
            {!collapsed && (
              <div className="min-w-0 leading-tight">
                <div className="truncate text-[12.5px] font-bold text-ink">{user.name}</div>
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate">
                  {tr.enums.role[user.role as keyof typeof tr.enums.role] ?? user.role}
                </div>
              </div>
            )}
          </div>
        )}
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-label={collapsed ? tr.shell.expandSidebar : tr.shell.collapseSidebar}
            aria-pressed={collapsed}
            className={`hidden w-full items-center justify-center gap-2 border-t border-line py-2.5 text-[11.5px] font-semibold text-slate transition-colors duration-200 hover:bg-elevated hover:text-ink lg:flex ${
              collapsed ? 'rounded-b-[24px]' : ''
            }`}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4 transition-transform duration-200 hover:scale-110" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4" />
                {tr.shell.collapseSidebar}
              </>
            )}
          </button>
        )}
      </div>
    </nav>
  );
});
