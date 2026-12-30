const STORE_KEY = '__STORE_KEY__';
const req = $('Parse Request').first().json;
const data = req.data && typeof req.data === 'object' ? req.data : {};
// Everything the apps send is plain text, never code: control characters and < > are removed, keys that reach
// JavaScript internals (__proto__, constructor, prototype) are dropped and every string is cut at 4000 characters.
// Each action then checks its own fields (names, numbers, dates, phone, e-mail, document numbers).
// v19 anti-tamper: before cleaning, the raw fields are scanned for a clear code attempt (a run of 3+ code symbols
// such as < > { } [ ] ; $ = | \ `, or a known code token). If found, the account is locked and only the owner opens it.
function scanCodeAttempt(o) {
  var hit = '', RUN = /[<>{}\[\];`$\\|=]{3,}/, TOK = /<\s*\/?\s*script\b|<\/[a-z]|javascript:|\$\{|=>|\beval\s*\(|\bfunction\s*\(|\b(?:document|window|globalThis|self)\s*\.\s*[a-z_$]|\brequire\s*\(|\bimport\s*\(/i;
  (function walk(v, d) {
    if (hit || d > 6 || !v) return;
    if (typeof v === 'string') { if (RUN.test(v) || TOK.test(v)) hit = v.slice(0, 60); }
    else if (typeof v === 'object') { Object.keys(v).forEach(function (k) { if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') walk(v[k], d + 1); }); }
  })(o, 0);
  return hit;
}
// v36 (owner 2026-10-11: «صور من يحاول كتابة الكود هذا ضروري جدا»): report_tamper may carry ONE small front-camera JPEG of
// whoever typed the code. It is taken out before the code scan and the cleaning (a picture is not text, and it is longer
// than the 4000-character cut); only a plain JPEG data URL of at most 400,000 characters is kept.
var __shotPhoto = '';
if (req.action === 'report_tamper' && typeof data.photo === 'string') {
  if (data.photo.length <= 400000 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/]+={0,2}$/.test(data.photo)) __shotPhoto = data.photo;
  delete data.photo;
}
var __codeHit = scanCodeAttempt(data);
(function cleanInput(o, depth) {
  if (!o || typeof o !== 'object' || depth > 6) return;
  Object.keys(o).forEach(function (k) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') { delete o[k]; return; }
    const v = o[k];
    if (typeof v === 'string') o[k] = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').slice(0, 4000);
    else if (v && typeof v === 'object') cleanInput(v, depth + 1);
  });
})(data, 0);
const ops = { sales: [], sale_items: [], payments: [], purchases: [], products: [], customers: [], users: [], settings: [], approvals: [], expenses: [], shifts: [], devices: [], repacks: [], activity: [], bank_lines: [], returns: [], tamper_shots: [], cost_log: [], guard: [] };
// v38: ops.guard = race guards the Worker runs around the writes (worker/src/core.js): 'decide' claims a pending approval
// (only one of two simultaneous decisions writes), 'repack_lock' keeps one pending repack request per bulk product.

function rows(name) {
  try {
    return $(name).all().map(function (i) { return i.json; }).filter(function (r) { return r && r.id !== undefined && r.id !== null; });
  } catch (e) { return []; }
}
// Stock lives in two places: the warehouse (gudang) and the shop shelf (toko). stock = total, shop_stock = on the shelf,
// warehouse = stock - shop_stock. Goods-in, repacking, corrections and counts change the warehouse; only sales, voids and
// move_stock change the shelf. A product without shop_stock yet (before v16) counts all its stock as on the shelf.
var shopSet = {};
function shopOf(p) { return p.shop_stock === undefined || p.shop_stock === null || p.shop_stock === '' ? num(p.stock) : num(p.shop_stock); }
function normShop() {
  ops.products.forEach(function (r) {
    const orig = r._id !== -1 ? productById[String(r._id)] : null;
    const st = num(r.stock);
    let sh = shopSet[String(r._id)] !== undefined ? shopSet[String(r._id)] : (orig ? shopOf(orig) : st);
    if (sh > st) sh = st;
    if (sh < 0 && st >= 0) sh = 0;
    r.shop_stock = Math.round(sh * 1000) / 1000;
  });
}
// v86 (owner 2026-12-30: «the system should also keep a record of previous cost prices and any changes made, including the date of the
// update»): every change of a product's cost, whatever caused it (typed by hand, goods-in's average, a repack, an import, a corrected
// note), is written to pos_cost_log beside the product itself — here, where every product write passes, so none can be forgotten.
// costWhy (optional, set by a handler): { source, ref, note }.
var costWhy = null;
const COST_SOURCE = { save_product: 'ubah', change_price: 'ubah', save_purchase: 'masuk', import_products: 'impor', request_repack: 'kemas', repack: 'kemas', repack_start: 'kemas', repack_finish: 'kemas' };
function logCosts() {
  const now = {};
  ops.products.forEach(function (r) { if (r._id !== -1 && r.cost_price !== undefined) now[String(r._id)] = r; });
  if (!Object.keys(now).length) return;
  const w = costWhy || {};
  products.forEach(function (p) { // `products` = as they were read
    const r = now[String(p.id)];
    if (!r || money(r.cost_price) === money(p.cost_price)) return;
    ops.cost_log.push(forWrite({ at: new Date().toISOString(), log_date: jkDate(), product_id: p.id, name: str(r.name || p.name), from_cost: money(p.cost_price), to_cost: money(r.cost_price),
      stock: num(r.stock), source: w.source || COST_SOURCE[req.action] || 'koreksi', ref: str(w.ref).slice(0, 60), note: str(w.note).slice(0, 200), user: me.name, role: role }, -1));
  });
}
function done(resp) { normShop(); logCosts(); return [{ json: { response: resp, ops: ops, action: req.action } }]; }
function fail(code, msg) { Object.keys(ops).forEach(function (k) { ops[k] = []; }); return done({ ok: false, error: code, message: msg || code }); }
function num(v) { const x = Number(v); return isFinite(x) ? x : 0; }
function money(v) { return Math.round(num(v)); }
function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }
function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
function isHash(s) { return typeof s === 'string' && /^[a-f0-9]{64}$/.test(s); }
function clean(r) {
  const o = {};
  Object.keys(r).forEach(function (k) { if (k !== 'createdAt' && k !== 'updatedAt') o[k] = r[k]; });
  return o;
}
function forWrite(r, id) {
  const o = clean(r);
  delete o.id;
  o._id = id === undefined || id === null ? -1 : id;
  return o;
}
const COST_FIELDS = ['cost_price', 'total_cost', 'profit', 'line_profit'];
// The accountant AND the manager see purchase prices only when the owner allows it (settings.akuntan_sees_cost); profit stays owner-only.
function strip(r, role) {
  const o = clean(r);
  if ((role === 'akuntan' || role === 'manager') && readSettings().akuntan_sees_cost === true) { delete o.profit; delete o.line_profit; return o; }
  if (role !== 'owner') COST_FIELDS.forEach(function (f) { delete o[f]; });
  return o;
}
// Purchase prices (never profit) reach the owner always, and the accountant / manager when the owner allows it (akuntan_sees_cost).
function costOk() { return role === 'owner' || ((role === 'akuntan' || role === 'manager') && readSettings().akuntan_sees_cost === true); }
// v59 (owner 2026-10-17: «لا يظهر الإجمالي و يكتب مخفي لماذا اصلح هذا»): the amounts of a goods-in note — the supplier's invoice, which
// the manager types in — reach the manager and the accountant too; the products' average cost, margins and profit stay with costOk().
function noteTotalOk() { return costOk() || role === 'manager' || role === 'akuntan'; }
function jkDate() { return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10); }
function rand(n) {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

if (req.key !== STORE_KEY) return fail('BAD_KEY', 'Kunci toko salah');

const users = rows('Get Users');
const activeUsers = users.filter(function (u) { return u.active !== false; });
// v19 tamper lock: names locked after a code attempt are kept in the setting "locked_accounts" (no schema change).
function lockedRow() { return rows('Get Settings').find(function (r) { return r.skey === 'locked_accounts'; }) || null; }
var LOCKED = (function () { var r = lockedRow(); var a = []; try { a = JSON.parse(r ? r.svalue : '[]'); } catch (e) { a = []; } return Array.isArray(a) ? a.map(function (x) { return String(x).toLowerCase(); }) : []; })();
function isLocked(name) { return LOCKED.indexOf(String(name).trim().toLowerCase()) >= 0; }
function writeLocked(arr) { var r = lockedRow(); var u = []; arr.forEach(function (x) { x = String(x).trim().toLowerCase(); if (x && u.indexOf(x) < 0) u.push(x); }); ops.settings.push({ _id: r ? r.id : -1, skey: 'locked_accounts', svalue: JSON.stringify(u.slice(0, 200)) }); }

if (req.action === 'users') {
  return done({ ok: true, users: activeUsers.map(function (u) { return { name: u.name, role: u.role }; }) });
}
if (req.action === 'setup') {
  if (users.length > 0) return fail('FORBIDDEN', 'Pemilik sudah dibuat');
  const ownerName = str(data.owner_name);
  if (!ownerName || !isHash(data.pin_hash)) return fail('INVALID', 'Nama dan PIN wajib');
  ops.users.push({ _id: -1, name: ownerName, role: 'owner', pin_hash: data.pin_hash, active: true });
  return done({ ok: true, user: { name: ownerName, role: 'owner' } });
}
if (users.length === 0) return fail('NO_USERS', 'Belum ada pengguna');
const me = activeUsers.find(function (u) { return str(u.name).toLowerCase() === str(req.user).toLowerCase(); });
if (!me) return fail('BAD_PIN', 'Nama atau PIN salah');
// Wrong PIN 5 times in a row → that account is locked for 15 minutes. v71: longer each time — 10 → 1 hour, 15 → 6 hours, 20 and
// more → 24 hours (each further 5 wrong locks again); a right PIN resets the count. Same tiers as worker/src/authgate.js, which
// counts the wrong PINs of every app (the Worker refuses there first; this stays for the n8n reference / harness).
function wibTime(iso) { return new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(11, 16) + ' WIB'; }
if (Date.parse(me.locked_until) > Date.now()) return done({ ok: false, error: 'LOCKED', locked_until: str(me.locked_until), message: 'Terlalu banyak PIN salah. Coba lagi jam ' + wibTime(me.locked_until) });
// Owner master code: sha256(KEY:'__master__':code) opens every account; every login with it is logged.
const masterOwner = isHash(req.pin_hash) && me.pin_hash !== req.pin_hash ? activeUsers.find(function (u) { return u.role === 'owner' && isHash(u.master_hash) && u.master_hash === req.pin_hash; }) || null : null;
const viaMaster = !!masterOwner;
if (me.pin_hash !== req.pin_hash && !viaMaster) {
  const fc = num(me.fail_count) + 1;
  const lockMin = fc >= 5 && fc % 5 === 0 ? (fc >= 20 ? 1440 : fc >= 15 ? 360 : fc >= 10 ? 60 : 15) : 0;
  const until = lockMin ? new Date(Date.now() + lockMin * 60000).toISOString() : '';
  ops.users.push(forWrite(Object.assign({}, me, { fail_count: fc, locked_until: until }), me.id));
  return done(until ? { ok: false, error: 'LOCKED', locked_until: until, message: 'Terlalu banyak PIN salah. Coba lagi jam ' + wibTime(until) }
    : { ok: false, error: 'BAD_PIN', message: 'Nama atau PIN salah' + (5 - fc % 5 <= 2 ? ' (' + (5 - fc % 5) + ' kali lagi, lalu akun dikunci)' : '') });
}
if ((num(me.fail_count) > 0 || str(me.locked_until)) && ['change_pin', 'set_master', 'save_user'].indexOf(req.action) < 0) {
  ops.users.push(forWrite(Object.assign({}, me, { fail_count: 0, locked_until: '' }), me.id));
}
if (me.must_change === true && !viaMaster && ['login', 'change_pin', 'users', 'device_ping'].indexOf(req.action) < 0) {
  return fail('PIN_CHANGE_REQUIRED', 'Buat PIN baru dulu sebelum memakai aplikasi');
}
const role = me.role === 'owner' ? 'owner' : (me.role === 'manager' ? 'manager' : (me.role === 'sales' ? 'sales' : (me.role === 'akuntan' ? 'akuntan' : 'kasir')));
// v17 accountant: reads goods in/out, invoices, payments, returns, ledgers and reports; never sells or changes anything.
// v22: the accountant may ADD a new product (e.g. a new item on a goods-in note); the save_product handler limits them to creating, never editing.
// v29 (owner 2026-10-10): the accountant also shares the "manager or accountant" approvals (goods-in mismatch,
// void today's invoice, price change) — list_approvals + decide_approval, limited to approver_role 'mgr_akuntan'
// by canDecide — and may register a member (save_customer); the cashier may no longer create members.
// v63 (owner 2026-10-20: «المدير و المحاسب»): and confirm the packs a repack really made (repack_finish), like the manager.
// v65 (owner 2026-10-20: «المدير و المحاسب يصادق عليها»): and confirm a goods-in note with how it was paid (confirm_purchase).
const AKUNTAN_READ = ['confirm_purchase', 'repack_finish', 'login', 'bootstrap', 'device_ping', 'change_pin', 'report_tamper', 'get_sales', 'list_purchases', 'get_sale', 'list_returns', 'daily_report', 'party_ledger', 'bank_recon', 'check_approval', 'list_corrections', 'list_approvals', 'decide_approval', 'save_customer', 'save_product', 'list_invoice_changes', 'cancel_repack', 'save_supplier', 'set_transfer_bank', 'finance_position', 'audit_mark', 'report_error', 'stock_report', 'cost_history', 'change_price']; // v86: + the inventory report, the cost history, and ASKING for a cost change (the owner approves it); v81: + an app fault report; v67: + the Keuangan screen (read only); v79: + the Audit harian he sent
if (role === 'akuntan' && AKUNTAN_READ.indexOf(req.action) < 0) return fail('FORBIDDEN', 'Akun akuntan hanya untuk melihat laporan');
// v36: report_tamper too — the field app reports a code attempt here (it was refused before, so the rep's account was never locked).
// v71 security: no POS bootstrap for a rep either (it carried every customer's phone, address and debt; the field app has its own).
if (role === 'sales' && ['login', 'device_ping', 'change_pin', 'report_tamper'].indexOf(req.action) < 0) return fail('FORBIDDEN', 'Akun sales memakai aplikasi Khair Sales');
const isApprover = role === 'owner' || role === 'manager';
const canAudit = isApprover || role === 'akuntan';
// v19 anti-tamper: a clear code attempt locks a non-owner account (only the owner opens it); the owner is warned, not locked.
var TAMPER_OK = ['login', 'users', 'device_ping', 'change_pin', 'clear_tamper', 'report_tamper'];
if (__codeHit && role !== 'owner') {
  if (!isLocked(me.name)) writeLocked(LOCKED.concat([me.name]));
  logAct('tamper', 'Percobaan menulis kode — akun dikunci: "' + __codeHit + '" (aksi ' + req.action + ')', me.name, 0, 'danger');
  return done({ ok: false, error: 'TAMPER', locked: true, message: 'Input tidak sah. Akun dikunci, hanya pemilik yang membuka.' });
}
if (__codeHit && role === 'owner') {
  logAct('tamper', 'Input ditolak (karakter kode): "' + __codeHit + '" (aksi ' + req.action + ')', me.name, 0, 'warn');
  return done({ ok: false, error: 'INVALID', message: 'Input tidak sah (karakter kode tidak diperbolehkan)' });
}
if (role !== 'owner' && isLocked(me.name) && TAMPER_OK.indexOf(req.action) < 0) {
  return done({ ok: false, error: 'TAMPER_LOCKED', locked: true, message: 'Akun dikunci setelah percobaan tidak sah. Hanya pemilik yang membuka.' });
}
function findApprover(name, hash) {
  const u = activeUsers.find(function (x) { return str(x.name).toLowerCase() === str(name).toLowerCase(); });
  if (!u || u.pin_hash !== hash || (u.role !== 'owner' && u.role !== 'manager')) return null;
  return u;
}
const openShifts = rows('Get Open Shifts').filter(function (x) { return x.status === 'open'; });
function shiftOf(name) { return openShifts.find(function (x) { return str(x.cashier).toLowerCase() === str(name).toLowerCase(); }) || null; }
const myShift = shiftOf(me.name);
// v71 security: a notice's cost prices and margins ("cost_price 150000→160000", "laba 12% → 8% (Rp … → Rp …)") only for those
// who may see costs — like approvalOut (a manager saw them in her notices while the same approval hid them).
// v83 (owner 2026-12-09: «انزع نسبة الربح. لا أريد أن يرى نسبة الربح المدير والمحاسب»): the margin part is the owner's alone, even for
// those who see costs.
const COST_TEXT = /harga modal Rp [\d.]+ → Rp [\d.]+( \(stok -?[\d.]+, nilai Rp [\d.]+ → Rp [\d.]+\))?/g; // v87: as priceText writes it
function noticeOut(o) {
  if (!costOk()) o.summary = str(o.summary).replace(/cost_price -?\d+→-?\d+/g, 'cost_price (rahasia)').replace(COST_TEXT, 'harga modal (rahasia)');
  if (role !== 'owner') o.summary = str(o.summary).replace(/ ?\| ?laba -?[\d.,]+% → -?[\d.,]+%( \(Rp -?\d+ → Rp -?\d+\))?/g, '');
  return o;
}
function shiftOut(x) {
  if (!x) return null;
  const o = clean(x);
  if (role === 'kasir' && o.status === 'open') { ['cash_sales', 'cash_payments', 'sales_total', 'expected_cash'].forEach(function (f) { delete o[f]; }); }
  return o;
}
function addMove(x, type, amount, note, cid) {
  let mv = [];
  try { mv = JSON.parse(x.moves || '[]'); } catch (e) { mv = []; }
  const m = { t: new Date().toISOString(), type: type, amount: amount, note: note, by: me.name };
  if (cid) m.cid = cid; // v81: the form's id (a resend is recorded once)
  mv.push(m);
  x.moves = JSON.stringify(mv); // v72 (owner 2026-10-22: «كل السجل لا يمحى»): every move is kept (it kept only the last 100)
}
/** A goods-in row as this account may read it: unit costs by strip(); the note's total for the owner / manager / accountant
 *  (noteTotalOk); a cashier sees another cashier's cash-on-delivery payment without its amount (v68). */
function rangePurchaseOut(r) { const o = strip(r, role); if (!noteTotalOk()) { delete o.total; const dp = drawerPayOf([o]); if (dp && dp.purpose === 'barang' && str(dp.by).toLowerCase() !== me.name.toLowerCase()) { delete dp.amount; o.drawer_pay = JSON.stringify(dp); } } return o; }
// v36: profit_loss (the monthly profit & loss statement) needs purchase costs → owner only.
// v40 (owner 2026-10-12: «المدير هو من يقوم بالتغيير ويصل مجرد إعلام فقط للمالك»): stock_adjust is the owner's AND the manager's
// (checked in the action); the owner is told of every change the manager makes.
const OWNER_ONLY = ['void_sale', 'import_products', 'save_settings', 'list_devices', 'list_activity', 'profit_loss'];
// v18 (owner's decision 07 Oct): save_user is the owner's, or a manager's for staff accounts only (checked in the action)
const STAFF_ROLES = ['kasir', 'sales', 'akuntan'];
// v19 (owner's decision): the manager creates/manages only cashier and sales accounts — never an accountant (akuntan) or a manager/owner.
const MGR_ROLES = ['kasir', 'sales'];
if (OWNER_ONLY.indexOf(req.action) >= 0 && role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik');

const products = rows('Get Products');
const customers = rows('Get Customers');
const productById = {};
products.forEach(function (p) { productById[String(p.id)] = p; });
const customerById = {};
customers.forEach(function (c) { customerById[String(c.id)] = c; });

const DEFAULT_SETTINGS = {
  store_name: 'Khair Mart',
  address: 'Jl. Raya Condet No.4, Balekambang, Kramat Jati, Jakarta Timur',
  phone: '0811-9008-0090 / 0858-1045-4694',
  receipt_footer: 'Terima kasih 🙏 Produk halal & asli. Grosir & eceran.',
  paper: '58',
  survey_questions: [
    'Apakah ini pertama kali belanja di Khair Mart?',
    'Tahu Khair Mart dari mana?',
    'Apa yang paling Kakak suka di toko kami?',
    'Ada barang yang Kakak cari tapi tidak ada?',
    'Boleh kami kabari promo lewat WhatsApp?'
  ],
  exit_photo_min_total: 1000000,
  exit_photo_min_qty: 20,
  require_purchase_photo: true,
  require_shift: true,
  wa_shop_number: '',
  wa_manager_number: '',
  wa_owner_number: '',
  report_time: '21:00',
  max_discount_pct: 3,
  receipt_send_fee: 500,
  sell_from_shop_only: true,
  return_owner_min_value: 2000000,
  return_owner_min_qty: 0,
  return_fee_pct: 0,
  require_return_photo: true,
  require_carrier: true,
  limit_agreements: [],
  member_enabled: true,
  member_tiers: [{ from: 2, pct: 2 }, { from: 5, pct: 3 }, { from: 10, pct: 5 }],
  survey_voice: true,
  store_lat: 0,
  store_lng: 0,
  require_device_location: false,
  bank_accounts: [],
  invoice_due_days: 14,
  // v82 (owner 2026-12-08: «الثمن الأول تكلفة الشراء يمكن أن يراها المحاسب والمدير»): the manager and the accountant see the purchase
  // price by default (profit stays the owner's); the owner can still switch it off in Pengaturan
  akuntan_sees_cost: true,
  // v50: the packaging materials list (name + price per piece) the manager keeps; a pack's materials are chosen from it
  repack_materials: [],
  // v56 (owner 2026-10-15: «الموردون يمكن للمحاسب والمدير إضافة المورد جديد مع الاسم اسم الشركة اسم المكان المهنة المواد التي يقدمها»): the
  // supplier directory [{n, co, pl, tr, gd, ph, nt, by, at, ub, ua}] kept by the accountant and the manager (save_supplier)
  supplier_dir: [],
  // v37 (owner 2026-10-12: «الكميات التي يتم جردها آخر كل شهرين»): a FULL stock count every N days (owner or manager sets 7–180).
  opname_every_days: 60
};
const settingRows = rows('Get Settings');
const approvalRows = rows('Get Approvals');
function approvalById(id) { return approvalRows.find(function (a) { return a.request_id === id; }) || null; }
// Who may decide an approval: the owner decides anything; a manager decides everything except
// owner-only ones; the accountant decides only the shared "manager or accountant" ones (mgr_akuntan).
// v36 (owner 2026-10-11: "إصلاح فاتورة قديمة لا يتم إلا بموافقتي الشخصية"): voiding a sale from an EARLIER Jakarta day
// is the owner's alone. A request raised for today's sale that is still pending after midnight becomes the owner's too.
function voidSaleDate(a) {
  let pl = {};
  try { pl = JSON.parse(a.payload || '{}') || {}; } catch (e) { pl = {}; }
  if (isDate(pl.sale_date)) return pl.sale_date;
  const m = /\((\d{4}-\d{2}-\d{2}),/.exec(str(a.summary)); // older requests: "Batalkan faktur X (YYYY-MM-DD, kasir …)"
  return m ? m[1] : '';
}
function isOldVoid(a) {
  if (!a || a.kind !== 'void') return false;
  const d = voidSaleDate(a);
  return !d || d < jkDate();
}
// v36: a void is never decided by the person who asked for it (the other of manager / accountant, or the owner, decides).
function isOwnVoid(a) { return !!a && a.kind === 'void' && str(a.cashier).toLowerCase() === str(me.name).toLowerCase(); }
function canDecide(a) {
  if (role === 'owner') return true;
  if (a.kind === 'price') return role === 'manager' && (costOk() || !/"cost_price"/.test(str(a.payload))); // v87: every price request is the manager's (a cost only while she sees costs)
  if (a.approver_role === 'owner') return false;
  if (isOldVoid(a)) return false;
  if (isOwnVoid(a)) return false;
  if (a.approver_role === 'mgr_akuntan') return role === 'manager' || role === 'akuntan';
  return role === 'manager';
}
function qtyOnly(c) { const x = Object.assign({}, c); ['cost_price', 'from_total', 'to_total', 'd_total'].forEach(function (f) { delete x[f]; }); return x; }
function approvalOut(a) {
  const o = clean(a);
  if (role !== 'owner' && o.payload) {
    try {
      const pl = JSON.parse(o.payload);
      if (pl.changes && pl.changes.cost_price && !costOk()) { pl.changes.cost_price = { from: null, to: null, hidden: true }; } // v87: whoever sees costs decides with the numbers
      o.payload = JSON.stringify(pl);
    } catch (e) { o.payload = ''; }
    if (!costOk()) o.summary = str(o.summary).replace(/cost_price -?\d+→-?\d+/g, 'cost_price (rahasia)');
  }
  if (role !== 'owner' && a.kind === 'purchase_fix') {
    // Goods-in corrections: quantities only for kasir / manager (purchase prices stay with the owner).
    try {
      const pl = JSON.parse(a.payload || '{}');
      if (Array.isArray(pl.changes)) pl.changes = pl.changes.map(qtyOnly);
      o.payload = JSON.stringify(pl);
    } catch (e) { o.payload = ''; }
    o.summary = str(o.summary).replace(/ \(Rp -?\d+→-?\d+\)/g, '');
    o.total = 0;
  }
  if (role !== 'owner' && a.kind === 'retur') {
    // Supplier returns are valued at purchase cost: only the owner sees the amounts.
    try {
      const pl = JSON.parse(a.payload || '{}');
      if (pl.kind === 'pemasok') {
        delete pl.value; delete pl.refund;
        (pl.lines || []).forEach(function (l) { delete l.unit_price; delete l.value; });
        o.payload = JSON.stringify(pl);
        o.total = 0;
        o.summary = str(o.summary).replace(/ \| nilai Rp -?\d+/g, '');
      }
    } catch (e) { o.payload = ''; }
  }
  if (a.kind === 'product_new' && !costOk()) {
    // v36: the cost from the supplier invoice stays with the owner (and whoever the owner lets see costs).
    try { const pl = JSON.parse(a.payload || '{}'); delete pl.cost_price; o.payload = JSON.stringify(pl); } catch (e) { o.payload = ''; }
  }
  // v83: a discount's profit and margins are the owner's alone (07 Oct the manager saw them too); the manager who decides it is told
  // only that it sells under cost (under_cost), the cost itself per costOk().
  if (role !== 'owner' && a.kind === 'discount') {
    try {
      const pl = JSON.parse(a.payload || '{}');
      if (isApprover && pl.profit_after != null) pl.under_cost = money(pl.profit_after) < 0;
      ['profit_before', 'profit_after', 'margin_before', 'margin_after'].forEach(function (f) { delete pl[f]; });
      if (!costOk()) delete pl.cost;
      o.payload = JSON.stringify(pl);
    } catch (e) { o.payload = ''; }
    o.summary = str(o.summary).replace(/ \| laba[^|]*/g, '');
  }
  o.can_decide = canDecide(a);
  return o;
}
// v20 P2d: every incoming transfer payment must be confirmed by the account holder (the manager) that the money really arrived.
function addTransferConfirm(refType, ref, amount, who, bank, transferRef, extra) {
  if (money(amount) <= 0) return null;
  // v57: + the store account it went to and the slip (photo, amount read) when there is one
  const acc = extra && str(extra.account_id) ? bankAccounts().find(function (x) { return str(x.id) === str(extra.account_id); }) : null;
  var a = newApproval({ kind: 'transfer_confirm', approver_role: 'manager', ref: str(ref), total: money(amount),
    customer_name: str(who), note: (str(bank) ? 'Bank ' + str(bank) : '') + (str(transferRef) ? ' ref ' + str(transferRef) : ''),
    summary: ('Konfirmasi transfer masuk ' + str(who) + ' Rp ' + money(amount) + ' (' + refType + ' ' + str(ref) + ')' + (acc ? ' ke ' + str(acc.bank) + ' ' + str(acc.account_no) : '') + ' — pastikan dana sudah masuk').slice(0, 1500),
    payload: JSON.stringify(Object.assign({ ref_type: refType, ref: str(ref), amount: money(amount), bank: str(bank), transfer_ref: str(transferRef), who: str(who) }, extra || {})) });
  ops.approvals.push(forWrite(a, -1));
  return a;
}
function newApproval(fields) {
  return Object.assign({
    request_id: 'AP' + rand(6), client_id: '', created_at: new Date().toISOString(), cashier: me.name,
    customer_id: 0, customer_name: '', customer_debt_before: 0, total: 0, debt_amount: 0, summary: '',
    status: 'pending', decided_by: '', decided_at: '', note: '', kind: 'credit', ref: '', payload: '', approver_role: 'manager'
  }, fields);
}
function doVoid(sale, reason, byName) {
  const items = rows('Get Items By Invoice').filter(function (it) { return it.invoice_no === sale.invoice_no; });
  const back = {};
  items.forEach(function (it) { back[String(it.product_id)] = (back[String(it.product_id)] || 0) + num(it.qty); });
  Object.keys(back).forEach(function (pid) {
    const p = productById[pid];
    if (p) {
      shopSet[String(p.id)] = Math.round((shopOf(p) + back[pid]) * 1000) / 1000;
      ops.products.push(forWrite(Object.assign({}, p, { stock: Math.round((num(p.stock) + back[pid]) * 1000) / 1000 }), p.id));
    }
  });
  const c = customerById[String(sale.customer_id)];
  if (c) {
    ops.customers.push(forWrite(Object.assign({}, c, {
      debt_balance: Math.max(0, money(c.debt_balance) - money(sale.debt_amount)), visits: Math.max(0, Math.round(num(c.visits)) - 1)
    }), c.id));
  }
  const voided = Object.assign({}, sale, { status: 'void', voided_at: new Date().toISOString(), notes: (str(sale.notes) + ' [VOID oleh ' + byName + ': ' + str(reason) + ']').trim() });
  // v78 (manager 2026-11-06, Audit harian 03/11: a cash sale re-entered as a transfer left the drawer "short" by Rp 2.600.000): a
  // cancelled sale leaves its cashier's drawer too — its cash no longer counts in "seharusnya", nor its other parts in the drawer's
  // totals. The drawer may be closed already (then its expected cash and its difference are corrected as well), so the Worker does
  // it with one UPDATE in the same write batch (ops.shift_undo, src/core.js), only while the sale is not yet marked drawer_undone —
  // two cancellations of the same sale at the same second change the drawer once.
  if (str(sale.shift_id)) {
    const sp = saleParts(sale);
    voided.drawer_undone = true;
    ops.shift_undo = (ops.shift_undo || []).concat([{ sale_id: sale.id, shift_id: str(sale.shift_id), cash: sp.tunai, transfer: sp.transfer, qris: sp.qris, card: sp.kartu,
      debt: money(sale.debt_amount), total: money(sale.total) }]);
    if (sp.tunai > 0) logAct('kas', 'Kas ' + str(sale.cashier) + ' disesuaikan: faktur ' + str(sale.invoice_no) + ' dibatalkan, tunai Rp ' + sp.tunai + ' tidak dihitung lagi di kas (' + str(sale.shift_id) + ')', str(sale.shift_id), -sp.tunai, 'info');
  }
  ops.sales.push(forWrite(voided, sale.id));
  return voided;
}
function applyPrices(p, changes) {
  const np = Object.assign({}, p);
  Object.keys(changes).forEach(function (f) { np[f] = changes[f].to; });
  ops.products.push(forWrite(np, p.id));
  return np;
}
const PRICE_FIELDS = ['retail_price', 'wholesale_price', 'cost_price'];
// v52 (owner 2026-10-15: «بعض البضائع المعروضة بالجملة ويأخذ الزبون كما يشاء الكمية … الشوكولاتة الزبيب اللوز بعض التمور»): goods shown
// loose (an open sack of raisins, a tray of chocolate) are sold by weight, typed in grams at the till; the price is per kg / gram / ons.
const LOOSE_UNITS = ['kg', 'kilo', 'g', 'gr', 'gram', 'ons'];
function looseUnitOk(unit) { return LOOSE_UNITS.indexOf(str(unit).trim().toLowerCase()) >= 0; }
// Stock count (opname): each line's difference is counted against the stock at counting time, so sales made
// while the count waited for approval are not lost. Every change is logged as a 'STOK OPNAME' purchase row.
// v40: the cost value of a count's differences for the owner's notices, e.g. " (nilai modal -Rp 330.000)"; '' when nothing differs
function rpDots(v) { return (v > 0 ? '+' : v < 0 ? '-' : '') + 'Rp ' + String(Math.round(Math.abs(v))).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
function countValueText(lines) {
  const ch = (lines || []).filter(function (l) { return num(l.diff) !== 0; });
  if (!ch.length) return '';
  return ' (nilai modal ' + rpDots(ch.reduce(function (s1, l) { const p = productById[String(l.product_id)]; return s1 + num(l.diff) * money(p ? p.cost_price : 0); }, 0)) + ')';
}
function applyCount(lines, note, byName) {
  const out = [];
  lines.forEach(function (l) {
    const p = productById[String(l.product_id)];
    const diff = Math.round(num(l.diff) * 1000) / 1000;
    if (!p || !diff) return;
    const newStock = Math.round((num(p.stock) + diff) * 1000) / 1000;
    ops.products.push(forWrite(Object.assign({}, p, { stock: newStock }), p.id));
    ops.purchases.push(forWrite({
      purchase_date: jkDate(), supplier: 'STOK OPNAME', product_id: p.id, name: str(p.name), qty: diff, cost_price: money(p.cost_price), total: 0,
      note: (str(note) + ' (dihitung ' + l.counted + ', sistem ' + l.system + ')').trim().slice(0, 500), user: byName, photo_id: '', exp_date: ''
    }, -1));
    const o = { product_id: p.id, stock: newStock };
    out.push(o);
  });
  opnameProgress(lines, byName); // v37: every applied count moves the two-monthly full-count cycle on
  return out;
}
// v51 (owner 2026-10-15: «إمكانية البيع كل فاتورة مثلا نصف نقدا والنصف الآخر عن طريق الجوال أو التحويل أو أي شيء فإمكانية تجزئة الدفع
// حسب عدة أنواع طرق للدفع»): one sale paid by several methods. data.payments = [{method: tunai | transfer | qris, amount}]; two or
// more methods → payment_method 'campur' and the parts in pay_parts (JSON [{m, a}]); one method is stored as before. What is not
// paid stays debt (debt_amount) with the same rules as hutang (a customer, the credit approval).
// v53 (owner 2026-10-15: «اضف امكانية الدفع بالبطاقة»): 'kartu' = a debit / credit card on the bank's EDC machine — bank money,
// never in the drawer; it can also be one part of a split payment.
const PAY_PARTS = ['tunai', 'transfer', 'qris', 'kartu'];
function payPartsIn(list) {
  if (!Array.isArray(list) || !list.length) return null;
  if (list.length > 6) return { error: 'Paling banyak 6 bagian pembayaran' };
  const acc = { tunai: 0, transfer: 0, qris: 0, kartu: 0 };
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {}, m = str(x.method), a = Number(x.amount);
    if (PAY_PARTS.indexOf(m) < 0) return { error: 'Cara bayar tidak valid: ' + m.slice(0, 20) };
    if (!isFinite(a) || a < 0 || a > 1e12) return { error: 'Jumlah ' + m + ' tidak valid' };
    acc[m] += Math.round(a);
  }
  return { parts: PAY_PARTS.filter(function (m) { return acc[m] > 0; }).map(function (m) { return { m: m, a: acc[m] }; }) };
}
/** A sale's money by method — what was paid, never more than the total: a split sale from its parts, any other from its one
 *  method (a hutang down payment is cash). The shift, the transfer check and every report use this. */
function saleParts(x) {
  const o = { tunai: 0, transfer: 0, qris: 0, kartu: 0 };
  let parts = null;
  if (str(x.payment_method) === 'campur') { try { parts = JSON.parse(str(x.pay_parts) || '[]'); } catch (e) { parts = null; } }
  if (Array.isArray(parts) && parts.length) { parts.forEach(function (p) { if (p && o[p.m] !== undefined) o[p.m] += money(p.a); }); return o; }
  o[o[x.payment_method] !== undefined ? x.payment_method : 'tunai'] += Math.min(money(x.paid_amount), money(x.total));
  return o;
}
function computeSale(invoice, quote) {
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) return { error: fail('INVALID', 'Keranjang kosong') };
  if (!isDate(data.sale_date)) return { error: fail('INVALID', 'Tanggal tidak valid') };
  let customer = null;
  if (data.customer_id !== undefined && data.customer_id !== null && data.customer_id !== '' && Number(data.customer_id) !== 0) {
    customer = customerById[String(data.customer_id)] || null;
    if (!customer) return { error: fail('NOT_FOUND', 'Pelanggan tidak ditemukan') };
  }
  const lines = [];
  const qtyByProduct = {};
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const p = productById[String(it.product_id)];
    if (!p) return { error: fail('NOT_FOUND', 'Produk tidak ditemukan: ' + it.product_id) };
    if (isMaterial(p)) return { error: fail('INVALID', str(p.name) + ' adalah bahan kemasan — tidak dijual') }; // v63
    const qty = Math.round(num(it.qty) * 1000) / 1000;
    if (!(qty > 0)) return { error: fail('INVALID', 'Jumlah tidak valid: ' + p.name) };
    const unitPrice = money(it.unit_price);
    if (unitPrice < 0) return { error: fail('INVALID', 'Harga tidak valid: ' + p.name) };
    const cost = money(p.cost_price);
    const lineTotal = Math.round(qty * unitPrice);
    // List price (for the discount rule): wholesale when the customer is grosir or the line reaches the wholesale minimum, else retail.
    const grosirOk = money(p.wholesale_price) > 0 && ((customer && customer.type === 'grosir') || (num(p.wholesale_min_qty) > 0 && qty >= num(p.wholesale_min_qty)));
    const listPrice = grosirOk ? Math.min(money(p.wholesale_price), money(p.retail_price) || money(p.wholesale_price)) : money(p.retail_price);
    lines.push({
      invoice_no: invoice, sale_date: data.sale_date, product_id: p.id, sku: str(p.sku), name: str(p.name),
      qty: qty, unit_price: unitPrice, price_type: it.price_type === 'grosir' ? 'grosir' : 'eceran',
      cost_price: cost, line_total: lineTotal, line_profit: lineTotal - Math.round(qty * cost), list_total: Math.round(qty * listPrice),
      customer_name: customer ? str(customer.name) : str(data.customer_name || 'Umum')
    });
    qtyByProduct[String(p.id)] = (qtyByProduct[String(p.id)] || 0) + qty;
  }
  const subtotal = lines.reduce(function (a, l) { return a + l.line_total; }, 0);
  const discount = Math.min(Math.max(money(data.discount), 0), subtotal);
  // Receipt sent by WhatsApp / e-mail: the first one per customer is free (it is how we get the number), later ones
  // add receipt_send_fee (default Rp 500) to the bill. Sending needs a saved customer (phone / e-mail).
  if (data.send_receipt === true && !customer) return { error: fail('INVALID', 'Simpan nomor HP pelanggan dulu untuk kirim struk') };
  const sendFee = data.send_receipt === true ? receiptFee(customer) : 0;
  // v81 (staff 2026-12-08: «no notes feature … to add extra costs, such as delivery fees/ongkir»): an extra cost on the bill with its
  // note (ongkir, bongkar …) — added to what the customer pays, never part of the discount
  const extraFee = Math.max(0, money(data.extra_fee));
  if (extraFee > 1000000000) return { error: fail('INVALID', 'Biaya tambahan tidak valid') };
  const extraNote = str(data.extra_fee_note).slice(0, 120);
  if (extraFee > 0 && !extraNote) return { error: fail('INVALID', 'Tulis keterangan biaya tambahan (mis. ongkir)') };
  const total = subtotal - discount + sendFee + extraFee;
  const totalCost = lines.reduce(function (a, l) { return a + Math.round(l.qty * l.cost_price); }, 0);
  const pp = payPartsIn(data.payments);
  if (pp && pp.error) return { error: fail('INVALID', pp.error) };
  let method, paid, parts = null;
  if (pp) {
    paid = pp.parts.reduce(function (a, p) { return a + p.a; }, 0);
    if (paid > total) return { error: fail('INVALID', 'Jumlah pembayaran ' + rpTxt(paid) + ' lebih dari total ' + rpTxt(total)) };
    if (pp.parts.length > 1) { method = 'campur'; parts = pp.parts; } else method = pp.parts.length ? pp.parts[0].m : 'hutang';
  } else {
    method = ['tunai', 'transfer', 'qris', 'kartu', 'hutang'].indexOf(data.payment_method) >= 0 ? data.payment_method : 'tunai';
    paid = Math.max(money(data.paid_amount), 0);
    if (method === 'hutang' && data.paid_amount === undefined) paid = 0;
  }
  const debt = Math.max(0, total - paid);
  if (debt > 0 && !customer && !quote) return { error: fail('INVALID', 'Hutang / bayar kurang wajib pilih pelanggan') };
  const listTotal = lines.reduce(function (a, l) { return a + l.list_total; }, 0);
  lines.forEach(function (l) { delete l.list_total; });
  return { lines: lines, qtyByProduct: qtyByProduct, customer: customer, subtotal: subtotal, discount: discount, total: total, totalCost: totalCost, method: method, paid: paid, parts: parts, debt: debt, listTotal: listTotal, sendFee: sendFee, extraFee: extraFee, extraNote: extraFee > 0 ? extraNote : '' };
}
// Discount = list value − what the customer pays (a typed discount and lowered prices both count).
function discountOf(c) {
  const amount = Math.max(0, c.listTotal - (c.total - (c.sendFee || 0) - (c.extraFee || 0))); // v81: an extra cost is not a lower discount
  return { amount: amount, pct: c.listTotal > 0 ? Math.round(amount / c.listTotal * 1000) / 10 : 0 };
}
function receiptFee(cust) {
  const v = readSettings().receipt_send_fee;
  const fee = v === undefined || v === null || v === '' ? 500 : Math.max(0, money(v));
  return cust && num(cust.receipts_sent) >= 1 ? fee : 0;
}
function maxDiscountPct() { const v = num(readSettings().max_discount_pct); return v > 0 ? v : 3; }
// Member discount for repeat purchases: this sale is purchase number visits + 1; highest tier with from <= that number.
function memberInfo(cust) {
  const st = readSettings();
  if (!cust || cust.member !== true || st.member_enabled === false) return null;
  const n = Math.max(0, Math.round(num(cust.visits))) + 1;
  const tiers = Array.isArray(st.member_tiers) ? st.member_tiers : DEFAULT_SETTINGS.member_tiers;
  let pct = 0;
  tiers.forEach(function (t) { const f = num(t && t.from), p = num(t && t.pct); if (f >= 1 && f <= n && p > 0 && p <= 50 && p > pct) pct = p; });
  return { pct: pct, purchase_no: n, member_no: str(cust.member_no) };
}
// ---- Returns, carriers and strict text fields (v16) ----
// Limits the owner and the manager agree on together: changed only through propose_agreement, approved by the other one.
const AGREED_KEYS = ['return_owner_min_value', 'return_owner_min_qty'];
const RETURN_REASONS = ['tidak_sesuai', 'rusak', 'kadaluarsa', 'salah_kirim', 'kualitas_buruk', 'berubah_pikiran', 'lainnya'];
const RETURN_REASON_TEXT = { tidak_sesuai: 'Tidak sesuai spesifikasi', rusak: 'Rusak / cacat', kadaluarsa: 'Kedaluwarsa', salah_kirim: 'Salah kirim / salah barang', kualitas_buruk: 'Kualitas buruk', berubah_pikiran: 'Pelanggan berubah pikiran', lainnya: 'Lainnya' };
// A person's name: starts with a letter (any language), then letters, digits, spaces and . , ' - only, at most 60 characters.
function personName(v) { const x = str(v).replace(/\s+/g, ' '); return /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .,'-]{0,59}$/u.test(x) ? x : ''; }
// Document / vehicle numbers: letters, digits, space and / - . only.
// Names of products, shops, customers, suppliers: letters, digits, space and . , ' & ( ) / % + # - only.
function safeName(v, max) { const x = str(v).replace(/\s+/g, ' '); return x.length <= (max || 80) && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'&()\/%+#-]*$/u.test(x) ? x : ''; }
function docNo(v) { const x = str(v).toUpperCase().replace(/\s+/g, ' '); return /^[A-Z0-9][A-Z0-9 \/.-]{0,39}$/.test(x) ? x : ''; }
// Who brought (goods-in) or took (supplier return) the goods: public transport + its number, a friend's name,
// the supplier's driver, or one of our staff.
const CARRIER_TYPES = ['umum', 'teman', 'pemasok', 'karyawan'];
function readCarrier(c, required) {
  c = c && typeof c === 'object' ? c : {};
  const type = CARRIER_TYPES.indexOf(c.type) >= 0 ? c.type : '';
  if (!type) return required ? { error: 'Pilih siapa yang membawa barang (kendaraan umum / teman / sopir pemasok / karyawan)' } : { type: '', name: '', vehicle: '', phone: '' };
  const name = str(c.name) ? personName(c.name) : '';
  if (str(c.name) && !name) return { error: 'Nama pembawa barang hanya boleh huruf' };
  let vehicle = str(c.vehicle) ? docNo(c.vehicle) : '';
  if (str(c.vehicle) && !vehicle) return { error: 'Nomor kendaraan hanya boleh huruf dan angka' };
  const phone = str(c.phone) ? normPhone(c.phone) : '';
  if (str(c.phone) && !phone) return { error: 'Nomor HP pembawa tidak valid' };
  if (type === 'umum' && !vehicle) return { error: 'Kendaraan umum: tulis nomor kendaraannya (plat / nomor angkot)' };
  if ((type === 'teman' || type === 'karyawan') && !name) return { error: 'Tulis nama orang yang membawa barang' };
  // v29 (owner 2026-10-10): a friend / staff carrier records the vehicle kind (motor / mobil / sepeda) with the
  // plate; the kind is folded into the stored plate label so it shows in the goods-in history (no schema change).
  const VKIND = { motor: 'Motor', mobil: 'Mobil', sepeda: 'Sepeda' };
  const vkind = (type === 'teman' || type === 'karyawan') ? (VKIND[str(c.kind).toLowerCase()] || '') : '';
  if (vkind && vehicle && vehicle.toUpperCase().indexOf(vkind.toUpperCase()) !== 0) vehicle = (vkind + ' ' + vehicle).slice(0, 40);
  const kindText = str(c.kind) ? str(c.kind).replace(/[^\p{L}\p{N} -]/gu, '').slice(0, 30) : '';
  return { type: type, name: name || kindText, vehicle: vehicle, phone: phone };
}
// Quantities already returned (approved returns + pending requests) for one invoice / goods-in note.
function returnedBefore(ref) {
  const q = {};
  const add = function (lines) { (Array.isArray(lines) ? lines : []).forEach(function (l) { const k = String(l.product_id); q[k] = Math.round(((q[k] || 0) + num(l.qty)) * 1000) / 1000; }); };
  rows('Get Returns By Ref').filter(function (r) { return str(r.ref) === ref && r.status === 'approved'; }).forEach(function (r) { let l = []; try { l = JSON.parse(r.lines || '[]'); } catch (e) { l = []; } add(l); });
  approvalRows.filter(function (a) { return a.kind === 'retur' && a.status === 'pending'; }).forEach(function (a) { let pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; } if (str(pl.ref) === ref) add(pl.lines); });
  return q;
}
function returnOut(r) {
  if (!r) return null;
  const o = clean(r);
  if (typeof o.lines === 'string') { try { o.lines = JSON.parse(o.lines); } catch (e) { o.lines = []; } }
  if (role === 'kasir' && o.kind === 'pemasok') return null;
  // v82: the manager too (as everywhere else) sees a supplier return's prices when the owner lets them see costs
  if (!costOk() && o.kind === 'pemasok') { delete o.value; delete o.refund; (o.lines || []).forEach(function (l) { delete l.unit_price; delete l.value; }); }
  return o;
}
function isEmail(v) { return /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(v) && v.length <= 120; }
function marginPct(total, cost) { return total > 0 ? Math.round((total - cost) / total * 1000) / 10 : 0; }
// Indonesian mobile number → 62…; '' when it does not look like a phone number
function normPhone(v) {
  let d = str(v).replace(/\D/g, '');
  if (d.indexOf('0') === 0) d = '62' + d.slice(1);
  else if (d.indexOf('8') === 0) d = '62' + d;
  return d.length >= 9 && d.length <= 15 ? d : '';
}
// v79: the Audit harian sent per day ({ 'YYYY-MM-DD': { by, role, at } }) and one day's record (null when nobody sent it yet)
function auditLog() {
  const r0 = settingRows.find(function (x) { return x.skey === 'audit_sent'; });
  let v = {};
  try { v = r0 ? JSON.parse(r0.svalue) : {}; } catch (e) { v = {}; }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}
function auditOfDay(day) { const a = auditLog()[day]; return a ? Object.assign({ date: day }, a) : null; }
function readSettings() {
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  settingRows.forEach(function (r) {
    try { s[r.skey] = JSON.parse(r.svalue); } catch (e) { s[r.skey] = r.svalue; }
  });
  return s;
}
function productOut(p) {
  const sh = shopOf(p), o = Object.assign(strip(p, role), { shop_stock: sh, gudang_stock: Math.round((num(p.stock) - sh) * 1000) / 1000 });
  // v48: the pack's materials with their prices go to the owner, manager and accountant; the cashier / rep see the names only
  if (str(o.repack_costs) && ['owner', 'manager', 'akuntan'].indexOf(role) < 0) o.repack_costs = JSON.stringify(repackCostsOf(p).map(function (x) { return { n: x.name }; }));
  // v63: a pack's materials from goods-in (name, pieces a pack, stock; the cost for the owner, manager and accountant)
  const pm = num(p.repack_from) > 0 ? packMaterials(p) : [];
  if (pm.length) o.materials = pm.map(function (x) { const y = { id: x.m.id, name: str(x.m.name), q: x.q, stock: num(x.m.stock) }; if (['owner', 'manager', 'akuntan'].indexOf(role) >= 0) y.cost = Math.round(money(x.m.cost_price) * x.q); return y; });
  if (isMaterial(p)) o.material = true;
  return o;
}

// ---- Activity log for the owner: every change, correction or decision, with date and time ----
function logAct(kind, summary, ref, amount, level) {
  ops.activity.push(forWrite({
    act_id: 'AC' + rand(8), at: new Date().toISOString(), act_date: jkDate(), user: me.name, role: role, kind: kind,
    summary: str(summary).slice(0, 1000), ref: str(ref).slice(0, 60), amount: money(amount), level: level || 'info'
  }, -1));
}
// v29 (owner 2026-10-10): a notification addressed to specific roles (owner / manager / akuntan). Stored as an
// activity entry of kind 'notifikasi' with the target roles in `ref`; each role's app surfaces the notices
// addressed to it (bootstrap returns them). The owner also sees it in the full activity log.
function notify(toRoles, summary, level, detail) {
  const to = (Array.isArray(toRoles) ? toRoles : [toRoles]).join(',');
  const row = {
    act_id: 'AC' + rand(8), at: new Date().toISOString(), act_date: jkDate(), user: me.name, role: role, kind: 'notifikasi',
    summary: str(summary).slice(0, 1000), ref: to.slice(0, 60), amount: 0, level: level || 'info'
  };
  if (detail) row.detail = JSON.stringify(detail); // v87: what the notice is about ({ k: 'price', pid, cost } / { k: 'minus' }): the app opens it with one tap
  ops.activity.push(forWrite(row, -1));
}
/** v87: the 40 newest notices, and beside them the 40 newest price changes (a day of new prices must not push the others out); of the
 *  "was sent to the owner" ones only the LAST. For a list sorted newest first. */
function noticeCap() {
  let n = 0, np = 0, sent = 0;
  return function (a) {
    if (!/^\{"k":"price"/.test(str(a.detail))) return ++n <= 40;
    if (a.role === 'system' && ++sent > 1) return false;
    return ++np <= 40;
  };
}
/** A notice from the system itself: it also reaches the person whose action caused it (an app hides one's own notices). */
function sysNotice(toRoles, summary, level, detail) {
  notify(toRoles, summary, level, detail);
  Object.assign(ops.activity[ops.activity.length - 1], { user: 'Sistem', role: 'system' });
}
// ---- v87 price changes (owner 2026-12-30: «وأي تغييرات في الأسعار ترسل إلى المدير ليتم الموافقة، وترسل لي نسخة أنا. عندما أفتح التطبيق أجد
// فيها المعلومات كلها. نعم، المدير يعدل السعر التكلفة، ولكن ترسل إشعار إلي أنا، وتقوم بإرسال إشعار له أيضا: لقد أرسلنا التعديل الأخير إلى المالك») ----
const rpD = function (v) { return 'Rp ' + String(Math.abs(money(v))).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
function priceText(p, changes) {
  const L = { retail_price: 'harga jual', wholesale_price: 'harga grosir', cost_price: 'harga modal' }, st = Math.max(0, num(p.stock));
  return str(p.name) + ': ' + ['cost_price', 'retail_price', 'wholesale_price'].filter(function (f) { return changes[f]; }).map(function (f) {
    const c = changes[f];
    return L[f] + ' ' + rpD(c.from) + ' → ' + rpD(c.to) + (f === 'cost_price' ? ' (stok ' + fmtN(p.stock) + ', nilai ' + rpD(st * c.from) + ' → ' + rpD(st * c.to) + ')' : '');
  }).join(', ');
}
/** The owner's copy of a price change (or of a refusal), and the manager's "it was sent to the owner". */
function tellPrice(p, changes, how, reason) {
  const txt = priceText(p, changes) + ' | ' + how + (str(reason) ? ' | alasan: ' + str(reason).slice(0, 200) : ''), d = { k: 'price', pid: p.id, cost: !!changes.cost_price };
  notify(['owner'], txt, 'warn', d);
  if (role === 'manager') sysNotice(['manager'], 'Perubahan harga terakhir sudah dikirim ke pemilik — ' + txt, 'info', d);
}
// ---- v87 a stock below 0 (owner 2026-12-30: «الصنف الذي مخزونه أقل من 0 ترسل رسالة إلى المدير للاستفسار») ----
// Asked on the next app start of anybody, once per product and again after a week while it is still below 0 (setting neg_told: product →
// day; forgotten when the stock is right again, so the next time is told at once). From the products already loaded: no extra read.
function tellNegative() {
  const row = settingRows.find(function (x) { return x.skey === 'neg_told'; }), T = jkDate(), now = {}, fresh = [];
  let told = {};
  try { told = JSON.parse(row ? row.svalue : '{}') || {}; } catch (e) { told = {}; }
  products.forEach(function (p) {
    if (p.active === false || !(num(p.stock) < 0)) return;
    const k = String(p.id), d = told[k];
    if (isDate(d) && dayNum(T) - dayNum(d) < 7) now[k] = d; else { now[k] = T; fresh.push(p); }
  });
  if (!fresh.length && Object.keys(told).length === Object.keys(now).length) return;
  ops.settings.push({ _id: row ? row.id : -1, skey: 'neg_told', svalue: JSON.stringify(now) });
  if (!fresh.length) return;
  fresh.sort(function (a, b) { return num(a.stock) - num(b.stock); });
  sysNotice(['manager'], 'Stok di bawah 0 — mohon dijelaskan: ' + fresh.slice(0, 12).map(function (p) { return str(p.name).slice(0, 50) + ' (' + fmtN(p.stock) + ' ' + (str(p.unit) || 'pcs') + ')'; }).join(', ') +
    (fresh.length > 12 ? ' dan ' + (fresh.length - 12) + ' barang lain' : '') + '. Biasanya barang masuk belum dicatat atau salah pilih barang saat jual.', 'warn', { k: 'minus' });
}
function fmtN(v) { return String(Math.round(num(v) * 1000) / 1000); }

// ---- v37 invoice change audit (owner 2026-10-12: «أي فاتورة يتم تنزيلها مصادَق عليها لا يمكن تغييرها إلا بموافقة المدير، وإرسال إشعار إلى
// المالك: تم تغيير فاتورة، بالتاريخ والوقت، بالتدقيق، ومن قام بتغييرها ومن طلب تغييرها») ----
// Every change to an already-saved invoice (goods-in correction, sale void, price correction of sold goods, a return against an
// invoice) leaves ONE activity row of kind 'ubah_faktur': the owner sees it at once (his activity feed + bell "Faktur diubah"),
// and the "Perubahan faktur" audit list (list_invoice_changes) and the daily report read it back. `detail` holds the structured
// record: what changed per item (qty / price from → to), the reason, who asked, who approved / applied, and when.
function wibStamp(iso) { const t0 = Date.parse(iso); return isFinite(t0) ? new Date(t0 + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' WIB' : ''; }
const CHG_WHAT = { koreksi_masuk: 'Koreksi barang masuk', batal: 'Faktur dibatalkan', koreksi_harga: 'Koreksi harga faktur', retur: 'Retur atas faktur' };
function changeText(c, withCost) {
  const parts = [];
  if (c.qty_from !== undefined && c.qty_to !== undefined && num(c.qty_from) !== num(c.qty_to)) parts.push('qty ' + fmtN(c.qty_from) + '→' + fmtN(c.qty_to));
  if (c.qty_ret !== undefined) parts.push('retur ' + fmtN(c.qty_ret) + (c.condition === 'rusak' ? ' (rusak)' : ''));
  if (withCost && c.price_from !== undefined && c.price_to !== undefined) parts.push(money(c.price_from) === money(c.price_to) ? 'harga Rp ' + money(c.price_to) : 'harga Rp ' + money(c.price_from) + '→' + money(c.price_to));
  if (c.invoices !== undefined) parts.push(fmtN(c.qty) + ' terjual di ' + c.invoices + ' faktur');
  return str(c.name) + (parts.length ? ' ' + parts.join(', ') : '');
}
function invoiceChange(o) {
  const at = new Date().toISOString();
  const d = {
    doc: o.doc === 'masuk' ? 'masuk' : 'jual', what: str(o.what), no: str(o.no), nos: Array.isArray(o.nos) ? o.nos.slice(0, 200) : undefined,
    doc_date: str(o.doc_date), party: str(o.party), changes: (Array.isArray(o.changes) ? o.changes : []).slice(0, 100), reason: str(o.reason).slice(0, 300),
    requested_by: str(o.requested_by) || me.name, requested_at: str(o.requested_at) || at, approved_by: str(o.approved_by) || me.name, approved_role: role, approved_at: at,
    request_id: str(o.request_id), amount: money(o.amount), details: Array.isArray(o.details) ? o.details.slice(0, 200) : undefined
  };
  const docTxt = (d.doc === 'masuk' ? 'Barang masuk ' : 'Faktur ') + (d.nos && d.nos.length > 1 ? d.nos.slice(0, 8).join(', ') + (d.nos.length > 8 ? ' +' + (d.nos.length - 8) : '') : d.no);
  const same = d.requested_by.toLowerCase() === d.approved_by.toLowerCase();
  const summary = 'FAKTUR DIUBAH — ' + (CHG_WHAT[d.what] || d.what) + ': ' + docTxt + (d.doc_date ? ' (' + d.doc_date + (d.party ? ', ' + d.party : '') + ')' : (d.party ? ' (' + d.party + ')' : '')) +
    (d.changes.length ? ' — ' + d.changes.map(function (c) { return changeText(c, true); }).join('; ') : '') + (d.reason ? ' | alasan: ' + d.reason : '') +
    (same ? ' | diubah langsung oleh ' + d.approved_by + ' ' + wibStamp(at) : ' | diminta ' + d.requested_by + ' ' + wibStamp(d.requested_at) + ', disetujui ' + d.approved_by + ' ' + wibStamp(at));
  ops.activity.push(forWrite({
    act_id: 'AC' + rand(8), at: at, act_date: jkDate(), user: me.name, role: role, kind: 'ubah_faktur',
    summary: summary.slice(0, 1000), ref: (d.no || (d.nos || [])[0] || '').slice(0, 60), amount: d.amount, level: 'warn', detail: JSON.stringify(d).slice(0, 20000)
  }, -1));
  return d;
}
// The audit record as each role may see it: purchase prices (goods-in costs) only for whoever may see costs.
function changeOut(a) {
  let d = {};
  try { d = JSON.parse(a.detail || '{}') || {}; } catch (e) { d = {}; }
  const o = Object.assign({}, d, { act_id: str(a.act_id), at: str(a.at), act_date: str(a.act_date), user: str(a.user), amount: money(a.amount) });
  if (role === 'owner') o.summary = str(a.summary);
  if (d.doc === 'masuk' && !noteTotalOk()) {
    o.changes = (d.changes || []).map(function (c) { const x = Object.assign({}, c); ['price_from', 'price_to', 'total_from', 'total_to', 'total'].forEach(function (f) { delete x[f]; }); return x; });
    delete o.amount;
  }
  return o;
}

function voidChange(sale, reason, requestedBy, requestedAt, requestId) {
  const items = rows('Get Items By Invoice').filter(function (it) { return it.invoice_no === sale.invoice_no; });
  return invoiceChange({ doc: 'jual', what: 'batal', no: sale.invoice_no, doc_date: str(sale.sale_date), party: str(sale.customer_name),
    changes: items.map(function (it) { return { product_id: it.product_id, name: str(it.name), qty_from: num(it.qty), qty_to: 0, price_from: money(it.unit_price), price_to: money(it.unit_price), total_from: money(it.line_total), total_to: 0 }; })
      .slice(0, 100),
    reason: reason, requested_by: requestedBy, requested_at: requestedAt, request_id: requestId, amount: -money(sale.total) });
}
function purchaseFixChange(no, changes, reason, requestedBy, requestedAt, requestId) {
  const first = purchaseRowsOf(no)[0] || {};
  return invoiceChange({ doc: 'masuk', what: 'koreksi_masuk', no: no, doc_date: str(first.purchase_date), party: str(first.supplier),
    changes: changes.map(function (c) { return { product_id: c.product_id, name: c.name, qty_from: c.from_qty, qty_to: c.to_qty, price_from: c.from_qty > 0 ? Math.round(c.from_total / c.from_qty) : c.cost_price, price_to: c.cost_price, total_from: c.from_total, total_to: c.to_total }; }),
    reason: reason, requested_by: requestedBy, requested_at: requestedAt, request_id: requestId, amount: changes.reduce(function (a1, c) { return a1 + c.d_total; }, 0) });
}

// ---- v37 stock count every two months (owner 2026-10-12: «والكميات التي يتم جردها آخر كل شهرين») ----
// Setting opname_state (no new table): since (when tracking began), last_full (date of the last FULL count), the current cycle
// (cycle_from + the product ids counted so far). A count reaches "full" when the counts applied in one cycle cover at least
// OPNAME_FULL_PCT % of the active products (the shop counts in batches: shelf by shelf, max 500 per send). Next due =
// last full (or since) + opname_every_days. Computed on bootstrap from the settings already loaded — no extra read, no polling.
const OPNAME_FULL_PCT = 90;
var __opState = null;
function opnameEvery() { const v = Math.round(num(readSettings().opname_every_days)); return v >= 7 && v <= 180 ? v : 60; }
function opnameState() {
  if (__opState) return __opState;
  const r = settingRows.find(function (x) { return x.skey === 'opname_state'; });
  let s = {};
  try { s = JSON.parse(r ? r.svalue : '{}') || {}; } catch (e) { s = {}; }
  return typeof s === 'object' && !Array.isArray(s) ? s : {};
}
function writeOpnameState(s) {
  __opState = s;
  const r = settingRows.find(function (x) { return x.skey === 'opname_state'; });
  ops.settings = ops.settings.filter(function (x) { return x.skey !== 'opname_state'; });
  ops.settings.push({ _id: r ? r.id : -1, skey: 'opname_state', svalue: JSON.stringify(s) });
}
function dayPlus(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function opnameStatus() {
  const s = opnameState(), every = opnameEvery(), T = jkDate();
  const base = isDate(s.last_full) ? s.last_full : (isDate(s.since) ? s.since : T);
  const next = dayPlus(base, every), left = dayNum(next) - dayNum(T);
  const active = products.filter(function (p) { return p.active !== false; });
  const counted = {};
  (Array.isArray(s.counted) ? s.counted : []).forEach(function (id) { counted[String(id)] = true; });
  return { every_days: every, last_full: isDate(s.last_full) ? s.last_full : '', last_full_by: str(s.last_full_by), last_full_n: num(s.last_full_n),
    since: isDate(s.since) ? s.since : '', base: base, next_due: next, days_left: left, status: left < 0 ? 'overdue' : (left <= 7 ? 'due' : 'ok'),
    cycle_from: isDate(s.cycle_from) ? s.cycle_from : '', counted_n: active.filter(function (p) { return counted[String(p.id)]; }).length, active_n: active.length, full_pct: OPNAME_FULL_PCT };
}
// After a count is APPLIED (owner directly, or approved): add its products to the cycle; a full cycle sets last_full = today.
function opnameProgress(lines, byName) {
  const s = Object.assign({}, opnameState()), T = jkDate();
  if (!isDate(s.since)) s.since = T;
  if (!isDate(s.cycle_from) || dayNum(T) - dayNum(s.cycle_from) > opnameEvery()) { s.cycle_from = T; s.counted = []; }
  const set = {};
  (Array.isArray(s.counted) ? s.counted : []).forEach(function (id) { set[String(id)] = true; });
  (Array.isArray(lines) ? lines : []).forEach(function (l) { if (productById[String(l.product_id)]) set[String(l.product_id)] = true; });
  const active = products.filter(function (p) { return p.active !== false; });
  const covered = active.filter(function (p) { return set[String(p.id)]; }).length;
  s.last_count = T;
  if (active.length && covered * 100 >= active.length * OPNAME_FULL_PCT) {
    Object.assign(s, { last_full: T, last_full_at: new Date().toISOString(), last_full_by: str(byName), last_full_n: covered, cycle_from: '', counted: [], overdue_noted: '' });
    logAct('opname_penuh', 'Stok opname PENUH selesai: ' + covered + ' dari ' + active.length + ' barang aktif (oleh ' + str(byName) + '). Berikutnya paling lambat ' + dayPlus(T, opnameEvery()), '', 0, 'info');
  } else s.counted = Object.keys(set).map(function (k) { return isFinite(Number(k)) ? Number(k) : k; }).slice(0, 20000);
  writeOpnameState(s);
}
// Settings for the apps: the cycle's product id list stays on the server (only its size goes out).
function settingsOut() {
  const st = readSettings(), os = opnameState();
  // v50: the materials list carries prices (costs): the cashier / rep get the names only
  st.repack_materials = matCatalog().map(function (x) { return ['owner', 'manager', 'akuntan'].indexOf(role) >= 0 ? { n: x.name, c: x.cost } : { n: x.name }; });
  // v56: the supplier directory in full for the owner, manager and accountant; the names only for the others (goods-in pickers)
  st.supplier_dir = supDir().map(function (x) { return ['owner', 'manager', 'akuntan'].indexOf(role) >= 0 ? x : { n: x.n }; });
  delete st.neg_told; // v87: the server's own notebook
  delete st.acct_opening; // v67: the accounts' opening balances reach the Keuangan screen only (finance_position)
  // v71 security: a cashier / rep never receives the cold stores' and drivers' contacts, the Brad / Lalamove / attendance settings,
  // the names of locked accounts, the agreed limits or the shop's coordinates — none is used by their apps.
  if (['owner', 'manager', 'akuntan'].indexOf(role) < 0) Object.keys(st).forEach(function (k) {
    if (/^(brad_|cold_|att_|lala|wa_admin|wa_log|chat_|audit_)/.test(k) || ['locked_accounts', 'limit_agreements', 'akuntan_sees_cost', 'store_lat', 'store_lng', 'street_return_days', 'wa_akuntan_number'].indexOf(k) >= 0) delete st[k]; // v79: + audit_* / the accountant's number
  });
  if (Object.keys(os).length) {
    const o = Object.assign({}, os);
    o.counted_n = Array.isArray(o.counted) ? o.counted.length : 0;
    delete o.counted;
    st.opname_state = o;
  }
  return st;
}

// ---- Goods-in vs the photographed supplier note (extracted by the photo workflow) ----
function normName(x) {
  return str(x).toLowerCase().replace(/(\d+)[.,]?(\d*)\s*(kg|gr|gram|g|ml|ltr|l|pcs|pc)\b/g, '$1$2$3').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function nameTokens(x) { return normName(x).split(' ').filter(function (t) { return t.length > 1; }); }
function nearTok(a1, b1) {
  if (a1 === b1) return true;
  if (a1.length > 3 && b1.length > 3 && (a1.indexOf(b1) === 0 || b1.indexOf(a1) === 0)) return true;
  if (a1.length < 5 || b1.length < 5 || Math.abs(a1.length - b1.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a1.length && j < b1.length) {
    if (a1[i] === b1[j]) { i++; j++; continue; }
    edits++;
    if (edits > 1) return false;
    if (a1.length > b1.length) i++; else if (b1.length > a1.length) j++; else { i++; j++; }
  }
  return edits + (a1.length - i) + (b1.length - j) <= 1;
}
function nameScore(a1, b1) {
  const ta = nameTokens(a1), tb = nameTokens(b1);
  if (!ta.length || !tb.length) return 0;
  let hit = 0;
  ta.forEach(function (t) { if (tb.some(function (u) { return nearTok(t, u); })) hit++; });
  return Math.round(((hit / ta.length + hit / tb.length) / 2) * 100) / 100;
}
// lines: [{name, qty, photo_index?}] → {status: cocok | tidak_cocok | perlu_cek, diffs: [{name, recorded_qty, photo_qty}]}
function matchNote(lines, photoRow) {
  let ex = {};
  try { ex = JSON.parse(photoRow.extracted || '{}'); } catch (e) { ex = {}; }
  const pitems = Array.isArray(ex.items) ? ex.items : [];
  if (ex.readable === false || !pitems.length) return { status: 'perlu_cek', diffs: [], notes: 'Nota tidak terbaca' };
  const used = {};
  const diffs = [];
  let unsure = false;
  lines.forEach(function (l) {
    let idx = -1;
    const pi = Number(l.photo_index);
    if (l.photo_index !== undefined && l.photo_index !== null && l.photo_index !== '' && isFinite(pi) && pi >= 0 && pi < pitems.length && !used[pi]) idx = pi;
    if (idx < 0) {
      let best = -1, bs = 0;
      pitems.forEach(function (it, k) { if (used[k]) return; const sc = nameScore(it.name, l.name); if (sc > bs) { bs = sc; best = k; } });
      if (bs >= 0.5) idx = best;
    }
    if (idx < 0) { diffs.push({ name: l.name, recorded_qty: l.qty, photo_qty: null }); return; }
    used[idx] = true;
    const pq = pitems[idx].qty;
    if (pq === null || pq === undefined || !isFinite(Number(pq))) { unsure = true; return; }
    if (Math.abs(num(pq) - num(l.qty)) > 0.001) diffs.push({ name: l.name, recorded_qty: l.qty, photo_qty: num(pq) });
  });
  pitems.forEach(function (it, k) { if (!used[k] && str(it.name)) diffs.push({ name: str(it.name), recorded_qty: null, photo_qty: it.qty === null || it.qty === undefined ? null : num(it.qty) }); });
  return { status: diffs.length ? 'tidak_cocok' : (unsure ? 'perlu_cek' : 'cocok'), diffs: diffs.slice(0, 50), notes: '' };
}
function diffText(diffs) {
  return diffs.map(function (d) { return d.name + ': input ' + (d.recorded_qty === null ? '-' : fmtN(d.recorded_qty)) + ' / nota ' + (d.photo_qty === null ? '-' : fmtN(d.photo_qty)); }).join('; ');
}
// v36 (owner 2026-10-11: "في فاتورة المصاريف التطبيق يقارن ما كتب وما جاءته من فواتير لضبط عملية الصرف"):
// an expense may carry item lines (item, qty, unit price → line total; their sum = the amount). With an invoice photo
// read by AI the lines are compared one by one: number of items, each qty and unit price, and the total.
// Same rules in kasir/index.html (ExpenseMatch) and both demo backends — keep them identical.
function expenseLinesIn(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, 50) : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i] || {};
    const name = str(l.name).replace(/\s+/g, ' ').slice(0, 80);
    const qty = Math.round(num(l.qty) * 1000) / 1000;
    const price = money(l.unit_price);
    if (!name && !qty && !price) continue;
    if (!name) return { error: 'Nama barang wajib di baris ' + (i + 1) };
    if (!(qty > 0)) return { error: 'Jumlah tidak valid: ' + name };
    if (price < 0) return { error: 'Harga tidak valid: ' + name };
    out.push({ name: name, qty: qty, unit_price: price, total: Math.round(qty * price) });
  }
  return { lines: out };
}
function expenseDiffText(diffs) {
  const v = function (f, x) { return x === null || x === undefined ? '-' : (f === 'qty' || f === 'count' ? fmtN(x) : 'Rp ' + money(x)); };
  return diffs.map(function (d) {
    const what = { total: 'Total', count: 'Jumlah jenis barang', qty: 'Qty ' + str(d.name), price: 'Harga ' + str(d.name), extra: 'Tidak ada di nota: ' + str(d.name), missing: 'Tidak diketik: ' + str(d.name) }[d.field] || d.field;
    return d.field === 'extra' || d.field === 'missing' ? what : what + ' input ' + v(d.field, d.typed) + ' / nota ' + v(d.field, d.invoice);
  }).join('; ');
}
// → {status: cocok | selisih | cek_manual, diffs: [{field, name, typed, invoice}], rows: line-by-line table, invoice: {count, total, vendor}}
function expenseCompare(lines, amount, ex) {
  ex = ex && typeof ex === 'object' ? ex : {};
  const items = (Array.isArray(ex.items) ? ex.items : []).filter(function (it) { return it && str(it.name); });
  const nOrNull = function (x) { return x === null || x === undefined || x === '' || !isFinite(Number(x)) ? null : Number(x); };
  let pamt = nOrNull(ex.amount);
  if (pamt === null) pamt = nOrNull(ex.total);
  if (pamt !== null) pamt = money(pamt);
  const invoice = { count: items.length, total: pamt, vendor: ex.vendor ? str(ex.vendor).slice(0, 120) : '' };
  // No AI key / unreadable photo: never block — a person checks the paper invoice by hand.
  if (ex.readable === false || (pamt === null && !items.length)) return { status: 'cek_manual', diffs: [], rows: [], invoice: invoice };
  const diffs = [], rowsOut = [];
  let unsure = false;
  if (pamt !== null && Math.abs(pamt - money(amount)) > 0.5) diffs.push({ field: 'total', name: '', typed: money(amount), invoice: pamt });
  if (lines.length && !items.length) unsure = true;
  else if (lines.length) {
    if (lines.length !== items.length) diffs.push({ field: 'count', name: '', typed: lines.length, invoice: items.length });
    const used = {}, pair = [];
    lines.forEach(function (l, i) {
      let best = -1, bs = 0;
      items.forEach(function (it, k) { if (used[k]) return; const sc = nameScore(it.name, l.name); if (sc > bs) { bs = sc; best = k; } });
      if (bs >= 0.5) { used[best] = true; pair[i] = best; }
    });
    // Same number of lines: a line whose name was not recognised is compared with the invoice line in the same place.
    if (lines.length === items.length) lines.forEach(function (l, i) { if (pair[i] === undefined && !used[i]) { used[i] = true; pair[i] = i; } });
    lines.forEach(function (l, i) {
      const row = { name: l.name, qty: l.qty, unit_price: money(l.unit_price), inv_name: '', inv_qty: null, inv_price: null, bad: [] };
      rowsOut.push(row);
      if (pair[i] === undefined) { row.bad.push('extra'); diffs.push({ field: 'extra', name: l.name, typed: l.total, invoice: null }); return; }
      const it = items[pair[i]];
      const iq = nOrNull(it.qty);
      let ip = nOrNull(it.unit_price);
      if (ip === null && nOrNull(it.total) !== null && iq) ip = Math.round(Number(it.total) / iq);
      row.inv_name = str(it.name).slice(0, 80); row.inv_qty = iq; row.inv_price = ip === null ? null : money(ip);
      if (iq === null || ip === null) unsure = true;
      if (iq !== null && Math.abs(iq - num(l.qty)) > 0.001) { row.bad.push('qty'); diffs.push({ field: 'qty', name: l.name, typed: l.qty, invoice: iq }); }
      if (ip !== null && Math.abs(money(ip) - money(l.unit_price)) > 0.5) { row.bad.push('price'); diffs.push({ field: 'price', name: l.name, typed: money(l.unit_price), invoice: money(ip) }); }
    });
    items.forEach(function (it, k) {
      if (used[k]) return;
      const iq = nOrNull(it.qty), ip = nOrNull(it.unit_price);
      rowsOut.push({ name: '', qty: null, unit_price: null, inv_name: str(it.name).slice(0, 80), inv_qty: iq, inv_price: ip === null ? null : money(ip), bad: ['missing'] });
      diffs.push({ field: 'missing', name: str(it.name).slice(0, 80), typed: null, invoice: nOrNull(it.total) });
    });
  }
  return { status: diffs.length ? 'selisih' : (unsure ? 'cek_manual' : 'cocok'), diffs: diffs.slice(0, 60), rows: rowsOut.slice(0, 60), invoice: invoice };
}
// Purchase correction (after saving, only with manager / owner approval): target lines vs what the rows say now.
function purchaseRowsOf(no) { return rows('Get Purchase By No').filter(function (r) { return str(r.purchase_no) === no; }); }
function purchaseFixChanges(no, lines) {
  const cur = {};
  purchaseRowsOf(no).forEach(function (r) {
    const k = String(r.product_id);
    if (!cur[k]) cur[k] = { qty: 0, total: 0, supplier: str(r.supplier), name: str(r.name) };
    cur[k].qty = Math.round((cur[k].qty + num(r.qty)) * 1000) / 1000;
    cur[k].total += money(r.total);
  });
  const changes = [];
  (Array.isArray(lines) ? lines : []).slice(0, 100).forEach(function (l) {
    const c = cur[String(l.product_id)];
    if (!c) return;
    const qty = Math.round(num(l.qty) * 1000) / 1000;
    if (qty < 0) return;
    const cost = l.cost_price === undefined || l.cost_price === null || l.cost_price === '' ? (c.qty > 0 ? Math.round(c.total / c.qty) : 0) : money(l.cost_price);
    const total = Math.round(qty * cost);
    const dq = Math.round((qty - c.qty) * 1000) / 1000, dt = total - c.total;
    if (dq !== 0 || dt !== 0) changes.push({ product_id: Number(l.product_id), name: c.name, supplier: c.supplier, from_qty: c.qty, to_qty: qty, from_total: c.total, to_total: total, cost_price: cost, d_qty: dq, d_total: dt });
  });
  return { found: Object.keys(cur).length > 0, changes: changes };
}
function applyPurchaseFix(no, changes, reason, byName) {
  costWhy = { source: 'koreksi', ref: no, note: reason }; // v86
  const out = [];
  changes.forEach(function (ch) {
    const p = productById[String(ch.product_id)];
    if (!p) return;
    const st = num(p.stock), ns = Math.round((st + ch.d_qty) * 1000) / 1000;
    const nc = ns > 0 && st + ch.d_qty > 0 ? Math.max(0, Math.round((Math.max(0, st) * money(p.cost_price) + ch.d_total) / Math.max(ns, 0.001))) : money(p.cost_price);
    ops.products.push(forWrite(Object.assign({}, p, { stock: ns, cost_price: nc }), p.id));
    ops.purchases.push(forWrite({
      purchase_date: jkDate(), supplier: ch.supplier, product_id: p.id, name: str(p.name), qty: ch.d_qty, cost_price: ch.cost_price, total: ch.d_total,
      note: ('KOREKSI ' + no + ': ' + fmtN(ch.from_qty) + '→' + fmtN(ch.to_qty) + ' | ' + str(reason)).slice(0, 500), user: byName, photo_id: '', exp_date: '',
      purchase_no: no, match_status: 'koreksi', match_notes: str(reason).slice(0, 300)
    }, -1));
    const o = { product_id: p.id, stock: ns };
    if (costOk()) o.cost_price = nc;
    out.push(o);
  });
  return out;
}
// ---- Payments in / out, matched with the transfer slip, allocated to invoices / goods-in notes (v13) ----
const partyPayments = rows('Get Party Payments');
function payAlloc(p) { let a1 = []; try { a1 = JSON.parse(p.alloc || '[]'); } catch (e) { a1 = []; } return Array.isArray(a1) ? a1 : []; }
function payDir(p) { return str(p.direction) || 'in'; }
// Open documents of a party: customer → sales with debt; supplier → goods-in notes. paid = allocations of other payments.
function partyDocs(partyType, key, excludePayId) {
  const docs = {};
  if (partyType === 'customer') {
    rows('Get Party Sales').filter(function (x) { return Number(x.customer_id) === Number(key) && x.status !== 'void' && money(x.debt_amount) > 0; })
      .forEach(function (x) { docs[x.invoice_no] = { ref: x.invoice_no, date: str(x.sale_date), total: money(x.debt_amount), paid: 0 }; });
  } else {
    rows('Get Party Purchases').filter(function (x) { return str(x.supplier) === key; }).forEach(function (x) {
      const ref = str(x.purchase_no) || ('PB-' + str(x.purchase_date));
      if (!docs[ref]) docs[ref] = { ref: ref, date: str(x.purchase_date), total: 0, paid: 0 };
      docs[ref].total += money(x.total);
      if (str(x.pay_status) === 'tempo' && str(x.due_date)) docs[ref].due_date = str(x.due_date); // v65: the agreed date
      if (str(x.purchase_date) < docs[ref].date) docs[ref].date = str(x.purchase_date);
    });
  }
  partyPayments.forEach(function (p) {
    if (excludePayId && p.pay_id === excludePayId) return;
    const mine = partyType === 'customer' ? (Number(p.customer_id) === Number(key) && payDir(p) === 'in') : (str(p.supplier) === key && payDir(p) === 'out');
    if (!mine) return;
    payAlloc(p).forEach(function (a1) { if (docs[a1.ref]) docs[a1.ref].paid += money(a1.amount); });
  });
  Object.keys(docs).forEach(function (k) { docs[k].remaining = Math.max(0, docs[k].total - docs[k].paid); });
  return docs;
}
function checkAlloc(list, docs, amount) {
  const out = [];
  let sum = 0;
  const seen = {};
  for (let i = 0; i < (Array.isArray(list) ? list.slice(0, 50) : []).length; i++) {
    const a1 = list[i] || {};
    const ref = str(a1.ref || a1.invoice_no || a1.purchase_no), amt = money(a1.amount);
    if (!ref || !(amt > 0)) return { error: 'Alokasi tidak valid' };
    if (!docs[ref]) return { error: 'Faktur / nota tidak ditemukan untuk pihak ini: ' + ref };
    if (seen[ref]) return { error: 'Faktur dobel di alokasi: ' + ref };
    seen[ref] = true;
    if (amt > docs[ref].remaining) return { error: 'Alokasi ' + ref + ' melebihi sisa (' + docs[ref].remaining + ')' };
    sum += amt;
    out.push({ ref: ref, amount: amt });
  }
  if (sum > amount) return { error: 'Total alokasi melebihi jumlah pembayaran' };
  return { alloc: out, sum: sum };
}
/* v65 (owner 2026-10-20: «عند استقبال البضاعة و التأكد منها من الموظف، المدير و المحاسب يصادق عليها و يكتب هل تم الدفع و بأي وسيلة دفع او
   تاريخ الدفع المتفق عليه و يدخل في المصاريف او الدين»): a goods-in note confirmed "on credit" carries its agreed date on its lines
   (pay_status 'tempo', due_date); once supplier payments cover the whole note it becomes 'lunas' with the day it was paid. */
const INTERNAL_SUPPLIERS = ['STOK OPNAME', 'PENYESUAIAN STOK', 'KEMAS ULANG'];
function markNotesPaid(docs, alloc, payDate) {
  const left = {};
  alloc.forEach(function (a1) { if (docs[a1.ref]) left[a1.ref] = docs[a1.ref].remaining - money(a1.amount); });
  rows('Get Party Purchases').forEach(function (r) {
    const ref = str(r.purchase_no);
    if (left[ref] === undefined || left[ref] > 0 || str(r.pay_status) === 'lunas' || !str(r.check_status)) return;
    ops.purchases.push(forWrite(Object.assign({}, r, { pay_status: 'lunas', paid_at: payDate }), r.id));
  });
}
function noteDue(rowsOfNote, today) {
  const r0 = rowsOfNote[0] || {}, due = str(r0.due_date);
  return { purchase_no: str(r0.purchase_no), supplier: str(r0.supplier), purchase_date: str(r0.purchase_date), due_date: due, days: due ? Math.round((Date.parse(due) - Date.parse(today)) / 86400000) : 0,
    total: rowsOfNote.reduce(function (a1, r) { return a1 + money(r.total); }, 0) };
}
function allocStatus(amount, chk, docs) {
  if (!chk.alloc.length) return 'belum_dialokasi';
  if (chk.alloc.some(function (a1) { return docs[a1.ref].remaining - a1.amount > 0; })) return 'sebagian';
  if (chk.sum < amount) return 'lebih';
  return 'lunas';
}
/* v68 (owner 2026-10-20: «نعم يسجله الكاشير ويأخذ صورة للسيارة أو ما دفع له ويكتب التفاصيل بالوقت متى وكيف ولماذا دفع هذا المبلغ. يكتب في مصاريف
   الكاشير التي دفعها وخرجت من الكاشير، ويقوم التطبيق بوضعها في المكان المناسب في الإدارة المالية»): cash the cashier paid from his own drawer
   when the goods arrived is recorded with the goods-in note in the SAME save_purchase (one request, one D1 batch: all or nothing). Why decides
   where it goes: the goods' price ('barang', cash on delivery) = a supplier payment (tunai, [dari kas]) allocated to the new note — a note
   paid in full is 'lunas' at once but still waits for the manager's / accountant's confirmation, which then records no second payment;
   a delivery fee, porters or anything else = a cashier expense from the drawer (as save_expense). Either way: the drawer's cash out + a
   move, a photo (the car, the receipt or what was paid), the cashier's note, the time, one notice to the owner / manager / accountant;
   the note keeps the summary (drawer_pay) for its history and its confirmation. */
const DRAWER_PURPOSES = { barang: 'Bayar barang (ke pemasok/sopir)', ongkir: 'Ongkos kirim / sopir', kuli: 'Bongkar muat / kuli', lain: 'Lainnya' };
const DRAWER_EXP_CAT = { ongkir: 'transport', kuli: 'transport', lain: 'lain' }; // the existing expense categories (save_expense)
function drawerPayIn(x) {
  if (!myShift) return { error: 'SHIFT_REQUIRED', message: 'Buka laci kasir (shift) dulu untuk mencatat uang yang keluar dari laci' };
  const amount = money(x.amount), purpose = Object.prototype.hasOwnProperty.call(DRAWER_PURPOSES, x.purpose) ? x.purpose : '';
  if (!(amount > 0)) return { error: 'INVALID', message: 'Jumlah yang dibayar dari laci tidak valid' };
  if (!purpose) return { error: 'INVALID', message: 'Pilih untuk apa uang laci dibayar' };
  const note = str(x.note).replace(/\s+/g, ' ').slice(0, 200);
  if (!note) return { error: 'INVALID', message: 'Tulis kenapa / untuk apa uang laci dibayar' };
  const photoId = str(x.photo_id).slice(0, 40);
  if (!photoId) return { error: 'INVALID', message: 'Foto wajib: mobil, nota atau yang dibayar' };
  const ph = rows('Get Pay Photo').find(function (r) { return r.photo_id === photoId; });
  if (!ph || ['biaya', 'bayar'].indexOf(str(ph.kind)) < 0) return { error: 'INVALID', message: 'Foto pembayaran dari laci tidak ditemukan' };
  const sup = str(data.supplier);
  if (purpose === 'barang' && (!sup || INTERNAL_SUPPLIERS.indexOf(sup.toUpperCase()) >= 0)) return { error: 'INVALID', message: 'Nama pemasok wajib untuk bayar barang dari laci' };
  return { amount: amount, purpose: purpose, note: note, photo_id: photoId };
}
/** Writes the drawer payment of the new note `no` (its lines are in ops.purchases): payment or expense, the shift, the note's summary. */
function drawerPayApply(dp, no) {
  const lines = ops.purchases.filter(function (r) { return r.purchase_no === no; });
  const total = lines.reduce(function (a1, r) { return a1 + money(r.total); }, 0), known = lines.every(function (r) { return money(r.cost_price) > 0; });
  if (dp.purpose === 'barang' && known && dp.amount > total) return { error: 'INVALID', message: 'Bayar barang dari laci ' + rpTxt(dp.amount) + ' melebihi total nota ' + rpTxt(total) };
  const nowIso = new Date().toISOString(), today = jkDate(), sup = str(data.supplier), label = DRAWER_PURPOSES[dp.purpose];
  const sh = Object.assign({}, myShift, { cash_out: money(myShift.cash_out) + dp.amount });
  const info = { amount: dp.amount, purpose: dp.purpose, note: dp.note, by: me.name, at: nowIso, photo_id: dp.photo_id };
  let pay = null, exp = null, full = false;
  if (dp.purpose === 'barang') {
    const alloc = Math.min(dp.amount, total);
    full = total > 0 && alloc >= total;
    pay = {
      pay_id: 'PY' + rand(7), pay_date: today, pay_time: nowIso, direction: 'out', party_type: 'supplier', customer_id: 0, customer_name: '', supplier: sup,
      amount: dp.amount, method: 'tunai', account_id: '', slip_date: '', bank: '', transfer_ref: '', proof_photo_id: dp.photo_id,
      alloc: JSON.stringify(alloc > 0 ? [{ ref: no, amount: alloc }] : []), match_status: alloc <= 0 ? 'belum_dialokasi' : alloc < total ? 'sebagian' : alloc < dp.amount ? 'lebih' : 'lunas',
      note: ('Barang masuk ' + no + ' dibayar tunai oleh kasir ' + me.name + ' [dari kas] | ' + dp.note).slice(0, 500), cashier: me.name
    };
    ops.payments.push(forWrite(pay, -1));
    addMove(sh, 'out', dp.amount, 'Bayar pemasok ' + sup + ' (' + no + ')');
    info.pay_id = pay.pay_id;
    logAct('bayar_keluar', 'Bayar pemasok ' + sup + ' Rp ' + dp.amount + ' (tunai, dari kas ' + me.name + ' saat barang masuk) untuk ' + no + (alloc > 0 ? ' Rp ' + alloc : ' — belum dialokasi') + ' | ' + dp.note, pay.pay_id, dp.amount, 'info');
  } else {
    exp = {
      expense_date: today, category: DRAWER_EXP_CAT[dp.purpose], amount: dp.amount, note: ('Barang masuk ' + no + ' — ' + label + ': ' + dp.note).slice(0, 500), user: me.name,
      photo_id: dp.photo_id, paid_from: 'kas', lines: '', check_status: '', request_id: '', checked_by: ''
    };
    ops.expenses.push(forWrite(exp, -1));
    addMove(sh, 'out', dp.amount, 'Pengeluaran ' + exp.category + ': ' + exp.note);
    info.category = exp.category;
    logAct('biaya', 'Pengeluaran ' + exp.category + ' Rp ' + dp.amount + ': ' + exp.note + ' (kas)', '', dp.amount, 'info');
  }
  ops.shifts.push(forWrite(sh, myShift.id));
  const json = JSON.stringify(info);
  lines.forEach(function (r) { r.drawer_pay = json; if (full) { r.pay_status = 'lunas'; r.pay_method = 'tunai'; r.paid_at = today; } });
  notify(['owner', 'manager', 'akuntan'].filter(function (x) { return x !== role; }), 'Tunai dari laci ' + me.name + ' ' + rpTxt(dp.amount) + ' saat barang masuk ' + no + (sup ? ' dari ' + sup : '') +
    ' — ' + label + ': "' + dp.note + '" (' + wibStamp(nowIso) + ', foto terlampir) — ' + (pay ? 'dicatat sebagai pembayaran ke pemasok' + (full ? ', nota lunas (tetap menunggu konfirmasi)' : total > 0 && dp.amount < total ? ', sisa ' + rpTxt(total - dp.amount) : '')
    : 'dicatat sebagai pengeluaran ' + exp.category + ' dari laci'), 'info');
  return { purpose: dp.purpose, amount: dp.amount, at: nowIso, full: full, payment: pay ? payOut(pay) : null, expense: exp ? Object.assign({ id: null }, exp) : null, shift: shiftOut(sh) };
}
/** The drawer payment a note's lines carry (v68), or null. */
function drawerPayOf(lines) {
  for (let i = 0; i < lines.length; i++) {
    let o = null;
    try { o = JSON.parse(str(lines[i].drawer_pay) || 'null'); } catch (e) { o = null; }
    if (o && typeof o === 'object' && money(o.amount) > 0) return o;
  }
  return null;
}
function slipCheck(amount) {
  // A payment with a photographed slip must have the slip's amount (or a reason).
  if (!str(data.photo_id)) return null;
  const ph = rows('Get Photo').find(function (x) { return x.photo_id === str(data.photo_id); });
  if (!ph || ph.kind !== 'bayar') return { fail: fail('INVALID', 'Foto bukti pembayaran tidak ditemukan') };
  let ex = {};
  try { ex = JSON.parse(ph.extracted || '{}'); } catch (e) { ex = {}; }
  const slip = ex.amount === null || ex.amount === undefined || !isFinite(Number(ex.amount)) ? null : money(ex.amount);
  if (slip !== null && slip !== amount && !str(data.mismatch_reason)) {
    Object.keys(ops).forEach(function (k) { ops[k] = []; });
    return { fail: done({ ok: false, error: 'MISMATCH', message: 'Jumlah tidak sama dengan bukti transfer: input ' + amount + ', bukti ' + slip, slip_amount: slip, extracted: ex }) };
  }
  return { slip: slip, ex: ex };
}
function dupRef(ref) { return str(ref) && partyPayments.some(function (p) { return str(p.transfer_ref) && str(p.transfer_ref).toLowerCase() === str(ref).toLowerCase(); }); }
function payOut(p) { const o = clean(p); o.alloc = payAlloc(p); return o; }
// Company bank accounts (settings.bank_accounts: [{id, bank, account_no, holder, active}]); bank payments name the account used.
function bankAccounts() { const a1 = readSettings().bank_accounts; return Array.isArray(a1) ? a1.filter(function (x) { return x && str(x.id); }) : []; }
function payAccount(method) {
  if (method !== 'transfer' && method !== 'qris') return '';
  const accs = bankAccounts();
  const want = str(data.account_id);
  if (want && accs.some(function (x) { return str(x.id) === want; })) return want;
  const fromSlip = slipAccount(slipEx(), ['pay_supplier', 'record_transfer'].indexOf(req.action) >= 0 ? 'out' : 'in'); // v57
  if (fromSlip) return fromSlip;
  const act = accs.filter(function (x) { return x.active !== false; });
  return act.length ? str(act[0].id) : '';
}
// v57 (owner 2026-10-15: «عندما يتم عملية التحويل البنكي يقع التقاط الصورة للتحويل البنكي والتطبيق مباشرة يتعرف على أي نوع البنك ويصنفها
// حسب الصورة»): the store account a transfer slip shows — money in: the receiver's account, money out: the sender's. First by the
// account number (a slip often hides all but the last digits), then by the bank's name when only one active store account is at that
// bank; '' when the slip does not tell.
const BANK_ALIASES = [['bca', 'mybca', 'klikbca', 'bank central asia'], ['bri', 'brimo', 'bank rakyat indonesia'], ['mandiri', 'livin'], ['bni', 'bank negara indonesia'],
  ['bsi', 'bank syariah indonesia'], ['cimb', 'octo'], ['permata'], ['danamon'], ['btn', 'bank tabungan negara'], ['jago'], ['seabank'], ['dana'], ['ovo'], ['gopay'], ['shopeepay']];
function bankKey(name) {
  const n = ' ' + str(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  if (!n.trim()) return '';
  for (let i = 0; i < BANK_ALIASES.length; i++) if (BANK_ALIASES[i].some(function (al) { return n.indexOf(' ' + al + ' ') >= 0; })) return BANK_ALIASES[i][0];
  return n.replace(/\s+/g, '');
}
function slipAccount(ex, dir) {
  if (!ex || typeof ex !== 'object') return '';
  const accs = bankAccounts().filter(function (x) { return x.active !== false; });
  const no = str(dir === 'out' ? ex.sender_account : ex.receiver_account), bank = dir === 'out' ? str(ex.sender_bank) || str(ex.bank) : str(ex.receiver_bank);
  const all = no.replace(/\D/g, ''), tail = (no.match(/(\d+)\D*$/) || [])[1] || '';
  if (all.length >= 3) {
    const hit = accs.filter(function (x) { const a = str(x.account_no).replace(/\D/g, ''); return a && (a === all || (tail.length >= 3 && /[^\d\s.-]/.test(no) && a.slice(-tail.length) === tail)); });
    if (hit.length === 1) return str(hit[0].id);
  }
  const k = bankKey(bank);
  if (k) { const hb = accs.filter(function (x) { return bankKey(x.bank) === k; }); if (hb.length === 1) return str(hb[0].id); }
  return '';
}
/** The slip read for this request's photo (data.photo_id, kind 'bayar'), or null. */
function slipEx() {
  if (!str(data.photo_id)) return null;
  const ph = rows('Get Photo').find(function (x) { return x.photo_id === str(data.photo_id); });
  if (!ph || ph.kind !== 'bayar') return null;
  try { return JSON.parse(ph.extracted || '{}'); } catch (e) { return null; }
}
function dayNum(d) { return Math.round(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / 86400000); }

// ---- Monthly bank statement vs payments recorded in the app (v14) ----
function periodRange(period) {
  const y = Number(period.slice(0, 4)), m = Number(period.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: period + '-01', to: period + '-' + (last < 10 ? '0' : '') + last };
}
function reconcile(lines, accountId, period) {
  const pr = periodRange(period);
  const pays = rows('Get Range Payments').filter(function (p) {
    return (p.method === 'transfer' || p.method === 'qris') && (!str(p.account_id) || str(p.account_id) === accountId);
  });
  const used = {};
  lines.forEach(function (l) { if (l.status === 'manual' && l.pay_id) used[l.pay_id] = true; });
  const out = lines.filter(function (l) { return l.status !== 'dihapus'; }).map(function (l) {
    const r = { line_id: l.line_id, seq: l.seq, line_date: l.line_date, description: l.description, amount: money(l.amount), ref: l.ref, balance: l.balance, note: str(l.note) };
    if (l.status === 'manual' || l.status === 'diabaikan') return Object.assign(r, { status: l.status, pay_id: str(l.pay_id), diff_days: 0 });
    const dir = money(l.amount) > 0 ? 'in' : 'out', abs = Math.abs(money(l.amount));
    const text = (str(l.description) + ' ' + str(l.ref)).toLowerCase();
    let best = null;
    pays.forEach(function (p) {
      if (used[p.pay_id] || payDir(p) !== dir) return;
      const refHit = !!(str(p.transfer_ref) && str(p.transfer_ref).length >= 4 && text.indexOf(str(p.transfer_ref).toLowerCase()) >= 0);
      const diff = Math.abs(dayNum(l.line_date) - dayNum(p.pay_date));
      const same = money(p.amount) === abs;
      if (!same && !refHit) return;
      if (same && !refHit && diff > 3) return;
      const sc = (refHit ? 0 : 10) + (same ? 0 : 100) + diff;
      if (!best || sc < best.sc) best = { sc: sc, p: p, diff: diff, same: same };
    });
    if (!best) return Object.assign(r, { status: 'tidak_tercatat', pay_id: '', diff_days: null });
    used[best.p.pay_id] = true;
    return Object.assign(r, { status: !best.same ? 'beda_jumlah' : (best.diff <= 1 ? 'cocok' : 'beda_tanggal'), pay_id: best.p.pay_id, diff_days: best.diff,
      pay_amount: money(best.p.amount), pay_date: str(best.p.pay_date), party: str(best.p.customer_name) || str(best.p.supplier) });
  });
  const missing = pays.filter(function (p) { return !used[p.pay_id] && str(p.pay_date) >= pr.from && str(p.pay_date) <= pr.to; }).map(payOut);
  const inPeriod = pays.filter(function (p) { return str(p.pay_date) >= pr.from && str(p.pay_date) <= pr.to; });
  const sum = function (arr, f) { return arr.reduce(function (a1, x) { return a1 + f(x); }, 0); };
  const counts = {};
  out.forEach(function (x) { counts[x.status] = (counts[x.status] || 0) + 1; });
  return {
    lines: out, missing: missing, counts: counts,
    totals: {
      statement_in: sum(out, function (x) { return x.amount > 0 ? x.amount : 0; }), statement_out: sum(out, function (x) { return x.amount < 0 ? -x.amount : 0; }),
      recorded_in: sum(inPeriod, function (p) { return payDir(p) === 'in' ? money(p.amount) : 0; }), recorded_out: sum(inPeriod, function (p) { return payDir(p) === 'out' ? money(p.amount) : 0; })
    }
  };
}
function reconText(acc, period, rep) {
  const c = rep.counts;
  return 'Rekening ' + str(acc.bank) + ' ' + str(acc.account_no) + ' ' + period + ': ' + rep.lines.length + ' baris — cocok ' + ((c.cocok || 0) + (c.manual || 0)) +
    ', beda tanggal ' + (c.beda_tanggal || 0) + ', beda jumlah ' + (c.beda_jumlah || 0) + ', tidak tercatat di aplikasi ' + (c.tidak_tercatat || 0) +
    ', diabaikan ' + (c.diabaikan || 0) + ', tercatat tapi tidak ada di rekening ' + rep.missing.length;
}
function fixSummary(no, changes) { return 'Koreksi barang masuk ' + no + ': ' + changes.map(function (c) { return c.name + ' ' + fmtN(c.from_qty) + '→' + fmtN(c.to_qty) + (c.d_total ? ' (Rp ' + c.from_total + '→' + c.to_total + ')' : ''); }).join('; '); }

// ---- v38 (owner 2026-10-12: «المالك يصله إشعار فقط، والمدير والمحاسب يوافق على الكمية والعملية كلها، والكاشير هو الذي يطلب القيام بها، لكن
// يجب التأكد: ممكن 2 كاشير يقوم بنفس الطلب والتعليب، انتبه منها»): in-shop repacking. The cashier REQUESTS (request_repack, nothing moves),
// the manager OR the accountant approves (approval kind 'repack', mgr_akuntan, first decision wins, may correct the quantities), the owner
// only gets notices. One pending request per BULK product at a time (the lock); each request carries a client id (a double tap / retry
// / resend returns the same request); the bulk stock is re-checked at approval; a request pending 24 h or more can be cancelled.
// v39 (owner 2026-10-12: «طلب التعليب لا يحتاج إلى موافقات»): no more requests — the cashier repacks directly (case 'repack') and the
// owner, manager and accountant are told. The approval path below only finishes v38 requests still pending. ----
const REPACK_STALE_MS = 24 * 3600000;
// v39: the same bulk repacked again within this window asks the cashier first: "is this another repack, not the same one?"
const REPACK_RECENT_MS = 2 * 3600000;
// v48 (owner 2026-10-14: «اجعل ايضا هناك مصاريف للتعبية مثلا اختيار الستيكر الغطاء كثير اشياء فاجعل للمدير له خانات يمكن ان يضيفها
// للتكلفة التعبية»): the pack's materials (sticker, lid, jar, …) with their cost PER PACK, set by the manager / owner in the repack
// setup and stored on the pack product (repack_costs, JSON [{n, c}]). Every repack adds them × packs made to the packaging cost,
// so the pack's cost price carries them; anything else (a one-off cost) is still typed in the repack form.
const REPACK_COSTS_MAX = 12;
// v50 (owner 2026-10-15: «عندما نختار مثلا الستيكر أو التوبليس … لا يمكن كتابة شيء بعد كلمة توبليس أو ستيكر … فهي تكون عنصر للاختيار بس
// وليس مكان للكتابة»): the materials are a LIST the manager keeps (setting repack_materials [{n, c}] = name + price per piece); a
// pack's materials are CHOSEN from it with how many pieces go in one pack ([{n, q, c}], c = price × q when saved). The cost of a
// material on the list always follows the list's price; a v48 line typed before the list ({n, c}) keeps its own cost.
const REPACK_MAT_MAX = 60;
var matCache = null; // read once per request (the settings do not change while it runs)
function matCatalog() {
  if (matCache) return matCache;
  const a = readSettings().repack_materials;
  matCache = (Array.isArray(a) ? a : []).map(function (x) { return { name: str(x && x.n).slice(0, 40), cost: Math.max(0, money(x && x.c)) }; })
    .filter(function (x) { return x.name; }).slice(0, REPACK_MAT_MAX);
  return matCache;
}
// v56 the supplier directory: one entry per supplier name (the name is the key the goods-in notes and payments already use)
const SUP_DIR_MAX = 500;
function supDir() {
  const a = readSettings().supplier_dir;
  return (Array.isArray(a) ? a : []).filter(function (x) { return x && str(x.n); }).slice(0, SUP_DIR_MAX);
}
function matPrice(name) { const k = str(name).toLowerCase(); const m = matCatalog().find(function (x) { return x.name.toLowerCase() === k; }); return m ? m.cost : null; }
function repackCostsOf(p) {
  let a = [];
  try { a = JSON.parse(str(p && p.repack_costs) || '[]'); } catch (e) { a = []; }
  const own = (Array.isArray(a) ? a : []).map(function (x) {
    const name = str(x && x.n).slice(0, 40), q = num(x && x.q) > 0 ? Math.round(num(x.q) * 1000) / 1000 : 1, price = matPrice(name);
    return { name: name, qty: q, cost: price === null ? Math.max(0, money(x && x.c)) : Math.round(price * q) };
  }).filter(function (x) { return x.name; }).slice(0, REPACK_COSTS_MAX);
  // v63: + the materials received for this pack at goods-in, at their cost price from the goods-in notes
  return own.concat(packMaterials(p).map(function (x) { return { name: str(x.m.name), qty: x.q, cost: Math.round(money(x.m.cost_price) * x.q), pid: x.m.id, stock: num(x.m.stock) }; }));
}
/** v50: a pack's materials chosen from the list ([{name, qty}]) → the stored JSON, or {error}. */
function repackMatsIn(list) {
  if (!Array.isArray(list)) return { error: 'Daftar bahan kemasan tidak valid' };
  const cat = matCatalog(), out = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {}, k = str(x.name).toLowerCase();
    if (!k) continue;
    const m = cat.find(function (c) { return c.name.toLowerCase() === k; });
    if (!m) return { error: 'Bahan "' + str(x.name).slice(0, 40) + '" tidak ada di daftar bahan kemasan — tambahkan dulu ke daftar' };
    const q = x.qty === undefined || x.qty === null || x.qty === '' ? 1 : Number(x.qty);
    if (!isFinite(q) || q <= 0 || q > 1000) return { error: 'Jumlah ' + m.name + ' per kemasan tidak valid' };
    if (out.some(function (o) { return o.n.toLowerCase() === k; })) return { error: m.name + ' dipilih dua kali' };
    out.push({ n: m.name, q: Math.round(q * 1000) / 1000, c: Math.round(m.cost * q) });
  }
  if (out.length > REPACK_COSTS_MAX) return { error: 'Paling banyak ' + REPACK_COSTS_MAX + ' bahan kemasan' };
  return { json: out.length ? JSON.stringify(out) : '', list: out };
}
function repackCostPer(p) { return repackCostsOf(p).reduce(function (t, x) { return t + x.cost; }, 0); }
// v63 (owner 2026-10-20: «عند استقبال أي بضاعة تدخل إلى المحل يتم كتابة ثمنها ونوعها ولأي شيء تستعمل … ستيكر عجوة 250 غرام … يتم إدخاله
// عند استقبال البضاعة من الموظف الاستقبال أو الكاشير … أو أيضا العلبة التي يتم فيها التعليب»): a packaging material (sticker, jar, lid …) is
// a product of the category "Bahan kemasan", received like any goods — its price per piece is its cost price from the goods-in
// notes — and when it is first received the receiver writes what it is used for: which pack(s), how many pieces a pack (use_for,
// JSON [{p: pack id, q}]). A pack's cost then carries each of its materials at the material's current cost price, a confirmed
// repack takes the pieces used out of the material's stock, and a material is never sold.
const MATERIAL_CAT = 'Bahan kemasan';
const USE_FOR_MAX = 20;
function isMaterial(p) { return !!p && str(p.category).toLowerCase() === MATERIAL_CAT.toLowerCase(); }
function useForOf(p) {
  let a = [];
  try { a = JSON.parse(str(p && p.use_for) || '[]'); } catch (e) { a = []; }
  return (Array.isArray(a) ? a : []).map(function (x) { return { p: Number(x && x.p), q: num(x && x.q) > 0 ? Math.round(num(x.q) * 1000) / 1000 : 1 }; })
    .filter(function (x) { return x.p > 0; });
}
/** The materials received for this pack, each with its pieces per pack. */
function packMaterials(pack) {
  if (!pack) return [];
  return products.filter(function (m) { return isMaterial(m) && m.active !== false; }).map(function (m) {
    const u = useForOf(m).find(function (x) { return String(x.p) === String(pack.id); });
    return u ? { m: m, q: u.q } : null;
  }).filter(Boolean);
}
/** use_for typed on a material ([{pack_id, qty}]) → the stored JSON ('' = none), or {error}: only shop-made packs. */
function useForIn(list) {
  if (!Array.isArray(list)) return { error: 'Pilih kemasan yang memakai bahan ini' };
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {}, pk = productById[String(x.pack_id)];
    if (!pk || !(num(pk.repack_from) > 0)) return { error: 'Kemasan tidak ditemukan (pilih dari daftar kemasan kemas ulang)' };
    const q = x.qty === undefined || x.qty === null || x.qty === '' ? 1 : Number(x.qty);
    if (!isFinite(q) || q <= 0 || q > 1000) return { error: 'Jumlah per kemasan untuk ' + str(pk.name) + ' tidak valid' };
    if (out.some(function (o) { return o.p === pk.id; })) continue;
    out.push({ p: pk.id, q: Math.round(q * 1000) / 1000 });
  }
  if (out.length > USE_FOR_MAX) return { error: 'Paling banyak ' + USE_FOR_MAX + ' kemasan' };
  return { json: out.length ? JSON.stringify(out) : '', list: out };
}
/** A confirmed repack of `made` packs takes the pieces used out of each material's stock (never below 0; a shortfall is named).
    Pushes the product writes, a KEMAS ULANG goods row per material, and the new stock into stockOut. */
function useMaterials(pack, made, tag, stockOut, date) {
  const used = [];
  if (!(made > 0)) return used;
  packMaterials(pack).forEach(function (x) {
    const need = Math.round(x.q * made * 1000) / 1000, have = Math.max(0, num(x.m.stock)), take = Math.min(have, need);
    if (take > 0) {
      const left = Math.round((num(x.m.stock) - take) * 1000) / 1000, row = Object.assign({}, x.m, { stock: left });
      if (num(row.shop_stock) > left) row.shop_stock = left;
      ops.products.push(forWrite(row, x.m.id));
      ops.purchases.push(forWrite({ purchase_date: date || jkDate(), supplier: 'KEMAS ULANG', product_id: x.m.id, name: str(x.m.name), qty: -take, cost_price: money(x.m.cost_price), total: 0,
        note: ('→ ' + str(pack.name) + ' x' + fmtN(made) + ' (' + tag + ')').slice(0, 300), user: me.name, photo_id: '', exp_date: '' }, -1));
      stockOut.push({ product_id: x.m.id, stock: left });
      x.m.stock = left;
    }
    used.push({ name: str(x.m.name), need: need, take: take, short: need - take > 1e-9 });
  });
  return used;
}
function materialsText(used) {
  if (!used.length) return '';
  const short = used.filter(function (u) { return u.short; });
  return ' — bahan: ' + used.map(function (u) { return u.name + ' ' + fmtN(u.need); }).join(', ') + (short.length ? ' (STOK KURANG: ' + short.map(function (u) { return u.name + ' ada ' + fmtN(u.take); }).join(', ') + ')' : '');
}
/** The manager's list → the stored JSON ('' = none), or {error}. Empty rows are skipped. */
function repackCostsIn(list) {
  if (!Array.isArray(list)) return { error: 'Daftar bahan kemasan tidak valid' };
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const x = list[i] || {}, raw = str(x.name), c = Number(x.cost === '' || x.cost === undefined || x.cost === null ? 0 : x.cost);
    if (!raw && !c) continue;
    const name = safeName(raw, 40);
    if (!name) return { error: raw ? 'Nama bahan kemasan hanya boleh huruf dan angka (maks. 40)' : 'Nama bahan kemasan wajib diisi' };
    if (!isFinite(c) || c < 0 || c > 10000000) return { error: 'Biaya ' + name + ' tidak valid' };
    out.push({ n: name, c: Math.round(c) });
  }
  if (out.length > REPACK_COSTS_MAX) return { error: 'Paling banyak ' + REPACK_COSTS_MAX + ' bahan kemasan' };
  return { json: out.length ? JSON.stringify(out) : '', list: out };
}
function rpTxt(v) { return 'Rp ' + String(Math.round(Math.abs(num(v)))).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
function repackCostsText(list, unit) {
  if (!list.length) return 'tanpa bahan kemasan';
  const tot = list.reduce(function (t, x) { return t + num(x.c !== undefined ? x.c : x.cost); }, 0);
  return 'bahan kemasan per ' + (unit || 'pcs') + ': ' + list.map(function (x) { const q = num(x.q !== undefined ? x.q : x.qty); return str(x.n || x.name) + (q > 0 && q !== 1 ? ' x' + fmtN(q) : '') + ' ' + rpTxt(x.c !== undefined ? x.c : x.cost); }).join(' + ') + ' = ' + rpTxt(tot);
}
// v72 (owner 2026-10-22: «هناك خطاء في العملية الحسابية» — "Garam Himalaya 1 kg" from "Garam Himalaya 25 Kg" counted in karung was set
// up as 1 karung a pack, so 2 karung planned 2 packs, not 50): a pack's content must match the sizes the two names say
// (shared/measure.js, KMeasure — concatenated before this file by worker/build.js). Names that say no size are not checked.
function sizeStr(v) { return String(Math.round(num(v) * 10000) / 10000); }
/** " (1 kg)" after a content in karung / dus … that matches the names, else '' (a bulk counted in kg / liter says it already). */
function packMeasureTxt(bulk, pack, sz) { const want = KMeasure.size(bulk, pack); return want && KMeasure.fits(sz, want) && !KMeasure.of('', bulk.unit) ? ' (' + KMeasure.text(KMeasure.of(pack.name, pack.unit)) + ')' : ''; }
/** null when the content fits the names; otherwise the refusal (SIZE_MISMATCH, with `want`: the content the names give). */
function sizeBad(bulk, pack, sz, atStart) {
  const want = KMeasure.size(bulk, pack);
  if (!want || KMeasure.fits(sz, want)) return null;
  const pu = str(pack.unit) || 'pcs', bu = str(bulk.unit), m = KMeasure.text(KMeasure.of(pack.name, pack.unit));
  const bm = KMeasure.of('', bulk.unit) ? '' : ' (' + KMeasure.text(KMeasure.of(bulk.name, bulk.unit)) + ' per ' + bu + ')';
  const what = str(pack.name) + ' (' + m + ') dari ' + str(bulk.name) + bm + ' = ' + sizeStr(want) + ' ' + bu + ' per ' + pu;
  Object.keys(ops).forEach(function (k) { ops[k] = []; });
  return done({ ok: false, error: 'SIZE_MISMATCH', want: want, message: atStart
    ? 'Isi kemasan salah di pengaturan: tercatat ' + sizeStr(sz) + ' ' + bu + ' per ' + pu + ', seharusnya ' + what + '. Manajer memperbaikinya dulu (Gudang → Kemas ulang → Ubah).'
    : 'Isi per kemasan tidak cocok dengan nama: ' + what + ', bukan ' + sizeStr(sz) + ' ' + bu + '. Tulis ' + m + ' (atau ' + sizeStr(want) + ').' });
}
/** The pack product, its bulk product and the quantities (packs made; bulk used = packs × size unless typed). */
function repackPlan(toId, toQtyIn, fromQtyIn) {
  const to = productById[String(toId)];
  if (!to) return { error: fail('NOT_FOUND', 'Produk kemasan tidak ditemukan') };
  const from = num(to.repack_from) > 0 ? productById[String(to.repack_from)] : null;
  if (!from || !(num(to.repack_qty) > 0)) return { error: fail('INVALID', 'Produk ini belum diatur sebagai kemasan ulang (asal curah + isi per kemasan)') };
  const bad = sizeBad(from, to, num(to.repack_qty), true); // v72
  if (bad) return { error: bad };
  const toQty = Math.round(num(toQtyIn) * 1000) / 1000;
  if (!(toQty > 0)) return { error: fail('INVALID', 'Jumlah kemasan jadi tidak valid') };
  const size = num(to.repack_qty);
  const fromQty = fromQtyIn === undefined || fromQtyIn === null || fromQtyIn === '' ? Math.round(toQty * size * 1000) / 1000 : Math.round(num(fromQtyIn) * 1000) / 1000;
  if (!(fromQty > 0)) return { error: fail('INVALID', 'Jumlah curah yang dipakai tidak valid') };
  const expected = Math.round(fromQty / size * 1000) / 1000;
  return { to: to, from: from, toQty: toQty, fromQty: fromQty, size: size, expected: expected,
    yield_pct: expected > 0 ? Math.round(toQty / expected * 1000) / 10 : 0, loss_qty: Math.round((fromQty - toQty * size) * 1000) / 1000 };
}
function repackText(pl) { return str(pl.from_name) + ' ' + fmtN(pl.from_qty) + ' ' + str(pl.from_unit) + ' → ' + str(pl.to_name) + ' x' + fmtN(pl.to_qty) + ' (hasil ' + pl.yield_pct + '%, susut ' + fmtN(pl.loss_qty) + ' ' + str(pl.from_unit) + ')'; }
/** Moves the stock bulk → packs and records it (pos_repacks + two KEMAS ULANG goods rows + the activity line). */
function applyRepack(P, o) {
  const from = P.from, to = P.to, toQty = P.toQty, fromQty = P.fromQty;
  costWhy = { source: 'kemas', note: 'dari ' + str(from.name) }; // v86
  const matCost = Math.round(repackCostPer(to) * toQty); // v48: the pack's materials (sticker, lid …) × packs made
  const packCost = Math.max(0, money(o.packaging_cost)) + matCost;
  const unitCost = Math.round((fromQty * money(from.cost_price) + packCost) / toQty);
  const date = isDate(o.date) ? o.date : jkDate();
  const fromNew = Math.round((num(from.stock) - fromQty) * 1000) / 1000;
  const oldTo = Math.max(0, num(to.stock));
  const toNew = Math.round((num(to.stock) + toQty) * 1000) / 1000;
  const toCost = oldTo + toQty > 0 ? Math.round((oldTo * money(to.cost_price) + toQty * unitCost) / (oldTo + toQty)) : unitCost;
  ops.products.push(forWrite(Object.assign({}, from, { stock: fromNew }), from.id));
  ops.products.push(forWrite(Object.assign({}, to, { stock: toNew, cost_price: toCost }), to.id));
  const user = str(o.user) || me.name;
  const rp = {
    repack_id: 'RP' + rand(6), repack_date: date, repack_time: new Date().toISOString(), user: user,
    from_product_id: from.id, from_name: str(from.name), from_unit: str(from.unit), from_qty: fromQty,
    to_product_id: to.id, to_name: str(to.name), to_unit: str(to.unit), to_qty: toQty, pack_size: P.size,
    expected_qty: P.expected, yield_pct: P.yield_pct, loss_qty: P.loss_qty, packaging_cost: packCost, unit_cost: unitCost, materials_cost: matCost,
    exp_date: isDate(o.exp_date) ? o.exp_date : '', note: str(o.note).slice(0, 300),
    // v38: who asked (a cashier's request) and who approved it; empty for a direct repack by the owner / manager
    requested_by: str(o.requested_by), approved_by: str(o.approved_by), request_id: str(o.request_id),
    client_id: str(o.client_id) // v39: the form's id (a resend is recorded once)
  };
  ops.repacks.push(forWrite(rp, -1));
  const tag = rp.repack_id + (rp.requested_by ? ', diminta ' + rp.requested_by + ', disetujui ' + rp.approved_by : '');
  ops.purchases.push(forWrite({ purchase_date: date, supplier: 'KEMAS ULANG', product_id: from.id, name: str(from.name), qty: -fromQty, cost_price: money(from.cost_price), total: 0,
    note: ('→ ' + str(to.name) + ' x' + toQty + ' (' + tag + ') ' + rp.note).trim(), user: user, photo_id: '', exp_date: '' }, -1));
  ops.purchases.push(forWrite({ purchase_date: date, supplier: 'KEMAS ULANG', product_id: to.id, name: str(to.name), qty: toQty, cost_price: unitCost, total: 0,
    note: ('dari ' + str(from.name) + ' ' + fromQty + ' ' + str(from.unit) + ' (' + tag + ') ' + rp.note).trim(), user: user, photo_id: '', exp_date: rp.exp_date }, -1));
  const stock = [{ product_id: from.id, stock: fromNew }, { product_id: to.id, stock: toNew }];
  if (role === 'owner') stock[1].cost_price = toCost;
  const mats = useMaterials(to, toQty, rp.repack_id, stock, date); // v63: the stickers / jars used leave their stock
  rp.materials_used = materialsText(mats);
  logAct('kemas_ulang', 'Kemas ulang ' + repackText(rp) + (rp.requested_by ? ' — diminta ' + rp.requested_by + ', disetujui ' + rp.approved_by : '') + rp.materials_used, rp.repack_id, 0, o.level || (rp.yield_pct < 95 || mats.some(function (u) { return u.short; }) ? 'warn' : 'info'));
  delete rp.materials_used;
  const out = Object.assign({}, rp);
  if (role !== 'owner') { delete out.unit_cost; delete out.packaging_cost; delete out.materials_cost; }
  return { rp: rp, out: out, stock: stock };
}
/** v50: a repack row as each role may see it (the cost figures are the owner's). */
// v67: a repack's costs follow the owner's cost setting (the manager / accountant he lets see costs), like the products' costs
function repackOut(r) { const o = clean(r); if (!costOk()) { delete o.unit_cost; delete o.packaging_cost; delete o.materials_cost; delete o.bulk_cost; } return o; }
/** The pending repack request that holds the lock on this bulk product (one at a time). */
function pendingRepackFor(fromId) { return approvalRows.find(function (a) { return a.kind === 'repack' && a.status === 'pending' && str(a.ref) === String(fromId); }) || null; }
function repackBusy(p) {
  let pl = {};
  try { pl = JSON.parse(p.payload || '{}') || {}; } catch (e) { pl = {}; }
  const stale = !(Date.now() - Date.parse(p.created_at) < REPACK_STALE_MS);
  Object.keys(ops).forEach(function (k) { ops[k] = []; });
  return done({ ok: false, error: 'REPACK_PENDING',
    message: 'Sudah ada permintaan kemas ulang ' + str(pl.from_name) + ' oleh ' + str(p.cashier) + ' (' + wibStamp(p.created_at) + ', ' + str(p.request_id) + ': ' + str(pl.to_name) + ' x' + fmtN(pl.to_qty) + ') yang menunggu persetujuan manajer/akuntan. Tunggu keputusannya atau hubungi manajer/akuntan.' +
      (stale ? ' Permintaan itu sudah lebih dari 24 jam: peminta atau manajer/akuntan bisa membatalkannya.' : ''),
    pending: { request_id: str(p.request_id), cashier: str(p.cashier), created_at: str(p.created_at), from_name: str(pl.from_name), to_name: str(pl.to_name), to_qty: num(pl.to_qty), stale: stale } });
}

// ---- Devices: where each phone / tablet / computer running one of the apps is (the app asks the user's consent
// first). Every request may carry data.device = {id, app, label, lat, lng, acc, loc_status, battery}; the row is
// written only when something changed (new device, other user, status, moved > 100 m) or every 10 minutes, so
// location costs no extra executions. device_ping does the same on its own (app open, every 30 min when idle). ----
const deviceRows = rows('Get Devices');
function isCoord(lat, lng) { return isFinite(Number(lat)) && isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180 && !(Number(lat) === 0 && Number(lng) === 0) && lat !== null && lat !== '' && lng !== null && lng !== ''; }
function metres(aLat, aLng, bLat, bLng) {
  const R = 6371000, k = Math.PI / 180, dLat = (bLat - aLat) * k, dLng = (bLng - aLng) * k;
  const x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(aLat * k) * Math.cos(bLat * k) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
}
function deviceTouch(dev, force) {
  if (!dev || typeof dev !== 'object') return null;
  const id = str(dev.id);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
  const ex = deviceRows.find(function (x) { return x.device_id === id; }) || null;
  const now = new Date().toISOString();
  const hasLoc = isCoord(dev.lat, dev.lng);
  const status = ['granted', 'denied', 'unavailable', 'prompt', 'off'].indexOf(dev.loc_status) >= 0 ? dev.loc_status : (hasLoc ? 'granted' : 'unavailable');
  if (ex && !force) {
    const moved = hasLoc && (!isCoord(ex.lat, ex.lng) || metres(num(ex.lat), num(ex.lng), num(dev.lat), num(dev.lng)) > 100);
    const stale = !(Date.parse(ex.last_seen) > Date.now() - 600000);
    if (!moved && !stale && str(ex.user) === me.name && str(ex.loc_status) === status) return ex;
  }
  const row = {
    device_id: id, user: me.name, role: role, app: ['owner', 'kasir', 'sales'].indexOf(dev.app) >= 0 ? dev.app : 'owner',
    label: str(dev.label).slice(0, 60), ua: str(req.ua).slice(0, 300), ip: str(req.ip).slice(0, 60),
    lat: hasLoc ? Math.round(num(dev.lat) * 1e6) / 1e6 : (ex ? num(ex.lat) : 0), lng: hasLoc ? Math.round(num(dev.lng) * 1e6) / 1e6 : (ex ? num(ex.lng) : 0),
    acc: hasLoc ? Math.round(num(dev.acc)) : (ex ? num(ex.acc) : 0), loc_status: status, loc_at: hasLoc ? now : (ex ? str(ex.loc_at) : ''),
    first_seen: ex ? str(ex.first_seen) || now : now, last_seen: now, pings: (ex ? num(ex.pings) : 0) + 1,
    battery: isFinite(Number(dev.battery)) && dev.battery !== null && dev.battery !== '' ? Math.round(Math.min(1, Math.max(0, num(dev.battery))) * 100) / 100 : (ex ? num(ex.battery) : 0)
  };
  ops.devices.push(forWrite(row, ex ? ex.id : -1));
  if (!ex) logAct('perangkat_baru', 'Perangkat baru: ' + (row.label || 'tanpa nama') + ' (' + row.app + ', ' + me.name + ')' + (row.ip ? ' IP ' + row.ip : ''), id, 0, 'info');
  return row;
}
if (req.action !== 'device_ping') deviceTouch(data.device, false);

switch (req.action) {
  case 'login':
    if (viaMaster) logAct('masuk_master', 'Masuk ke akun ' + me.name + ' (' + role + ') dengan kode pemilik', me.name, 0, 'warn');
    return done({ ok: true, user: { name: me.name, role: role }, must_change: me.must_change === true && !viaMaster, via_master: viaMaster, tamper_locked: isLocked(me.name) && role !== 'owner' });

  case 'move_stock': {
    // Warehouse → shelf (to: "toko") or back (to: "gudang"). Moving to the shelf needs the goods in the warehouse first,
    // and warehouse stock only comes from goods-in with the supplier note (or the owner's count / correction).
    const toShop = data.to !== 'gudang';
    const lines = Array.isArray(data.lines) ? data.lines.slice(0, 200) : [];
    if (!lines.length) return fail('INVALID', 'Pilih barang yang dipindah');
    const agg = {};
    for (let i = 0; i < lines.length; i++) {
      const p = productById[String(lines[i] && lines[i].product_id)];
      if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan: ' + (lines[i] && lines[i].product_id));
      const q = Math.round(num(lines[i].qty) * 1000) / 1000;
      if (!(q > 0)) return fail('INVALID', 'Jumlah tidak valid: ' + str(p.name));
      agg[String(p.id)] = Math.round(((agg[String(p.id)] || 0) + q) * 1000) / 1000;
    }
    const short = [], out = [];
    Object.keys(agg).forEach(function (pid) {
      const p = productById[pid], sh = shopOf(p), gd = Math.round((num(p.stock) - sh) * 1000) / 1000, q = agg[pid];
      if (toShop && q > gd + 1e-9) short.push(str(p.name) + ': gudang ' + fmtN(Math.max(0, gd)) + (gd <= 0 ? ' — belum ada barang masuk dengan nota' : ''));
      else if (!toShop && q > sh + 1e-9) short.push(str(p.name) + ': rak ' + fmtN(Math.max(0, sh)));
      else out.push({ p: p, q: q, sh: Math.round((sh + (toShop ? q : -q)) * 1000) / 1000 });
    });
    if (short.length) return fail(toShop ? 'NOT_IN_GUDANG' : 'NOT_ON_SHELF', (toShop ? 'Tidak bisa pindah ke toko — stok gudang kurang: ' : 'Stok rak kurang: ') + short.join('; '));
    out.forEach(function (x) { shopSet[String(x.p.id)] = x.sh; ops.products.push(forWrite(Object.assign({}, x.p), x.p.id)); });
    const note = str(data.note).slice(0, 200);
    logAct('pindah_stok', (toShop ? 'Gudang → toko: ' : 'Toko → gudang: ') + out.map(function (x) { return str(x.p.name) + ' ' + fmtN(x.q) + ' ' + str(x.p.unit); }).join('; ') + (note ? ' | ' + note : ''), '', 0, 'info');
    return done({ ok: true, stock: out.map(function (x) { return { product_id: x.p.id, stock: num(x.p.stock), shop_stock: x.sh, gudang_stock: Math.round((num(x.p.stock) - x.sh) * 1000) / 1000 }; }) });
  }

  case 'change_pin': {
    if (!isHash(data.new_pin_hash)) return fail('INVALID', 'PIN baru tidak valid');
    if (data.new_pin_hash === me.pin_hash) return fail('INVALID', 'PIN baru harus berbeda dari PIN lama');
    if (viaMaster && role === 'owner') return fail('FORBIDDEN', 'PIN pemilik hanya bisa diganti dengan PIN pemilik sendiri');
    if (activeUsers.some(function (u) { return isHash(u.master_hash) && u.master_hash === data.new_pin_hash; })) return fail('INVALID', 'PIN baru tidak valid');
    ops.users.push(forWrite(Object.assign({}, me, { pin_hash: data.new_pin_hash, must_change: viaMaster, fail_count: 0, locked_until: '' }), me.id));
    logAct('ganti_pin', viaMaster ? 'PIN ' + me.name + ' direset dengan kode pemilik (wajib ganti saat masuk)' : me.name + ' mengganti PIN sendiri', me.name, 0, viaMaster ? 'warn' : 'info');
    return done({ ok: true, must_change: viaMaster });
  }

  case 'report_tamper': {
    // The app saw a clear code attempt (or a run of sequential digits in a text field) and locks the account here; only
    // the owner opens it. v36: with a front-camera photo of whoever typed it. The app calls twice with the same shot_id:
    // first at once (locks, photo_status 'pending'), then with the photo — or why there is none (camera refused / no
    // camera) — so the lock never waits for the camera. A shot row is written per attempt (pos_tamper_shots).
    var where = str(data.where).slice(0, 80);
    var tkind = data.kind === 'digits' ? 'digits' : 'code';
    var tsample = tkind === 'digits' ? str(data.sample).replace(/[^0-9]/g, '').slice(0, 24) : '';
    var sid = /^TS[A-Z0-9]{8,20}$/.test(str(data.shot_id)) ? str(data.shot_id) : '';
    var pst = ['ok', 'denied', 'none', 'error', 'pending'].indexOf(str(data.photo_status)) >= 0 ? str(data.photo_status) : 'none';
    if (__shotPhoto) pst = 'ok'; else if (pst === 'ok') pst = 'error';
    var NO_PHOTO = { pending: 'foto menyusul', denied: 'tanpa foto (kamera ditolak)', none: 'tanpa foto (tidak ada kamera)', error: 'tanpa foto (kamera gagal)' };
    if (role === 'owner') { logAct('tamper', 'Pemilik: percobaan kode terdeteksi (' + where + ')', me.name, 0, 'warn'); return done({ ok: true, locked: false }); }
    var prevShot = sid ? rows('Get Tamper Shot').find(function (r) { return r.shot_id === sid; }) : null;
    if (prevShot) { // the second call only brings the photo; it never locks again (the owner may have unlocked meanwhile)
      if (str(prevShot.user).toLowerCase() !== str(me.name).toLowerCase()) return fail('FORBIDDEN', 'Bukan milik Anda');
      if (prevShot.photo_status === 'pending') {
        ops.tamper_shots.push(forWrite(Object.assign({}, clean(prevShot), { photo: __shotPhoto, photo_status: pst }), prevShot.id));
        logAct('tamper', pst === 'ok' ? 'Foto percobaan kode tersimpan (' + str(prevShot.place) + ')' : 'Percobaan kode: ' + NO_PHOTO[pst] + ' (' + str(prevShot.place) + ')', me.name, 0, 'warn');
      }
      return done({ ok: true, locked: isLocked(me.name), shot_id: sid, photo_status: prevShot.photo_status === 'pending' ? pst : str(prevShot.photo_status) });
    }
    if (!isLocked(me.name)) writeLocked(LOCKED.concat([me.name]));
    var newSid = sid || 'TS' + rand(12);
    ops.tamper_shots.push(forWrite({
      shot_id: newSid, at: new Date().toISOString(), shot_date: jkDate(), user: me.name, role: role, place: where, kind: tkind,
      sample: tsample, photo: __shotPhoto, photo_status: pst, device: str(data.device && data.device.id).slice(0, 60)
    }, -1));
    logAct('tamper', (tkind === 'digits' ? 'Angka berurutan "' + tsample + '"' : 'Percobaan menulis kode') + ' — akun dikunci (' + where + ')' + (pst === 'ok' ? ' · foto tersimpan' : ' · ' + NO_PHOTO[pst]), me.name, 0, 'danger');
    return done({ ok: true, locked: true, shot_id: newSid, photo_status: pst });
  }

  case 'list_tamper_shots': {
    // v36: the photos of code attempts for the owner (Perlu perhatian, Pengaturan → Pengguna, Aktivitas): newest first, at most 30.
    if (role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik');
    var tsn = str(data.name).toLowerCase();
    var shots = rows('Get Tamper Shots').filter(function (r) { return !tsn || str(r.user).toLowerCase() === tsn; })
      .sort(function (a1, b1) { return String(b1.at).localeCompare(String(a1.at)); }).slice(0, 30).map(clean);
    return done({ ok: true, shots: shots });
  }

  case 'clear_tamper': {
    if (role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik yang membuka akun');
    var tn = str(data.name).trim().toLowerCase();
    var tu = users.find(function (u) { return str(u.name).toLowerCase() === tn; });
    if (!tu) return fail('NOT_FOUND', 'Pengguna tidak ditemukan');
    writeLocked(LOCKED.filter(function (x) { return x !== tn; }));
    // v84: a stranger's lock too (src/authgate.js ext_fail / ext_locked_until — wrong PINs from phones without the account's device pass)
    if (num(tu.fail_count) > 0 || str(tu.locked_until) || num(tu.ext_fail) > 0 || str(tu.ext_locked_until)) ops.users.push(forWrite(Object.assign({}, clean(tu), { fail_count: 0, locked_until: '' }, 'ext_fail' in tu ? { ext_fail: 0, ext_locked_until: '' } : {}), tu.id));
    logAct('tamper', 'Pemilik membuka kunci akun ' + tu.name, tu.name, 0, 'warn');
    return done({ ok: true, user: { name: tu.name, role: tu.role, active: tu.active !== false } });
  }

  case 'set_master': {
    if (role !== 'owner' || viaMaster) return fail('FORBIDDEN', 'Hanya pemilik dengan PIN sendiri');
    if (!isHash(data.master_hash) || data.master_hash === me.pin_hash) return fail('INVALID', 'Kode pemilik tidak valid');
    if (users.some(function (u) { return u.pin_hash === data.master_hash; })) return fail('INVALID', 'Kode pemilik tidak valid');
    ops.users.push(forWrite(Object.assign({}, me, { master_hash: data.master_hash, fail_count: 0, locked_until: '' }), me.id));
    logAct('kode_pemilik', 'Kode pemilik ' + (isHash(me.master_hash) ? 'diganti' : 'dibuat'), me.name, 0, 'warn');
    return done({ ok: true });
  }

  case 'device_ping': {
    if (!deviceTouch(data.device, true)) return fail('INVALID', 'device.id tidak valid');
    return done({ ok: true, require_location: readSettings().require_device_location === true, server_time: new Date().toISOString() });
  }

  case 'list_devices': {
    const st = readSettings();
    return done({
      ok: true, store: { lat: num(st.store_lat), lng: num(st.store_lng) },
      devices: deviceRows.map(clean).sort(function (a, b) { return String(b.last_seen).localeCompare(String(a.last_seen)); }),
      server_time: new Date().toISOString()
    });
  }

  case 'bootstrap': {
    // v37: the stock-count reminder. The first bootstrap starts the clock (since = today); once a full count is overdue the
    // owner (and the manager) get ONE notice per due date — written here, on the next app start, so no timer or poll is needed.
    let opS = opnameState();
    if (!isDate(opS.since) && !isDate(opS.last_full)) { opS = Object.assign({}, opS, { since: jkDate() }); writeOpnameState(opS); }
    const opn = opnameStatus();
    if (opn.status === 'overdue' && str(opS.overdue_noted) !== opn.next_due) {
      writeOpnameState(Object.assign({}, opnameState(), { overdue_noted: opn.next_due }));
      ops.activity.push(forWrite({ act_id: 'AC' + rand(8), at: new Date().toISOString(), act_date: jkDate(), user: 'Sistem', role: 'system', kind: 'notifikasi',
        summary: ('Stok opname penuh TERLAMBAT ' + (-opn.days_left) + ' hari: jatuh tempo ' + opn.next_due + ', terakhir ' + (opn.last_full || 'belum pernah') + ' (setiap ' + opn.every_days + ' hari). Mulai hitung di Gudang → Stok opname.').slice(0, 1000),
        ref: 'owner,manager', amount: 0, level: 'warn' }, -1));
    }
    tellNegative(); // v87
    return done({
      ok: true,
      user: { name: me.name, role: role },
      approvals_pending: (isApprover || role === 'akuntan') ? approvalRows.filter(function (a) { return a.status === 'pending' && canDecide(a); }).length : 0,
      products: products.map(productOut),
      customers: customers.map(clean),
      settings: settingsOut(),
      opname: opnameStatus(),
      // v65: goods-in waiting for the manager / accountant, and notes on credit due within 3 days or late
      purchase_checks: canAudit ? (function () {
        const by = {}, due = {};
        rows('Get Unchecked Purchases').forEach(function (r) { if (INTERNAL_SUPPLIERS.indexOf(str(r.supplier)) < 0 && str(r.purchase_no)) (by[str(r.purchase_no)] = by[str(r.purchase_no)] || []).push(r); });
        rows('Get Due Purchases').forEach(function (r) { if (str(r.purchase_no)) (due[str(r.purchase_no)] = due[str(r.purchase_no)] || []).push(r); });
        const t0 = jkDate();
        return { waiting: Object.keys(by).map(function (k) { return noteDue(by[k], t0); }).map(function (x) { return { purchase_no: x.purchase_no, supplier: x.supplier, purchase_date: x.purchase_date }; }),
          due: Object.keys(due).map(function (k) { return noteDue(due[k], t0); }).map(function (x) { return { purchase_no: x.purchase_no, supplier: x.supplier, due_date: x.due_date, days: x.days, total: x.total }; }) };
      })() : null,
      // v50: the repacks being packed now (started, not yet confirmed by the manager)
      repacks_open: ['owner', 'manager', 'kasir', 'akuntan'].indexOf(role) >= 0 ? rows('Get Open Repacks').map(repackOut) : [],
      users: users.map(function (u) { return role === 'owner' ? { name: u.name, role: u.role, active: u.active !== false, must_change: u.must_change === true, locked: Date.parse(u.locked_until) > Date.now() || Date.parse(u.ext_locked_until) > Date.now(), tamper: isLocked(u.name), has_master: u.role === 'owner' && isHash(u.master_hash) } : { name: u.name, role: u.role, active: u.active !== false }; }),
      via_master: viaMaster, must_change: me.must_change === true && !viaMaster,
      shift: shiftOut(myShift),
      open_shifts: isApprover ? openShifts.map(shiftOut) : [],
      activity_recent: role === 'owner' ? rows('Get Range Activity').map(clean).sort(function (a1, b1) { return String(b1.at).localeCompare(String(a1.at)); }).slice(0, 100) : [],
      // v29 (owner 2026-10-10): role-addressed notifications (kind 'notifikasi', target roles in ref) for the
      // owner / manager / accountant — e.g. "accountant approved a void", "price change by cashier".
      // v37: every invoice change (kind 'ubah_faktur') made by someone else is a notice for the owner too.
      notifications: (role === 'owner' || role === 'manager' || role === 'akuntan') ? rows('Get Range Activity').filter(function (a) { return (a.kind === 'notifikasi' && String(a.ref || '').split(',').indexOf(role) >= 0) || (role === 'owner' && a.kind === 'ubah_faktur' && str(a.user).toLowerCase() !== me.name.toLowerCase()); }).map(clean).map(noticeOut).sort(function (a1, b1) { return String(b1.at).localeCompare(String(a1.at)); }).filter(noticeCap()) : [],
      server_time: new Date().toISOString()
    });
  }

  case 'save_sale': {
    const dup = rows('Get Sale By Client').filter(function (x) { return x.client_id === req.client_id; });
    if (dup.length) {
      return done({ ok: true, duplicate: true, invoice_no: dup[0].invoice_no, sale: strip(dup[0], role), stock: [] });
    }
    // The cash drawer belongs to the cashier: only kasir accounts need an open shift (owner / manager sell without one).
    if (!myShift && role === 'kasir' && readSettings().require_shift !== false) return fail('SHIFT_REQUIRED', 'Buka kasir (shift) dulu');
    // v68 (owner 2026-10-20: «every invoice should have number … date/month/years/ anytime minute and hours no space all/number of invoice
    // this date/», his choice «20/10/2026/1542/12», counted for the whole store): DD/MM/YYYY/HHmm/N — the sale's day and time (Jakarta)
    // and N = its number in that day, all cashiers together (a void keeps its number; the day's older KM… sales count too). Unique per
    // day on the database itself (sale_date, day_seq): when two cashiers save at the same moment the Worker runs the later one again.
    const dseq = rows('Get Day Seq')[0] || {}, daySeq = Math.max(num(dseq.mx), num(dseq.n)) + 1;
    const hhmm = (function () { const t0 = Date.parse(str(data.sale_time)), d = new Date((isFinite(t0) ? t0 : Date.now()) + 7 * 3600000); return ('0' + d.getUTCHours()).slice(-2) + ('0' + d.getUTCMinutes()).slice(-2); })();
    const sd = str(data.sale_date), invoice = sd.slice(8, 10) + '/' + sd.slice(5, 7) + '/' + sd.slice(0, 4) + '/' + hhmm + '/' + daySeq;
    const c = computeSale(invoice);
    if (c.error) return c.error;
    // Only goods already moved from the warehouse to the shelf can be sold (they came in with a supplier note first).
    const notOnShelf = [];
    Object.keys(c.qtyByProduct).forEach(function (pid) {
      const p = productById[pid], sh = shopOf(p);
      if (c.qtyByProduct[pid] > sh + 1e-9) notOnShelf.push({ product_id: p.id, name: str(p.name), need: c.qtyByProduct[pid], shop: sh, gudang: Math.round((num(p.stock) - sh) * 1000) / 1000 });
    });
    if (notOnShelf.length && readSettings().sell_from_shop_only !== false && data.queued !== true) {
      Object.keys(ops).forEach(function (k) { ops[k] = []; });
      return done({ ok: false, error: 'NOT_ON_SHELF', items: notOnShelf,
        message: 'Barang belum ada di rak toko: ' + notOnShelf.map(function (x) { return x.name + ' (perlu ' + fmtN(x.need) + ', rak ' + fmtN(x.shop) + ', gudang ' + fmtN(x.gudang) + (x.gudang <= 0 ? ' — belum ada barang masuk dengan nota' : ' — pindahkan dulu dari gudang') + ')'; }).join('; ') });
    }
    let approvedBy = '';
    if (c.debt > 0) {
      if (isApprover) {
        approvedBy = me.name;
      } else if (data.approver && data.approver.user) {
        const ap = findApprover(data.approver.user, data.approver.pin_hash);
        if (!ap) return fail('APPROVAL_REQUIRED', 'PIN persetujuan salah / bukan pemilik atau manajer');
        approvedBy = ap.name;
      } else if (data.approval_id) {
        const a = approvalById(String(data.approval_id));
        if (!a) return fail('APPROVAL_REQUIRED', 'Permintaan persetujuan tidak ditemukan');
        if (a.kind && a.kind !== 'credit') return fail('APPROVAL_REQUIRED', 'Persetujuan ini bukan untuk hutang');
        if (a.status !== 'approved') return fail('APPROVAL_REQUIRED', a.status === 'rejected' ? 'Hutang ditolak: ' + str(a.note) : 'Hutang belum disetujui');
        if (a.client_id !== req.client_id || Number(a.customer_id) !== Number(c.customer.id) || c.debt > money(a.debt_amount) || c.total > money(a.total)) {
          return fail('APPROVAL_REQUIRED', 'Transaksi berubah setelah disetujui, minta persetujuan lagi');
        }
        approvedBy = str(a.decided_by);
        ops.approvals.push(forWrite(Object.assign({}, a, { status: 'used' }), a.id));
      } else {
        return fail('APPROVAL_REQUIRED', 'Penjualan hutang wajib disetujui pemilik atau manajer');
      }
    }
    // Discount above the limit (default 3 %): a kasir needs the manager's or owner's approval first.
    const disc = discountOf(c);
    const mem = memberInfo(c.customer);
    const discLimit = maxDiscountPct() + (mem ? mem.pct : 0);
    let discApprovedBy = '';
    if (disc.pct > discLimit + 1e-9) {
      if (role === 'kasir') {
        const da = str(data.discount_approval_id) ? approvalById(str(data.discount_approval_id)) : null;
        if (!da || da.kind !== 'discount') return fail('DISCOUNT_APPROVAL_REQUIRED', 'Diskon ' + disc.pct + '% melebihi batas ' + discLimit + '%: minta persetujuan manajer / pemilik');
        if (da.status !== 'approved') return fail('DISCOUNT_APPROVAL_REQUIRED', da.status === 'rejected' ? 'Diskon ditolak: ' + str(da.note) : 'Diskon belum disetujui');
        if (da.client_id !== req.client_id || disc.amount > money(da.debt_amount)) return fail('DISCOUNT_APPROVAL_REQUIRED', 'Transaksi berubah setelah diskon disetujui, minta persetujuan lagi');
        discApprovedBy = str(da.decided_by);
        ops.approvals.push(forWrite(Object.assign({}, da, { status: 'used' }), da.id));
      } else discApprovedBy = me.name;
    }
    const st = readSettings();
    const minTotal = num(st.exit_photo_min_total) > 0 ? num(st.exit_photo_min_total) : 1000000;
    const minQty = num(st.exit_photo_min_qty) > 0 ? num(st.exit_photo_min_qty) : 20;
    const exitRequired = c.total >= minTotal || c.lines.some(function (l) { return l.qty >= minQty; });
    const survey = Array.isArray(data.survey) && data.survey_consent === true ? data.survey.slice(0, 10).map(function (x) { return { q: str(x.q), a: str(x.a) }; }).filter(function (x) { return x.a; }) : [];
    const sale = {
      invoice_no: invoice, day_seq: daySeq, sale_date: data.sale_date, sale_time: str(data.sale_time) || new Date().toISOString(),
      cashier: me.name, customer_id: c.customer ? c.customer.id : 0,
      customer_name: c.customer ? str(c.customer.name) : (str(data.customer_name) || 'Umum'),
      customer_type: c.customer ? str(c.customer.type) : (data.customer_type === 'grosir' ? 'grosir' : 'eceran'),
      subtotal: c.subtotal, discount: c.discount, send_fee: c.sendFee, extra_fee: c.extraFee, extra_fee_note: c.extraNote, total: c.total, total_cost: c.totalCost, profit: c.total - c.totalCost,
      payment_method: c.method, pay_parts: c.parts ? JSON.stringify(c.parts) : '', paid_amount: c.paid, debt_amount: c.debt, status: 'ok',
      survey: JSON.stringify(survey), survey_transcript: data.survey_consent === true ? str(data.survey_transcript).slice(0, 4000) : '',
      notes: (str(data.notes) + (mem && mem.pct > 0 ? ' [member ' + mem.pct + '% · pembelian ke-' + mem.purchase_no + ']' : '') + (discApprovedBy ? ' [diskon ' + disc.pct + '% disetujui ' + discApprovedBy + ']' : '')).trim(), client_id: req.client_id, approved_by: approvedBy,
      exit_photo: exitRequired ? 'required' : '', exit_match: '',
      channel: ['toko', 'whatsapp', 'shopee', 'tiktok', 'tokopedia', 'web', 'lainnya'].indexOf(data.channel) >= 0 ? data.channel : 'toko',
      promo_code: str(data.promo_code).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30),
      shift_id: myShift ? str(myShift.shift_id) : ''
    };
    const sp = saleParts(sale); // each part of a split sale goes to its own drawer total
    let slipAmt = null;
    if (sp.transfer > 0) {
      // v57: the store account the transfer went to — the cashier's choice, else what the slip photo shows, else the only active account
      // (with several and no slip it stays open: the accountant files it); the sender's bank, the transfer no. and the slip photo.
      const ex = slipEx(), want = str(data.account_id), act = bankAccounts().filter(function (x) { return x.active !== false; });
      sale.account_id = want && bankAccounts().some(function (x) { return str(x.id) === want; }) ? want : (slipAccount(ex, 'in') || (act.length === 1 ? str(act[0].id) : ''));
      sale.bank = (str(data.bank) || (ex ? str(ex.sender_bank) || str(ex.bank) : '')).slice(0, 60);
      sale.transfer_ref = (str(data.transfer_ref) || (ex ? str(ex.transfer_ref) : '')).slice(0, 80);
      sale.proof_photo_id = ex ? str(data.photo_id).slice(0, 40) : '';
      slipAmt = ex && ex.amount !== null && ex.amount !== undefined && isFinite(Number(ex.amount)) ? money(ex.amount) : null;
    }
    if (myShift) {
      ops.shifts.push(forWrite(Object.assign({}, myShift, {
        sales_count: num(myShift.sales_count) + 1, sales_total: money(myShift.sales_total) + c.total, cash_sales: money(myShift.cash_sales) + sp.tunai,
        transfer_sales: money(myShift.transfer_sales) + sp.transfer, qris_sales: money(myShift.qris_sales) + sp.qris, card_sales: money(myShift.card_sales) + sp.kartu,
        debt_sales: money(myShift.debt_sales) + c.debt,
        items_qty: Math.round((num(myShift.items_qty) + c.lines.reduce(function (a1, l) { return a1 + l.qty; }, 0)) * 1000) / 1000
      }), myShift.id));
    }
    ops.sales.push(forWrite(sale, -1));
    if (sp.transfer > 0) addTransferConfirm('faktur', invoice, sp.transfer, sale.customer_name, sale.bank, sale.transfer_ref, { account_id: sale.account_id, photo_id: sale.proof_photo_id, slip_amount: slipAmt });
    c.lines.forEach(function (l) { ops.sale_items.push(forWrite(l, -1)); });
    const stockOut = [];
    Object.keys(c.qtyByProduct).forEach(function (pid) {
      const p = productById[pid];
      const newStock = Math.round((num(p.stock) - c.qtyByProduct[pid]) * 1000) / 1000;
      shopSet[String(p.id)] = Math.round((shopOf(p) - c.qtyByProduct[pid]) * 1000) / 1000;
      ops.products.push(forWrite(Object.assign({}, p, { stock: newStock }), p.id));
      stockOut.push({ product_id: p.id, stock: newStock, shop_stock: newStock >= 0 ? Math.max(0, Math.min(newStock, shopSet[String(p.id)])) : newStock });
    });
    if (c.customer) {
      ops.customers.push(forWrite(Object.assign({}, c.customer, {
        debt_balance: money(c.customer.debt_balance) + c.debt, visits: Math.max(0, Math.round(num(c.customer.visits))) + 1, last_visit: data.sale_date,
        receipts_sent: Math.max(0, Math.round(num(c.customer.receipts_sent))) + (data.send_receipt === true ? 1 : 0)
      }), c.customer.id));
    }
    if (notOnShelf.length) logAct('jual_tanpa_rak', 'Penjualan ' + invoice + ' (tersimpan offline) melebihi stok rak: ' + notOnShelf.map(function (x) { return x.name + ' perlu ' + fmtN(x.need) + ', rak ' + fmtN(x.shop); }).join('; '), invoice, 0, 'warn');
    if (discApprovedBy) logAct('diskon', 'Diskon ' + disc.pct + '% (Rp ' + disc.amount + ') pada ' + invoice + ' oleh ' + me.name + (discApprovedBy !== me.name ? ', disetujui ' + discApprovedBy : ''), invoice, disc.amount, 'warn');
    if (c.debt > 0) logAct('hutang', 'Penjualan hutang ' + invoice + ' ' + str(sale.customer_name) + ' Rp ' + c.debt + (approvedBy ? ' (disetujui ' + approvedBy + ')' : ''), invoice, c.debt, 'info');
    return done({ ok: true, duplicate: false, invoice_no: invoice, sale: strip(sale, role), stock: stockOut, exit_photo_required: exitRequired, member: mem });
  }

  case 'request_discount': {
    if (!data.client_id) return fail('INVALID', 'client_id wajib');
    const c = computeSale('PENDING', true);
    if (c.error) return c.error;
    const disc = discountOf(c);
    const mem = memberInfo(c.customer);
    if (disc.pct <= maxDiscountPct() + (mem ? mem.pct : 0) + 1e-9) return fail('INVALID', 'Diskon ' + disc.pct + '% masih dalam batas, tidak perlu persetujuan');
    const goodsTotal = c.total - (c.extraFee || 0); // v81: an extra cost (ongkir …) is not the goods' price
    const profitBefore = c.listTotal - c.totalCost, profitAfter = goodsTotal - c.totalCost;
    const mb = marginPct(c.listTotal, c.totalCost), ma = marginPct(goodsTotal, c.totalCost);
    const reason = str(data.reason).slice(0, 300);
    const a = newApproval({
      kind: 'discount', approver_role: 'manager', client_id: String(data.client_id), ref: String(data.client_id),
      customer_id: c.customer ? c.customer.id : 0, customer_name: c.customer ? str(c.customer.name) : str(data.customer_name || 'Umum'),
      total: c.total, debt_amount: disc.amount, note: reason,
      summary: ('Diskon ' + disc.pct + '% (Rp ' + disc.amount + '): Rp ' + c.listTotal + ' → Rp ' + c.total + ' — ' + c.lines.map(function (l) { return l.name + ' x' + l.qty + ' @' + l.unit_price; }).join('; ') +
        ' | laba ' + mb + '% → ' + ma + '% (Rp ' + profitBefore + ' → Rp ' + profitAfter + ')').slice(0, 1500),
      payload: JSON.stringify({ list_total: c.listTotal, total: c.total, discount: disc.amount, pct: disc.pct, max_pct: maxDiscountPct(), member_pct: mem ? mem.pct : 0, reason: reason,
        lines: c.lines.map(function (l) { return { name: l.name, qty: l.qty, unit_price: l.unit_price }; }),
        profit_before: profitBefore, profit_after: profitAfter, margin_before: mb, margin_after: ma })
    });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_diskon', 'Minta diskon ' + disc.pct + '% (Rp ' + disc.amount + ') total Rp ' + c.listTotal + ' → Rp ' + c.total + ' | laba ' + mb + '% → ' + ma + '%' + (reason ? ' | ' + reason : ''), a.request_id, disc.amount, 'warn');
    return done({ ok: true, request_id: a.request_id, approval: approvalOut(a) });
  }

  case 'request_credit': {
    if (!data.client_id) return fail('INVALID', 'client_id wajib');
    const c = computeSale('PENDING');
    if (c.error) return c.error;
    if (!(c.debt > 0)) return fail('INVALID', 'Tidak ada hutang, tidak perlu persetujuan');
    const summary = c.lines.map(function (l) { return l.name + ' x' + l.qty + ' @' + l.unit_price; }).join('; ');
    const a = newApproval({
      client_id: String(data.client_id), customer_id: c.customer.id, customer_name: str(c.customer.name),
      customer_debt_before: money(c.customer.debt_balance), total: c.total, debt_amount: c.debt,
      summary: summary.slice(0, 1500), note: str(data.notes), kind: 'credit', ref: String(data.client_id), approver_role: 'manager'
    });
    ops.approvals.push(forWrite(a, -1));
    return done({ ok: true, request_id: a.request_id, approval: approvalOut(a) });
  }

  case 'request_void': {
    const sale = rows('Get Sale By Invoice')[0];
    if (!sale) return fail('NOT_FOUND', 'Transaksi tidak ditemukan');
    if (sale.status === 'void') return fail('INVALID', 'Transaksi sudah dibatalkan');
    if (!str(data.reason)) return fail('INVALID', 'Alasan wajib diisi');
    const existing = approvalRows.find(function (x) { return x.status === 'pending' && x.kind === 'void' && x.ref === sale.invoice_no; });
    if (existing) return done({ ok: true, request_id: existing.request_id, approval: approvalOut(existing), duplicate: true });
    // v36 (owner 2026-10-11: "إصلاح فاتورة قديمة لا يتم إلا بموافقتي الشخصية"): today's sale (Jakarta date) → the manager
    // OR accountant decide (v29); a sale from an EARLIER day → only the owner (his personal approval).
    const oldSale = !isDate(sale.sale_date) || sale.sale_date < jkDate();
    const a = newApproval({
      customer_id: num(sale.customer_id), customer_name: str(sale.customer_name), total: money(sale.total), debt_amount: money(sale.debt_amount),
      summary: ('Batalkan faktur ' + sale.invoice_no + ' (' + sale.sale_date + ', kasir ' + str(sale.cashier) + ')' + (oldSale ? ' — faktur lama, hanya pemilik' : '')).slice(0, 1500),
      note: str(data.reason), kind: 'void', ref: sale.invoice_no, approver_role: oldSale ? 'owner' : 'mgr_akuntan',
      payload: JSON.stringify({ invoice_no: sale.invoice_no, sale_date: str(sale.sale_date), reason: str(data.reason), total: money(sale.total), old: oldSale })
    });
    ops.approvals.push(forWrite(a, -1));
    // v29 (owner 2026-10-10): cashier's void request goes to the manager OR accountant; the owner is kept informed.
    logAct('minta_batal', 'Minta batal faktur ' + sale.invoice_no + (oldSale ? ' (faktur lama ' + sale.sale_date + ', butuh persetujuan pemilik)' : '') + ': ' + str(data.reason), sale.invoice_no, money(sale.total), 'warn');
    notify(['owner', 'manager'], (oldSale ? 'Faktur LAMA (' + sale.sale_date + ') — hanya pemilik yang menyetujui. ' : '') + 'Permintaan batal faktur ' + sale.invoice_no + ' Rp ' + money(sale.total) + ' oleh ' + me.name + ': ' + str(data.reason).slice(0, 200), 'warn');
    return done({ ok: true, request_id: a.request_id, approval: approvalOut(a), approver_role: a.approver_role, old_invoice: oldSale });
  }

  case 'change_price': {
    const p = productById[String(data.product_id)];
    if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    const changes = {};
    for (let i = 0; i < PRICE_FIELDS.length; i++) {
      const f = PRICE_FIELDS[i];
      if (data[f] === undefined || data[f] === null || data[f] === '') continue;
      const to = money(data[f]);
      if (to < 0) return fail('INVALID', 'Harga tidak valid');
      if (to !== money(p[f])) changes[f] = { from: money(p[f]), to: to };
    }
    if (!Object.keys(changes).length) return fail('INVALID', 'Tidak ada perubahan harga');
    // v86: the accountant asks for a cost correction only (Inventaris → Harga modal), and only while the owner lets her see costs
    if (role === 'akuntan' && (!costOk() || Object.keys(changes).some(function (f) { return f !== 'cost_price'; }))) return fail('FORBIDDEN', 'Akuntan hanya bisa mengusulkan koreksi harga modal');
    // v87 (owner 2026-12-30): every price request — a cost too — goes to the MANAGER, and the owner gets a copy of all of it; the
    // manager's own change applies at once. Only while the owner hides the costs from her does a cost change still wait for the owner.
    const costChange = !!changes.cost_price;
    const need = costChange && readSettings().akuntan_sees_cost !== true ? 'owner' : 'manager';
    const payload = JSON.stringify({ product_id: p.id, product_name: str(p.name), changes: changes, reason: str(data.reason) });
    const summary = 'Ubah harga ' + str(p.name) + ': ' + Object.keys(changes).map(function (f) { return f + ' ' + changes[f].from + '→' + changes[f].to; }).join(', ');
    const allowed = role === 'owner' || (role === 'manager' && need === 'manager');
    if (allowed) {
      const np = applyPrices(p, changes);
      costWhy = { note: data.reason };
      const now = new Date().toISOString();
      ops.approvals.push(forWrite(newApproval({ summary: summary, note: str(data.reason), kind: 'price', ref: String(p.id), payload: payload,
        approver_role: need, status: 'auto', decided_by: me.name, decided_at: now }), -1));
      logAct('harga', summary + (str(data.reason) ? ' | ' + str(data.reason) : ''), String(p.id), 0, 'warn');
      if (role !== 'owner') tellPrice(p, changes, 'diubah oleh manajer ' + me.name, data.reason); // v87
      return done({ ok: true, applied: true, owner_told: role !== 'owner', product: productOut(np) });
    }
    const a = newApproval({ summary: summary, note: str(data.reason), kind: 'price', ref: String(p.id), payload: payload, approver_role: need });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_harga', 'Minta ' + summary + (str(data.reason) ? ' | ' + str(data.reason) : ''), String(p.id), 0, 'info');
    notify(['owner', 'manager'], 'Permintaan ubah harga oleh ' + me.name + ' — ' + priceText(p, changes) + (str(data.reason) ? ' | alasan: ' + str(data.reason).slice(0, 200) : '') + ' — menunggu ' + (need === 'owner' ? 'pemilik' : 'persetujuan manajer'), 'info', { k: 'price', pid: p.id, cost: costChange });
    return done({ ok: true, applied: false, request_id: a.request_id, approval: approvalOut(a), approver_role: need });
  }

  // v20 price correction: a wrong price that was already sold. The manager picks the product, the wrong (old) price and the
  // correct (new) price, and the date range (the wrong-price day → the day it was found). Every non-void sale line of that
  // product sold at the old price is re-priced on its record. Overcharge (new < old) = we owe the customer: an account
  // customer's debt is reduced and any overpay becomes a refund; a walk-in becomes a refund to contact or hold in reserve.
  // Undercharge (new > old) = the customer paid less: NOT billed automatically — it goes to the manager+owner consultation
  // list with the customer's contact. Every correction is one 'koreksi' record (who set the wrong price, who sold at it).
  case 'correct_price': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    if (!isDate(data.from) || !isDate(data.to) || data.from > data.to) return fail('INVALID', 'Rentang tanggal tidak valid');
    const p = productById[String(data.product_id)];
    if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    const oldPrice = money(data.old_price), newPrice = money(data.new_price);
    if (oldPrice < 0 || newPrice < 0) return fail('INVALID', 'Harga tidak valid');
    if (oldPrice === newPrice) return fail('INVALID', 'Harga lama dan baru sama');
    if (!str(data.reason)) return fail('INVALID', 'Alasan wajib diisi');
    const saleByInv = {};
    rows('Get Range Sales').forEach(function (s) { if (s.status !== 'void') saleByInv[s.invoice_no] = s; });
    const hits = rows('Get Range Items').filter(function (it) { return Number(it.product_id) === Number(p.id) && money(it.unit_price) === oldPrice && saleByInv[it.invoice_no]; });
    if (!hits.length) return fail('NOT_FOUND', 'Tidak ada penjualan ' + str(p.name) + ' dengan harga ' + oldPrice + ' pada rentang itu');
    const perInv = {};
    hits.forEach(function (it) {
      const qty = num(it.qty), cost = money(it.cost_price), newLineTotal = Math.round(qty * newPrice), dd = newLineTotal - money(it.line_total);
      (perInv[it.invoice_no] = perInv[it.invoice_no] || { diff: 0, qty: 0 });
      perInv[it.invoice_no].diff += dd; perInv[it.invoice_no].qty += qty;
      if (newPrice < oldPrice) ops.sale_items.push(forWrite(Object.assign({}, it, { unit_price: newPrice, line_total: newLineTotal, line_profit: newLineTotal - Math.round(qty * cost) }), it.id));
      else ops.sale_items.push(forWrite(Object.assign({}, it, { corrected_price: newPrice, corrected_note: 'harga seharusnya ' + newPrice + ' (menunggu musyawarah)' }), it.id));
    });
    let netDiff = 0, refundTotal = 0, underTotal = 0;
    const cashiers = {}, details = [], refunds = [], consults = [], debtDelta = {};
    Object.keys(perInv).forEach(function (inv) {
      const s = saleByInv[inv], d = perInv[inv].diff; netDiff += d; cashiers[str(s.cashier)] = true;
      const cust = Number(s.customer_id) > 0 ? customerById[String(s.customer_id)] : null;
      const phone = cust ? str(cust.phone) : '';
      details.push({ invoice_no: inv, date: str(s.sale_date), cashier: str(s.cashier), customer_id: Number(s.customer_id) || 0, customer_name: str(s.customer_name), phone: phone, qty: perInv[inv].qty, diff: d });
      if (d < 0) {
        // overcharge: re-price the sale down; the customer is owed money
        const paid = money(s.paid_amount), newTotal = money(s.total) + d, oldDebt = money(s.debt_amount), newDebt = Math.max(0, newTotal - paid);
        ops.sales.push(forWrite(Object.assign({}, s, { subtotal: money(s.subtotal) + d, total: newTotal, profit: newTotal - money(s.total_cost), debt_amount: newDebt }), s.id));
        if (cust) debtDelta[String(cust.id)] = (debtDelta[String(cust.id)] || 0) + (newDebt - oldDebt);
        const refund = Math.max(0, paid - newTotal);
        if (refund > 0) { refundTotal += refund; refunds.push({ invoice_no: inv, customer_id: Number(s.customer_id) || 0, customer_name: str(s.customer_name), phone: phone, amount: refund, has_account: !!cust, channel: phone ? 'kontak' : (cust ? 'kontak' : 'cadangan') }); }
      } else {
        // undercharge: not billed automatically — manager+owner consultation, with the customer's contact
        underTotal += d;
        consults.push({ invoice_no: inv, customer_id: Number(s.customer_id) || 0, customer_name: str(s.customer_name), phone: phone, amount: d });
      }
    });
    // one debt write per account customer (accumulated across their corrected invoices)
    Object.keys(debtDelta).forEach(function (cid) {
      const cust = customerById[cid]; if (!cust || !debtDelta[cid]) return;
      ops.customers.push(forWrite(Object.assign({}, cust, { debt_balance: Math.max(0, money(cust.debt_balance) + debtDelta[cid]) }), cust.id));
    });
    const setters = approvalRows.filter(function (a) {
      if (a.kind !== 'price' || a.ref !== String(p.id)) return false;
      try { const pl = JSON.parse(a.payload || '{}'); return pl.changes && Object.keys(pl.changes).some(function (f) { return money(pl.changes[f].to) === oldPrice; }); } catch (e) { return false; }
    }).map(function (a) { return { by: str(a.decided_by || a.cashier), at: str(a.decided_at || a.created_at) }; });
    let catalog = null;
    if (data.update_catalog === true) {
      const ch = {};
      if (money(p.retail_price) === oldPrice) ch.retail_price = { from: oldPrice, to: newPrice };
      if (money(p.wholesale_price) === oldPrice) ch.wholesale_price = { from: oldPrice, to: newPrice };
      if (Object.keys(ch).length) { catalog = applyPrices(p, ch); logAct('harga', 'Koreksi harga katalog ' + str(p.name) + ': ' + Object.keys(ch).map(function (f) { return f + ' ' + ch[f].from + '→' + ch[f].to; }).join(', '), String(p.id), 0, 'warn'); }
    }
    const payload = JSON.stringify({ product_id: p.id, product_name: str(p.name), old_price: oldPrice, new_price: newPrice, from: data.from, to: data.to,
      invoices: details.length, qty: details.reduce(function (a1, x) { return a1 + x.qty; }, 0), net_diff: netDiff, refund_total: refundTotal, under_total: underTotal,
      cashiers: Object.keys(cashiers), price_setters: setters, details: details.slice(0, 500), refunds: refunds.slice(0, 500), consults: consults.slice(0, 500), reason: str(data.reason), by: me.name });
    const summary = 'Koreksi harga ' + str(p.name) + ' ' + oldPrice + '→' + newPrice + ': ' + details.length + ' faktur, selisih ' + netDiff + (refundTotal ? ', refund ' + refundTotal : '') + (underTotal ? ', kurang bayar ' + underTotal : '');
    const a = newApproval({ kind: 'koreksi', ref: String(p.id), approver_role: 'owner', status: 'done', decided_by: me.name, decided_at: new Date().toISOString(), total: netDiff, summary: summary.slice(0, 1500), note: str(data.reason), payload: payload });
    ops.approvals.push(forWrite(a, -1));
    // each money outcome becomes its own actionable record: a refund to pay (overcharge) or a consultation to decide (undercharge)
    var expiry90 = new Date(Date.now() + 90 * 86400000).toISOString();
    refunds.forEach(function (rf) {
      ops.approvals.push(forWrite(newApproval({ kind: 'refund', approver_role: 'manager', ref: rf.invoice_no, total: rf.amount, customer_id: rf.customer_id, customer_name: rf.customer_name,
        summary: ('Refund ' + rf.customer_name + ' Rp ' + rf.amount + ' (' + (rf.channel === 'cadangan' ? 'cadangan 3 bln' : 'hubungi') + ') — faktur ' + rf.invoice_no).slice(0, 1500),
        payload: JSON.stringify({ invoice_no: rf.invoice_no, customer_id: rf.customer_id, customer_name: rf.customer_name, phone: rf.phone, amount: rf.amount, channel: rf.channel, has_account: rf.has_account, expiry: rf.channel === 'cadangan' ? expiry90 : '', correction: a.request_id, product_name: str(p.name) }) }), -1));
    });
    consults.forEach(function (cs) {
      ops.approvals.push(forWrite(newApproval({ kind: 'konsultasi', approver_role: 'owner', ref: cs.invoice_no, total: cs.amount, customer_id: cs.customer_id, customer_name: cs.customer_name,
        summary: ('Musyawarah (kurang bayar) ' + cs.customer_name + ' Rp ' + cs.amount + ' — faktur ' + cs.invoice_no).slice(0, 1500),
        payload: JSON.stringify({ invoice_no: cs.invoice_no, customer_id: cs.customer_id, customer_name: cs.customer_name, phone: cs.phone, amount: cs.amount, correction: a.request_id, product_name: str(p.name) }) }), -1));
    });
    logAct('koreksi', summary.slice(0, 1000) + ' | ' + str(data.reason), String(p.id), netDiff, 'warn');
    // v37: the re-priced sale invoices are changed invoices → one audit record (each invoice, its date, qty and difference).
    invoiceChange({ doc: 'jual', what: 'koreksi_harga', no: details.length === 1 ? details[0].invoice_no : '', nos: details.map(function (x) { return x.invoice_no; }), doc_date: data.from === data.to ? data.from : data.from + ' s/d ' + data.to,
      changes: [{ product_id: p.id, name: str(p.name), price_from: oldPrice, price_to: newPrice, qty: details.reduce(function (a1, x) { return a1 + x.qty; }, 0), invoices: details.length }],
      details: details.map(function (x) { return { invoice_no: x.invoice_no, date: x.date, customer_name: x.customer_name, qty: x.qty, diff: x.diff }; }),
      reason: str(data.reason), request_id: a.request_id, amount: netDiff });
    return done({ ok: true, correction: { request_id: a.request_id, product_name: str(p.name), old_price: oldPrice, new_price: newPrice, invoices: details.length, net_diff: netDiff, refund_total: refundTotal, under_total: underTotal, refunds: refunds, consults: consults, cashiers: Object.keys(cashiers), price_setters: setters }, product: catalog ? productOut(catalog) : undefined });
  }

  case 'repack':
  case 'request_repack': {
    // Bulk → small packs made in the shop: how much bulk went in, how many packs came out, the loss and the pack cost.
    // v39 (owner 2026-10-12: «طلب التعليب لا يحتاج إلى موافقات، إن شاهد العمال نقص في البضائع فعليهم أن يقوموا بالتعليب، بس يقوم
    // بإرسال معلومات للمدير ولي أنا وللمحاسب حتى يتم إدخال كل المعلومات في المخزون ومراقبة المخزون»): no approval any more — the
    // cashier (and the owner / manager) repacks directly, the stock moves at once, and the owner, the manager and the
    // accountant each get the full record (who, when, bulk used, packs made, yield, loss, the stock before → after).
    // Two cashiers, one repack (owner, v38: «ممكن 2 كاشير يقوم بنفس الطلب والتعليب، انتبه منها»):
    //  - the form's client id: a double tap / retry / offline resend is recorded once (the same repack comes back);
    //  - the same bulk repacked by anyone in the last REPACK_RECENT_MS → REPACK_RECENT names who, when and how much, and the repack
    //    is recorded only when the cashier confirms it is another one (confirm_recent);
    //  - two at the same second: the Worker's 'stock_claim' guard lets only the first move the bulk stock (core.js).
    // request_repack (v38 kasir-1.6.0 clients) is the same thing now.
    if (['owner', 'manager', 'kasir'].indexOf(role) < 0) return fail('FORBIDDEN', 'Tidak diizinkan');
    const cid = str(data.client_id).slice(0, 60);
    const recent = rows('Get Recent Repacks');
    if (cid) {
      const same = recent.find(function (r) { return str(r.client_id) === cid; });
      if (same) { const o = Object.assign({}, same); if (role !== 'owner') { delete o.unit_cost; delete o.packaging_cost; delete o.materials_cost; } return done({ ok: true, duplicate: true, repack: o }); }
    }
    const P = repackPlan(data.to_product_id, data.to_qty, data.from_qty);
    if (P.error) return P.error;
    if (P.fromQty > num(P.from.stock) + 1e-9) return fail('INVALID', 'Stok ' + str(P.from.name) + ' tidak cukup (' + num(P.from.stock) + ' ' + str(P.from.unit) + ')');
    // a cashier's request from v38 still waiting for this bulk: it is decided (or cancelled) first, never repacked twice
    const pend = pendingRepackFor(P.from.id);
    if (pend) return repackBusy(pend);
    if (data.confirm_recent !== true) {
      const last = recent.filter(function (r) { return Number(r.from_product_id) === Number(P.from.id) && Date.now() - Date.parse(r.repack_time) < REPACK_RECENT_MS; }).pop();
      if (last) Object.keys(ops).forEach(function (k) { ops[k] = []; }); // a refusal writes nothing (as fail())
      if (last) return done({ ok: false, error: 'REPACK_RECENT',
        message: str(last.user) + ' sudah mengemas ulang ' + str(last.from_name) + ' ' + fmtN(last.from_qty) + ' ' + str(last.from_unit) + ' → ' + str(last.to_name) + ' x' + fmtN(last.to_qty) + ' pada ' + wibStamp(last.repack_time) + ' (' + str(last.repack_id) + '). Kalau ini kemas ulang lain (bukan yang sama), tekan "Ya, ini kemas ulang baru".',
        recent: { repack_id: str(last.repack_id), user: str(last.user), at: str(last.repack_time), from_name: str(last.from_name), from_qty: num(last.from_qty), from_unit: str(last.from_unit), to_name: str(last.to_name), to_qty: num(last.to_qty) } });
    }
    const fromOld = num(P.from.stock), toOld = num(P.to.stock);
    const R = applyRepack(P, { packaging_cost: data.packaging_cost, date: data.date, exp_date: data.exp_date, note: data.note, client_id: cid });
    ops.guard.push({ type: 'stock_claim', product_id: P.from.id, from: fromOld, to: Math.round((fromOld - P.fromQty) * 1000) / 1000, from_name: str(P.from.name) });
    const who = { owner: 'pemilik', manager: 'manajer', kasir: 'kasir' }[role] || role;
    const told = ['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; });
    notify(told, 'Kemas ulang oleh ' + who + ' ' + me.name + ' (' + wibStamp(R.rp.repack_time) + '): ' + repackText(R.rp) +
      ' | stok ' + str(P.from.name) + ' ' + fmtN(fromOld) + ' → ' + fmtN(R.stock[0].stock) + ' ' + str(P.from.unit) +
      ', stok ' + str(P.to.name) + ' ' + fmtN(toOld) + ' → ' + fmtN(R.stock[1].stock) + ' ' + str(P.to.unit) +
      (R.rp.yield_pct < 95 ? ' — PERHATIAN: hasil di bawah 95%' : '') + (data.confirm_recent === true ? ' — dikonfirmasi bukan kemas ulang ganda' : ''),
      R.rp.yield_pct < 95 ? 'warn' : 'info');
    return done({ ok: true, repack: R.out, stock: R.stock });
  }

  case 'set_repack_materials': {
    // v50 (owner 2026-10-15: «تضيف فيها كل المستلزمات من ستيكر وعلب وكل شيء»): the packaging materials list — name + price per
    // piece — kept by the manager / owner. Packs choose their materials from it; a price changed here changes every pack's cost.
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    if (!Array.isArray(data.materials)) return fail('INVALID', 'Daftar bahan kemasan tidak valid');
    const out = [];
    for (let i = 0; i < data.materials.length; i++) {
      const x = data.materials[i] || {}, raw = str(x.name);
      if (!raw) continue;
      const name = safeName(raw, 40);
      if (!name) return fail('INVALID', 'Nama bahan kemasan hanya boleh huruf dan angka (maks. 40)');
      const c = Number(x.cost === '' || x.cost === undefined || x.cost === null ? NaN : x.cost);
      if (!isFinite(c) || c < 0 || c > 10000000) return fail('INVALID', 'Harga ' + name + ' per buah tidak valid');
      if (out.some(function (o) { return o.n.toLowerCase() === name.toLowerCase(); })) return fail('INVALID', name + ' ada dua kali di daftar');
      out.push({ n: name, c: Math.round(c) });
    }
    if (out.length > REPACK_MAT_MAX) return fail('INVALID', 'Paling banyak ' + REPACK_MAT_MAX + ' bahan kemasan');
    const before = matCatalog(), ch = [];
    out.forEach(function (x) { const b = before.find(function (y) { return y.name.toLowerCase() === x.n.toLowerCase(); }); if (!b) ch.push('+ ' + x.n + ' ' + rpTxt(x.c)); else if (b.cost !== x.c) ch.push(x.n + ' ' + rpTxt(b.cost) + ' → ' + rpTxt(x.c)); });
    before.forEach(function (b) { if (!out.some(function (x) { return x.n.toLowerCase() === b.name.toLowerCase(); })) ch.push('− ' + b.name); });
    if (!ch.length) return done({ ok: true, unchanged: true, materials: out });
    const r0 = settingRows.find(function (r) { return r.skey === 'repack_materials'; });
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'repack_materials', svalue: JSON.stringify(out) });
    const txt = 'Daftar bahan kemasan diubah (harga per buah): ' + ch.join('; ') + ' — oleh ' + (role === 'manager' ? 'manajer ' : 'pemilik ') + me.name;
    logAct('atur_kemas', txt.slice(0, 1000), 'bahan', 0, 'info');
    notify(['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; }), txt, 'info');
    return done({ ok: true, materials: out });
  }

  case 'save_supplier': {
    // v56 (owner 2026-10-15: «الموردون يمكن للمحاسب والمدير إضافة المورد جديد مع الاسم اسم الشركة اسم المكان المهنة المواد التي يقدمها التي
    // يبيعها»): the accountant or the manager adds a supplier to the directory — name, company, place, trade, the goods it sells — or
    // edits one (data.edit: the name stays, it is what the goods-in notes and payments are filed under). The owner is told.
    if (['owner', 'manager', 'akuntan'].indexOf(role) < 0) return fail('FORBIDDEN', 'Hanya akuntan / manajer / pemilik');
    const x = data.supplier && typeof data.supplier === 'object' ? data.supplier : {};
    const name = safeName(x.name, 60);
    if (!name) return fail('INVALID', 'Nama pemasok wajib (huruf / angka, maks. 60)');
    const field = function (v, max) { return str(v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max); };
    const co = field(x.company, 80), pl = field(x.place, 120), tr = field(x.trade, 60), gd = field(x.goods, 400), nt = field(x.note, 300);
    const ph = str(x.phone) ? normPhone(x.phone) : '';
    if (str(x.phone) && !ph) return fail('INVALID', 'Nomor telepon pemasok tidak valid');
    if (!gd) return fail('INVALID', 'Isi barang yang dijual pemasok ini');
    const list = supDir(), at = list.findIndex(function (y) { return str(y.n).toLowerCase() === name.toLowerCase(); });
    const now = new Date().toISOString(), who = (role === 'manager' ? 'manajer ' : role === 'akuntan' ? 'akuntan ' : 'pemilik ') + me.name;
    let entry, txt;
    if (data.edit) {
      if (at < 0) return fail('NOT_FOUND', 'Pemasok ' + name + ' tidak ada di daftar');
      const b = list[at], ch = [];
      [['co', co, 'perusahaan'], ['pl', pl, 'tempat'], ['tr', tr, 'usaha'], ['gd', gd, 'barang'], ['ph', ph, 'telepon'], ['nt', nt, 'catatan']].forEach(function (f) { if (str(b[f[0]]) !== f[1]) ch.push(f[2] + ': ' + (f[1] || '—')); });
      if (!ch.length) return done({ ok: true, unchanged: true, supplier: b });
      entry = Object.assign({}, b, { co: co, pl: pl, tr: tr, gd: gd, ph: ph, nt: nt, ub: me.name, ua: now });
      list[at] = entry;
      txt = 'Data pemasok ' + b.n + ' diubah — ' + ch.join('; ') + ' — oleh ' + who;
    } else {
      if (at >= 0) return fail('DUPLICATE', 'Pemasok ' + list[at].n + ' sudah ada di daftar');
      if (list.length >= SUP_DIR_MAX) return fail('INVALID', 'Paling banyak ' + SUP_DIR_MAX + ' pemasok');
      entry = { n: name, co: co, pl: pl, tr: tr, gd: gd, ph: ph, nt: nt, by: me.name, at: now };
      list.push(entry);
      txt = 'Pemasok baru: ' + name + [co, pl, tr].filter(Boolean).map(function (v) { return ' · ' + v; }).join('') + ' — menjual: ' + gd + ' — oleh ' + who;
    }
    const r0 = settingRows.find(function (r) { return r.skey === 'supplier_dir'; });
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'supplier_dir', svalue: JSON.stringify(list) });
    logAct('pemasok', txt.slice(0, 1000), name, 0, 'info');
    notify(['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; }), txt, 'info');
    return done({ ok: true, supplier: entry });
  }

  case 'repack_start': {
    // v50 (owner 2026-10-15: «تنطلق عملية التعبية باختيار العنصر الكبير … ثم الحاسوب يحسب مباشرة الكمية … وبعد عملية التعليب تقع الموافقة
    // على الكمية التي تمت عن طريق المدير فإن كانت كمية أقل فيرجى كتابتها وكم الكمية اللي ما زالت»): a repack in two steps.
    //  1. repack_start (cashier, manager, owner): the bulk and how much of it is taken out to pack (from_qty), the pack (already set
    //     up from this bulk); the server works out the packs it should give (whole packs: from_qty ÷ size) and takes the bulk out of
    //     stock at once (it is on the packing table now). The manager is told to confirm the result when the packing is done.
    //  2. repack_finish (manager / owner): the packs really made and the bulk left over (back to the bulk's stock); the packs enter
    //     the stock with their cost, the loss and the yield are recorded; the owner and the accountant are told.
    // The same pack from the same bulk cannot be started twice before it is finished (two cashiers, one job).
    if (['owner', 'manager', 'kasir'].indexOf(role) < 0) return fail('FORBIDDEN', 'Tidak diizinkan');
    const cid = str(data.client_id).slice(0, 60);
    const recent = rows('Get Recent Repacks'), open = rows('Get Open Repacks');
    if (cid) {
      const same = open.concat(recent).find(function (r) { return str(r.client_id) === cid; });
      if (same) return done({ ok: true, duplicate: true, repack: repackOut(same) });
    }
    const bulk = productById[String(data.from_product_id)], to = productById[String(data.to_product_id)];
    if (!bulk || bulk.active === false) return fail('NOT_FOUND', 'Produk curah tidak ditemukan');
    if (!to || to.active === false) return fail('NOT_FOUND', 'Produk kemasan tidak ditemukan');
    if (!(num(to.repack_from) > 0) || !(num(to.repack_qty) > 0)) return fail('INVALID', str(to.name) + ' belum diatur sebagai kemasan ulang (manajer mengaturnya dulu)');
    if (Number(to.repack_from) !== Number(bulk.id)) return fail('INVALID', str(to.name) + ' dibuat dari ' + str((productById[String(to.repack_from)] || {}).name || '—') + ', bukan dari ' + str(bulk.name));
    const pend = pendingRepackFor(bulk.id); // a cashier's v38 request still waiting for this bulk is decided (or cancelled) first
    if (pend) return repackBusy(pend);
    const size = num(to.repack_qty), fromQty = Math.round(num(data.from_qty) * 1000) / 1000;
    const badSize = sizeBad(bulk, to, size, true); // v72: a content that does not match the names is fixed by the manager first
    if (badSize) return badSize;
    if (!(fromQty > 0)) return fail('INVALID', 'Jumlah curah yang dikemas tidak valid');
    if (fromQty > num(bulk.stock) + 1e-9) return fail('INVALID', 'Stok ' + str(bulk.name) + ' tidak cukup (' + fmtN(bulk.stock) + ' ' + str(bulk.unit) + ')');
    const planned = KMeasure.packs(fromQty, size);
    if (planned < 1) return fail('INVALID', fmtN(fromQty) + ' ' + str(bulk.unit) + ' kurang dari isi satu kemasan (' + sizeStr(size) + ' ' + str(bulk.unit) + packMeasureTxt(bulk, to, size) + ')');
    const busy = open.find(function (r) { return Number(r.from_product_id) === Number(bulk.id) && Number(r.to_product_id) === Number(to.id); });
    if (busy) {
      Object.keys(ops).forEach(function (k) { ops[k] = []; });
      return done({ ok: false, error: 'REPACK_BUSY',
        message: str(busy.started_by || busy.user) + ' sedang mengemas ' + str(busy.from_name) + ' ' + fmtN(busy.from_qty) + ' ' + str(busy.from_unit) + ' → ' + str(busy.to_name) + ' (mulai ' + wibStamp(busy.started_at || busy.repack_time) + ', ' + str(busy.repack_id) + '). Selesaikan dulu: manajer mengonfirmasi hasilnya.',
        busy: { repack_id: str(busy.repack_id), by: str(busy.started_by || busy.user), at: str(busy.started_at || busy.repack_time), from_name: str(busy.from_name), from_qty: num(busy.from_qty), from_unit: str(busy.from_unit), to_name: str(busy.to_name), planned: num(busy.planned_qty) } });
    }
    if (data.confirm_recent !== true) {
      const last = recent.concat(open).filter(function (r) { return Number(r.from_product_id) === Number(bulk.id) && Date.now() - Date.parse(r.started_at || r.repack_time) < REPACK_RECENT_MS; })
        .sort(function (a1, b1) { return String(a1.started_at || a1.repack_time).localeCompare(String(b1.started_at || b1.repack_time)); }).pop();
      if (last) {
        Object.keys(ops).forEach(function (k) { ops[k] = []; });
        const lq = str(last.status) === 'proses' ? num(last.planned_qty) : num(last.to_qty);
        return done({ ok: false, error: 'REPACK_RECENT',
          message: str(last.started_by || last.user) + ' sudah mengemas ulang ' + str(last.from_name) + ' ' + fmtN(last.from_qty) + ' ' + str(last.from_unit) + ' → ' + str(last.to_name) + ' x' + fmtN(lq) + ' pada ' + wibStamp(last.started_at || last.repack_time) + ' (' + str(last.repack_id) + '). Kalau ini kemas ulang lain (bukan yang sama), tekan "Ya, ini kemas ulang baru".',
          recent: { repack_id: str(last.repack_id), user: str(last.started_by || last.user), at: str(last.started_at || last.repack_time), from_name: str(last.from_name), from_qty: num(last.from_qty), from_unit: str(last.from_unit), to_name: str(last.to_name), to_qty: lq } });
      }
    }
    const now = new Date().toISOString(), date = jkDate(), fromOld = num(bulk.stock), fromNew = Math.round((fromOld - fromQty) * 1000) / 1000;
    ops.products.push(forWrite(Object.assign({}, bulk, { stock: fromNew }), bulk.id));
    ops.guard.push({ type: 'stock_claim', product_id: bulk.id, from: fromOld, to: fromNew, from_name: str(bulk.name) });
    const rp = {
      repack_id: 'RP' + rand(6), repack_date: date, repack_time: now, user: me.name, status: 'proses',
      from_product_id: bulk.id, from_name: str(bulk.name), from_unit: str(bulk.unit), from_qty: fromQty,
      to_product_id: to.id, to_name: str(to.name), to_unit: str(to.unit), to_qty: 0, pack_size: size,
      expected_qty: planned, planned_qty: planned, planned_from_qty: fromQty, yield_pct: 0, loss_qty: 0, remaining_qty: 0,
      packaging_cost: Math.max(0, money(data.packaging_cost)), unit_cost: 0, materials_cost: 0, bulk_cost: money(bulk.cost_price),
      exp_date: isDate(data.exp_date) ? data.exp_date : '', note: str(data.note).slice(0, 300),
      requested_by: '', approved_by: '', request_id: '', client_id: cid, started_by: me.name, started_at: now, confirmed_by: '', confirmed_at: ''
    };
    ops.repacks.push(forWrite(rp, -1));
    ops.purchases.push(forWrite({ purchase_date: date, supplier: 'KEMAS ULANG', product_id: bulk.id, name: str(bulk.name), qty: -fromQty, cost_price: money(bulk.cost_price), total: 0,
      note: ('diambil untuk dikemas → ' + str(to.name) + ' (rencana ' + planned + ', ' + rp.repack_id + ') ' + rp.note).trim(), user: me.name, photo_id: '', exp_date: '' }, -1));
    const who = { owner: 'pemilik', manager: 'manajer', kasir: 'kasir' }[role] || role;
    const txt = 'Mulai kemas ulang oleh ' + who + ' ' + me.name + ' (' + wibStamp(now) + ', ' + rp.repack_id + '): ' + str(bulk.name) + ' ' + fmtN(fromQty) + ' ' + str(bulk.unit) +
      ' diambil → ' + str(to.name) + ' (' + sizeStr(size) + ' ' + str(bulk.unit) + packMeasureTxt(bulk, to, size) + ' per ' + str(to.unit || 'pcs') + ') = ' + planned + ' kemasan rencana' +
      (Math.round((fromQty - planned * size) * 1000) / 1000 > 0 ? ', sisa ' + fmtN(Math.round((fromQty - planned * size) * 1000) / 1000) + ' ' + str(bulk.unit) : '') +
      ' | stok ' + str(bulk.name) + ' ' + fmtN(fromOld) + ' → ' + fmtN(fromNew) + ' ' + str(bulk.unit) + (data.confirm_recent === true ? ' — dikonfirmasi bukan kemas ulang ganda' : '') +
      '. Setelah selesai, manajer atau akuntan mengonfirmasi jumlah kemasan jadi.';
    logAct('kemas_ulang', txt, rp.repack_id, 0, 'info');
    notify(['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; }), txt, 'info'); // v63: the accountant may confirm too
    return done({ ok: true, repack: repackOut(rp), stock: [{ product_id: bulk.id, stock: fromNew }] });
  }

  case 'repack_finish': {
    // v50 step 2 (see repack_start): the manager / owner confirms what the packing gave — packs made (to_qty) and the bulk left
    // over (remaining_qty, back to the bulk's stock); cancel: nothing was packed, all of it goes back.
    // v63 (owner 2026-10-20: «المدير و المحاسب»): the manager or the accountant confirms the packs made (the owner too)
    if (role !== 'owner' && role !== 'manager' && role !== 'akuntan') return fail('FORBIDDEN', 'Hanya manajer, akuntan atau pemilik yang mengonfirmasi hasil kemas ulang');
    const r = rows('Get Repack By Id').find(function (x) { return str(x.repack_id) === str(data.repack_id); });
    if (!r) return fail('NOT_FOUND', 'Kemas ulang tidak ditemukan');
    if (str(r.status) !== 'proses') return fail('INVALID', 'Kemas ulang ' + str(r.repack_id) + ' sudah ' + (str(r.status) === 'batal' ? 'dibatalkan' : 'dikonfirmasi') + (str(r.confirmed_by) ? ' oleh ' + str(r.confirmed_by) : ''));
    const bulk = productById[String(r.from_product_id)], to = productById[String(r.to_product_id)];
    if (!bulk || !to) return fail('NOT_FOUND', 'Produk curah / kemasan tidak ditemukan');
    const F = num(r.from_qty), cancel = data.cancel === true;
    let size = num(r.pack_size) > 0 ? num(r.pack_size) : num(to.repack_qty);
    // v72: a repack started with a content that did not match the names (before the check) is confirmed with the right content:
    // the corrected set-up when it fits the names, else the content the names give
    const wantSize = KMeasure.size(bulk, to);
    if (wantSize && !KMeasure.fits(size, wantSize)) size = KMeasure.fits(num(to.repack_qty), wantSize) ? num(to.repack_qty) : wantSize;
    const made = cancel ? 0 : Math.round(num(data.to_qty) * 1000) / 1000;
    const rem = cancel ? F : Math.round(num(data.remaining_qty) * 1000) / 1000;
    if (!cancel && !(made > 0)) return fail('INVALID', 'Isi jumlah kemasan yang jadi (atau batalkan kemas ulang ini)');
    if (!(rem >= 0) || rem > F + 1e-9) return fail('INVALID', 'Sisa curah harus antara 0 dan ' + fmtN(F) + ' ' + str(r.from_unit));
    const used = Math.round((F - rem) * 1000) / 1000;
    if (!cancel && !(used > 0)) return fail('INVALID', 'Tidak ada curah yang terpakai: periksa sisa curah');
    if (made * size > used * 1.1 + 1e-9) return fail('INVALID', fmtN(made) + ' kemasan × ' + sizeStr(size) + ' ' + str(r.from_unit) + packMeasureTxt(bulk, to, size) + ' lebih dari curah yang terpakai (' + fmtN(used) + ' ' + str(r.from_unit) + ')');
    const matCost = Math.round(repackCostPer(to) * made), other = Math.max(0, money(r.packaging_cost)) + Math.max(0, money(data.packaging_cost));
    const packCost = cancel ? 0 : other + matCost;
    const bulkCost = num(r.bulk_cost) > 0 ? money(r.bulk_cost) : money(bulk.cost_price);
    const unitCost = made > 0 ? Math.round((used * bulkCost + packCost) / made) : 0;
    const expected = size > 0 ? Math.round(used / size * 1000) / 1000 : 0;
    const yieldPct = expected > 0 ? Math.round(made / expected * 1000) / 10 : 0, loss = Math.round((used - made * size) * 1000) / 1000;
    const now = new Date().toISOString(), date = jkDate(), stock = [];
    if (rem > 0) {
      const bOld = num(bulk.stock), bNew = Math.round((bOld + rem) * 1000) / 1000;
      ops.products.push(forWrite(Object.assign({}, bulk, { stock: bNew }), bulk.id));
      ops.guard.push({ type: 'stock_claim', product_id: bulk.id, from: bOld, to: bNew, from_name: str(bulk.name), plain: true });
      ops.purchases.push(forWrite({ purchase_date: date, supplier: 'KEMAS ULANG', product_id: bulk.id, name: str(bulk.name), qty: rem, cost_price: bulkCost, total: 0,
        note: (cancel ? 'kemas ulang dibatalkan, curah kembali (' : 'sisa curah dikembalikan (') + str(r.repack_id) + ')', user: me.name, photo_id: '', exp_date: '' }, -1));
      stock.push({ product_id: bulk.id, stock: bNew });
    }
    let toCost = money(to.cost_price);
    if (made > 0) {
      const oldTo = Math.max(0, num(to.stock)), toNew = Math.round((num(to.stock) + made) * 1000) / 1000;
      toCost = oldTo + made > 0 ? Math.round((oldTo * money(to.cost_price) + made * unitCost) / (oldTo + made)) : unitCost;
      ops.products.push(forWrite(Object.assign({}, to, { stock: toNew, cost_price: toCost }), to.id));
      ops.purchases.push(forWrite({ purchase_date: date, supplier: 'KEMAS ULANG', product_id: to.id, name: str(to.name), qty: made, cost_price: unitCost, total: 0,
        note: ('dari ' + str(bulk.name) + ' ' + used + ' ' + str(bulk.unit) + ' (' + str(r.repack_id) + ', dikonfirmasi ' + me.name + ') ' + str(r.note)).trim(), user: me.name, photo_id: '', exp_date: str(r.exp_date) }, -1));
      const so = { product_id: to.id, stock: toNew }; if (role === 'owner') so.cost_price = toCost; stock.push(so);
    }
    const mats = cancel ? [] : useMaterials(to, made, str(r.repack_id) + ', dikonfirmasi ' + me.name, stock, date); // v63
    const nr = Object.assign({}, r, {
      status: cancel ? 'batal' : 'selesai', repack_date: date, from_qty: used, to_qty: made, expected_qty: expected, yield_pct: yieldPct, loss_qty: cancel ? 0 : loss, pack_size: size,
      remaining_qty: rem, packaging_cost: packCost, materials_cost: cancel ? 0 : matCost, unit_cost: unitCost, confirmed_by: me.name, confirmed_at: now,
      note: (str(r.note) + (str(data.note) ? (str(r.note) ? ' | ' : '') + str(data.note).slice(0, 200) : '')).slice(0, 500)
    });
    ops.repacks.push(forWrite(nr, r.id));
    ops.guard.push({ type: 'repack_close', repack_id: str(r.repack_id) });
    const by = (role === 'manager' ? 'manajer ' : role === 'akuntan' ? 'akuntan ' : 'pemilik ') + me.name, start = 'dimulai ' + str(r.started_by || r.user) + ' ' + wibStamp(r.started_at || r.repack_time);
    const txt = cancel
      ? 'Kemas ulang DIBATALKAN oleh ' + by + ' (' + str(r.repack_id) + ', ' + start + '): ' + str(r.from_name) + ' ' + fmtN(F) + ' ' + str(r.from_unit) + ' kembali ke stok curah, tidak ada ' + str(r.to_name) + ' yang dibuat.'
      : 'Kemas ulang selesai, dikonfirmasi ' + by + ' (' + str(r.repack_id) + ', ' + start + '): ' + repackText(nr) + ' — rencana ' + fmtN(r.planned_qty) + ', jadi ' + fmtN(made) +
        (rem > 0 ? '; sisa curah ' + fmtN(rem) + ' ' + str(r.from_unit) + ' kembali ke stok' : '') + (made < num(r.planned_qty) ? ' — KURANG ' + fmtN(Math.round((num(r.planned_qty) - made) * 1000) / 1000) + ' dari rencana' : '') + materialsText(mats);
    const matShort = mats.some(function (u) { return u.short; });
    costWhy = { ref: str(r.repack_id), note: 'dari ' + str(r.from_name) }; // v86
    logAct('kemas_ulang', txt, str(r.repack_id), 0, cancel || yieldPct < 95 || made < num(r.planned_qty) || matShort ? 'warn' : 'info');
    // v63: the owner is told what one pack cost (bulk + materials + labour and other costs); the others get the same news without it
    const costTxt = cancel || !(made > 0) ? '' : ' — biaya per ' + (str(r.to_unit) || 'pcs') + ': ' + rpTxt(unitCost) + ' (curah ' + rpTxt(Math.round(used * bulkCost / made)) + ', bahan ' + rpTxt(Math.round(matCost / made)) + (other > 0 ? ', upah & lain ' + rpTxt(Math.round(other / made)) : '') + ')';
    const lvl = cancel || yieldPct < 95 || matShort ? 'warn' : 'info';
    if (!costTxt) notify(['owner', 'manager', 'akuntan'].filter(function (x) { return x !== role; }), txt, lvl); // a cancel: one notice for all
    else {
      if (role !== 'owner') notify(['owner'], txt + costTxt, lvl);
      notify(['manager', 'akuntan'].filter(function (x) { return x !== role; }), txt, lvl);
    }
    return done({ ok: true, repack: repackOut(nr), stock: stock });
  }

  case 'cancel_repack': {
    // v38: a request still pending after 24 h can be cancelled by the cashier who asked or by the manager / accountant,
    // so the lock on the bulk product never sticks for ever.
    const a = approvalById(String(data.request_id || ''));
    if (!a || a.kind !== 'repack') return fail('NOT_FOUND', 'Permintaan kemas ulang tidak ditemukan');
    if (a.status !== 'pending') return fail('INVALID', 'Permintaan sudah diputuskan' + (str(a.decided_by) ? ' oleh ' + str(a.decided_by) : '') + ': ' + a.status);
    const mine = str(a.cashier).toLowerCase() === me.name.toLowerCase();
    if (!mine && !canDecide(a)) return fail('FORBIDDEN', 'Hanya peminta atau manajer/akuntan yang bisa membatalkan');
    const age = Date.now() - Date.parse(a.created_at);
    if (age < REPACK_STALE_MS) return fail('TOO_EARLY', 'Bisa dibatalkan setelah 24 jam (mulai ' + wibStamp(new Date(Date.parse(a.created_at) + REPACK_STALE_MS).toISOString()) + '). Sebelum itu manajer/akuntan memutuskannya.');
    const na = Object.assign({}, a, { status: 'cancelled', decided_by: me.name, decided_at: new Date().toISOString(), note: (str(data.note) || 'dibatalkan setelah 24 jam menunggu').slice(0, 300) });
    ops.approvals.push(forWrite(na, a.id));
    ops.guard.push({ type: 'decide', request_id: a.request_id });
    notify(['owner', 'manager', 'akuntan'], 'Permintaan kemas ulang ' + str(a.request_id) + ' (diminta ' + str(a.cashier) + ' ' + wibStamp(a.created_at) + ') DIBATALKAN oleh ' + me.name + ': ' + str(a.summary).replace(/^Minta kemas ulang /, '').slice(0, 300), 'info');
    return done({ ok: true, approval: approvalOut(na) });
  }

  case 'stock_count': {
    // v40: a whole-store count fits in one table (the store has ~1,900 products); more is refused, never cut silently
    if (Array.isArray(data.counts) && data.counts.length > 2000) return fail('INVALID', 'Maksimal 2000 barang sekali kirim');
    const list = Array.isArray(data.counts) ? data.counts : [];
    const lines = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i] || {};
      const p = productById[String(it.product_id)];
      if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan: ' + it.product_id);
      if (it.counted === undefined || it.counted === null || it.counted === '' || !(num(it.counted) >= 0)) return fail('INVALID', 'Jumlah hitung tidak valid: ' + p.name);
      const counted = Math.round(num(it.counted) * 1000) / 1000;
      const system = Math.round(num(p.stock) * 1000) / 1000;
      lines.push({ product_id: p.id, name: str(p.name), unit: str(p.unit), system: system, counted: counted, diff: Math.round((counted - system) * 1000) / 1000 });
    }
    if (!lines.length) return fail('INVALID', 'Belum ada barang yang dihitung');
    const note = str(data.note).slice(0, 300);
    const changed = lines.filter(function (l) { return l.diff !== 0; });
    const cnt = 'Stok opname ' + lines.length + ' barang, ' + changed.length + ' selisih: ' + changed.slice(0, 20).map(function (l) { return l.name + ' ' + l.system + '→' + l.counted; }).join('; ');
    // v40 (owner 2026-10-12: «المدير هو من يقوم بالتغيير ويصل مجرد إعلام فقط للمالك»): the owner's AND the manager's own count is
    // applied at once; for the manager's, the owner gets a notice only (no approval).
    if (role === 'owner' || role === 'manager') {
      logAct('opname', cnt, '', 0, changed.length ? 'warn' : 'info');
      if (role === 'manager') notify(['owner'], 'Stok opname oleh manajer ' + me.name + ' langsung diterapkan: ' + lines.length + ' barang, ' + changed.length + ' selisih' + countValueText(lines) +
        (changed.length ? ': ' + changed.slice(0, 10).map(function (l) { return l.name + ' ' + l.system + '→' + l.counted; }).join('; ') : ''), changed.length ? 'warn' : 'info');
      const st0 = applyCount(lines, note, me.name);
      return done({ ok: true, applied: true, lines: lines, stock: st0, opname: opnameStatus() });
    }
    // v40 (owner 2026-10-12: «إصلاح عدد المخزون يقوم بها الكاشير أو العامل ويرسلها للموافقة من المدير ويصل إشعار المالك …
    // جدول كامل يقوم المدير بموافقة مرة واحدة على الكل»): the cashier's (or accountant's) count goes to the MANAGER, who approves
    // the whole table with one tap; the owner is told. A new count by the same person while the earlier one still waits joins
    // that same table (one approval, not several).
    const apRole = 'manager';
    const opSummary = function (ls) { const ch = ls.filter(function (l) { return num(l.diff) !== 0; }); return ('Stok opname ' + ls.length + ' barang, ' + ch.length + ' selisih: ' + ch.slice(0, 20).map(function (l) { return l.name + ' ' + l.system + '→' + l.counted; }).join('; ')).slice(0, 1500); };
    const prev = approvalRows.find(function (x) { return x.kind === 'opname' && x.status === 'pending' && str(x.cashier).toLowerCase() === str(me.name).toLowerCase(); });
    let pl0 = {};
    if (prev) { try { pl0 = JSON.parse(prev.payload || '{}'); } catch (e) { pl0 = {}; } }
    const byPid = {};
    (Array.isArray(pl0.lines) ? pl0.lines : []).forEach(function (l) { byPid[String(l.product_id)] = l; });
    lines.forEach(function (l) { byPid[String(l.product_id)] = l; }); // a product counted again: the newer count wins
    const merged = Object.keys(byPid).map(function (k) { return byPid[k]; });
    if (prev && merged.length <= 2000) { // a table never grows past 2000 lines (then a new one starts) — nothing is ever dropped
      const up = Object.assign({}, prev, { approver_role: apRole, summary: opSummary(merged), note: [str(prev.note), note].filter(Boolean).join(' | ').slice(0, 300),
        payload: JSON.stringify({ lines: merged, counted_at: new Date().toISOString(), by: me.name }) });
      ops.approvals.push(forWrite(up, prev.id));
      logAct('minta_opname', 'Tambah ke ' + prev.request_id + ': ' + cnt, prev.request_id, 0, 'info');
      return done({ ok: true, applied: false, merged: true, request_id: prev.request_id, approval: approvalOut(up), lines: merged });
    }
    logAct('minta_opname', 'Minta ' + cnt, '', 0, 'info');
    const a = newApproval({
      kind: 'opname', approver_role: apRole, ref: 'OP' + rand(5), note: note,
      summary: opSummary(lines),
      payload: JSON.stringify({ lines: lines, counted_at: new Date().toISOString(), by: me.name })
    });
    ops.approvals.push(forWrite(a, -1));
    notify(['owner'], 'Stok opname dari ' + me.name + ': ' + lines.length + ' barang, ' + changed.length + ' selisih — menunggu persetujuan manajer (' + a.request_id + ')', changed.length ? 'warn' : 'info');
    return done({ ok: true, applied: false, request_id: a.request_id, approval: approvalOut(a), lines: lines });
  }

  case 'save_expense': {
    const CATS = ['sewa', 'gaji', 'listrik_air', 'transport', 'iklan', 'kemasan', 'perawatan', 'lain'];
    // v81 (staff 2026-12-08: «we enter an expense, but it does not appear in the history … when we refresh the page, the same expense
    // appears twice»): the first request was saved but its answer was lost (a slow line), the app put it in its outbox and sent it
    // again. The form's client id is kept with the expense: the same form sent again is recorded once (and answered as saved).
    const expCid = str(data.client_id).slice(0, 60);
    const expDup = expCid ? rows('Get Expense By Client').find(function (x) { return str(x.client_id) === expCid; }) : null;
    if (expDup) return done({ ok: true, duplicate: true, expense: clean(expDup), shift: shiftOut(myShift) });
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah tidak valid');
    // v36 (owner 2026-10-11: "صورة فاتورة المصاريف والتطبيق يتحقق من العدد والكمية والسعر المكتوب"): optional item lines
    // (item, qty, unit price → line total); when given, their sum must equal the amount.
    const xl = expenseLinesIn(data.lines);
    if (xl.error) return fail('INVALID', xl.error);
    const expLines = xl.lines;
    const linesSum = expLines.reduce(function (a1, l) { return a1 + l.total; }, 0);
    if (expLines.length && Math.abs(linesSum - amount) > 0.5) return fail('INVALID', 'Total rincian Rp ' + linesSum + ' tidak sama dengan jumlah Rp ' + amount);
    // v29 (owner 2026-10-10): an expense may carry a photo of the invoice; the AI reads its total (photo kind
    // 'biaya') and we check it against the typed amount. A clear difference needs a reason (as goods-in / payments do).
    // v36: the AI-read lines are compared line by line too (count, qty, unit price, total). Without the AI (no key /
    // unreadable photo) the expense is saved and marked "cek manual" for the manager / accountant — never blocked.
    const expPhotoId = str(data.photo_id);
    let photoNote = '';
    let cmp = null;
    const reason = str(data.mismatch_reason).slice(0, 300);
    if (expPhotoId) {
      const ph = rows('Get Photo').find(function (x) { return x.photo_id === expPhotoId; });
      if (!ph || ph.kind !== 'biaya') return fail('INVALID', 'Foto nota pengeluaran tidak ditemukan');
      let pex = {};
      try { pex = JSON.parse(ph.extracted || '{}'); } catch (e2) { pex = {}; }
      cmp = expenseCompare(expLines, amount, pex);
      const pamt = cmp.invoice.total;
      if (cmp.status === 'selisih') {
        if (!reason) { Object.keys(ops).forEach(function (k) { ops[k] = []; }); return done({ ok: false, error: 'MISMATCH', message: 'Tidak sama dengan nota: ' + expenseDiffText(cmp.diffs), photo_amount: pamt, check: cmp }); }
        photoNote = ' [nota: selisih ' + (pamt !== null && pamt !== amount ? 'input Rp ' + amount + ' / nota Rp ' + pamt : expenseDiffText(cmp.diffs).slice(0, 120)) + ' — alasan: ' + reason + ']';
      } else photoNote = cmp.status === 'cocok' ? ' [nota: cocok Rp ' + pamt + ']' : ' [nota: perlu cek]';
    }
    const e = {
      expense_date: isDate(data.expense_date) ? data.expense_date : new Date().toISOString().slice(0, 10),
      category: CATS.indexOf(data.category) >= 0 ? data.category : 'lain', amount: amount,
      note: (str(data.note) + photoNote).slice(0, 500), user: me.name, photo_id: expPhotoId,
      paid_from: data.paid_from === 'lain' ? 'lain' : (data.paid_from === 'kas' || myShift ? 'kas' : 'lain'),
      lines: expLines.length ? JSON.stringify(expLines) : '', check_status: cmp ? cmp.status : '', request_id: '', checked_by: '',
      client_id: expCid
    };
    // A difference (or a photo the AI could not read) goes to the manager / accountant like a goods-in mismatch;
    // the money is already out, so the expense is recorded now and the approval marks it checked / rejected.
    let ap = null;
    if (cmp && cmp.status !== 'cocok' && role !== 'owner') {
      const need = role === 'kasir' ? 'mgr_akuntan' : 'owner';
      const what = cmp.status === 'selisih' ? 'Selisih nota pengeluaran' : 'Cek manual nota pengeluaran';
      ap = newApproval({ kind: 'expense_check', approver_role: need, ref: 'EX' + rand(6), total: amount, note: reason,
        summary: (what + ' ' + e.category + ' Rp ' + amount + (cmp.invoice.vendor ? ' (' + cmp.invoice.vendor + ')' : '') + (cmp.diffs.length ? ': ' + expenseDiffText(cmp.diffs) : '') + (reason ? ' | alasan: ' + reason : '')).slice(0, 1500),
        payload: JSON.stringify({ status: cmp.status, category: e.category, amount: amount, note: str(data.note).slice(0, 300), paid_from: e.paid_from, expense_date: e.expense_date,
          lines: expLines, rows: cmp.rows, diffs: cmp.diffs, invoice: cmp.invoice, reason: reason, photo_id: expPhotoId, by: me.name }) });
      ops.approvals.push(forWrite(ap, -1));
      e.request_id = ap.request_id;
      if (cmp.status === 'selisih') notify(['owner', 'manager'], 'Selisih nota pengeluaran oleh ' + me.name + ' Rp ' + amount + ': ' + expenseDiffText(cmp.diffs).slice(0, 250), 'warn');
    }
    ops.expenses.push(forWrite(e, -1));
    let shAfter = null;
    if (myShift && e.paid_from === 'kas') {
      const sh = Object.assign({}, myShift, { cash_out: money(myShift.cash_out) + amount });
      addMove(sh, 'out', amount, 'Pengeluaran ' + e.category + ': ' + e.note);
      ops.shifts.push(forWrite(sh, myShift.id));
      shAfter = sh;
    }
    logAct('biaya', 'Pengeluaran ' + e.category + ' Rp ' + amount + (e.note ? ': ' + e.note : '') + ' (' + e.paid_from + ')' + (expLines.length ? ' — ' + expLines.length + ' baris' : ''), e.request_id, amount, cmp && cmp.status === 'selisih' ? 'warn' : 'info');
    const exOut = { ok: true, expense: Object.assign({ id: null }, e) };
    if (shAfter) exOut.shift = shiftOut(shAfter); // v81: the drawer with this expense in it (the app shows it at once)
    if (cmp) exOut.check = cmp;
    if (ap) { exOut.check_request_id = ap.request_id; exOut.approval = approvalOut(ap); }
    return done(exOut);
  }

  case 'open_shift': {
    // Kasir accounts always; the manager may open her own drawer when she works as cashier (her opening goes to the owner).
    if (role !== 'kasir' && role !== 'manager') return fail('FORBIDDEN', 'Buka kas hanya dari akun kasir atau manajer (aplikasi Khair Kasir)');
    if (myShift) return done({ ok: true, already: true, shift: shiftOut(myShift) });
    const opening = money(data.opening_cash);
    if (opening < 0) return fail('INVALID', 'Modal awal tidak valid');
    const sh = {
      shift_id: 'SH' + rand(6), cashier: me.name, shift_date: isDate(data.shift_date) ? data.shift_date : jkDate(),
      opened_at: new Date().toISOString(), closed_at: '', status: 'open', opening_cash: opening,
      cash_sales: 0, cash_payments: 0, cash_in: 0, cash_out: 0, sales_count: 0, sales_total: 0,
      expected_cash: 0, counted_cash: 0, difference: 0, moves: '[]', note: str(data.note),
      transfer_sales: 0, qris_sales: 0, card_sales: 0, debt_sales: 0, items_qty: 0
    };
    ops.shifts.push(forWrite(sh, -1));
    // Every morning's opening count goes to the manager / owner to check and approve (selling is not blocked).
    const last = rows('Get Range Shifts').filter(function (x) { return x.status === 'closed'; })
      .sort(function (a1, b1) { return String(b1.closed_at).localeCompare(String(a1.closed_at)); })[0] || null;
    const lastTxt = last ? ' — kas terakhir ditutup ' + str(last.closed_at).slice(0, 16).replace('T', ' ') + ' UTC oleh ' + str(last.cashier) + ': dihitung Rp ' + money(last.counted_cash) + ', selisih dengan pembukaan Rp ' + (opening - money(last.counted_cash)) : '';
    // v36 (owner 2026-10-11: "إشعار فتح الصندوق للمدير والمحاسب ليوافق كل صباح"): a cashier's opening goes to the manager
    // AND the accountant (mgr_akuntan) — either one approves, the first decision wins; the manager's own opening stays with the owner.
    const bk = newApproval({ kind: 'buka_kas', approver_role: role === 'manager' ? 'owner' : 'mgr_akuntan', ref: sh.shift_id, total: opening,
      summary: ('Buka kas ' + me.name + ': modal awal dihitung Rp ' + opening + lastTxt).slice(0, 1500), note: str(data.note),
      payload: JSON.stringify({ shift_id: sh.shift_id, opening_cash: opening, last_counted: last ? money(last.counted_cash) : null, last_cashier: last ? str(last.cashier) : '' }) });
    ops.approvals.push(forWrite(bk, -1));
    if (bk.approver_role === 'mgr_akuntan') notify(['manager', 'akuntan'], 'Buka kas ' + me.name + ': modal awal Rp ' + opening + ' — mohon dicek dan disetujui (Persetujuan)', last && money(last.counted_cash) !== opening ? 'warn' : 'info');
    logAct('buka_kas', 'Buka kas ' + me.name + ' Rp ' + opening + lastTxt, sh.shift_id, opening, last && money(last.counted_cash) !== opening ? 'warn' : 'info');
    return done({ ok: true, already: false, shift: shiftOut(sh), request_id: bk.request_id, approval: approvalOut(bk) });
  }

  case 'cash_move': {
    if (!myShift) return fail('SHIFT_REQUIRED', 'Buka kasir (shift) dulu');
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah tidak valid');
    if (!str(data.note)) return fail('INVALID', 'Keterangan wajib diisi');
    const type = data.type === 'in' ? 'in' : 'out';
    // v81: a cash move sent twice (lost answer, then the outbox) is recorded once — the form's id rides on the move
    const mvCid = str(data.client_id).slice(0, 60);
    if (mvCid) { let mv0 = []; try { mv0 = JSON.parse(myShift.moves || '[]'); } catch (e0) { mv0 = []; } if (mv0.some(function (m) { return m && m.cid === mvCid; })) return done({ ok: true, duplicate: true, shift: shiftOut(myShift) }); }
    const sh = Object.assign({}, myShift);
    if (type === 'in') sh.cash_in = money(sh.cash_in) + amount; else sh.cash_out = money(sh.cash_out) + amount;
    addMove(sh, type, amount, str(data.note).slice(0, 300), mvCid);
    ops.shifts.push(forWrite(sh, myShift.id));
    logAct('kas', (type === 'in' ? 'Kas masuk' : 'Kas keluar') + ' Rp ' + amount + ': ' + str(data.note).slice(0, 300), str(myShift.shift_id), amount, 'info');
    return done({ ok: true, shift: shiftOut(sh) });
  }

  case 'close_shift': {
    const target = data.cashier && isApprover ? shiftOf(data.cashier) : myShift;
    if (!target) return fail('NOT_FOUND', 'Tidak ada shift yang terbuka');
    // v29 (owner 2026-10-10): the cashier may count the cash drawer by banknote denomination. The app sends
    // data.denoms = [{value, count}] and the app-computed total; when present the server re-sums them (authoritative)
    // and records a readable breakdown in the shift note. A plain typed total still works (offline / coins only).
    const hasDenoms = Array.isArray(data.denoms) && data.denoms.some(function (d) { return num(d && d.value) > 0 && num(d && d.count) > 0; });
    if (!hasDenoms && (data.counted_cash === undefined || data.counted_cash === null || data.counted_cash === '')) return fail('INVALID', 'Isi jumlah uang yang dihitung');
    let denomSum = 0; const denomParts = [];
    if (hasDenoms) {
      data.denoms.forEach(function (d) {
        const val = Math.round(num(d && d.value)), cnt = Math.round(num(d && d.count));
        if (val > 0 && cnt > 0) { denomSum += val * cnt; denomParts.push(fmtN(val) + '×' + cnt); }
      });
    }
    const counted = hasDenoms ? denomSum : money(data.counted_cash);
    const denomNote = denomParts.length ? 'Rincian uang: ' + denomParts.join(', ') + ' = Rp ' + denomSum : '';
    const expected = money(target.opening_cash) + money(target.cash_sales) + money(target.cash_payments) + money(target.cash_in) - money(target.cash_out);
    const sh = Object.assign({}, target, {
      status: 'closed', closed_at: new Date().toISOString(), counted_cash: counted, expected_cash: expected, difference: counted - expected,
      note: (str(target.note) + (str(data.note) ? ' | ' + str(data.note) : '') + (denomNote ? ' | ' + denomNote : '') + (target.cashier !== me.name ? ' [ditutup oleh ' + me.name + ']' : '')).trim()
    });
    ops.shifts.push(forWrite(sh, target.id));
    logAct('tutup_kas', 'Tutup kas ' + str(target.cashier) + ': dihitung Rp ' + counted + ', seharusnya Rp ' + expected + ', selisih Rp ' + (counted - expected), str(target.shift_id), counted - expected, counted !== expected ? 'warn' : 'info');
    return done({ ok: true, shift: clean(sh) });
  }

  case 'check_approval': {
    const a = approvalById(String(data.request_id || ''));
    if (!a) return fail('NOT_FOUND', 'Permintaan tidak ditemukan');
    return done({ ok: true, approval: approvalOut(a) });
  }

  case 'request_return': {
    // Returns (retur). kind "pelanggan": a customer brings goods back to the counter (refund or less debt);
    // kind "pemasok": goods go back to the supplier (not to spec, bad quality…). The manager approves; above the limit
    // (settings return_owner_min_value / return_owner_min_qty) only the owner. The owner is always told (activity log).
    const kind = data.kind === 'pemasok' ? 'pemasok' : 'pelanggan';
    const st = readSettings();
    const reasonCode = RETURN_REASONS.indexOf(data.reason_code) >= 0 ? data.reason_code : '';
    if (!reasonCode) return fail('INVALID', 'Pilih alasan retur');
    const reasonNote = str(data.reason_note).slice(0, 300);
    if (reasonCode === 'lainnya' && !reasonNote) return fail('INVALID', 'Tulis alasan retur');
    const lines = Array.isArray(data.lines) ? data.lines.slice(0, 100) : [];
    if (!lines.length) return fail('INVALID', 'Pilih barang yang diretur');
    const agg = {};
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] || {};
      const p = productById[String(l.product_id)];
      if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan: ' + l.product_id);
      const q = Math.round(num(l.qty) * 1000) / 1000;
      if (!(q > 0)) return fail('INVALID', 'Jumlah tidak valid: ' + str(p.name));
      const cond = l.condition === 'rusak' ? 'rusak' : 'baik';
      const k = String(p.id) + '|' + (kind === 'pelanggan' ? cond : '');
      if (!agg[k]) agg[k] = { product_id: p.id, name: str(p.name), unit: str(p.unit), qty: 0, condition: kind === 'pelanggan' ? cond : '' };
      agg[k].qty = Math.round((agg[k].qty + q) * 1000) / 1000;
    }
    const list = Object.keys(agg).map(function (k) { return agg[k]; });
    const qtyByPid = {};
    list.forEach(function (l) { qtyByPid[String(l.product_id)] = Math.round(((qtyByPid[String(l.product_id)] || 0) + l.qty) * 1000) / 1000; });
    const ref = kind === 'pelanggan' ? str(data.invoice_no) : str(data.purchase_no);
    if (!ref) return fail('INVALID', kind === 'pelanggan' ? 'Nomor faktur pembelian wajib' : 'Nomor barang masuk (nota pemasok) wajib');
    const before = returnedBefore(ref);
    const returnId = 'RT' + jkDate().replace(/-/g, '').slice(2) + '-' + rand(4);
    let rec;
    if (kind === 'pelanggan') {
      const sale = rows('Get Sale By Invoice').find(function (s) { return s.invoice_no === ref; });
      if (!sale) return fail('NOT_FOUND', 'Faktur tidak ditemukan: ' + ref);
      if (sale.status === 'void') return fail('INVALID', 'Faktur ini sudah dibatalkan');
      const items = rows('Get Items By Invoice').filter(function (it) { return it.invoice_no === ref; });
      const sold = {}, value = {};
      items.forEach(function (it) { const k = String(it.product_id); sold[k] = (sold[k] || 0) + num(it.qty); value[k] = (value[k] || 0) + money(it.line_total); });
      const discRatio = money(sale.subtotal) > 0 ? Math.min(1, money(sale.discount) / money(sale.subtotal)) : 0;
      const over = [];
      Object.keys(qtyByPid).forEach(function (pid) {
        const left = Math.round(((sold[pid] || 0) - (before[pid] || 0)) * 1000) / 1000;
        if (qtyByPid[pid] > left + 1e-9) over.push(str(productById[pid].name) + ': dibeli ' + fmtN(sold[pid] || 0) + ', sudah diretur ' + fmtN(before[pid] || 0));
      });
      if (over.length) return fail('INVALID', 'Jumlah retur melebihi yang dibeli di faktur ini: ' + over.join('; '));
      list.forEach(function (l) {
        const pid = String(l.product_id);
        const unitNet = sold[pid] > 0 ? (value[pid] / sold[pid]) * (1 - discRatio) : 0;
        l.unit_price = Math.round(unitNet);
        l.value = Math.round(l.qty * unitNet);
      });
      const gross = list.reduce(function (a1, l) { return a1 + l.value; }, 0);
      const feePct = Math.min(50, Math.max(0, num(st.return_fee_pct)));
      const fee = Math.round(gross * feePct / 100);
      const method = ['tunai', 'transfer', 'potong_hutang', 'tukar'].indexOf(data.refund_method) >= 0 ? data.refund_method : 'tunai';
      const cust = customerById[String(sale.customer_id)] || null;
      if (method === 'potong_hutang' && !(cust && money(cust.debt_balance) > 0)) return fail('INVALID', 'Pelanggan ini tidak punya hutang untuk dipotong');
      if (str(data.returned_by) && !personName(data.returned_by)) return fail('INVALID', 'Nama orang yang mengembalikan hanya boleh huruf');
      if (str(data.returned_by_phone) && !normPhone(data.returned_by_phone)) return fail('INVALID', 'Nomor HP orang yang mengembalikan tidak valid');
      const by = personName(data.returned_by) || (cust ? str(cust.name) : str(sale.customer_name));
      if (!by) return fail('INVALID', 'Nama orang yang mengembalikan wajib');
      rec = {
        return_id: returnId, kind: kind, ref: ref, party_id: cust ? cust.id : 0, party_name: str(sale.customer_name), bought_by: str(sale.customer_name),
        bought_date: str(sale.sale_date), returned_by: by, returned_by_phone: normPhone(data.returned_by_phone), lines: list,
        qty_total: Math.round(list.reduce(function (a1, l) { return a1 + l.qty; }, 0) * 1000) / 1000, value: gross, fee_pct: feePct, fee: fee,
        refund: gross - fee, refund_method: method, reason_code: reasonCode, reason_note: reasonNote, photo_id: '', out_doc_no: '',
        carrier_type: '', carrier_name: '', carrier_vehicle: '', carrier_phone: ''
      };
    } else {
      const prows = rows('Get Purchase By No').filter(function (x) { return str(x.purchase_no) === ref && num(x.qty) > 0; });
      if (!prows.length) return fail('NOT_FOUND', 'Barang masuk tidak ditemukan: ' + ref);
      const bought = {}, cost = {};
      prows.forEach(function (x) { const k = String(x.product_id); bought[k] = (bought[k] || 0) + num(x.qty); cost[k] = money(x.cost_price); });
      const over = [];
      Object.keys(qtyByPid).forEach(function (pid) {
        const left = Math.round(((bought[pid] || 0) - (before[pid] || 0)) * 1000) / 1000;
        if (!bought[pid]) over.push(str(productById[pid].name) + ': tidak ada di nota ' + ref);
        else if (qtyByPid[pid] > left + 1e-9) over.push(str(productById[pid].name) + ': masuk ' + fmtN(bought[pid]) + ', sudah diretur ' + fmtN(before[pid] || 0));
        else if (qtyByPid[pid] > num(productById[pid].stock) + 1e-9) over.push(str(productById[pid].name) + ': stok hanya ' + fmtN(productById[pid].stock));
      });
      if (over.length) return fail('INVALID', 'Retur ke pemasok tidak bisa: ' + over.join('; '));
      const outDoc = docNo(data.out_doc_no);
      if (!outDoc) return fail('INVALID', 'Nomor nota / surat jalan barang keluar wajib (huruf, angka, / - . saja)');
      const photoId = str(data.photo_id);
      const ph = photoId ? rows('Get Photo').find(function (x) { return x.photo_id === photoId; }) : null;
      if (st.require_return_photo !== false && !ph) return fail('INVALID', 'Foto bukti barang keluar wajib');
      const carrier = readCarrier(data.carrier, true);
      if (carrier.error) return fail('INVALID', carrier.error);
      list.forEach(function (l) { l.unit_price = cost[String(l.product_id)] || 0; l.value = Math.round(l.qty * l.unit_price); });
      const gross = list.reduce(function (a1, l) { return a1 + l.value; }, 0);
      rec = {
        return_id: returnId, kind: kind, ref: ref, party_id: 0, party_name: str(prows[0].supplier), bought_by: '', bought_date: str(prows[0].purchase_date),
        returned_by: carrier.name || me.name, returned_by_phone: carrier.phone, lines: list,
        qty_total: Math.round(list.reduce(function (a1, l) { return a1 + l.qty; }, 0) * 1000) / 1000, value: gross, fee_pct: 0, fee: 0,
        refund: gross, refund_method: 'nota_kredit', reason_code: reasonCode, reason_note: reasonNote, photo_id: ph ? photoId : '', out_doc_no: outDoc,
        carrier_type: carrier.type, carrier_name: carrier.name, carrier_vehicle: carrier.vehicle, carrier_phone: carrier.phone
      };
    }
    const minVal = num(st.return_owner_min_value) > 0 ? num(st.return_owner_min_value) : 2000000;
    const minQty = num(st.return_owner_min_qty);
    const ownerNeeded = rec.value >= minVal || (minQty > 0 && rec.qty_total >= minQty);
    const summary = (kind === 'pelanggan' ? 'Retur pelanggan ' + rec.party_name + ' (dikembalikan ' + rec.returned_by + ') faktur ' + ref : 'Retur ke pemasok ' + rec.party_name + ' dari ' + ref + ', nota keluar ' + rec.out_doc_no) +
      ': ' + list.map(function (l) { return l.name + ' ' + fmtN(l.qty) + ' ' + l.unit + (l.condition === 'rusak' ? ' (rusak)' : ''); }).join('; ') +
      ' | ' + RETURN_REASON_TEXT[reasonCode] + (reasonNote ? ': ' + reasonNote : '') +
      (kind === 'pelanggan' ? ' | uang kembali Rp ' + rec.refund + ' (' + rec.refund_method + ')' + (rec.fee ? ', potongan retur Rp ' + rec.fee : '') : ' | nilai Rp ' + rec.value);
    const a = newApproval({
      kind: 'retur', approver_role: ownerNeeded ? 'owner' : 'manager', ref: returnId, client_id: str(data.client_id).slice(0, 60),
      customer_id: rec.party_id, customer_name: rec.party_name, total: kind === 'pelanggan' ? rec.refund : rec.value, debt_amount: 0,
      summary: summary.slice(0, 1500), note: reasonNote, payload: JSON.stringify(rec)
    });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_retur', summary + (ownerNeeded ? ' — butuh persetujuan pemilik' : ' — menunggu manajer'), returnId, a.total, 'warn');
    return done({ ok: true, request_id: a.request_id, return_id: returnId, approver_role: a.approver_role, approval: approvalOut(a) });
  }

  case 'propose_agreement': {
    // The owner and the manager agree on a limit: one proposes, the other confirms; each agreement is recorded.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const key = AGREED_KEYS.indexOf(data.key) >= 0 ? data.key : '';
    if (!key) return fail('INVALID', 'Batas tidak dikenal');
    const value = Math.round(num(data.value));
    if (!(value >= 0) || value > 1000000000 || (key === 'return_owner_min_value' && value < 1)) return fail('INVALID', 'Nilai tidak valid');
    const note = str(data.note).slice(0, 300);
    const label = key === 'return_owner_min_value' ? 'Batas retur yang perlu persetujuan pemilik: Rp ' : 'Batas jumlah barang retur untuk pemilik: ';
    const a = newApproval({ kind: 'kesepakatan', approver_role: role === 'owner' ? 'manager' : 'owner', ref: key, total: value,
      summary: ('Usul ' + me.name + ': ' + label + value + ' (sekarang ' + num(readSettings()[key]) + ')' + (note ? ' | ' + note : '')).slice(0, 1500), note: note,
      payload: JSON.stringify({ key: key, value: value, from: num(readSettings()[key]), proposed_by: me.name, proposed_role: role }) });
    ops.approvals.push(forWrite(a, -1));
    logAct('usul_kesepakatan', a.summary, a.request_id, value, 'info');
    return done({ ok: true, request_id: a.request_id, approval: approvalOut(a) });
  }

  case 'get_sale': {
    // One invoice by its number (returns at the counter): the sale, its lines and what was already returned or is pending.
    const no = str(data.invoice_no);
    const sale = rows('Get Sale By Invoice').find(function (x) { return x.invoice_no === no; });
    if (!no || !sale) return fail('NOT_FOUND', 'Faktur tidak ditemukan: ' + no);
    const items = rows('Get Items By Invoice').filter(function (it) { return it.invoice_no === no; }).map(function (it) { return strip(it, role); });
    const before = returnedBefore(no);
    const cust = customerById[String(sale.customer_id)] || null;
    return done({ ok: true, sale: strip(sale, role), items: items, returned: before, customer_debt: cust ? money(cust.debt_balance) : 0 });
  }

  case 'list_returns': {
    if (!canAudit && role !== 'kasir') return fail('FORBIDDEN', 'Tidak diizinkan');
    const done1 = rows('Get Range Returns').map(returnOut).filter(Boolean);
    const pending = approvalRows.filter(function (a) { return a.kind === 'retur' && a.status === 'pending'; }).map(function (a) {
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      return returnOut(Object.assign({}, pl, { status: 'pending', request_id: a.request_id, approver_role: a.approver_role, return_date: str(a.created_at).slice(0, 10), user: str(a.cashier) }));
    }).filter(Boolean);
    return done({ ok: true, returns: pending.concat(done1.sort(function (x, y) { return String(y.at).localeCompare(String(x.at)); })) });
  }

  case 'list_approvals': {
    if (!isApprover && role !== 'akuntan') return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    // The accountant only sees the shared "manager or accountant" approvals; owner/manager see all.
    const apOut = { ok: true, approvals: approvalRows.filter(function (a) { return a.status === 'pending' && (isApprover || a.approver_role === 'mgr_akuntan'); }).map(approvalOut) };
    // v38 (free Cloudflare plan): the owner sees how much of the daily free D1 allowance is used (yesterday and today, UTC)
    if (role === 'owner') {
      const uDay = new Date().toISOString().slice(0, 10), yDay = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const uSum = function (api, d) { return rows('Get D1 Usage').filter(function (x) { return x.api === api && x.month === d; }).reduce(function (a1, x) { return a1 + num(x.n); }, 0); };
      apOut.usage = { day: uDay, read: uSum('d1_read', uDay), write: uSum('d1_write', uDay), y_read: uSum('d1_read', yDay), y_write: uSum('d1_write', yDay), read_limit: 5000000, write_limit: 100000 };
    }
    return done(apOut);
  }

  case 'list_disputes': {
    // Open money items from corrections: refunds to pay (overcharge) and consultations to decide (undercharge).
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    var nowMs = Date.now();
    var dp = approvalRows.filter(function (a) { return (a.kind === 'refund' || a.kind === 'konsultasi') && a.status === 'pending'; }).map(function (a) {
      var pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      var expired = pl.expiry && Date.parse(pl.expiry) < nowMs;
      return { request_id: a.request_id, kind: a.kind, at: str(a.created_at), amount: money(a.total), customer_name: str(a.customer_name), summary: str(a.summary), can_decide: canDecide(a), expired: !!expired, payload: pl };
    }).sort(function (x, y) { return String(x.at).localeCompare(String(y.at)); });
    return done({ ok: true, disputes: dp });
  }

  case 'decide_refund': {
    // Pay a refund (overcharge). A walk-in reserve (cadangan) refund needs a photo of the returned invoice to verify.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const a = approvalById(String(data.request_id || ''));
    if (!a || a.kind !== 'refund') return fail('NOT_FOUND', 'Permintaan refund tidak ditemukan');
    if (a.status !== 'pending') return fail('INVALID', 'Sudah diputuskan: ' + a.status);
    if (!canDecide(a)) return fail('NEEDS_OWNER', 'Butuh persetujuan pemilik');
    let pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
    const act = data.decision === 'release' ? 'release' : 'paid';
    if (act === 'paid') {
      if (pl.channel === 'cadangan' && !str(data.photo_id)) return fail('PHOTO_REQUIRED', 'Cadangan: foto faktur pelanggan dulu untuk verifikasi');
      ops.approvals.push(forWrite(Object.assign({}, a, { status: 'approved', decided_by: me.name, decided_at: new Date().toISOString(), note: 'refund dibayar' + (str(data.photo_id) ? ' (foto ' + str(data.photo_id).slice(0, 40) + ')' : '') }), a.id));
      logAct('refund_bayar', 'Refund DIBAYAR ' + str(a.customer_name) + ' Rp ' + money(a.total) + ' (faktur ' + str(pl.invoice_no) + ')' + (str(data.photo_id) ? ' — terverifikasi foto' : ''), str(a.ref), money(a.total), 'warn');
      return done({ ok: true, approval: approvalOut(Object.assign({}, a, { status: 'approved' })) });
    }
    if (pl.channel === 'cadangan' && pl.expiry && Date.parse(pl.expiry) > Date.now()) return fail('INVALID', 'Belum lewat 3 bulan — belum bisa dilepas');
    ops.approvals.push(forWrite(Object.assign({}, a, { status: 'released', decided_by: me.name, decided_at: new Date().toISOString(), note: str(data.note) || 'dana dilepas (3 bln lewat)' }), a.id));
    logAct('refund_lepas', 'Cadangan refund DILEPAS ' + str(a.customer_name) + ' Rp ' + money(a.total) + ' (3 bln lewat, jadi pemasukan)', str(a.ref), money(a.total), 'info');
    return done({ ok: true, released: true });
  }

  case 'decide_consult': {
    // The manager+owner consultation on an undercharge: collect from the customer, write it off, or take the goods back.
    if (role !== 'owner') return fail('NEEDS_OWNER', 'Keputusan musyawarah oleh pemilik');
    const a = approvalById(String(data.request_id || ''));
    if (!a || a.kind !== 'konsultasi') return fail('NOT_FOUND', 'Musyawarah tidak ditemukan');
    if (a.status !== 'pending') return fail('INVALID', 'Sudah diputuskan: ' + a.status);
    let pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
    const dec = ['collect', 'writeoff', 'return'].indexOf(data.decision) >= 0 ? data.decision : '';
    if (!dec) return fail('INVALID', 'Pilih: collect / writeoff / return');
    let extra = '';
    if (dec === 'collect') {
      const cust = Number(pl.customer_id) > 0 ? customerById[String(pl.customer_id)] : null;
      if (cust) { ops.customers.push(forWrite(Object.assign({}, cust, { debt_balance: money(cust.debt_balance) + money(a.total) }), cust.id)); extra = ' (ditambah ke hutang ' + str(cust.name) + ')'; }
      else extra = ' (pelanggan umum — hubungi ' + (str(pl.phone) || 'tanpa nomor') + ')';
    }
    ops.approvals.push(forWrite(Object.assign({}, a, { status: dec === 'collect' ? 'approved' : (dec === 'writeoff' ? 'rejected' : 'used'), decided_by: me.name, decided_at: new Date().toISOString(), note: (dec + (str(data.note) ? ': ' + str(data.note) : '')).slice(0, 500) }), a.id));
    logAct('musyawarah', 'Musyawarah kurang bayar ' + str(a.customer_name) + ' Rp ' + money(a.total) + ' → ' + (dec === 'collect' ? 'tagih' : dec === 'writeoff' ? 'direlakan (rugi)' : 'barang dikembalikan') + extra, str(a.ref), money(a.total), 'warn');
    return done({ ok: true, decision: dec });
  }

  case 'list_corrections': {
    // Errors section: every price correction, who is responsible, the money impact.
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    return done({ ok: true, corrections: approvalRows.filter(function (a) { return a.kind === 'koreksi'; }).map(function (a) {
      var pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      return { request_id: a.request_id, at: str(a.decided_at || a.created_at), by: str(a.decided_by || a.cashier), total: money(a.total), summary: str(a.summary), payload: pl };
    }).sort(function (x, y) { return String(y.at).localeCompare(String(x.at)); }) });
  }

  case 'decide_approval': {
    if (!isApprover && role !== 'akuntan') return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    const a = approvalById(String(data.request_id || ''));
    if (!a) return fail('NOT_FOUND', 'Permintaan tidak ditemukan');
    // v36: a shared request (manager OR accountant) is decided once — the second one is told who decided it first.
    if (a.status !== 'pending') return fail('INVALID', 'Permintaan sudah diputuskan' + (str(a.decided_by) ? ' oleh ' + str(a.decided_by) : '') + ': ' + a.status);
    const needOwner = a.approver_role === 'owner' || isOldVoid(a);
    if (!canDecide(a)) return fail(needOwner ? 'NEEDS_OWNER' : 'FORBIDDEN', needOwner ? (isOldVoid(a) ? 'Faktur lama — hanya pemilik yang boleh menyetujui' : 'Butuh persetujuan pemilik') : (isOwnVoid(a) ? 'Permintaan sendiri diputuskan orang lain' : 'Tidak diizinkan memutuskan permintaan ini'));
    const decision = data.decision === 'approved' ? 'approved' : 'rejected';
    const out = { ok: true };
    let finalStatus = decision;
    if (decision === 'approved' && a.kind === 'void') {
      const sale = rows('Get Sale By Invoice')[0];
      if (!sale || sale.invoice_no !== a.ref) return fail('INVALID', 'Kirim invoice_no faktur yang dibatalkan');
      if (sale.status !== 'void') {
        out.sale = strip(doVoid(sale, a.note, me.name + ' (diminta ' + str(a.cashier) + ')'), role);
        voidChange(sale, a.note, str(a.cashier), str(a.created_at), a.request_id); // v37 audit + owner notice
      }
      finalStatus = 'used';
    }
    if (decision === 'approved' && a.kind === 'opname') {
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      out.stock = applyCount(Array.isArray(pl.lines) ? pl.lines : [], a.note, me.name + ' (dihitung ' + str(a.cashier) + ')');
      out.opname = opnameStatus();
      finalStatus = 'used';
    }
    if (a.kind === 'opname' && role !== 'owner') { // v40: the owner is told what the manager decided on a stock count
      let plN = {};
      try { plN = JSON.parse(a.payload || '{}'); } catch (e) { plN = {}; }
      const lsN = Array.isArray(plN.lines) ? plN.lines : [], chN = lsN.filter(function (l) { return num(l.diff) !== 0; });
      notify(['owner'], 'Stok opname ' + str(a.cashier) + ' ' + (decision === 'approved' ? 'DISETUJUI' : 'DITOLAK') + ' oleh ' + me.name + ': ' + lsN.length + ' barang, ' + chN.length +
        ' selisih' + countValueText(lsN) + ' — ' + a.request_id, decision === 'approved' && chN.length ? 'warn' : 'info');
    }
    if (decision === 'approved' && a.kind === 'purchase_fix') {
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      const no = str(pl.purchase_no);
      const pf = purchaseFixChanges(no, pl.lines);
      if (!pf.found) return fail('INVALID', 'Kirim purchase_no barang masuk yang dikoreksi');
      out.stock = applyPurchaseFix(no, pf.changes, str(pl.reason) + ' (diminta ' + str(a.cashier) + ', disetujui ' + me.name + ')', me.name);
      // v37: the owner is told about EVERY goods-in correction (it used to be only in the log): date & time, each item
      // from → to, the reason, who asked and who approved — one 'ubah_faktur' record.
      purchaseFixChange(no, pf.changes, str(pl.reason), str(a.cashier), str(a.created_at), a.request_id);
      finalStatus = 'used';
    }
    if (a.kind === 'transfer_confirm') {
      // The manager confirms the transfer really landed (or flags it as not received).
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
      logAct(decision === 'approved' ? 'transfer_ok' : 'transfer_gagal', (decision === 'approved' ? 'Transfer masuk DIKONFIRMASI oleh ' + me.name : 'Transfer TIDAK diterima — ' + me.name + (str(data.note) ? ': ' + str(data.note) : '')) + ' | ' + str(a.summary), str(a.ref), money(a.total), decision === 'approved' ? 'info' : 'warn');
    }
    if (a.kind === 'price') { // v87: also when it is refused, the owner reads who asked for what
      const p = productById[String(a.ref)];
      if (!p && decision === 'approved') return fail('NOT_FOUND', 'Produk tidak ditemukan');
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      const changes = {};
      Object.keys(pl.changes || {}).forEach(function (f) { if (PRICE_FIELDS.indexOf(f) >= 0) changes[f] = { from: money(p[f]), to: money(pl.changes[f].to) }; });
      if (decision === 'approved') {
        out.product = productOut(applyPrices(p, changes));
        costWhy = { source: 'ubah', ref: a.request_id, note: 'diminta ' + str(a.cashier) + (str(pl.reason) ? ': ' + str(pl.reason) : '') }; // v86
        finalStatus = 'used';
      }
      const verb = decision === 'approved' ? 'DISETUJUI' : 'DITOLAK, harga tidak berubah —', why = [str(pl.reason), str(data.note)].filter(Boolean).join(' — ');
      if (p && role === 'manager') { tellPrice(p, changes, verb + ' manajer ' + me.name + ', diminta ' + str(a.cashier), why); out.owner_told = true; }
      else if (p && role === 'owner') notify(['manager'], priceText(p, changes) + ' | ' + verb + ' pemilik, diminta ' + str(a.cashier) + (why ? ' | alasan: ' + why.slice(0, 200) : ''), 'info', { k: 'price', pid: p.id, cost: !!changes.cost_price });
    }
    if (a.kind === 'kesepakatan') {
      if (str(a.cashier).toLowerCase() === me.name.toLowerCase()) return fail('FORBIDDEN', 'Kesepakatan harus dikonfirmasi pihak lain');
      if (a.approver_role === 'owner' && role !== 'owner') return fail('NEEDS_OWNER', 'Butuh konfirmasi pemilik');
      if (a.approver_role === 'manager' && role !== 'manager') return fail('FORBIDDEN', 'Kesepakatan ini dikonfirmasi oleh manajer');
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      if (decision === 'approved' && AGREED_KEYS.indexOf(pl.key) >= 0) {
        const byKey = {};
        settingRows.forEach(function (r) { byKey[r.skey] = r; });
        ops.settings.push({ _id: byKey[pl.key] ? byKey[pl.key].id : -1, skey: pl.key, svalue: JSON.stringify(num(pl.value)) });
        const agreed = { key: pl.key, value: num(pl.value), from: num(pl.from), proposed_by: str(pl.proposed_by), confirmed_by: me.name, at: new Date().toISOString(), note: str(a.note) };
        let hist = [];
        try { hist = JSON.parse(JSON.stringify(readSettings().limit_agreements || [])); } catch (e) { hist = []; }
        if (!Array.isArray(hist)) hist = [];
        hist.unshift(agreed);
        ops.settings.push({ _id: byKey.limit_agreements ? byKey.limit_agreements.id : -1, skey: 'limit_agreements', svalue: JSON.stringify(hist.slice(0, 50)) });
        out.agreement = agreed;
      }
      logAct('kesepakatan', (decision === 'approved' ? 'Disepakati ' : 'Ditolak ') + str(pl.proposed_by) + ' & ' + me.name + ': ' + str(a.summary).slice(0, 500), a.request_id, money(a.total), 'warn');
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
    }
    if (a.kind === 'retur') {
      let rec = {};
      try { rec = JSON.parse(a.payload || '{}'); } catch (e) { rec = {}; }
      const lines = Array.isArray(rec.lines) ? rec.lines : [];
      if (decision === 'approved') {
        const back = {};
        lines.forEach(function (l) {
          const pid = String(l.product_id);
          if (rec.kind === 'pemasok') back[pid] = (back[pid] || 0) - num(l.qty);
          else if (l.condition !== 'rusak') back[pid] = (back[pid] || 0) + num(l.qty);
        });
        // Good returned goods go back to the warehouse (checked before they return to the shelf); damaged ones are not stock.
        out.stock = [];
        Object.keys(back).forEach(function (pid) {
          const p = productById[pid];
          if (!p || !back[pid]) return;
          const ns = Math.round((num(p.stock) + back[pid]) * 1000) / 1000;
          if (back[pid] < 0) shopSet[pid] = Math.min(shopOf(p), Math.max(0, ns));
          ops.products.push(forWrite(Object.assign({}, p, { stock: ns }), p.id));
          out.stock.push({ product_id: p.id, stock: ns });
        });
        if (rec.kind === 'pemasok') {
          // A credit note from the supplier: negative goods-in rows lower what we owe them.
          lines.forEach(function (l) {
            ops.purchases.push(forWrite({
              purchase_date: jkDate(), supplier: str(rec.party_name), product_id: l.product_id, name: str(l.name), qty: -num(l.qty),
              cost_price: money(l.unit_price), total: -money(l.value), note: 'RETUR ' + str(rec.return_id) + ' dari ' + str(rec.ref) + ' — ' + (RETURN_REASON_TEXT[rec.reason_code] || '') + (rec.reason_note ? ': ' + str(rec.reason_note) : ''),
              user: str(a.cashier), photo_id: str(rec.photo_id), exp_date: '', purchase_no: str(rec.return_id), match_status: 'retur', match_notes: 'nota keluar ' + str(rec.out_doc_no)
            }, -1));
          });
        } else {
          const cust = customerById[String(rec.party_id)];
          const refund = money(rec.refund);
          if (rec.refund_method === 'potong_hutang' && cust) {
            ops.customers.push(forWrite(Object.assign({}, cust, { debt_balance: Math.max(0, money(cust.debt_balance) - refund) }), cust.id));
          } else if ((rec.refund_method === 'tunai' || rec.refund_method === 'transfer') && refund > 0) {
            ops.payments.push(forWrite({
              pay_id: 'PY' + rand(7), pay_date: jkDate(), pay_time: new Date().toISOString(), direction: 'out', party_type: 'customer',
              customer_id: rec.party_id || 0, customer_name: str(rec.party_name), supplier: '', amount: refund, method: rec.refund_method,
              account_id: payAccount(rec.refund_method), slip_date: '', bank: '', transfer_ref: '', proof_photo_id: '', alloc: '[]', match_status: 'retur',
              note: 'Uang kembali retur ' + str(rec.return_id) + ' faktur ' + str(rec.ref), cashier: str(a.cashier)
            }, -1));
            const sh = rec.refund_method === 'tunai' ? shiftOf(a.cashier) : null;
            if (sh) {
              const nsh = Object.assign({}, sh, { cash_out: money(sh.cash_out) + refund });
              addMove(nsh, 'out', refund, 'Retur ' + str(rec.return_id));
              ops.shifts.push(forWrite(nsh, sh.id));
            }
          }
        }
      }
      ops.returns.push(forWrite(Object.assign({}, rec, {
        lines: JSON.stringify(lines), status: decision, user: str(a.cashier), approved_by: me.name, return_date: jkDate(), at: new Date().toISOString(), request_id: a.request_id
      }), -1));
      // v37: an approved return changes what is left of the invoice / goods-in note it belongs to → audit record + owner notice.
      if (decision === 'approved') invoiceChange({ doc: rec.kind === 'pemasok' ? 'masuk' : 'jual', what: 'retur', no: str(rec.ref), doc_date: str(rec.bought_date), party: str(rec.party_name),
        changes: lines.map(function (l) { return { product_id: l.product_id, name: str(l.name), qty_ret: num(l.qty), condition: str(l.condition), price_from: money(l.unit_price), price_to: money(l.unit_price), total: money(l.value) }; }),
        reason: (RETURN_REASON_TEXT[rec.reason_code] || '') + (rec.reason_note ? ': ' + str(rec.reason_note) : '') + ' (' + str(rec.return_id) + ')',
        requested_by: str(a.cashier), requested_at: str(a.created_at), request_id: a.request_id, amount: rec.kind === 'pemasok' ? -money(rec.value) : -money(rec.refund) });
      logAct('retur', (decision === 'approved' ? 'Retur disetujui ' : 'Retur ditolak ') + me.name + ': ' + str(a.summary).slice(0, 600), str(rec.return_id), money(a.total), 'warn');
      out.return_id = str(rec.return_id);
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
    }
    if (a.kind === 'pay_plan') {
      // v23 supplier pay plan: the owner ticks which items (data.approve_items) to authorize paying now.
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      const items = Array.isArray(pl.items) ? pl.items : [];
      const picks = {};
      (Array.isArray(data.approve_items) ? data.approve_items : []).forEach(function (i) { const n = num(i); if (n >= 0 && n === Math.floor(n)) picks[n] = true; });
      let nApproved = 0;
      items.forEach(function (it, i) { const yes = decision === 'approved' && picks[i] === true; it.approved = yes; if (yes) nApproved++; });
      a.payload = JSON.stringify({ items: items });
      finalStatus = (decision === 'approved' && nApproved > 0) ? 'approved' : 'rejected';
      logAct(finalStatus === 'approved' ? 'setuju_bayar' : 'tolak_bayar',
        (finalStatus === 'approved' ? 'Setuju bayar ' + nApproved + ' pemasok: ' : 'Tolak rencana bayar: ') + str(a.summary).slice(0, 500), a.request_id, money(a.total), finalStatus === 'approved' ? 'info' : 'warn');
    }
    if (decision === 'approved' && a.kind === 'member') {
      // A member registered by the accountant, now approved by the manager / owner → create/mark the customer.
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      const exc = num(pl.existing_id) > 0 ? customerById[String(pl.existing_id)] : (str(pl.phone) ? customers.find(function (x) { return normPhone(x.phone) === normPhone(pl.phone); }) : null);
      const base = exc ? clean(exc) : {};
      const nc = Object.assign({}, base, {
        name: str(pl.name) || str(base.name), phone: normPhone(pl.phone) || str(base.phone),
        type: pl.type === 'grosir' ? 'grosir' : (str(base.type) || 'eceran'),
        address: str(pl.address) || str(base.address), notes: str(pl.notes) || str(base.notes),
        email: str(pl.email) || str(base.email), debt_balance: money(base.debt_balance),
        member: true, member_no: exc && str(exc.member_no) ? str(exc.member_no) : 'M' + rand(6),
        member_since: exc && str(exc.member_since) ? str(exc.member_since) : jkDate(),
        visits: exc ? Math.max(0, Math.round(num(exc.visits))) : 0,
        receipts_sent: exc ? Math.max(0, Math.round(num(exc.receipts_sent))) : 0,
        last_visit: exc ? str(exc.last_visit) : '', wa_optin: !!(exc && exc.wa_optin === true), source: str(base.source) || str(pl.source)
      });
      delete nc.id;
      ops.customers.push(forWrite(nc, exc ? exc.id : -1));
      logAct('member_baru', 'Member baru: ' + nc.name + ' (' + nc.member_no + ')' + (nc.phone ? ' ' + nc.phone : '') + ' — didaftarkan akuntan ' + str(a.cashier) + ', disetujui ' + me.name, nc.member_no, 0, 'info');
      out.customer = Object.assign({ id: exc ? exc.id : null }, nc);
      finalStatus = 'used';
    }
    if (a.kind === 'purchase_mismatch') {
      // Goods-in discrepancy review: the stock was already recorded at the receiver's counted quantity;
      // approving confirms the discrepancy was reviewed, rejecting flags it for a correction (request_purchase_fix).
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
    }
    if (a.kind === 'expense_check') {
      // v36: the manager / accountant checked the expense against its invoice (approve = accepted, reject = flagged
      // for the owner). The money already went out; the expense row only carries the result for the reports.
      const ex = rows('Get Expense By Request').find(function (x) { return str(x.request_id) === a.request_id; });
      if (ex) ops.expenses.push(forWrite(Object.assign({}, ex, { check_status: decision === 'approved' ? 'disetujui' : 'ditolak', checked_by: me.name }), ex.id));
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
      // the owner is told by the generic manager / accountant notice below (both decisions)
    }
    if (a.kind === 'repack') {
      // v38: the manager or the accountant decides a cashier's repack request (first decision wins — checked above). They may
      // correct the quantities (data.to_qty / data.from_qty); everything is validated again, and the bulk stock is checked
      // NOW (another repack or a sale may have used it since the request). The owner only gets the notice.
      let pl = {};
      try { pl = JSON.parse(a.payload || '{}') || {}; } catch (e) { pl = {}; }
      // told: the owner + the other approver (the owner deciding himself → the manager and the accountant)
      const told = role === 'owner' ? ['manager', 'akuntan'] : ['owner', role === 'akuntan' ? 'manager' : 'akuntan'];
      ops.guard.push({ type: 'decide', request_id: a.request_id }); // two approvers at the same second: only the first one writes
      const when = ' (diminta ' + str(a.cashier) + ' ' + wibStamp(a.created_at) + ')';
      if (decision === 'approved') {
        const given = function (v) { return !(v === undefined || v === null || v === ''); };
        const P = repackPlan(pl.to_product_id, given(data.to_qty) ? data.to_qty : pl.to_qty, given(data.from_qty) ? data.from_qty : pl.from_qty);
        if (P.error) return P.error;
        if (String(P.from.id) !== str(pl.from_product_id)) return fail('INVALID', 'Produk kemasan sudah diatur ulang sejak permintaan — tolak dan minta ulang');
        if (P.fromQty > num(P.from.stock) + 1e-9) return fail('REPACK_STOCK', 'Stok ' + str(P.from.name) + ' sekarang ' + fmtN(P.from.stock) + ' ' + str(P.from.unit) + ', permintaan butuh ' + fmtN(P.fromQty) + ' ' + str(P.from.unit) + ' (sudah terpakai kemas ulang lain atau terjual). Koreksi jumlahnya atau tolak.');
        const corrected = P.toQty !== num(pl.to_qty) || P.fromQty !== num(pl.from_qty);
        const R = applyRepack(P, { packaging_cost: pl.packaging_cost, exp_date: pl.exp_date, note: pl.note, user: str(a.cashier), requested_by: str(a.cashier), approved_by: me.name, request_id: a.request_id, level: 'info' });
        pl.final = { to_qty: P.toQty, from_qty: P.fromQty, expected_qty: P.expected, yield_pct: P.yield_pct, loss_qty: P.loss_qty, repack_id: R.rp.repack_id, corrected: corrected };
        a.payload = JSON.stringify(pl);
        out.stock = R.stock; out.repack = R.out;
        finalStatus = 'used';
        notify(told, 'Kemas ulang DISETUJUI oleh ' + me.name + when + ': ' + repackText(R.rp) +
          (corrected ? ' — dikoreksi dari ' + fmtN(pl.from_qty) + ' ' + str(pl.from_unit) + ' → x' + fmtN(pl.to_qty) : '') +
          (R.rp.yield_pct < 95 ? ' — PERHATIAN: hasil di bawah 95%' : ''), R.rp.yield_pct < 95 ? 'warn' : 'info');
      } else {
        finalStatus = 'rejected';
        notify(told, 'Kemas ulang DITOLAK oleh ' + me.name + when + ': ' + repackText(pl) + (str(data.note) ? ' | ' + str(data.note) : '') + ' — stok tidak berubah', 'info');
      }
    }
    if (a.kind === 'product_new') {
      // v36 (owner 2026-10-11): a product the cashier added while receiving goods is usable at once; the manager /
      // accountant confirms it (optionally correcting the selling prices) or rejects it (the product is switched off
      // for sale until the owner fixes it — the received stock stays recorded).
      const p = products.find(function (x) { return str(x.review) === a.request_id; });
      if (!p) return fail('NOT_FOUND', 'Produk baru tidak ditemukan');
      const np = Object.assign({}, p, { review: '' });
      const pr = data.prices && typeof data.prices === 'object' ? data.prices : {};
      const changes = {};
      if (decision === 'approved') {
        ['retail_price', 'wholesale_price'].forEach(function (f) { if (pr[f] !== undefined && pr[f] !== null && pr[f] !== '' && money(pr[f]) >= 0 && money(pr[f]) !== money(p[f])) changes[f] = { from: money(p[f]), to: money(pr[f]) }; });
        if (changes.retail_price && !(changes.retail_price.to > 0)) return fail('INVALID', 'Harga jual eceran wajib');
        if (pr.wholesale_min_qty !== undefined && pr.wholesale_min_qty !== null && pr.wholesale_min_qty !== '' && num(pr.wholesale_min_qty) >= 0 && num(pr.wholesale_min_qty) !== num(p.wholesale_min_qty)) changes.wholesale_min_qty = { from: num(p.wholesale_min_qty), to: num(pr.wholesale_min_qty) };
        Object.keys(changes).forEach(function (f) { np[f] = changes[f].to; });
      } else np.active = false;
      ops.products.push(forWrite(np, p.id));
      out.product = productOut(np);
      finalStatus = decision === 'approved' ? 'used' : 'rejected';
      logAct(decision === 'approved' ? 'produk_ok' : 'produk_tolak', (decision === 'approved' ? 'Produk baru DIKONFIRMASI ' : 'Produk baru DITOLAK (dinonaktifkan) ') + str(p.name) + ' oleh ' + me.name + ' (dibuat ' + str(a.cashier) + ')' +
        (Object.keys(changes).length ? ': ' + Object.keys(changes).map(function (f) { return f + ' ' + changes[f].from + '→' + changes[f].to; }).join(', ') : ''), String(p.id), 0, decision === 'approved' && !Object.keys(changes).length ? 'info' : 'warn');
      if (decision !== 'approved' || Object.keys(changes).length) notify(['owner'], (decision === 'approved' ? 'Harga produk baru dikoreksi ' : 'Produk baru ditolak ') + str(p.name) + ' oleh ' + me.name, 'warn');
    }
    const na = Object.assign({}, a, { status: finalStatus === 'used' ? 'approved' : finalStatus, decided_by: me.name, decided_at: new Date().toISOString(), note: str(data.note) || str(a.note) });
    ops.approvals.push(forWrite(na, a.id));
    if (a.kind !== 'repack') logAct('keputusan', (decision === 'approved' ? 'Disetujui' : 'Ditolak') + ' (' + str(a.kind || 'credit') + ', diminta ' + str(a.cashier) + '): ' + str(a.summary).slice(0, 600) + (str(data.note) ? ' | ' + str(data.note) : ''), a.request_id, money(a.total), decision === 'approved' ? 'info' : 'warn');
    // v29 notifications: the owner always sees the log above. When the ACCOUNTANT decides a shared request,
    // also drop a manager + owner notice; a manager deciding void / price / goods-in mismatch notifies the owner.
    if ((a.approver_role === 'mgr_akuntan' || a.kind === 'member') && a.kind !== 'repack' && a.kind !== 'price') { // v38 / v87: a repack / price decision has its own notice above
      const whatTxt = { purchase_mismatch: 'selisih penerimaan barang', void: 'pembatalan faktur', member: 'pendaftaran member', expense_check: 'cek nota pengeluaran', product_new: 'produk baru dari kasir', buka_kas: 'buka kas (modal awal)' }[a.kind] || str(a.kind);
      const verb = decision === 'approved' ? 'disetujui' : 'ditolak';
      if (role === 'akuntan') notify(['manager', 'owner'], 'Akuntan ' + me.name + ' ' + verb + ' ' + whatTxt + ': ' + str(a.summary).slice(0, 300), decision === 'approved' ? 'info' : 'warn');
      else if (role === 'manager' && ['void', 'purchase_mismatch', 'expense_check'].indexOf(a.kind) >= 0) notify(['owner'], 'Manajer ' + me.name + ' ' + verb + ' ' + whatTxt + ': ' + str(a.summary).slice(0, 300), decision === 'approved' ? 'info' : 'warn');
      // v36: the morning opening is shared by the manager and the accountant — the other one sees it was already decided.
      else if (role === 'manager' && a.kind === 'buka_kas') notify(['akuntan'], 'Manajer ' + me.name + ' ' + verb + ' ' + whatTxt + ': ' + str(a.summary).slice(0, 300), decision === 'approved' ? 'info' : 'warn');
    }
    out.approval = approvalOut(na);
    return done(out);
  }

  case 'void_sale': {
    const sale = rows('Get Sale By Invoice')[0];
    if (!sale) return fail('NOT_FOUND', 'Transaksi tidak ditemukan');
    if (sale.status === 'void') return done({ ok: true, sale: strip(sale, role) });
    logAct('batal', 'Faktur dibatalkan ' + sale.invoice_no + ' Rp ' + money(sale.total) + ': ' + str(data.reason), sale.invoice_no, money(sale.total), 'warn');
    const voided = doVoid(sale, data.reason, me.name);
    voidChange(sale, data.reason, me.name, '', ''); // v37: the owner's own change — the audit log entry is enough
    return done({ ok: true, sale: strip(voided, role) });
  }

  case 'save_product': {
    // v22: owner may add + edit; manager / accountant may ADD a new product only (editing an existing product's prices stays the owner's).
    // v36 (owner 2026-10-11: "الكاشير يمكنه إضافة بضاعة جديدة إن لم تكن متوفرة في التطبيق أو الصنف الجديد عند استلام البضاعة"):
    // the cashier may ADD a product while receiving goods (from_goods_in) — never edit one.
    const fromGoodsIn = data.from_goods_in === true && !data.id;
    if (role !== 'owner') {
      if (role !== 'manager' && role !== 'akuntan' && !(role === 'kasir' && fromGoodsIn)) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
      if (data.id) return fail('FORBIDDEN', 'Hanya pemilik yang boleh mengubah produk yang sudah ada');
    }
    const existing = data.id ? productById[String(data.id)] : null;
    if (data.id && !existing) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    // v87 (owner 2026-12-30: «بعض الأصناف لا يمكن إدخال تسعيرتها، وهي أصناف قديمة موجودة هناك في المحل»): the products imported at the
    // start keep names, barcodes, categories and units the form's rules refuse, so even a new price was refused with them. What is
    // left exactly as it was is not checked again; whatever is typed anew still is.
    const kept = function (f) { return !!existing && str(data[f]) === str(existing[f]); };
    const name = kept('name') ? str(existing.name) : safeName(data.name, 80);
    if (!name) return fail('INVALID', str(data.name) ? 'Nama produk hanya boleh huruf, angka dan . , \' & ( ) / % + # -' : 'Nama produk wajib');
    const sku = str(data.sku);
    if (sku && !kept('sku') && !/^[A-Za-z0-9._-]{1,40}$/.test(sku)) return fail('INVALID', 'SKU / barcode hanya boleh huruf, angka, titik, garis');
    if (str(data.category) && !kept('category') && !safeName(data.category, 40)) return fail('INVALID', 'Kategori hanya boleh huruf dan angka');
    if (str(data.unit) && !kept('unit') && !/^[\p{L}\p{N} .\/-]{1,15}$/u.test(str(data.unit))) return fail('INVALID', 'Satuan tidak valid');
    if (str(data.supplier) && !kept('supplier') && !safeName(data.supplier, 80)) return fail('INVALID', 'Nama pemasok hanya boleh huruf dan angka');
    if (!kept('size') && str(data.size).length > 40) return fail('INVALID', 'Ukuran terlalu panjang');
    if (!kept('weight') && str(data.weight).length > 40) return fail('INVALID', 'Berat terlalu panjang');
    if (str(data.exp_date) && !isDate(data.exp_date)) return fail('INVALID', 'Tanggal kedaluwarsa tidak valid (YYYY-MM-DD)');
    // v36 (owner: "بضاعة جديدة في فاتورة المزود ← يسأل الحجم والوزن والفئة"): a new product from a supplier invoice needs
    // its category and its size or weight; a cashier's also needs its selling price, and must not duplicate a name.
    // v63: a packaging material (sticker, jar …) received at goods-in: no selling price, no size; what it is used for instead
    const material = data.material === true || (data.material === undefined && (isMaterial({ category: data.category }) || (existing && isMaterial(existing) && data.category === undefined)));
    let useFor = null;
    if (material && data.use_for !== undefined) { useFor = useForIn(data.use_for); if (useFor.error) return fail('INVALID', useFor.error); }
    if (material && fromGoodsIn && !(useFor && useFor.list.length)) return fail('INVALID', 'Bahan kemasan: pilih kemasan yang memakainya');
    if (fromGoodsIn && !material) {
      if (!str(data.category)) return fail('INVALID', 'Kategori wajib untuk produk baru');
      if (!str(data.size) && !str(data.weight)) return fail('INVALID', 'Ukuran atau berat wajib untuk produk baru');
      if (role === 'kasir' && !(money(data.retail_price) > 0)) return fail('INVALID', 'Harga jual wajib untuk produk baru');
    }
    if (fromGoodsIn) {
      if (products.some(function (x) { return str(x.name).toLowerCase() === name.toLowerCase(); })) return fail('INVALID', 'Produk dengan nama ini sudah ada — pilih dari daftar');
    }
    if (sku && !kept('sku') && products.some(function (p) { return str(p.sku) === sku && (!existing || p.id !== existing.id); })) return fail('INVALID', 'SKU/barcode sudah dipakai');
    const p = {
      sku: sku, name: name, category: str(data.category), unit: str(data.unit) || 'pcs',
      cost_price: money(data.cost_price), retail_price: money(data.retail_price), wholesale_price: money(data.wholesale_price),
      wholesale_min_qty: num(data.wholesale_min_qty), stock: existing ? num(existing.stock) : num(data.stock),
      min_stock: num(data.min_stock), active: data.active !== false, notes: str(data.notes),
      supplier: str(data.supplier).slice(0, 80),
      size: data.size !== undefined ? str(data.size).slice(0, 40) : (existing ? str(existing.size) : ''),
      weight: data.weight !== undefined ? str(data.weight).slice(0, 40) : (existing ? str(existing.weight) : ''),
      repack_from: 0, repack_qty: 0
    };
    if (material) { p.category = MATERIAL_CAT; p.retail_price = 0; p.wholesale_price = 0; p.wholesale_min_qty = 0; p.loose = false; } // v63: never sold
    if (useFor) p.use_for = useFor.json;
    // Shelf life (v21): a product is either dated or explicitly "no expiry" (cups, honey, …); only dated ones can go red.
    p.exp_none = data.exp_none !== undefined ? data.exp_none === true : (existing ? existing.exp_none === true : false);
    p.exp_date = p.exp_none ? '' : (isDate(data.exp_date) ? data.exp_date : (data.exp_date === undefined && existing ? str(existing.exp_date) : ''));
    p.loose = data.loose !== undefined ? data.loose === true : (existing ? existing.loose === true : false);
    // v73 (owner 2026-10-22: «عند إدخال … أي بضاعة جديدة هل يمكن هذه البضاعة أن تقسم إلى بضائع صغيرة وإعادة التعبئة أم لا؟ يجب أن يجيب عنها
    // الموظف … فتكون في خانة المواد التي يمكن إعادة تعبئتها»): the answer given when the product is entered (the apps ask it; an older
    // app that does not send it leaves the product as it was / not repackable). A packaging material is never repacked.
    p.repackable = material ? false : data.repackable !== undefined ? data.repackable === true : (existing ? existing.repackable === true : false);
    // v81: shown in Khair Kasir's product grid or not (staff 2026-12-08: «we only want to display products that are ready and available
    // for sale»); a hidden product stays in the product list and is still sold when its barcode is scanned
    p.kasir_hide = data.kasir_hide !== undefined ? data.kasir_hide === true : (existing ? existing.kasir_hide === true : false);
    if (p.loose && !(existing && existing.loose === true && kept('unit')) && !looseUnitOk(p.unit)) return fail('INVALID', 'Barang curah dijual per kg / gram / ons — ubah satuannya dulu');
    // v87: an older set-up left as it was does not stand in the way of a price (starting a repack still checks it: repack_start)
    const sameSetup = !!existing && num(existing.repack_from) > 0 && num(data.repack_from) === num(existing.repack_from) && KMeasure.round(num(data.repack_qty)) === KMeasure.round(num(existing.repack_qty)) && kept('name') && kept('unit');
    if (sameSetup) { p.repack_from = existing.repack_from; p.repack_qty = existing.repack_qty; }
    // Repacked in the shop: this product is made from a bulk product (repack_from), repack_qty of its unit per piece.
    if (num(data.repack_from) > 0 && !sameSetup) {
      const bulk = productById[String(data.repack_from)];
      if (!bulk || (existing && bulk.id === existing.id)) return fail('INVALID', 'Produk curah (asal kemasan) tidak valid');
      if (!(num(data.repack_qty) > 0)) return fail('INVALID', 'Isi per kemasan wajib diisi');
      p.repack_from = bulk.id;
      p.repack_qty = KMeasure.round(num(data.repack_qty)); // v72: kept exact (1/18 karung is not 0.056)
      const badSize = sizeBad(bulk, p, p.repack_qty, false);
      if (badSize) return badSize;
    }
    // A cashier's new product is flagged "new — check" (review = the approval id) for the manager / accountant.
    let reviewAp = null;
    if (!existing && role === 'kasir') {
      p.stock = 0; // stock only through the goods-in that follows
      reviewAp = newApproval({ kind: 'product_new', approver_role: 'mgr_akuntan', ref: sku || name.slice(0, 40), total: p.retail_price,
        summary: ('Produk baru dari kasir ' + me.name + ': ' + name + ' (' + p.category + (p.size ? ', ' + p.size : '') + (p.weight ? ', ' + p.weight : '') + ', ' + p.unit + ') eceran Rp ' + p.retail_price + (p.wholesale_price ? ', grosir Rp ' + p.wholesale_price : '') +
          (data.repackable !== undefined ? (p.repackable ? ' — bisa dikemas ulang' : ' — tidak dikemas ulang') : '')).slice(0, 1500),
        payload: JSON.stringify({ product_name: name, category: p.category, size: p.size, weight: p.weight, unit: p.unit, sku: sku, supplier: p.supplier, repackable: p.repackable,
          retail_price: p.retail_price, wholesale_price: p.wholesale_price, wholesale_min_qty: p.wholesale_min_qty, cost_price: p.cost_price, by: me.name }) });
      p.review = reviewAp.request_id;
      ops.approvals.push(forWrite(reviewAp, -1));
    }
    ops.products.push(forWrite(p, existing ? existing.id : -1));
    if (existing) {
      const changes = {};
      PRICE_FIELDS.forEach(function (f) { if (money(existing[f]) !== p[f]) changes[f] = { from: money(existing[f]), to: p[f] }; });
      if (Object.keys(changes).length) {
        ops.approvals.push(forWrite(newApproval({
          summary: 'Ubah harga ' + name + ': ' + Object.keys(changes).map(function (f) { return f + ' ' + changes[f].from + '→' + changes[f].to; }).join(', '),
          kind: 'price', ref: String(existing.id), payload: JSON.stringify({ product_id: existing.id, product_name: name, changes: changes, reason: 'edit produk' }),
          approver_role: 'owner', status: 'auto', decided_by: me.name, decided_at: new Date().toISOString()
        }), -1));
      }
    }
    if (!existing) logAct('produk_baru', 'Produk baru: ' + name + ' (stok ' + fmtN(p.stock) + ' ' + p.unit + ')' + (reviewAp ? ' — dibuat kasir saat barang masuk, menunggu cek' : ''), sku, 0, reviewAp ? 'warn' : 'info');
    else {
      const ch = PRICE_FIELDS.filter(function (f) { return money(existing[f]) !== p[f]; });
      logAct(ch.length ? 'harga' : 'produk', 'Ubah produk ' + name + (ch.length ? ': ' + ch.map(function (f) { return f + ' ' + money(existing[f]) + '→' + p[f]; }).join(', ') : ''), String(existing.id), 0, ch.length ? 'warn' : 'info');
    }
    const prodResp = { ok: true, product: Object.assign({ id: existing ? existing.id : null }, role === 'kasir' ? strip(p, role) : p) };
    if (reviewAp) prodResp.review_request_id = reviewAp.request_id;
    return done(prodResp);
  }

  case 'import_products': {
    const list = Array.isArray(data.rows) ? data.rows.slice(0, 500) : [];
    if (!list.length) return fail('INVALID', 'Tidak ada baris');
    let created = 0, updated = 0, skipped = 0;
    // v44 (owner 2026-10-13: «خيار إضافة الأصناف غير الموجودة فقط»): only_new adds the products the app does not have yet and
    // leaves every existing one exactly as it is (same barcode or same name = existing: no price, stock or name change).
    const onlyNew = data.only_new === true;
    const bySku = {}, byName = {};
    products.forEach(function (p) { if (str(p.sku)) bySku[str(p.sku)] = p; byName[str(p.name).toLowerCase()] = p; });
    const fields = ['category', 'unit', 'cost_price', 'retail_price', 'wholesale_price', 'wholesale_min_qty', 'min_stock', 'notes', 'supplier'];
    list.forEach(function (r) {
      const name = str(r.name);
      const sku = str(r.sku);
      if (!name && !sku) return;
      const ex = (sku && bySku[sku]) || (name && byName[name.toLowerCase()]) || null;
      if (ex && onlyNew) { skipped++; return; }
      const base = ex ? Object.assign({}, ex) : { sku: sku, name: name, category: '', unit: 'pcs', cost_price: 0, retail_price: 0, wholesale_price: 0, wholesale_min_qty: 0, stock: 0, min_stock: 0, active: true, notes: '', supplier: '', size: '', weight: '', exp_date: '', exp_none: false, repack_from: 0, repack_qty: 0 };
      if (name) base.name = name;
      if (sku) base.sku = sku;
      fields.forEach(function (f) {
        if (r[f] !== undefined && r[f] !== null && r[f] !== '') {
          base[f] = (f === 'category' || f === 'unit' || f === 'notes' || f === 'supplier') ? str(r[f]) : (f === 'wholesale_min_qty' || f === 'min_stock' ? num(r[f]) : money(r[f]));
        }
      });
      if (r.stock !== undefined && r.stock !== null && r.stock !== '') {
        base.stock = num(r.stock);
        // v86: an imported quantity is a movement like any correction (the stock card and the inventory report add up) —
        // without a value: an import loads numbers, it is no gain or loss in the period's profit
        const dq = ex ? Math.round((base.stock - num(ex.stock)) * 1000) / 1000 : 0;
        if (dq) ops.purchases.push(forWrite({ purchase_date: jkDate(), supplier: 'PENYESUAIAN STOK', product_id: ex.id, name: str(base.name), qty: dq, cost_price: 0, total: 0, note: 'Impor produk (CSV)', user: me.name }, -1));
        // v39 (first set-up: products imported first, quantities later): a product with nothing in the warehouse keeps
        // all of its stock on the shelf, so the imported quantity can be sold at once. One with warehouse stock keeps
        // its shelf as it was (capped at the new total by normShop).
        if (ex && shopOf(ex) >= num(ex.stock)) shopSet[String(ex.id)] = Math.max(0, base.stock);
      }
      base.active = true;
      ops.products.push(forWrite(base, ex ? ex.id : -1));
      if (ex) updated++; else { created++; if (sku) bySku[sku] = base; byName[base.name.toLowerCase()] = base; }
    });
    logAct('impor', 'Impor produk: ' + created + ' baru, ' + updated + ' diubah' + (skipped ? ', ' + skipped + ' dilewati (sudah ada)' : ''), '', 0, 'info');
    return done({ ok: true, created: created, updated: updated, skipped: skipped });
  }

  case 'set_kasir_show': {
    // v81 (staff 2026-12-08: «add a checkbox feature that allows us to choose which products are displayed in the cashier menu …
    // hidden products must still remain in the product management menu»): the owner or the manager ticks which products Khair Kasir
    // shows; nothing else of a product changes. items: [{id, show}] — up to 500 a request (as import_products: one D1 batch stays
    // small); the app sends a longer list in parts.
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    const its = Array.isArray(data.items) ? data.items.slice(0, 500) : [];
    if (!its.length) return fail('INVALID', 'Tidak ada produk');
    let shown = 0, hidden = 0;
    const out = [];
    its.forEach(function (x) {
      const kp = x && productById[String(x.id)];
      if (!kp) return;
      const hide = x.show === false;
      if ((kp.kasir_hide === true) === hide) return;
      const np = Object.assign({}, kp, { kasir_hide: hide });
      productById[String(kp.id)] = np;
      ops.products.push(forWrite(np, kp.id));
      out.push({ id: kp.id, kasir_hide: hide });
      if (hide) hidden++; else shown++;
    });
    if (shown || hidden) logAct('produk_kasir', 'Menu kasir: ' + (shown ? shown + ' produk ditampilkan' : '') + (shown && hidden ? ', ' : '') + (hidden ? hidden + ' disembunyikan' : '') + ' — oleh ' + me.name, '', 0, 'info');
    return done({ ok: true, changed: out, shown: shown, hidden: hidden });
  }

  case 'repack_setup_ask': {
    // v81 (staff 2026-12-08: «the repacking menu is unclear and cannot record repacking … we use manual forms»): a pack that is not
    // set up yet is not in Khair Kasir's repack list, so it could not be recorded. Whoever is at the till now asks for it in the
    // app (the bulk, the pack to make, its content and materials); the manager and the owner are told and the manager sets it up
    // (Kemas ulang → Atur kemasan, owner app). Nothing else changes.
    if (['kasir', 'manager', 'owner'].indexOf(role) < 0) return fail('FORBIDDEN', 'Tidak diizinkan');
    const ab = productById[String(data.bulk_id)];
    if (!ab) return fail('NOT_FOUND', 'Pilih barang curahnya');
    const clip = function (v, n) { return str(v).replace(/\s+/g, ' ').trim().slice(0, n); };
    const aPack = clip(data.pack, 80), aSize = clip(data.size, 40), aMats = clip(data.materials, 200), aNote = clip(data.note, 200);
    if (!aPack) return fail('INVALID', 'Tulis nama kemasan yang akan dibuat');
    const aTxt = 'Minta atur kemasan: ' + aPack + ' dari ' + str(ab.name) + (aSize ? ', isi ' + aSize + ' per kemasan' : '') + (aMats ? '; bahan: ' + aMats : '') +
      (aNote ? ' | ' + aNote : '') + ' — oleh ' + (role === 'kasir' ? 'kasir ' : role === 'manager' ? 'manajer ' : 'pemilik ') + me.name + '. Atur di Kemas ulang → Atur kemasan.';
    logAct('atur_kemas', aTxt, String(ab.id), 0, 'info');
    notify(['owner', 'manager'].filter(function (r) { return r !== role; }), aTxt, 'warn');
    return done({ ok: true });
  }

  case 'report_error': {
    // v81 (staff 2026-12-08: «sometimes the application suddenly crashes or stops working»): an app that hit an unexpected error
    // tells the owner what broke (a few lines, never personal data — shared/err-guard.js sends at most 5 a day per device)
    const msg = str(data.message).replace(/\s+/g, ' ').slice(0, 300);
    if (!msg) return fail('INVALID', 'Pesan kosong');
    const where = str(data.app).replace(/[^a-z0-9_-]/gi, '').slice(0, 20) + (str(data.view) ? '/' + str(data.view).replace(/[^a-z0-9_-]/gi, '').slice(0, 30) : '');
    logAct('app_error', 'Gangguan aplikasi ' + where + ' (' + str(data.version).slice(0, 30) + '): ' + msg, me.name, 0, 'warn');
    return done({ ok: true });
  }

  case 'set_loose': {
    // v52: the owner or the manager marks a product as shown loose (sold by weight at the till) or not — no price changes here.
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    const lp = productById[String(data.product_id)];
    if (!lp) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    const on = data.loose === true;
    if (on && !looseUnitOk(lp.unit)) return fail('INVALID', str(lp.name) + ': barang curah dijual per kg / gram / ons — satuannya sekarang ' + (str(lp.unit) || 'pcs'));
    if ((lp.loose === true) === on) return done({ ok: true, unchanged: true, product: clean(lp) });
    const np = Object.assign({}, lp, { loose: on });
    ops.products.push(forWrite(np, lp.id));
    logAct('atur_curah', (on ? 'Dijual curah (timbang di kasir): ' : 'Tidak lagi dijual curah: ') + str(lp.name) + ' — oleh ' + (role === 'manager' ? 'manajer ' : 'pemilik ') + me.name, String(lp.id), 0, 'info');
    return done({ ok: true, product: clean(np) });
  }

  case 'set_repack': {
    // v43 (owner 2026-10-13: «اختيار البضائع لاعادة التعبئة للمواد يقوم بها المدير ليس المالك و يصل اشعار للمالك و المحاسب»):
    // the manager (and the owner) chooses which product is packed in the shop from which bulk product and how much goes in one
    // pack; nothing else of the product changes. The owner and the accountant are told (the other roles of the three).
    // v48 (owner 2026-10-14: «في بعض الأحيان نقوم بتعبية منتج جديد مثلا نختار عبوة جديدة و ستيكر جديد»): the pack can be a NEW
    // product made right here (new_product: name, unit, barcode, selling price — stock 0, its category from the bulk), and the
    // pack's materials with their cost per pack (costs: [{name, cost}], see repackCostsOf) are set here too.
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    const nw = data.new_product && typeof data.new_product === 'object' ? data.new_product : null;
    const pk = nw ? null : productById[String(data.product_id)];
    if (!nw && !pk) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    const bulkId = num(data.repack_from) > 0 ? num(data.repack_from) : 0;
    const bulk = bulkId ? productById[String(bulkId)] : null;
    if (bulkId && (!bulk || (pk && bulk.id === pk.id))) return fail('INVALID', 'Produk curah (asal kemasan) tidak valid');
    if (nw && !bulk) return fail('INVALID', 'Pilih produk curah untuk kemasan baru');
    if (pk && bulk && num(bulk.repack_from) === num(pk.id)) return fail('INVALID', 'Produk curah itu sendiri dibuat dari produk ini');
    if (bulk && !(num(data.repack_qty) > 0)) return fail('INVALID', 'Isi per kemasan wajib diisi');
    const qty = bulk ? KMeasure.round(num(data.repack_qty)) : 0; // v72: kept exact (1/18 karung is not 0.056)
    if (bulk) { const badSize = sizeBad(bulk, nw ? { name: str(nw.name), unit: str(nw.unit) || 'pcs' } : pk, qty, false); if (badSize) return badSize; }
    // v50: materials chosen from the list ({name, qty}); `costs` (typed names + cost, v48 apps) still accepted
    const cIn = data.materials !== undefined ? repackMatsIn(data.materials) : data.costs === undefined ? null : repackCostsIn(data.costs);
    if (cIn && cIn.error) return fail('INVALID', cIn.error);
    const who = ' — oleh ' + (role === 'manager' ? 'manajer ' : 'pemilik ') + me.name;
    const told = ['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; });
    const packOf = function (unit) { return nw ? { name: str(nw.name), unit: unit } : { name: str(pk.name), unit: unit }; };
    const desc = function (b, q, unit) { return b ? str(b.name) + ', ' + sizeStr(q) + ' ' + str(b.unit) + packMeasureTxt(b, packOf(unit), q) + ' per ' + str(unit || 'pcs') : 'tidak dikemas ulang'; };
    if (nw) {
      const name = safeName(nw.name, 80);
      if (!name) return fail('INVALID', str(nw.name) ? 'Nama kemasan hanya boleh huruf, angka dan . , \' & ( ) / % + # -' : 'Nama kemasan baru wajib diisi');
      if (products.some(function (x) { return str(x.name).toLowerCase() === name.toLowerCase(); })) return fail('INVALID', 'Produk dengan nama ini sudah ada — pilih dari daftar');
      const sku = str(nw.sku);
      if (sku && !/^[A-Za-z0-9._-]{1,40}$/.test(sku)) return fail('INVALID', 'SKU / barcode hanya boleh huruf, angka, titik, garis');
      if (sku && products.some(function (x) { return str(x.sku) === sku; })) return fail('INVALID', 'SKU/barcode sudah dipakai');
      const unit = str(nw.unit) || 'pcs';
      if (!/^[\p{L}\p{N} .\/-]{1,15}$/u.test(unit)) return fail('INVALID', 'Satuan tidak valid');
      const price = money(nw.retail_price);
      if (!(price > 0)) return fail('INVALID', 'Harga jual kemasan baru wajib diisi');
      if (str(nw.size).length > 40) return fail('INVALID', 'Ukuran terlalu panjang');
      const np = {
        sku: sku, name: name, category: str(bulk.category), unit: unit, cost_price: 0, retail_price: price, wholesale_price: 0,
        wholesale_min_qty: 0, stock: 0, min_stock: 0, active: true, notes: '', supplier: '', size: str(nw.size).slice(0, 40), weight: '',
        exp_date: '', exp_none: bulk.exp_none === true, repack_from: bulk.id, repack_qty: qty, repack_costs: cIn ? cIn.json : ''
      };
      ops.products.push(forWrite(np, -1));
      const txt = 'Kemasan baru dibuat: ' + name + ' (' + unit + (sku ? ', barcode ' + sku : '') + ', harga jual ' + rpTxt(price) + ') dibuat dari ' + desc(bulk, qty, unit) +
        '; ' + repackCostsText(cIn ? cIn.list : [], unit) + who;
      logAct('atur_kemas', txt, sku || name.slice(0, 40), 0, 'info');
      notify(told, txt, 'info');
      return done({ ok: true, created: true, product: Object.assign({ id: null }, productOut(np)) });
    }
    const was = num(pk.repack_from) > 0 ? productById[String(pk.repack_from)] : null, wasQty = num(pk.repack_qty);
    const wasCosts = str(pk.repack_costs), costs = !bulk ? '' : (cIn ? cIn.json : wasCosts);
    if ((was ? was.id : 0) === (bulk ? bulk.id : 0) && wasQty === qty && wasCosts === costs) return done({ ok: true, unchanged: true, product: productOut(pk) });
    const np = Object.assign({}, pk, { repack_from: bulk ? bulk.id : 0, repack_qty: qty, repack_costs: costs });
    ops.products.push(forWrite(np, pk.id));
    const sameSetup = (was ? was.id : 0) === (bulk ? bulk.id : 0) && wasQty === qty;
    let txt = bulk ? (sameSetup ? 'Biaya kemasan diubah: ' + str(pk.name) : 'Kemas ulang diatur: ' + str(pk.name) + ' dibuat dari ' + desc(bulk, qty, pk.unit) + (was ? ' (sebelumnya ' + desc(was, wasQty, pk.unit) + ')' : ''))
      : 'Kemas ulang dihapus: ' + str(pk.name) + ' tidak lagi dibuat dari ' + (was ? str(was.name) : '—');
    if (bulk && costs !== wasCosts) txt += '; ' + repackCostsText(cIn ? cIn.list : [], pk.unit) + (wasCosts ? ' (sebelumnya ' + repackCostsText(repackCostsOf(pk).map(function (x) { return { n: x.name, q: x.qty, c: x.cost }; }), pk.unit) + ')' : '');
    txt += who;
    logAct('atur_kemas', txt, String(pk.id), 0, 'info');
    notify(told, txt, 'info');
    return done({ ok: true, product: productOut(np) });
  }

  case 'stock_adjust': {
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    const p = productById[String(data.product_id)];
    if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan');
    const newStock = num(data.new_stock);
    const diff = Math.round((newStock - num(p.stock)) * 1000) / 1000;
    if (role === 'manager') notify(['owner'], 'Stok ' + str(p.name) + ' diubah oleh manajer ' + me.name + ': ' + fmtN(p.stock) + '→' + fmtN(newStock) +
      (diff ? ' (nilai modal ' + rpDots(diff * money(p.cost_price)) + ')' : '') + (str(data.reason) ? ' | ' + str(data.reason) : ''), diff ? 'warn' : 'info');
    const np = Object.assign({}, p, { stock: newStock });
    ops.products.push(forWrite(np, p.id));
    ops.purchases.push(forWrite({
      purchase_date: isDate(data.date) ? data.date : jkDate(), supplier: 'PENYESUAIAN STOK',
      product_id: p.id, name: str(p.name), qty: diff, cost_price: money(p.cost_price), total: 0,
      note: str(data.reason), user: me.name
    }, -1));
    logAct('stok', 'Penyesuaian stok ' + str(p.name) + ': ' + fmtN(p.stock) + '→' + fmtN(newStock) + (str(data.reason) ? ' | ' + str(data.reason) : ''), String(p.id), 0, 'warn');
    return done({ ok: true, product: productOut(np) });
  }

  case 'save_customer': {
    // A number taken at the counter (no id) that is already known updates that customer instead of adding a duplicate.
    const phone = normPhone(data.phone);
    let ex = data.id ? customerById[String(data.id)] : null;
    if (data.id && !ex) return fail('NOT_FOUND', 'Pelanggan tidak ditemukan');
    let existed = false;
    if (!ex && phone) { ex = customers.find(function (x) { return normPhone(x.phone) === phone; }) || null; existed = !!ex; }
    if (str(data.name) && !safeName(data.name, 80)) return fail('INVALID', 'Nama pelanggan hanya boleh huruf, angka dan . , \' & ( ) / -');
    if (str(data.phone) && !/^[0-9+ ().-]{3,20}$/.test(str(data.phone))) return fail('INVALID', 'Nomor HP hanya boleh angka (contoh 0812xxxxxxx)');
    if (str(data.address).length > 200 || str(data.notes).length > 300) return fail('INVALID', 'Alamat / catatan terlalu panjang');
    const name = safeName(data.name, 80) || (ex ? str(ex.name) : (phone ? 'Pelanggan ' + phone.slice(-4) : ''));
    if (!name) return fail('INVALID', 'Nama pelanggan wajib');
    const optin = typeof data.wa_optin === 'boolean' ? (existed ? (data.wa_optin || ex.wa_optin === true) : data.wa_optin) : !!(ex && ex.wa_optin === true);
    const c = existed ? {
      name: name, phone: phone, type: str(ex.type) || 'eceran', address: str(data.address) || str(ex.address), notes: str(data.notes) || str(ex.notes),
      debt_balance: money(ex.debt_balance), wa_optin: optin, source: str(ex.source) || str(data.source).slice(0, 20)
    } : {
      // Fields the app did not send keep their stored value (a partial edit, e.g. only "member", must not wipe the rest).
      name: name, phone: phone || (data.phone !== undefined ? str(data.phone) : (ex ? str(ex.phone) : '')),
      type: data.type !== undefined ? (data.type === 'grosir' ? 'grosir' : 'eceran') : (ex ? str(ex.type) || 'eceran' : 'eceran'),
      address: data.address !== undefined ? str(data.address) : (ex ? str(ex.address) : ''), notes: data.notes !== undefined ? str(data.notes) : (ex ? str(ex.notes) : ''),
      debt_balance: ex ? money(ex.debt_balance) : 0,
      wa_optin: optin, source: str(data.source).slice(0, 20) || (ex ? str(ex.source) : '')
    };
    // E-mail and membership (v16). v29 (owner 2026-10-10): the cashier may NO LONGER register a member —
    // only the manager, owner or accountant. The accountant's new registration needs the manager's approval
    // (kind 'member'); the owner and manager register directly. Only owner / manager may END a membership.
    let email = data.email !== undefined ? str(data.email).toLowerCase() : (ex ? str(ex.email) : '');
    if (email && !isEmail(email)) return fail('INVALID', 'Alamat e-mail tidak valid');
    const wasMember = !!(ex && ex.member === true);
    const member = typeof data.member === 'boolean' ? data.member : wasMember;
    if (member && !wasMember) {
      if (role === 'kasir') return fail('FORBIDDEN', 'Pendaftaran member lewat manajer atau akuntan, bukan kasir');
      if (role === 'akuntan') {
        const mp = { name: name, phone: c.phone, type: c.type, address: c.address, notes: c.notes, email: email, source: c.source || 'akuntan', existing_id: ex ? ex.id : 0 };
        const ap = newApproval({ kind: 'member', approver_role: 'manager', customer_id: ex ? ex.id : 0, customer_name: name,
          summary: ('Daftar member ' + name + (c.phone ? ' ' + c.phone : '') + ' — diminta akuntan ' + me.name).slice(0, 1500),
          payload: JSON.stringify(mp) });
        ops.approvals.push(forWrite(ap, -1));
        logAct('minta_member', 'Minta daftar member ' + name + (c.phone ? ' ' + c.phone : '') + ' (akuntan ' + me.name + ')', ap.request_id, 0, 'info');
        return done({ ok: true, applied: false, request_id: ap.request_id, approval: approvalOut(ap) });
      }
    }
    if (wasMember && !member && !isApprover) return fail('FORBIDDEN', 'Hanya pemilik / manajer yang bisa menghapus member');
    c.email = email;
    c.member = member;
    c.member_no = ex && str(ex.member_no) ? str(ex.member_no) : (member ? 'M' + rand(6) : '');
    c.member_since = member ? (ex && str(ex.member_since) && wasMember ? str(ex.member_since) : jkDate()) : (ex ? str(ex.member_since) : '');
    c.visits = ex ? Math.max(0, Math.round(num(ex.visits))) : 0;
    c.receipts_sent = ex ? Math.max(0, Math.round(num(ex.receipts_sent))) : 0;
    c.last_visit = ex ? str(ex.last_visit) : '';
    ops.customers.push(forWrite(c, ex ? ex.id : -1));
    if (member && !wasMember) logAct('member_baru', 'Member baru: ' + c.name + ' (' + c.member_no + ')' + (c.phone ? ' ' + c.phone : '') + (email ? ' ' + email : ''), c.member_no, 0, 'info');
    if (!member && wasMember) logAct('member_berhenti', 'Member dihapus: ' + c.name + ' (' + c.member_no + ')', c.member_no, 0, 'warn');
    return done({ ok: true, existed: existed, customer: Object.assign({ id: ex ? ex.id : null }, c), member: memberInfo(Object.assign({}, c)) });
  }

  case 'receive_payment': {
    // v81 (staff 2026-12-08): the same form sent again (its first answer was lost, then the outbox sent it) is recorded once
    const payCid = str(data.client_id).slice(0, 60);
    const payDup = payCid ? rows('Get Payment By Client').find(function (x) { return str(x.client_id) === payCid; }) : null;
    if (payDup) { const dc = customerById[String(payDup.customer_id)]; return done({ ok: true, duplicate: true, payment: payOut(payDup), customer: dc ? clean(dc) : null }); }
    const c = customerById[String(data.customer_id)];
    if (!c) return fail('NOT_FOUND', 'Pelanggan tidak ditemukan');
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah pembayaran tidak valid');
    if (amount > money(c.debt_balance)) return fail('INVALID', 'Pembayaran melebihi hutang');
    if (dupRef(data.transfer_ref)) return fail('INVALID', 'Nomor transfer ini sudah pernah dipakai: ' + str(data.transfer_ref));
    const sc = slipCheck(amount);
    if (sc && sc.fail) return sc.fail;
    const docs = partyDocs('customer', c.id, '');
    const chk = checkAlloc(data.alloc, docs, amount);
    if (chk.error) return fail('INVALID', chk.error);
    const nc = Object.assign({}, c, { debt_balance: Math.max(0, money(c.debt_balance) - amount) });
    const pay = {
      pay_id: 'PY' + rand(7), pay_date: isDate(data.pay_date) ? data.pay_date : jkDate(), pay_time: new Date().toISOString(),
      direction: 'in', party_type: 'customer', customer_id: c.id, customer_name: str(c.name), supplier: '', amount: amount,
      method: ['tunai', 'transfer', 'qris'].indexOf(data.method) >= 0 ? data.method : 'tunai',
      account_id: payAccount(data.method), slip_date: sc && sc.ex && sc.ex.date ? str(sc.ex.date) : '',
      bank: str(data.bank).slice(0, 60), transfer_ref: str(data.transfer_ref).slice(0, 80), proof_photo_id: str(data.photo_id).slice(0, 40),
      alloc: JSON.stringify(chk.alloc), match_status: allocStatus(amount, chk, docs),
      note: (str(data.note) + (str(data.mismatch_reason) ? ' | beda dengan bukti: ' + str(data.mismatch_reason) : '')).slice(0, 500), cashier: me.name,
      client_id: payCid
    };
    ops.payments.push(forWrite(pay, -1));
    ops.customers.push(forWrite(nc, c.id));
    if (pay.method === 'transfer') addTransferConfirm('pembayaran', pay.pay_id, amount, str(c.name), pay.bank, pay.transfer_ref, { account_id: pay.account_id, photo_id: pay.proof_photo_id });
    if (myShift && pay.method === 'tunai') {
      ops.shifts.push(forWrite(Object.assign({}, myShift, { cash_payments: money(myShift.cash_payments) + amount }), myShift.id));
    }
    const dateOff = pay.slip_date && pay.slip_date !== pay.pay_date;
    logAct('bayar_masuk', 'Pembayaran ' + str(c.name) + ' Rp ' + amount + ' (' + pay.method + (pay.bank ? ' ' + pay.bank : '') + (pay.transfer_ref ? ', ref ' + pay.transfer_ref : '') + ')' +
      (chk.alloc.length ? ' untuk ' + chk.alloc.map(function (a1) { return a1.ref + ' Rp ' + a1.amount; }).join(', ') : ' — belum dialokasi') + (str(data.mismatch_reason) ? ' | beda dengan bukti: ' + str(data.mismatch_reason) : '') +
      (dateOff ? ' | tanggal bukti ' + pay.slip_date + ' ≠ dicatat ' + pay.pay_date : ''),
      pay.pay_id, amount, str(data.mismatch_reason) || dateOff || pay.match_status === 'belum_dialokasi' ? 'warn' : 'info');
    return done({ ok: true, payment: Object.assign({ id: null }, payOut(pay)), customer: clean(nc) });
  }

  // v65: the manager / accountant (or the owner) confirms a goods-in note the employee received and checked, with how it was paid:
  // "lunas" — paid now (cash / transfer / QRIS): a supplier payment allocated to the note, money out of the day (from the confirmer's
  // own drawer only when chosen); or "tempo" — on credit until the agreed date: the supplier's debt, shown as due and late. Paying a
  // debt later still goes through the owner's pay plan (pay_supplier). It is not an expense: the goods' cost counts when they are sold.
  case 'confirm_purchase': {
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    const no = str(data.purchase_no);
    const lines = rows('Get Purchase By No').filter(function (r) { return str(r.purchase_no) === no; });
    if (!no || !lines.length) return fail('NOT_FOUND', 'Nota barang masuk tidak ditemukan');
    const done0 = lines.find(function (r) { return str(r.check_status); });
    if (done0) return fail('INVALID', 'Nota ' + no + ' sudah dikonfirmasi oleh ' + str(done0.checked_by));
    const sup = str(lines[0].supplier);
    if (INTERNAL_SUPPLIERS.indexOf(sup) >= 0) return fail('INVALID', 'Bukan nota pemasok');
    if (str(data.supplier) !== sup) return fail('INVALID', 'Pemasok tidak cocok dengan nota ' + no); // (the supplier's notes and payments are read by its name)
    const kind = data.pay === 'tempo' ? 'tempo' : data.pay === 'lunas' ? 'lunas' : '';
    if (!kind) return fail('INVALID', 'Pilih: sudah dibayar, atau bayar nanti (tempo)');
    const today = jkDate(), nowIso = new Date().toISOString(), total = lines.reduce(function (a1, r) { return a1 + money(r.total); }, 0);
    // v68: the cashier paid the goods in cash from his drawer when they arrived — a note paid in full is confirmed "paid", never twice
    const cod = drawerPayOf(lines), codDoc = cod && cod.purpose === 'barang' ? partyDocs('supplier', sup, '')[no] : null;
    const codFull = !!codDoc && codDoc.total > 0 && codDoc.remaining <= 0;
    if (codFull && kind === 'tempo') return fail('INVALID', 'Nota ' + no + ' sudah dibayar tunai oleh kasir ' + str(cod.by) + ' ' + rpTxt(cod.amount) + ' — pilih "Sudah dibayar"');
    let due = '', method = '', pay = null, fromKas = false, before = false;
    if (kind === 'tempo') {
      due = str(data.due_date);
      const maxDue = new Date(Date.parse(today) + 180 * 86400000).toISOString().slice(0, 10);
      if (!isDate(due) || due < today || due > maxDue) return fail('INVALID', 'Tanggal bayar yang disepakati: hari ini sampai 180 hari lagi');
    } else {
      method = codFull ? 'tunai' : ['tunai', 'transfer', 'qris'].indexOf(data.method) >= 0 ? data.method : '';
      if (!method) return fail('INVALID', 'Pilih cara bayar: tunai, transfer atau QRIS');
      before = !codFull && data.paid_before === true; // v66: paid and recorded earlier (a note from before the confirmation existed): no second payment
      fromKas = !codFull && !before && data.paid_from === 'kas' && method === 'tunai';
      if (fromKas && !myShift) return fail('SHIFT_REQUIRED', 'Buka kasir (shift) dulu untuk bayar dari kas');
      if (!before && dupRef(data.transfer_ref)) return fail('INVALID', 'Nomor transfer ini sudah pernah dipakai: ' + str(data.transfer_ref));
      const docs = partyDocs('supplier', sup, ''), doc = docs[no], amount = before ? 0 : doc ? doc.remaining : total;
      if (amount > 0) {
        const sc = slipCheck(amount);
        if (sc && sc.fail) return sc.fail;
        pay = {
          pay_id: 'PY' + rand(7), pay_date: today, pay_time: nowIso, direction: 'out', party_type: 'supplier', customer_id: 0, customer_name: '', supplier: sup,
          amount: amount, method: method, account_id: payAccount(method), slip_date: sc && sc.ex && sc.ex.date ? str(sc.ex.date) : '',
          bank: str(data.bank).slice(0, 60), transfer_ref: str(data.transfer_ref).slice(0, 80), proof_photo_id: str(data.photo_id).slice(0, 40),
          alloc: JSON.stringify(doc ? [{ ref: no, amount: amount }] : []), match_status: doc ? 'lunas' : 'belum_dialokasi',
          note: ('Barang masuk ' + no + ' dikonfirmasi ' + me.name + (fromKas ? ' [dari kas]' : '') + (str(data.note) ? ' | ' + str(data.note) : '')).slice(0, 500), cashier: me.name
        };
        ops.payments.push(forWrite(pay, -1));
        if (fromKas) {
          const sh = Object.assign({}, myShift, { cash_out: money(myShift.cash_out) + amount });
          addMove(sh, 'out', amount, 'Bayar pemasok ' + sup + ' (' + no + ')');
          ops.shifts.push(forWrite(sh, myShift.id));
        }
      }
    }
    lines.forEach(function (r) {
      ops.purchases.push(forWrite(Object.assign({}, r, { check_status: 'dikonfirmasi', checked_by: me.name, checked_at: nowIso, pay_status: kind, pay_method: method, due_date: due, paid_at: kind === 'lunas' ? (codFull && str(r.paid_at) ? str(r.paid_at) : today) : '' }), r.id));
    });
    const who = (role === 'owner' ? 'pemilik ' : role === 'manager' ? 'manajer ' : 'akuntan ') + me.name;
    const txt = 'Barang masuk ' + no + ' dari ' + sup + ' (' + str(lines[0].purchase_date) + ', diterima ' + str(lines[0].user) + ', ' + rpTxt(total) + ') dikonfirmasi ' + who + ': ' +
      (kind === 'tempo' ? 'BAYAR NANTI — jatuh tempo ' + due + ' (hutang ke pemasok)' : 'sudah dibayar ' + method + (fromKas ? ' dari kas' : '') + (pay ? ' ' + rpTxt(pay.amount) + (pay.bank ? ' ' + pay.bank : '') + (pay.transfer_ref ? ' ref ' + pay.transfer_ref : '') : codFull ? ' oleh kasir ' + str(cod.by) + ' ' + rpTxt(cod.amount) + ' dari laci saat barang masuk (tanpa pembayaran baru)' : before ? ' (dibayar sebelumnya, tanpa pembayaran baru)' : ' (sudah lunas sebelumnya)')) +
      (str(data.note) ? ' | ' + str(data.note).slice(0, 200) : '');
    logAct('konfirmasi_masuk', txt, no, total, 'info');
    notify(['owner', 'manager', 'akuntan'].filter(function (x) { return x !== role; }), txt, kind === 'tempo' ? 'warn' : 'info');
    return done({ ok: true, purchase_no: no, check: { check_status: 'dikonfirmasi', checked_by: me.name, checked_at: nowIso, pay_status: kind, pay_method: method, due_date: due }, payment: pay ? payOut(pay) : null });
  }

  case 'pay_supplier': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const sup = safeName(data.supplier, 80);
    if (!sup) return fail('INVALID', 'Nama pemasok wajib (huruf dan angka saja)');
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah pembayaran tidak valid');
    // v23 owner monitoring: the manager may only record a supplier payment the owner authorized in a pay plan
    // (propose_payment → decide_approval). The owner still pays directly. kasir/sales/akuntan are already blocked above.
    let planAp = null, planIdx = -1, planItems = null;
    if (role === 'manager') {
      planAp = approvalById(str(data.plan_request_id));
      planIdx = num(data.item_index);
      let ppl = {};
      try { ppl = JSON.parse(planAp ? planAp.payload : '{}'); } catch (e) { ppl = {}; }
      planItems = planAp && Array.isArray(ppl.items) ? ppl.items : null;
      const it = planItems && planIdx >= 0 && planIdx < planItems.length && planIdx === Math.floor(planIdx) ? planItems[planIdx] : null;
      if (!planAp || planAp.kind !== 'pay_plan' || planAp.status !== 'approved' || !it || it.approved !== true || it.paid === true
        || safeName(it.supplier, 80) !== sup || money(it.amount) !== amount) {
        return fail('NEEDS_OWNER', 'Pembayaran pemasok butuh persetujuan pemilik (rencana bayar)');
      }
    }
    const method = ['tunai', 'transfer', 'qris'].indexOf(data.method) >= 0 ? data.method : 'transfer';
    const fromKas = data.paid_from === 'kas' && method === 'tunai';
    if (fromKas && !myShift) return fail('SHIFT_REQUIRED', 'Buka kasir (shift) dulu untuk bayar dari kas');
    if (dupRef(data.transfer_ref)) return fail('INVALID', 'Nomor transfer ini sudah pernah dipakai: ' + str(data.transfer_ref));
    const sc = slipCheck(amount);
    if (sc && sc.fail) return sc.fail;
    const docs = partyDocs('supplier', sup, '');
    const chk = checkAlloc(data.alloc, docs, amount);
    if (chk.error) return fail('INVALID', chk.error);
    const pay = {
      pay_id: 'PY' + rand(7), pay_date: isDate(data.pay_date) ? data.pay_date : jkDate(), pay_time: new Date().toISOString(),
      direction: 'out', party_type: 'supplier', customer_id: 0, customer_name: '', supplier: sup, amount: amount, method: method,
      account_id: payAccount(method), slip_date: sc && sc.ex && sc.ex.date ? str(sc.ex.date) : '',
      bank: str(data.bank).slice(0, 60), transfer_ref: str(data.transfer_ref).slice(0, 80), proof_photo_id: str(data.photo_id).slice(0, 40),
      alloc: JSON.stringify(chk.alloc), match_status: allocStatus(amount, chk, docs),
      note: (str(data.note) + (fromKas ? ' [dari kas]' : '') + (str(data.mismatch_reason) ? ' | beda dengan bukti: ' + str(data.mismatch_reason) : '')).slice(0, 500), cashier: me.name
    };
    ops.payments.push(forWrite(pay, -1));
    markNotesPaid(docs, chk.alloc, pay.pay_date); // v65: a note on credit fully paid is no longer due
    if (fromKas) {
      const sh = Object.assign({}, myShift, { cash_out: money(myShift.cash_out) + amount });
      addMove(sh, 'out', amount, 'Bayar pemasok ' + sup);
      ops.shifts.push(forWrite(sh, myShift.id));
    }
    logAct('bayar_keluar', 'Bayar pemasok ' + sup + ' Rp ' + amount + ' (' + method + (pay.bank ? ' ' + pay.bank : '') + (pay.transfer_ref ? ', ref ' + pay.transfer_ref : '') + (fromKas ? ', dari kas' : '') + ')' +
      (chk.alloc.length ? ' untuk ' + chk.alloc.map(function (a1) { return a1.ref + ' Rp ' + a1.amount; }).join(', ') : ' — belum dialokasi') + (str(data.mismatch_reason) ? ' | beda dengan bukti: ' + str(data.mismatch_reason) : '') +
      (pay.slip_date && pay.slip_date !== pay.pay_date ? ' | tanggal bukti ' + pay.slip_date + ' ≠ dicatat ' + pay.pay_date : ''),
      pay.pay_id, amount, str(data.mismatch_reason) || (pay.slip_date && pay.slip_date !== pay.pay_date) ? 'warn' : 'info');
    if (role === 'manager' && planAp && planItems) {
      // Mark this plan item paid; when every owner-approved item is paid, the whole plan is done.
      planItems[planIdx].paid = true;
      planItems[planIdx].pay_id = pay.pay_id;
      const allPaid = planItems.filter(function (x) { return x.approved === true; }).every(function (x) { return x.paid === true; });
      ops.approvals.push(forWrite(Object.assign({}, planAp, { payload: JSON.stringify({ items: planItems }), status: allPaid ? 'done' : 'approved' }), planAp.id));
      return done({ ok: true, payment: Object.assign({ id: null }, payOut(pay)), plan: { request_id: planAp.request_id, item_index: planIdx, status: allPaid ? 'done' : 'approved' } });
    }
    return done({ ok: true, payment: Object.assign({ id: null }, payOut(pay)) });
  }

  case 'propose_payment': {
    // v23 owner monitoring: the manager proposes a LIST of supplier bills to pay; the owner authorizes which to pay now.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const src = Array.isArray(data.items) ? data.items : [];
    if (!src.length) return fail('INVALID', 'Tambah minimal satu tagihan pemasok');
    if (src.length > 50) return fail('INVALID', 'Terlalu banyak tagihan (maks 50)');
    const items = [];
    for (let i = 0; i < src.length; i++) {
      const it = src[i] || {};
      const sup = safeName(it.supplier, 80);
      if (!sup) return fail('INVALID', 'Nama pemasok wajib (huruf dan angka saja)');
      const amt = money(it.amount);
      if (!(amt > 0)) return fail('INVALID', 'Jumlah pembayaran tidak valid: ' + sup);
      items.push({ supplier: sup, amount: amt, priority: Math.round(num(it.priority)), note: str(it.note).slice(0, 200), approved: false, paid: false, pay_id: '' });
    }
    const total = items.reduce(function (s, it) { return s + it.amount; }, 0);
    const summary = items.map(function (it) { return it.supplier + ' Rp ' + it.amount; }).join(', ').slice(0, 1500);
    const a = newApproval({ kind: 'pay_plan', approver_role: 'owner', total: total, summary: summary, payload: JSON.stringify({ items: items }) });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_bayar', summary, a.request_id, total, 'warn');
    return done({ ok: true, applied: false, request_id: a.request_id, approval: approvalOut(a) });
  }

  case 'list_pay_plans': {
    // The manager's own owner-approved supplier pay plans that still have items to pay.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const plans = approvalRows.filter(function (a) {
      if (a.kind !== 'pay_plan' || a.status !== 'approved') return false;
      if (role === 'manager' && str(a.cashier).toLowerCase() !== me.name.toLowerCase()) return false;
      return true;
    }).map(function (a) {
      var pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      const items = (Array.isArray(pl.items) ? pl.items : []).map(function (it, i) {
        return { index: i, supplier: str(it.supplier), amount: money(it.amount), priority: num(it.priority), note: str(it.note), approved: it.approved === true, paid: it.paid === true, pay_id: str(it.pay_id) };
      });
      return { request_id: a.request_id, created_at: str(a.created_at), by: str(a.cashier), summary: str(a.summary), total: money(a.total), status: a.status, items: items };
    }).filter(function (p) { return p.items.some(function (it) { return it.approved && !it.paid; }); });
    return done({ ok: true, pay_plans: plans });
  }

  case 'request_transfer': {
    // Owner-approved bank transfers: the manager raises a transfer request (payee, amount, reason) for the owner to approve.
    // Money leaves the company via the company bank account (BNI) only after the owner approves and the manager records it.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const payee = safeName(data.payee, 80);
    if (!payee) return fail('INVALID', 'Nama penerima wajib (huruf dan angka saja)');
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah transfer tidak valid');
    const reason = str(data.reason).slice(0, 300);
    const account_id = str(data.account_id);
    if (account_id && !bankAccounts().some(function (x) { return str(x.id) === account_id; })) return fail('INVALID', 'Rekening bank tidak dikenal');
    const summary = payee + ' Rp ' + amount + (reason ? ' — ' + reason : '');
    const a = newApproval({ kind: 'transfer', approver_role: 'owner', total: amount, summary: summary, payload: JSON.stringify({ payee: payee, amount: amount, reason: reason, account_id: account_id, paid: false, pay_id: '' }) });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_transfer', summary, a.request_id, amount, 'warn');
    return done({ ok: true, applied: false, request_id: a.request_id, approval: approvalOut(a) });
  }

  case 'record_transfer': {
    // The manager records a bank transfer once the owner has approved the request; the owner may record directly.
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const payee = safeName(data.payee, 80);
    if (!payee) return fail('INVALID', 'Nama penerima wajib (huruf dan angka saja)');
    const amount = money(data.amount);
    if (!(amount > 0)) return fail('INVALID', 'Jumlah transfer tidak valid');
    let reqAp = null, reqPl = {};
    if (role === 'manager') {
      reqAp = approvalById(str(data.request_id));
      try { reqPl = JSON.parse(reqAp ? reqAp.payload : '{}'); } catch (e) { reqPl = {}; }
      if (!reqAp || reqAp.kind !== 'transfer' || reqAp.status !== 'approved' || reqPl.paid === true
        || safeName(reqPl.payee, 80) !== payee || money(reqPl.amount) !== amount) {
        return fail('NEEDS_OWNER', 'Transfer butuh persetujuan pemilik');
      }
    }
    if (dupRef(data.transfer_ref)) return fail('INVALID', 'Nomor transfer ini sudah pernah dipakai: ' + str(data.transfer_ref));
    const reason = (reqAp ? str(reqPl.reason) : str(data.reason)).slice(0, 300);
    const pay = {
      pay_id: 'PY' + rand(7), pay_date: isDate(data.pay_date) ? data.pay_date : jkDate(), pay_time: new Date().toISOString(),
      direction: 'out', party_type: 'other', customer_id: 0, customer_name: '', supplier: '', payee: payee, amount: amount, method: 'transfer',
      account_id: str(data.account_id) || payAccount('transfer'), bank: str(data.bank).slice(0, 60), transfer_ref: str(data.transfer_ref).slice(0, 80),
      proof_photo_id: str(data.photo_id).slice(0, 40), alloc: '[]', match_status: '',
      note: (reason + (str(data.note) ? ' | ' + str(data.note) : '')).slice(0, 500), cashier: me.name
    };
    ops.payments.push(forWrite(pay, -1));
    logAct('transfer_keluar', 'Transfer ' + payee + ' Rp ' + amount + (pay.bank ? ' ' + pay.bank : '') + (pay.transfer_ref ? ', ref ' + pay.transfer_ref : ''), pay.pay_id, amount, 'info');
    if (role === 'manager' && reqAp) {
      reqPl.paid = true; reqPl.pay_id = pay.pay_id;
      ops.approvals.push(forWrite(Object.assign({}, reqAp, { payload: JSON.stringify(reqPl), status: 'done' }), reqAp.id));
      return done({ ok: true, payment: Object.assign({ id: null }, payOut(pay)), transfer: { request_id: reqAp.request_id, status: 'done' } });
    }
    return done({ ok: true, payment: Object.assign({ id: null }, payOut(pay)) });
  }

  case 'save_bank_accounts': {
    // v57 (owner 2026-10-15: «المدير يقوم بإدخال بيانات كل بنك»): the store's bank accounts, kept by the manager (or the owner). Every
    // transfer names one of them. An account left out is kept as inactive: the transfers already filed under it keep their bank.
    if (role !== 'owner' && role !== 'manager') return fail('FORBIDDEN', 'Hanya pemilik / manajer');
    if (!Array.isArray(data.accounts)) return fail('INVALID', 'Daftar rekening tidak valid');
    const before = bankAccounts(), out = [], seen = {};
    before.forEach(function (b) { seen['#' + str(b.id)] = false; });
    for (let i = 0; i < data.accounts.length; i++) {
      const x = data.accounts[i] || {}, bank = safeName(x.bank, 40), no = str(x.account_no).replace(/[\s.-]/g, '');
      if (!bank && !no) continue;
      if (!bank) return fail('INVALID', 'Isi nama bank tiap rekening');
      if (!/^\d{5,20}$/.test(no)) return fail('INVALID', 'Nomor rekening ' + bank + ' harus 5–20 angka');
      let id = str(x.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20);
      if (!id) { let n = 1; while (seen['#BA' + n] !== undefined) n++; id = 'BA' + n; }
      if (seen['#' + id] === true) return fail('INVALID', 'Rekening ganda');
      if (out.some(function (o) { return o.account_no === no && bankKey(o.bank) === bankKey(bank); })) return fail('INVALID', bank + ' ' + no + ' ada dua kali');
      seen['#' + id] = true;
      out.push({ id: id, bank: bank, account_no: no, holder: safeName(x.holder, 80) || '', active: x.active !== false });
    }
    before.forEach(function (b) { if (seen['#' + str(b.id)] !== true) out.push(Object.assign({}, b, { active: false })); });
    if (out.length > 30) return fail('INVALID', 'Paling banyak 30 rekening');
    const label = function (a) { return a.bank + ' ' + a.account_no + (a.holder ? ' a.n. ' + a.holder : ''); }, ch = [];
    out.forEach(function (a) {
      const b = before.find(function (y) { return str(y.id) === a.id; });
      if (!b) ch.push('+ ' + label(a) + (a.active ? '' : ' (nonaktif)'));
      else if (label(b) !== label(a)) ch.push(label(b) + ' → ' + label(a));
      if (b && (b.active !== false) !== a.active) ch.push(label(a) + (a.active ? ' aktif lagi' : ' nonaktif'));
    });
    if (!ch.length) return done({ ok: true, unchanged: true, bank_accounts: out });
    const r0 = settingRows.find(function (r) { return r.skey === 'bank_accounts'; });
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'bank_accounts', svalue: JSON.stringify(out) });
    const txt = 'Rekening bank toko diubah: ' + ch.join('; ') + ' — oleh ' + (role === 'manager' ? 'manajer ' : 'pemilik ') + me.name;
    logAct('atur_bank', txt.slice(0, 1000), 'rekening', 0, 'info');
    notify(['owner', 'manager', 'akuntan'].filter(function (r) { return r !== role; }), txt, 'info');
    return done({ ok: true, bank_accounts: out });
  }

  case 'set_transfer_bank': {
    // v57 (owner 2026-10-15: «وعند المحاسب عندما يقوم بعملية المراجعة أو تصنيف التحويلات فتتم حسب بنك»): the accountant (or the manager /
    // owner) files a transfer under the store account it really went to (or came from): a sale paid by transfer, or a payment.
    if (['owner', 'manager', 'akuntan'].indexOf(role) < 0) return fail('FORBIDDEN', 'Hanya akuntan / manajer / pemilik');
    const accId = str(data.account_id), acc = bankAccounts().find(function (x) { return str(x.id) === accId; });
    if (!acc) return fail('INVALID', 'Pilih rekening toko');
    const who = (role === 'manager' ? 'manajer ' : role === 'akuntan' ? 'akuntan ' : 'pemilik ') + me.name;
    const accTxt = function (a) { return a ? str(a.bank) + ' ' + str(a.account_no) : ''; };
    if (data.kind === 'sale') {
      const s0 = rows('Get Sale By Invoice').find(function (x) { return x.invoice_no === str(data.invoice_no); });
      if (!s0) return fail('NOT_FOUND', 'Faktur tidak ditemukan');
      const tr = saleParts(s0).transfer;
      if (!(tr > 0) || s0.status === 'void') return fail('INVALID', 'Faktur ini tidak dibayar dengan transfer');
      if (str(s0.account_id) === accId) return done({ ok: true, unchanged: true, account_id: accId });
      const prev = bankAccounts().find(function (x) { return str(x.id) === str(s0.account_id); });
      ops.sales.push(forWrite(Object.assign({}, s0, { account_id: accId }), s0.id));
      logAct('atur_bank', 'Transfer faktur ' + s0.invoice_no + ' (' + str(s0.customer_name) + ') Rp ' + tr + ' masuk ke ' + accTxt(acc) + (prev ? ' (sebelumnya ' + accTxt(prev) + ')' : '') + ' — oleh ' + who, s0.invoice_no, tr, 'info');
      return done({ ok: true, invoice_no: s0.invoice_no, account_id: accId });
    }
    if (data.kind === 'payment') {
      const p0 = rows('Get Range Payments').find(function (x) { return x.pay_id === str(data.pay_id); });
      if (!p0) return fail('NOT_FOUND', 'Pembayaran tidak ditemukan (kirim pay_id + pay_date)');
      if (['transfer', 'qris'].indexOf(p0.method) < 0) return fail('INVALID', 'Pembayaran ini bukan transfer');
      if (str(p0.account_id) === accId) return done({ ok: true, unchanged: true, account_id: accId });
      const prev = bankAccounts().find(function (x) { return str(x.id) === str(p0.account_id); }), out = payDir(p0) === 'out';
      ops.payments.push(forWrite(Object.assign({}, p0, { account_id: accId }), p0.id));
      logAct('atur_bank', 'Transfer ' + (out ? 'keluar ' : 'masuk ') + p0.pay_id + ' (' + (str(p0.customer_name) || str(p0.supplier) || str(p0.payee)) + ') Rp ' + money(p0.amount) + (out ? ' dari ' : ' ke ') + accTxt(acc) + (prev ? ' (sebelumnya ' + accTxt(prev) + ')' : '') + ' — oleh ' + who, p0.pay_id, money(p0.amount), 'info');
      return done({ ok: true, pay_id: p0.pay_id, account_id: accId });
    }
    return fail('INVALID', 'Jenis tidak dikenal (sale / payment)');
  }

  case 'list_transfers': {
    // The manager's own owner-approved, still-unpaid transfer requests (for the owner: every approved-unpaid one).
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const transfers = approvalRows.filter(function (a) {
      if (a.kind !== 'transfer' || a.status !== 'approved') return false;
      if (role === 'manager' && str(a.cashier).toLowerCase() !== me.name.toLowerCase()) return false;
      var pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      return pl.paid !== true;
    }).map(function (a) {
      var pl = {};
      try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; }
      return { request_id: a.request_id, created_at: str(a.created_at), by: str(a.cashier), payee: str(pl.payee), amount: money(pl.amount), reason: str(pl.reason), status: a.status };
    });
    return done({ ok: true, transfers: transfers });
  }

  case 'allocate_payment': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const p0 = partyPayments.find(function (x) { return x.pay_id === str(data.pay_id); });
    if (!p0) return fail('NOT_FOUND', 'Pembayaran tidak ditemukan (kirim juga customer_id / supplier)');
    const pt = payDir(p0) === 'out' ? 'supplier' : 'customer';
    const docs = partyDocs(pt, pt === 'customer' ? p0.customer_id : str(p0.supplier), p0.pay_id);
    const chk = checkAlloc(data.alloc, docs, money(p0.amount));
    if (chk.error) return fail('INVALID', chk.error);
    const np = Object.assign({}, p0, { alloc: JSON.stringify(chk.alloc), match_status: allocStatus(money(p0.amount), chk, docs),
      note: (str(p0.note) + (str(data.note) ? ' | alokasi: ' + str(data.note) : '')).slice(0, 500) });
    ops.payments.push(forWrite(np, p0.id));
    if (pt === 'supplier') markNotesPaid(docs, chk.alloc, str(p0.pay_date) || jkDate()); // v65
    logAct('alokasi', 'Alokasi pembayaran ' + p0.pay_id + ' (' + (pt === 'customer' ? str(p0.customer_name) : str(p0.supplier)) + ' Rp ' + money(p0.amount) + '): ' +
      (chk.alloc.length ? chk.alloc.map(function (a1) { return 'bagian dari ' + a1.ref + ' Rp ' + a1.amount; }).join(', ') : 'dikosongkan') + (str(data.note) ? ' | ' + str(data.note) : ''), p0.pay_id, money(p0.amount), 'info');
    return done({ ok: true, payment: payOut(np) });
  }

  case 'import_statement': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const acc = bankAccounts().find(function (x) { return str(x.id) === str(data.account_id); });
    if (!acc) return fail('INVALID', 'Pilih rekening bank toko (atur di Pengaturan)');
    const period = str(data.period);
    if (!/^\d{4}-\d{2}$/.test(period)) return fail('INVALID', 'Periode harus YYYY-MM');
    const pr = periodRange(period);
    const src = Array.isArray(data.lines) ? data.lines : [];
    if (!src.length || src.length > 1500) return fail('INVALID', 'Baris rekening kosong atau terlalu banyak (maks 1500)');
    const existing = rows('Get Bank Lines').filter(function (x) { return str(x.account_id) === str(acc.id) && str(x.period) === period; })
      .sort(function (a1, b1) { return num(a1.seq) - num(b1.seq); });
    const now = new Date().toISOString();
    const lines = [];
    for (let i = 0; i < src.length; i++) {
      const l = src[i] || {};
      if (!isDate(l.date) || l.date < pr.from || l.date > pr.to) return fail('INVALID', 'Baris ' + (i + 1) + ': tanggal di luar periode ' + period);
      const amt = l.amount !== undefined && l.amount !== null && l.amount !== '' ? money(l.amount) : money(l.credit) - money(l.debit);
      if (!amt) return fail('INVALID', 'Baris ' + (i + 1) + ': jumlah kosong');
      lines.push({ line_id: str(acc.id) + '-' + period + '-' + (i + 1), account_id: str(acc.id), period: period, seq: i + 1, line_date: l.date,
        description: str(l.description).slice(0, 300), amount: amt, ref: str(l.ref).slice(0, 80), balance: l.balance === undefined || l.balance === null || l.balance === '' ? 0 : money(l.balance),
        status: '', pay_id: '', note: '', imported_at: now, imported_by: me.name });
    }
    const rep = reconcile(lines, str(acc.id), period);
    const byId = {};
    rep.lines.forEach(function (x) { byId[x.line_id] = x; });
    lines.forEach(function (l, i) {
      const x = byId[l.line_id];
      ops.bank_lines.push(forWrite(Object.assign({}, l, { status: x.status, pay_id: x.pay_id || '' }), existing[i] ? existing[i].id : -1));
    });
    existing.slice(lines.length).forEach(function (x) { ops.bank_lines.push(forWrite(Object.assign({}, x, { status: 'dihapus' }), x.id)); });
    const bad = (rep.counts.beda_tanggal || 0) + (rep.counts.beda_jumlah || 0) + (rep.counts.tidak_tercatat || 0) + rep.missing.length;
    logAct('rekening', reconText(acc, period, rep), str(acc.id) + ' ' + period, rep.totals.statement_in - rep.totals.statement_out, bad ? 'warn' : 'info');
    return done(Object.assign({ ok: true, account: acc, period: period }, rep));
  }

  case 'bank_recon': {
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    const acc = bankAccounts().find(function (x) { return str(x.id) === str(data.account_id); });
    if (!acc) return fail('INVALID', 'Pilih rekening bank toko');
    const period = str(data.period);
    if (!/^\d{4}-\d{2}$/.test(period)) return fail('INVALID', 'Periode harus YYYY-MM');
    const lines = rows('Get Bank Lines').filter(function (x) { return str(x.account_id) === str(acc.id) && str(x.period) === period; })
      .sort(function (a1, b1) { return num(a1.seq) - num(b1.seq); });
    return done(Object.assign({ ok: true, account: acc, period: period, imported: lines.length > 0 }, reconcile(lines, str(acc.id), period)));
  }

  case 'match_bank_line': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const l = rows('Get Bank Lines').find(function (x) { return x.line_id === str(data.line_id); });
    if (!l) return fail('NOT_FOUND', 'Baris rekening tidak ditemukan (kirim account_id + period)');
    let upd;
    if (data.ignore === true) upd = { status: 'diabaikan', pay_id: '' };
    else if (str(data.pay_id)) {
      const p = rows('Get Range Payments').find(function (x) { return x.pay_id === str(data.pay_id); });
      if (!p) return fail('NOT_FOUND', 'Pembayaran tidak ditemukan di sekitar periode ini');
      upd = { status: 'manual', pay_id: p.pay_id };
    } else upd = { status: 'tidak_tercatat', pay_id: '' };
    const note = str(data.note).slice(0, 300);
    if (upd.status !== 'tidak_tercatat' && !note) return fail('INVALID', 'Catatan wajib diisi');
    const nl = Object.assign({}, l, upd, { note: note });
    ops.bank_lines.push(forWrite(nl, l.id));
    logAct('rekening', 'Baris rekening ' + str(l.line_date) + ' Rp ' + money(l.amount) + ' (' + str(l.description).slice(0, 80) + '): ' +
      (upd.status === 'manual' ? 'dicocokkan manual dengan ' + upd.pay_id : (upd.status === 'diabaikan' ? 'diabaikan' : 'dibuka lagi')) + (note ? ' | ' + note : ''), str(l.line_id), money(l.amount), 'info');
    return done({ ok: true, line: clean(nl) });
  }

  case 'daily_report': {
    // One day in numbers: sales by payment method, what went to the bank, payments, expenses and every cash drawer.
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    if (!isDate(data.date)) return fail('INVALID', 'Tanggal tidak valid');
    const day = data.date;
    const allSales = rows('Get Range Sales').filter(function (x) { return x.sale_date === day; });
    const okSales = allSales.filter(function (x) { return x.status !== 'void'; });
    const voids = allSales.filter(function (x) { return x.status === 'void'; });
    const okInv = {};
    okSales.forEach(function (x) { okInv[x.invoice_no] = true; });
    const items = rows('Get Range Items').filter(function (x) { return okInv[x.invoice_no]; });
    const sumOf = function (arr, f) { return arr.reduce(function (a1, x) { return a1 + f(x); }, 0); };
    const byMethod = { tunai: 0, transfer: 0, qris: 0, kartu: 0 };
    okSales.forEach(function (x) { const sp = saleParts(x); byMethod.tunai += sp.tunai; byMethod.transfer += sp.transfer; byMethod.qris += sp.qris; byMethod.kartu += sp.kartu; });
    const prod = {};
    items.forEach(function (it) { const k = String(it.product_id); if (!prod[k]) prod[k] = { name: str(it.name), qty: 0, total: 0 }; prod[k].qty = Math.round((prod[k].qty + num(it.qty)) * 1000) / 1000; prod[k].total += money(it.line_total); });
    const pays = rows('Get Range Payments').filter(function (p) { return p.pay_date === day; });
    const pin = pays.filter(function (p) { return payDir(p) === 'in'; }), pout = pays.filter(function (p) { return payDir(p) === 'out'; });
    const mSum = function (arr, m) { return sumOf(arr.filter(function (p) { return p.method === m; }), function (p) { return money(p.amount); }); };
    const exps = rows('Get Range Expenses').filter(function (e) { return e.expense_date === day; });
    const shifts = rows('Get Range Shifts').filter(function (x) { return x.shift_date === day; }).map(function (x) {
      const exp = money(x.opening_cash) + money(x.cash_sales) + money(x.cash_payments) + money(x.cash_in) - money(x.cash_out);
      return { shift_id: x.shift_id, cashier: x.cashier, status: x.status, opening_cash: money(x.opening_cash), cash_sales: money(x.cash_sales), cash_payments: money(x.cash_payments),
        cash_in: money(x.cash_in), cash_out: money(x.cash_out), expected_cash: x.status === 'closed' ? money(x.expected_cash) : exp, counted_cash: x.status === 'closed' ? money(x.counted_cash) : null,
        difference: x.status === 'closed' ? money(x.difference) : null, sales_count: num(x.sales_count), sales_total: money(x.sales_total) };
    });
    const rep = {
      date: day,
      sales: { count: okSales.length, total: sumOf(okSales, function (x) { return money(x.total); }), discount: sumOf(okSales, function (x) { return money(x.discount); }),
        items_qty: Math.round(sumOf(items, function (x) { return num(x.qty); }) * 1000) / 1000, by_method: byMethod, debt: sumOf(okSales, function (x) { return money(x.debt_amount); }),
        voids: { count: voids.length, total: sumOf(voids, function (x) { return money(x.total); }) } },
      top_items: Object.keys(prod).map(function (k) { return prod[k]; }).sort(function (a1, b1) { return b1.total - a1.total; }).slice(0, 10),
      payments_in: { count: pin.length, total: sumOf(pin, function (p) { return money(p.amount); }), tunai: mSum(pin, 'tunai'), transfer: mSum(pin, 'transfer'), qris: mSum(pin, 'qris') },
      payments_out: { count: pout.length, total: sumOf(pout, function (p) { return money(p.amount); }), tunai: mSum(pout, 'tunai'), transfer: mSum(pout, 'transfer'), qris: mSum(pout, 'qris') },
      expenses: { count: exps.length, total: sumOf(exps, function (e) { return money(e.amount); }), from_kas: sumOf(exps.filter(function (e) { return e.paid_from === 'kas'; }), function (e) { return money(e.amount); }),
        // v36: invoice checks — open (difference / check by hand), approved and rejected
        flagged: exps.filter(function (e) { return e.check_status === 'selisih' || e.check_status === 'cek_manual'; }).length,
        approved: exps.filter(function (e) { return e.check_status === 'disetujui'; }).length,
        rejected: exps.filter(function (e) { return e.check_status === 'ditolak'; }).length,
        flagged_total: sumOf(exps.filter(function (e) { return ['selisih', 'cek_manual', 'ditolak'].indexOf(e.check_status) >= 0; }), function (e) { return money(e.amount); }) },
      shifts: shifts
    };
    rep.bank = { sales_transfer: byMethod.transfer, sales_qris: byMethod.qris, sales_card: byMethod.kartu, payments_transfer: rep.payments_in.transfer, payments_qris: rep.payments_in.qris,
      out_transfer: rep.payments_out.transfer + rep.payments_out.qris };
    rep.bank.in_total = rep.bank.sales_transfer + rep.bank.sales_qris + rep.bank.sales_card + rep.bank.payments_transfer + rep.bank.payments_qris;
    rep.cash = { sales: byMethod.tunai, payments_in: rep.payments_in.tunai, payments_out: rep.payments_out.tunai, expenses_from_kas: rep.expenses.from_kas,
      expected_total: sumOf(shifts, function (x) { return x.expected_cash; }), counted_total: sumOf(shifts.filter(function (x) { return x.status === 'closed'; }), function (x) { return x.counted_cash; }),
      difference_total: sumOf(shifts.filter(function (x) { return x.status === 'closed'; }), function (x) { return x.difference; }) };
    if (role === 'owner') rep.profit = sumOf(okSales, function (x) { return money(x.profit); });
    // v37 (owner 2026-10-12: "طريقة لكل كاشير خاص به … ثم الحصيلة العامة للمتجر"): every cashier's own day next to the store
    // totals — what he sold per payment method, the debt he gave, voids, debt payments he took in, money he paid out, his
    // expenses and his drawer(s). Same rows and rules as the totals above, so the cashiers always add up to the store.
    const per = {}, invWho = {};
    const who = function (n) {
      const k = str(n) || '-';
      if (!per[k]) per[k] = { name: k, sales: { count: 0, total: 0, discount: 0, items_qty: 0, by_method: { tunai: 0, transfer: 0, qris: 0, kartu: 0 }, debt: 0 }, voids: { count: 0, total: 0 },
        payments_in: { count: 0, total: 0, tunai: 0, transfer: 0, qris: 0 }, payments_out: { count: 0, total: 0, tunai: 0 }, expenses: { count: 0, total: 0, from_kas: 0 }, shifts: [] };
      return per[k];
    };
    okSales.forEach(function (x) {
      const c = who(x.cashier), s1 = c.sales, sp = saleParts(x);
      invWho[x.invoice_no] = c; s1.count++; s1.total += money(x.total); s1.discount += money(x.discount); s1.debt += money(x.debt_amount);
      s1.by_method.tunai += sp.tunai; s1.by_method.transfer += sp.transfer; s1.by_method.qris += sp.qris; s1.by_method.kartu += sp.kartu;
    });
    items.forEach(function (it) { const c = invWho[it.invoice_no]; if (c) c.sales.items_qty = Math.round((c.sales.items_qty + num(it.qty)) * 1000) / 1000; });
    voids.forEach(function (x) { const c = who(x.cashier); c.voids.count++; c.voids.total += money(x.total); });
    pin.forEach(function (p) { const c = who(p.cashier); c.payments_in.count++; c.payments_in.total += money(p.amount); if (c.payments_in[p.method] !== undefined) c.payments_in[p.method] += money(p.amount); });
    pout.forEach(function (p) { const c = who(p.cashier); c.payments_out.count++; c.payments_out.total += money(p.amount); if (p.method === 'tunai') c.payments_out.tunai += money(p.amount); });
    exps.forEach(function (e) { const c = who(e.user); c.expenses.count++; c.expenses.total += money(e.amount); if (e.paid_from === 'kas') c.expenses.from_kas += money(e.amount); });
    shifts.forEach(function (x) { who(x.cashier).shifts.push(x.shift_id); });
    rep.cashiers = Object.keys(per).map(function (k) {
      const c = per[k], mine = shifts.filter(function (x) { return str(x.cashier) === k || (k === '-' && !str(x.cashier)); }), closed = mine.filter(function (x) { return x.status === 'closed'; });
      c.drawer = mine.length ? { count: mine.length, open: mine.length - closed.length, opening_cash: sumOf(mine, function (x) { return x.opening_cash; }), cash_sales: sumOf(mine, function (x) { return x.cash_sales; }),
        cash_payments: sumOf(mine, function (x) { return x.cash_payments; }), cash_in: sumOf(mine, function (x) { return x.cash_in; }), cash_out: sumOf(mine, function (x) { return x.cash_out; }),
        expected_cash: sumOf(mine, function (x) { return x.expected_cash; }), counted_cash: closed.length ? sumOf(closed, function (x) { return x.counted_cash; }) : null,
        difference: closed.length ? sumOf(closed, function (x) { return x.difference; }) : null } : null;
      return c;
    }).sort(function (a1, b1) { return b1.sales.total - a1.sales.total || String(a1.name).localeCompare(String(b1.name)); });
    // v20 price corrections impact on this day (loss/gain): net re-pricing, refunds paid out, and undercharges written off.
    var wibDayOf = function (iso) { return iso ? new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10) : ''; };
    var corrDay = approvalRows.filter(function (a) { return a.kind === 'koreksi' && wibDayOf(a.decided_at) === day; });
    var refPaid = approvalRows.filter(function (a) { return a.kind === 'refund' && a.status === 'approved' && wibDayOf(a.decided_at) === day; });
    var wrOff = approvalRows.filter(function (a) { return a.kind === 'konsultasi' && a.status === 'rejected' && wibDayOf(a.decided_at) === day; });
    rep.corrections = { count: corrDay.length, net: sumOf(corrDay, function (x) { return money(x.total); }), refund_paid: sumOf(refPaid, function (x) { return money(x.total); }), writeoff: sumOf(wrOff, function (x) { return money(x.total); }) };
    const st = readSettings();
    const rets = rows('Get Range Returns').filter(function (x) { return x.status === 'approved'; });
    const custRets = rets.filter(function (x) { return x.kind !== 'pemasok'; });
    rep.returns = {
      customer: { count: custRets.length, refund: custRets.reduce(function (a1, x) { return a1 + money(x.refund); }, 0),
        tunai: custRets.filter(function (x) { return x.refund_method === 'tunai'; }).reduce(function (a1, x) { return a1 + money(x.refund); }, 0) },
      supplier: { count: rets.length - custRets.length }
    };
    if (role === 'owner') rep.returns.supplier.value = rets.filter(function (x) { return x.kind === 'pemasok'; }).reduce(function (a1, x) { return a1 + money(x.value); }, 0);
    // v37 (owner 2026-10-12: «المتابعة اليومية للفواتير التي تم تنزيلها مع الكميات الموجودة»): every goods-in note of the day —
    // number, supplier, time, who entered it, match with the photographed note — its lines (qty received, the product's stock
    // now), and every invoice change made that day. Purchase prices only for whoever may see costs.
    const dayAct = rows('Get Invoice Changes').filter(function (a) { return str(a.act_date) === day; });
    const inAt = {};
    dayAct.forEach(function (a) { if (a.kind === 'masuk' && str(a.ref) && !inAt[str(a.ref)]) inAt[str(a.ref)] = str(a.at); });
    const INTERNAL = ['STOK OPNAME', 'PENYESUAIAN STOK', 'KEMAS ULANG'];
    const gin = {}, ginOrder = [];
    rows('Get Range Purchases').filter(function (r) { return str(r.purchase_date) === day && str(r.purchase_no) && ['koreksi', 'retur'].indexOf(str(r.match_status)) < 0 && INTERNAL.indexOf(str(r.supplier).toUpperCase()) < 0 && num(r.qty) > 0; })
      .forEach(function (r) {
        const no = str(r.purchase_no);
        if (!gin[no]) {
          gin[no] = { purchase_no: no, supplier: str(r.supplier), at: inAt[no] || '', by: str(r.user), match_status: str(r.match_status) || 'tanpa_foto', match_notes: str(r.match_notes),
            carrier_type: str(r.carrier_type), carrier_name: str(r.carrier_name), carrier_vehicle: str(r.carrier_vehicle), photo_id: str(r.photo_id), note: str(r.note), lines: [], qty: 0, total: 0 };
          ginOrder.push(no);
        }
        const p = productById[String(r.product_id)];
        const l = { product_id: Number(r.product_id), name: str(r.name) || (p ? str(p.name) : ''), unit: p ? str(p.unit) : '', qty: Math.round(num(r.qty) * 1000) / 1000, exp_date: str(r.exp_date),
          stock_now: p ? Math.round(num(p.stock) * 1000) / 1000 : null, shop_now: p ? Math.round(shopOf(p) * 1000) / 1000 : null };
        if (noteTotalOk()) { l.cost_price = money(r.cost_price); l.total = money(r.total); }
        gin[no].lines.push(l);
        gin[no].qty = Math.round((gin[no].qty + l.qty) * 1000) / 1000;
        gin[no].total += money(r.total);
      });
    const changesDay = dayAct.filter(function (a) { return a.kind === 'ubah_faktur'; }).map(changeOut).sort(function (a1, b1) { return String(a1.at).localeCompare(String(b1.at)); });
    const notes = ginOrder.map(function (no) {
      const g = gin[no];
      g.changes_today = changesDay.filter(function (c) { return c.no === no || (c.nos || []).indexOf(no) >= 0; }).length;
      if (!noteTotalOk()) delete g.total;
      return g;
    }).sort(function (a1, b1) { return String(a1.at || '~').localeCompare(String(b1.at || '~')); });
    rep.goods_in = { count: notes.length, lines: notes.reduce(function (a1, g) { return a1 + g.lines.length; }, 0), qty: Math.round(notes.reduce(function (a1, g) { return a1 + g.qty; }, 0) * 1000) / 1000,
      mismatch: notes.filter(function (g) { return g.match_status === 'tidak_cocok' || g.match_status === 'perlu_cek'; }).length, notes: notes };
    if (noteTotalOk()) rep.goods_in.total = notes.reduce(function (a1, g) { return a1 + money(g.total); }, 0);
    rep.invoice_changes = { count: changesDay.length, list: changesDay };
    return done({ ok: true, report: rep, send_to: { company: str(st.wa_shop_number), manager: str(st.wa_manager_number), owner: str(st.wa_owner_number) },
      audit: auditOfDay(day) }); // v79: who already sent the day's Audit harian (the manager or the accountant), when
  }

  // v79 (owner 2026-11-08: «اجعل المدير ووحيه هو من يرسل هذه الورقة الأخيرة. كل يوم إذا تم إرسالها من واحد فيهما لا يرسلها الثاني»): the
  // day's Audit harian is sent by the manager or the accountant. The first who sends it is kept for that day (setting audit_sent:
  // { 'YYYY-MM-DD': { by, role, at } }, the last 40 days): the other sees "sudah dikirim oleh …", gets no reminder in the app nor on
  // WhatsApp at the evening hour (src/audit.js), and is asked before sending it a second time.
  case 'audit_mark': {
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    const day = isDate(data.date) ? data.date : jkDate();
    const r0 = settingRows.find(function (x) { return x.skey === 'audit_sent'; });
    const log = auditLog();
    if (log[day]) return done({ ok: true, audit: Object.assign({ date: day }, log[day]), already: true });
    if (data.peek === true) return done({ ok: true, audit: null, already: false }); // the app's evening check: is it still to send?
    log[day] = { by: me.name, role: role, at: new Date().toISOString() };
    const keep = {};
    Object.keys(log).sort().slice(-40).forEach(function (k) { keep[k] = log[k]; });
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'audit_sent', svalue: JSON.stringify(keep) });
    logAct('audit_harian', 'Audit harian ' + day + ' dikirim oleh ' + me.name, day, 0, 'info');
    return done({ ok: true, audit: Object.assign({ date: day }, log[day]), already: false });
  }

  case 'party_ledger': {
    const pt = data.party_type === 'supplier' ? 'supplier' : 'customer';
    if (pt === 'supplier' && !canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    let key, balance;
    if (pt === 'customer') {
      const c = customerById[String(data.customer_id)];
      if (!c) return fail('NOT_FOUND', 'Pelanggan tidak ditemukan');
      key = c.id;
      balance = money(c.debt_balance);
    } else {
      key = str(data.supplier);
      if (!key) return fail('INVALID', 'Nama pemasok wajib');
    }
    const docs = partyDocs(pt, key, '');
    const pays = partyPayments.filter(function (p) { return pt === 'customer' ? (Number(p.customer_id) === Number(key) && payDir(p) === 'in') : (str(p.supplier) === key && payDir(p) === 'out'); })
      .map(payOut).sort(function (a1, b1) { return String(b1.pay_date + b1.pay_time).localeCompare(String(a1.pay_date + a1.pay_time)); });
    const list = Object.keys(docs).map(function (k) { return docs[k]; }).sort(function (a1, b1) { return String(a1.date).localeCompare(String(b1.date)); });
    if (pt === 'supplier') balance = list.reduce(function (a1, d) { return a1 + d.total; }, 0) - pays.reduce(function (a1, p) { return a1 + money(p.amount); }, 0);
    // Money paid without choosing an invoice is applied to the oldest open ones first (auto), so old invoices do not look unpaid.
    let free = partyPayments.filter(function (p) { return pt === 'customer' ? (Number(p.customer_id) === Number(key) && payDir(p) === 'in') : (str(p.supplier) === key && payDir(p) === 'out'); }).reduce(function (a1, p) {
      const alloc = payAlloc(p).reduce(function (a2, x) { return a2 + money(x.amount); }, 0);
      return a1 + Math.max(0, money(p.amount) - alloc);
    }, 0);
    list.forEach(function (d) {
      const take = Math.min(free, Math.max(0, d.total - d.paid));
      d.auto = take; free -= take;
      d.remaining = Math.max(0, d.total - d.paid - take);
    });
    return done({ ok: true, party_type: pt, docs: list, payments: pays, balance: balance, unapplied: free });
  }

  case 'save_purchase': {
    const items = Array.isArray(data.items) ? data.items.slice(0, 200) : [];
    if (!items.length) return fail('INVALID', 'Tidak ada barang');
    if (str(data.supplier) && !safeName(data.supplier, 80)) return fail('INVALID', 'Nama pemasok hanya boleh huruf dan angka');
    // Who brought the goods: public transport (+ its number), a friend (name), the supplier's driver or our staff.
    const carrier = readCarrier(data.carrier, readSettings().require_carrier !== false);
    if (carrier.error) return fail('CARRIER_REQUIRED', carrier.error);
    // v68: cash paid from the cashier's drawer at delivery (checked before anything is saved; written below with the note)
    const drawerPay = data.drawer_pay && typeof data.drawer_pay === 'object' ? drawerPayIn(data.drawer_pay) : null;
    if (drawerPay && drawerPay.error) return fail(drawerPay.error, drawerPay.message);
    const date = isDate(data.purchase_date) ? data.purchase_date : jkDate(); // (Jakarta's day, like every other default — not UTC's)
    const photoId = str(data.photo_id);
    if (photoId) {
      const ph = rows('Get Photo').find(function (x) { return x.photo_id === photoId; });
      if (!ph || ph.kind !== 'masuk') return fail('INVALID', 'Foto barang masuk tidak ditemukan');
    } else if (readSettings().require_purchase_photo !== false) {
      return fail('PHOTO_REQUIRED', 'Barang masuk wajib foto nota / barang');
    }
    // Check what was typed against the photographed supplier note before anything is saved.
    const photoRow = photoId ? rows('Get Photo').find(function (x) { return x.photo_id === photoId; }) : null;
    const typed = items.map(function (it) { const p0 = productById[String(it.product_id)]; return { name: p0 ? str(p0.name) : str(it.product_id), qty: Math.round(num(it.qty) * 1000) / 1000, photo_index: it.photo_index }; });
    const match = photoRow ? matchNote(typed, photoRow) : { status: 'tanpa_foto', diffs: [], notes: '' };
    const reason = str(data.mismatch_reason).slice(0, 300);
    if (match.status === 'tidak_cocok' && !reason) {
      Object.keys(ops).forEach(function (k) { ops[k] = []; });
      return done({ ok: false, error: 'MISMATCH', message: 'Jumlah tidak sama dengan nota: ' + diffText(match.diffs), match: match });
    }
    const purchaseNo = 'PB' + date.replace(/-/g, '').slice(2) + '-' + rand(4);
    const matchNotes = (match.diffs.length ? diffText(match.diffs) : '') + (reason ? ' | alasan: ' + reason : '');
    const state = {};
    const prevStockById = {};
    const today = jkDate();
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const p = state[String(it.product_id)] || (productById[String(it.product_id)] ? Object.assign({}, productById[String(it.product_id)]) : null);
      if (!p) return fail('NOT_FOUND', 'Produk tidak ditemukan: ' + it.product_id);
      const qty = Math.round(num(it.qty) * 1000) / 1000;
      if (!(qty > 0)) return fail('INVALID', 'Jumlah tidak valid: ' + p.name);
      // Every goods-in line carries a shelf life (v21): a real date, or "no expiry" for items like cups / honey.
      const expNone = it.exp_none === true;
      const expDate = isDate(it.exp_date) ? it.exp_date : '';
      if (!expNone && !expDate) return fail('INVALID', 'Tanggal kedaluwarsa wajib untuk ' + str(p.name) + ' (isi tanggal atau tandai "tak ada")');
      const cost = money(it.cost_price);
      const oldStock = Math.max(0, num(p.stock));
      if (prevStockById[String(p.id)] === undefined) prevStockById[String(p.id)] = oldStock;
      // v81 (staff 2026-12-08: «after inputting incoming goods, the purchase price does not appear»): a line without a price (0 = not on
      // the note / not typed) keeps the product's cost — it no longer drags the average towards 0; a product without a cost takes this one.
      const oldCost = money(p.cost_price);
      const newCost = !(cost > 0) ? oldCost : !(oldCost > 0) || !(oldStock + qty > 0) ? cost : Math.round((oldStock * oldCost + qty * cost) / (oldStock + qty));
      p.stock = Math.round((num(p.stock) + qty) * 1000) / 1000;
      p.cost_price = newCost;
      // Keep the product's shown expiry at the soonest upcoming batch (conservative for the red warning); a fresh
      // (empty / expired) stock is replaced by this batch's date. "No expiry" marks the product so it never goes red.
      if (expNone) { p.exp_none = true; p.exp_date = ''; }
      else {
        p.exp_none = false;
        const cur = isDate(p.exp_date) ? p.exp_date : '';
        if (!cur || prevStockById[String(p.id)] <= 0 || cur < today) p.exp_date = expDate;
        else p.exp_date = expDate < cur ? expDate : cur;
      }
      state[String(p.id)] = p;
      ops.purchases.push(forWrite({
        purchase_date: date, supplier: str(data.supplier), product_id: p.id, name: str(p.name), qty: qty,
        cost_price: cost, total: Math.round(qty * cost), note: str(data.note), user: me.name, photo_id: photoId,
        exp_date: expDate, purchase_no: purchaseNo, match_status: match.status, match_notes: matchNotes.slice(0, 500),
        carrier_type: carrier.type, carrier_name: carrier.name, carrier_vehicle: carrier.vehicle, carrier_phone: carrier.phone
      }, -1));
    }
    const stockOut = [];
    Object.keys(state).forEach(function (pid) {
      const p = state[pid];
      ops.products.push(forWrite(p, p.id));
      const o = { product_id: p.id, stock: p.stock, exp_date: p.exp_date || '', exp_none: p.exp_none === true };
      if (costOk()) o.cost_price = p.cost_price;
      stockOut.push(o);
    });
    costWhy = { ref: purchaseNo, note: str(data.supplier) }; // v86
    const sumTotal = ops.purchases.reduce(function (a1, r) { return a1 + money(r.total); }, 0);
    logAct('masuk', 'Barang masuk ' + purchaseNo + (str(data.supplier) ? ' dari ' + str(data.supplier) : '') + ': ' + items.length + ' baris, Rp ' + sumTotal + ' — nota: ' + match.status + (matchNotes ? ' (' + matchNotes + ')' : '') + (carrier.type ? ' — dibawa ' + ({ umum: 'kendaraan umum', teman: 'teman', pemasok: 'sopir pemasok', karyawan: 'karyawan' })[carrier.type] + (carrier.name ? ' ' + carrier.name : '') + (carrier.vehicle ? ' ' + carrier.vehicle : '') : ''), purchaseNo, sumTotal, match.status === 'cocok' ? 'info' : 'warn');
    const outResp = { ok: true, stock: stockOut, purchase_no: purchaseNo, match: match };
    if (drawerPay) { const dpr = drawerPayApply(drawerPay, purchaseNo); if (dpr.error) return fail(dpr.error, dpr.message); outResp.drawer_pay = dpr; } // v68
    // v29 (owner 2026-10-10): when the receiver's counted quantities differ from the photographed invoice,
    // the stock is still recorded at the counted quantity (the goods are physically here), AND a goods-in
    // mismatch review is raised to the manager OR accountant (mgr_akuntan). The owner is notified.
    if (match.status === 'tidak_cocok' && !isApprover) {
      const ap = newApproval({ kind: 'purchase_mismatch', approver_role: 'mgr_akuntan', ref: purchaseNo, total: 0,
        summary: ('Selisih penerimaan ' + purchaseNo + (str(data.supplier) ? ' (' + str(data.supplier) + ')' : '') + ': ' + diffText(match.diffs) + (reason ? ' | alasan: ' + reason : '')).slice(0, 1500),
        note: reason, payload: JSON.stringify({ purchase_no: purchaseNo, supplier: str(data.supplier), photo_id: photoId, diffs: match.diffs.slice(0, 50), reason: reason, received_by: me.name }) });
      ops.approvals.push(forWrite(ap, -1));
      notify(['owner', 'manager'], 'Selisih penerimaan barang ' + purchaseNo + ' oleh ' + me.name + ': ' + diffText(match.diffs).slice(0, 250), 'warn');
      outResp.mismatch_request_id = ap.request_id;
      outResp.approval = approvalOut(ap);
    }
    return done(outResp);
  }

  case 'request_purchase_fix': {
    // A saved goods-in can only be corrected with the manager's (or owner's) approval; the owner sees it in the log.
    const no = str(data.purchase_no);
    if (!no) return fail('INVALID', 'purchase_no wajib');
    const reason = str(data.reason).slice(0, 300);
    if (!reason) return fail('INVALID', 'Alasan koreksi wajib diisi');
    const pf = purchaseFixChanges(no, data.lines);
    if (!pf.found) return fail('NOT_FOUND', 'Barang masuk tidak ditemukan');
    if (!pf.changes.length) return fail('INVALID', 'Tidak ada perubahan');
    const summary = fixSummary(no, pf.changes);
    // Owner monitoring: only the owner applies a goods-in correction directly.
    // The manager REQUESTS it (owner approves); the cashier requests it (manager approves).
    if (role === 'owner') {
      const stock = applyPurchaseFix(no, pf.changes, reason, me.name);
      logAct('koreksi_masuk', summary + ' | ' + reason, no, pf.changes.reduce(function (a1, c) { return a1 + c.d_total; }, 0), 'warn');
      purchaseFixChange(no, pf.changes, reason, me.name, '', ''); // v37 audit record (the owner's own change)
      return done({ ok: true, applied: true, changes: pf.changes, stock: stock });
    }
    const need = role === 'manager' ? 'owner' : 'manager';
    const a = newApproval({ kind: 'purchase_fix', approver_role: need, ref: no, note: reason, summary: summary.slice(0, 1500),
      total: pf.changes.reduce(function (a1, c) { return a1 + c.to_total; }, 0),
      payload: JSON.stringify({ purchase_no: no, lines: data.lines, reason: reason, changes: pf.changes }) });
    ops.approvals.push(forWrite(a, -1));
    logAct('minta_koreksi', 'Minta ' + summary + ' | ' + reason, no, 0, 'warn');
    return done({ ok: true, applied: false, request_id: a.request_id, approval: approvalOut(a), approver_role: need, changes: isApprover ? pf.changes : pf.changes.map(qtyOnly) });
  }

  // v37: the "Perubahan faktur" audit list — every change to a saved invoice in a period (owner, manager, accountant;
  // goods-in purchase prices only for whoever may see costs).
  case 'list_invoice_changes': {
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    if (!isDate(data.from) || !isDate(data.to) || data.from > data.to) return fail('INVALID', 'Rentang tanggal tidak valid');
    return done({ ok: true, changes: rows('Get Invoice Changes').filter(function (a) { return a.kind === 'ubah_faktur' && str(a.act_date) >= data.from && str(a.act_date) <= data.to; })
      .map(changeOut).sort(function (a1, b1) { return String(b1.at).localeCompare(String(a1.at)); }) });
  }

  // v37: how often a FULL stock count is due (owner or manager, 7–180 days; default 60 = every two months).
  case 'set_opname_every': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const dd = Math.round(num(data.days));
    if (!(dd >= 7 && dd <= 180) || String(data.days).trim() === '') return fail('INVALID', 'Stok opname setiap 7–180 hari');
    const r0 = settingRows.find(function (x) { return x.skey === 'opname_every_days'; });
    const before = opnameEvery();
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'opname_every_days', svalue: JSON.stringify(dd) });
    settingRows.forEach(function (x) { if (x.skey === 'opname_every_days') x.svalue = JSON.stringify(dd); });
    if (!r0) settingRows.push({ id: -1, skey: 'opname_every_days', svalue: JSON.stringify(dd) });
    if (before !== dd) {
      logAct('pengaturan', 'Stok opname penuh setiap ' + before + ' → ' + dd + ' hari (' + me.name + ')', '', 0, 'info');
      if (role !== 'owner') notify(['owner'], 'Jadwal stok opname diubah oleh ' + me.name + ': setiap ' + before + ' → ' + dd + ' hari', 'info');
    }
    return done({ ok: true, opname_every_days: dd, opname: opnameStatus() });
  }

  case 'list_activity': {
    return done({ ok: true, activity: rows('Get Range Activity').map(clean).sort(function (a1, b1) { return String(b1.at).localeCompare(String(a1.at)); }) });
  }

  case 'profit_loss': {
    // v36 (owner 2026-10-11: "الكشف الشهري يكتب الربح والخسارة"): the profit & loss of a period (the monthly statement) from data the
    // server already keeps. Owner only (it needs purchase costs). Lines: sales (after discounts, without voids) − cost of goods = gross
    // profit; − expenses; customer returns (money back − goods back on the shelf at cost); stock count / adjustment differences at cost;
    // undercharges the owner decided to collect (not in the sale totals). Price corrections are shown on their own: an overcharge was
    // already taken off the sale totals (so it is already inside sales), an undercharge written off never was.
    if (!isDate(data.from) || !isDate(data.to) || data.from > data.to) return fail('INVALID', 'Rentang tanggal tidak valid');
    const pfrom = data.from, pto = data.to;
    const inP = function (d) { d = str(d); return d >= pfrom && d <= pto; };
    const sumP = function (arr, f) { return arr.reduce(function (a1, x) { return a1 + f(x); }, 0); };
    const wibDay = function (iso) { return iso ? new Date(Date.parse(iso) + 7 * 3600000).toISOString().slice(0, 10) : ''; };
    const pSales = rows('Get Range Sales').filter(function (x) { return inP(x.sale_date); });
    const okS = pSales.filter(function (x) { return x.status !== 'void'; }), voidS = pSales.filter(function (x) { return x.status === 'void'; });
    const salesTotal = sumP(okS, function (x) { return money(x.total); }), gross = sumP(okS, function (x) { return money(x.profit); });
    const pExp = rows('Get Range Expenses').filter(function (e) { return inP(e.expense_date); });
    const byCat = {};
    pExp.forEach(function (e) { const k = str(e.category) || 'lain'; byCat[k] = (byCat[k] || 0) + money(e.amount); });
    // stock counted / adjusted by hand: the difference at purchase cost (negative = goods lost)
    const adj = rows('Get Range Purchases').filter(function (x) { return inP(x.purchase_date) && ['STOK OPNAME', 'PENYESUAIAN STOK'].indexOf(str(x.supplier)) >= 0; });
    const stockDiff = sumP(adj, function (x) { return Math.round(num(x.qty) * money(x.cost_price)); });
    // customer returns approved in the period: money back, and goods in good condition back on the shelf (valued at today's cost)
    const custRet = rows('Get Range Returns').filter(function (x) { return x.status === 'approved' && x.kind !== 'pemasok' && inP(x.return_date); });
    let restock = 0;
    custRet.forEach(function (x) {
      let lines = []; try { lines = typeof x.lines === 'string' ? JSON.parse(x.lines || '[]') : (x.lines || []); } catch (e) { lines = []; }
      (Array.isArray(lines) ? lines : []).forEach(function (l) { if (l && l.condition !== 'rusak') { const p = productById[String(l.product_id)]; restock += Math.round(num(l.qty) * money(p ? p.cost_price : 0)); } });
    });
    const retRefund = sumP(custRet, function (x) { return money(x.refund); });
    // price corrections decided in the period (kind 'koreksi'), refunds paid, undercharges collected / written off
    const corr = approvalRows.filter(function (a) { return a.kind === 'koreksi' && inP(wibDay(a.decided_at || a.created_at)); });
    let over = 0, under = 0;
    corr.forEach(function (a) { let pl = {}; try { pl = JSON.parse(a.payload || '{}'); } catch (e) { pl = {}; } const u = money(pl.under_total); under += u; over += money(a.total) - u; });
    const decidedIn = function (kind, status) { return approvalRows.filter(function (a) { return a.kind === kind && a.status === status && inP(wibDay(a.decided_at)); }); };
    const collected = sumP(decidedIn('konsultasi', 'approved'), function (a) { return money(a.total); });
    const writeoff = sumP(decidedIn('konsultasi', 'rejected'), function (a) { return money(a.total); });
    const refundPaid = sumP(decidedIn('refund', 'approved'), function (a) { return money(a.total); });
    const expTotal = sumP(pExp, function (e) { return money(e.amount); });
    const retNet = restock - retRefund;
    const pl = {
      from: pfrom, to: pto,
      sales: { count: okS.length, total: salesTotal, discount: sumP(okS, function (x) { return money(x.discount); }) },
      voids: { count: voidS.length, total: sumP(voidS, function (x) { return money(x.total); }) },
      cogs: salesTotal - gross, gross_profit: gross,
      expenses: { count: pExp.length, total: expTotal, by_category: byCat },
      returns: { count: custRet.length, refund: retRefund, restock: restock, net: retNet },
      stock_diff: { count: adj.length, value: stockDiff },
      corrections: { count: corr.length, net: over + under, overcharge: over, undercharge: under, refund_paid: refundPaid, collected: collected, writeoff: writeoff }
    };
    pl.net_profit = gross - expTotal + retNet + stockDiff + collected;
    return done({ ok: true, pl: pl });
  }

  // v67 (owner 2026-10-20, majoo screenshots: «اضف هذه المميزات»): the "Keuangan" screen in ONE call, read with aggregate SQL only
  // (worker/src/db.js financeSpecs: SUM … GROUP BY over indexed date ranges — never every row):
  //  - Kas laci: the cash expected now in each open drawer (opening + cash sales + cash payments + cash in − cash out, as close_shift);
  //  - each store account (settings.bank_accounts): the opening balance the owner set (acct_opening) + money in − money out ON THAT
  //    ACCOUNT since its date; for the chosen period its money in / out, and the money tied to NO account ("Tanpa akun"). On an
  //    account: the transfer part of a sale filed under it, customer payments / payments out by transfer or QRIS filed under it
  //    (supplier payments, customer refunds, transfers out). With no account: a sale's transfer part not filed, every QRIS and card
  //    (EDC) part (a sale never names their account), cash sold with no drawer open, transfers / QRIS payments not filed, supplier
  //    payments in cash not from a drawer, expenses not paid from the drawer. Cash through a drawer is in Kas laci;
  //  - Neraca: what customers owe, the stock at cost (only for whoever may see costs), what we owe each supplier or paid ahead
  //    (goods-in − returns − payments, as party_ledger; the internal stock rows excluded);
  //  - the period's profit & loss lines get_sales does not carry: customer returns (money back, goods back on the shelf at today's
  //    cost) and undercharges collected (as profit_loss).
  // Owner and accountant; the manager when the owner lets her see costs (akuntan_sees_cost).
  case 'stock_report': {
    // v86 (owner 2026-12-30: «a complete Inventory Management and Reporting System, similar to the inventory report shown in the attached
    // Majoo screenshot»): per product the opening stock, goods in, sold, the other movements (counts and corrections, repacks,
    // returns) and the balance of a period — summed in SQL (worker/src/db.js stockSpecs), put together by KStock. The costs ride
    // along only for whoever sees costs. Read only.
    if (!canAudit) return fail('FORBIDDEN', 'Hanya pemilik, manajer atau akuntan');
    const T = jkDate(), sf = str(data.from), st = str(data.to);
    if (!isDate(sf) || !isDate(st) || sf > st) return fail('INVALID', 'Rentang tanggal tidak valid');
    if (st > T) return fail('INVALID', 'Tanggal akhir tidak boleh setelah hari ini');
    const wibDay = function (v) { const s1 = str(v); if (s1.length <= 10) return s1; const t1 = Date.parse(s1); return isFinite(t1) ? new Date(t1 + 7 * 3600000).toISOString().slice(0, 10) : s1.slice(0, 10); };
    const back = [];
    rows('Get Stk Returns').forEach(function (x) {
      let ls = []; try { ls = typeof x.lines === 'string' ? JSON.parse(x.lines || '[]') : (x.lines || []); } catch (e) { ls = []; }
      (Array.isArray(ls) ? ls : []).forEach(function (l) { if (l && l.condition !== 'rusak') back.push({ product_id: l.product_id, aft: str(x.return_date) > st ? 1 : 0, q: num(l.qty) }); });
    });
    const M = KStock.compute(products, { pur: rows('Get Stk Purchases'), items: rows('Get Stk Items'), rets: back,
      voids: rows('Get Stk Voids').map(function (x) { return { product_id: x.product_id, q: num(x.q), sd: str(x.sd), vd: wibDay(x.vat) }; }) }, sf, st);
    const see = costOk();
    return done({ ok: true, from: sf, to: st, at: new Date().toISOString(), see_cost: see, rows: products.map(function (p) {
      const o = Object.assign({ id: p.id }, M[String(p.id)]);
      ['adj', 'kemas', 'retur'].forEach(function (k) { if (!o[k]) delete o[k]; });
      if (see) o.cost = money(p.cost_price);
      return o;
    }) });
  }

  case 'cost_history': {
    // v86: the cost changes of one product, or every one between two days (≤ 400), newest first — for whoever sees costs
    if (!canAudit || !costOk()) return fail('FORBIDDEN', 'Harga modal hanya untuk pemilik dan yang diizinkan pemilik');
    if (!(num(data.product_id) > 0) && (!isDate(data.from) || !isDate(data.to) || data.from > data.to)) return fail('INVALID', 'Rentang tanggal tidak valid');
    return done({ ok: true, changes: rows('Get Cost Log').map(function (x) {
      return { id: x.id, at: str(x.at), date: str(x.log_date), product_id: x.product_id, name: str(x.name), from: money(x.from_cost), to: money(x.to_cost), stock: x.stock === null || x.stock === undefined ? null : num(x.stock),
        source: str(x.source), ref: str(x.ref), note: str(x.note), user: str(x.user) };
    }) });
  }

  case 'finance_position': {
    if (!(role === 'owner' || role === 'akuntan' || (role === 'manager' && costOk()))) return fail('FORBIDDEN', 'Hanya pemilik, akuntan, atau manajer yang boleh melihat modal');
    const ff = str(data.from), ft = str(data.to);
    if (!isDate(ff) || !isDate(ft) || ff > ft) return fail('INVALID', 'Rentang tanggal tidak valid');
    const seeCost = costOk(), accs = bankAccounts(), known = {}, period = {}, since = {};
    const zero = function () { return { in: 0, out: 0, n: 0 }; };
    accs.forEach(function (a) { known[str(a.id)] = true; period[str(a.id)] = zero(); since[str(a.id)] = zero(); });
    const accOf = function (id) { id = str(id); return known[id] ? id : ''; };
    const opening = (function () { const v = readSettings().acct_opening; return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })();
    const none = { tf_sales: 0, qris_sales: 0, card_sales: 0, cash_nodrawer: 0, bank_in: 0, bank_out: 0, sup_cash: 0, exp_other: 0 };
    rows('Get Fin Sales').forEach(function (r) { // one method a sale (a hutang down payment is cash, as saleParts)
      const amt = money(r.amt), acc = accOf(r.acc);
      if (r.m === 'transfer') { if (acc) { period[acc].in += amt; period[acc].n += num(r.n); } else none.tf_sales += amt; }
      else if (r.m === 'qris') none.qris_sales += amt;
      else if (r.m === 'kartu') none.card_sales += amt;
      else if (!num(r.drawer)) none.cash_nodrawer += amt;
    });
    rows('Get Fin Split Sales').forEach(function (x) { // a split sale (campur) part by part; its account is its transfer part's
      const sp = saleParts(x), acc = accOf(x.account_id);
      if (sp.transfer) { if (acc) { period[acc].in += sp.transfer; period[acc].n++; } else none.tf_sales += sp.transfer; }
      none.qris_sales += sp.qris; none.card_sales += sp.kartu;
      if (!str(x.shift_id)) none.cash_nodrawer += sp.tunai;
    });
    rows('Get Fin Pays').forEach(function (r) {
      const amt = money(r.amt), acc = accOf(r.acc), out = r.dir === 'out';
      if (r.m === 'transfer' || r.m === 'qris') { if (acc) { period[acc][out ? 'out' : 'in'] += amt; period[acc].n += num(r.n); } else none[out ? 'bank_out' : 'bank_in'] += amt; }
      else if (out && r.pt === 'supplier' && !num(r.kas)) none.sup_cash += amt;
    });
    rows('Get Fin Expenses').forEach(function (r) { if (str(r.pf) !== 'kas') none.exp_other += money(r.amt); });
    rows('Get Fin Acct Sales').forEach(function (r) { const acc = accOf(r.acc); if (acc) { since[acc].in += money(r.amt); since[acc].n += num(r.n); } });
    rows('Get Fin Acct Split Sales').forEach(function (x) { const acc = accOf(x.account_id), tr = saleParts(x).transfer; if (acc && tr) { since[acc].in += tr; since[acc].n++; } });
    rows('Get Fin Acct Pays').forEach(function (r) { const acc = accOf(r.acc); if (acc) { since[acc][r.dir === 'out' ? 'out' : 'in'] += money(r.amt); since[acc].n += num(r.n); } });
    const accounts = accs.map(function (a) {
      const id = str(a.id), op = opening[id] && typeof opening[id] === 'object' && isDate(str(opening[id].date)) ? opening[id] : null;
      const o = { id: id, bank: str(a.bank), account_no: str(a.account_no), holder: str(a.holder), active: a.active !== false, period: period[id], opening: null };
      if (op) { o.opening = { date: str(op.date), amount: money(op.amount), by: str(op.by), at: str(op.at) }; o.since = since[id]; o.balance = o.opening.amount + since[id].in - since[id].out; }
      return o;
    });
    const drawers = openShifts.map(function (x) {
      return { shift_id: str(x.shift_id), cashier: str(x.cashier), shift_date: str(x.shift_date), opened_at: str(x.opened_at), opening_cash: money(x.opening_cash), cash_sales: money(x.cash_sales),
        cash_payments: money(x.cash_payments), cash_in: money(x.cash_in), cash_out: money(x.cash_out), expected: money(x.opening_cash) + money(x.cash_sales) + money(x.cash_payments) + money(x.cash_in) - money(x.cash_out) };
    });
    const owing = customers.filter(function (c) { return money(c.debt_balance) > 0; }).map(function (c) { return { id: c.id, name: str(c.name), debt: money(c.debt_balance) }; }).sort(function (a1, b1) { return b1.debt - a1.debt; });
    let stock = null;
    if (seeCost) {
      const cat = {};
      stock = { value: 0, items: 0, materials: 0, materials_n: 0 };
      products.filter(function (p) { return p.active !== false; }).forEach(function (p) {
        const v = Math.round(Math.max(0, num(p.stock)) * money(p.cost_price)), k = str(p.category) || '—'; // v86: rounded per product, as Laporan inventaris and Excel show it
        stock.value += v; stock.items++; cat[k] = (cat[k] || 0) + v;
        if (isMaterial(p)) { stock.materials += v; stock.materials_n++; }
      });
      stock.value = Math.round(stock.value); stock.materials = Math.round(stock.materials);
      stock.by_cat = Object.keys(cat).map(function (k) { return { category: k, value: Math.round(cat[k]) }; }).sort(function (a1, b1) { return b1.value - a1.value; }).slice(0, 30);
    }
    const sup = {}, supOf = function (k) { return sup[k] || (sup[k] = { supplier: k, notes: 0, bought: 0, paid: 0, last: '' }); };
    rows('Get Fin Supplier Notes').forEach(function (r) {
      const k = str(r.supplier); if (INTERNAL_SUPPLIERS.indexOf(k.toUpperCase()) >= 0) return;
      const s = supOf(k); s.bought += money(r.amt); s.notes += num(r.n); if (str(r.last) > s.last) s.last = str(r.last);
    });
    rows('Get Fin Supplier Pays').forEach(function (r) { const k = str(r.supplier); if (k) supOf(k).paid += money(r.amt); });
    const nameless = sup[''] || null; delete sup[''];
    const sups = Object.keys(sup).map(function (k) { const s = sup[k]; s.balance = s.bought - s.paid; return s; });
    const owed = sups.filter(function (s) { return s.balance > 0; }).sort(function (a1, b1) { return b1.balance - a1.balance; });
    const ahead = sups.filter(function (s) { return s.balance < 0; }).sort(function (a1, b1) { return a1.balance - b1.balance; });
    const rets = rows('Get Fin Returns').filter(function (x) { return x.status === 'approved' && x.kind !== 'pemasok' && str(x.return_date) >= ff && str(x.return_date) <= ft; }).map(function (x) {
      let lines = []; try { lines = typeof x.lines === 'string' ? JSON.parse(x.lines || '[]') : (x.lines || []); } catch (e) { lines = []; }
      let back = 0;
      (Array.isArray(lines) ? lines : []).forEach(function (l) { if (l && l.condition !== 'rusak') { const p = productById[String(l.product_id)]; back += Math.round(num(l.qty) * money(p ? p.cost_price : 0)); } });
      const o = { date: str(x.return_date), refund: money(x.refund) };
      if (seeCost) o.restock = back;
      return o;
    });
    const col = rows('Get Fin Collected')[0] || {};
    const sumOf = function (arr, f) { return arr.reduce(function (a1, x) { return a1 + f(x); }, 0); };
    return done({
      ok: true, as_of: jkDate(), from: ff, to: ft, see_cost: seeCost,
      drawers: drawers, accounts: accounts, none: none,
      receivables: { total: sumOf(customers, function (c) { return money(c.debt_balance); }), count: owing.length, top: owing.slice(0, 30) },
      stock: stock,
      suppliers: { payable: sumOf(owed, function (s) { return s.balance; }), prepaid: -sumOf(ahead, function (s) { return s.balance; }), owed_n: owed.length, ahead_n: ahead.length,
        owed: owed.slice(0, 50), ahead: ahead.slice(0, 50), nameless: nameless ? { bought: nameless.bought, paid: nameless.paid, notes: nameless.notes } : null },
      pl_extra: { returns: Object.assign({ count: rets.length, refund: sumOf(rets, function (x) { return x.refund; }), list: rets }, seeCost ? { restock: sumOf(rets, function (x) { return x.restock; }) } : {}),
        collected: { count: num(col.n), total: money(col.amt) } }
    });
  }

  // v67: the owner sets an account's opening balance ("saldo awal", e.g. read from his bank app) — the balance at the START of that
  // date; the Keuangan screen adds what came in and went out on that account from then on. Kept in pos_settings 'acct_opening'
  // ({account_id: {date, amount, by, at}}); never sent with the settings (finance_position only). The accountant is told.
  case 'set_account_opening': {
    if (role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik');
    const accId = str(data.account_id), acc = bankAccounts().find(function (x) { return str(x.id) === accId; });
    if (!acc) return fail('INVALID', 'Rekening toko tidak dikenal');
    const cur0 = readSettings().acct_opening, cur = cur0 && typeof cur0 === 'object' && !Array.isArray(cur0) ? Object.assign({}, cur0) : {};
    const before = cur[accId] && typeof cur[accId] === 'object' ? cur[accId] : null, label = str(acc.bank) + ' ' + str(acc.account_no);
    let txt;
    if (data.clear === true) {
      if (!before) return done({ ok: true, unchanged: true, account_id: accId, opening: null });
      delete cur[accId];
      txt = 'Saldo awal ' + label + ' dihapus (sebelumnya ' + rpTxt(before.amount) + ' per ' + str(before.date) + ') — oleh pemilik ' + me.name;
    } else {
      const date = str(data.date), amt = Number(data.amount);
      if (!isDate(date) || date > jkDate() || date < '2000-01-01') return fail('INVALID', 'Tanggal saldo awal: paling lambat hari ini');
      if (data.amount === null || data.amount === undefined || String(data.amount).trim() === '' || !isFinite(amt) || amt < 0 || amt > 1e13) return fail('INVALID', 'Saldo awal tidak valid (0 atau lebih)');
      if (before && str(before.date) === date && money(before.amount) === Math.round(amt)) return done({ ok: true, unchanged: true, account_id: accId, opening: before });
      cur[accId] = { date: date, amount: Math.round(amt), by: me.name, at: new Date().toISOString() };
      txt = 'Saldo awal ' + label + ': ' + rpTxt(amt) + ' per awal ' + date + (before ? ' (sebelumnya ' + rpTxt(before.amount) + ' per ' + str(before.date) + ')' : '') + ' — oleh pemilik ' + me.name;
    }
    const r0 = settingRows.find(function (x) { return x.skey === 'acct_opening'; });
    ops.settings.push({ _id: r0 ? r0.id : -1, skey: 'acct_opening', svalue: JSON.stringify(cur) });
    logAct('atur_bank', txt, accId, data.clear === true ? 0 : Math.round(Number(data.amount)), 'info');
    notify(['akuntan'], txt, 'info');
    return done({ ok: true, account_id: accId, opening: cur[accId] || null });
  }

  // v72 (the manager 2026-10-22: "History of barang masuk only 30 days. We cannot search history barang masuk by supplier name or by
  // range date, for example from 12 agustus 2025 - 12 oktober 2025"): the goods-in notes of ANY period (up to 400 days a request), by
  // supplier / note number — and only pos_purchases is read (a light action: no products, no sales). A cashier: the last 62 days.
  case 'list_purchases': {
    if (!isDate(data.from) || !isDate(data.to) || data.from > data.to) return fail('INVALID', 'Rentang tanggal tidak valid');
    if ((Date.parse(data.to) - Date.parse(data.from)) / 86400000 > 400) return fail('INVALID', 'Rentang paling lama 400 hari — pilih periode yang lebih pendek');
    if (['owner', 'manager', 'akuntan', 'kasir'].indexOf(role) < 0) return fail('FORBIDDEN', 'Tidak diizinkan');
    const q = str(data.supplier).toLowerCase().slice(0, 80);
    const minDay = role === 'kasir' ? new Date(Date.now() + 7 * 3600000 - 62 * 86400000).toISOString().slice(0, 10) : '';
    return done({ ok: true, from: data.from, to: data.to, supplier: q, purchases: rows('Get Range Purchases')
      .filter(function (r) { return (!minDay || str(r.purchase_date) >= minDay) && (!q || str(r.supplier).toLowerCase().indexOf(q) >= 0 || str(r.purchase_no).toLowerCase().indexOf(q) >= 0); })
      .map(rangePurchaseOut) });
  }

  case 'get_sales': {
    if (!isDate(data.from) || !isDate(data.to)) return fail('INVALID', 'Rentang tanggal tidak valid');
    // v71 security: a cashier reads only what Khair Kasir shows — the last 62 days of sales / their lines / goods-in, and their own
    // drawer through shiftOut (the open drawer's expected cash stays hidden: the closing count is blind). Other people's payments,
    // supplier payouts, expenses (salaries …) and other cashiers' drawers are for the owner, the manager and the accountant.
    // v72 (owner 2026-10-22: «في تطبيق الكاشير لا توجد سجل اليومي للعمليات المالية المنجزة»): + the payments and the expenses the
    // cashier HIMSELF recorded (his "Catatan hari ini").
    if (role === 'kasir') {
      const minDay = new Date(Date.now() + 7 * 3600000 - 62 * 86400000).toISOString().slice(0, 10);
      const ks = rows('Get Range Sales').filter(function (r) { return str(r.sale_date) >= minDay; }).map(function (r) { return strip(r, role); });
      const inv = {}; ks.forEach(function (x) { inv[x.invoice_no] = 1; });
      return done({
        ok: true, sales: ks,
        items: rows('Get Range Items').filter(function (r) { return inv[r.invoice_no]; }).map(function (r) { return strip(r, role); }),
        payments: rows('Get Range Payments').filter(function (r) { return str(r.pay_date) >= minDay && str(r.cashier).toLowerCase() === me.name.toLowerCase(); }).map(clean),
        expenses: rows('Get Range Expenses').filter(function (r) { return str(r.expense_date) >= minDay && str(r.user).toLowerCase() === me.name.toLowerCase(); }).map(clean),
        repacks: [],
        purchases: rows('Get Range Purchases').filter(function (r) { return str(r.purchase_date) >= minDay; }).map(rangePurchaseOut),
        shifts: rows('Get Range Shifts').filter(function (r) { return str(r.cashier).toLowerCase() === me.name.toLowerCase(); }).map(shiftOut)
      });
    }
    return done({
      ok: true,
      sales: rows('Get Range Sales').map(function (r) { return strip(r, role); }),
      items: rows('Get Range Items').map(function (r) { return strip(r, role); }),
      payments: rows('Get Range Payments').map(clean),
      // v50 / v59: the note totals reach the owner, the manager and the accountant (noteTotalOk); unit costs follow strip()
      // v68: a cashier sees another cashier's cash-on-delivery payment without its amount (it is the note's total)
      purchases: rows('Get Range Purchases').map(rangePurchaseOut),
      expenses: rows('Get Range Expenses').map(clean),
      shifts: rows('Get Range Shifts').map(clean),
      repacks: rows('Get Range Repacks').map(repackOut)
    });
  }

  case 'save_settings': {
    const incoming = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const allowed = ['store_name', 'address', 'phone', 'receipt_footer', 'paper', 'survey_questions', 'survey_auto', 'auto_lock_minutes', 'language', 'exit_photo_min_total', 'exit_photo_min_qty', 'require_purchase_photo', 'require_shift', 'wa_shop_number', 'wa_manager_number', 'wa_owner_number', 'wa_akuntan_number', 'report_time', 'max_discount_pct', 'receipt_send_fee', 'sell_from_shop_only', 'return_owner_min_value', 'return_owner_min_qty', 'return_fee_pct', 'require_return_photo', 'require_carrier', 'member_enabled', 'member_tiers', 'survey_voice', 'store_lat', 'store_lng', 'require_device_location', 'bank_accounts', 'invoice_due_days', 'akuntan_sees_cost', 'opname_every_days'];
    const byKey = {};
    settingRows.forEach(function (r) { byKey[r.skey] = r; });
    if (AGREED_KEYS.some(function (k) { return incoming[k] !== undefined && JSON.stringify(incoming[k]) !== JSON.stringify(readSettings()[k]); })) {
      return fail('AGREEMENT_REQUIRED', 'Batas retur diubah lewat kesepakatan pemilik dan manajer (propose_agreement)');
    }
    if (incoming.invoice_due_days !== undefined) {
      const dd = Math.round(num(incoming.invoice_due_days));
      if (!(dd >= 0 && dd <= 120)) return fail('INVALID', 'Jatuh tempo faktur 0–120 hari');
      incoming.invoice_due_days = dd;
    }
    if (incoming.akuntan_sees_cost !== undefined) incoming.akuntan_sees_cost = incoming.akuntan_sees_cost === true;
    if (incoming.opname_every_days !== undefined) {
      const od = Math.round(num(incoming.opname_every_days));
      if (!(od >= 7 && od <= 180)) return fail('INVALID', 'Stok opname setiap 7–180 hari');
      incoming.opname_every_days = od;
    }
    allowed.forEach(function (k) {
      if (incoming[k] === undefined) return;
      ops.settings.push({ _id: byKey[k] ? byKey[k].id : -1, skey: k, svalue: JSON.stringify(incoming[k]) });
    });
    const merged = readSettings();
    allowed.forEach(function (k) { if (incoming[k] !== undefined) merged[k] = incoming[k]; });
    const changedKeys = allowed.filter(function (k) { return incoming[k] !== undefined && JSON.stringify(incoming[k]) !== JSON.stringify(readSettings()[k]); });
    if (changedKeys.length) logAct('pengaturan', 'Pengaturan diubah: ' + changedKeys.join(', '), '', 0, 'info');
    return done({ ok: true, settings: merged });
  }

  // v64 (owner 2026-10-20, to «من يحدد نسبة القصوى للتخفيض؟ — المالك»: «و المدير أيضا»): the manager sets the highest discount a cashier
  // gives without asking too; the owner is told every change (the other settings stay the owner's).
  case 'set_discount_limit': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    const pct = Math.round(num(data.max_discount_pct) * 10) / 10;
    if (!(pct > 0 && pct <= 50)) return fail('INVALID', 'Batas diskon 0,1–50 %');
    const before = maxDiscountPct();
    const row = settingRows.find(function (r) { return r.skey === 'max_discount_pct'; });
    ops.settings.push({ _id: row ? row.id : -1, skey: 'max_discount_pct', svalue: JSON.stringify(pct) });
    if (pct !== before) {
      const txt = 'Batas diskon tanpa persetujuan diubah oleh ' + (role === 'owner' ? 'pemilik ' : 'manajer ') + me.name + ': ' + fmtN(before) + '% → ' + fmtN(pct) + '%';
      logAct('pengaturan', txt, 'max_discount_pct', 0, 'warn');
      if (role !== 'owner') notify(['owner'], txt, 'warn');
    }
    return done({ ok: true, settings: Object.assign(readSettings(), { max_discount_pct: pct }) });
  }

  // v28 (owner's decision): the owner AND the manager may SUSPEND (deactivate) any non-owner staff account at once;
  // only the OWNER re-enables. No one suspends their own account; a manager never touches an owner account.
  // This action is the single source of truth for "who may set a user active true/false".
  case 'set_account_active': {
    if (!isApprover) return fail('FORBIDDEN', 'Hanya pemilik atau manajer');
    if (typeof data.active !== 'boolean') return fail('INVALID', 'Status aktif wajib true atau false');
    let target = null;
    if (data.id !== undefined && data.id !== null && String(data.id) !== '') target = users.find(function (u) { return String(u.id) === String(data.id); });
    else { const tn = str(data.name).toLowerCase(); if (tn) target = users.find(function (u) { return str(u.name).toLowerCase() === tn; }); }
    if (!target) return fail('NOT_FOUND', 'Pengguna tidak ditemukan');
    const selfTarget = target.id === me.id || str(target.name).toLowerCase() === str(me.name).toLowerCase();
    if (data.active === false) {
      // SUSPEND: never your own account; a manager may not suspend an owner.
      if (selfTarget) return fail('FORBIDDEN', 'Tidak bisa menonaktifkan akun sendiri');
      if (role === 'manager' && target.role === 'owner') return fail('FORBIDDEN', 'Manajer tidak boleh menonaktifkan akun pemilik');
      if (target.role === 'owner' && activeUsers.filter(function (u) { return u.role === 'owner'; }).length <= 1) return fail('INVALID', 'Harus ada minimal satu pemilik aktif');
    } else {
      // RE-ENABLE: owner only.
      if (role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik yang boleh mengaktifkan kembali akun');
    }
    const upd = Object.assign({}, clean(target), { active: data.active });
    ops.users.push(forWrite(upd, target.id));
    logAct(data.active ? 'akun_aktif' : 'akun_nonaktif', (data.active ? 'Mengaktifkan kembali akun ' : 'Menonaktifkan akun ') + target.name + ' (' + target.role + ') oleh ' + me.name, target.name, 0, 'warn');
    return done({ ok: true, user: { name: target.name, role: target.role, active: data.active, must_change: target.must_change === true } });
  }

  case 'save_user': {
    if (role !== 'owner') {
      if (role !== 'manager') return fail('FORBIDDEN', 'Hanya untuk pemilik');
      const t0 = users.find(function (u) { return str(u.name).toLowerCase() === str(data.name).trim().toLowerCase(); });
      // v36 (owner 2026-10-11: "اسم كل حساب يمكن تغييره من الإعدادات … المدير أفضل أن يقوم بذلك"): the manager may also
      // RENAME the existing accountant account (the person's name, with the temporary PIN a new name needs) — never its role,
      // its active state, a new accountant account, or a PIN reset without a rename.
      const akRename = t0 && t0.role === 'akuntan' && data.role === 'akuntan' && str(data.new_name) !== '' && (data.active === undefined || (data.active !== false) === (t0.active !== false));
      if (!akRename && (MGR_ROLES.indexOf(data.role) < 0 || (t0 && MGR_ROLES.indexOf(t0.role) < 0))) return fail('FORBIDDEN', 'Manajer hanya mengatur akun kasir dan sales (akun akuntan: hanya ganti nama)');
    }
    const name = personName(data.name);
    if (!name) return fail('INVALID', str(data.name) ? 'Nama pengguna hanya boleh huruf, spasi dan . \' -' : 'Nama wajib');
    const newRole = ['owner', 'manager', 'sales', 'akuntan'].indexOf(data.role) >= 0 ? data.role : 'kasir';
    const ex = users.find(function (u) { return str(u.name).toLowerCase() === name.toLowerCase(); });
    const active = data.active !== false;
    // v28: active is set by the same rule as set_account_active — re-enabling a suspended account is owner-only, and no
    // one suspends their own account, even through save_user. (A manager is already limited to kasir/sales targets above.)
    if (ex && ex.active === false && active && role !== 'owner') return fail('FORBIDDEN', 'Hanya pemilik yang boleh mengaktifkan kembali akun');
    if (ex && ex.id === me.id && !active && ex.active !== false) return fail('FORBIDDEN', 'Tidak bisa menonaktifkan akun sendiri');
    // Another person takes this account / role (new name): needs a new PIN made with the new name (hash includes it).
    let newName = '';
    if (str(data.new_name)) {
      newName = personName(data.new_name);
      if (!ex) return fail('NOT_FOUND', 'Pengguna tidak ditemukan');
      if (!newName) return fail('INVALID', 'Nama baru hanya boleh huruf, angka, spasi dan . , \' -');
      if (users.some(function (u) { return u.id !== ex.id && str(u.name).toLowerCase() === newName.toLowerCase(); })) return fail('INVALID', 'Nama sudah dipakai');
      if (!isHash(data.pin_hash)) return fail('INVALID', 'Ganti nama butuh PIN sementara baru');
      if (shiftOf(ex.name)) return fail('INVALID', 'Tutup kas ' + ex.name + ' dulu sebelum ganti nama');
    }
    if (data.pin_hash !== undefined && data.pin_hash !== '' && !isHash(data.pin_hash)) return fail('INVALID', 'PIN tidak valid');
    if (!ex && !isHash(data.pin_hash)) return fail('INVALID', 'PIN wajib untuk pengguna baru');
    // v71 security: a session opened with the owner's master code never touches an owner account (its PIN, role or active state)
    // nor makes a new owner — like change_pin / set_master: the owner's own account changes only with the owner's own PIN.
    if (viaMaster && (newRole === 'owner' || (ex && ex.role === 'owner'))) return fail('FORBIDDEN', 'Akun pemilik hanya bisa diubah dengan PIN pemilik sendiri');
    if (ex && ex.role === 'owner' && (newRole !== 'owner' || !active)) {
      const owners = activeUsers.filter(function (u) { return u.role === 'owner'; });
      if (owners.length <= 1) return fail('INVALID', 'Harus ada minimal satu pemilik aktif');
    }
    // A PIN set by the owner for someone else is temporary: that person chooses their own at the next login.
    const newPin = isHash(data.pin_hash) && (!ex || data.pin_hash !== ex.pin_hash);
    const self = ex && ex.id === me.id;
    const u = Object.assign({}, ex ? clean(ex) : {}, {
      name: newName || (ex ? ex.name : name), role: newRole, pin_hash: isHash(data.pin_hash) ? data.pin_hash : ex.pin_hash, active: active,
      must_change: newPin ? !self : (ex ? ex.must_change === true : false)
    });
    if (newPin) { u.fail_count = 0; u.locked_until = ''; if (ex && 'ext_fail' in ex) { u.ext_fail = 0; u.ext_locked_until = ''; } } // v84: a stranger's lock too
    if (users.some(function (x) { return isHash(x.master_hash) && x.master_hash === u.pin_hash; })) return fail('INVALID', 'PIN tidak valid');
    delete u.id;
    ops.users.push(forWrite(u, ex ? ex.id : -1));
    if (newName) logAct('pengguna', 'Ganti orang: ' + ex.name + ' → ' + newName + ' (' + newRole + '), PIN sementara baru', newName, 0, 'warn');
    else logAct('pengguna', (ex ? 'Pengguna diubah: ' : 'Pengguna baru: ') + u.name + ' (' + u.role + (u.active ? '' : ', nonaktif') + ')' + (ex && isHash(data.pin_hash) ? ', PIN diganti' : ''), u.name, 0, 'warn');
    return done({ ok: true, user: { name: u.name, role: u.role, active: u.active, must_change: u.must_change } });
  }

  default:
    return fail('INVALID', 'Aksi tidak dikenal: ' + req.action);
}
