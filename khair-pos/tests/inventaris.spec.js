// v86 (owner 2026-12-30: «I would like the Khair application to have a complete Inventory Management and Reporting System, similar to the
// inventory report shown in the attached Majoo screenshot»): Laporan inventaris — opening stock, in, sold, other, balance, cost and value
// per product and period, the total value of the stock, Excel laid out like Majoo's; the cost price edited from its own menu, the total
// following at once, every change kept with its date. Owner, manager, accountant; the manager's and the accountant's changes are asked.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const H = require('./helpers');
const X = require('./xlsx-read');

const num = s => Number(String(s).replace(/[^\d,−-]/g, '').replace('−', '-').replace(',', '.') || 0);
const day = n => new Date(Date.parse(H.jktToday() + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
const dmy = s => s.split('-').reverse().join('/');
const active = db => db.products.filter(p => p.active !== false);
const worth = db => active(db).reduce((a, p) => a + Math.round(Math.max(0, p.stock) * p.cost_price), 0);
const cell = async (row, c) => num(await row.locator(`[data-c="${c}"]`).evaluate(e => e.firstChild.textContent));
async function file(page, click) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(click)]);
  return { name: dl.suggestedFilename(), files: X.unzip(fs.readFileSync(await dl.path())) };
}
async function accountant(page, more = '') {
  const hash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await H.editDb(page, `if (!db.users.some(u => u.name === 'Lestari')) db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true }); ${more}`, hash);
  await H.switchUser(page, 'Lestari', '5555');
  await expect.poll(() => page.evaluate(() => S.role)).toBe('akuntan');
}

test('the report adds up for every product, its total is the stock\'s value, and Excel carries all of it', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  const db0 = await H.getDb(page), ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/);
  // known movements of one product: stock 30 now; 10 in and 4 sold today, 2 of a cancelled sale, −3 at a count, −5 repacked, 1 brought back
  await H.editDb(page, `const p = db.products.find(x => x.id === arg.id), T = arg.T, sup = db.products.find(x => x.id !== arg.id);
    db.items = db.items.filter(i => i.product_id !== p.id); db.purchases = db.purchases.filter(r => r.product_id !== p.id); db.returns = [];
    Object.assign(p, { sku: '2260000011129', stock: 30, shop_stock: 30, cost_price: 100000 }); Object.assign(sup, { stock: -4, shop_stock: -4 });
    const pu = (id, supplier, qty) => db.purchases.push({ id, purchase_no: '', purchase_date: T, supplier, product_id: p.id, name: p.name, qty, cost_price: 100000, total: 0 });
    pu(9001, 'CV Sumber Makmur', 10); pu(9002, 'STOK OPNAME', -3); pu(9003, 'KEMAS ULANG', -5);
    const it = (id, no, qty) => db.items.push({ id, invoice_no: no, sale_date: T, product_id: p.id, name: p.name, qty, unit_price: 1, line_total: qty });
    db.sales.push({ id: 9001, invoice_no: 'Z1', sale_date: T, status: 'selesai', total: 4 }, { id: 9002, invoice_no: 'Z2', sale_date: T, status: 'void', voided_at: T + 'T05:00:00.000Z', total: 2 });
    it(9001, 'Z1', 4); it(9002, 'Z2', 2);
    db.returns.push({ id: 9001, return_id: 'RT1', kind: 'pelanggan', status: 'approved', return_date: T, ref: 'Z1', returned_by: 'Budi', lines: JSON.stringify([{ product_id: p.id, qty: 1, condition: 'baik' }, { product_id: p.id, qty: 1, condition: 'rusak' }]) });`, { id: ajwa.id, T: H.jktToday() });
  await page.evaluate(() => { gdInvalidate(); Object.keys(salesCache).forEach(k => delete salesCache[k]); return refreshData(true); }); // the sales read before the edit
  const db = await H.getDb(page);
  await H.nav(page, 'inventaris');
  await expect(page.locator('#iv-table tbody tr')).toHaveCount(active(db).length);
  await expect(page.locator('#iv-presets .on')).toHaveAttribute('data-p', 'month');
  const row = page.locator(`#iv-table tr[data-pid="${ajwa.id}"]`);
  expect([await cell(row, 'open'), await cell(row, 'in'), await cell(row, 'sold'), await cell(row, 'other'), await cell(row, 'close')]).toEqual([31, 10, 4, -7, 30]);
  await expect(row.locator('[data-c="other"]')).toContainText('kemas ulang −5'); await expect(row.locator('[data-c="other"]')).toContainText('retur +1');
  await expect(row.locator('[data-c="value"]')).toContainText('Rp 3.000.000');
  // every line adds up; the total = the cost × the stock of what is on sale, a stock below 0 worth 0 — the number Keuangan shows too
  for (const r of await page.evaluate(() => ivRows().map(x => [x.r.open, x.r.in, x.r.sold, x.other, x.r.close, x.r.stock]))) { expect(r[0] + r[1] - r[2] + r[3]).toBeCloseTo(r[4], 3); expect(r[4]).toBeCloseTo(r[5], 3); }
  await expect(page.locator('[data-kpi="iv-value"] .v')).toHaveText(H.rp(worth(db)));
  await expect(page.locator('#iv-total')).toHaveText(H.rp(worth(db)));
  expect(await page.evaluate(async () => (await api('finance_position', { from: today(), to: today() })).stock.value)).toBe(worth(db));
  await page.screenshot({ path: H.SHOTS + '/inventaris.png' });
  // the stock card of the line tells the same story, the customer's return included
  await row.click();
  await expect(page.locator('#gd-card-table tr[data-kind="ret"]')).toContainText('Budi');
  expect(num(await page.locator('#gd-card-table tr[data-kind="opening"] td').last().innerText())).toBe(31);
  await H.closeModals(page);
  // Excel: the title lines, the headings the owner listed, whole barcodes, a total line
  const f = await file(page, '#iv-xl'), s = X.grid(f.files, 1), T = H.jktToday(), first = T.slice(0, 8) + '01';
  expect(f.name).toBe(`laporan-stok-${first}_${T}.xlsx`);
  expect(s[1].A).toBe('Laporan stok barang — Khair Mart'); expect(s[2].A).toContain(`${dmy(first)}${first === T ? '' : ' – ' + dmy(T)}`);
  expect(s[3].A).toContain('Outlet: Khair Mart'); expect(s[4].A).toContain('WIB'); expect(s[5].A).toContain(H.rp(worth(db)));
  expect(Object.values(s[7])).toEqual(['Barcode / SKU', 'Nama barang', 'Kategori', 'Outlet', 'Stok awal', 'Masuk', 'Terjual', 'Lainnya ±', 'Stok akhir', 'Satuan', 'Harga modal (HPP)', 'Nilai persediaan']);
  const line = Object.values(s).find(r => r.A === '2260000011129');
  expect([line.D, line.E, line.F, line.G, line.H, line.I, line.K, line.L]).toEqual(['Khair Mart', 31, 10, 4, -7, 30, 100000, 3000000]);
  const lines = Object.keys(s).map(Number), last = Math.max(...lines);
  expect(last).toBe(7 + active(db).length + 1); expect(s[last].L).toBe(worth(db));
  expect(lines.filter(n => n > 7 && n < last).reduce((a, n) => a + (s[n].L || 0), 0)).toBe(worth(db));
  expect(f.files['xl/worksheets/sheet1.xml']).toContain(`<autoFilter ref="A7:L${last - 1}"/>`);
  // the filters: below 0; the search; the file follows them
  await page.click('[data-kpi="iv-minus"]');
  await expect(page.locator('#iv-table tbody tr')).toHaveCount(active(db).filter(p => p.stock < 0).length);
  await page.selectOption('#iv-which', 'all'); await page.fill('#iv-q', '2260000011129');
  await expect(page.locator('#iv-table tbody tr')).toHaveCount(1);
  const g = X.grid((await file(page, '#iv-xl')).files, 1);
  expect(g[8].A).toBe('2260000011129'); expect(g[9].L).toBe(3000000); expect(g[10]).toBeUndefined();
});

test('a period that is over: its closing stock, not today\'s; the dates follow each other; no future', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await H.nav(page, 'inventaris');
  await page.click('#iv-presets [data-p="custom"]');
  await page.fill('#iv-to', day(5)); await page.locator('#iv-to').dispatchEvent('change');
  await expect(page.locator('#iv-sum')).toContainText(dmy(day(5)));
  await expect(page.locator('#iv-sum')).toContainText('harga modal sekarang');
  const db = await H.getDb(page), voided = new Set(db.sales.filter(s => s.status === 'void').map(s => s.invoice_no)), after = {};
  for (const i of db.items) if (i.sale_date > day(5) && !voided.has(i.invoice_no)) after[i.product_id] = (after[i.product_id] || 0) + i.qty;
  for (const r of db.purchases) if (r.purchase_date > day(5)) after[r.product_id] = (after[r.product_id] || 0) - r.qty;
  const got = await page.evaluate(() => ivRows().map(x => [x.p.id, x.r.close, x.r.stock]));
  expect(got.length).toBeGreaterThan(20); expect(got.some(x => x[1] !== x[2])).toBe(true);
  for (const [id, close, stock] of got) expect(close).toBeCloseTo(stock + (after[id] || 0), 2);
  // the total on top stays today's
  await expect(page.locator('[data-kpi="iv-value"] .v')).toHaveText(H.rp(worth(db)));
  await page.fill('#iv-from', day(2)); await page.locator('#iv-from').dispatchEvent('change');
  await expect(page.locator('#iv-to')).toHaveValue(day(2));
});

test('the owner corrects a cost: the total follows at once, the old price stays in the history with its date, also in Excel', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  const db0 = await H.getDb(page), ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/), before = worth(db0), up = ajwa.cost_price + 7000;
  await H.nav(page, 'products');
  await page.click('#hm-open'); // Produk → "Daftar harga modal" is this screen's second tab
  await expect(page.locator('#iv-tabs [data-tab="modal"]')).toHaveClass(/on/);
  await expect(page.locator('[data-kpi="iv-value"] .v')).toHaveText(H.rp(before));
  await page.locator(`#hm-table tr[data-pid="${ajwa.id}"] [data-act="iv-cost"]`).click();
  await expect(page.locator('#ic-now')).toHaveText(H.rp(ajwa.cost_price));
  await expect(page.locator('#ic-hist')).toContainText('Belum ada perubahan');
  await page.click('#ic-save'); await expect(page.locator('#ic-err')).toContainText('Isi harga modal baru');
  await page.locator('#ic-cost').pressSequentially(String(up));
  await expect(page.locator('#ic-cost')).toHaveValue(up.toLocaleString('id-ID'));
  await expect(page.locator('#ic-worth')).toHaveText(H.rp(Math.round(ajwa.stock * up)));
  await expect(page.locator('#ic-total')).toHaveText(H.rp(before + Math.round(ajwa.stock * up) - Math.round(ajwa.stock * ajwa.cost_price)));
  await page.click('#ic-save'); await expect(page.locator('#ic-err')).toContainText('Alasan');
  await page.fill('#ic-reason', 'salah ketik');
  await page.screenshot({ path: H.SHOTS + '/inventaris-ubah-modal.png' });
  await page.click('#ic-save');
  await expect(page.locator('#iv-cost-modal')).toHaveCount(0);
  const db1 = await H.getDb(page);
  expect(db1.products.find(p => p.id === ajwa.id).cost_price).toBe(up);
  await expect(page.locator('[data-kpi="iv-value"] .v')).toHaveText(H.rp(worth(db1)));
  await expect(page.locator(`#hm-table tr[data-pid="${ajwa.id}"] [data-c="cost"]`)).toContainText(H.rp(up));
  // a goods-in with another price moves the average: that is kept too
  await page.evaluate(async id => { await api('save_settings', { settings: { require_purchase_photo: false, require_carrier: false } }); await api('save_purchase', { purchase_date: today(), supplier: 'CV Sumber Makmur', items: [{ product_id: id, qty: 20, cost_price: 300000, exp_none: true }] }); }, ajwa.id);
  await page.click('#iv-tabs [data-tab="riwayat"]');
  const rows = page.locator('#ih-table tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Barang masuk'); await expect(rows.nth(0)).toContainText('CV Sumber Makmur');
  await expect(rows.nth(1)).toContainText(`${H.rp(ajwa.cost_price)} → ${H.rp(up)}`); await expect(rows.nth(1)).toContainText('salah ketik · Pemilik'); await expect(rows.nth(1)).toContainText(dmy(H.jktToday()));
  const g = X.grid((await file(page, '#ih-xl')).files, 1);
  expect(Object.values(g[4])).toEqual(['Tanggal', 'Barcode / SKU', 'Nama barang', 'Harga modal lama', 'Harga modal baru', 'Sebab', 'Catatan', 'Oleh']);
  expect([g[6].D, g[6].E, g[6].F, g[6].G, g[6].H]).toEqual([ajwa.cost_price, up, 'Diubah manual', 'salah ketik', 'Pemilik']);
  await rows.nth(1).click();
  await expect(page.locator('#ic-hist-table tr')).toHaveCount(2);
});

test('the accountant and the manager ask, the owner approves; no margin for them; nothing of the cost once the owner hides it', async ({ page }) => {
  await H.login(page); // the manager
  const db0 = await H.getDb(page), ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/), want = ajwa.cost_price - 5000;
  await H.nav(page, 'inventaris');
  await expect(page.locator('#iv-table [data-c="value"]').first()).toBeVisible();
  await expect(page.locator('#view-inventaris')).not.toContainText(/margin|laba/i);
  await accountant(page);
  await H.nav(page, 'inventaris');
  await page.click('#iv-tabs [data-tab="modal"]');
  await expect(page.locator('#hm-table [data-c="margin"]')).toHaveCount(0);
  await page.locator(`#hm-table tr[data-pid="${ajwa.id}"] [data-act="iv-cost"]`).click();
  await expect(page.locator('#ic-note')).toContainText('disetujui');
  await page.fill('#ic-cost', String(want)); await page.fill('#ic-reason', 'nota baru');
  await page.click('#ic-save');
  await expect(page.locator('#ic-pending')).toContainText('Menunggu persetujuan pemilik');
  const db1 = await H.getDb(page), ap = db1.approvals.filter(a => a.kind === 'price').pop();
  expect(db1.products.find(p => p.id === ajwa.id).cost_price).toBe(ajwa.cost_price); // nothing changed yet
  expect([ap.status, ap.approver_role, ap.cashier]).toEqual(['pending', 'owner', 'Lestari']);
  // the stock card opens for her too
  await H.closeModals(page);
  await page.click('#iv-tabs [data-tab="stok"]');
  await page.locator(`#iv-table tr[data-pid="${ajwa.id}"]`).click();
  await expect(page.locator('#gd-card-table')).toBeVisible();
  await H.closeModals(page);
  await H.asUser(page, 'Pemilik', '1234', 'decide_approval', { request_id: ap.request_id, decision: 'approved' });
  await page.click('[data-act="iv-refresh"]');
  await expect(page.locator(`#iv-table tr[data-pid="${ajwa.id}"] [data-c="cost"]`)).toHaveText(H.rp(want));
  await page.click('#iv-tabs [data-tab="riwayat"]');
  await expect(page.locator('#ih-table tbody tr').first()).toContainText('diminta Lestari: nota baru');
  // costs hidden: quantities only, one tab, no value in the file
  await H.editDb(page, 'db.settings.akuntan_sees_cost = false;');
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();
  await H.nav(page, 'inventaris');
  await expect(page.locator('#iv-table [data-c="close"]').first()).toBeVisible();
  for (const x of ['#iv-tabs', '#iv-table [data-c="cost"]', '#iv-table [data-c="value"]', '[data-kpi="iv-value"]', '[data-kpi="iv-nocost"]', '#iv-total', '#iv-bycat']) await expect(page.locator(x)).toHaveCount(0);
  const f = await file(page, '#iv-xl');
  expect(Object.values(X.grid(f.files, 1)[6])).toEqual(['Barcode / SKU', 'Nama barang', 'Kategori', 'Outlet', 'Stok awal', 'Masuk', 'Terjual', 'Lainnya ±', 'Stok akhir', 'Satuan']);
  expect(Object.values(f.files).join('')).not.toMatch(/modal|Rp /i);
});

test('the column chooser offers the movements too; without internet the screen says so instead of old numbers', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await H.nav(page, 'inventaris');
  await expect(page.locator('#iv-table')).toBeVisible();
  await page.click('#iv-choose');
  for (const b of await page.locator('#xl-modal [data-xl-c]').all()) await b.setChecked(false);
  await page.check('[data-xl-g="gerak"]'); await page.check('[data-xl-c="outlet"]');
  await expect(page.locator('#xl-period')).toBeVisible();
  await page.click('#xl-presets [data-p="7d"]');
  const s = X.grid((await file(page, '#xl-go')).files, 1), per = ` (${dmy(day(6))} – ${dmy(day(0))})`;
  expect(Object.values(s[1])).toEqual(['Nama barang', 'Outlet', 'Stok awal' + per, 'Masuk' + per, 'Terjual / keluar' + per, 'Lainnya ±' + per, 'Stok akhir' + per]);
  for (const n of Object.keys(s).slice(1)) expect(s[n].C + s[n].D - s[n].E + s[n].F).toBeCloseTo(s[n].G, 3);
  await H.closeModals(page);
  await page.evaluate(() => localStorage.setItem('kmock.offline', '1'));
  await page.click('#iv-presets [data-p="lastmonth"]');
  await expect(page.locator('#iv-err')).toContainText('Laporan tidak bisa dibaca');
  await expect(page.locator('#iv-table')).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('kmock.offline'));
  await page.click('[data-act="iv-refresh"]');
  await expect(page.locator('#iv-table')).toBeVisible();
});

test('on a phone, in Arabic: the balance and the value stand under the name; the page does not slide sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await page.click('[data-act="toggle-lang"]');
  await H.nav(page, 'inventaris');
  const row = page.locator('#iv-table tbody tr').first();
  await expect(row.locator('.show-phone')).toContainText('المخزون النهائي'); await expect(row.locator('.show-phone')).toContainText('Rp');
  await page.locator('#iv-bycat summary').click();
  await expect(page.locator('#iv-bycat tbody tr').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: H.SHOTS + '/phone-inventaris-ar.png' });
});
