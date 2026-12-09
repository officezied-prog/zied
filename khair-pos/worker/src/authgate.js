// v71 security (owner 2026-10-21: «حماية التطبيق حتى لا يتمكن أي شخص من اختراقه … يجب أن يكون محاط بسرية تامة»): ONE gate in
// front of every app's endpoint (POS, field, chat, attendance, photo + its file GET, cold, Brad), before any table is read.
//  - the store key first, compared in constant time, with NO database read: a wrong key costs nothing (before, every request
//    read the whole products / customers / settings tables before it was refused — a flood could use up the free plan's daily
//    reads and stop every app at once, with no login at all);
//  - then the user's PIN, against pos_users only (a handful of rows). A wrong PIN is counted on EVERY endpoint (before, only the
//    POS counted, so a PIN could be tried without limit on the others) and the account is locked, longer each time:
//    5 wrong → 15 minutes, 10 → 1 hour, 15 → 6 hours, 20 and more → 24 hours (each further 5 wrong locks again). A right PIN
//    resets the count. Every lock is written to the owner's activity log (kind 'keamanan', level 'danger').
//  - the handlers keep all their own checks (roles, must_change, tamper lock …): the gate only refuses earlier and cheaper.
// The owner's master code opens every account, as in the handlers.

export const LOCK_TIERS = [[20, 24 * 60], [15, 6 * 60], [10, 60], [5, 15]]; // [wrong PINs in a row, minutes locked]

/** Minutes to lock after `fails` wrong PINs in a row: on every 5th (5, 10, 15 …), longer by tier; 0 = not now. */
export function lockMinutes(fails) {
  const n = Number(fails) || 0;
  if (n < 5 || n % 5 !== 0) return 0;
  for (const [at, min] of LOCK_TIERS) if (n >= at) return min;
  return 0;
}

/** Equal strings in a time that does not depend on where they differ (the length may show). */
export function safeEqual(a, b) {
  a = String(a == null ? '' : a); b = String(b == null ? '' : b);
  let d = a.length ^ b.length;
  for (let i = 0, n = Math.max(a.length, b.length); i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

const isHash = (h) => /^[a-f0-9]{64}$/.test(String(h || ''));
const str = (v) => (v === undefined || v === null ? '' : String(v).trim());
const fail = (error, message, extra) => Object.assign({ ok: false, error, message }, extra || {});
// "14:05 WIB", or "22/10 14:05 WIB" when it is not today in Jakarta
function wib(iso, nowMs) {
  const t = new Date(Date.parse(iso) + 7 * 3600000).toISOString(), n = new Date(nowMs + 7 * 3600000).toISOString();
  return (t.slice(0, 10) === n.slice(0, 10) ? '' : t.slice(8, 10) + '/' + t.slice(5, 7) + ' ') + t.slice(11, 16) + ' WIB';
}
export const lockedMsg = (until, nowMs) => fail('LOCKED', 'Terlalu banyak PIN salah. Coba lagi ' + wib(until, nowMs), { locked_until: until });

/** One more wrong attempt on `me` (a wrong PIN, or a refused fingerprint / face login — v77): counted in the database itself (two
 *  phones at once cannot both read the old count); on every 5th the account is locked and the owner told. → { fc, refusal }. */
export async function countWrong(adapter, me, { nowMs = Date.now(), route = 'pos', ip = '', why = 'PIN salah', ext = false } = {}) {
  // v84: `ext` = from a phone without this account's device pass — counted and locked apart (ext_fail / ext_locked_until), so a
  // stranger's wrong PINs never lock the person's own phone out
  if (ext && !(await ensureExtColumns(adapter))) ext = false; // the columns could not be made: counted as before
  if (ext) {
    try { await adapter.run('UPDATE pos_users SET ext_fail = COALESCE(ext_fail, 0) + 1 WHERE id = ?', [me.id]); } catch (e) { EXT_OK = false; ext = false; }
  }
  const F = ext ? 'ext_fail' : 'fail_count', L = ext ? 'ext_locked_until' : 'locked_until';
  if (!ext) await adapter.run('UPDATE pos_users SET fail_count = COALESCE(fail_count, 0) + 1 WHERE id = ?', [me.id]);
  const fc = Number(((await adapter.all(`SELECT ${F} AS n FROM pos_users WHERE id = ?`, [me.id]))[0] || {}).n) || 0;
  const mins = lockMinutes(fc);
  if (!mins) return { fc, refusal: null };
  const until = new Date(nowMs + mins * 60000).toISOString(), at = new Date(nowMs).toISOString();
  await adapter.run(`UPDATE pos_users SET ${L} = ? WHERE id = ?`, [until, me.id]);
  try {
    await adapter.run('INSERT INTO pos_activity (act_id, at, act_date, user, role, kind, summary, ref, amount, level) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      'AC' + Math.random().toString(36).slice(2, 10).toUpperCase(), at, new Date(nowMs + 7 * 3600000).toISOString().slice(0, 10), str(me.name), str(me.role), 'keamanan',
      why + ' ' + fc + ' kali berturut-turut untuk akun ' + str(me.name) + (ext ? ' dari perangkat yang belum pernah masuk' : '') + ' — dikunci ' + (mins >= 60 ? mins / 60 + ' jam' : mins + ' menit') +
      ' (sampai ' + wib(until, nowMs) + ')' + (ext ? '; HP yang sudah pernah masuk ke akun ini tetap bisa masuk' : '') + (ip ? ' · jaringan ' + str(ip).slice(0, 45) : '') + ' · aplikasi ' + route,
      str(me.name), 0, 'danger']);
  } catch (e) { /* the lock itself is what matters */ }
  return { fc, refusal: lockedMsg(until, nowMs) };
}

/* ---- v84 security (owner 2026-12-09: «وانطلق في الحماية الآن»): the device pass ----
   Anyone who knows the store key (a former employee …) could lock any account — the owner's, every cashier's — with 5 wrong PINs,
   up to 24 hours, the right PIN refused too: the shop stops. Now each phone that signed in with the account's own PIN gets a pass
   (`dev_trust`, kept on that phone only, sent with every request): HMAC-SHA256 of a server-only random secret (table pos_secret,
   made on first use, never sent to any app — the store key is known to the staff, so it cannot be the secret) over the account id
   and its current PIN hash (a new PIN ends every pass of the account). Wrong PINs from a phone WITH the pass count as before (the
   person's own typos lock the account, as before); wrong PINs WITHOUT it count apart (ext_fail) and their lock (ext_locked_until)
   refuses only phones without the pass — the person's own phone still opens with the right PIN. */
let EXT_OK = false;
/** The two columns of the stranger's count (the POS self-migration adds them too; the gate may run before it on a new Worker). */
export async function ensureExtColumns(adapter) {
  if (EXT_OK) return true;
  try { await adapter.all('SELECT ext_fail, ext_locked_until FROM pos_users WHERE id = 0', []); EXT_OK = true; return true; } catch (e) { /* not there yet */ }
  for (const sql of ['ALTER TABLE pos_users ADD COLUMN ext_fail REAL', 'ALTER TABLE pos_users ADD COLUMN ext_locked_until TEXT']) {
    try { await adapter.run(sql, []); } catch (e) { /* already there */ }
  }
  try { await adapter.all('SELECT ext_fail, ext_locked_until FROM pos_users WHERE id = 0', []); EXT_OK = true; } catch (e) { EXT_OK = false; }
  return EXT_OK;
}
let SECRET = ''; // per Worker instance, read once
const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
async function trustSecret(adapter) {
  if (SECRET) return SECRET;
  const read = async () => { try { return str(((await adapter.all('SELECT v FROM pos_secret WHERE k = ?', ['dev_trust']))[0] || {}).v); } catch (e) { return ''; } };
  let v = await read();
  if (!/^[a-f0-9]{64}$/.test(v)) {
    const b = new Uint8Array(32); crypto.getRandomValues(b);
    try { await adapter.run('CREATE TABLE IF NOT EXISTS pos_secret (k TEXT PRIMARY KEY, v TEXT NOT NULL)', []); } catch (e) { /* made by another request */ }
    try { await adapter.run('INSERT OR IGNORE INTO pos_secret (k, v) VALUES (?, ?)', ['dev_trust', hex(b)]); } catch (e) { /* another request was first */ }
    v = await read(); // the one stored (two requests at once keep the first)
  }
  if (/^[a-f0-9]{64}$/.test(v)) SECRET = v;
  return SECRET;
}
/** The device pass of an account (its row with id + pin_hash); '' when it cannot be made (then nobody is trusted: the old rules). */
export async function trustToken(adapter, me) {
  if (!me || !isHash(me.pin_hash)) return '';
  const s = await trustSecret(adapter);
  if (!s) return '';
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('trust|' + me.id + '|' + str(me.pin_hash))));
  return btoa(String.fromCharCode.apply(null, Array.from(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** Does this request carry the account's device pass? */
export async function isTrusted(adapter, me, devTrust) {
  const t = str(devTrust);
  if (!t || t.length > 100) return false;
  const want = await trustToken(adapter, me);
  return !!want && safeEqual(t, want);
}

/** The credentials of a request body (JSON text, as every app sends) — anything else has no key. */
export function credsOf(text) {
  let b = null;
  if (typeof text === 'string') { try { b = JSON.parse(text); } catch (e) { b = null; } } else b = text;
  if (!b || typeof b !== 'object' || Array.isArray(b)) b = {};
  return { key: b.key, user: b.user, pin_hash: b.pin_hash, action: str(b.action), dev_trust: typeof b.dev_trust === 'string' ? b.dev_trust : '' };
}

/**
 * null = let the request through to its handler; otherwise the refusal to send back.
 * creds: { key, user, pin_hash, action }; route: 'pos' | 'field' | 'chat' | 'att' | 'photo' | 'photo-file' | 'cold' | 'brad'.
 */
export async function authGate(adapter, creds, STORE_KEY, { route = 'pos', nowMs = Date.now(), ip = '', out = null } = {}) {
  if (typeof creds.key !== 'string' || !creds.key || !safeEqual(creds.key, STORE_KEY)) return fail('BAD_KEY', 'Kunci toko salah');
  // the POS login list and the very first owner (no PIN exists yet) need only the store key, as before
  if (route === 'pos' && (creds.action === 'users' || creds.action === 'setup')) return null;
  // v84: every column (ext_fail / ext_locked_until when the database has them; nothing fails before they exist)
  const users = (await adapter.all('SELECT * FROM pos_users', []))
    .filter((u) => u && u.active !== 0 && u.active !== false && u.active !== '0' && u.active !== 'false');
  if (!users.length) return null; // no account yet: the handler answers (NO_USERS / setup)
  const name = str(creds.user).toLowerCase(), ph = str(creds.pin_hash);
  const me = name ? users.find((u) => str(u.name).toLowerCase() === name) : null;
  if (!me || !isHash(ph)) return fail('BAD_PIN', 'Nama atau PIN salah');
  if (Date.parse(me.locked_until) > nowMs) return lockedMsg(str(me.locked_until), nowMs);
  // v84: the pass is checked only when it matters (a stranger's lock, a wrong PIN) — the usual request costs nothing more
  let trusted = null;
  const trust = async () => (trusted === null ? (trusted = await isTrusted(adapter, me, creds.dev_trust)) : trusted);
  const extLocked = Date.parse(me.ext_locked_until) > nowMs;
  if (extLocked && !(await trust())) return lockedMsg(str(me.ext_locked_until), nowMs);
  const own = safeEqual(me.pin_hash, ph);
  const viaMaster = !own && users.some((u) => u.role === 'owner' && isHash(u.master_hash) && safeEqual(u.master_hash, ph));
  if (own || viaMaster) {
    if ((Number(me.fail_count) || 0) > 0 || str(me.locked_until)) await adapter.run('UPDATE pos_users SET fail_count = 0, locked_until = ? WHERE id = ?', ['', me.id]);
    // a stranger's streak ends with a right PIN — but a stranger's lock stays until its time (the person's phone is let through)
    if (!extLocked && ((Number(me.ext_fail) || 0) > 0 || str(me.ext_locked_until))) {
      try { await adapter.run('UPDATE pos_users SET ext_fail = 0, ext_locked_until = ? WHERE id = ?', ['', me.id]); } catch (e) { /* columns not there yet */ }
    }
    if (out) { out.me = me; out.viaMaster = viaMaster; out.trusted = trusted; }
    return null;
  }
  // wrong PIN: counted in the database itself (two phones at once cannot both read the old count) — v84: apart when the phone has
  // no pass for this account
  const { fc, refusal } = await countWrong(adapter, me, { nowMs, route, ip, ext: !(await trust()) });
  if (refusal) return refusal;
  const left = 5 - (fc % 5);
  return fail('BAD_PIN', 'Nama atau PIN salah' + (left <= 2 ? ' (' + left + ' kali lagi, lalu akun dikunci)' : ''));
}
