// v87: the fresh data that arrives a moment after the login redraws the screen; what the person has just ticked, typed or pressed there stays.
const { test, expect } = require('@playwright/test');
const { login, switchUser, nav, getDb } = require('./helpers');

test('the owner drops a payment from the plan, the data is refreshed, he approves: the dropped one is not authorized', async ({ page }) => {
  await login(page, 'Jihan', '2222', '', { stay: true });
  await page.evaluate(() => api('propose_payment', { items: [{ supplier: 'PT Kurma Nusantara', amount: 250000 }, { supplier: 'CV Buah Segar', amount: 100000 }] }));
  const plan = (await getDb(page)).approvals.filter(a => a.kind === 'pay_plan').slice(-1)[0];
  await switchUser(page, 'Pemilik', '1234');
  await nav(page, 'approvals');
  const card = page.locator(`.apr-card[data-req="${plan.request_id}"]`);
  await card.locator('[data-pp-item][data-idx="1"]').uncheck();
  await card.locator('[data-note]').fill('yang kedua nanti');
  await page.evaluate(() => refreshData(true)); // as after a login, or when the connection is back
  await expect(card.locator('[data-pp-item][data-idx="0"]')).toBeChecked();
  await expect(card.locator('[data-pp-item][data-idx="1"]')).not.toBeChecked();
  await expect(card.locator('[data-note]')).toHaveValue('yang kedua nanti');
  // also when he looks at another screen in between
  await nav(page, 'suppliers');
  await nav(page, 'approvals');
  await expect(card.locator('[data-pp-item][data-idx="1"]')).not.toBeChecked();
  await card.locator('[data-act="apr-decide"][data-d="approved"]').click();
  await expect(card).toHaveCount(0);
  const done = (await getDb(page)).approvals.find(a => a.request_id === plan.request_id);
  expect(JSON.parse(done.payload).items.map(i => i.approved)).toEqual([true, false]);
});

test('a refresh that arrives while a button is pressed waits for the finger: the tap is not lost', async ({ page }) => {
  await login(page, 'Jihan', '2222', '', { stay: true });
  await page.click('#nav [data-view="settings"]');
  await page.fill('#nu-name', 'Joko Angkut');
  const btn = page.locator('[data-act="user-add"]');
  await btn.scrollIntoViewIfNeeded();
  await btn.hover();
  await page.mouse.down();
  const redrawn = page.evaluate(() => refreshData(true));
  await page.waitForTimeout(700); // the answer is there, the finger still down
  await page.mouse.up();
  await expect(page.locator('#view-absensi')).toBeVisible();
  await expect(page.locator('#att-editor #aw-name')).toHaveValue('Joko Angkut');
  expect(await redrawn).toBe(true);
});
