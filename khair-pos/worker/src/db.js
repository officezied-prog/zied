// D1 data layer: reproduces the live n8n loaders ("Get X" nodes) and writers ("Upsert X").
//
// Adapter contract (works for both Cloudflare D1 and the node:sqlite test shim):
//   adapter.all(sql, params) -> row[]            (SELECT; may be sync or a Promise)
//   adapter.run(sql, params) -> { lastInsertRowid, changes }   (INSERT/UPDATE)
// db.js always `await`s, so a synchronous shim (returning plain values) works unchanged.
import { TABLES, BOOL_COLS, OPS_TABLE } from '../tables.js';

const SENTINEL_NONE = '__none__';
// v75: the top of every "from this day on" range. SQLite reads `col >= ? ORDER BY id` by scanning the WHOLE table in id order
// (an open range never uses the column's index there); `col >= ? AND col <= HIGH` goes through the index and reads only the
// rows in range. Every value these ranges compare (dates, ISO times: digits first) sorts below it.
export const HIGH = '~';

// --- value coercion -------------------------------------------------------
// n8n returns boolean columns as real true/false; D1 stores them as 0/1. Convert on the way
// out so process.js boolean checks (x === true, u.active !== false) behave as under n8n.
function coerceOut(table, row) {
  const bools = BOOL_COLS[table] || [];
  for (const c of bools) {
    const v = row[c];
    if (v === 1) row[c] = true;
    else if (v === 0) row[c] = false;
    // null / undefined left as-is (an unset boolean stays null, same as n8n)
  }
  return row;
}
// On write: booleans -> 1/0; a JS object for a string column -> JSON (process already
// stringifies JSON columns, this is only defensive). SQLite/D1 bind primitives only.
function toDb(table, col, v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

// --- loaders --------------------------------------------------------------
// Each entry mirrors one live "Get X" node: same table, same filter, same AND/OR.
// Range comparisons on YYYY-MM-DD strings are lexicographic in both n8n and SQLite, so an
// inverted sentinel range (from '9999-12-31' > to '0000-01-01') returns nothing — matching
// n8n exactly for actions that don't need that range.
// v38 (owner 2026-10-12: stay on the free Cloudflare plan; 1,856 products are coming): the frequent polls — the approvals
// inbox every minute, the sales / activity refreshes, the device ping — never read the two big tables (every product,
// every customer), which they do not use. Fewer D1 rows read per day and less CPU per request; test/light-polls.test.js
// proves each of these answers (and writes) exactly the same with and without them.
export const LIGHT_ACTIONS = ['list_approvals', 'check_approval', 'get_sales', 'list_activity', 'device_ping', 'list_purchases', 'cost_history'];
export function loaderSpecs(req, opts = {}) {
  const data = (req && req.data) || {};
  const inReturnOrSale = ['request_return', 'get_sale'].indexOf(req.action) >= 0;
  const isD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s == null ? '' : s));
  const saleInvoice = inReturnOrSale && data.kind !== 'pemasok' ? String(data.invoice_no || SENTINEL_NONE) : req.invoice_no;
  const photoId = req.action === 'request_return' ? String(data.photo_id || SENTINEL_NONE) : req.photo_id;
  const purchaseNo = req.action === 'request_return' && data.kind === 'pemasok' ? String(data.purchase_no || SENTINEL_NONE) : req.purchase_no;
  const returnsRef = inReturnOrSale ? String((data.kind === 'pemasok' ? data.purchase_no : data.invoice_no) || SENTINEL_NONE) : SENTINEL_NONE;
  const retFrom = req.action === 'list_returns' && isD(data.from) ? data.from : (['daily_report', 'profit_loss'].indexOf(req.action) >= 0 ? req.from : '9999-12-31');
  const retTo = req.action === 'list_returns' && isD(data.to) ? data.to : (['daily_report', 'profit_loss'].indexOf(req.action) >= 0 ? req.to : '0000-01-01');
  // v36: the price-correction history (koreksi + its refunds / consultations, decided or not) for the actions that report on it.
  // Before, only pending approvals were loaded, so list_corrections and the daily report's corrections block saw nothing decided.
  const corrHistory = ['list_corrections', 'daily_report', 'profit_loss'].indexOf(req.action) >= 0 ? 1 : 0;
  const discApproval = String(data.discount_approval_id || SENTINEL_NONE);

  const eq = (table, col, val) => ({ table, sql: `SELECT * FROM ${table} WHERE ${col} = ? ORDER BY id`, params: [val] });
  const range = (table, col, from, to) => ({ table, sql: `SELECT * FROM ${table} WHERE ${col} >= ? AND ${col} <= ? ORDER BY id`, params: [from, to] });
  const all = (table) => ({ table, sql: `SELECT * FROM ${table} ORDER BY id`, params: [] });

  // v36: the tamper photos are read only by the two actions that need them (no extra read on every request).
  const tamper = {};
  if (req.action === 'report_tamper' && /^TS[A-Z0-9]{8,20}$/.test(String(data.shot_id || ''))) tamper['Get Tamper Shot'] = eq('pos_tamper_shots', 'shot_id', String(data.shot_id));
  // (each row carries its small photo: read at most the 30 newest, of one person when the owner asks for one)
  if (req.action === 'list_tamper_shots') {
    const nm = String(data.name || '').trim().toLowerCase();
    tamper['Get Tamper Shots'] = nm
      ? { table: 'pos_tamper_shots', sql: 'SELECT * FROM pos_tamper_shots WHERE lower(user) = ? ORDER BY id DESC LIMIT 30', params: [nm] }
      : { table: 'pos_tamper_shots', sql: 'SELECT * FROM pos_tamper_shots ORDER BY id DESC LIMIT 30', params: [] };
  }

  return {
    ...tamper,
    ...(req.action === 'finance_position' ? financeSpecs(data) : {}), // v67
    ...(req.action === 'stock_report' ? stockSpecs(data) : {}), ...(req.action === 'cost_history' ? costLogSpec(data) : {}), // v86
    'Get Users': all('pos_users'),
    'Get Settings': all('pos_settings'),
    ...(!opts.full && LIGHT_ACTIONS.indexOf(req.action) >= 0 ? {} : { 'Get Products': all('pos_products'), 'Get Customers': all('pos_customers') }),
    'Get Devices': all('pos_devices'),
    // v38: yesterday's and today's D1 use (UTC days) — read only by the owner's approvals poll, which shows it. v75: only for
    // that action, and only the two counters it shows (four rows through the (api, month) index — the table also holds a
    // per-action counter row for every action of every day since v74, and the old reads scanned it whole on EVERY request)
    ...(req.action === 'list_approvals' ? { 'Get D1 Usage': {
      table: 'pos_api_usage',
      sql: "SELECT * FROM pos_api_usage WHERE api IN ('d1_read', 'd1_write') AND month >= ? AND month <= ? ORDER BY id",
      params: [new Date(Date.now() - 86400000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)],
    } } : {}),
    'Get Sale By Client': eq('pos_sales', 'client_id', req.client_id),
    // v81: an expense / customer payment already recorded under the form's client id (sent again after a lost answer)
    'Get Expense By Client': eq('pos_expenses', 'client_id', req.exp_client || SENTINEL_NONE),
    'Get Payment By Client': eq('pos_payments', 'client_id', req.pay_client || SENTINEL_NONE),
    // v68: the day's last invoice number and its count (the next one is N + 1) — one indexed aggregate, only for a new sale
    'Get Day Seq': { table: 'pos_sales', sql: 'SELECT COALESCE(MIN(id), 0) AS id, MAX(day_seq) AS mx, COUNT(*) AS n FROM pos_sales WHERE sale_date = ?', // (an id: process.js keeps rows with one)
      params: [req.action === 'save_sale' && /^\d{4}-\d{2}-\d{2}$/.test(String(data.sale_date || '')) ? String(data.sale_date) : '0000-00-00'] },
    'Get Sale By Invoice': eq('pos_sales', 'invoice_no', saleInvoice),
    'Get Items By Invoice': eq('pos_sale_items', 'invoice_no', saleInvoice),
    'Get Photo': eq('pos_photos', 'photo_id', photoId),
    'Get Pay Photo': eq('pos_photos', 'photo_id', req.pay_photo_id || SENTINEL_NONE), // v68: a goods-in's drawer payment photo
    'Get Open Shifts': eq('pos_shifts', 'status', 'open'),
    'Get Purchase By No': eq('pos_purchases', 'purchase_no', purchaseNo),
    // v65: for the owner / manager / accountant at bootstrap — the goods-in notes not confirmed yet (the last 30 days) and the
    // ones bought on credit whose agreed date is near or past (a handful of rows; the light polls never read them).
    // v75 (2026-10-27 read 2,477,882 rows for 13 sales): only bootstrap shows them, so only bootstrap runs them — the open
    // range (`>= ?`) scanned every goods-in line (573) on EVERY request, polls included; the closed range uses the date index.
    ...(req.action === 'bootstrap' ? {
      'Get Unchecked Purchases': {
        table: 'pos_purchases',
        sql: "SELECT * FROM pos_purchases WHERE purchase_date >= ? AND purchase_date <= ? AND (check_status IS NULL OR check_status = '') ORDER BY id",
        params: [req.check_since, HIGH],
      },
      'Get Due Purchases': {
        table: 'pos_purchases',
        sql: "SELECT * FROM pos_purchases WHERE pay_status = 'tempo' AND due_date <= ? ORDER BY id",
        params: [req.due_until],
      },
    } : {}),
    'Get Party Sales': eq('pos_sales', 'customer_id', req.party_cid),
    'Get Party Purchases': eq('pos_purchases', 'supplier', req.party_supplier),
    'Get Returns By Ref': eq('pos_returns', 'ref', returnsRef),
    'Get Range Sales': range('pos_sales', 'sale_date', req.from, req.to),
    'Get Range Items': range('pos_sale_items', 'sale_date', req.from, req.to),
    'Get Range Payments': range('pos_payments', 'pay_date', req.pay_from, req.pay_to),
    'Get Range Purchases': range('pos_purchases', 'purchase_date', req.pu_from || req.from, req.pu_to || req.to), // v72: pu_from — list_purchases
    'Get Range Expenses': range('pos_expenses', 'expense_date', req.from, req.to),
    // v36: the expense an expense_check approval belongs to (decide_approval marks it checked / rejected)
    'Get Expense By Request': eq('pos_expenses', 'request_id', req.action === 'decide_approval' ? req.approval_id : SENTINEL_NONE),
    'Get Range Shifts': range('pos_shifts', 'shift_date', req.shift_from, req.shift_to),
    'Get Range Repacks': range('pos_repacks', 'repack_date', req.from, req.to),
    'Get Recent Repacks': { table: 'pos_repacks', sql: 'SELECT * FROM pos_repacks WHERE repack_date >= ? AND repack_date <= ? ORDER BY id', params: [req.rp_from || '9999-12-31', HIGH] },
    // v50: the repacks being packed now (started, not yet confirmed) — read only where they are shown or checked; one by id to confirm
    'Get Open Repacks': eq('pos_repacks', 'status', ['bootstrap', 'repack_start', 'repack'].indexOf(req.action) >= 0 ? 'proses' : SENTINEL_NONE),
    'Get Repack By Id': eq('pos_repacks', 'repack_id', req.action === 'repack_finish' ? String(data.repack_id || SENTINEL_NONE) : SENTINEL_NONE),
    'Get Range Activity': range('pos_activity', 'act_date', req.act_from, req.act_to),
    'Get Invoice Changes': { table: 'pos_activity', sql: "SELECT * FROM pos_activity WHERE kind IN ('ubah_faktur', ?) AND act_date >= ? AND act_date <= ? ORDER BY id", params: [req.chg_kind2 || '__none__', req.chg_from || '9999-12-31', req.chg_to || '0000-01-01'] },
    'Get Range Returns': range('pos_returns', 'return_date', retFrom, retTo),
    // OR filters (n8n omits matchType → "anyCondition"): load all pending approvals PLUS the
    // specific ones referenced by id (a decided discount approval is not pending but is still
    // needed), and party payments for this customer OR this supplier.
    'Get Approvals': {
      table: 'pos_approvals',
      // v38: + the repack request with this client id (a resend returns it even after it was decided). v75: the same rows as
      // one UNION of index lookups (status, request_id, kind, client_id) — the OR form scanned every approval ever made on
      // every request; the history part costs nothing when it is off (its `? = 1` is checked once, before any row is read).
      sql: 'SELECT * FROM pos_approvals WHERE status = ?'
        + ' UNION SELECT * FROM pos_approvals WHERE request_id IN (?, ?)'
        + " UNION SELECT * FROM pos_approvals WHERE ? = 1 AND kind IN ('koreksi', 'refund', 'konsultasi')"
        + " UNION SELECT * FROM pos_approvals WHERE client_id = ? AND +kind = 'repack'" // (+: by client id, not every repack)
        + ' ORDER BY id',
      params: ['pending', req.approval_id, discApproval, corrHistory, req.approval_client || SENTINEL_NONE],
    },
    'Get Party Payments': {
      table: 'pos_payments',
      sql: 'SELECT * FROM pos_payments WHERE customer_id = ? OR supplier = ? ORDER BY id',
      params: [req.party_cid, req.party_supplier],
    },
    'Get Bank Lines': {
      table: 'pos_bank_lines',
      sql: 'SELECT * FROM pos_bank_lines WHERE account_id = ? AND period = ? ORDER BY id',
      params: [req.bank_account, req.bank_period],
    },
  };
}

// v86 (owner 2026-12-30: the inventory report — opening stock, in, sold, balance): every movement from the period's first day until
// now, summed per product in SQL (`aft` = after the period's last day): a few rows per product back, whatever was sold. Read only by
// stock_report; shared/stock-moves.js puts them together. The cancelled sales come line by line (few) with the day they were cancelled.
function stockSpecs(data) {
  const isD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s == null ? '' : s));
  const from = isD(data.from) ? String(data.from) : '9999-12-31', to = isD(data.to) ? String(data.to) : '9999-12-31';
  const since = from === '9999-12-31' ? from : new Date(Date.parse(from + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10); // voided_at is a UTC instant
  return {
    'Get Stk Purchases': { table: 'pos_purchases', params: [to, from, HIGH],
      sql: "SELECT MIN(id) AS id, product_id, CASE WHEN purchase_date > ? THEN 1 ELSE 0 END AS aft, supplier_kind AS k, SUM(qty) AS q FROM (SELECT id, product_id, purchase_date, qty, CASE UPPER(TRIM(COALESCE(supplier, ''))) WHEN 'KEMAS ULANG' THEN 'kemas' WHEN 'STOK OPNAME' THEN 'adj' WHEN 'PENYESUAIAN STOK' THEN 'adj' ELSE CASE WHEN match_status = 'retur' THEN 'retur' ELSE 'in' END END AS supplier_kind FROM pos_purchases WHERE purchase_date >= ? AND purchase_date <= ?) GROUP BY product_id, aft, k" },
    'Get Stk Items': { table: 'pos_sale_items', params: [to, from, HIGH],
      sql: 'SELECT MIN(id) AS id, product_id, CASE WHEN sale_date > ? THEN 1 ELSE 0 END AS aft, SUM(qty) AS q FROM pos_sale_items WHERE sale_date >= ? AND sale_date <= ? GROUP BY product_id, aft' },
    'Get Stk Voids': { table: 'pos_sale_items', params: [since],
      sql: "SELECT i.id AS id, i.product_id AS product_id, i.qty AS q, i.sale_date AS sd, s.voided_at AS vat FROM pos_sales s JOIN pos_sale_items i ON i.invoice_no = s.invoice_no WHERE s.status = 'void' AND COALESCE(NULLIF(s.voided_at, ''), s.sale_date) >= ? ORDER BY i.id" },
    'Get Stk Returns': { table: 'pos_returns', params: [from, HIGH],
      sql: "SELECT id, return_date, lines FROM pos_returns WHERE return_date >= ? AND return_date <= ? AND status = 'approved' AND COALESCE(kind, '') != 'pemasok' ORDER BY id" },
  };
}
/** v86: a product's cost changes (newest first), or every change between two days. */
function costLogSpec(data) {
  const isD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s == null ? '' : s));
  return { 'Get Cost Log': Number(data.product_id) > 0
    ? { table: 'pos_cost_log', sql: 'SELECT * FROM pos_cost_log WHERE product_id = ? ORDER BY id DESC LIMIT 200', params: [Number(data.product_id)] }
    : { table: 'pos_cost_log', sql: 'SELECT * FROM pos_cost_log WHERE log_date >= ? AND log_date <= ? ORDER BY id DESC LIMIT 1000', params: [isD(data.from) ? String(data.from) : '9999-12-31', isD(data.to) ? String(data.to) : '0000-01-01'] } };
}

// v67 (owner 2026-10-20, majoo screenshots: «اضف هذه المميزات»): the Keuangan screen's sums (process.js finance_position), read only by
// that action and only as aggregates — SUM … GROUP BY over the indexed date columns, a handful of rows back whatever the size of
// the tables. Money on a store account since its opening balance (pos_settings 'acct_opening' = {account_id: {date, …}}) is joined
// to that date in SQL (json_each), so each account is read from its own date only. Supplier balances are all-time by nature
// (goods-in − payments per supplier, as party_ledger), grouped by supplier.
function financeSpecs(data) {
  const isD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s == null ? '' : s));
  const from = isD(data.from) ? String(data.from) : '9999-12-31', to = isD(data.to) ? String(data.to) : '0000-01-01';
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  // the Jakarta days from..to as UTC instants (approvals keep decided_at in UTC ISO)
  const utc = (d, h) => (isD(d) && d !== '9999-12-31' && d !== '0000-01-01' ? new Date(Date.parse(d + 'T00:00:00Z') + h * 3600000).toISOString() : d);
  const OPEN = "WITH o AS (SELECT j.key AS acc, json_extract(j.value, '$.date') AS d FROM pos_settings s, json_each(CASE WHEN json_valid(s.svalue) THEN s.svalue ELSE '{}' END) j WHERE s.skey = 'acct_opening') ";
  const METHOD = "CASE WHEN payment_method IN ('transfer', 'qris', 'kartu') THEN payment_method ELSE 'tunai' END";
  const PAID = 'SUM(MIN(COALESCE(paid_amount, 0), COALESCE(total, 0)))';
  return {
    'Get Fin Sales': { table: 'pos_sales', params: [from, to],
      sql: `SELECT MIN(id) AS id, ${METHOD} AS m, COALESCE(account_id, '') AS acc, CASE WHEN COALESCE(shift_id, '') = '' THEN 0 ELSE 1 END AS drawer, COUNT(*) AS n, ${PAID} AS amt FROM pos_sales WHERE sale_date >= ? AND sale_date <= ? AND COALESCE(status, '') != 'void' AND COALESCE(payment_method, '') != 'campur' GROUP BY m, acc, drawer` },
    'Get Fin Split Sales': { table: 'pos_sales', params: [from, to],
      sql: "SELECT id, sale_date, account_id, shift_id, payment_method, pay_parts, paid_amount, total FROM pos_sales WHERE sale_date >= ? AND sale_date <= ? AND payment_method = 'campur' AND COALESCE(status, '') != 'void' ORDER BY id" },
    'Get Fin Pays': { table: 'pos_payments', params: [from, to],
      sql: "SELECT MIN(id) AS id, CASE WHEN direction = 'out' THEN 'out' ELSE 'in' END AS dir, COALESCE(party_type, '') AS pt, COALESCE(method, '') AS m, COALESCE(account_id, '') AS acc, CASE WHEN note LIKE '%[dari kas]%' THEN 1 ELSE 0 END AS kas, COUNT(*) AS n, SUM(amount) AS amt FROM pos_payments WHERE pay_date >= ? AND pay_date <= ? GROUP BY dir, pt, m, acc, kas" },
    'Get Fin Expenses': { table: 'pos_expenses', params: [from, to],
      sql: "SELECT MIN(id) AS id, COALESCE(paid_from, '') AS pf, COUNT(*) AS n, SUM(amount) AS amt FROM pos_expenses WHERE expense_date >= ? AND expense_date <= ? GROUP BY pf" },
    'Get Fin Acct Sales': { table: 'pos_sales', params: [today],
      sql: OPEN + "SELECT MIN(x.id) AS id, o.acc AS acc, COUNT(*) AS n, SUM(MIN(COALESCE(x.paid_amount, 0), COALESCE(x.total, 0))) AS amt FROM o JOIN pos_sales x ON x.sale_date >= o.d AND x.sale_date <= ? AND x.account_id = o.acc WHERE x.payment_method = 'transfer' AND COALESCE(x.status, '') != 'void' GROUP BY o.acc" },
    'Get Fin Acct Split Sales': { table: 'pos_sales', params: [today],
      sql: OPEN + "SELECT x.id, x.sale_date, x.account_id, x.shift_id, x.payment_method, x.pay_parts, x.paid_amount, x.total FROM o JOIN pos_sales x ON x.sale_date >= o.d AND x.sale_date <= ? AND x.account_id = o.acc WHERE x.payment_method = 'campur' AND COALESCE(x.status, '') != 'void' ORDER BY x.id" },
    'Get Fin Acct Pays': { table: 'pos_payments', params: [today],
      sql: OPEN + "SELECT MIN(p.id) AS id, o.acc AS acc, CASE WHEN p.direction = 'out' THEN 'out' ELSE 'in' END AS dir, COUNT(*) AS n, SUM(p.amount) AS amt FROM o JOIN pos_payments p ON p.pay_date >= o.d AND p.pay_date <= ? AND p.account_id = o.acc WHERE p.method IN ('transfer', 'qris') GROUP BY o.acc, dir" },
    'Get Fin Supplier Notes': { table: 'pos_purchases', params: [],
      sql: "SELECT MIN(id) AS id, COALESCE(supplier, '') AS supplier, COUNT(DISTINCT purchase_no) AS n, SUM(total) AS amt, MAX(purchase_date) AS last FROM pos_purchases GROUP BY COALESCE(supplier, '')" },
    'Get Fin Supplier Pays': { table: 'pos_payments', params: [],
      sql: "SELECT MIN(id) AS id, supplier, COUNT(*) AS n, SUM(amount) AS amt FROM pos_payments WHERE direction = 'out' AND supplier > '' GROUP BY supplier" },
    'Get Fin Returns': { table: 'pos_returns', params: [from, to],
      sql: "SELECT * FROM pos_returns WHERE return_date >= ? AND return_date <= ? AND status = 'approved' AND COALESCE(kind, '') != 'pemasok' ORDER BY id" },
    'Get Fin Collected': { table: 'pos_approvals', params: [utc(from, -7), utc(to, 17)],
      sql: "SELECT MIN(id) AS id, COUNT(*) AS n, SUM(total) AS amt FROM pos_approvals WHERE status = 'approved' AND kind = 'konsultasi' AND decided_at >= ? AND decided_at < ?" },
  };
}

// Run a {nodeName: {table, sql, params}} spec map and return nodeName -> row[] (booleans
// coerced). Reads are independent, so they run concurrently. Shared by every workflow.
export async function execSpecs(adapter, specs) {
  if (adapter.tables) {
    try { return await execKept(adapter, specs); } catch (e) {
      if (e && e.code === 'QUOTA') throw e;
      // anything else in the kept-tables path: this request reads the plain way below (the cache never stops the shop)
    }
  }
  const names = Object.keys(specs);
  // v39 (free Cloudflare plan: at most 50 D1 queries per request): with a batching adapter every read of this request goes
  // to D1 in ONE call (the loaders alone were 29 queries, so a 10-item sale passed the limit).
  if (adapter.batch && names.length > 1) {
    const res = await adapter.batch(names.map((name) => ({ sql: specs[name].sql, params: specs[name].params, kind: 'all' })));
    return Object.fromEntries(names.map((name, i) => [name, (res[i] || []).map((r) => coerceOut(specs[name].table, r))]));
  }
  const results = await Promise.all(names.map(async (name) => {
    const { table, sql, params } = specs[name];
    const rows = await adapter.all(sql, params);
    return [name, (rows || []).map((r) => coerceOut(table, r))];
  }));
  return Object.fromEntries(results);
}

// v74 (src/tablecache.js): the tables read whole come from the Worker's memory while their version is unchanged. One D1 call
// in the usual case — the versions (+ today's reads, for the quota guard) together with every other read of the request; a
// second call only for a kept table that changed since (read together with its version, one snapshot).
async function execKept(adapter, specs) {
  const tc = adapter.tables, names = Object.keys(specs);
  const whole = names.filter((n) => tc.covers(specs[n])), rest = names.filter((n) => whole.indexOf(n) < 0);
  const tables = [...new Set(whole.map((n) => specs[n].table))];
  const { v, res } = await tc.versions(tables, rest.map((n) => ({ sql: specs[n].sql, params: specs[n].params, kind: 'all' })));
  tc.guard(v);
  const out = {};
  rest.forEach((n, i) => { out[n] = (res[i] || []).map((r) => coerceOut(specs[n].table, r)); });
  const stale = tables.filter((t) => !tc.fresh(t, v));
  if (stale.length) {
    const again = await tc.versions(stale, stale.map((t) => ({ sql: `SELECT * FROM ${t} ORDER BY id`, params: [], kind: 'all' })));
    stale.forEach((t, i) => tc.keep(t, again.res[i] || [], again.v));
    if (!again.v.epoch) { // no versions at all (cannot happen once pos_meta exists): this request uses what it just read
      for (const n of whole) out[n] = (again.res[stale.indexOf(specs[n].table)] || []).map((r) => coerceOut(specs[n].table, Object.assign({}, r)));
      return out;
    }
  }
  for (const n of whole) out[n] = tc.rows(specs[n].table).map((r) => coerceOut(specs[n].table, r));
  return out;
}

// Small SQL builders reused by each workflow's loader specs.
export const Q = {
  all: (table) => ({ table, sql: `SELECT * FROM ${table} ORDER BY id`, params: [] }),
  eq: (table, col, val) => ({ table, sql: `SELECT * FROM ${table} WHERE ${col} = ? ORDER BY id`, params: [val] }),
  range: (table, col, from, to) => ({ table, sql: `SELECT * FROM ${table} WHERE ${col} >= ? AND ${col} <= ? ORDER BY id`, params: [from, to] }),
  // v75: closed at HIGH so the column's index is used (an open `>= ?` scanned the whole table, see HIGH)
  gte: (table, col, from) => ({ table, sql: `SELECT * FROM ${table} WHERE ${col} >= ? AND ${col} <= ? ORDER BY id`, params: [from, HIGH] }),
};

// POS loaders.
export async function loadNodes(adapter, req) {
  const nodes = await execSpecs(adapter, loaderSpecs(req));
  nodes['Parse Request'] = [req];
  return nodes;
}

// Build the n8n-style `$` accessor over a loaded nodes map (same shape the harness uses).
export function makeAccessor(nodes) {
  return (name) => ({
    first: () => ({ json: (nodes[name] || [{}])[0] }),
    all: () => (nodes[name] || []).map((j) => ({ json: j })),
  });
}

// --- writer ---------------------------------------------------------------
// Mirrors the per-table Ops/Has/Upsert chain: for each ops row, _id === -1 inserts a new
// row, otherwise updates the row with that id. Only known columns present in the row are
// written (process emits full rows for updates, partial for inserts). Returns the written
// rows (with ids) per ops key, which Finalize uses to fill new customer/product/payment ids.
export async function applyOps(adapter, ops, opsMap = OPS_TABLE, pre = []) {
  // v39: every write of the request is prepared first, then sent in ONE D1 batch (one call, one transaction: all or
  // nothing) when the adapter can batch; otherwise one by one, as before.
  // v78: `pre` = statements that go FIRST in the same batch ({ sql, params }: a cancelled sale leaving its drawer, src/core.js)
  const plan = [];
  for (const [key, table] of Object.entries(opsMap)) {
    const rows = (ops && ops[key]) || [];
    if (!rows.length) continue;
    const known = Object.keys(TABLES[table]);
    for (const row of rows) {
      const cols = known.filter((c) => row[c] !== undefined);
      const vals = cols.map((c) => toDb(table, c, row[c]));
      const isInsert = row._id === undefined || row._id === null || row._id === -1;
      let sql = null, params = null;
      if (isInsert) sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, params = vals;
      else if (cols.length) sql = `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, params = [...vals, Number(row._id)];
      plan.push({ key, table, row, cols, isInsert, sql, params });
    }
  }
  const stmts = plan.filter((p) => p.sql);
  const first = (pre || []).filter((q) => q && q.sql);
  let results;
  if (adapter.batch && stmts.length + first.length > 1) {
    results = (await adapter.batch(first.map((q) => ({ sql: q.sql, params: q.params || [], kind: 'run' }))
      .concat(stmts.map((p) => ({ sql: p.sql, params: p.params, kind: 'run' }))))).slice(first.length);
  } else {
    for (const q of first) await adapter.run(q.sql, q.params || []);
    results = []; for (const p of stmts) results.push(await adapter.run(p.sql, p.params));
  }
  stmts.forEach((p, i) => { p.res = results[i]; });
  const upserts = {};
  for (const p of plan) {
    const id = p.isInsert ? Number(p.res && p.res.lastInsertRowid) : Number(p.row._id);
    // Echo the written row (with its id) for Finalize; booleans back to true/false.
    const out = { id };
    for (const c of p.cols) out[c] = p.row[c];
    coerceOut(p.table, out);
    (upserts[p.key] = upserts[p.key] || []).push(out);
  }
  return upserts;
}
