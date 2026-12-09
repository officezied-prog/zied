// v84 security (owner 2026-12-09: «وانطلق في الحماية الآن»): the device pass. Anyone who knows the store key could lock any account
// with 5 wrong PINs (up to 24 h, the right PIN refused too) — the shop stopped. Now a phone that signed in with the account's own PIN
// gets a pass (`dev_trust`); wrong PINs from phones without it are counted and locked apart, and that lock never refuses the phone
// that has the pass. The person's own typos (with the pass) lock the account as before. A new PIN ends every pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newDb, d1Mock, insert } from './shim.js';
import worker from '../src/index.js';

const KEY = 'KHAIR-TEST-0000';
const h = (u, p) => crypto.createHash('sha256').update(KEY + ':' + u.toLowerCase() + ':' + p).digest('hex');
const MASTER = crypto.createHash('sha256').update(KEY + ':__master__:87654321').digest('hex');

function seed() {
  const db = newDb();
  insert(db, 'pos_users', { id: 1, name: 'Pemilik', role: 'owner', pin_hash: h('Pemilik', '1234'), master_hash: MASTER, active: true });
  insert(db, 'pos_users', { id: 2, name: 'Siti', role: 'kasir', pin_hash: h('Siti', '1111'), active: true });
  insert(db, 'pos_users', { id: 3, name: 'Jihan', role: 'manager', pin_hash: h('Jihan', '2222'), active: true });
  insert(db, 'pos_products', { id: 1, sku: '111', name: 'Kurma Ajwa 1kg', unit: 'kg', cost_price: 150000, retail_price: 185000, stock: 20, shop_stock: 20, active: true });
  return db;
}
const env = (db) => ({ DB: d1Mock(db), STORE_KEY: KEY });
async function post(e, route, body) {
  const r = await worker.fetch(new Request('https://w.test/webhook/' + route, { method: 'POST', body: JSON.stringify(body) }), e);
  return r.json();
}
const as = (user, pin, action, extra = {}) => Object.assign({ action, key: KEY, user, pin_hash: pin.length === 64 ? pin : h(user, pin), data: {} }, extra);
const cols = (db, name) => ({ ...db.prepare('SELECT fail_count, locked_until, ext_fail, ext_locked_until FROM pos_users WHERE name = ?').get(name) });

test('a database from before v84 (no stranger columns yet): the gate adds them itself on the first wrong PIN', async () => {
  const db = seed(), e = env(db);
  for (const c of ['ext_fail', 'ext_locked_until']) db.exec(`ALTER TABLE pos_users DROP COLUMN ${c}`); // (first test of the file: nothing cached yet)
  assert.ok(!db.prepare('PRAGMA table_info(pos_users)').all().some((c) => c.name === 'ext_fail'));
  const r = await post(e, 'khair-field', as('Siti', '0000', 'field_bootstrap'));
  assert.equal(r.error, 'BAD_PIN');
  assert.equal(cols(db, 'Siti').ext_fail, 1);
});

test('a phone that signs in with its own PIN gets its pass once; the master code never gives one; the secret never leaves the server', async () => {
  const db = seed(), e = env(db);
  const r1 = await post(e, 'khair-pos', as('Siti', '1111', 'bootstrap'));
  assert.equal(r1.ok, true, JSON.stringify(r1).slice(0, 200));
  assert.match(r1.dev_trust, /^[A-Za-z0-9_-]{43}$/);
  const r2 = await post(e, 'khair-pos', as('Siti', '1111', 'bootstrap', { dev_trust: r1.dev_trust }));
  assert.equal(r2.ok, true); assert.equal(r2.dev_trust, undefined, 'a phone that has it is not sent it again');
  // every endpoint hands it out (the sales / chat / attendance screens too)
  const c = await post(e, 'khair-chat', as('Siti', '1111', 'chat_bootstrap'));
  assert.equal(c.dev_trust, r1.dev_trust);
  // the owner's master code opens the account but gives no pass
  const m = await post(e, 'khair-pos', as('Jihan', MASTER, 'login'));
  assert.equal(m.ok, true); assert.equal(m.dev_trust, undefined);
  // two accounts, two passes; the secret is server-only
  const j = await post(e, 'khair-pos', as('Jihan', '2222', 'login'));
  assert.ok(j.dev_trust && j.dev_trust !== r1.dev_trust);
  const secret = db.prepare("SELECT v FROM pos_secret WHERE k = 'dev_trust'").get().v;
  assert.match(secret, /^[a-f0-9]{64}$/);
  for (const r of [r1, r2, c, m, j]) assert.ok(!JSON.stringify(r).includes(secret));
});

test('a stranger locks only the phones without the pass: the owner\'s own phone still opens with the right PIN, on every endpoint', async () => {
  const db = seed(), e = env(db);
  const pass = (await post(e, 'khair-pos', as('Pemilik', '1234', 'login'))).dev_trust;
  assert.ok(pass);
  // someone who knows the store key tries 5 PINs from his own phone
  let last;
  for (let i = 0; i < 5; i++) last = await post(e, 'khair-pos', as('Pemilik', String(1000 + i), 'login'));
  assert.equal(last.error, 'LOCKED');
  const c = cols(db, 'Pemilik');
  assert.equal(c.ext_fail, 5); assert.ok(Date.parse(c.ext_locked_until) > Date.now());
  assert.equal(c.fail_count || 0, 0); assert.equal(c.locked_until || '', '', 'the account itself is not locked');
  const act = db.prepare("SELECT summary FROM pos_activity WHERE kind = 'keamanan'").get();
  assert.match(act.summary, /perangkat yang belum pernah masuk .* HP yang sudah pernah masuk ke akun ini tetap bisa masuk/);
  // his phone (no pass) is refused even with the right PIN; a made-up pass or another account's pass does not help
  assert.equal((await post(e, 'khair-pos', as('Pemilik', '1234', 'bootstrap'))).error, 'LOCKED');
  assert.equal((await post(e, 'khair-pos', as('Pemilik', '1234', 'bootstrap', { dev_trust: 'x'.repeat(43) }))).error, 'LOCKED');
  const other = (await post(e, 'khair-pos', as('Siti', '1111', 'login'))).dev_trust;
  assert.equal((await post(e, 'khair-pos', as('Pemilik', '1234', 'bootstrap', { dev_trust: other }))).error, 'LOCKED');
  // the owner's own phone works: POS, chat, attendance, cold storage — the handlers do not refuse it either
  const b = await post(e, 'khair-pos', as('Pemilik', '1234', 'bootstrap', { dev_trust: pass }));
  assert.equal(b.ok, true, JSON.stringify(b).slice(0, 200));
  for (const [route, action] of [['khair-chat', 'chat_bootstrap'], ['khair-att', 'att_bootstrap'], ['khair-cold', 'bootstrap']]) {
    const r = await post(e, route, as('Pemilik', '1234', action, { dev_trust: pass }));
    assert.notEqual(r.error, 'LOCKED', route); assert.notEqual(r.error, 'BAD_PIN', route);
  }
  // … and the stranger stays locked (the right PIN on the owner's phone does not clear his lock)
  assert.ok(Date.parse(cols(db, 'Pemilik').ext_locked_until) > Date.now());
  assert.equal((await post(e, 'khair-pos', as('Pemilik', '1234', 'bootstrap'))).error, 'LOCKED');
});

test('the person\'s own typos (phone with the pass) lock the account as before — for every phone', async () => {
  const db = seed(), e = env(db);
  const pass = (await post(e, 'khair-pos', as('Siti', '1111', 'login'))).dev_trust;
  let r;
  for (let i = 0; i < 4; i++) r = await post(e, 'khair-pos', as('Siti', '0000', 'login', { dev_trust: pass }));
  assert.equal(r.error, 'BAD_PIN');
  assert.equal(cols(db, 'Siti').fail_count, 4); assert.equal(cols(db, 'Siti').ext_fail || 0, 0);
  r = await post(e, 'khair-pos', as('Siti', '0000', 'login', { dev_trust: pass }));
  assert.equal(r.error, 'LOCKED');
  assert.equal((await post(e, 'khair-pos', as('Siti', '1111', 'login', { dev_trust: pass }))).error, 'LOCKED', 'the account itself is locked');
});

test('a stranger\'s streak ends with a right PIN; a new PIN ends every old pass', async () => {
  const db = seed(), e = env(db);
  const old = (await post(e, 'khair-pos', as('Jihan', '2222', 'login'))).dev_trust;
  for (let i = 0; i < 3; i++) await post(e, 'khair-pos', as('Jihan', '0000', 'login'));
  assert.equal(cols(db, 'Jihan').ext_fail, 3);
  assert.equal((await post(e, 'khair-pos', as('Jihan', '2222', 'login'))).ok, true);
  assert.equal(cols(db, 'Jihan').ext_fail, 0);
  // she changes her PIN: the old pass no longer opens a stranger's lock; the next request brings the new pass
  const ch = await post(e, 'khair-pos', as('Jihan', '2222', 'change_pin', { data: { new_pin_hash: h('Jihan', '5678') }, dev_trust: old }));
  assert.equal(ch.ok, true, JSON.stringify(ch)); assert.equal(ch.dev_trust, undefined);
  const nw = (await post(e, 'khair-pos', as('Jihan', '5678', 'bootstrap', { dev_trust: old }))).dev_trust;
  assert.ok(nw && nw !== old);
  for (let i = 0; i < 5; i++) await post(e, 'khair-pos', as('Jihan', '0000', 'login'));
  assert.equal((await post(e, 'khair-pos', as('Jihan', '5678', 'bootstrap', { dev_trust: old }))).error, 'LOCKED');
  assert.equal((await post(e, 'khair-pos', as('Jihan', '5678', 'bootstrap', { dev_trust: nw }))).ok, true);
});

test('a request larger than any app sends is refused before it is read (413), nothing counted', async () => {
  const db = seed(), e = env(db);
  const big = JSON.stringify(as('Siti', '0000', 'scan_expense', { data: { image: 'A'.repeat(13 * 1024 * 1024) } }));
  const r = await worker.fetch(new Request('https://w.test/webhook/khair-pos-photo', { method: 'POST', body: big }), e);
  assert.equal(r.status, 413);
  assert.equal((await r.json()).error, 'INVALID');
  assert.equal(cols(db, 'Siti').fail_count || 0, 0, 'the wrong PIN inside was never looked at');
});
