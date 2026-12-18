import { test, expect } from '@playwright/test';
import { login, incidentUrl, admin } from './helpers';

test.describe('Journey B: incident operations', () => {
  test('Signal Watch → incident → assign, status, note, action → persisted after refresh', async ({ page }) => {
    await login(page, 'manager');
    await page.goto('/signals');
    await expect(page.getByLabel('Signal summary')).toContainText('Signals matching3');   // 3 active planted signals (the page renders cards, not a table)
    await page.getByRole('link', { name: 'AC / temperature' }).click();
    await expect(page).toHaveURL(/\/incidents\/[0-9a-f-]{36}/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Pune 2');
    const form = (btn: string) => page.locator('form', { has: page.getByRole('button', { name: btn }) });

    await form('Save owner').getByRole('combobox').selectOption({ label: 'Meera Manager (manager)' });
    await form('Save owner').getByRole('button', { name: 'Save owner' }).click();
    await expect(form('Save owner').getByRole('status')).toHaveText('Owner updated.');

    await form('Update status').getByRole('combobox').selectOption('investigating');
    await form('Update status').getByRole('button', { name: 'Update status' }).click();
    await expect(form('Update status').getByRole('status')).toHaveText('Status updated.');

    await page.getByPlaceholder('Internal note').fill('Technician booked for 3pm (e2e).');
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Note added.' })).toBeVisible();

    const create = form('Create action');
    await create.getByLabel('Title').fill('Dispatch HVAC technician (e2e)');
    await create.getByLabel('Due date').fill('2026-12-15');
    await create.getByRole('combobox', { name: 'Owner' }).selectOption({ label: 'Arjun Analyst' });
    await create.getByRole('button', { name: 'Create action' }).click();
    await expect(create.getByRole('status')).toHaveText('Action created.');

    await page.reload();                                                           // persistence check, from a cold page load
    await expect(form('Save owner').getByRole('combobox')).toHaveValue(await admin().from('users').select('id').eq('email', 'manager@rivet.demo').single().then((r) => (r.data as any).id));
    await expect(form('Update status').getByRole('combobox')).toHaveValue('investigating');
    await expect(page.getByText('Technician booked for 3pm (e2e).')).toBeVisible();
    await expect(page.getByText('Meera Manager · ').first()).toBeVisible();        // note author
    await expect(page.locator('div.font-bold', { hasText: 'Dispatch HVAC technician (e2e)' })).toBeVisible();
    await expect(page.getByText('Status changed from new to investigating')).toBeVisible();   // audit timeline

    const url = await incidentUrl('PUN-02', 'ac_temperature'); const id = url.split('/').pop()!;
    const { data: ev } = await admin().from('incident_events').select('event_type').eq('incident_id', id);
    expect((ev as any[]).map((e) => e.event_type)).toEqual(expect.arrayContaining(['status_changed', 'owner_assigned', 'note_added', 'action_started']));
  });
  test('viewer sees evidence but no operation controls', async ({ page }) => {
    await login(page, 'viewer'); await page.goto(await incidentUrl('BLR-02', 'billing_payment'));
    await expect(page.getByRole('heading', { name: /Evidence timeline/ })).toBeVisible();
    await expect(page.getByText('read-only access')).toBeVisible();
    for (const b of ['Update status', 'Save owner', 'Add note', 'Create action']) await expect(page.getByRole('button', { name: b })).toHaveCount(0);
  });
});
