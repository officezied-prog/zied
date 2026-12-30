// v87 (owner 2026-12-30: «بعض الأصناف لا يمكن إدخال تسعيرتها، وهي أصناف قديمة موجودة هناك في المحل، لا يمكن إدخال ثمنها. لماذا؟ الصنف الذي مخزونه أقل
// من 0 ترسل رسالة إلى المدير للاستفسار. وأي تغييرات في الأسعار ترسل إلى المدير ليتم الموافقة، وترسل لي نسخة أنا. عندما أفتح التطبيق أجد فيها
// المعلومات كلها. نعم، المدير يعدل السعر التكلفة، ولكن ترسل إشعار إلي أنا، وتقوم بإرسال إشعار له أيضا: لقد أرسلنا التعديل الأخير إلى المالك»).
const { test, expect } = require('@playwright/test');
const path = require('path');
const H = require('./helpers');

async function accountant(page) {
  const hash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await H.editDb(page, `if (!db.users.some(u => u.name === 'Lestari')) db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true });`, hash);
}
const add = (page, list) => H.editDb(page, `const base = db.products[0]; arg.forEach((x, i) => db.products.push(Object.assign({}, base, { id: 9000 + i, sku: 'L' + i, category: 'lama', unit: 'pcs', supplier: '', cost_price: 0, retail_price: 0, wholesale_price: 0, wholesale_min_qty: 0, stock: 4, shop_stock: 4, repack_from: 0, repack_qty: 0, active: true, review: '', exp_date: '' }, x)));`, list);

test('an older product takes its price in the product form, whatever its old name, barcode, category or pack set-up; what is typed anew is still checked', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await add(page, [{ name: '"Sukari" Kurma: 1kg – lama', sku: 'ABC 12*7', category: 'Kurma | Lama', unit: 'pcs (isi 12 buah)', supplier: 'Toko @lama' },
    { name: 'Garam Karang 25 Kg', unit: 'karung', cost_price: 250000 }, { name: 'Garam Karang 1 kg', repack_from: 9001, repack_qty: 1 }]);
  await page.evaluate(() => refreshData(true));
  await H.nav(page, 'products');
  const edit = async (q, id) => { await page.fill('#pr-q', q); await page.locator(`#prod-table tr[data-pid="${id}"] td`).first().click(); await expect(page.locator('#pf-cost_price')).toBeVisible(); };
  const get = async id => (await H.getDb(page)).products.find(p => p.id === id);
  await edit('sukari', 9000);
  await page.fill('#pf-cost_price', '45000'); await page.fill('#pf-retail_price', '60000');
  await page.click('#pf-save');
  await expect(page.locator('#pf-save')).toHaveCount(0);
  expect(await get(9000)).toMatchObject({ cost_price: 45000, retail_price: 60000, name: '"Sukari" Kurma: 1kg – lama', sku: 'ABC 12*7', category: 'Kurma | Lama', unit: 'pcs (isi 12 buah)' });
  await edit('garam karang 1', 9002);
  await page.fill('#pf-cost_price', '12000');
  await page.click('#pf-save');
  await expect(page.locator('#pf-save')).toHaveCount(0);
  expect(await get(9002)).toMatchObject({ cost_price: 12000, repack_from: 9001, repack_qty: 1 });
  // a barcode typed now is still checked: not another product's
  await edit('sukari', 9000);
  await page.fill('#pf-sku', (await H.getDb(page)).products[0].sku); await page.click('#pf-save');
  await expect(page.locator('#pf-err')).not.toHaveText('');
  expect((await get(9000)).sku).toBe('ABC 12*7');
});

test('the cost list goes on past its first rows; the manager gives an old product its first cost: at once, no reason needed, the owner told and she reads it', async ({ page }) => {
  await H.login(page);
  await add(page, Array.from({ length: 900 }, (_, i) => ({ name: 'Barang lama ' + String(i).padStart(4, '0') })));
  await page.evaluate(() => refreshData(true));
  const n = (await H.getDb(page)).products.filter(p => p.active !== false).length;
  await H.nav(page, 'inventaris');
  await page.click('#iv-tabs [data-tab="modal"]');
  const rows = page.locator('#hm-table tbody tr'), more = page.locator('[data-list-more="hm"]');
  await expect(rows).toHaveCount(400);
  await expect(more).toContainText(`Tampil 400 dari ${n >= 1000 ? (n / 1000).toFixed(3) : n} barang`);
  await more.locator('button').click(); await expect(rows).toHaveCount(800);
  await more.locator('button').click(); await expect(rows).toHaveCount(n); await expect(more).toHaveCount(0);
  await page.locator('#hm-table tr[data-pid="9899"] [data-act="iv-cost"]').click();
  await expect(page.locator('#ic-note')).toContainText('Langsung berlaku; pemilik otomatis');
  await page.fill('#ic-cost', '25000');
  await expect(page.locator('#ic-save')).toHaveText('Simpan');
  await page.click('#ic-save');
  await expect(page.locator('.toast.ok').last()).toContainText('sudah dikirim ke pemilik');
  await expect(page.locator('#hm-table tr[data-pid="9899"] [data-c="cost"]')).toHaveText('Rp 25.000');
  const db = await H.getDb(page);
  expect(db.products.find(p => p.id === 9899).cost_price).toBe(25000);
  expect(db.cost_log.pop()).toMatchObject({ from_cost: 0, to_cost: 25000, user: 'Jihan', note: 'Harga pertama (barang lama)' });
  // an existing cost still asks for the reason
  await page.locator('#hm-table tr[data-pid="9899"] [data-act="iv-cost"]').click();
  await page.fill('#ic-cost', '26000'); await page.click('#ic-save');
  await expect(page.locator('#ic-err')).toContainText('Alasan');
  await H.closeModals(page);
  // the products list goes on too
  await H.nav(page, 'products');
  await expect(page.locator('#prod-table tbody tr')).toHaveCount(400);
  await page.click('[data-list-more="pr"] button');
  await expect(page.locator('#prod-table tbody tr')).toHaveCount(800);
});

test('a price request goes to the manager with its numbers; the owner finds all of it when he opens the app; the manager reads that it was sent', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  const ajwa = H.productByName(await H.getDb(page), /Kurma Ajwa Al-Madinah/), to = ajwa.cost_price + 5000;
  await accountant(page);
  const q = await H.asUser(page, 'Lestari', '5555', 'change_price', { product_id: ajwa.id, cost_price: to, reason: 'nota baru' });
  expect([q.applied, q.approver_role]).toEqual([false, 'manager']);
  await H.switchUser(page, 'Jihan', '2222');
  await H.nav(page, 'approvals');
  const card = page.locator(`.apr-card[data-req="${q.request_id}"]`);
  await expect(card.locator('[data-price-changes]')).toContainText(H.rp(ajwa.cost_price));
  await expect(card.locator('[data-price-changes]')).toContainText(H.rp(to));
  await card.locator('[data-d="approved"]').click();
  await expect(card).toHaveCount(0);
  expect((await H.getDb(page)).products.find(p => p.id === ajwa.id).cost_price).toBe(to);
  await page.evaluate(() => refreshData(true));
  await page.click('#tb-bell');
  await expect(page.locator('#bell-srv')).toContainText('Perubahan harga terakhir sudah dikirim ke pemilik — ' + ajwa.name);
  await H.closeModals(page);
  // the owner opens the app: Beranda names it, one tap shows who, what, old → new, the reason; "Lihat" opens the price with its history
  await H.switchUser(page, 'Pemilik', '1234');
  await H.nav(page, 'home');
  await page.locator('#view-home [data-key="price"]').click();
  const news = page.locator('#price-news');
  await expect(news).toContainText(`${ajwa.name}: harga modal ${H.rp(ajwa.cost_price)} → ${H.rp(to)}`);
  await expect(news).toContainText('DISETUJUI manajer Jihan, diminta Lestari | alasan: nota baru');
  await expect(news).toContainText('Permintaan ubah harga oleh Lestari');
  await page.waitForTimeout(400); await page.screenshot({ path: path.join(H.SHOTS, 'v87-kabar-harga.png') });
  await news.locator('.nt-li', { hasText: 'DISETUJUI' }).locator('[data-act="nt-open"]').click();
  await expect(page.locator('#ic-now')).toHaveText(H.rp(to));
  await expect(page.locator('#ic-hist-table')).toContainText('diminta Lestari: nota baru');
  await H.closeModals(page);
  // closed one by one, or all together: gone from Beranda
  await page.locator('#view-home [data-key="price"]').click();
  await expect(news.locator('.nt-li')).toHaveCount(2);
  await news.locator('[data-act="nt-close"]').first().click(); await expect(news.locator('.nt-li')).toHaveCount(1);
  await news.locator('[data-act="pn-close-all"]').click();
  await expect(news).toContainText('Tidak ada kabar harga baru');
  await H.closeModals(page);
  await expect(page.locator('#view-home [data-key="price"]')).toHaveCount(0);
});

test('a stock below 0 asks the manager: one notice, "Lihat" shows the products, corrected from the stock card, answered to the owner with "Balas"', async ({ page }) => {
  await H.openApp(page);
  await H.editDb(page, `const p = db.products.find(x => /Kurma Ajwa Al-Madinah/.test(x.name)); p.stock = -3; p.shop_stock = -3;`);
  await H.login(page, 'Jihan', '2222', '', { stay: true });
  const ajwa = H.productByName(await H.getDb(page), /Kurma Ajwa Al-Madinah/);
  await page.click('#tb-bell');
  const row = page.locator('#bell-srv .nt-li', { hasText: 'Stok di bawah 0 — mohon dijelaskan' });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`${ajwa.name} (-3 ${ajwa.unit})`);
  await row.locator('[data-act="nt-reply"]').click();
  await expect(page.locator('#nt-to')).toHaveValue('Pemilik');
  await expect(page.locator('#nt-quote')).toContainText(ajwa.name);
  await page.locator('#nt-reply [data-act="modal-close"]').first().click();
  await row.locator('[data-act="nt-open"]').click();
  await expect(page.locator('#iv-table tbody tr')).toHaveCount(1);
  await page.locator(`#iv-table tr[data-pid="${ajwa.id}"]`).click();
  await page.locator('#gd-card-modal [data-act="stock-adj"]').click();
  await page.fill('#sa-new', '7'); await page.click('#sa-save');
  await expect.poll(async () => (await H.getDb(page)).products.find(p => p.id === ajwa.id).stock).toBe(7);
  await expect(page.locator(`#iv-table tr[data-pid="${ajwa.id}"]`)).toHaveCount(0);
  // opened again: not asked twice
  await page.evaluate(() => refreshData(true));
  expect((await H.getDb(page)).activity.filter(a => /Stok di bawah 0/.test(a.summary)).length).toBe(1);
});
