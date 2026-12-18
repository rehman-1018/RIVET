import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import nextConfig, { SECURITY_HEADERS } from '../next.config.mjs';
import robots from '@/app/robots';
import { metadata as rootMetadata } from '@/app/layout';
import { metadata as appMetadata } from '@/app/(app)/layout';

describe('security headers, robots, metadata, and 404 hardening', () => {
  it('next.config.mjs configures required security headers without exposing server-only secrets', async () => {
    expect(typeof nextConfig.headers).toBe('function');
    const headerRules = await nextConfig.headers!();
    expect(headerRules).toHaveLength(1);
    expect(headerRules[0].source).toBe('/:path*');

    const map = new Map(SECURITY_HEADERS.map((h) => [h.key.toLowerCase(), h.value]));
    expect(map.get('x-content-type-options')).toBe('nosniff');
    expect(map.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(map.get('x-frame-options')).toBe('DENY');
    expect(map.get('permissions-policy')).toContain('camera=()');
    expect(map.get('strict-transport-security')).toContain('max-age=31536000');

    const csp = map.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('https://*.supabase.co');
    expect(csp).toContain('wss://*.supabase.co');
    expect(csp).toContain('https://server.arcgisonline.com');
    expect(csp).toContain('https://tile.openstreetmap.org');
  });

  it('robots.ts blocks authenticated workspaces and APIs while allowing public portal and login', () => {
    const cfg = robots();
    const rule = Array.isArray(cfg.rules) ? cfg.rules[0] : cfg.rules;
    expect(rule.userAgent).toBe('*');
    expect(rule.allow).toEqual(expect.arrayContaining(['/login', '/portal', '/portal/track']));
    expect(rule.disallow).toEqual(
      expect.arrayContaining(['/api/', '/dashboard', '/incidents', '/intelligence', '/inventory', '/suppliers', '/users', '/settings']),
    );
  });

  it('root and app layouts define structured SEO metadata and disallow indexing on private app screens', () => {
    expect(rootMetadata.title).toMatchObject({ default: expect.stringContaining('RIVET'), template: '%s · RIVET' });
    expect(appMetadata.robots).toEqual({ index: false, follow: false });
  });

  it('custom 404 page and primary navigation shells contain clickable home links', () => {
    const notFoundSrc = readFileSync('src/app/not-found.tsx', 'utf8');
    expect(notFoundSrc).toContain('Page not found');
    expect(notFoundSrc).toContain('href="/dashboard"');
    expect(notFoundSrc).toContain('href="/portal/track"');

    const sidebarSrc = readFileSync('src/components/Sidebar.tsx', 'utf8');
    expect(sidebarSrc).toMatch(/router\.push\('\/dashboard'\)[\s\S]*?<Wordmark/);

    const shellSrc = readFileSync('src/components/Shell.tsx', 'utf8');
    expect(shellSrc).toMatch(/<Link href="\/dashboard"[\s\S]*?<LogoMark/);

    const portalSrc = readFileSync('src/components/CustomerPortalClient.tsx', 'utf8');
    expect(portalSrc).toMatch(/<Link[^>]*href="\/portal"[^>]*>[\s\S]*?<Wordmark/);

    const trackSrc = readFileSync('src/components/CustomerTrackingClient.tsx', 'utf8');
    expect(trackSrc).toMatch(/<Link[^>]*href="\/portal"[^>]*>[\s\S]*?<Wordmark/);

    const qrSubmitSrc = readFileSync('src/app/api/qr/submit/route.ts', 'utf8');
    expect(qrSubmitSrc).toContain('EVIDENCE_TYPES[sniffed]');
  });
});
