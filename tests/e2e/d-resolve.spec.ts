import { test, expect } from '@playwright/test';
import { login } from './helpers';

test.describe('Journey D: Resolve queue', () => {
  test('filter, update status, and watch the incident move between queues', async ({ page }) => {
    await login(page, 'manager'); await page.goto('/resolve?layout=table');
    const tab = (n: string) => page.getByRole('navigation', { name: 'Queue views' }).getByRole('link', { name: new RegExp(n) });
    await expect(tab('Open')).toBeVisible();
    const num = async (n: string) => Number((await tab(n).innerText()).match(/(\d+)\s*$/)![1]);
    const [open0, inv0] = [await num('Open'), await num('Investigating')];

    await page.goto('/resolve?severity=critical&layout=table');
    const rows = page.locator('tbody tr'); expect(await rows.count()).toBeGreaterThan(0);
    for (const t of await rows.locator('td:nth-child(1)').allInnerTexts()) expect(t.toLowerCase()).toContain('critical');

    const row = rows.filter({ hasText: 'CHN-03' }); await expect(row).toHaveCount(1);
    await row.getByRole('combobox', { name: /Status for/ }).selectOption('investigating');
    await row.getByRole('button', { name: 'Set' }).click();
    await expect(row).toHaveCount(0);                                                                   // the row leaves the Open queue as soon as the change is saved

    await page.goto('/resolve?severity=critical&layout=table');
    await expect(page.locator('tbody tr').filter({ hasText: 'CHN-03' })).toHaveCount(0);              // left Open
    await tab('Investigating').click();
    await expect(page.locator('tbody tr').filter({ hasText: 'CHN-03' })).toHaveCount(1);              // entered Investigating
    await page.goto('/resolve?layout=table'); expect(await num('Open')).toBe(open0 - 1); expect(await num('Investigating')).toBe(inv0 + 1);

    await page.goto('/resolve?severity=critical&view=investigating&layout=table');                                  // assign from the queue
    const r2 = page.locator('tbody tr').filter({ hasText: 'CHN-03' });
    await r2.getByRole('combobox', { name: /Owner for/ }).selectOption({ label: 'Arjun Analyst' }); await r2.getByRole('button', { name: 'Assign' }).click();
    await expect(r2.getByRole('status')).toHaveText('Owner updated.');
    await page.reload(); await expect(page.locator('tbody tr').filter({ hasText: 'CHN-03' })).toContainText('Arjun Analyst');
  });
  test('search narrows the queue and an empty result shows an empty state', async ({ page }) => {
    await login(page, 'analyst'); await page.goto('/resolve?q=zzzz-no-match&layout=table');
    await expect(page.getByText('Nothing in this view')).toBeVisible();
  });
});
