// v84 security: the device pass. After a login with the account's own PIN the server answers `dev_trust`; the app keeps it on
// this phone (localStorage `kpos.trust`, per account, shared by every Khair app) and sends it with every request — the login
// included — so wrong PINs typed on OTHER phones never lock this one out (worker/test/v84.test.js has the server side).
const { test, expect } = require('@playwright/test');
const { sha, blockLiveBackend } = require('./helpers');

const API = 'https://khair-mart-jumla.officezied.workers.dev/webhook/khair-pos';
const KEY = 'test-store-key';
const PASS = 'pass-of-jihan-on-this-phone_0123456789abcdefABCDEF';

function fakeBackend() {
  const st = { requests: [] };
  st.handle = async route => {
    const body = JSON.parse(route.request().postData());
    st.requests.push(body);
    const send = obj => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify(obj) });
    if (body.key !== KEY) return send({ ok: false, error: 'BAD_KEY', message: 'unknown key' });
    if (body.action === 'users') return send({ ok: true, users: [{ name: 'Jihan', role: 'manager' }] });
    if (body.pin_hash !== sha(`${KEY}:jihan:4321`)) return send({ ok: false, error: 'BAD_PIN', message: 'bad pin' });
    // like the Worker: the pass only when the phone has none / an old one
    const pass = body.dev_trust === PASS ? {} : { dev_trust: PASS };
    switch (body.action) {
      case 'login': return send(Object.assign({ ok: true, user: { name: 'Jihan', role: 'manager' } }, pass));
      case 'bootstrap': return send(Object.assign({ ok: true, products: [], customers: [], settings: { store_name: 'Khair Mart', paper: '80', survey_questions: [] }, users: [{ name: 'Jihan', role: 'manager', active: true }], server_time: new Date().toISOString() }, pass));
      default: return send(Object.assign({ ok: true }, pass));
    }
  };
  return st;
}

async function signIn(page) {
  await page.click('[data-act="login-user"][data-name="Jihan"]');
  for (const d of '4321') await page.click(`[data-act="pin-key"][data-k="${d}"]`);
  await page.click('[data-act="pin-key"][data-k="ok"]');
  await expect(page.locator('#view-home')).toBeVisible();
}

test('v84: the device pass is kept per account and sent with every later request, the next login included', async ({ page }) => {
  const be = fakeBackend();
  await blockLiveBackend(page);
  await page.route(API, be.handle);
  await page.goto('index.html');
  await page.fill('#lg-key', KEY);
  await page.click('[data-act="login-key"]');
  await signIn(page);

  // the first login of this phone has no pass yet; the answer brings it and it is kept under the account's name
  const first = be.requests.find(r => r.action === 'login');
  expect(first.dev_trust).toBeUndefined();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kpos.trust') || '{}'))).toEqual({ jihan: PASS });
  // every request after it carries the pass
  await expect.poll(() => be.requests.filter(r => r.action === 'bootstrap').length).toBeGreaterThan(0);
  const after = be.requests.slice(be.requests.indexOf(first) + 1).filter(r => r.user);
  expect(after.length).toBeGreaterThan(0);
  for (const r of after) expect(r.dev_trust).toBe(PASS);
  // the store-key-only list of names never carries a pass
  for (const r of be.requests.filter(r => r.action === 'users')) expect(r.dev_trust).toBeUndefined();

  // next time the app is opened: the login itself carries the pass (a stranger's lock does not refuse this phone)
  be.requests.length = 0;
  await page.evaluate(() => sessionStorage.clear()); // the app opened afresh (no session left)
  await page.reload();
  await signIn(page);
  const again = be.requests.find(r => r.action === 'login');
  expect(again.dev_trust).toBe(PASS);
  // a bad value in storage never breaks the app
  await page.evaluate(() => { localStorage.setItem('kpos.trust', '[1,2'); sessionStorage.clear(); });
  be.requests.length = 0;
  await page.reload();
  await signIn(page);
  expect(be.requests.find(r => r.action === 'login').dev_trust).toBeUndefined();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('kpos.trust') || '{}'))).toEqual({ jihan: PASS });
});
