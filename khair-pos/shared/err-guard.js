/* v81 (staff 2026-12-08: «Sometimes the application suddenly crashes or stops working»): KErr — an unexpected error in the page no
   longer passes silently. The person sees a calm green-grey bar ("Ada gangguan kecil — data Anda aman", one tap reloads the screen; the
   cart and the outbox are kept on the device), and the owner gets one line in Aktivitas (kind app_error) with the app, the screen, the
   version and the error — at most 5 a day from one device, the same error once, never personal data or anything typed.
   The message is reduced to plain words before it leaves (letters, digits, . , : ' ( ) / _ -), and words such as "window." are broken
   up: the server's code-attempt guard (backend/process.js scanCodeAttempt) must never mistake an error text for an attack.
   Use: KErr.init({ app: 'kasir', version: APP_VERSION, view: () => S.view, send: data => api('report_error', data) }). */
(function () {
  'use strict';
  const DAY_KEY = 'kerr.day', MAX_A_DAY = 5;
  const cfg = { app: '', version: '', view: null, send: null, lang: () => (document.documentElement.lang || 'id') };
  const seen = new Set();
  let bar = null;
  const IGNORE = /ResizeObserver loop|Script error\.?$|NO_SESSION|AbortError|The play\(\) request|NotAllowedError|Load failed|Failed to fetch|NetworkError|cancelled|canceled/i;
  function plain(msg) {
    let s = String(msg == null ? '' : msg).replace(/\s+/g, ' ');
    s = s.replace(/[^\p{L}\p{N} .,:'()_/-]/gu, ' ');
    s = s.replace(/\b(document|window|globalThis|self|eval|function|require|import|javascript|script)\b/gi, w => w[0] + '_' + w.slice(1));
    return s.replace(/ {2,}/g, ' ').trim().slice(0, 240);
  }
  function today() { return new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10); }
  function budget() {
    try {
      const o = JSON.parse(localStorage.getItem(DAY_KEY) || '{}');
      if (o.d !== today()) return { d: today(), n: 0 };
      return o;
    } catch (e) { return { d: today(), n: 0 }; }
  }
  function spend(b) { try { localStorage.setItem(DAY_KEY, JSON.stringify({ d: b.d, n: b.n + 1 })); } catch (e) { } }
  function txt(id) {
    const ar = String(cfg.lang()).slice(0, 2) === 'ar';
    return ({ msg: ar ? 'حدث خلل بسيط — بياناتك محفوظة.' : 'Ada gangguan kecil — data Anda aman.', reload: ar ? 'إعادة التحميل' : 'Muat ulang', close: ar ? 'إغلاق' : 'Tutup' })[id];
  }
  function showBar() {
    if (bar && document.body.contains(bar)) return;
    bar = document.createElement('div');
    bar.id = 'kerr-bar';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));z-index:2147483000;background:#1F2937;color:#fff;border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:center;box-shadow:0 8px 24px rgba(0,0,0,.25);font:600 14px/1.3 system-ui,sans-serif;max-width:calc(100vw - 24px)';
    const span = document.createElement('span'); span.textContent = txt('msg');
    const rl = document.createElement('button'); rl.type = 'button'; rl.id = 'kerr-reload'; rl.textContent = txt('reload');
    rl.style.cssText = 'background:#10B981;color:#fff;border:0;border-radius:8px;padding:8px 12px;font:800 14px system-ui,sans-serif;cursor:pointer';
    rl.onclick = () => { try { location.reload(); } catch (e) { } };
    const x = document.createElement('button'); x.type = 'button'; x.id = 'kerr-close'; x.setAttribute('aria-label', txt('close')); x.textContent = '×';
    x.style.cssText = 'background:transparent;color:#fff;border:0;font:800 20px system-ui;cursor:pointer;padding:0 4px';
    x.onclick = () => { if (bar) bar.remove(); bar = null; };
    bar.append(span, rl, x);
    (document.body || document.documentElement).appendChild(bar);
  }
  function handle(err, file) {
    try {
      if (err && typeof err.code === 'string') return; // the app's own answers (offline, refused, a server fault): shown where they happen
      if (file && /^(chrome|moz|safari)-extension:/.test(String(file))) return;
      const raw = err && err.message ? err.message : String(err == null ? '' : err);
      if (!raw || IGNORE.test(raw)) return;
      const msg = plain(raw + (err && err.stack ? ' @ ' + String(err.stack).split('\n').slice(1, 3).map(l => (l.match(/([\w$]+)\s*\(|at ([\w$.]+)/) || [])[1] || '').filter(Boolean).join(' < ') : ''));
      if (!msg || seen.has(msg)) return;
      seen.add(msg);
      showBar();
      const b = budget();
      if (b.n >= MAX_A_DAY || typeof cfg.send !== 'function') return;
      spend(b);
      let view = '';
      try { view = cfg.view ? String(cfg.view() || '') : ''; } catch (e) { }
      Promise.resolve().then(() => cfg.send({ app: cfg.app, view: view.replace(/[^a-z0-9_-]/gi, '').slice(0, 30), version: String(cfg.version).slice(0, 30), message: msg })).catch(() => { });
    } catch (e) { /* the guard itself never throws */ }
  }
  window.addEventListener('error', e => { if (e && (e.error || e.message)) handle(e.error || e.message, e.filename); });
  window.addEventListener('unhandledrejection', e => handle(e && e.reason));
  window.KErr = {
    init(o) { Object.assign(cfg, o || {}); },
    plain,
    _handle: handle,
  };
})();
