// v81 (staff 2026-12-08, "pak, for sistem kasir khair mart"):
//  - the payment window is step 2 of a sale: nothing is assumed, the way of paying is tapped;
//  - an extra cost (ongkir / bongkar / lainnya) with its note on the bill and the receipt;
//  - a special price per line (wholesale invoices), a discount for the limit — a cashier above it asks the manager;
//  - unticked products leave the cashier's grid (never deleted; a scan still sells them);
//  - money boxes show 100.000 while typing;
//  - an expense whose answer was lost and that the outbox sends again is recorded once.
const { test, expect } = require('@playwright/test');
const H = require('./helpers');

test.use(H.PHONE);

test('step 2 of a sale: the way of paying is tapped; an extra cost with its note goes on the bill, the receipt and the record', async ({ page }) => {
  await H.login(page);
  await H.addItem(page, 'ajwa'); // Rp 175.000
  await H.pay(page, null);
  await expect(page.locator('#pay-steps')).toContainText('Pilih barang');
  await expect(page.locator('#pay-ok')).toBeDisabled();
  await expect(page.locator('#pay-m-label')).toContainText('Pilih cara bayar dulu');
  // + Biaya tambahan
  await page.click('#pay-fee-add');
  await expect(page.locator('#pay-fee-box')).toBeVisible();
  await page.locator('#pay-fee').pressSequentially('30000');
  await expect(page.locator('#pay-fee')).toHaveValue('30.000'); // thousands with dots while typing
  await page.click('[data-act="fee-kind"][data-k="bongkar"]');
  await page.fill('#pay-fee-note', 'ke Condet, 2 dus');
  await expect(page.locator('#pay-total')).toHaveText(H.rp(205000));
  await page.click('#pm-tunai');
  await expect(page.locator('#pay-fee')).toHaveValue('30.000'); // kept when the window is drawn again
  await page.locator('#pay-cash').pressSequentially('210000');
  await expect(page.locator('#pay-cash')).toHaveValue('210.000');
  await expect(page.locator('#pay-change')).toHaveText(H.rp(5000));
  await H.shot(page, 'phone-81-pay-extra-fee', false, { noToasts: true });
  await page.click('#pay-ok');
  const rc = page.locator('#rc-modal #receipt');
  await expect(rc).toBeVisible();
  await expect(page.locator('#rc-extrafee')).toContainText('Bongkar muat — ke Condet, 2 dus');
  await expect(page.locator('#rc-extrafee')).toContainText('30.000');
  const db = await H.getDb(page);
  const sale = db.sales[db.sales.length - 1];
  expect(sale).toMatchObject({ total: 205000, extra_fee: 30000, extra_fee_note: 'Bongkar muat — ke Condet, 2 dus', discount: 0, payment_method: 'tunai', paid_amount: 205000 });
  // the next sale starts without a way of paying and without the extra cost
  await page.click('#rc-new');
  await H.addItem(page, 'ajwa');
  await H.pay(page, null);
  await expect(page.locator('#pm-tunai')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#pay-fee-add')).toBeVisible();
  await expect(page.locator('#pay-total')).toHaveText(H.rp(175000));
});

test('a special price per line: within the limit it is sold so; below it a cashier asks the manager; "Pakai harga sistem" undoes it', async ({ page }) => {
  await H.login(page);
  await H.addItem(page, 'ajwa', { qty: 2 });
  await H.openCart(page);
  const line = page.locator('.cl').first();
  await expect(line.locator('[data-ref="up"]')).toHaveText('× ' + H.rp(175000));
  await line.locator('[data-act="line-price"]').click();
  await expect(page.locator('#lp-sheet')).toBeVisible();
  await expect(page.locator('#lp-sys')).toHaveText(H.rp(175000));
  await page.locator('#lp-price').pressSequentially('150000');
  await expect(page.locator('#lp-price')).toHaveValue('150.000');
  await expect(page.locator('#lp-total')).toHaveText(H.rp(300000));
  await expect(page.locator('#lp-hint')).toContainText('persetujuan manajer');
  await H.shot(page, 'phone-82-special-price', false, { noToasts: true });
  await page.click('#lp-ok');
  await expect(line.locator('[data-ref="up"]')).toHaveText('× ' + H.rp(150000));
  await expect(line.locator('[data-ref="pt"]')).toHaveText('Harga khusus');
  await expect(page.locator('#cart-total')).toHaveText(H.rp(300000));
  // 14,3 % under the list price > the cashier's 3 % → the manager approves first (the server refuses it otherwise)
  await page.click('#btn-pay');
  await page.click('#pm-transfer');
  await expect(page.locator('#pay-disc-pct')).toContainText('14,3%');
  await expect(page.locator('#pay-ok')).toHaveText('Minta persetujuan diskon');
  await page.click('#pay-back');
  // back to the system price
  await H.openCart(page);
  await line.locator('[data-act="line-price"]').click();
  await page.click('#lp-reset');
  await expect(line.locator('[data-ref="up"]')).toHaveText('× ' + H.rp(175000));
  await expect(line.locator('[data-ref="pt"]')).not.toHaveText('Harga khusus');
  // a small special price (1,7 %) is within the limit: sold at once, the line keeps its price
  await line.locator('[data-act="line-price"]').click();
  await page.fill('#lp-price', '172000');
  await page.press('#lp-price', 'Enter');
  await page.click('#btn-pay');
  await page.click('#pm-tunai');
  await expect(page.locator('#pay-ok')).toHaveText('SELESAI');
  await page.click('#pay-ok');
  await expect(page.locator('#rc-modal #receipt')).toContainText('172.000');
  const db = await H.getDb(page);
  const inv = db.sales[db.sales.length - 1].invoice_no;
  expect(db.items.filter(i => i.invoice_no === inv).map(i => [i.unit_price, i.line_total])).toEqual([[172000, 344000]]);
});

test('a product the owner unticked leaves the grid and the name search, but a scanned barcode still sells it', async ({ page }) => {
  await H.login(page);
  const db0 = await H.getDb(page);
  const ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/);
  await H.setDb(page, `db.products.find(p => p.id === arg).kasir_hide = true;`, ajwa.id);
  await page.evaluate(() => refreshData(true));
  await page.fill('#q', 'Ajwa Al-Madinah');
  await expect(page.locator('#grid .pc')).toHaveCount(0);
  await expect(page.locator('#grid-hidden')).toContainText('disembunyikan dari menu kasir');
  await page.fill('#q', '');
  await expect(page.locator(`#grid .pc[data-id="${ajwa.id}"]`)).toHaveCount(0);
  // the barcode
  await page.fill('#q', ajwa.sku);
  await page.press('#q', 'Enter');
  await H.openCart(page);
  await expect(page.locator(`.cl[data-pid="${ajwa.id}"]`)).toHaveCount(1);
});

test('an expense whose answer was lost: the outbox sends it again and it is recorded once; the drawer shows it at once', async ({ page }) => {
  await H.login(page);
  await page.evaluate(() => {
    window.__realReq = MockServer.request; window.__lost = 1;
    // the server records the expense, but the answer never reaches the phone (a slow line): the app keeps it in the outbox
    MockServer.request = async (b, o) => { const r = await window.__realReq(b, o); if (b.action === 'save_expense' && window.__lost-- > 0) return { ok: false, error: 'SERVER', message: 'Server error' }; return r; };
  });
  await H.tab(page, 'kas');
  await page.click('#kas-exp');
  await page.selectOption('#ex-cat', 'transport');
  await page.locator('#ex-amt').pressSequentially('25000');
  await expect(page.locator('#ex-amt')).toHaveValue('25.000');
  await page.fill('#ex-note', 'Ongkir galon v81');
  await page.click('#ex-ok');
  await expect(page.locator('#kas-moves [data-pending]')).toContainText('menunggu terkirim');
  await page.evaluate(() => syncOutbox(true));
  await expect.poll(async () => (await page.evaluate(() => S.outbox.length))).toBe(0);
  const db = await H.getDb(page);
  expect(db.expenses.filter(e => e.note === 'Ongkir galon v81').length).toBe(1);
  // the drawer lists it once, no longer as waiting
  await H.tab(page, 'sell');
  await H.tab(page, 'kas');
  await expect(page.locator('#kas-moves')).toContainText('Ongkir galon v81');
  await expect(page.locator('#kas-moves [data-pending]')).toHaveCount(0);
  expect(await page.locator('#kas-moves').innerText().then(t => t.split('Ongkir galon v81').length - 1)).toBe(1);
  await expect(page.locator('#kas-cout')).toHaveText('-' + H.rp(25000));
});

test('repack: the steps are shown; a pack not set up yet is asked for from here — the manager and the owner are told', async ({ page }) => {
  await H.login(page);
  await H.tab(page, 'more');
  await page.click('#m-repack');
  const m = page.locator('#repack');
  await expect(m.locator('#rk-steps li')).toHaveCount(5);
  await expect(m.locator('#rk-steps')).toContainText('Manajer konfirmasi hasil');
  await m.locator('#rk-ask-open').click();
  const a = page.locator('#rk-ask');
  await expect(a).toBeVisible();
  await a.locator('#rka-ok').click();
  await expect(a.locator('#rka-err')).toContainText('Pilih');
  await a.locator('#rka-bulk-q').fill('ajwa');
  await a.locator('#rka-bulk-q').press('ArrowDown');
  await a.locator('#rka-bulk-q').press('Enter');
  await a.locator('#rka-pack').fill('Kurma Ajwa 1 kg toples');
  await a.locator('#rka-size').fill('1 kg');
  await a.locator('#rka-mats').fill('toples 1, stiker 1');
  await a.locator('#rka-ok').click();
  await expect(page.locator('.toast').last()).toContainText('Terkirim ke manajer');
  await expect(a).toHaveCount(0);
  const db = await H.getDb(page);
  const n = db.activity.filter(x => x.kind === 'notifikasi' && /Minta atur kemasan: Kurma Ajwa 1 kg toples dari .*isi 1 kg per kemasan; bahan: toples 1, stiker 1/.test(x.summary));
  expect(n.length).toBe(1);
  expect(n[0].ref).toBe('owner,manager');
});
