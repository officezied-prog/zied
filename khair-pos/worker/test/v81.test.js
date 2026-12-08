// v81 (staff 2026-12-08, the cashier system list): an expense / payment / cash move sent twice is recorded once; an extra cost (ongkir)
// on the bill with its note; a special price per line counts as a discount (the limit still applies to a cashier); the cashier's
// product grid shows only the ticked products; an app fault is reported to the owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newDb, sqliteAdapter, insert } from './shim.js';
import { handleRequest } from '../src/core.js';

const KEY = 'KHAIR-TEST-0000';
const h = (u, p) => crypto.createHash('sha256').update(KEY + ':' + u.toLowerCase() + ':' + p).digest('hex');
const PIN = { Pemilik: '1234', Siti: '1111', Jihan: '2222', Wahyu: '3333' };
const DAY = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const call = (db, user, action, data) => handleRequest(sqliteAdapter(db), { action, key: KEY, user, pin_hash: h(user, PIN[user]), data }, {}, KEY);
const EMPTY = { cash_sales: 0, cash_payments: 0, cash_in: 0, cash_out: 0, transfer_sales: 0, qris_sales: 0, card_sales: 0, debt_sales: 0, sales_count: 0, sales_total: 0, moves: '[]', note: '' };

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_users', { id: 4, name: 'Wahyu', role: 'akuntan', pin_hash: h('Wahyu', '3333'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '111', name: 'Kurma Medjool Box', category: 'kurma', unit: 'box', cost_price: 300000, retail_price: 450000, stock: 600, shop_stock: 600, active: true });
  insert(db, 'pos_products', { id: 2, sku: '222', name: 'Kurma Ajwa Box', category: 'kurma', unit: 'box', cost_price: 600000, retail_price: 750000, stock: 0, shop_stock: 0, active: true });
  insert(db, 'pos_customers', { id: 1, name: 'Toko Grosir Maju', phone: '', type: 'grosir', debt_balance: 500000 });
  insert(db, 'pos_shifts', Object.assign({ id: 1, shift_id: 'SHS', cashier: 'Siti', shift_date: DAY, status: 'open', opening_cash: 500000 }, EMPTY));
  return db;
}
const shift = (db) => db.prepare("SELECT * FROM pos_shifts WHERE shift_id = 'SHS'").get();
const count = (db, sql) => db.prepare(sql).get().n;

test('an expense sent again with the same client id (its answer was lost, then the outbox sent it) is recorded once', async () => {
  const db = seed();
  const data = { client_id: 'EXP-1', expense_date: DAY, category: 'transport', amount: 25000, note: 'ongkir galon', paid_from: 'kas' };
  const a = await call(db, 'Siti', 'save_expense', data);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.duplicate, undefined);
  assert.equal(a.shift.cash_out, 25000, 'the drawer with the expense comes back at once');
  const b = await call(db, 'Siti', 'save_expense', data);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(b.duplicate, true);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pos_expenses'), 1);
  assert.equal(shift(db).cash_out, 25000, 'the drawer paid it once');
  assert.equal(JSON.parse(shift(db).moves).length, 1);
  // another form (another id) is another expense
  const c = await call(db, 'Siti', 'save_expense', Object.assign({}, data, { client_id: 'EXP-2' }));
  assert.equal(c.ok, true);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pos_expenses'), 2);
  // an older app without a client id still records every request
  await call(db, 'Siti', 'save_expense', Object.assign({}, data, { client_id: undefined }));
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pos_expenses'), 3);
});

test('a customer payment and a cash move sent twice are recorded once', async () => {
  const db = seed();
  const pay = { client_id: 'PAY-1', customer_id: 1, amount: 200000, method: 'tunai' };
  const a = await call(db, 'Siti', 'receive_payment', pay);
  assert.equal(a.ok, true, JSON.stringify(a));
  const b = await call(db, 'Siti', 'receive_payment', pay);
  assert.equal(b.ok, true, JSON.stringify(b));
  assert.equal(b.duplicate, true);
  assert.equal(b.customer.debt_balance, 300000);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pos_payments'), 1);
  assert.equal(db.prepare('SELECT debt_balance FROM pos_customers WHERE id = 1').get().debt_balance, 300000);
  assert.equal(shift(db).cash_payments, 200000);
  const mv = { client_id: 'MV-1', type: 'out', amount: 50000, note: 'setor bank' };
  const c = await call(db, 'Siti', 'cash_move', mv);
  assert.equal(c.ok, true, JSON.stringify(c));
  const d = await call(db, 'Siti', 'cash_move', mv);
  assert.equal(d.duplicate, true);
  assert.equal(shift(db).cash_out, 50000);
  assert.equal(JSON.parse(shift(db).moves).filter((m) => m.cid === 'MV-1').length, 1);
});

test('an extra cost (ongkir) is added to the bill with its note, is not a discount, and needs a note', async () => {
  const db = seed();
  const base = { sale_date: DAY, items: [{ product_id: 1, qty: 2, unit_price: 450000 }], discount: 0, payment_method: 'tunai' };
  const noNote = await call(db, 'Siti', 'save_sale', Object.assign({ client_id: 's0', extra_fee: 30000, paid_amount: 930000 }, base));
  assert.equal(noNote.ok, false);
  assert.match(noNote.message, /keterangan biaya tambahan/);
  const r = await call(db, 'Siti', 'save_sale', Object.assign({ client_id: 's1', extra_fee: 30000, extra_fee_note: 'Ongkir ke Condet', paid_amount: 930000 }, base));
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = db.prepare('SELECT * FROM pos_sales WHERE client_id = ?').get('s1');
  assert.equal(s.total, 930000);
  assert.equal(s.extra_fee, 30000);
  assert.equal(s.extra_fee_note, 'Ongkir ke Condet');
  assert.equal(s.discount, 0);
  assert.equal(shift(db).cash_sales, 930000);
  assert.doesNotMatch(s.notes, /diskon/);
});

test('a special price per line (wholesale invoice): the manager freely; a cashier above the limit asks for approval', async () => {
  const db = seed();
  const items = [{ product_id: 1, qty: 500, unit_price: 355000 }];
  const k = await call(db, 'Siti', 'save_sale', { client_id: 'w1', sale_date: DAY, items, discount: 0, payment_method: 'transfer', paid_amount: 177500000, customer_id: 1 });
  assert.equal(k.ok, false);
  assert.equal(k.error, 'DISCOUNT_APPROVAL_REQUIRED');
  const m = await call(db, 'Jihan', 'save_sale', { client_id: 'w2', sale_date: DAY, items, discount: 0, payment_method: 'transfer', paid_amount: 177500000, customer_id: 1 });
  assert.equal(m.ok, true, JSON.stringify(m));
  const it = db.prepare('SELECT * FROM pos_sale_items WHERE invoice_no = ?').get(m.invoice_no);
  assert.equal(it.unit_price, 355000);
  assert.equal(it.line_total, 177500000);
});

test('which products Khair Kasir shows: owner / manager tick them, nothing else changes; cashier and accountant cannot', async () => {
  const db = seed();
  const r = await call(db, 'Jihan', 'set_kasir_show', { items: [{ id: 2, show: false }, { id: 1, show: true }, { id: 99, show: false }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.hidden, 1);
  assert.equal(r.shown, 0, 'product 1 was already shown');
  const p2 = db.prepare('SELECT * FROM pos_products WHERE id = 2').get();
  assert.equal(p2.kasir_hide, 1);
  assert.equal(p2.active, 1, 'hidden is not deleted / switched off');
  assert.equal(p2.retail_price, 750000);
  const k = await call(db, 'Siti', 'set_kasir_show', { items: [{ id: 2, show: true }] });
  assert.equal(k.error, 'FORBIDDEN');
  const w = await call(db, 'Wahyu', 'set_kasir_show', { items: [{ id: 2, show: true }] });
  assert.equal(w.error, 'FORBIDDEN');
  // the cashier's bootstrap carries the flag; the product form keeps it unless it is sent
  const bs = await call(db, 'Siti', 'bootstrap', {});
  assert.equal(bs.products.find((p) => p.id === 2).kasir_hide, true);
  const ed = await call(db, 'Pemilik', 'save_product', { id: 2, name: 'Kurma Ajwa Box', category: 'kurma', unit: 'box', cost_price: 600000, retail_price: 750000 });
  assert.equal(ed.ok, true, JSON.stringify(ed));
  assert.equal(db.prepare('SELECT kasir_hide FROM pos_products WHERE id = 2').get().kasir_hide, 1);
  await call(db, 'Pemilik', 'save_product', { id: 2, name: 'Kurma Ajwa Box', category: 'kurma', unit: 'box', cost_price: 600000, retail_price: 750000, kasir_hide: false });
  assert.equal(db.prepare('SELECT kasir_hide FROM pos_products WHERE id = 2').get().kasir_hide, 0);
});

test('an app fault is logged for the owner (any staff account), a few plain words only', async () => {
  const db = seed();
  for (const u of ['Siti', 'Wahyu']) {
    const r = await call(db, u, 'report_error', { app: 'kasir', view: 'sell', version: 'kasir-1.13.0', message: "Cannot read properties of undefined (reading 'qty')" });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const acts = db.prepare("SELECT * FROM pos_activity WHERE kind = 'app_error'").all();
  assert.equal(acts.length, 2);
  assert.match(acts[0].summary, /Gangguan aplikasi kasir\/sell \(kasir-1\.13\.0\): Cannot read properties/);
  assert.equal((await call(db, 'Siti', 'report_error', { message: '' })).error, 'INVALID');
});

test('a goods-in line without a price keeps the product\'s cost; a priced line still averages it', async () => {
  const db = seed();
  insert(db, 'pos_settings', { id: 50, skey: 'require_purchase_photo', svalue: 'false' });
  insert(db, 'pos_settings', { id: 51, skey: 'require_carrier', svalue: 'false' });
  const save = (qty, cost) => call(db, 'Pemilik', 'save_purchase', { purchase_date: DAY, supplier: 'CV Sumber Makmur', items: [{ product_id: 1, qty, cost_price: cost, exp_none: true }] });
  let r = await save(100, 0);
  assert.equal(r.ok, true, JSON.stringify(r));
  let p = db.prepare('SELECT stock, cost_price FROM pos_products WHERE id = 1').get();
  assert.equal(Number(p.stock), 700);
  assert.equal(Number(p.cost_price), 300000, 'the cost is not pulled towards 0 by a line without a price');
  r = await save(100, 380000);
  assert.equal(r.ok, true, JSON.stringify(r));
  p = db.prepare('SELECT stock, cost_price FROM pos_products WHERE id = 1').get();
  assert.equal(Number(p.cost_price), Math.round((700 * 300000 + 100 * 380000) / 800));
});

test('a pack not set up yet: the cashier asks for it from Khair Kasir; the manager and the owner are told, nothing else changes', async () => {
  const db = seed();
  const before = count(db, 'SELECT COUNT(*) AS n FROM pos_products');
  assert.equal((await call(db, 'Siti', 'repack_setup_ask', { bulk_id: 2, pack: '' })).error, 'INVALID');
  assert.equal((await call(db, 'Siti', 'repack_setup_ask', { bulk_id: 99, pack: 'X' })).error, 'NOT_FOUND');
  assert.equal((await call(db, 'Wahyu', 'repack_setup_ask', { bulk_id: 2, pack: 'X' })).error, 'FORBIDDEN');
  const r = await call(db, 'Siti', 'repack_setup_ask', { bulk_id: 2, pack: 'Kurma Ajwa 1 kg toples', size: '1 kg', materials: 'toples 1, stiker 1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pos_products'), before);
  const acts = db.prepare("SELECT kind, summary FROM pos_activity WHERE summary LIKE 'Minta atur kemasan%'").all();
  assert.ok(acts.length >= 1, JSON.stringify(acts));
  assert.match(acts[0].summary, /Kurma Ajwa 1 kg toples dari Kurma Ajwa Box, isi 1 kg per kemasan; bahan: toples 1, stiker 1 — oleh kasir Siti/);
});
