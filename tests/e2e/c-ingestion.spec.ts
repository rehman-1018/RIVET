import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { login } from './helpers';

const run = Math.random().toString(36).slice(2, 8);
const csv = (n: number) => 'store_code,channel,text,timestamp,rating,external_id\n' + Array.from({ length: n }, (_, i) => `DEL-01,staff_note,"E2E lift stuck ${run} number ${i}",${new Date(Date.now() - i * 60000).toISOString()},,E2E-${run}-${i}`).join('\n') + '\n';
const upload = (page: any, text: string, name = 'e2e.csv') => page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });

test.describe('Journey C: CSV ingestion', () => {
  test.describe.configure({ mode: 'serial' });
  test('template download, valid upload → preview → commit → history; duplicate upload is detected', async ({ page }) => {
    await login(page, 'analyst'); await page.goto('/ingestion');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download CSV template' }).click()]);
    expect(dl.suggestedFilename()).toBe('rivet-feedback-template.csv');
    expect(readFileSync(await dl.path()!, 'utf8')).toContain('store_code,channel,text,timestamp,rating,external_id');

    const same = csv(3);                                                                                // one fixed file, uploaded twice
    await upload(page, same); await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByText('3 new records will be saved')).toBeVisible();
    await expect(page.locator('div.eyebrow', { hasText: /^Rejected$/ })).toBeVisible();
    await page.getByRole('button', { name: 'Import 3 records' }).click();
    await expect(page.locator('div[role="status"]').filter({ hasText: 'Import complete' })).toContainText(/Saved\s*3/);
    await page.reload();
    await expect(page.locator('tbody tr').filter({ hasText: 'e2e.csv' }).first()).toContainText('3');    // ingestion history persisted

    await upload(page, same); await page.getByRole('button', { name: 'Preview' }).click();              // same file again
    await expect(page.getByText('Nothing new to import.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Import 0 records/ })).toBeDisabled();
  });
  test('invalid files are explained row by row and nothing is saved', async ({ page }) => {
    await login(page, 'analyst'); await page.goto('/ingestion');
    await upload(page, 'a,b\n1,2\n'); await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('[role=alert]:not(#__next-route-announcer__)')).toContainText('Missing required column');
    const bad = `store_code,channel,text,timestamp\nNOPE-9,staff_note,hello world,2026-11-01T10:00:00Z\nDEL-01,fax,hi there,2026-11-01T10:00:00Z\nDEL-01,staff_note,ok,not-a-date\n`;
    await upload(page, bad, 'bad.csv'); await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.getByText('unknown store_code')).toBeVisible(); await expect(page.getByText(/channel/).first()).toBeVisible(); await expect(page.getByText(/timestamp/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Import/ })).toBeDisabled();
  });
  test('viewer cannot import', async ({ page }) => {
    await login(page, 'viewer'); await page.goto('/ingestion');
    await expect(page.getByText('Your role cannot import data')).toBeVisible();
    await expect(page.locator('input[type=file]')).toHaveCount(0);
  });
});
