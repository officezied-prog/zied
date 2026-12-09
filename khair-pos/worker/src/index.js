// Cloudflare Worker entry for the Khair POS API. Replaces the n8n production webhook
// (POST .../webhook/khair-pos). No monthly execution cap — this is the reliability win.
//   env.DB        : D1 database binding (see wrangler.toml)
//   env.STORE_KEY : store key secret (wrangler secret put STORE_KEY) — never committed
import { handleRequest } from './core.js';
import { handleField } from './field.js';
import { handleChat } from './chat.js';
import { handleAtt } from './attendance.js';
import { handlePhoto, handlePhotoFile } from './photo.js';
import { handleCold } from './cold.js';
import { handleBrad, handleWaWebhook, handleLalaCron, handleLalaWebhook } from './brad.js';
import { authGate, credsOf, trustToken } from './authgate.js';
import { PASSKEY_OPEN, PASSKEY_ACTIONS, passkeyOpen, passkeyAction, passkeyAfterUserChange } from './passkey.js';
import { auditReminderTick, auditWaAction } from './audit.js';
import { withTableCache, QuotaError } from './tablecache.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', // store-key auth, no cookies → safe
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  // v36: the stored-photo GET sends the usual credentials as headers (never in the URL).
  'Access-Control-Allow-Headers': 'Content-Type, X-Khair-Key, X-Khair-User, X-Khair-Pin, X-Khair-Trust', // v84: + the device pass
  'Access-Control-Max-Age': '86400',
};

const MAX_BODY = 12 * 1024 * 1024; // v84: bytes of a request body (the largest photo is 8 MB of base64)

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS },
  });
}

// D1 adapter matching the db.js contract (all/run). D1 bind takes primitives only — db.js
// already coerces booleans to 0/1.
// v38: `use` counts the rows this request read / wrote, from D1's own meta (rows_read / rows_written).
function d1Adapter(DB) {
  const use = { read: 0, write: 0 };
  return withTableCache({ // v74: the tables read whole are kept in memory by version (src/tablecache.js)
    use,
    async all(sql, params) {
      const r = await DB.prepare(sql).bind(...params).all();
      const m = r.meta || {};
      use.read += Number(m.rows_read) || (r.results || []).length; use.write += Number(m.rows_written) || 0;
      return r.results || [];
    },
    async run(sql, params) {
      const r = await DB.prepare(sql).bind(...params).run();
      const meta = r.meta || {};
      use.read += Number(meta.rows_read) || 0; use.write += Number(meta.rows_written) || Number(meta.changes) || 0;
      return { lastInsertRowid: meta.last_row_id, changes: meta.changes };
    },
    // v39: many statements in ONE D1 call (and one transaction). [{ sql, params, kind: 'all' | 'run' }] → per statement:
    // the rows ('all') or { lastInsertRowid, changes } ('run'), in order.
    async batch(list) {
      const res = await DB.batch(list.map((q) => DB.prepare(q.sql).bind(...(q.params || []))));
      return res.map((r, i) => {
        const m = (r && r.meta) || {};
        use.read += Number(m.rows_read) || (list[i].kind === 'all' ? ((r && r.results) || []).length : 0);
        use.write += Number(m.rows_written) || (list[i].kind === 'run' ? Number(m.changes) || 0 : 0);
        return list[i].kind === 'all' ? ((r && r.results) || []) : { lastInsertRowid: m.last_row_id, changes: m.changes };
      });
    },
  });
}

// v39: GET …/health/batch — 60 trivial SELECTs in ONE batch. On the free plan (50 D1 queries per request) this answers
// ok only if a batch counts as one query; the deploy smoke test prints it. No data, no auth needed.
async function batchHealth(DB) {
  const t = Date.now();
  try {
    const res = await DB.batch(Array.from({ length: 60 }, (_, i) => DB.prepare('SELECT ? AS n').bind(i)));
    return { ok: res.length === 60, batch: res.length, ms: Date.now() - t };
  } catch (e) { return { ok: false, batch: 60, error: String((e && e.message) || e).slice(0, 200) }; }
}

// v38 (owner 2026-10-12: "we start free, and pay the $5 only when the work needs it"): the D1 rows read / written today,
// kept in pos_api_usage (api 'd1_read' / 'd1_write', month = the UTC day, because the free limits — 5,000,000 reads and
// 100,000 writes a day — reset at 00:00 UTC). Written after the answer has gone out (ctx.waitUntil), never in its way;
// the owner app shows it and warns long before the limit. A failure here never touches the request.
let usageTableEnsured = false;
export async function recordUsage(DB, use, now = new Date(), what = '') {
  const day = now.toISOString().slice(0, 10), at = now.toISOString();
  // v74: the rows read per endpoint and action today ('rd:pos:save_sale' …) — what to look at when a day reads too much; all the
  // counters in one D1 call
  const items = [['d1_read', use.read], ['d1_write', use.write], what ? ['rd:' + String(what).slice(0, 40), use.read] : null]
    .filter((x) => x && Number(x[1]) > 0);
  if (!items.length) return;
  // v75: per counter, the day's row is made when it is missing and then counted — both in the SAME D1 call (one transaction).
  // The old UPDATE, then INSERT in a second call when nothing was updated, let requests at the same moment each add the day's
  // first row (2026-10-27: seven rows for one counter, each counting on).
  const MAKE = 'INSERT INTO pos_api_usage (api, month, n, updated_at) SELECT ?, ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM pos_api_usage WHERE api = ? AND month = ?)';
  const ADD = 'UPDATE pos_api_usage SET n = n + ?, updated_at = ? WHERE api = ? AND month = ?';
  try {
    if (!usageTableEnsured) {
      await DB.prepare('CREATE TABLE IF NOT EXISTS pos_api_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, api TEXT, month TEXT, n INTEGER NOT NULL DEFAULT 0, updated_at TEXT)').bind().run();
      usageTableEnsured = true;
    }
    const stmts = [];
    for (const [api, n] of items) stmts.push(DB.prepare(MAKE).bind(api, day, at, api, day), DB.prepare(ADD).bind(n, at, api, day));
    if (DB.batch) await DB.batch(stmts);
    else for (const st of stmts) await st.run();
  } catch (e) { /* a lost count is better than a failed request */ }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    // v36 (owner 2026-10-08: "فعّل حفظ الصور عبر Google Drive"): GET .../khair-pos-photo/file/<photo_id> streams a photo
    // kept in R2 — owner / manager / accountant only (src/photo.js handlePhotoFile).
    const fileMatch = request.method === 'GET' && /\/khair-pos-photo\/file\/([^/]+)$/.exec(url.pathname);
    if (fileMatch) {
      if (!env || !env.DB || !env.STORE_KEY) return json({ ok: false, error: 'SERVER', message: 'Backend not configured' }, 500);
      const headers = {};
      request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      try {
        let id = '';
        try { id = decodeURIComponent(fileMatch[1]); } catch (e) { id = ''; }
        const fileDb = d1Adapter(env.DB);
        // v71: the same gate as every endpoint (store key before any read; wrong PINs counted and locked)
        let fileUser = ''; try { fileUser = decodeURIComponent(String(headers['x-khair-user'] || '')); } catch (e) { fileUser = ''; }
        const refused = await authGate(fileDb, { key: headers['x-khair-key'], user: fileUser, pin_hash: headers['x-khair-pin'], action: 'photo_file', dev_trust: String(headers['x-khair-trust'] || '') }, env.STORE_KEY,
          { route: 'photo-file', ip: headers['cf-connecting-ip'] || '' });
        if (refused) return json(refused, 401);
        const r = await handlePhotoFile(fileDb, id, headers, env.STORE_KEY, env);
        if (!r.object) return json(r.json, r.status);
        const obj = r.object;
        return new Response(obj.body, {
          status: 200,
          headers: {
            'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg',
            // A photo never changes once stored: cache it for a year, privately (per device), and only for these credentials.
            'Cache-Control': 'private, max-age=31536000, immutable',
            Vary: 'X-Khair-Key, X-Khair-User, X-Khair-Pin',
            ...(obj.httpEtag ? { ETag: obj.httpEtag } : {}),
            ...(obj.size !== undefined ? { 'Content-Length': String(obj.size) } : {}),
            'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': 'inline',
            ...CORS,
          },
        });
      } catch (e) {
        return json({ ok: false, error: 'SERVER', message: 'Server error' }, 500);
      }
    }
    // v61: Meta's WhatsApp webhook — GET handshake + signed POST events (src/brad.js handleWaWebhook). Plain text answers.
    if (/\/webhook\/wa$/.test(url.pathname) && (request.method === 'GET' || request.method === 'POST')) {
      if (!env || !env.DB) return new Response('not configured', { status: 500 });
      const headers = {};
      request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      try {
        const raw = request.method === 'POST' ? await request.text() : '';
        const adapter = d1Adapter(env.DB);
        const r = await handleWaWebhook(adapter, request.method, url, raw, headers, env);
        const counted = recordUsage(env.DB, adapter.use);
        if (ctx && ctx.waitUntil) ctx.waitUntil(counted); else await counted;
        return new Response(r.text, { status: r.status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      } catch (e) {
        return new Response('error', { status: 500 });
      }
    }
    // v63: Lalamove's webhook (…/webhook/lalamove). Its signature format is not confirmed, so nothing in the body is trusted: the
    // order it names is read again from Lalamove's API (src/brad.js handleLalaWebhook). Answered 200 at once (Lalamove retries
    // anything else; its portal checks the URL with a test call); the reading goes on after the answer.
    if (/\/webhook\/lalamove$/.test(url.pathname) && (request.method === 'POST' || request.method === 'GET')) {
      const okText = () => new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      if (request.method === 'GET' || !env || !env.DB) return okText();
      const raw = await request.text().catch(() => '');
      const adapter = d1Adapter(env.DB);
      const job = handleLalaWebhook(adapter, raw, env)
        .then((r) => (r && r.synced ? recordUsage(env.DB, adapter.use) : null))
        .catch(() => { /* the cron reads it again within 2 minutes */ });
      if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      return okText();
    }
    if (request.method === 'GET' && /\/health\/batch$/.test(url.pathname)) {
      if (!env || !env.DB) return json({ ok: false, error: 'SERVER' }, 500);
      return json(await batchHealth(env.DB), 200);
    }
    if (request.method !== 'POST') {
      return json({ ok: false, error: 'METHOD', message: 'POST only' }, 405);
    }
    if (!env || !env.DB || !env.STORE_KEY) {
      return json({ ok: false, error: 'SERVER', message: 'Backend not configured' }, 500);
    }
    // v84 security: a request larger than any app sends (a photo is ≤ 8 MB of base64, src/photo.js) is refused before it is read or
    // parsed — a giant body cannot use up the Worker's time.
    const tooBig = { ok: false, error: 'INVALID', message: 'Permintaan terlalu besar' };
    if (Number(request.headers.get('content-length') || 0) > MAX_BODY) return json(tooBig, 413);
    // Read as text and let parseRequest handle JSON/text, exactly as the n8n node did.
    let text = await request.text();
    if (text.length > MAX_BODY) return json(tooBig, 413);
    const headers = {};
    request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    // Route by path. khair-pos-photo → Photo (needs env for the AI key), khair-field →
    // Field, khair-chat → Chat, khair-att → Attendance, everything else → POS API.
    const path = url.pathname;
    const adapter = d1Adapter(env.DB);
    const route = path.endsWith('khair-pos-photo') ? 'photo' : path.endsWith('khair-field') ? 'field' : path.endsWith('khair-chat') ? 'chat'
      : path.endsWith('khair-att') ? 'att' : path.endsWith('khair-cold') ? 'cold' : path.endsWith('khair-brad') ? 'brad' : 'pos';
    let creds = credsOf(text);
    let viaPasskey = null;
    try {
      // v77: the fingerprint / face login (src/passkey.js) — the store key first, then the passkey is the proof; a verified one is
      // from here on the user's own ordinary login, with the PIN hash the server keeps (the gate below lets it through as such).
      if (route === 'pos' && PASSKEY_OPEN.includes(creds.action)) {
        const pk = await passkeyOpen(adapter, text, env, { route, ip: headers['cf-connecting-ip'] || '' });
        if (pk.answer) {
          if (pk.answer.error !== 'BAD_KEY') {
            const counted = recordUsage(env.DB, adapter.use, new Date(), route + ':' + creds.action);
            if (ctx && ctx.waitUntil) ctx.waitUntil(counted); else await counted;
          }
          return json(pk.answer, 200);
        }
        viaPasskey = pk.login;
        text = JSON.stringify({ action: 'login', key: creds.key, user: pk.login.user, pin_hash: pk.login.pin_hash, data: pk.login.data, dev_trust: creds.dev_trust });
        creds = credsOf(text);
      }
      // v71 security: one gate before any table is read — the store key (no read at all when it is wrong), then the PIN with the
      // lockout counted on every endpoint (src/authgate.js). The handlers keep all their own checks.
      const gate = {}; // v84: who passed (to hand a phone without its device pass the pass)
      const refused = await authGate(adapter, creds, env.STORE_KEY, { route, ip: headers['cf-connecting-ip'] || '', out: gate });
      // a refusal writes nothing more (not even the usage meter): a flood of refused requests costs one small read each at most
      if (refused) return json(refused, 200); // business errors (ok:false) are 200, as before
      adapter.req = { route, action: creds.action }; // v74: the quota guard (src/tablecache.js) refuses by endpoint and action
      let response;
      if (route === 'pos' && PASSKEY_ACTIONS.includes(creds.action)) {
        response = await passkeyAction(adapter, text, env); // v77: make / list / remove a passkey (own PIN)
      } else if (route === 'pos' && creds.action === 'audit_wa') {
        response = await auditWaAction(adapter, text, env); // v79: the owner's WhatsApp reminder of the Audit harian (status / template / test)
      } else if (path.endsWith('khair-pos-photo')) {
        // v36: the base of the stored-photo links (…/webhook/khair-pos-photo) on this Worker's own host.
        response = await handlePhoto(adapter, text, headers, env.STORE_KEY, env, { base: url.origin + path });
      } else {
        const handler = path.endsWith('khair-field') ? handleField
          : path.endsWith('khair-chat') ? handleChat
            : path.endsWith('khair-att') ? handleAtt
              : path.endsWith('khair-cold') ? handleCold
                : path.endsWith('khair-brad') ? handleBrad // v60: Khair Order Brad (the cold-store orders, own app)
                : handleRequest;
        response = await handler(adapter, text, headers, env.STORE_KEY, { env }); // env: the Google Places key (field search), when set
        // v50: the apps show whether the photo reader (AI) is on — the owner sees at once that ANTHROPIC_API_KEY is missing
        if (handler === handleRequest && response && response.ok === true && response.user && response.server_time) response.ai_reader = !!env.ANTHROPIC_API_KEY;
        // v77: a new PIN (or an account switched off) ends that account's fingerprint / face logins
        if (handler === handleRequest && response && response.ok === true && (creds.action === 'change_pin' || creds.action === 'save_user')) await passkeyAfterUserChange(adapter, text);
      }
      // v77: a login opened by a passkey answers like a PIN login, plus the PIN hash the app then sends with each request
      if (viaPasskey && response && response.ok === true) { response.pin_hash = viaPasskey.pin_hash; response.via_passkey = true; }
      // v84: a phone that signed in with the account's OWN PIN (or fingerprint) and has no / an old device pass gets it now — never
      // through the owner's master code. One small read per Worker instance (the secret), then only an HMAC.
      // A new PIN (change_pin / save_user) makes a new pass: it comes with the next request.
      if (gate.me && !gate.viaMaster && response && typeof response === 'object' && !Array.isArray(response) && response.ok === true
        && creds.action !== 'change_pin' && creds.action !== 'save_user') {
        try {
          const tok = await trustToken(adapter, gate.me);
          if (tok && tok !== creds.dev_trust) response.dev_trust = tok;
        } catch (e) { /* the pass never stops a request */ }
      }
      const counted = recordUsage(env.DB, adapter.use, new Date(), route + ':' + creds.action);
      if (ctx && ctx.waitUntil) ctx.waitUntil(counted); else await counted; // tests (no ctx) wait for it
      return json(response, 200); // business errors (ok:false) are 200, as n8n returned them
    } catch (e) {
      // v74: near the free day's limit — the apps keep it like a lost connection (sales wait in their outbox)
      if (e instanceof QuotaError) {
        const counted = recordUsage(env.DB, adapter.use, new Date(), route + ':quota');
        if (ctx && ctx.waitUntil) ctx.waitUntil(counted); else await counted;
        return json(e.response, 200);
      }
      // Only true server faults reach here. Keep the message generic (the apps map it to
      // "مشكلة في الخادم. حاول بعد قليل."). v74: the cause goes to the Worker's own log (wrangler tail / dashboard), never to the app.
      try { console.error('khair-pos fault', path, String((e && e.message) || e).slice(0, 300)); } catch (e2) { /* never in the way */ }
      return json({ ok: false, error: 'SERVER', message: 'Server error' }, 500);
    }
  },
  // v63 (Order Brad stage 3): the cron trigger of wrangler.toml (every 2 minutes) — the open Lalamove trips are read again, so a
  // driver found / goods picked up / a cancelled car reaches the order even when no app is open. Without the Lalamove keys it
  // does nothing (no D1 read); with them and no open trip, one small D1 read. The rows it read are counted only when it worked.
  async scheduled(event, env, ctx) {
    if (!env || !env.DB) return;
    const adapter = d1Adapter(env.DB);
    const job = (async () => {
      let counted = false;
      try { const r = await handleLalaCron(adapter, env); counted = !!(r && r.synced); } catch (e) { /* tried again in 2 minutes */ }
      // v79: the evening WhatsApp reminder of the Audit harian (src/audit.js): nothing read or sent without the WhatsApp secrets
      try { const r = await auditReminderTick(adapter, env); counted = counted || !!(r && (r.sent || r.failed)); } catch (e) { /* tried again in 2 minutes */ }
      if (counted) await recordUsage(env.DB, adapter.use);
    })().catch(() => { /* never in the way */ });
    if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
  },
};
