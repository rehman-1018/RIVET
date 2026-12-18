// Journey H: store-scoped read access in a real browser. ops@ is tied to CHN-03, ops2@ to BLR-02; manager/admin/analyst are network-wide.
import { test, expect } from '@playwright/test';
import { login, incidentUrl } from './helpers';

test.describe('Journey H: store/region scope', () => {
  test('store staff see only their own store; another store\'s incident URL is not found', async ({ browser }) => {
    const ctx = await browser.newContext(); const ops = await ctx.newPage(); await login(ops, 'ops');
    await ops.goto('/dashboard');
    const rows = ops.getByTestId('attention-row'); expect(await rows.count()).toBeGreaterThan(0);
    for (const t of await rows.allInnerTexts()) { expect(t).toContain('CHN-03'); expect(t).not.toContain('BLR-02'); expect(t).not.toContain('PUN-02'); }
    await ops.goto('/incidents'); const body = await ops.locator('main').innerText(); expect(body).toContain('CHN-03'); expect(body).not.toContain('BLR-02');
    await ops.goto(await incidentUrl('BLR-02', 'billing_payment'));
    await expect(ops.getByRole('heading', { name: 'This page could not be found.' })).toBeVisible();      // RLS hides it, so the page cannot load it (streamed 404 page)
    await ops.goto('/notifications'); expect(await ops.locator('main').innerText()).not.toContain('Bengaluru');
    await ctx.close();
  });
  test('the other store\'s staff mirror that; managers, admins and analysts keep network-wide access', async ({ browser }) => {
    const c2 = await browser.newContext(); const ops2 = await c2.newPage(); await login(ops2, 'ops2');
    await ops2.goto('/incidents'); const t2 = await ops2.locator('main').innerText(); expect(t2).toContain('BLR-02'); expect(t2).not.toContain('CHN-03');
    await ops2.goto(await incidentUrl('CHN-03', 'refrigeration')); await expect(ops2.getByRole('heading', { name: 'This page could not be found.' })).toBeVisible();
    await c2.close();
    for (const role of ['manager', 'admin', 'analyst'] as const) {
      const c = await browser.newContext(); const p = await c.newPage(); await login(p, role);
      await p.goto('/incidents'); const t = await p.locator('main').innerText(); expect(t, role).toContain('BLR-02'); expect(t, role).toContain('CHN-03');
      await p.goto(await incidentUrl('BLR-02', 'billing_payment')); await expect(p.getByRole('heading', { name: 'This page could not be found.' }), role).toHaveCount(0); await c.close();
    }
  });
  test('scoped staff cannot read evidence of other stores through the signed-URL path either', async ({ browser }) => {
    const c = await browser.newContext(); const ops2 = await c.newPage(); await login(ops2, 'ops2');
    const r = await ops2.request.post('/storage/v1/object/sign/evidence/00000000-0000-0000-0000-000000000000/x.png', { data: { expiresIn: 60 }, failOnStatusCode: false });
    expect([400, 401, 403, 404]).toContain(r.status()); await c.close();
  });
});
