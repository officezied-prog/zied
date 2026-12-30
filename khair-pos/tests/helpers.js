// Shared helpers for the Khair Mart POS e2e tests (mock backend, ?mock=1).
const { expect } = require('@playwright/test');
const crypto = require('crypto');
const path = require('path');

const NF = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const NF1 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const rp = n => (Math.round(n) < 0 ? '-Rp ' : 'Rp ') + NF.format(Math.abs(Math.round(n)));
const pct = p => NF1.format(p) + '%';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const SHOTS = path.join(__dirname, 'screenshots');

function jktToday(offsetDays = 0) {
  const d = new Date(Date.now() + 7 * 3600000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

/** The location consent bar (v11) is answered "Tidak" for the general suites; devices.spec passes { consent: null } to see it. */
async function openApp(page, query = '', opts = {}) {
  const consent = opts.consent === undefined ? 'no' : opts.consent;
  if (consent && !page.__consentInit) { page.__consentInit = true; await page.addInitScript(c => { try { if (!localStorage.getItem('kpos.loc_consent')) localStorage.setItem('kpos.loc_consent', c); } catch (e) { } }, consent); }
  await page.goto('index.html?mock=1' + query);
  await expect(page.locator('#login')).toBeVisible();
}

async function enterKey(page) {
  await page.locator('#lg-key').fill('demo');
  await page.click('[data-act="login-key"]');
}

async function typePin(page, pin) {
  for (const d of pin) await page.click(`[data-act="pin-key"][data-k="${d}"]`);
  await page.click('[data-act="pin-key"][data-k="ok"]');
}

/** Logs in. Owner and manager sell without a cash drawer (v15: only kasir accounts open one, in Khair Kasir).
 *  Owner/manager land on Beranda; the helper then goes to the POS screen unless opts.stay. */
/** What Khair Kasir hands over when a manager or accountant goes on to the management screens: the session in this tab. */
async function staffSession(page, user, pin, query = '') {
  if (await page.locator('#login').isVisible()) await expect(page.locator('[data-act="login-user"]').first()).toBeVisible(); // the demo data is fully written
  const role = await page.evaluate(n => (JSON.parse(localStorage.getItem('kmock.db')).users.find(u => u.name === n) || {}).role, user);
  await page.evaluate(([u, r, h]) => { localStorage.setItem('kpos.mock.key', JSON.stringify('demo')); localStorage.setItem('kpos.mock.session', JSON.stringify({ user: u, role: r })); sessionStorage.setItem('kpos.mock.session', JSON.stringify({ user: u, role: r, pin_hash: h })); }, [user, role, sha(`demo:${user.toLowerCase()}:${pin}`)]);
  await page.goto('index.html?mock=1' + query);
}
/** Another person takes over this device: the owner unlocks here; staff come through Khair Kasir (session hand-off). */
async function switchUser(page, user, pin, query = '') {
  if (user === 'Pemilik') {
    await page.click('#tb-lock');
    await page.click(`[data-act="login-user"][data-name="${user}"]`);
    await typePin(page, pin);
  } else await staffSession(page, user, pin, query);
  await expect(page.locator('#app')).toBeVisible();
}
async function login(page, user = 'Pemilik', pin = '1234', query = '', opts = {}) {
  // v36 (owner 2026-10-11): the owner no longer sells — his cashier page is a read-only list of today's sales. A test that
  // logs in to land on the selling screen (no opts.stay) sells as the manager, who still does; opts.stay keeps the owner.
  if (user === 'Pemilik' && !opts.stay) { user = 'Jihan'; pin = '2222'; }
  await openApp(page, query, opts);
  await enterKey(page);
  if (user === 'Pemilik') {
    await page.click(`[data-act="login-user"][data-name="${user}"]`);
    await typePin(page, pin);
  } else await staffSession(page, user, pin, query); // staff come through Khair Kasir (owner's decision 07 Oct)
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#shift-open')).toHaveCount(0);
  if (opts.stay) return;
  if (!(await page.locator('#view-pos').isVisible())) await nav(page, 'pos');
  await expect(page.locator('#pos-grid .pcard').first()).toBeVisible();
}

const getDb = page => page.evaluate(() => JSON.parse(localStorage.getItem('kmock.db')));
const productByName = (db, re) => db.products.find(p => re.test(p.name));

async function nav(page, view) {
  // The cash-drawer ('kas') is merged into the cashier page as a sub-tab (no nav button of
  // its own): go to the cashier page, then click the صندوق sub-tab.
  if (view === 'kas') {
    const posBtn = page.locator('#nav [data-view="pos"]');
    if (await posBtn.isVisible()) await posBtn.click();
    else { await page.click('#nav-more'); await page.click('#more-list [data-view="pos"]'); }
    await page.click('[data-act="cashier-tab"][data-tab="kas"]');
    await expect(page.locator('#view-kas')).toBeVisible();
    return;
  }
  const btn = page.locator(`#nav [data-view="${view}"]`);
  if (await btn.isVisible()) await btn.click();
  else { await page.click('#nav-more'); await page.click(`#more-list [data-view="${view}"]`); }
  await expect(page.locator(`#view-${view}`)).toBeVisible();
}

/** Search, tap the first card → quantity sheet (qty, default 1) → Tambah. */
async function addBySearch(page, query, qty) {
  const s = page.locator('#pos-search');
  await s.fill(query);
  await page.locator('#pos-grid .pcard').first().click();
  await confirmQty(page, qty);
  await s.fill('');
}
/** The quantity sheet is open: optionally type a quantity, then confirm. */
async function confirmQty(page, qty) {
  await expect(page.locator('#qty-sheet')).toBeVisible();
  if (qty != null) await page.fill('#qs-qty', String(qty));
  await page.click('#qs-ok');
  await expect(page.locator('#qty-sheet')).toHaveCount(0);
}

/** Checkout ("Bayar & Simpan"): no survey step any more, the receipt is shown at once. */
async function checkoutSkip(page) {
  await page.click('#btn-checkout');
  await expect(page.locator('#survey')).toHaveCount(0);
  await expect(page.locator('.modal #receipt')).toBeVisible();
}

/** A real image (PNG of the current page) to feed the photo inputs. */
async function photoFile(page, name = 'foto.png') {
  return { name, mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 240 } }) };
}

/** Calls the (mock) API as another user from the current page, the way the separate cashier app would.
 *  Resolves to the response, or { error: CODE } on {ok:false}. */
function asUser(page, user, pin, action, data = {}) {
  return page.evaluate(async ({ user, pin, action, data }) => {
    const pin_hash = await KPOS.pinHash('demo', user, pin);
    try { return await apiRaw(action, data, { key: 'demo', user, pin_hash }); } catch (e) { return { error: e.code, message: e.message }; }
  }, { user, pin, action, data });
}
/** Kasir / sales accounts are sent to their own app: log in and assert the redirect screen (target apps stubbed). */
async function loginKasirRedirect(page, user = 'Siti', pin = '1111') {
  await page.route('**/kasir/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Khair Kasir (stub)</title><p>kasir app</p>' }));
  await page.route('**/sales/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Khair Sales (stub)</title><p>sales app</p>' }));
  await page.addInitScript(() => { try { if (!sessionStorage.getItem('kr')) { sessionStorage.setItem('kr', '1'); localStorage.removeItem('kpos.mock.session'); } } catch (e) { } });
  await openApp(page);
  if (await page.locator('#lg-key').count()) await enterKey(page);
  await staffSession(page, user, pin); // a cashier or sales session that reaches the owner app
  await expect(page.locator('#kasir-redirect')).toBeVisible();
}

/** Read-modify-write of the mock database (stands in for server-side changes). */
const editDb = (page, fn, arg) => page.evaluate(([src, a]) => { const db = JSON.parse(localStorage.getItem('kmock.db')); new Function('db', 'arg', src)(db, a); localStorage.setItem('kmock.db', JSON.stringify(db)); }, [fn, arg]);
/** Block Leaflet (vendor/leaflet, formerly cdnjs) and OSM tiles so the map must use its SVG fallback. */
async function blockMapNetwork(page) {
  await page.route(/cdnjs\.cloudflare\.com|\/vendor\/leaflet\//, r => r.abort());
  await page.route(/tile\.openstreetmap\.org/, r => r.abort());
}

/** A real-mode test never reaches the live Worker (it did for the chat / field / attendance calls it does not answer itself: since the
 *  v71 login gate those answered BAD_KEY for the test key and the app went back to the login — CI red, local green, as this machine has
 *  no route to the Worker). Everything the test does not answer is cut, as offline. Call it BEFORE the test's own page.route (Playwright
 *  tries the routes added last first). */
async function blockLiveBackend(page) {
  await page.route(/^https:\/\/khair-mart-jumla\.officezied\.workers\.dev\//, r => r.abort('internetdisconnected'));
}

async function closeModals(page) {
  while (await page.locator('.modal-bg').count()) {
    await page.locator('.modal-bg').last().locator('[data-act="modal-close"]').first().click();
  }
}

/** v16: goods-in needs "who brought the goods" (require_carrier, default on): picks one in the owner purchase form. */
async function pickCarrier(page, type = 'pemasok') {
  const b = page.locator(`#pu-car-${type}`);
  if (!/\bon\b/.test((await b.getAttribute('class')) || '')) await b.click();
  await expect(page.locator(`#pu-car-${type}`)).toHaveClass(/\bon\b/);
}
const CARRIER = { type: 'pemasok', name: 'Pak Darto', vehicle: 'B 9012 TTF' };
/** v50 "type to find" picker (shared/pick.js): type text in #<id>-q, tap the option for `value`, check it is chosen. */
async function pick(page, id, text, value) {
  if (await page.locator(`#${id}-v`).isVisible()) await page.locator(`#${id}-v .kp-l`).click();
  await page.fill(`#${id}-q`, text);
  await page.locator(`#${id}-list [data-pick="${value}"]`).click();
  await expect(page.locator('#' + id)).toHaveAttribute('data-value', String(value));
}
/** Scrolls to an element. The fresh data after a login (or a second answer) may redraw the screen meanwhile and replace it;
 *  Playwright's own scrollIntoViewIfNeeded then fails instead of looking for the new one. */
const scrollTo = loc => expect(() => loc.scrollIntoViewIfNeeded({ timeout: 2000 })).toPass({ timeout: 10000 });
/** The fresh data after the login has come and is on the screen; nothing else is on its way. */
const settled = page => page.waitForFunction(() => bootApplied > 0 && !API_PENDING.size);

module.exports = { scrollTo, settled, pick, staffSession, switchUser, pickCarrier, CARRIER, rp, pct, sha, SHOTS, jktToday, openApp, enterKey, typePin, login, getDb, productByName, nav, addBySearch, confirmQty, checkoutSkip, closeModals, photoFile, asUser, loginKasirRedirect, editDb, blockMapNetwork, blockLiveBackend };
