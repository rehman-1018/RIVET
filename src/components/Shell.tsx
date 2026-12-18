'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import {
  Menu,
  X,
  LogOut,
  ChevronRight,
  Compass,
  SlidersHorizontal,
  ChevronDown,
  Sparkles,
  Search,
} from 'lucide-react';
import { ALL_NAV } from '@/lib/nav';
import { useFocusTrap } from '@/lib/use-focus-trap';
import { Toaster } from './Toaster';
import { Sidebar } from './Sidebar';
import { FilterBar } from './FilterBar';
import { NotificationBell, type Notice } from './NotificationBell';
import { LogoMark } from './Logo';
import { ThemeToggle } from './ThemeToggle';
import { LanguageToggle } from './LanguageToggle';
import { DATE_LOCALE_TAG, formatDateLocalized, getTranslations, tpl, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { RivetIntro } from './RivetIntro';
import { RealtimeHub } from './RealtimeHub';
import type { PendingApprovalItem } from './ApprovalModal';
import { logout } from '@/app/actions';
import type { StoreLite } from '@/lib/dashboard';

const OnboardingTour = dynamic(() => import('./OnboardingTour').then((m) => m.OnboardingTour), { ssr: false });
const LazyCommandPalette = dynamic(() => import('./CommandPalette').then((m) => m.CommandPalette), { ssr: false });
const LazyEmergencyAlert = dynamic(() => import('./EmergencyAlert').then((m) => m.EmergencyAlert), { ssr: false });

function CommandPaletteLauncher({
  stores,
  userRole,
  searchPlaceholder,
  searchShort,
  ariaLabel,
}: {
  stores: StoreLite[];
  userRole: string;
  searchPlaceholder: string;
  searchShort: string;
  ariaLabel: string;
}) {
  const [activated, setActivated] = useState(false);

  useEffect(() => {
    if (activated) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActivated(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activated]);

  if (activated) return <LazyCommandPalette stores={stores} userRole={userRole} defaultOpen />;

  return (
    <button
      type="button"
      onClick={() => setActivated(true)}
      data-testid="command-palette-trigger"
      aria-label={ariaLabel}
      className="flex min-h-[36px] items-center gap-2 rounded-lg border border-line bg-elevated/70 px-3 py-1.5 text-[12.5px] font-medium text-slate transition-colors hover:border-cobalt/50 hover:text-ink"
    >
      <Search className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
      <span className="hidden sm:inline">{searchPlaceholder}</span>
      <span className="sm:hidden">{searchShort}</span>
      <kbd className="ml-1 hidden rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate md:inline">
        ⌘K
      </kbd>
    </button>
  );
}

export function Shell({
  children,
  stores,
  notices,
  pendingApprovals = [],
  user,
  initialLocale = 'en',
}: {
  children: ReactNode;
  stores: StoreLite[];
  notices: Notice[];
  pendingApprovals?: PendingApprovalItem[];
  user: { id?: string; name: string; role: string; scopeRegion?: string | null; storeId?: string | null };
  initialLocale?: RivetLocale;
}) {
  const activeLocale = useRivetLocale(initialLocale);
  const tr = getTranslations(activeLocale);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [introOpen, setIntroOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [liveNotices, setLiveNotices] = useState<Notice[]>(notices);
  const [syncState, setSyncState] = useState<{ status: 'connecting' | 'live' | 'reconnecting' | 'offline'; lastSyncedAt: string | null }>({
    status: 'connecting',
    lastSyncedAt: null,
  });
  const menuRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const path = usePathname();

  useEffect(() => {
    setLiveNotices(notices);
  }, [notices]);

  const handleLiveNotice = useCallback((n: Notice) => {
    setLiveNotices((prev) => (prev.some((x) => x.id === n.id) ? prev : [n, ...prev]));
  }, []);

  const syncNotices = useCallback((next: Notice[]) => {
    setLiveNotices((prev) => {
      if (
        prev.length === next.length &&
        prev.every((p, idx) => p.id === next[idx]?.id && p.read === next[idx]?.read && p.acknowledged === next[idx]?.acknowledged)
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const [hostActive, setHostActive] = useState(false);

  useEffect(() => {
    const hosted = !!(window as { __RIVET_ENTRY_HOST__?: boolean }).__RIVET_ENTRY_HOST__;
    setHostActive(hosted);
    try {
      setPinned(localStorage.getItem('rivet.nav') === 'pinned');
      if (!hosted && sessionStorage.getItem('rivet.intro.session') !== '1') {
        sessionStorage.setItem('rivet.intro.session', '1');
        setIntroOpen(true);
      } else if (!hosted && sessionStorage.getItem('rivet.tour.session') !== '1') {
        sessionStorage.setItem('rivet.tour.session', '1');
        setTourOpen(true);
      }
    } catch {
      /* storage unavailable */
    }
  }, []);

  useEffect(() => {
    const onReplay = () => {
      setTourOpen(false);
      if (!(window as { __RIVET_ENTRY_HOST__?: boolean }).__RIVET_ENTRY_HOST__) {
        setIntroOpen(true);
      }
    };
    const onIntroVis = (e: Event) => {
      const openFlag = Boolean((e as CustomEvent<{ open?: boolean }>).detail?.open);
      setHostActive(openFlag);
      if (openFlag) {
        setTourOpen(false);
      } else {
        try {
          if (sessionStorage.getItem('rivet.tour.session') !== '1') {
            sessionStorage.setItem('rivet.tour.session', '1');
            setTourOpen(true);
          }
        } catch {
          setTourOpen(true);
        }
      }
    };
    const onTour = () => {
      if (!introOpen && !document.querySelector('[data-testid="rivet-intro"]')) {
        setTourOpen(true);
      }
    };
    window.addEventListener('rivet:replay-intro', onReplay);
    window.addEventListener('rivet:intro-visibility', onIntroVis);
    window.addEventListener('rivet:open-tour', onTour);
    return () => {
      window.removeEventListener('rivet:replay-intro', onReplay);
      window.removeEventListener('rivet:intro-visibility', onIntroVis);
      window.removeEventListener('rivet:open-tour', onTour);
    };
  }, [introOpen]);

  useEffect(() => {
    if (!menuOpen && !open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, open]);

  const finishIntro = useCallback(() => {
    let shouldOpenTour = false;
    try {
      sessionStorage.setItem('rivet.intro.session', '1');
      if (sessionStorage.getItem('rivet.tour.session') !== '1') {
        sessionStorage.setItem('rivet.tour.session', '1');
        shouldOpenTour = true;
      }
    } catch {
      /* storage unavailable */
    }
    setIntroOpen(false);
    if (shouldOpenTour) {
      setTourOpen(true);
    }
  }, []);

  const toggle = useCallback(
    () =>
      setPinned((p) => {
        const next = !p;
        try {
          localStorage.setItem('rivet.nav', next ? 'pinned' : 'rail');
        } catch {}
        if (!next) setHoverExpanded(false);
        return next;
      }),
    [],
  );

  const closeMobile = useCallback(() => setOpen(false), []);
  useFocusTrap(open, drawerRef, { onEscape: closeMobile });

  const here = ALL_NAV.find((n) => path === n.href || path.startsWith(n.href + '/'));
  const extraLabel =
    path.startsWith('/users')
      ? tr.navLabels['/users']
      : path.startsWith('/workload')
        ? tr.navLabels['/workload']
        : null;
  const detail = path.startsWith('/incidents/') ? tr.chrome.investigationCrumb : null;
  const demo = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';
  const today = useMemo(
    () =>
      formatDateLocalized(new Date(), activeLocale, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      }),
    [activeLocale],
  );
  const roleDisplay = tr.enums.role[user.role as keyof typeof tr.enums.role] ?? user.role;
  const initials = useMemo(
    () =>
      user.name
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w[0])
        .slice(0, 2)
        .join('')
        .toUpperCase() || '?',
    [user.name],
  );

  const isRail = !pinned && !hoverExpanded;

  return (
    <div
      className={`min-h-screen lg:grid ${
        pinned ? 'lg:grid-cols-[260px_1fr]' : 'lg:grid-cols-[84px_1fr]'
      } transition-[grid-template-columns] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]`}
    >
      <aside className="sticky top-0 z-30 hidden h-screen lg:block">
        <div
          data-testid="desktop-sidebar-rail"
          onMouseEnter={() => {
            if (!pinned) setHoverExpanded(true);
          }}
          onMouseLeave={() => setHoverExpanded(false)}
          onFocus={() => {
            if (!pinned) setHoverExpanded(true);
          }}
          onBlur={(e) => {
            if (!pinned && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setHoverExpanded(false);
            }
          }}
          className={`h-full transition-[width,box-shadow] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            pinned
              ? 'w-[260px]'
              : hoverExpanded
                ? 'w-[260px] shadow-[16px_0_40px_-16px_rgba(15,23,42,0.38)]'
                : 'w-[84px]'
          }`}
        >
          <Sidebar collapsed={isRail} onToggle={toggle} user={user} />
        </div>
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-inknavy/70 backdrop-blur-sm" aria-hidden="true" onClick={() => setOpen(false)} />
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label={tr.chrome.mobileNavAria}
            data-testid="mobile-nav-drawer"
            className="relative h-full w-[272px]"
          >
            <Sidebar onNavigate={closeMobile} user={user} />
            <button
              type="button"
              className="btn-ghost absolute right-2 top-3 !min-h-[32px] !p-1.5"
              aria-label={tr.chrome.closeMenuAria}
              onClick={() => setOpen(false)}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
      )}
      <div className="min-w-0">
        <header className="z-20 border-b border-line bg-surface/95 backdrop-blur-sm lg:sticky lg:top-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 lg:px-8">
            <button
              type="button"
              className="btn-ghost !px-2 lg:hidden"
              aria-label={tr.chrome.openMenuAria}
              aria-expanded={open}
              onClick={() => setOpen(true)}
            >
              <Menu className="h-4 w-4" />
            </button>
            <Link href="/dashboard" className="lg:hidden" aria-label={tr.chrome.homeAria}>
              <LogoMark size={28} />
            </Link>
            <nav aria-label={tr.chrome.breadcrumbAria} className="hidden items-center gap-1.5 text-[12.5px] sm:flex">
              <Link href="/dashboard" className="font-extrabold tracking-wider text-cobalttext transition-colors hover:underline">
                RIVET
              </Link>
              <ChevronRight className="h-3.5 w-3.5 text-slate/60" aria-hidden />
              <span className={`font-bold ${detail ? 'text-slate' : 'text-ink'}`}>
                {extraLabel ?? (here ? (tr.navLabels[here.href] ?? here.label) : tr.chrome.workspaceFallback)}
              </span>
              {detail && (
                <>
                  <ChevronRight className="h-3.5 w-3.5 text-slate/60" aria-hidden />
                  <span className="font-bold text-cobalttext" aria-current="page">
                    {detail}
                  </span>
                </>
              )}
            </nav>
            <div className="hidden rounded-full border border-line bg-elevated/70 px-2.5 py-0.5 text-[11px] font-medium text-slate xl:block">
              {today}
            </div>
            {demo && (
              <span
                className="rounded-full border border-violetaccent/40 bg-violetaccent/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-violettext"
                data-testid="demo-badge"
              >
                {tr.common.demoData}
              </span>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <CommandPaletteLauncher
                stores={stores}
                userRole={user.role}
                searchPlaceholder={tr.shell.searchPlaceholder}
                searchShort={tr.shell.searchShort}
                ariaLabel={tr.chrome.openSearchHint}
              />
              <button
                type="button"
                onClick={() => setTourOpen(true)}
                className="btn-ghost hidden !py-1.5 !text-[12px] md:inline-flex"
                aria-label={tr.chrome.quickActions.tourLabel}
              >
                <Compass className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                <span>{tr.shell.productTour}</span>
              </button>
              <LanguageToggle initialLocale={activeLocale} compact />
              <ThemeToggle />
              {user.id && (
                <span
                  data-testid="realtime-sync-pill"
                  title={
                    syncState.lastSyncedAt
                      ? tpl(tr.common.lastSynced, {
                          time: new Date(syncState.lastSyncedAt).toLocaleTimeString(DATE_LOCALE_TAG[activeLocale], {
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          }),
                        })
                      : tr.common.syncSyncing
                  }
                  className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold sm:inline-flex ${
                    syncState.status === 'live'
                      ? 'border-mint/45 bg-mint/15 text-teal'
                      : syncState.status === 'offline'
                        ? 'border-coral/45 bg-coral/15 text-coraltext'
                        : 'border-amber/45 bg-amber/15 text-ambertext'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      syncState.status === 'live'
                        ? 'bg-mint'
                        : syncState.status === 'offline'
                          ? 'bg-coral'
                          : 'bg-amber animate-pulse'
                    }`}
                    aria-hidden
                  />
                  {syncState.status === 'live'
                    ? `${tr.common.syncLive}${
                        syncState.lastSyncedAt
                          ? ` · ${new Date(syncState.lastSyncedAt).toLocaleTimeString(DATE_LOCALE_TAG[activeLocale], {
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: false,
                            })}`
                          : ''
                      }`
                    : syncState.status === 'offline'
                      ? tr.common.syncOffline
                      : syncState.status === 'reconnecting'
                        ? tr.common.syncReconnecting
                        : tr.common.syncSyncing}
                </span>
              )}
              <NotificationBell items={liveNotices} />
              <div ref={menuRef} className="relative flex items-center gap-1.5 rounded-lg border border-line bg-elevated/70 px-2.5 py-1">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  aria-expanded={menuOpen}
                  aria-label={tr.chrome.userMenuAria}
                  className="flex items-center gap-2 text-left"
                >
                  <span
                    className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-cobalt/40 bg-cobalt/15 text-[10.5px] font-extrabold text-cobalttext"
                    aria-hidden
                  >
                    {initials}
                  </span>
                  <div className="hidden leading-tight sm:block">
                    <div className="text-[12px] font-bold text-ink">{user.name}</div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate">{roleDisplay}</div>
                  </div>
                  <ChevronDown className="h-3.5 w-3.5 text-slate" aria-hidden />
                </button>
                <form action={logout}>
                  <button
                    className="rounded p-1.5 text-slate transition-colors hover:bg-surface hover:text-coraltext"
                    aria-label={tr.chrome.signOutTitle}
                    title={tr.chrome.signOutTitle}
                  >
                    <LogOut className="h-4 w-4" />
                  </button>
                </form>
                {menuOpen && (
                  <div className="panel alert-in absolute right-0 top-full z-30 mt-2 w-56 p-1.5 text-[12.5px]">
                    <div className="border-b border-line px-2.5 py-2">
                      <div className="font-bold text-ink">{user.name}</div>
                      <div className="text-[11px] uppercase tracking-wider text-slate">{roleDisplay}</div>
                    </div>
                    <Link
                      href="/settings"
                      onClick={() => setMenuOpen(false)}
                      className="mt-1 flex items-center gap-2 rounded-md px-2.5 py-2 font-semibold text-ink hover:bg-elevated"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                      {tr.shell.settings}
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setTourOpen(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left font-semibold text-ink hover:bg-elevated"
                    >
                      <Compass className="h-3.5 w-3.5 text-violettext" aria-hidden />
                      {tr.shell.productTour}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        window.dispatchEvent(new CustomEvent('rivet:replay-intro'));
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left font-semibold text-ink hover:bg-elevated"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
                      {tr.shell.replayIntro}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="border-t border-line/80 bg-elevated/45 px-4 py-2 lg:px-8">
            <FilterBar stores={stores} />
          </div>
        </header>
        <main className="page-enter mx-auto max-w-[1540px] px-4 py-6 lg:px-8">
          {children}
        </main>
      </div>
      {!introOpen && !hostActive && !tourOpen && liveNotices.some((n) => n.emergency && !n.acknowledged) && (
        <LazyEmergencyAlert
          alerts={liveNotices.filter((n) => n.emergency && !n.acknowledged)}
          canAssign={user.role === 'admin' || user.role === 'manager'}
          onSyncNotices={syncNotices}
        />
      )}
      <RealtimeHub
        userId={user.id}
        userRole={user.role}
        stores={stores}
        initialApprovals={pendingApprovals}
        onLiveNotice={handleLiveNotice}
        onSyncNotices={syncNotices}
        onStatusChange={setSyncState}
        paused={introOpen || hostActive || tourOpen}
      />
      {introOpen && <RivetIntro onComplete={finishIntro} />}
      {tourOpen && <OnboardingTour onClose={() => setTourOpen(false)} />}
      <Toaster />
    </div>
  );
}
