import { test, expect, type Page } from '@playwright/test';
import { login, incidentUrl } from './helpers';

const VIEWPORTS = [{ name: 'mobile', width: 390, height: 844 }, { name: 'tablet', width: 820, height: 1180 }, { name: 'desktop', width: 1440, height: 900 }] as const;
const ROUTES = ['/dashboard', '/signals', '/incidents', '/resolve', '/ingestion', '/scout'];

/** Page-level horizontal overflow, controls without an accessible name, tiny tap targets (soft), and tables not contained in a scroll region. */
async function audit(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const visible = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const name = (e: Element) => (e.getAttribute('aria-label') || (e as HTMLElement).innerText || e.getAttribute('title') || e.getAttribute('placeholder') || (e as HTMLInputElement).labels?.[0]?.textContent || '').trim();
    const controls = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea')].filter(visible);
    const unnamed = controls.filter((e) => !name(e)).map((e) => e.outerHTML.slice(0, 90));
    const small = controls.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 28 || r.width < 28; }).length;
    const clippedTables = [...document.querySelectorAll('table')].filter(visible).filter((t) => { let p: HTMLElement | null = t.parentElement; while (p && p !== document.body) { if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) return false; p = p.parentElement; } return t.getBoundingClientRect().right > vw + 1; }).length;
    const wide = [...document.querySelectorAll('body *')].filter(visible).filter((e) => e.getBoundingClientRect().right > vw + 1 && !e.closest('.overflow-x-auto') && !e.closest('table') && !e.closest('[aria-label="Primary"]')).slice(0, 4).map((e) => `${e.tagName}.${(e.className || '').toString().slice(0, 40)}`);
    return { vw, scrollW: document.documentElement.scrollWidth, unnamed, small, clippedTables, wide };
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`Journey E: responsive @ ${vp.name} ${vp.width}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });
    test('no horizontal page overflow, controls named, tables scroll inside their container', async ({ page }, info) => {
      await login(page, 'analyst');
      const routes = [...ROUTES, await incidentUrl('CHN-03', 'refrigeration')];
      const soft: string[] = [];
      for (const r of routes) {
        await page.goto(r); await page.waitForLoadState('networkidle');
        const a = await audit(page); const label = r.replace(/[0-9a-f-]{36}/, '[id]');
        expect(a.scrollW, `${label}: page scrolls horizontally (scrollWidth ${a.scrollW} > ${a.vw}); offenders ${a.wide.join(' | ')}`).toBeLessThanOrEqual(a.vw);
        expect(a.unnamed, `${label}: controls without an accessible name`).toEqual([]);
        expect(a.clippedTables, `${label}: table clipped outside a scroll container`).toBe(0);
        if (a.small) soft.push(`${label}: ${a.small} controls smaller than 28px`);
        await page.screenshot({ path: `test-results/responsive/${vp.name}${label.replace(/\//g, '_')}.png`, fullPage: false });
      }
      info.annotations.push({ type: 'soft-findings', description: soft.join('; ') || 'none' }); console.log(`[${vp.name}] soft findings: ${soft.join('; ') || 'none'}`);
    });
    test('navigation works and charts render with usable size', async ({ page }) => {
      await login(page, 'analyst');
      const sidebarVisible = await page.getByRole('navigation', { name: 'Primary' }).isVisible();
      if (vp.width < 1024) {
        expect(sidebarVisible, 'sidebar must be hidden behind a menu on small screens').toBe(false);
        await page.getByRole('button', { name: 'Open menu' }).click();
        await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link')).toHaveCount(12);
        await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /Tasks & Resolution/ }).click();
        await expect(page).toHaveURL(/\/resolve/);
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeHidden();                  // drawer closes after navigating
      } else {
        expect(sidebarVisible).toBe(true);
        await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link')).toHaveCount(12);
        await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /Emerging Signals/ }).click(); await expect(page).toHaveURL(/\/signals/);
      }
      await page.goto('/dashboard');
      const chart = page.locator('[aria-label="Feedback and incident volume over time"] .recharts-wrapper'); await expect(chart).toBeVisible();
      const box = (await chart.boundingBox())!; expect(box.width).toBeGreaterThan(Math.min(300, vp.width - 40)); expect(box.height).toBeGreaterThan(150);
      for (const l of ['Incidents by severity', 'Active incidents by priority']) { const b = (await page.locator(`[aria-label="${l}"] .recharts-wrapper`).boundingBox())!; expect(b.width, l).toBeGreaterThan(Math.min(250, vp.width - 60)); }
    });
  });
}
test('login page is usable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/login');
  await expect(page.getByLabel('Email')).toBeVisible(); await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});
