import { test, expect } from '@playwright/test';
import { login } from './helpers';

test.describe('Journey A: authentication', () => {
  test('login → Command Center → refresh keeps session → logout → protected routes redirect', async ({ page, context }) => {
    await login(page, 'analyst');
    await expect(page.getByTestId('op-status')).toBeVisible();
    await expect(page.getByTestId('tile-p1')).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByTestId('op-status')).toBeVisible();
    await page.goto('/signals'); await expect(page.getByRole('heading', { name: 'Emerging signals' })).toBeVisible();     // session persists across navigations
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    expect((await context.cookies()).filter((c) => c.name.startsWith('sb-')), 'auth cookies must be cleared on logout').toEqual([]);
    for (const p of ['/dashboard', '/signals', '/resolve', '/ingestion', '/incidents']) { await page.goto(p); await expect(page, p).toHaveURL(/\/login/); }
  });
  test('wrong password shows an error and does not sign in; anonymous / goes to login', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('analyst@rivet.demo'); await page.getByLabel('Password').fill('definitely-wrong');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('form [role=alert]')).toContainText('Sign-in failed'); await expect(page).toHaveURL(/\/login/);
    await page.goto('/'); await expect(page).toHaveURL(/\/login/);
  });
  test('Command Center shows the planted signals from the database', async ({ page }) => {
    await login(page, 'viewer');
    await page.goto('/dashboard?focus=signals');                                                   // the signals tile filters the attention list inline
    const panel = page.locator('#attention');
    for (const s of ['BLR-02', 'CHN-03', 'PUN-02']) await expect(panel).toContainText(s);
    await expect(panel).not.toContainText('Nothing matches this filter');
  });
});

test.describe('Demo readiness', () => {
  test('login page lists demo accounts; signed-in app shows the demo badge and walkthrough', async ({ page }) => {
    await page.goto('/login');
    const panel = page.getByTestId('demo-panel');
    for (const e of ['admin@rivet.demo', 'manager@rivet.demo', 'analyst@rivet.demo', 'viewer@rivet.demo']) await expect(panel).toContainText(e);
    await login(page, 'admin');
    await expect(page.getByTestId('demo-badge')).toBeVisible();
    await expect(page.getByTestId('demo-walkthrough')).toBeVisible();
    await page.getByTestId('demo-walkthrough').getByRole('link', { name: /emerging signal/i }).click(); await expect(page).toHaveURL(/\/signals/);
  });
});
