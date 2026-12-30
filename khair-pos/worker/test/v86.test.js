// v86 (owner 2026-12-30: «a complete Inventory Management and Reporting System … Initial Stock, Stock In, Stock Out / Sold, Current Stock
// Balance … Cost Price (HPP), Total Inventory Value … keep a record of previous cost prices and any changes made, including the date»):
// `stock_report` (a period's movements per product, summed in SQL, put together by shared/stock-moves.js) and `cost_history`
// (pos_cost_log: one row per change of a product's cost, whatever caused it).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newDb, sqliteAdapter, insert } from './shim.js';
import { handleRequest, ensurePosSchema, _resetPosSchemaForTests, POS_MIGRATIONS } from '../src/core.js';

const KEY = 'KHAIR-TEST-0000';
const h = (u, p) => crypto.createHash('sha256').update(KEY + ':' + u.toLowerCase() + ':' + p).digest('hex');
const PIN = { Pemilik: '1234', Siti: '1111', Jihan: '2222', Wahyu: '3333' };
const day = (n) => new Date(Date.now() + 7 * 3600000 - n * 86400000).toISOString().slice(0, 10);
const DAY = day(0);
const call = (db, user, action, data) => handleRequest(sqliteAdapter(db), { action, key: KEY, user, pin_hash: h(user, PIN[user]), data }, {}, KEY);
const ok = async (p) => { const r = await p; assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); return r; };
const setting = (db, id, k, v) => insert(db, 'pos_settings', { id, skey: k, svalue: v });

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_users', { id: 4, name: 'Wahyu', role: 'akuntan', pin_hash: h('Wahyu', '3333'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '6281', name: 'Kurma Medjool Box', category: 'kurma', unit: 'box', cost_price: 100000, retail_price: 150000, stock: 50, shop_stock: 50, active: true });
  insert(db, 'pos_products', { id: 2, sku: '6282', name: 'Madu Yaman', category: 'madu', unit: 'jar', cost_price: 200000, retail_price: 300000, stock: 20, shop_stock: 20, active: true });
  setting(db, 50, 'require_purchase_photo', 'false'); setting(db, 51, 'require_carrier', 'false');
  return db;
}
const buy = (pid, qty, cost, extra) => ({ purchase_date: DAY, supplier: 'CV Sumber Makmur', items: [{ product_id: pid, qty, cost_price: cost, exp_none: true }], ...extra });
const row = (r, id) => r.rows.find((x) => x.id === id);
const adds = (x) => Math.abs(x.open + x.in - x.sold + (x.adj || 0) + (x.kemas || 0) + (x.retur || 0) - x.close) < 1e-6;

test('the report adds up: opening + in − sold ± the rest = the balance, for a past period too', async () => {
  const db = seed();
  // ten days ago 12 came in, 8 were sold; three days ago 5 were sold; one sale of 2 made ten days ago was cancelled two days ago
  insert(db, 'pos_purchases', { id: 1, purchase_no: 'PB1', purchase_date: day(10), supplier: 'CV Sumber Makmur', product_id: 1, name: 'Kurma Medjool Box', qty: 12, cost_price: 100000, total: 1200000 });
  insert(db, 'pos_purchases', { id: 2, purchase_no: '', purchase_date: day(3), supplier: 'STOK OPNAME', product_id: 1, name: 'Kurma Medjool Box', qty: -1, cost_price: 100000, total: 0 });
  insert(db, 'pos_purchases', { id: 3, purchase_no: '', purchase_date: day(1), supplier: 'KEMAS ULANG', product_id: 1, name: 'Kurma Medjool Box', qty: -4, cost_price: 100000, total: 0 });
  const sale = (id, no, d, qty, x) => {
    insert(db, 'pos_sales', { id, invoice_no: no, sale_date: d, sale_time: d + 'T10:00:00+07:00', cashier: 'Siti', total: 1, status: 'selesai', ...x });
    insert(db, 'pos_sale_items', { id, invoice_no: no, sale_date: d, product_id: 1, name: 'Kurma Medjool Box', qty, unit_price: 150000, line_total: 150000 * qty });
  };
  sale(1, 'A1', day(10), 8); sale(2, 'A2', day(3), 5);
  sale(3, 'A3', day(10), 2, { status: 'void', voided_at: new Date(Date.now() - 2 * 86400000).toISOString() });
  sale(4, 'A4', day(3), 7, { status: 'void', voided_at: day(3) }); // sold and cancelled the same day: never happened
  // stock now 50. Before all of it: 50 − 12 + 1 + 4 + 8 + 5 = 56 (A3 went out and came back)
  const all = await ok(call(db, 'Pemilik', 'stock_report', { from: day(12), to: DAY }));
  assert.deepEqual(row(all, 1), { id: 1, stock: 50, close: 50, in: 12, sold: 13, adj: -1, kemas: -4, open: 56, cost: 100000 });
  assert.ok(adds(row(all, 1)));
  assert.deepEqual(row(all, 2), { id: 2, stock: 20, close: 20, in: 0, sold: 0, open: 20, cost: 200000 });
  // ten days ago only: 56 + 12 − 8 − 2 (A3 was still sold then) = 58
  const past = row(await ok(call(db, 'Jihan', 'stock_report', { from: day(10), to: day(9) })), 1);
  assert.deepEqual([past.open, past.in, past.sold, past.close, past.stock], [56, 12, 10, 58, 50]); assert.ok(adds(past));
  // the last week: A3 comes back in it, as a return
  const week = row(await ok(call(db, 'Wahyu', 'stock_report', { from: day(6), to: DAY })), 1);
  assert.deepEqual([week.open, week.in, week.sold, week.adj, week.kemas, week.retur, week.close], [58, 0, 5, -1, -4, 2, 50]); assert.ok(adds(week));
});

test('through the app: goods in, a sale, a cancelled sale, a correction, an import and a customer return all land in the report', async () => {
  const db = seed();
  await ok(call(db, 'Pemilik', 'save_purchase', buy(1, 10, 100000)));
  await ok(call(db, 'Siti', 'open_shift', { opening_cash: 100000 }));
  const sell = (cid, qty) => ok(call(db, 'Siti', 'save_sale', { client_id: cid, sale_date: DAY, sale_time: new Date().toISOString(), items: [{ product_id: 1, qty, unit_price: 150000 }], discount: 0, payment_method: 'tunai', paid_amount: 150000 * qty }));
  const s1 = await sell('s1', 6), s2 = await sell('s2', 3);
  await ok(call(db, 'Pemilik', 'void_sale', { invoice_no: s2.sale.invoice_no, reason: 'salah input' }));
  assert.ok(db.prepare("SELECT voided_at FROM pos_sales WHERE status = 'void'").get().voided_at, 'the moment of the cancel is kept');
  await ok(call(db, 'Pemilik', 'stock_adjust', { product_id: 1, new_stock: 53, reason: 'pecah' }));
  await ok(call(db, 'Pemilik', 'import_products', { rows: [{ sku: '6282', name: 'Madu Yaman', unit: 'jar', retail_price: 300000, stock: 26 }] }));
  const rt = await ok(call(db, 'Siti', 'request_return', { kind: 'pelanggan', invoice_no: s1.sale.invoice_no, reason_code: 'berubah_pikiran', lines: [{ product_id: 1, qty: 2, condition: 'baik' }], refund_method: 'tunai', returned_by: 'Budi' }));
  await ok(call(db, rt.approver_role === 'owner' ? 'Pemilik' : 'Jihan', 'decide_approval', { request_id: rt.request_id, decision: 'approved' }));
  const r = await ok(call(db, 'Pemilik', 'stock_report', { from: DAY, to: DAY }));
  const a = row(r, 1), b = row(r, 2), real = db.prepare('SELECT id, stock FROM pos_products').all();
  assert.equal(a.close, real[0].stock); assert.equal(b.close, real[1].stock);
  assert.deepEqual([a.open, a.in, a.sold, a.adj, a.retur, a.close], [50, 10, 6, -1, 2, 55]); assert.ok(adds(a));
  assert.deepEqual([b.open, b.adj, b.close], [20, 6, 26]); assert.ok(adds(b));
});

test('who may read it: owner, manager, accountant; the cost only for whoever sees costs; a wrong range is refused', async () => {
  const db = seed();
  assert.equal((await call(db, 'Siti', 'stock_report', { from: DAY, to: DAY })).error, 'FORBIDDEN');
  assert.equal((await call(db, 'Siti', 'cost_history', { product_id: 1 })).error, 'FORBIDDEN');
  for (const d of [{ from: DAY, to: day(1) }, { from: 'x', to: DAY }, { from: DAY, to: day(-1) }]) assert.equal((await call(db, 'Pemilik', 'stock_report', d)).error, 'INVALID', JSON.stringify(d));
  assert.equal(row(await ok(call(db, 'Wahyu', 'stock_report', { from: DAY, to: DAY })), 1).cost, 100000);
  setting(db, 60, 'akuntan_sees_cost', 'false');
  for (const u of ['Jihan', 'Wahyu']) {
    const r = await ok(call(db, u, 'stock_report', { from: DAY, to: DAY }));
    assert.equal(r.see_cost, false); assert.equal('cost' in row(r, 1), false, u);
    assert.equal((await call(db, u, 'cost_history', { product_id: 1 })).error, 'FORBIDDEN');
  }
});

test('every change of a cost is kept with its day, old and new price, reason and who: by hand, goods-in, import, approval', async () => {
  const db = seed();
  await ok(call(db, 'Pemilik', 'change_price', { product_id: 1, cost_price: 90000, reason: 'salah ketik' }));
  await ok(call(db, 'Pemilik', 'change_price', { product_id: 1, retail_price: 160000 })); // not a cost: no row
  const g = await ok(call(db, 'Pemilik', 'save_purchase', buy(1, 50, 110000))); // (50 × 90.000 + 50 × 110.000) ÷ 100
  await ok(call(db, 'Pemilik', 'import_products', { rows: [{ sku: '6281', name: 'Kurma Medjool Box', unit: 'box', cost_price: 105000 }] }));
  const h1 = await ok(call(db, 'Pemilik', 'cost_history', { product_id: 1 }));
  assert.deepEqual(h1.changes.map((x) => [x.from, x.to, x.source, x.user, x.date]), [[100000, 105000, 'impor', 'Pemilik', DAY], [90000, 100000, 'masuk', 'Pemilik', DAY], [100000, 90000, 'ubah', 'Pemilik', DAY]]);
  assert.equal(h1.changes[2].note, 'salah ketik');
  assert.equal(h1.changes[1].ref, g.purchase_no); assert.equal(h1.changes[1].note, 'CV Sumber Makmur'); assert.equal(h1.changes[1].stock, 100);
  // the accountant asks; the approval (the manager's since v87, or the owner's) applies it and keeps who asked
  for (const [u, cost, by] of [['Wahyu', 101000, 'Jihan'], ['Wahyu', 102000, 'Pemilik']]) {
    const q = await ok(call(db, u, 'change_price', { product_id: 1, cost_price: cost, reason: 'nota baru' }));
    assert.equal(q.applied, false); assert.equal(q.approval.approver_role, 'manager');
    assert.equal((await ok(call(db, 'Pemilik', 'cost_history', { product_id: 1 }))).changes[0].to === cost, false, 'nothing changed yet');
    await ok(call(db, by, 'decide_approval', { request_id: q.request_id, decision: 'approved' }));
    const top = (await ok(call(db, u, 'cost_history', { product_id: 1 }))).changes[0];
    assert.equal(top.to, cost); assert.equal(top.source, 'ubah'); assert.equal(top.ref, q.request_id); assert.match(top.note, new RegExp('diminta ' + u + ': nota baru'));
  }
  // the period's list covers every product
  await ok(call(db, 'Pemilik', 'change_price', { product_id: 2, cost_price: 210000 }));
  const l = await ok(call(db, 'Pemilik', 'cost_history', { from: day(6), to: DAY }));
  assert.equal(l.changes.length, 6); assert.equal(l.changes[0].name, 'Madu Yaman');
  assert.equal((await call(db, 'Pemilik', 'cost_history', { from: DAY, to: day(1) })).error, 'INVALID');
});

test('the accountant may only ask for a cost, never a selling price — and nothing while costs are hidden from her', async () => {
  const db = seed();
  assert.equal((await call(db, 'Wahyu', 'change_price', { product_id: 1, retail_price: 1 })).error, 'FORBIDDEN');
  assert.equal((await call(db, 'Wahyu', 'change_price', { product_id: 1, retail_price: 1, cost_price: 5 })).error, 'FORBIDDEN');
  setting(db, 60, 'akuntan_sees_cost', 'false');
  assert.equal((await call(db, 'Wahyu', 'change_price', { product_id: 1, cost_price: 5 })).error, 'FORBIDDEN');
  assert.equal(db.prepare('SELECT cost_price AS c FROM pos_products WHERE id = 1').get().c, 100000);
});

test('an older database: the changes made by hand before and the cancelled sales\' days are filled in once', async () => {
  const db = seed();
  db.exec('DROP TABLE pos_cost_log'); db.exec('ALTER TABLE pos_sales DROP COLUMN voided_at');
  const pl = JSON.stringify({ product_id: 1, product_name: 'Kurma Medjool Box', changes: { cost_price: { from: 80000, to: 100000 } } });
  const ap = (id, x) => insert(db, 'pos_approvals', { id, request_id: 'AP' + id, kind: 'price', ref: '1', payload: pl, status: 'auto', decided_by: 'Pemilik', decided_at: day(20) + 'T18:30:00.000Z', created_at: day(20) + 'T18:30:00.000Z', ...x });
  ap(1); ap(2, { status: 'rejected' }); ap(3, { payload: JSON.stringify({ changes: { retail_price: { from: 1, to: 2 } } }) }); ap(4, { payload: 'rusak' });
  insert(db, 'pos_sales', { id: 1, invoice_no: 'V1', sale_date: day(9), status: 'void' }); insert(db, 'pos_sales', { id: 2, invoice_no: 'V2', sale_date: day(8), status: 'void' });
  insert(db, 'pos_sales', { id: 3, invoice_no: 'S3', sale_date: day(8), status: 'selesai' });
  insert(db, 'pos_approvals', { id: 9, request_id: 'AP9', kind: 'void', ref: 'V1', status: 'used', decided_at: day(5) + 'T03:00:00.000Z' });
  _resetPosSchemaForTests();
  const ad = sqliteAdapter(db);
  for (let i = 0; i < 3; i++) { await ensurePosSchema(ad); _resetPosSchemaForTests(); }
  assert.ok(POS_MIGRATIONS.length > 71);
  const log = db.prepare('SELECT * FROM pos_cost_log').all();
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].product_id, log[0].from_cost, log[0].to_cost, log[0].source, log[0].user, log[0].ref, log[0].log_date], [1, 80000, 100000, 'ubah', 'Pemilik', 'AP1', day(19)], 'dated in Jakarta time');
  assert.deepEqual(db.prepare('SELECT voided_at AS v FROM pos_sales ORDER BY id').all().map((x) => x.v), [day(5) + 'T03:00:00.000Z', day(8), null]);
});
