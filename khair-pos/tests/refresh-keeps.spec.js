// v87: the fresh data that arrives a moment after the login redraws the screen; what the person has just ticked, typed or pressed there stays.
const { test, expect } = require('@playwright/test');
const { login, switchUser, nav, getDb, settled } = require('./helpers');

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
  await settled(page);
  await page.click('#nav [data-view="settings"]');
  await page.fill('#nu-name', 'Joko Angkut');
  const btn = page.locator('[data-act="user-add"]');
  await btn.hover();
  await page.mouse.down();
  const redrawn = page.evaluate(() => refreshData(true));
  await page.waitForTimeout(700); // the answer is there, the finger still down
  await page.mouse.up();
  await expect(page.locator('#view-absensi')).toBeVisible();
  await expect(page.locator('#att-editor #aw-name')).toHaveValue('Joko Angkut');
  expect(await redrawn).toBe(true);
});

test('another person opens the app on this device: never the last one\'s approvals, not even before his own have come', async ({ page }) => {
  await login(page, 'Jihan', '2222', '', { stay: true });
  await page.evaluate(() => api('propose_payment', { items: [{ supplier: 'PT Kurma Nusantara', amount: 250000 }, { supplier: 'CV Buah Segar', amount: 100000 }] }));
  await nav(page, 'approvals');
  const card = page.locator('.apr-card[data-kind="pay_plan"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-pp-item]').first()).toBeDisabled(); // the owner's to decide
  // the owner's own list comes late, and an answer to the manager comes in after his login
  await page.evaluate(() => {
    const rq = MockServer.request.bind(MockServer);
    MockServer.request = async (b, o) => { const r = await rq(b, o); if (b.action === 'list_approvals') await new Promise(z => setTimeout(z, 1500)); return r; };
    pollApprovals();
  });
  await page.click('#tb-lock');
  await page.click('[data-act="login-user"][data-name="Pemilik"]');
  for (const d of '1234') await page.click(`[data-act="pin-key"][data-k="${d}"]`);
  await page.click('[data-act="pin-key"][data-k="ok"]');
  await expect(page.locator('#app')).toBeVisible();
  await page.evaluate(() => { window.SEEN = []; go('approvals'); const look = () => { document.querySelectorAll('[data-pp-item]').forEach(x => SEEN.push(x.disabled + ',' + x.checked)); if (!window.STOP) requestAnimationFrame(look); }; look(); });
  await expect(card.locator('[data-pp-item]').first()).toBeEnabled();
  expect(await page.evaluate(() => { window.STOP = true; return [...new Set(SEEN)]; })).toEqual(['false,true']); // only his own list, ticked, his to change
});

test('a list asked for before a decision comes in after it: the decided card does not come back', async ({ page }) => {
  await login(page, 'Jihan', '2222', '', { stay: true });
  await page.evaluate(() => api('propose_payment', { items: [{ supplier: 'PT Kurma Nusantara', amount: 250000 }] }));
  await switchUser(page, 'Pemilik', '1234');
  await nav(page, 'approvals');
  const card = page.locator('.apr-card[data-kind="pay_plan"]');
  await expect(card.locator('[data-pp-item]')).toBeEnabled();
  await settled(page); // the login's own lists have come
  await page.evaluate(() => {
    const rq = MockServer.request.bind(MockServer);
    MockServer.request = async (b, o) => { const r = await rq(b, o); if (b.action === 'list_approvals') await new Promise(z => setTimeout(z, 1200)); return r; };
    window.LATE = pollApprovals();
  });
  await page.waitForTimeout(300);
  await card.locator('[data-act="apr-decide"][data-d="approved"]').click();
  await expect(card).toHaveCount(0);
  await page.evaluate(() => LATE);
  await expect(card).toHaveCount(0);
  await page.evaluate(() => pollApprovals()); // the next one is taken again
  expect(await page.evaluate(() => AP.from === AP.n && AP.loaded)).toBe(true);
});

test('the names come in while a PIN digit is pressed: the digit is not lost', async ({ page }) => {
  await login(page, 'Pemilik', '1234', '', { stay: true });
  await settled(page);
  await page.evaluate(() => {
    const rq = MockServer.request.bind(MockServer);
    MockServer.request = async (b, o) => { const r = await rq(b, o); if (b.action === 'users') { await new Promise(z => { window.NAMES = z; }); } return r; };
    L.users = [];
  });
  await page.click('#tb-lock');
  await page.click('[data-act="login-user"][data-name="Pemilik"]');
  await page.waitForFunction(() => typeof NAMES === 'function');
  await page.hover('[data-act="pin-key"][data-k="1"]');
  await page.mouse.down();
  await page.evaluate(() => NAMES());
  await page.waitForTimeout(200);
  await page.mouse.up();
  await expect(page.locator('.pin-dots i.f')).toHaveCount(1);
  for (const k of ['2', '3', '4', 'ok']) await page.click(`[data-act="pin-key"][data-k="${k}"]`);
  await expect(page.locator('#app')).toBeVisible();
});
