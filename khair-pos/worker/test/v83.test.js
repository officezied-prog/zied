// v83 (owner 2026-12-09: «انزع نسبة الربح. لا أريد أن يرى نسبة الربح المدير والمحاسب»): profit and margins are the owner's alone, even
// for the manager / accountant who see the purchase price (v82). A discount request reaches the manager without its profit / margin
// (07 Oct she saw them) — only `under_cost` when it sells at a loss; the cashier gets neither; notices lose their "| laba …" part.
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

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_users', { id: 4, name: 'Wahyu', role: 'akuntan', pin_hash: h('Wahyu', '3333'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '111', name: 'Kurma Medjool Box', category: 'kurma', unit: 'box', cost_price: 300000, retail_price: 450000, stock: 60, shop_stock: 60, active: true });
  return db;
}
const ask = (db, cid, discount) => call(db, 'Siti', 'request_discount', { client_id: cid, sale_date: DAY, items: [{ product_id: 1, qty: 1, unit_price: 450000 }], discount, reason: 'pelanggan tetap' });
const seen = async (db, user, rid) => (await call(db, user, 'check_approval', { request_id: rid })).approval;

test('a discount request: the owner sees its profit and margins; the manager only whether it sells under cost; the cashier neither', async () => {
  const db = seed();
  const r1 = await ask(db, 'd1', 45000); // 10 % off: still 105.000 above cost
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const kpl = JSON.parse(r1.approval.payload);
  assert.equal(kpl.profit_after, undefined); assert.equal(kpl.under_cost, undefined, 'the cashier is not told');
  const own = JSON.parse((await seen(db, 'Pemilik', r1.request_id)).payload);
  assert.equal(own.profit_before, 150000); assert.equal(own.profit_after, 105000); assert.ok(own.margin_after > 0);
  const m = await seen(db, 'Jihan', r1.request_id), mpl = JSON.parse(m.payload);
  for (const f of ['profit_before', 'profit_after', 'margin_before', 'margin_after']) assert.equal(mpl[f], undefined, f);
  assert.equal(mpl.under_cost, false);
  assert.doesNotMatch(m.summary, /laba/);
  assert.match((await seen(db, 'Pemilik', r1.request_id)).summary, /laba/);

  const r2 = await ask(db, 'd2', 160000); // 10.000 under cost
  const m2 = JSON.parse((await seen(db, 'Jihan', r2.request_id)).payload);
  assert.equal(m2.under_cost, true); assert.equal(m2.profit_after, undefined);
  const list = await call(db, 'Jihan', 'list_approvals', {});
  const inList = list.approvals.find((a) => a.request_id === r2.request_id);
  assert.ok(inList, 'listed for the manager');
  assert.equal(JSON.parse(inList.payload).profit_after, undefined); assert.equal(JSON.parse(inList.payload).under_cost, true);
});

test('notices: the cost reaches the manager and the accountant (cost setting on), the margin only the owner', async () => {
  const db = seed();
  insert(db, 'pos_activity', { act_id: 'AC9', at: new Date().toISOString(), act_date: DAY, user: 'Siti', role: 'kasir', kind: 'notifikasi', ref: 'owner,manager,akuntan',
    summary: 'Permintaan ubah harga oleh Siti: Kurma cost_price 300000→310000 | laba 33% → 31% (Rp 150000 → Rp 140000)', amount: 0, level: 'info' });
  for (const u of ['Jihan', 'Wahyu']) {
    const n = (await call(db, u, 'bootstrap', {})).notifications.find((x) => x.act_id === 'AC9');
    assert.ok(n, u); assert.match(n.summary, /300000→310000/, u); assert.doesNotMatch(n.summary, /laba|33%|150000/, u);
  }
  const o = (await call(db, 'Pemilik', 'bootstrap', {})).notifications.find((x) => x.act_id === 'AC9');
  assert.match(o.summary, /laba 33% → 31%/);
});

test('get_sales: the manager and the accountant get the sale cost (HPP) but never the profit', async () => {
  const db = seed();
  const s = await call(db, 'Pemilik', 'save_sale', { client_id: 's1', sale_date: DAY, items: [{ product_id: 1, qty: 1, unit_price: 450000 }], payment_method: 'tunai', paid_amount: 450000 });
  assert.equal(s.ok, true, JSON.stringify(s));
  for (const u of ['Jihan', 'Wahyu']) {
    const r = await call(db, u, 'get_sales', { from: DAY, to: DAY });
    const sale = r.sales.find((x) => x.client_id === 's1');
    assert.ok(sale, u); assert.equal(sale.profit, undefined, u); assert.equal(sale.total_cost, 300000, u);
    assert.ok(r.items.every((i) => i.line_profit === undefined), u);
  }
  const ro = await call(db, 'Pemilik', 'get_sales', { from: DAY, to: DAY });
  assert.equal(ro.sales.find((x) => x.client_id === 's1').profit, 150000);
  assert.equal((await call(db, 'Jihan', 'profit_loss', { from: DAY, to: DAY })).error, 'FORBIDDEN');
});
