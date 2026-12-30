// v87 (owner 2026-12-30: «بعض الأصناف لا يمكن إدخال تسعيرتها، وهي أصناف قديمة موجودة هناك في المحل … الصنف الذي مخزونه أقل من 0 ترسل رسالة إلى
// المدير للاستفسار. وأي تغييرات في الأسعار ترسل إلى المدير ليتم الموافقة، وترسل لي نسخة أنا … المدير يعدل السعر التكلفة، ولكن ترسل إشعار إلي أنا»):
// an older (imported) product's price can always be entered; every price request goes to the manager, the owner gets a full copy; the
// manager's own change applies at once and she is told that the owner got it; a stock below 0 asks the manager once a week.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newDb, sqliteAdapter, insert } from './shim.js';
import { handleRequest } from '../src/core.js';

const KEY = 'KHAIR-TEST-0000';
const h = (u, p) => crypto.createHash('sha256').update(KEY + ':' + u.toLowerCase() + ':' + p).digest('hex');
const PIN = { Pemilik: '1234', Siti: '1111', Jihan: '2222', Wahyu: '3333' };
const call = (db, user, action, data = {}) => handleRequest(sqliteAdapter(db), { action, key: KEY, user, pin_hash: h(user, PIN[user]), data }, {}, KEY);
const ok = async (p) => { const r = await p; assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400)); return r; };
const setting = (db, id, k, v) => insert(db, 'pos_settings', { id, skey: k, svalue: v });
const prod = (db, id) => db.prepare('SELECT * FROM pos_products WHERE id = ?').get(id);
const notices = (db, role) => db.prepare("SELECT * FROM pos_activity WHERE kind = 'notifikasi' ORDER BY id").all().filter((a) => a.ref.split(',').includes(role));

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_users', { id: 4, name: 'Wahyu', role: 'akuntan', pin_hash: h('Wahyu', '3333'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '6281', name: 'Kurma Medjool Box', category: 'kurma', unit: 'box', cost_price: 100000, retail_price: 150000, stock: 50, shop_stock: 50, active: true });
  insert(db, 'pos_products', { id: 2, sku: '6282', name: 'Madu Yaman', category: 'madu', unit: 'jar', cost_price: 200000, retail_price: 300000, stock: 20, shop_stock: 20, active: true });
  return db;
}
/** What the product form sends for an existing product. */
const form = (p, more) => ({ id: p.id, sku: p.sku, name: p.name, category: p.category, unit: p.unit, supplier: p.supplier || '', cost_price: p.cost_price, retail_price: p.retail_price, wholesale_price: 0,
  repack_from: p.repack_from || 0, repack_qty: p.repack_qty || 0, ...more });

test('an older product (imported, its name / barcode / category / unit as they were) takes its price; a new text is still checked', async () => {
  const db = seed();
  await ok(call(db, 'Pemilik', 'import_products', { rows: [{ sku: 'ABC 12*7', name: '"Sukari" Kurma: 1kg – lama', category: 'Kurma | Lama', unit: 'pcs (isi 12 buah)', supplier: 'Toko @lama', stock: 3 }] }));
  const old = db.prepare("SELECT * FROM pos_products WHERE sku = 'ABC 12*7'").get();
  assert.ok(old);
  await ok(call(db, 'Pemilik', 'save_product', form(old, { cost_price: 45000, retail_price: 60000 })));
  assert.deepEqual([prod(db, old.id).cost_price, prod(db, old.id).retail_price, prod(db, old.id).name, prod(db, old.id).unit], [45000, 60000, old.name, old.unit]);
  for (const [k, v] of [['name', 'Kurma: baru'], ['sku', 'A B'], ['category', 'x|y'], ['unit', 'pcs;;'], ['supplier', '@@']]) assert.equal((await call(db, 'Pemilik', 'save_product', form(old, { [k]: v }))).error, 'INVALID', k);
  // two older products with one barcode: each still takes its price; a barcode typed now may not be another product's
  insert(db, 'pos_products', { id: 90, sku: '6281', name: 'Kurma Medjool lama', category: 'kurma', unit: 'box', cost_price: 0, retail_price: 0, stock: 2, shop_stock: 2, active: true });
  await ok(call(db, 'Pemilik', 'save_product', form(prod(db, 90), { cost_price: 99000 })));
  assert.equal(prod(db, 90).cost_price, 99000);
  assert.equal((await call(db, 'Pemilik', 'save_product', form(prod(db, 2), { sku: '6281' }))).error, 'INVALID');
  // a pack set up wrongly long ago: its price is entered all the same; changing the set-up is still checked against the names
  insert(db, 'pos_products', { id: 91, sku: 'G25', name: 'Garam Himalaya 25 Kg', category: 'bumbu', unit: 'karung', cost_price: 250000, retail_price: 0, stock: 2, shop_stock: 2, active: true });
  insert(db, 'pos_products', { id: 92, sku: 'G1', name: 'Garam Himalaya 1 kg', category: 'bumbu', unit: 'pcs', cost_price: 0, retail_price: 0, stock: 2, shop_stock: 2, active: true, repack_from: 91, repack_qty: 1 });
  await ok(call(db, 'Pemilik', 'save_product', form(prod(db, 92), { cost_price: 12000 })));
  assert.equal(prod(db, 92).cost_price, 12000);
  assert.equal((await call(db, 'Pemilik', 'save_product', form(prod(db, 92), { repack_qty: 2 }))).error, 'SIZE_MISMATCH');
  // the cost menu takes any product, whatever its name
  await ok(call(db, 'Jihan', 'change_price', { product_id: old.id, cost_price: 47000, reason: 'nota lama' }));
  assert.equal(prod(db, old.id).cost_price, 47000);
});

test('a price request — a cost too — is decided by the manager with the numbers; the owner gets the whole copy, the manager reads that it was sent', async () => {
  const db = seed();
  // the accountant's cost
  const q = await ok(call(db, 'Wahyu', 'change_price', { product_id: 1, cost_price: 110000, reason: 'nota baru' }));
  assert.deepEqual([q.applied, q.approver_role, prod(db, 1).cost_price], [false, 'manager', 100000]);
  const asked = notices(db, 'owner').pop();
  assert.equal(asked.summary, 'Permintaan ubah harga oleh Wahyu — Kurma Medjool Box: harga modal Rp 100.000 → Rp 110.000 (stok 50, nilai Rp 5.000.000 → Rp 5.500.000) | alasan: nota baru — menunggu persetujuan manajer');
  assert.equal(asked.ref, 'owner,manager');
  const ap = (await ok(call(db, 'Jihan', 'list_approvals'))).approvals.find((a) => a.request_id === q.request_id);
  assert.equal(ap.can_decide, true); assert.deepEqual(JSON.parse(ap.payload).changes.cost_price, { from: 100000, to: 110000 }, 'she sees what she approves');
  assert.equal((await ok(call(db, 'Jihan', 'bootstrap'))).approvals_pending, 1);
  assert.equal((await call(db, 'Wahyu', 'decide_approval', { request_id: q.request_id, decision: 'approved' })).ok, false, 'never her own');
  const d = await ok(call(db, 'Jihan', 'decide_approval', { request_id: q.request_id, decision: 'approved' }));
  assert.equal(d.owner_told, true); assert.equal(prod(db, 1).cost_price, 110000);
  const o = notices(db, 'owner').pop(), m = notices(db, 'manager').pop();
  assert.equal(o.summary, 'Kurma Medjool Box: harga modal Rp 100.000 → Rp 110.000 (stok 50, nilai Rp 5.000.000 → Rp 5.500.000) | DISETUJUI manajer Jihan, diminta Wahyu | alasan: nota baru');
  assert.deepEqual(JSON.parse(o.detail), { k: 'price', pid: 1, cost: true });
  assert.equal(m.summary, 'Perubahan harga terakhir sudah dikirim ke pemilik — ' + o.summary); assert.equal(m.user, 'Sistem');
  // the cashier's selling price: the manager's too, no longer the accountant's; a refusal is told as well
  const s = await ok(call(db, 'Siti', 'change_price', { product_id: 2, retail_price: 320000, reason: 'harga pasar' }));
  assert.equal(s.approver_role, 'manager');
  assert.equal((await call(db, 'Wahyu', 'decide_approval', { request_id: s.request_id, decision: 'approved' })).error, 'FORBIDDEN');
  await ok(call(db, 'Jihan', 'decide_approval', { request_id: s.request_id, decision: 'rejected', note: 'terlalu mahal' }));
  assert.equal(prod(db, 2).retail_price, 300000);
  assert.equal(notices(db, 'owner').pop().summary, 'Madu Yaman: harga jual Rp 300.000 → Rp 320.000 | DITOLAK, harga tidak berubah — manajer Jihan, diminta Siti | alasan: harga pasar — terlalu mahal');
  // the owner may decide as well: the manager is told
  const w = await ok(call(db, 'Siti', 'change_price', { product_id: 2, wholesale_price: 280000 }));
  await ok(call(db, 'Pemilik', 'decide_approval', { request_id: w.request_id, decision: 'approved' }));
  assert.equal(prod(db, 2).wholesale_price, 280000); assert.match(notices(db, 'manager').pop().summary, /DISETUJUI pemilik, diminta Siti/);
  // a request still waiting for the owner from the version before is hers now
  const old = await ok(call(db, 'Wahyu', 'change_price', { product_id: 2, cost_price: 210000 }));
  db.prepare("UPDATE pos_approvals SET approver_role = 'owner' WHERE request_id = ?").run(old.request_id);
  await ok(call(db, 'Jihan', 'decide_approval', { request_id: old.request_id, decision: 'approved' }));
  assert.equal(prod(db, 2).cost_price, 210000);
});

test('the manager changes a cost herself: at once, kept in the history, the owner told — while the owner hides costs it still waits for him, without a number', async () => {
  const db = seed();
  const r = await ok(call(db, 'Jihan', 'change_price', { product_id: 1, cost_price: 95000, reason: 'salah ketik' }));
  assert.deepEqual([r.applied, r.owner_told, prod(db, 1).cost_price], [true, true, 95000]);
  assert.match(notices(db, 'owner').pop().summary, /harga modal Rp 100\.000 → Rp 95\.000 \(stok 50, nilai Rp 5\.000\.000 → Rp 4\.750\.000\) \| diubah oleh manajer Jihan \| alasan: salah ketik/);
  assert.match(notices(db, 'manager').pop().summary, /^Perubahan harga terakhir sudah dikirim ke pemilik — Kurma Medjool Box/);
  const c = (await ok(call(db, 'Pemilik', 'cost_history', { product_id: 1 }))).changes[0];
  assert.deepEqual([c.from, c.to, c.user, c.note], [100000, 95000, 'Jihan', 'salah ketik']);
  await ok(call(db, 'Pemilik', 'change_price', { product_id: 1, cost_price: 96000 }));
  assert.equal(notices(db, 'owner').length, 1, 'the owner is not told about his own change');
  // costs hidden from her: her notices lose the numbers, her cost change waits for the owner
  setting(db, 60, 'akuntan_sees_cost', 'false');
  const b = await ok(call(db, 'Jihan', 'bootstrap'));
  assert.ok(b.notifications.length); assert.doesNotMatch(JSON.stringify(b.notifications), /100\.000|95\.000|5\.000\.000/); assert.match(b.notifications[0].summary, /harga modal \(rahasia\)/);
  const q = await ok(call(db, 'Jihan', 'change_price', { product_id: 1, cost_price: 90000, reason: 'x' }));
  assert.deepEqual([q.applied, q.approver_role, prod(db, 1).cost_price], [false, 'owner', 96000]);
  assert.deepEqual(JSON.parse(q.approval.payload).changes.cost_price, { from: null, to: null, hidden: true });
  assert.equal((await call(db, 'Jihan', 'decide_approval', { request_id: q.request_id, decision: 'approved' })).ok, false);
});

test('a stock below 0 asks the manager: once per product, again after a week, at once when it happens again — never twice for the same', async () => {
  const db = seed();
  const boot = (u) => ok(call(db, u, 'bootstrap'));
  await boot('Siti'); assert.equal(notices(db, 'manager').length, 0); assert.equal(db.prepare("SELECT COUNT(*) c FROM pos_settings WHERE skey = 'neg_told'").get().c, 0, 'nothing below 0: nothing written');
  db.exec('UPDATE pos_products SET stock = -3, shop_stock = -3 WHERE id = 1');
  await boot('Siti'); await boot('Siti');
  const b = await boot('Jihan');
  assert.equal(notices(db, 'manager').length, 1); assert.equal(notices(db, 'owner').length, 0);
  assert.match(b.notifications[0].summary, /^Stok di bawah 0 — mohon dijelaskan: Kurma Medjool Box \(-3 box\)\./);
  assert.deepEqual(JSON.parse(b.notifications[0].detail), { k: 'minus' });
  assert.equal('neg_told' in b.settings, false);
  // another one: only the new one is asked
  db.exec('UPDATE pos_products SET stock = -1, shop_stock = -1 WHERE id = 2');
  await boot('Pemilik');
  assert.match(notices(db, 'manager')[1].summary, /dijelaskan: Madu Yaman \(-1 jar\)\./);
  // put right, then below 0 again: told again at once
  await ok(call(db, 'Jihan', 'stock_adjust', { product_id: 1, new_stock: 5, reason: 'hitung ulang' })); await boot('Siti');
  db.exec('UPDATE pos_products SET stock = -2, shop_stock = -2 WHERE id = 1');
  await boot('Siti');
  assert.match(notices(db, 'manager')[2].summary, /Kurma Medjool Box \(-2 box\)/);
  // still below 0 a week later: asked again
  const told = JSON.parse(db.prepare("SELECT svalue FROM pos_settings WHERE skey = 'neg_told'").get().svalue);
  told[2] = new Date(Date.now() + 7 * 3600000 - 7 * 86400000).toISOString().slice(0, 10);
  db.prepare("UPDATE pos_settings SET svalue = ? WHERE skey = 'neg_told'").run(JSON.stringify(told));
  await boot('Siti'); await boot('Siti');
  assert.equal(notices(db, 'manager').length, 4); assert.match(notices(db, 'manager')[3].summary, /dijelaskan: Madu Yaman/);
  // an inactive product is not asked about
  db.exec('UPDATE pos_products SET active = 0'); await boot('Siti');
  assert.equal(notices(db, 'manager').length, 4);
});

test('a day of new prices does not push the other notices out: 40 price changes beside the others; the manager keeps only the last "sent to the owner"', async () => {
  const db = seed();
  const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10), at = (i) => new Date(Date.now() - 3600000 + i * 1000).toISOString();
  insert(db, 'pos_activity', { id: 1, act_id: 'ACOLD', at: at(0), act_date: day, user: 'Siti', role: 'kasir', kind: 'notifikasi', summary: 'Kas ditutup dengan selisih', ref: 'owner,manager', level: 'warn' });
  for (let i = 0; i < 60; i++) {
    insert(db, 'pos_activity', { id: 10 + 2 * i, act_id: 'ACO' + i, at: at(1 + i), act_date: day, user: 'Jihan', role: 'manager', kind: 'notifikasi', summary: 'harga ' + i, ref: 'owner', level: 'warn', detail: '{"k":"price","pid":1,"cost":true}' });
    insert(db, 'pos_activity', { id: 11 + 2 * i, act_id: 'ACM' + i, at: at(1 + i), act_date: day, user: 'Sistem', role: 'system', kind: 'notifikasi', summary: 'terakhir ' + i, ref: 'manager', level: 'info', detail: '{"k":"price","pid":1,"cost":true}' });
  }
  const o = (await ok(call(db, 'Pemilik', 'bootstrap'))).notifications, m = (await ok(call(db, 'Jihan', 'bootstrap'))).notifications;
  assert.equal(o.length, 41); assert.equal(o[0].summary, 'harga 59'); assert.equal(o[40].act_id, 'ACOLD');
  assert.deepEqual(m.map((a) => a.summary), ['terakhir 59', 'Kas ditutup dengan selisih']);
});
