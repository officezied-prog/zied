const { test, expect } = require('@playwright/test');
const { rp, pct, jktToday, login, getDb, productByName, nav, addBySearch, checkoutSkip, closeModals, photoFile, asUser, loginKasirRedirect, pickCarrier, CARRIER, editDb, switchUser, openApp } = require('./helpers');

test('owner voids a sale from history: status void, stock restored, debt reversed', async ({ page }) => {
  await login(page);
  const db0 = await getDb(page);
  const p = productByName(db0, /Sukkari/);
  const cust = db0.customers.find(c => c.name === 'Toko Al-Barokah Kramat Jati');
  await addBySearch(page, 'sukkari');
  await page.locator('.cline input[data-qty]').fill('3');
  await page.locator('.cline input[data-qty]').press('Enter');
  await page.click('#cart-cust');
  await page.locator('#cp-list [data-pick]').filter({ hasText: 'Al-Barokah' }).click();
  await page.click('[data-act="method"][data-m="hutang"]');
  await checkoutSkip(page);
  const inv = (await page.locator('.modal #receipt').innerText()).match(/\d{2}\/\d{2}\/\d{4}\/\d{4}\/\d+/)[0];
  await closeModals(page);
  let db = await getDb(page);
  expect(productByName(db, /Sukkari/).stock).toBe(p.stock - 3);
  expect(db.customers.find(c => c.id === cust.id).debt_balance).toBe(cust.debt_balance + 3 * p.wholesale_price);

  await switchUser(page, 'Pemilik', '1234'); // v36: the manager sold it; the owner voids it directly
  await nav(page, 'history');
  await page.locator(`[data-act="hist-open"][data-inv="${inv}"]`).click();
  await expect(page.locator('.modal #receipt')).toContainText(inv);
  await page.click('[data-act="void-sale"]');
  await page.click('#cf-ok');
  await expect(page.locator('#cf-err')).toHaveText('Wajib diisi');
  await page.fill('#cf-in', 'Salah input qty');
  await page.click('#cf-ok');
  await expect(page.locator('.toast.ok')).toContainText(inv);

  db = await getDb(page);
  const s = db.sales.find(x => x.invoice_no === inv);
  expect(s.status).toBe('void');
  expect(s.void_reason).toBe('Salah input qty');
  expect(productByName(db, /Sukkari/).stock).toBe(p.stock);
  expect(db.customers.find(c => c.id === cust.id).debt_balance).toBe(cust.debt_balance);
  await expect(page.locator(`#hist-table tr.void[data-inv="${inv}"]`)).toBeVisible();
});

test('purchase (barang masuk) updates stock and weighted average cost; stock adjustment is excluded from purchase totals', async ({ page }) => {
  await openApp(page); await editDb(page, 'db.settings.akuntan_sees_cost = false;'); // v82: on by default — here the owner switched it off
  await login(page, 'Jihan', '2222'); // goods-in is the manager's job; the owner only watches
  const p = productByName(await getDb(page), /Medjool/);
  await nav(page, 'purchases');
  await page.setInputFiles('#pu-photo', await photoFile(page));
  await expect(page.locator('#pu-photo-card')).toHaveClass(/done/);
  await page.click('[data-act="pu-clear"]'); // keep the photo, enter the lines by hand
  await page.fill('#pu-sup', 'PT Kurma Nusantara');
  await page.fill('#pu-q', 'medjool');
  await page.locator('[data-act="pu-add"]').first().click();
  await page.locator('[data-pu-qty="0"]').fill('10');
  await page.locator('[data-pu-cost="0"]').fill('175.000');
  await page.locator('[data-pu-exp="0"]').fill('2027-06-01');
  await expect(page.locator('#pu-total')).toHaveText(rp(1750000));
  await pickCarrier(page);
  await page.click('#pu-save');
  // the photographed note (3 other lines) does not match what was typed → MISMATCH, saved with a reason
  await expect(page.locator('#pu-mismatch')).toBeVisible();
  await page.fill('#pu-reason', 'Nota lain, barang dari stok gudang');
  await page.click('#pu-save-reason');
  await expect(page.locator('#pu-res')).toBeVisible();

  const expectedCost = Math.round((p.stock * p.cost_price + 10 * 175000) / (p.stock + 10));
  const db = await getDb(page);
  const after = productByName(db, /Medjool/);
  expect(after.stock).toBe(p.stock + 10);
  expect(after.cost_price).toBe(expectedCost);
  expect(db.purchases.slice(-1)[0]).toMatchObject({ supplier: 'PT Kurma Nusantara', product_id: p.id, qty: 10, cost_price: 175000, total: 1750000, user: 'Jihan' });
  await expect(page.locator('[data-newcost]')).toHaveCount(0); // the weighted-average cost in the result is for the owner only

  // stock opname by the owner (stock_adjust: owner or manager, v40): writes a 'PENYESUAIAN STOK' purchase row with qty = difference, total 0
  await switchUser(page, 'Pemilik', '1234');
  await nav(page, 'products');
  await page.fill('#pr-q', 'medjool');
  await expect(page.locator('#prod-table tbody tr')).toHaveCount(1);
  await page.locator('#prod-table [data-act="stock-adj"]').first().click();
  await expect(page.locator('.modal')).toContainText(p.name);
  await page.fill('#sa-new', String(after.stock - 2));
  await page.click('#sa-save');
  await expect(page.locator('#sa-save')).toHaveCount(0);
  await expect.poll(async () => productByName(await getDb(page), /Medjool/).stock).toBe(after.stock - 2);
  const db2 = await getDb(page);
  expect(db2.purchases.slice(-1)[0]).toMatchObject({ supplier: 'PENYESUAIAN STOK', qty: -2, total: 0 });

  await nav(page, 'reports');
  const todays = db2.purchases.filter(x => x.purchase_date === jktToday() && x.supplier !== 'PENYESUAIAN STOK');
  await expect(page.locator('[data-kpi="purchases"] .v')).toHaveText(rp(todays.reduce((a, x) => a + x.total, 0)));
  await expect(page.locator('[data-kpi="purchases"] .s')).toContainText('1 penyesuaian stok');
});

test('kasir never receives cost / profit (API as Siti) and is sent to the cashier app', async ({ page }) => {
  await login(page);
  const T = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const bad = ['cost_price', 'total_cost', 'profit', 'line_profit', 'cost'];
  const boot = await asUser(page, 'Siti', '1111', 'bootstrap');
  expect(boot.products.some(p => 'cost_price' in p)).toBe(false);
  const r = await asUser(page, 'Siti', '1111', 'get_sales', { from: '2000-01-01', to: T });
  const rows = [...r.sales, ...r.items, ...r.purchases];
  expect(rows.length).toBeGreaterThan(100);
  expect(rows.filter(x => bad.some(k => k in x)).length).toBe(0);
  const ph = await asUser(page, 'Siti', '1111', 'scan_purchase', { image_base64: 'AAAA', mime: 'image/jpeg' });
  expect(JSON.stringify(ph)).not.toContain('cost_price');
  const pr = await asUser(page, 'Siti', '1111', 'save_purchase', { carrier: CARRIER, purchase_date: T, supplier: 'x', photo_id: ph.photo_id, items: [{ product_id: 1, qty: 1, cost_price: 100, exp_none: true }], mismatch_reason: 'uji' });
  expect(pr.stock.some(x => 'cost_price' in x)).toBe(false);
  expect((await asUser(page, 'Siti', '1111', 'void_sale', { invoice_no: r.sales[0].invoice_no, reason: 'x' })).error).toBe('FORBIDDEN');

  const p2 = await page.context().newPage();
  await loginKasirRedirect(p2, 'Siti', '1111');
  await p2.close();
});

async function expectReportMatches(page, from, to) {
  const db = await getDb(page);
  const inR = d => d >= from && d <= to;
  const ok = db.sales.filter(s => inR(s.sale_date) && s.status !== 'void');
  const omzet = ok.reduce((a, s) => a + s.total, 0);
  const laba = ok.reduce((a, s) => a + s.profit, 0);
  const inv = new Set(ok.map(s => s.invoice_no));
  const items = db.items.filter(i => inv.has(i.invoice_no));
  const grosir = items.filter(i => i.price_type === 'grosir').reduce((a, i) => a + i.line_total, 0);
  const purchases = db.purchases.filter(p => inR(p.purchase_date) && p.supplier !== 'PENYESUAIAN STOK').reduce((a, p) => a + p.total, 0);
  const paymentsIn = db.payments.filter(p => inR(p.pay_date) && p.direction !== 'out').reduce((a, p) => a + p.amount, 0);
  const newDebt = ok.reduce((a, s) => a + s.debt_amount, 0);
  const receivable = db.customers.reduce((a, c) => a + c.debt_balance, 0);
  expect(ok.length).toBeGreaterThan(0);
  await expect(page.locator('[data-kpi="omzet"] .v')).toHaveText(rp(omzet));
  await expect(page.locator('[data-kpi="laba"] .v')).toHaveText(rp(laba));
  await expect(page.locator('[data-kpi="margin"] .v')).toHaveText(pct(laba / omzet * 100));
  await expect(page.locator('[data-kpi="count"] .v')).toHaveText(new Intl.NumberFormat('id-ID').format(ok.length));
  await expect(page.locator('[data-kpi="avg"] .v')).toHaveText(rp(Math.round(omzet / ok.length)));
  await expect(page.locator('[data-kpi="purchases"] .v')).toHaveText(rp(purchases));
  await expect(page.locator('[data-kpi="payments"] .v')).toHaveText(rp(paymentsIn));
  await expect(page.locator('[data-kpi="newdebt"] .v')).toHaveText(rp(newDebt));
  await expect(page.locator('[data-kpi="receivable"] .v')).toHaveText(rp(receivable));
  await expect(page.locator('#rp-split')).toContainText(rp(grosir));
  // top product by omzet
  const agg = {};
  items.forEach(i => { agg[i.name] = (agg[i.name] || 0) + i.line_total; });
  const top = Object.entries(agg).sort((a, b) => b[1] - a[1])[0];
  await expect(page.locator('#rp-top-omzet tbody tr').first()).toContainText(top[0]);
  await expect(page.locator('#rp-top-omzet tbody tr').first()).toContainText(rp(top[1]));
  return { omzet, laba };
}

test('reports: omzet, laba, margin and other KPIs equal the sums of the mock data', async ({ page }) => {
  await login(page, 'Pemilik', '1234', '', { stay: true });
  await nav(page, 'reports');
  await page.click('[data-act="rep-preset"][data-p="7d"]');
  await expectReportMatches(page, jktToday(-6), jktToday());

  // custom range
  const from = jktToday(-25), to = jktToday(-11);
  await page.fill('#rp-from', from);
  await page.fill('#rp-to', to);
  const { omzet } = await expectReportMatches(page, from, to);
  expect(omzet).toBeGreaterThan(1000000);
  await expect(page.locator('#rp-sources .bar-row').first()).toBeVisible();
  await expect(page.locator('.chart svg rect').first()).toBeAttached();

  // monthly WhatsApp text
  await page.click('[data-act="rep-copy"][data-kind="month"]');
  await expect(page.locator('.toast.ok')).toHaveText('Tersalin');
  const txt = await page.evaluate(() => navigator.clipboard.readText());
  expect(txt).toContain('*Laporan Bulanan Khair Mart*');
  expect(txt).toMatch(/Omzet: \*Rp [\d.]+\*/);
  expect(txt).toContain('Top 5 produk');
  expect(txt).toContain('Piutang pelanggan');
});

test('CSV import (majoo style): BOM, semicolons, quotes, Rupiah formats, upsert by SKU', async ({ page }) => {
  await login(page, 'Pemilik', '1234', '', { stay: true });
  const db0 = await getDb(page);
  const ajwa = productByName(db0, /Ajwa/);
  const csv = '﻿' + [
    'Nama Produk;SKU;Kategori;Satuan;Harga Modal;Harga Jual;Harga Grosir;Min Grosir;Stok',
    '"Kurma Sagai; Premium 1 kg";8990001112223;Kurma;kg;"Rp 98.000";"Rp 125.000";115.000;5;12',
    'Madu Yaman Sidr 250 g;8990001112224;Madu;botol;180000;250000;;;"3"',
    `"${ajwa.name}";${ajwa.sku};Kurma;kg;140.000;179.000;165.000;5;40`
  ].join('\r\n');
  await nav(page, 'products');
  await page.click('[data-act="import-csv"]');
  await page.setInputFiles('#im-file', { name: 'majoo-produk.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(page.locator('#im-prev tbody tr')).toHaveCount(3);
  await expect(page.locator('#im-m-retail_price')).toHaveValue('5');
  await expect(page.locator('#im-m-cost_price')).toHaveValue('4');
  await expect(page.locator('#im-m-sku')).toHaveValue('1');
  await expect(page.locator('#im-prev tbody tr').first()).toContainText('Kurma Sagai; Premium 1 kg');
  await expect(page.locator('#im-prev tbody tr').first()).toContainText(rp(125000));
  await expect(page.locator('#im-only-new')).toBeChecked(); // v44: the safe choice is the default
  await page.uncheck('#im-only-new'); // this test is about updating existing products
  await page.click('#im-go');
  await expect(page.locator('.toast.ok')).toContainText('2 baru, 1 diperbarui');

  const db = await getDb(page);
  expect(productByName(db, /Sagai/)).toMatchObject({ sku: '8990001112223', category: 'Kurma', unit: 'kg', cost_price: 98000, retail_price: 125000, wholesale_price: 115000, wholesale_min_qty: 5, stock: 12, active: true });
  expect(productByName(db, /Madu Yaman/)).toMatchObject({ retail_price: 250000, wholesale_price: 0, stock: 3 });
  expect(productByName(db, /Ajwa/)).toMatchObject({ id: ajwa.id, cost_price: 140000, retail_price: 179000 });
  expect(db.products.length).toBe(db0.products.length + 2);
  await expect(page.locator('#prod-table')).toContainText('Madu Yaman Sidr');

  // parser edge cases: comma separator, escaped quotes, English headers
  const r = await page.evaluate(() => {
    const p = KPOS.parseCSV('Product Name,Barcode,Price,Cost,Qty\n"Teh ""Spesial"", 100g",123,"12,500",9.000,"1,5"\n');
    return { rows: p.rows, map: KPOS.guessMapping(p.rows[0]), n: [KPOS.parseNum('Rp 12.500'), KPOS.parseNum('12,500.50'), KPOS.parseNum('1,5'), KPOS.parseNum('1.250.000')] };
  });
  expect(r.rows[1][0]).toBe('Teh "Spesial", 100g');
  expect(r.map).toMatchObject({ name: 0, sku: 1, retail_price: 2, cost_price: 3, stock: 4 });
  expect(r.n).toEqual([12500, 12500.5, 1.5, 1250000]);
});

// v22: the manager and accountant may ADD a new product (e.g. a new item on a goods-in note); editing an existing product stays the owner's.
test('manager + accountant can add a new product but not edit an existing one; the cashier cannot add', async ({ page }) => {
  await login(page, 'Pemilik', '1234', '', { stay: true });
  const akHash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await editDb(page, `db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true });`, akHash);
  const pid = (await getDb(page)).products[0].id;
  const NEW = { name: 'Barang Uji Baru', unit: 'pcs', retail_price: 9000, stock: 0 };
  expect((await asUser(page, 'Jihan', '2222', 'save_product', NEW)).product).toBeTruthy();                       // manager create
  expect((await asUser(page, 'Jihan', '2222', 'save_product', Object.assign({ id: pid }, NEW))).error).toBe('FORBIDDEN'); // manager edit → no
  expect((await asUser(page, 'Lestari', '5555', 'save_product', Object.assign({}, NEW, { name: 'Barang Akun' }))).product).toBeTruthy(); // accountant create
  expect((await asUser(page, 'Lestari', '5555', 'save_product', Object.assign({ id: pid }, NEW))).error).toBe('FORBIDDEN'); // accountant edit → no
  expect((await asUser(page, 'Siti', '1111', 'save_product', NEW)).error).toBe('FORBIDDEN');                     // cashier → no
});
