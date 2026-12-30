// v81 (staff 2026-12-08, "pak, for sistem kasir khair mart"), the owner app:
//  - "Daftar harga modal": every product's cost, its last goods-in price and the margin (for whoever sees costs);
//  - the "Kasir" tick per product + "Menu kasir sesuai stok" (unticked = gone from Khair Kasir's grid only, never deleted);
//  - the sale screen: a special price per line and an extra cost (ongkir) with its note, on the bill, the receipt and the record;
//  - Rupiah boxes show 100.000 while typing.
const { test, expect } = require('@playwright/test');
const H = require('./helpers');

test('"Daftar harga modal": cost, last goods-in price and margin; a product without a cost stands out; the cashier has no such list', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  const db0 = await H.getDb(page);
  const ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/);
  await H.editDb(page, `const p = db.products.find(x => x.id === arg); p.cost_price = 0;`, ajwa.id);
  await page.evaluate(() => refreshData(true));
  await H.nav(page, 'products');
  await page.click('#hm-open');
  await expect(page.locator('#view-inventaris #hm-table')).toBeVisible(); // v86: a tab of Laporan inventaris
  await expect(page.locator('#hm-sum')).toContainText('belum ada harga modal');
  // the product without a cost is listed first, red
  const first = page.locator('#hm-table tbody tr').first();
  await expect(first).toHaveAttribute('data-pid', String(ajwa.id));
  await expect(first.locator('[data-c="cost"]')).toContainText('belum ada');
  // a product with goods-in shows its last price, date and supplier
  const withIn = db0.purchases.filter(x => x.qty > 0 && x.cost_price > 0 && !/^(KEMAS ULANG|STOK OPNAME|PENYESUAIAN)/i.test(x.supplier || '')).sort((a, b) => String(b.purchase_date).localeCompare(String(a.purchase_date)) || b.id - a.id);
  const lp = withIn.find(x => x.product_id !== ajwa.id);
  const row = page.locator(`#hm-table tr[data-pid="${lp.product_id}"]`);
  const lastOf = withIn.find(x => x.product_id === lp.product_id);
  await expect(row.locator('[data-c="last"]')).toContainText(H.rp(lastOf.cost_price));
  await expect(row.locator('[data-c="last"]')).toContainText(lastOf.supplier);
  await expect(row.locator('[data-c="margin"]')).toContainText('%');
  await page.check('#hm-zero');
  await expect(page.locator('#hm-table tbody tr')).toHaveCount(1);
  // v82 (owner 2026-12-08): the manager sees the cost list too (the setting is on by default) …
  await H.switchUser(page, 'Jihan', '2222');
  await H.nav(page, 'products');
  await expect(page.locator('#hm-open')).toBeVisible();
  // v83 (owner 2026-12-09: «انزع نسبة الربح»): the cost and the last goods-in price, never the margin — a product sold under cost is flagged
  const lpP = db0.products.find(x => x.id === lp.product_id), under = lpP.retail_price + 5000;
  await H.editDb(page, `const p = db.products.find(x => x.id === arg.id); p.cost_price = arg.c;`, { id: lp.product_id, c: under });
  await page.evaluate(() => refreshData(true));
  await page.fill('#pr-q', lpP.name).catch(() => {});
  const prow = page.locator(`#prod-table tr[data-pid="${lp.product_id}"]`);
  await expect(prow.locator('[data-under-cost]')).toBeVisible();
  await expect(page.locator('#prod-table')).not.toContainText(/\d%/);
  await page.click('#hm-open');
  await expect(page.locator('#hm-table')).toBeVisible();
  await expect(page.locator('#hm-table thead th')).toHaveCount(5); // product, cost, last goods-in, price, "Ubah"
  await expect(page.locator('#hm-table [data-c="margin"]')).toHaveCount(0);
  const hrow = page.locator(`#hm-table tr[data-pid="${lp.product_id}"]`);
  await expect(hrow.locator('[data-c="cost"]')).toContainText(H.rp(under));
  await expect(hrow.locator('[data-under-cost]')).toContainText('di bawah harga modal');
  await expect(page.locator('#hm-table')).not.toContainText('%');
  await H.closeModals(page);
  // … and none once the owner keeps costs to himself
  await H.editDb(page, 'db.settings.akuntan_sees_cost = false;');
  await page.reload();
  await expect(page.locator('#app')).toBeVisible();
  await H.nav(page, 'products');
  await expect(page.locator('#hm-open')).toHaveCount(0);
});

test('a goods-in line without a price keeps the product\'s cost (it no longer pulls it towards 0)', async ({ page }) => {
  await H.login(page);
  const db0 = await H.getDb(page);
  const p = db0.products.find(x => x.cost_price > 0 && x.stock > 0 && x.active !== false);
  await H.editDb(page, `db.settings.require_purchase_photo = false;`);
  const r = await page.evaluate(async id => {
    const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
    return api('save_purchase', { purchase_date: today, supplier: 'CV Sumber Makmur', items: [{ product_id: id, qty: 5, cost_price: 0, exp_none: true }], carrier: { type: 'pemasok', name: 'Pak Darto', vehicle: 'B 1 X' } }).then(x => x.ok !== false ? 'ok' : x.error, e => e.code || String(e));
  }, p.id);
  expect(r).toBe('ok');
  const after = (await H.getDb(page)).products.find(x => x.id === p.id);
  expect(after.stock).toBe(Math.round((p.stock + 5) * 1000) / 1000);
  expect(after.cost_price).toBe(p.cost_price);
});

test('the "Kasir" tick: owner / manager hide a product from Khair Kasir (never deleted); "Menu kasir sesuai stok" in one tap', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await H.nav(page, 'products');
  const db0 = await H.getDb(page);
  const ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/);
  await page.fill('#pr-q', 'Ajwa Al-Madinah');
  const chip = page.locator(`#prod-table [data-act="ks-toggle"][data-id="${ajwa.id}"]`);
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#pf')).toHaveCount(0); // the tick never opens the product form
  let p = (await H.getDb(page)).products.find(x => x.id === ajwa.id);
  expect(p).toMatchObject({ kasir_hide: true, active: true, retail_price: ajwa.retail_price });
  // still in the product list (only hidden from the cashier's grid)
  await page.fill('#pr-q', '');
  await page.check('#pr-kshid');
  await expect(page.locator('#prod-table tbody tr')).toHaveCount(1);
  await expect(page.locator('#prod-table tbody tr')).toContainText('Ajwa Al-Madinah');
  await page.uncheck('#pr-kshid');
  // one tap: in stock → shown, out of stock → hidden
  await H.editDb(page, `db.products.forEach((x, i) => { if (i % 5 === 0) x.stock = 0; });`);
  await page.evaluate(() => refreshData(true));
  const db1 = await H.getDb(page);
  const act = db1.products.filter(x => x.active !== false && !(x.material === true || String(x.category || '').toLowerCase() === 'bahan kemasan'));
  const wantHide = act.filter(x => !(x.stock > 0) && x.kasir_hide !== true).length; // only the changes are counted
  await page.click('#ks-auto');
  await expect(page.locator('.modal')).toContainText(`sembunyikan ${wantHide} produk`);
  await page.locator('.modal .btn.primary').last().click();
  await expect(page.locator('.toast').last()).toContainText('Menu kasir diatur');
  const db2 = await H.getDb(page);
  for (const x of act) expect(db2.products.find(y => y.id === x.id).kasir_hide === true).toBe(!(x.stock > 0));
  expect(db2.activity.some(a => a.kind === 'produk_kasir')).toBe(true);
  // the accountant has no tick
  const hash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await H.editDb(page, `db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true });`, hash);
  await H.switchUser(page, 'Lestari', '5555');
  await expect.poll(() => page.evaluate(() => S.role)).toBe('akuntan'); // the hand-off reloads the page: wait until it is the accountant
  await H.nav(page, 'products');
  await expect(page.locator('[data-act="ks-toggle"]')).toHaveCount(0);
  await expect(page.locator('#ks-auto')).toHaveCount(0);
});

test('the sale screen: a special price for a wholesale invoice and an extra cost with its note; money boxes show 100.000', async ({ page }) => {
  await H.login(page); // the manager sells
  await H.addBySearch(page, 'ajwa', 3);
  const line = page.locator('#cart .cline').first();
  await line.locator('[data-act="line-price"]').click();
  await expect(page.locator('#lp-sheet')).toBeVisible();
  await page.locator('#lp-price').pressSequentially('150000');
  await expect(page.locator('#lp-price')).toHaveValue('150.000');
  await expect(page.locator('#lp-total')).toHaveText(H.rp(450000));
  await page.click('#lp-ok');
  await expect(line.locator('[data-ref="up"]')).toHaveText('× ' + H.rp(150000));
  await expect(line.locator('[data-ref="up"]')).toHaveClass(/special/);
  // + Biaya tambahan: ongkir 50.000 "ke Bekasi"
  await page.click('#cart-fee-add');
  await page.locator('#cart-fee').pressSequentially('50000');
  await expect(page.locator('#cart-fee')).toHaveValue('50.000');
  await page.fill('#cart-fee-note', 'ke Bekasi');
  await expect(page.locator('#cart-total')).toHaveText(H.rp(500000));
  await page.locator('#cart-paid').pressSequentially('500000');
  await expect(page.locator('#cart-paid')).toHaveValue('500.000');
  await H.checkoutSkip(page);
  await expect(page.locator('#rc-extrafee')).toContainText('Ongkir — ke Bekasi');
  const db = await H.getDb(page);
  const sale = db.sales[db.sales.length - 1];
  expect(sale).toMatchObject({ total: 500000, extra_fee: 50000, extra_fee_note: 'Ongkir — ke Bekasi' });
  expect(db.items.filter(i => i.invoice_no === sale.invoice_no).map(i => [i.unit_price, i.line_total])).toEqual([[150000, 450000]]);
});
