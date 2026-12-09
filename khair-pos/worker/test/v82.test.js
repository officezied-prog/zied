// v82 (owner 2026-12-08: «الثمن الأول تكلفة الشراء يمكن أن يراها المحاسب والمدير»): the manager and the accountant see the purchase
// price by default (settings.akuntan_sees_cost on); profit stays the owner's; the owner can still switch it off. A database in use
// before v81 that stored "off" (the old default) is switched on once; a new database is left alone; the owner's later "off" stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newDb, sqliteAdapter, insert } from './shim.js';
import { handleRequest, _resetPosSchemaForTests, POS_MIGRATIONS } from '../src/core.js';

const KEY = 'KHAIR-TEST-0000';
const h = (u, p) => crypto.createHash('sha256').update(KEY + ':' + u.toLowerCase() + ':' + p).digest('hex');
const PIN = { Pemilik: '1234', Siti: '1111', Jihan: '2222', Wahyu: '3333' };
const DAY = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const call = (db, user, action, data) => handleRequest(sqliteAdapter(db), { action, key: KEY, user, pin_hash: h(user, PIN[user]), data }, {}, KEY);
const setting = (db) => db.prepare("SELECT svalue FROM pos_settings WHERE skey = 'akuntan_sees_cost' ORDER BY id DESC").get();

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_users', { id: 4, name: 'Wahyu', role: 'akuntan', pin_hash: h('Wahyu', '3333'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '111', name: 'Kurma Medjool Box', category: 'kurma', unit: 'box', cost_price: 300000, retail_price: 450000, stock: 60, shop_stock: 60, active: true });
  insert(db, 'pos_returns', { id: 1, return_id: 'RTS1', kind: 'pemasok', status: 'approved', return_date: DAY, ref: 'PB1', value: 600000, refund: 600000, lines: JSON.stringify([{ product_id: 1, qty: 2, unit_price: 300000, value: 600000 }]) });
  return db;
}
const costOf = async (db, user) => (await call(db, user, 'bootstrap', {})).products.find((p) => p.id === 1).cost_price;
const supplierReturn = async (db, user) => (await call(db, user, 'list_returns', { from: DAY, to: DAY })).returns.find((r) => r.return_id === 'RTS1');

test('by default the manager and the accountant see the purchase price (products, supplier returns); the cashier never; the owner can switch it off', async () => {
  const db = seed();
  assert.equal(setting(db), undefined, 'nothing stored: the default');
  assert.equal(await costOf(db, 'Pemilik'), 300000);
  assert.equal(await costOf(db, 'Jihan'), 300000, 'the manager');
  assert.equal(await costOf(db, 'Wahyu'), 300000, 'the accountant');
  assert.equal(await costOf(db, 'Siti'), undefined, 'the cashier never');
  for (const u of ['Jihan', 'Wahyu']) {
    const r = await supplierReturn(db, u);
    assert.equal(r.value, 600000, u); assert.equal(r.lines[0].unit_price, 300000, u); // v82: the manager too (it was the accountant only)
  }
  const bo = await call(db, 'Jihan', 'bootstrap', {});
  assert.equal(bo.settings.akuntan_sees_cost, true);
  // the owner switches it off in Pengaturan → hidden from both again
  const s = await call(db, 'Pemilik', 'save_settings', { settings: { akuntan_sees_cost: false } });
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(await costOf(db, 'Jihan'), undefined);
  assert.equal(await costOf(db, 'Wahyu'), undefined);
  for (const u of ['Jihan', 'Wahyu']) { const r = await supplierReturn(db, u); assert.equal(r.value, undefined, u); assert.equal(r.lines[0].unit_price, undefined, u); }
  assert.equal(await costOf(db, 'Pemilik'), 300000);
});

test('a database in use before v81 that stored "off" is switched on once; the owner\'s later "off" stays; a new database is left alone', async () => {
  const old = seed();
  old.exec('CREATE TABLE IF NOT EXISTS pos_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL DEFAULT 0)');
  old.prepare("INSERT INTO pos_meta (k, v) VALUES ('schema:pos', ?)").run(POS_MIGRATIONS.findIndex((q) => q.includes("skey = 'akuntan_sees_cost'"))); // v81 in, v82 not yet
  insert(old, 'pos_settings', { skey: 'akuntan_sees_cost', svalue: 'false' }); // saved under the old default
  _resetPosSchemaForTests();
  assert.equal(await costOf(old, 'Jihan'), 300000, 'switched on with the first request');
  assert.equal(setting(old).svalue, 'true');
  assert.equal(old.prepare("SELECT v FROM pos_meta WHERE k = 'schema:pos'").get().v, POS_MIGRATIONS.length);
  // the owner switches it off afterwards: it stays off (the statement ran once), even on a new Worker instance
  assert.equal((await call(old, 'Pemilik', 'save_settings', { settings: { akuntan_sees_cost: false } })).ok, true);
  _resetPosSchemaForTests();
  assert.equal(await costOf(old, 'Jihan'), undefined);
  assert.equal(setting(old).svalue, 'false');

  // a new database (no migration count yet) with a stored "off" keeps it
  const fresh = seed();
  insert(fresh, 'pos_settings', { skey: 'akuntan_sees_cost', svalue: 'false' });
  _resetPosSchemaForTests();
  assert.equal(await costOf(fresh, 'Jihan'), undefined);
  assert.equal(await costOf(fresh, 'Wahyu'), undefined); // its second request runs the rest of the list
  assert.equal(await costOf(fresh, 'Jihan'), undefined);
  assert.equal(setting(fresh).svalue, 'false');
});

test('profit stays the owner\'s even when costs are shown', async () => {
  const db = seed();
  insert(db, 'pos_shifts', { id: 1, shift_id: 'SHS', cashier: 'Siti', shift_date: DAY, status: 'open', opening_cash: 0, cash_sales: 0, cash_payments: 0, cash_in: 0, cash_out: 0, transfer_sales: 0, qris_sales: 0, card_sales: 0, debt_sales: 0, sales_count: 0, sales_total: 0, moves: '[]', note: '' });
  const sale = await call(db, 'Siti', 'save_sale', { client_id: 'S-1', sale_date: DAY, items: [{ product_id: 1, qty: 1, unit_price: 450000 }], discount: 0, payment_method: 'tunai', paid_amount: 450000 });
  assert.equal(sale.ok, true, JSON.stringify(sale));
  const gs = await call(db, 'Jihan', 'get_sales', { from: DAY, to: DAY });
  assert.ok(gs.items.length >= 1);
  for (const it of gs.items) { assert.equal(it.line_profit, undefined); assert.equal(it.profit, undefined); }
  const go = await call(db, 'Pemilik', 'get_sales', { from: DAY, to: DAY });
  assert.ok(go.items.some((it) => Number(it.line_profit) === 150000), JSON.stringify(go.items));
});
