// v84 security: Khair Kasir keeps the device pass (`dev_trust`) each account's own login brought, per account (the shared
// counter device: one pass per cashier who signed in on it), and sends it with that account's requests, its login included.
// The server side is worker/test/v84.test.js; the owner app's is tests/device-pass.spec.js.
const { test, expect } = require('@playwright/test');
const crypto = require('crypto');

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const API = /^https:\/\/khair-mart-jumla\.officezied\.workers\.dev\//;
const KEY = 'test-store-key';
const OLD = 'old-pass-of-siti_0123456789abcdef0123456789';
const NEW = 'new-pass-of-siti_ABCDEF0123456789abcdef0123';

test('v84: the login carries the pass kept on this device and keeps the new one the server answers', async ({ page }) => {
  const seen = [];
  await page.addInitScript(([old]) => {
    if (!localStorage.getItem('kpos.device_consent')) localStorage.setItem('kpos.device_consent', JSON.stringify({ ok: false, at: new Date().toISOString() }));
    if (!sessionStorage.getItem('t.once')) { sessionStorage.setItem('t.once', '1'); localStorage.setItem('kpos.trust', JSON.stringify({ siti: old, rina: 'pass-of-rina' })); }
  }, [OLD]);
  await page.route(API, async route => {
    let body = {}; try { body = JSON.parse(route.request().postData() || '{}'); } catch (e) { body = {}; }
    seen.push(body);
    const send = obj => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify(obj) });
    if (body.key !== KEY) return send({ ok: false, error: 'BAD_KEY', message: 'unknown key' });
    if (body.action === 'users') return send({ ok: true, users: [{ name: 'Siti', role: 'kasir' }, { name: 'Rina', role: 'kasir' }] });
    if (body.pin_hash !== sha(`${KEY}:siti:1111`)) return send({ ok: false, error: 'BAD_PIN', message: 'PIN salah' });
    if (body.action === 'login') return send({ ok: true, user: { name: 'Siti', role: 'kasir' }, dev_trust: NEW });
    return send({ ok: false, error: 'INVALID', message: 'not in this test' });
  });
  await page.goto('kasir/index.html');
  await page.locator('#lg-key').fill(KEY);
  await page.click('[data-act="login-key"]');
  await page.click('#users [data-act="login-user"][data-name="Siti"]');
  for (const d of '1111') await page.click(`[data-act="pin-key"][data-k="${d}"]`);
  await page.click('[data-act="pin-key"][data-k="ok"]');

  await expect.poll(() => seen.filter(b => b.action === 'login').length).toBe(1);
  const login = seen.find(b => b.action === 'login');
  expect(login.dev_trust).toBe(OLD); // Siti's own pass, never Rina's
  expect(seen.find(b => b.action === 'users').dev_trust).toBeUndefined();
  // the new pass replaces only Siti's; Rina's stays
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('kpos.trust') || '{}'))).toEqual({ siti: NEW, rina: 'pass-of-rina' });
});
