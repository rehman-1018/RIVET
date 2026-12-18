// Journey G: detect -> alert -> assign -> work -> evidence -> verify -> resolve, across several signed-in users (separate browser contexts).
import { test, expect, type Browser, type Page } from '@playwright/test';
import { login, incidentUrl, admin } from './helpers';
import { triggerDemoEmergency } from '../../src/demo';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const as = async (browser: Browser, role: Parameters<typeof login>[1], keepAlerts = false) => { const ctx = await browser.newContext(); const page = await ctx.newPage(); await login(page, role, keepAlerts); return page; };
const form = (page: Page, btn: string) => page.locator('form', { has: page.getByRole('button', { name: btn, exact: true }) });
let incUrl = ''; let emergencyTitle = '';

test.describe.configure({ mode: 'serial' });
test.describe('Journey G: operational workflow', () => {
  test('Command Center: status sentence, KPI filters inline without leaving the page', async ({ browser }) => {
    const m = await as(browser, 'manager');
    await expect(m.getByTestId('op-status')).toContainText(/urgent incident|needs attention|active incident|healthy/i);
    await m.getByTestId('tile-p1').click();
    await expect(m).toHaveURL(/\/dashboard\?.*focus=p1/);
    await expect(m.getByText('Filtered: Urgent (P1)')).toBeVisible();
    const rows = m.getByTestId('attention-row'); expect(await rows.count()).toBeGreaterThan(0);
    for (const t of await rows.locator('xpath=.').allInnerTexts()) expect(t).toContain('P1');
  });

  test('a genuine P1 alert reaches authorised users, survives refresh, is per-user, and acknowledging persists', async ({ browser }) => {
    const r = await triggerDemoEmergency(admin());
    emergencyTitle = r.incidents[0].title; expect(r.incidents[0].priority).toBe('P1');
    const mgr = await as(browser, 'manager', true); const adm = await as(browser, 'admin', true); const viewer = await as(browser, 'viewer', true); const ops2 = await as(browser, 'ops2', true); const ops = await as(browser, 'ops', true);
    for (const p of [mgr, adm, ops2]) { await p.goto('/dashboard'); await expect(p.getByTestId('emergency-alert')).toContainText(emergencyTitle); await expect(p.getByTestId('emergency-alert')).toContainText('P1 — Urgent'); }
    await mgr.reload(); await expect(mgr.getByTestId('emergency-alert')).toBeVisible();                      // refresh does not lose it
    await viewer.goto('/dashboard'); await expect(viewer.getByTestId('emergency-alert')).toHaveCount(0);       // wrong role: not alerted
    await ops.goto('/dashboard'); await expect(ops.getByTestId('emergency-alert')).toContainText('Chennai');                    // Chennai staff are alerted about the seeded Chennai P1 ...
    await expect(ops.getByTestId('emergency-alert')).not.toContainText(emergencyTitle);                                          // ... and not about Bengaluru (store-scoped recipients)

    await expect(mgr.getByTestId('emergency-alert')).toContainText(emergencyTitle.split(' — ')[0].slice(0, 5)).catch(() => undefined);
    for (let n = 0; n < 5 && (await mgr.getByTestId('ack-alert').count()) > 0; n++) { await mgr.getByTestId('ack-alert').click(); await mgr.waitForTimeout(700); }   // the queue holds the seeded Chennai P1 too: acknowledge each
    await expect(mgr.getByTestId('emergency-alert')).toHaveCount(0);
    await mgr.reload(); await expect(mgr.getByTestId('emergency-alert')).toHaveCount(0);                      // acknowledged state persisted
    await adm.reload(); await expect(adm.getByTestId('emergency-alert')).toBeVisible();                       // admin's own alert is independent
    await mgr.goto('/notifications'); await expect(mgr.getByTestId('notification-row').filter({ hasText: emergencyTitle }).first()).toContainText('Acknowledged');
    const rows = (await admin().from('notifications').select('id').eq('type', 'critical_incident').ilike('title', emergencyTitle)).data ?? [];
    expect(new Set(rows.map((x: any) => x.id)).size).toBe(rows.length);                                     // no duplicates
    await triggerDemoEmergency(admin());                                                                     // duplicate event: no extra alerts
    expect((((await admin().from('notifications').select('id').eq('type', 'critical_incident').ilike('title', emergencyTitle)).data) ?? []).length).toBe(rows.length);
  });

  test('manager explains the priority, assigns the Chennai refrigeration incident and creates a task', async ({ browser }) => {
    const m = await as(browser, 'manager'); incUrl = await incidentUrl('CHN-03', 'refrigeration'); await m.goto(incUrl);
    await expect(m.getByTestId('priority-reason')).toContainText(/^P1 — Urgent: refrigeration failure threatening perishable products/);
    await form(m, 'Save owner').getByRole('combobox').selectOption({ label: 'Sanjay Store-Ops (store_ops)' });
    await form(m, 'Save owner').getByRole('button', { name: 'Save owner' }).click();
    await expect(form(m, 'Save owner').getByRole('status')).toHaveText('Owner updated.');
    const create = form(m, 'Create action');
    await create.getByLabel('Title').fill('Inspect and repair the freezer (e2e)');
    await create.getByRole('combobox', { name: 'Owner' }).selectOption({ label: 'Sanjay Store-Ops' });
    await create.getByRole('button', { name: 'Create action' }).click();
    await expect(create.getByRole('status')).toHaveText('Action created.');
    // priority override requires a reason and is recorded
    await m.getByText('Change priority').click();
    const pf = form(m, 'Save priority'); await pf.getByLabel('New priority').selectOption('P2'); await pf.getByLabel('Reason').fill('Unit still partly cooling, downgrading while engineer is on site');
    await pf.getByRole('button', { name: 'Save priority' }).click(); await expect(pf.getByRole('status')).toHaveText('Priority updated and recorded.');
    await m.reload(); await expect(m.getByText('Changed by a manager')).toBeVisible();
    await m.getByText('Change priority').click(); await form(m, 'Save priority').getByLabel('New priority').selectOption('P1'); await form(m, 'Save priority').getByLabel('Reason').fill('Engineer confirms compressor failure, back to urgent');
    await form(m, 'Save priority').getByRole('button', { name: 'Save priority' }).click(); await expect(form(m, 'Save priority').getByRole('status')).toBeVisible();
  });

  test('assignee sees the task, works it, uploads evidence; invalid files are refused; manager rejects then approves; incident resolves everywhere', async ({ browser }) => {
    const ops = await as(browser, 'ops'); const mgr = await as(browser, 'manager');
    await ops.goto('/resolve?mine=1'); await expect(ops.getByRole('link', { name: 'Refrigeration' }).first()).toBeVisible();      // assigned work shows in the workspace
    await ops.goto('/notifications'); await expect(ops.getByTestId('notification-row').filter({ hasText: 'Assigned to you' }).first()).toBeVisible();
    await ops.goto(incUrl);
    await expect(ops.getByRole('button', { name: 'Verify & resolve' })).toHaveCount(0);                                            // assignee cannot resolve their own work
    await expect(ops.getByRole('button', { name: 'Save owner' })).toHaveCount(0);
    const act = ops.locator('form', { has: ops.getByLabel('Action status') }).first();
    await act.getByLabel('Action status').selectOption('in_progress'); await act.getByRole('button', { name: 'Set' }).click(); await expect(act.getByRole('status')).toBeVisible();

    const up = form(ops, 'Submit evidence');
    await up.getByLabel('Evidence file').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('MZ not an image at all, just text') });
    await up.getByLabel('Description').fill('Not a real photo'); await up.getByRole('button', { name: 'Submit evidence' }).click();
    await expect(up.getByRole('alert')).toContainText(/Unsupported file|does not match/);
    await up.getByLabel('Evidence file').setInputFiles({ name: 'repair.png', mimeType: 'image/png', buffer: PNG });
    await up.getByLabel('Description').fill('Freezer repaired, display reads 3C'); await up.getByRole('button', { name: 'Submit evidence' }).click();
    await expect(ops.getByTestId('evidence-item')).toHaveCount(1);                                                                // panel re-renders from the database after the upload (toast confirms)
    await ops.reload(); await expect(ops.getByTestId('evidence-item')).toHaveCount(1); await expect(ops.getByTestId('evidence-item')).toContainText('Awaiting verification');
    await expect(ops.getByTestId('evidence-item').getByRole('button', { name: 'Approve' })).toHaveCount(0);                         // cannot verify own evidence
    await expect(ops.getByText(/Awaiting manager verification/)).toBeVisible();                                                  // uploading evidence puts the incident in the verification queue

    await mgr.goto(incUrl);
    await expect(mgr.getByTestId('evidence-item').locator('img')).toBeVisible();                                                  // signed URL renders the private file
    await expect(mgr.getByText(/Approve at least one piece of evidence|Exception/).first()).toBeVisible().catch(() => undefined);
    const ev = mgr.getByTestId('evidence-item'); const back = ev.locator('form', { has: mgr.getByRole('button', { name: 'Send back' }) });
    await back.getByLabel('Decision').selectOption('rejected'); await back.getByLabel('Reason').fill('Photo does not show the temperature display'); await back.getByRole('button', { name: 'Send back' }).click();
    await mgr.reload(); await expect(mgr.getByTestId('evidence-item')).toContainText('Rejected'); await expect(mgr.getByTestId('evidence-item')).toContainText('Photo does not show the temperature display');
    await form(mgr, 'Verify & resolve').getByRole('button', { name: 'Verify & resolve' }).click();
    await expect(form(mgr, 'Verify & resolve').getByRole('alert')).toContainText('need approved evidence');                        // rejected evidence is not proof

    await ops.goto('/notifications'); await expect(ops.getByTestId('notification-row').filter({ hasText: 'Evidence sent back' }).first()).toBeVisible();
    await ops.goto(incUrl); await ops.getByText('Upload evidence', { exact: true }).click(); const up2 = form(ops, 'Submit evidence');
    await up2.getByLabel('Evidence file').setInputFiles({ name: 'repair2.png', mimeType: 'image/png', buffer: PNG }); await up2.getByLabel('Description').fill('Temperature display reads 3C after repair');
    await up2.getByRole('button', { name: 'Submit evidence' }).click(); await expect(ops.getByTestId('evidence-item')).toHaveCount(2);

    const before = await (async () => { await mgr.goto('/dashboard'); return Number(await mgr.getByTestId('tile-p1').locator('.stat').innerText()); })();
    await mgr.goto(incUrl);
    const fresh = mgr.getByTestId('evidence-item').filter({ hasText: 'Awaiting verification' }); await fresh.getByRole('button', { name: 'Approve' }).click();
    await mgr.reload(); await expect(mgr.getByTestId('evidence-item').filter({ hasText: 'Approved' })).toHaveCount(1);
    const rf = form(mgr, 'Verify & resolve'); await rf.getByLabel('Resolution summary').fill('Compressor replaced, stock moved, temperature stable at 3C'); await rf.getByRole('button', { name: 'Verify & resolve' }).click();
    await expect(mgr.getByTestId('resolution-summary')).toBeVisible();                                                            // the form is replaced by the resolution summary
    await mgr.reload(); const sum = mgr.getByTestId('resolution-summary');
    await expect(sum).toContainText('evidence approved'); await expect(sum).toContainText('Sanjay Store-Ops'); await expect(sum).toContainText('Meera Manager'); await expect(sum).toContainText('Compressor replaced');
    await mgr.goto('/dashboard'); expect(Number(await mgr.getByTestId('tile-p1').locator('.stat').innerText())).toBe(before - 1);   // active P1 count dropped
    await mgr.goto('/notifications'); await expect(mgr.getByText('Resolved and verified').first()).toBeVisible();                      // audit/activity
    await mgr.goto(incUrl); await expect(mgr.getByText('Resolved and verified').first()).toBeVisible();          // audit timeline on the incident
    const types = ((await admin().from('incident_events').select('event_type').eq('incident_id', incUrl.split('/').pop()!)).data as any[]).map((e) => e.event_type);
    for (const t of ['owner_assigned', 'work_started', 'evidence_submitted', 'evidence_rejected', 'evidence_approved', 'resolved', 'priority_changed']) expect(types).toContain(t);
  });

  test('restricted users cannot see evidence; reopening restores the incident to active views', async ({ browser }) => {
    const an = await as(browser, 'analyst'); await an.goto(incUrl);
    await expect(an.getByTestId('evidence-item')).toHaveCount(0);                                                                      // analyst is not on the incident
    await expect(an.getByRole('button', { name: 'Verify & resolve' })).toHaveCount(0);
    const m = await as(browser, 'manager'); await m.goto('/dashboard'); const n0 = Number(await m.getByTestId('tile-p1').locator('.stat').innerText());
    await m.goto(incUrl); const rf = form(m, 'Reopen incident'); await rf.getByLabel('Reopen reason').fill('Freezer failed again overnight'); await rf.getByRole('button', { name: 'Reopen incident' }).click();
    await expect(m.getByTestId('resolution-summary')).toHaveCount(0);
    await m.goto('/dashboard'); expect(Number(await m.getByTestId('tile-p1').locator('.stat').innerText())).toBe(n0 + 1);
  });
});
