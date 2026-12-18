import { expect, type Page } from '@playwright/test';
import { adminClient } from '../../src/db';
import { demoPassword } from '../../src/demo';
try { process.loadEnvFile('.env.local'); } catch { /* shell env */ }
export const admin = () => adminClient();
/** Signs in. Urgent-alert modals (a real feature) would block clicks, so by default they are collapsed to their banner; pass keepAlerts to see them. */
export async function login(page: Page, role: 'admin' | 'manager' | 'analyst' | 'viewer' | 'ops' | 'ops2', keepAlerts = false) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(`${role}@rivet.demo`);
  await page.getByLabel('Password').fill(demoPassword());
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  const skip = page.getByTestId('skip-intro');
  if (await skip.isVisible().catch(() => false)) {
    await skip.click();
    await expect(skip).toBeHidden();
  }
  if (!keepAlerts) { const b = page.getByTestId('minimise-alert'); while (await b.first().isVisible().catch(() => false)) { await b.first().click(); await page.waitForTimeout(150); } }
}
export async function incidentUrl(store: string, category: string) {
  const { data } = await admin().from('incidents').select('id,stores!inner(store_code)').eq('stores.store_code', store).eq('category', category).single();
  return `/incidents/${(data as any).id}`;
}
