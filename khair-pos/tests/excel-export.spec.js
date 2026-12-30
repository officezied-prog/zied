// v85 (owner 2026-12-30: «لمراقبة المخزون عند إرسال المخزون من التطبيق إلى إكسل … نحتاج الكمية. واجعل هناك خيار ماذا تريد أن ترسل: نوع
// البضاعة، الكمية، الأثمان، الكمية المباعة خلال فترة زمنية معينة … المالك، المدير، المحاسب»): "Ekspor ke Excel" — each of the three chooses
// the columns and the goods; a real .xlsx whose barcodes stay whole (a CSV showed them as 2,26E+12) and whose quantities are numbers.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const zlib = require('zlib');
const H = require('./helpers');

/** The files of a zip, read through its central directory (every CRC checked). */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4B, 5, 6])), out = {};
  expect(end).toBeGreaterThan(0);
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014B50);
    const method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16), size = buf.readUInt32LE(at + 20), full = buf.readUInt32LE(at + 24), n = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + n), body = buf.subarray(local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)).subarray(0, size);
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    expect(data.length).toBe(full);
    let c = 0xFFFFFFFF; for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
    expect((c ^ 0xFFFFFFFF) >>> 0).toBe(crc);
    out[name] = data.toString('utf8'); at += 46 + n + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** A sheet as { head: [...], rows: [{ heading: value }] }: text cells are strings, number cells are numbers, empty ones undefined. */
function sheet(files, n) {
  const rows = [...files[`xl/worksheets/sheet${n}.xml`].matchAll(/<row r="\d+">(.*?)<\/row>/gs)].map(r => {
    const o = {};
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+" s="\d+"(?: t="inlineStr"><is><t xml:space="preserve">(.*?)<\/t><\/is>|><v>(.*?)<\/v>)<\/c>/gs)) o[c[1]] = c[2] !== undefined ? unxml(c[2]) : Number(c[3]);
    return o;
  });
  const head = rows[0];
  return { head: Object.values(head), rows: rows.slice(1).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [head[k], v]))) };
}
async function exported(page, click = '#xl-go') {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(click)]);
  const files = unzip(fs.readFileSync(await dl.path()));
  return { name: dl.suggestedFilename(), files, data: sheet(files, 1), info: files['xl/worksheets/sheet2.xml'] ? sheet(files, 2) : null };
}
const only = async (page, ids) => { // tick exactly these columns
  for (const b of await page.locator('#xl-modal [data-xl-c]').all()) await b.setChecked(ids.includes(await b.getAttribute('data-xl-c')));
};

test('the owner sends the stock with whole barcodes, the prices, and what was sold in a period', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  const db0 = await H.getDb(page), ajwa = H.productByName(db0, /Kurma Ajwa Al-Madinah/);
  await H.editDb(page, `const p = db.products.find(x => x.id === arg); p.sku = '2260000011129'; p.name = 'Kurma <Ajwa> & "Madinah"'; p.stock = 12.5; p.shop_stock = 4; p.min_stock = 3; p.cost_price = 100000; p.retail_price = 125000;`, ajwa.id);
  const db = await H.getDb(page), active = db.products.filter(p => p.active !== false);
  await H.nav(page, 'products');
  await page.click('#xl-open');
  await expect(page.locator('#xl-modal')).toBeVisible();
  await expect(page.locator('#xl-sum')).toContainText(`${active.length} barang`);
  await expect(page.locator('[data-xl-c="margin"]')).toHaveCount(1);
  await only(page, ['sku', 'cat', 'unit', 'stock', 'shelf', 'wh', 'min', 'retail', 'cost', 'vcost', 'margin', 'sold', 'omzet', 'inv']);
  await page.click('#xl-presets [data-p="30d"]');
  await page.screenshot({ path: H.SHOTS + '/excel-export.png' });
  const f = await exported(page);
  expect(f.name).toMatch(/^khair-mart-stok-\d{4}-\d{2}-\d{2}\.xlsx$/);
  const T = H.jktToday(), from = new Date(Date.parse(T + 'T00:00:00Z') - 29 * 86400000).toISOString().slice(0, 10), dmy = s => s.split('-').reverse().join('/'), per = ` (${dmy(from)} – ${dmy(T)})`;
  expect(f.data.head).toEqual(['Nama barang', 'Barcode / SKU', 'Kategori', 'Satuan', 'Stok total', 'Stok rak', 'Stok gudang', 'Stok minimum', 'Harga eceran', 'Harga modal', 'Nilai stok (modal)', 'Margin %', 'Terjual' + per, 'Nilai penjualan' + per, 'Jumlah nota' + per]);
  expect(f.data.rows).toHaveLength(active.length);
  const row = f.data.rows.find(r => r['Barcode / SKU'] === '2260000011129'); // text, every digit
  expect(row).toMatchObject({ 'Nama barang': 'Kurma <Ajwa> & "Madinah"', 'Stok total': 12.5, 'Stok rak': 4, 'Stok gudang': 8.5, 'Stok minimum': 3, 'Harga eceran': 125000, 'Harga modal': 100000, 'Nilai stok (modal)': 1250000, 'Margin %': 20 });
  // sold = the sales of the period without the void ones, for every product
  const voided = new Set(db.sales.filter(s => s.status === 'void').map(s => s.invoice_no)), sold = {};
  for (const i of db.items) if (i.sale_date >= from && i.sale_date <= T && !voided.has(i.invoice_no)) { const s = sold[i.product_id] = sold[i.product_id] || { q: 0, o: 0, n: new Set() }; s.q += i.qty; s.o += i.line_total; s.n.add(i.invoice_no); }
  expect(Object.keys(sold).length).toBeGreaterThan(3);
  for (const p of active) {
    const r = f.data.rows.find(x => x['Nama barang'] === p.name), s = sold[p.id] || { q: 0, o: 0, n: new Set() };
    expect(r['Terjual' + per]).toBeCloseTo(s.q, 3); expect(r['Nilai penjualan' + per]).toBe(s.o); expect(r['Jumlah nota' + per]).toBe(s.n.size);
  }
  // the second sheet says what the file is
  expect(JSON.stringify(f.info.rows)).toContain(dmy(from));
  expect(f.files['xl/workbook.xml']).toContain('name="Produk"');
  // only what was sold in the period; the choice is remembered
  await page.selectOption('#xl-which', 'sold');
  const g = await exported(page);
  expect(g.data.rows.map(r => r['Nama barang']).sort()).toEqual(active.filter(p => sold[p.id]).map(p => p.name).sort());
  await H.closeModals(page);
  await page.click('#xl-open');
  await expect(page.locator('#xl-which')).toHaveValue('sold');
  await expect(page.locator('[data-xl-c="supplier"]')).not.toBeChecked();
  await expect(page.locator('[data-xl-c="stock"]')).toBeChecked();
  // the cost list's file has the stock too (what was missing) and the whole barcode
  await H.closeModals(page);
  await page.click('#hm-open');
  await expect(page.locator('#hm-table')).toBeVisible();
  const c = await exported(page, '#hm-xl');
  expect(c.name).toMatch(/^harga-modal-.*\.xlsx$/);
  expect(c.data.rows.find(r => r['Barcode / SKU'] === '2260000011129')).toMatchObject({ 'Stok total': 12.5, 'Stok rak': 4, 'Stok gudang': 8.5, 'Harga modal': 100000 });
});

test('the manager and the accountant choose too — never the margin, the cost only while the owner allows it; the quantity only, one category', async ({ page }) => {
  await H.login(page); // the manager
  await H.nav(page, 'gudang');
  await page.click('#gd-xl');
  await expect(page.locator('[data-xl-c="cost"]')).toHaveCount(1);
  await expect(page.locator('[data-xl-c="margin"]')).toHaveCount(0);
  await expect(page.locator('#xl-inact')).toHaveCount(0);
  await H.closeModals(page);
  const hash = await page.evaluate(() => KPOS.pinHash('demo', 'Lestari', '5555'));
  await H.editDb(page, `db.users.push({ name: 'Lestari', role: 'akuntan', pin_hash: arg, active: true }); db.settings.akuntan_sees_cost = false;`, hash);
  await H.switchUser(page, 'Lestari', '5555');
  await expect.poll(() => page.evaluate(() => S.role)).toBe('akuntan');
  await H.nav(page, 'products');
  await page.click('#xl-open');
  await expect(page.locator('#xl-modal')).toBeVisible();
  for (const c of ['cost', 'vcost', 'margin']) await expect(page.locator(`[data-xl-c="${c}"]`)).toHaveCount(0);
  // a whole group with one tick; no sales columns → no period asked
  await only(page, []);
  await page.click('#xl-go');
  await expect(page.locator('#xl-err')).toContainText('Centang minimal satu');
  await page.check('[data-xl-g="stok"]');
  await expect(page.locator('#xl-period')).toBeHidden();
  const db = await H.getDb(page), cat = db.products.find(p => p.active !== false && p.category).category;
  await page.selectOption('#xl-cat', { label: cat });
  const f = await exported(page);
  expect(f.data.head).toEqual(['Nama barang', 'Stok total', 'Stok rak', 'Stok gudang', 'Stok minimum']);
  expect(f.data.rows.map(r => r['Nama barang']).sort()).toEqual(db.products.filter(p => p.active !== false && p.category === cat).map(p => p.name).sort());
  expect(Object.values(f.files).join('')).not.toMatch(/modal|Margin/);
  // the dates: one follows the other, never more than a year
  await page.check('[data-xl-c="sold"]');
  await page.click('#xl-presets [data-p="custom"]');
  await page.fill('#xl-from', '2020-01-01'); await page.locator('#xl-from').dispatchEvent('change');
  await expect(page.locator('#xl-to')).toHaveValue('2020-12-31');
});

test('without internet: the last stock of this device, said in the file; never sold quantities it could not read', async ({ page }) => {
  await H.login(page, 'Pemilik', '1234', '', { stay: true });
  await H.nav(page, 'products');
  await page.click('#xl-open');
  await page.click('#xl-presets [data-p="lastmonth"]');
  // nothing read before is at hand (Beranda reads the year's sales by itself; a copy under two minutes old is used as it is)
  await page.evaluate(() => { localStorage.setItem('kmock.offline', '1'); gdInvalidate(); Object.keys(salesCache).forEach(k => delete salesCache[k]); });
  let files = 0; page.on('download', () => files++);
  await page.click('#xl-go');
  await expect(page.locator('#xl-err')).toContainText('Data penjualan tidak bisa dibaca');
  await expect(page.locator('#xl-go')).toBeEnabled();
  expect(files).toBe(0);
  await page.uncheck('[data-xl-c="sold"]');
  const f = await exported(page);
  expect(f.data.rows.length).toBeGreaterThan(20);
  expect(JSON.stringify(f.info.rows)).toContain('tanpa internet');
  await expect(page.locator('.toast').last()).toContainText('Tanpa internet');
  await page.evaluate(() => localStorage.removeItem('kmock.offline'));
});
