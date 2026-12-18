// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { guard } from '@/lib/route-guard';
import { ALL_NAV } from '@/lib/nav';
import { missingEnv } from '@/lib/env';
import { parseFilters } from '@/lib/filters';
import { qs } from '@/lib/qs';
import { ConfigNotice } from '@/components/ui';

let mockPath = '/signals';
vi.mock('next/navigation', () => ({ usePathname: () => mockPath, useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('@/app/actions', () => ({ logout: vi.fn(), login: vi.fn(), markNotificationsRead: vi.fn() }));

describe('authentication guard', () => {
  it('redirects anonymous users to /login', () => expect(guard({ pathname: '/dashboard', authed: false, configured: true })).toEqual({ action: 'redirect', to: '/login' }));
  it('allows /login when anonymous', () => expect(guard({ pathname: '/login', authed: false, configured: true }).action).toBe('allow'));
  it('sends signed-in users away from /login', () => expect(guard({ pathname: '/login', authed: true, configured: true })).toEqual({ action: 'redirect', to: '/dashboard' }));
  it('allows protected routes when signed in', () => expect(guard({ pathname: '/signals', authed: true, configured: true }).action).toBe('allow'));
  it('without Supabase config, only /login is reachable', () => {
    expect(guard({ pathname: '/dashboard', authed: false, configured: false })).toEqual({ action: 'redirect', to: '/login' });
    expect(guard({ pathname: '/login', authed: false, configured: false }).action).toBe('allow');
  });
});

describe('missing credentials', () => {
  it('lists missing variable names (never values)', () => {
    expect(missingEnv({})).toEqual(['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']);
    expect(missingEnv({ NEXT_PUBLIC_SUPABASE_URL: 'x', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'y' })).toEqual([]);
  });
  it('renders a visible config notice with wrapping long variable badges for 390px mobile viewports', () => {
    render(<ConfigNotice missing={['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Supabase is not configured');
    expect(alert).toHaveClass('min-w-0', 'max-w-full', 'overflow-hidden');

    const vars = screen.getByTestId('config-notice-vars');
    expect(vars).toHaveClass('flex', 'flex-wrap');
    for (const name of ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) {
      const badge = screen.getByText(name);
      expect(badge).toBeInTheDocument();
      expect(badge).toHaveClass('max-w-full', 'break-all');
    }
  });

  it('fits ConfigNotice, Workspace Access card, and theme switcher cleanly inside 390px mobile /login layout', async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      const { default: LoginPage } = await import('@/app/login/page');
      const el = await LoginPage({ searchParams: Promise.resolve({}) });
      render(el);

      const alert = screen.getByTestId('config-notice');
      expect(alert).toBeInTheDocument();
      expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
      expect(screen.getByText('Sign in or create an account')).toBeInTheDocument();
      expect(alert.closest('.panel')).toHaveClass('min-w-0');
    } finally {
      if (prevUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevKey !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevKey;
    }
  });
});

describe('navigation', () => {
  it('has the 11 user-facing entries across the six groups (Model Insights kept backend-only)', () => expect(ALL_NAV.map((n) => n.label)).toEqual(['Command Center', 'Emerging Signals', 'Incidents', 'Store Health', 'Tasks & Resolution', 'Notifications', 'Scout', 'Intelligence Brief', 'Time Lens', 'Feedback Ingestion', 'Settings']));
  it('every nav item resolves to a real page (no dead links)', () => {
    const root = path.resolve('src/app/(app)');
    for (const n of ALL_NAV) expect(existsSync(path.join(root, n.href.slice(1), 'page.tsx')), n.href).toBe(true);
    expect(statSync(root).isDirectory() && readdirSync(root).length).toBeTruthy();
  });
  it('sidebar renders non-redundant navigation links and marks the active one', async () => {
    const { Sidebar } = await import('@/components/Sidebar');
    render(<Sidebar />);
    expect(screen.getAllByRole('link')).toHaveLength(13);
    expect(screen.queryByRole('link', { name: /^Notifications/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Emerging Signals/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Command Center/ })).not.toHaveAttribute('aria-current');
  });
  it('sidebar highlights parent section on detail routes', async () => {
    mockPath = '/incidents/abc';
    const { Sidebar } = await import('@/components/Sidebar');
    render(<Sidebar />);
    expect(screen.getByRole('link', { name: /^Incidents/ })).toHaveAttribute('aria-current', 'page');
  });
});

describe('filter parsing', () => {
  it('whitelists values and falls back safely', () => {
    const f = parseFilters({ range: 'bogus', severity: 'critical; drop', sort: 'anomaly', page: '-4', status: 'weird' });
    expect(f).toMatchObject({ range: '30d', severity: undefined, sort: 'anomaly', page: 1, status: 'active' });
  });
  it('qs drops defaults and keeps overrides', () => {
    expect(qs(parseFilters({}))).toBe('');
    expect(qs(parseFilters({ region: 'South' }), { severity: 'high' })).toBe('?region=South&severity=high');
  });
});
