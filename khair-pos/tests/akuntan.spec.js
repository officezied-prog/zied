// v17 accountant (akuntan): read-only owner app — reports, history, goods in/out, customers, suppliers, returns, bank.
// Purchase prices only when the owner allows it; profit never; every write refused by the server (mock = same rules).
const { test, expect } = require('@playwright/test');
const { login, openApp, enterKey, typePin, getDb, nav, editDb, asUser, staffSession } = require('./helpers');

async function addAkuntan(page) {
  await openApp(page);
  const hash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await editDb(page, `db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true });`, hash);
}
async function loginRina(page) {
  await page.reload();
  await expect(page.locator('#login')).toBeVisible();
  await enterKey(page);
  await staffSession(page, 'Lestari', '5555'); // through Khair Kasir
  await expect(page.locator('#app')).toBeVisible();
}

test('accountant: lands on reports, sees only the audit views, cannot change anything', async ({ page }) => {
  await addAkuntan(page);
  await loginRina(page);
  await expect(page.locator('#view-reports')).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/\bro\b/);
  const views = await page.locator('#nav [data-view]').evaluateAll(b => b.map(x => x.dataset.view));
  expect(views.sort()).toEqual(['approvals', 'bank', 'cold', 'customers', 'field', 'finance', 'gudang', 'history', 'invchg', 'inventaris', 'koreksi', 'products', 'purchases', 'reports', 'retur', 'settings', 'shoplist', 'suppliers']); // inventaris = v86 // finance = Keuangan (v67) // gudang = Bahan baku + Produksi stok only (v68) // invchg = Perubahan faktur, the invoice-change audit (v37) // field = the field page, read-only (v36) // shoplist = send a rep the shops of a street from Google Maps (v33) // cold = البرادات page (read-only there too); products = create-only (v22); approvals = the manager-or-accountant inbox (v29)
  await page.evaluate(() => go('pos'));
  await expect(page.locator('#view-reports')).toBeVisible(); // POS is not reachable
  await nav(page, 'purchases');
  await expect(page.locator('#pu-sup')).toHaveCount(0); // no goods-in form
  await expect(page.locator('#pu-hist [data-act="pu-doc"]').first()).toBeVisible();
  await expect(page.locator('#pu-hist [data-act="pu-fix"]').first()).toBeHidden();
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await page.locator('#pu-hist [data-act="pu-doc"]').first().click();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  await expect(page.locator('#print-area .tot tr.b td')).toContainText(['TOTAL']); // v59: the note's prices and total, without the owner's setting
  await nav(page, 'customers');
  await page.locator('[data-act="cust-open"]').filter({ hasText: 'Toko Berkah' }).click();
  await expect(page.locator('#cd-ledger #led-docs')).toBeVisible();
  await expect(page.locator('[data-act="cust-pay"]')).toBeHidden();
  await expect(page.locator('#cd-statement')).toBeVisible();
  await page.keyboard.press('Escape');
  for (const v of ['suppliers', 'retur', 'bank', 'history']) await nav(page, v);
  // the server refuses every write
  for (const [a, d] of [['save_sale', { items: [] }], ['receive_payment', { customer_id: 1, amount: 1 }], ['save_purchase', { supplier: 'X' }], ['save_settings', { settings: {} }], ['request_return', {}], ['request_void', { invoice_no: 'X', reason: 'x' }]]) { // v36: list_approvals is allowed (shared mgr_akuntan requests)
    expect((await asUser(page, 'Lestari', '5555', a, d)).error).toBe('FORBIDDEN');
  }
  const r = await asUser(page, 'Lestari', '5555', 'daily_report', { date: await page.evaluate(() => today()) });
  expect(r.report).toBeTruthy(); expect(r.report.profit).toBeUndefined();
});

test('accountant: Products is read-only but can ADD a new product; editing an existing one stays blocked (v22)', async ({ page }) => {
  await addAkuntan(page);
  await loginRina(page);
  await nav(page, 'products');
  await expect(page.locator('#view-products')).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/\bro\b/);
  // read-only view: the owner/manager per-product controls are gone, only "add new" is offered
  await expect(page.locator('#view-products [data-act="prod-new"]')).toBeVisible();
  await expect(page.locator('#view-products [data-act="import-csv"]')).toHaveCount(0); // no CSV import (owner only)
  await expect(page.locator('#pr-inact')).toHaveCount(0); // no "show inactive" toggle (owner only)
  await expect(page.locator('#prod-table [data-act="price-change"]')).toHaveCount(0); // no price edit (manager only)
  await expect(page.locator('#prod-table [data-act="stock-adj"]')).toHaveCount(0); // no stock adjust (owner / manager only)
  await expect(page.locator('#prod-table tr.click')).toHaveCount(0); // rows are not click-to-edit
  // create a NEW product end-to-end
  const before = (await getDb(page)).products.length;
  await page.click('#view-products [data-act="prod-new"]');
  await expect(page.locator('#pf')).toBeVisible();
  await page.fill('#pf-name', 'Teh Akuntan');
  await page.fill('#pf-retail_price', '5000');
  await page.check('#pf-rp-no'); // v73: can it be repacked? — answered
  await page.click('#pf-save');
  await expect(page.locator('.toast.ok').first()).toBeVisible();
  const db = await getDb(page);
  expect(db.products.length).toBe(before + 1);
  const made = db.products.find(p => p.name === 'Teh Akuntan');
  expect(made && made.retail_price).toBe(5000);
  // editing an existing product is refused by the server (create-only)
  const other = db.products.find(p => p.name !== 'Teh Akuntan');
  expect((await asUser(page, 'Lestari', '5555', 'save_product', { id: other.id, name: other.name, retail_price: 1 })).error).toBe('FORBIDDEN');
});

test('owner allows purchase prices for the accountant; profit stays hidden; invoice due days saved', async ({ page }) => {
  await addAkuntan(page);
  await editDb(page, 'db.settings.akuntan_sees_cost = false;'); // v82: on by default — here the owner had switched it off
  const from = await page.evaluate(() => addDays(today(), -30)), to = await page.evaluate(() => today());
  let g = await asUser(page, 'Lestari', '5555', 'get_sales', { from, to });
  expect(g.purchases.length).toBeGreaterThan(0);
  expect(g.purchases.every(p => p.cost_price === undefined)).toBe(true);
  await login(page, 'Pemilik', '1234', '', { stay: true });
  await nav(page, 'settings');
  await page.fill('#st-due-days', '200');
  await page.click('#st-save-inv');
  await expect(page.locator('#st-inv-err')).toHaveText('Isi 0–120 hari');
  await page.fill('#st-due-days', '30');
  await page.check('#st-ak-cost');
  await page.click('#st-save-inv');
  await expect(page.locator('.toast.ok')).toBeVisible();
  const db = await getDb(page);
  expect(db.settings).toMatchObject({ invoice_due_days: 30, akuntan_sees_cost: true });
  g = await asUser(page, 'Lestari', '5555', 'get_sales', { from, to });
  expect(g.purchases.some(p => p.cost_price > 0)).toBe(true);
  expect(g.sales.every(s => s.profit === undefined) && g.items.every(i => i.line_profit === undefined)).toBe(true);
  // the role can be given from the user list
  await expect(page.locator('#nu-role option[value="akuntan"]')).toHaveCount(1);
});
