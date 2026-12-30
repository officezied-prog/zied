# Khair Mart POS — API contract

Frontend: static `khair-pos/index.html` (GitHub Pages).
Backend: one n8n workflow, `POST https://ziedapp.app.n8n.cloud/webhook/khair-pos`
(JSON in, JSON out, CORS allowed for `https://officezied-prog.github.io`).
Data lives in n8n data tables (prefix `pos_`), which the AI agents also read.

## Request envelope

```json
{
  "action": "save_sale",
  "key": "<store key, entered once per device>",
  "user": "Siti",
  "pin_hash": "<sha256 hex of `${key}:${user.toLowerCase()}:${pin}`>",
  "data": { }
}
```

Every response is `{ "ok": true, ... }` or `{ "ok": false, "error": "CODE", "message": "human text" }`.
Error codes: `BAD_KEY`, `BAD_PIN`, `NO_USERS`, `FORBIDDEN` (role), `INVALID` (bad data), `NOT_FOUND`, `SERVER`.

Roles: `owner` (everything), `kasir` (sell, customers, payments, purchases, products read-only;
never receives `cost_price`, `total_cost`, `profit`, `line_profit`, `cost` fields).

## Actions

| action | who | data | response |
|---|---|---|---|
| `users` | key only (no user/pin) | – | `users: [{name, role}]` (empty ⇒ show setup) |
| `setup` | key only, only while no users exist | `{owner_name, pin_hash}` | `user: {name, role:"owner"}` |
| `login` | any | – | `user: {name, role}` |
| `bootstrap` | any | – | `products[], customers[], settings{}, users[{name,role,active}], server_time` |
| `save_sale` | any | see Sale below | `invoice_no, sale: {...}, stock: [{product_id, stock}], duplicate: bool` |
| `void_sale` | owner | `{invoice_no, reason}` | `sale` |
| `save_product` | owner | Product (with `id` to update; `stock` only used on create). Shelf life (v21): `size`, `weight` (free text ≤ 40), and either `exp_date` (YYYY-MM-DD, soonest upcoming expiry) or `exp_none: true` for items that never expire (gelas, madu, …) | `product` |
| `import_products` | owner | `{rows: [Product without id]}` upsert by `sku`, else by exact `name` | `created, updated` |
| `stock_adjust` | owner | `{product_id, new_stock, reason}` | `product` |
| `save_customer` | any | Customer (with `id` to update; `debt_balance` ignored). `name` is optional when a phone is given (default "Pelanggan " + last 4 digits). Without `id`, a customer with the same normalised phone (62…) is updated instead of duplicated. `wa_optin`, `source` (≤ 20) | `customer`, `existed` |
| `stock_count` | any except sales | `{counts: [{product_id, counted}], note}` (stock count / opname, ≤ 500 lines) | `applied, lines: [{product_id, name, unit, system, counted, diff}]`. Owner: applied now, `stock`. Others: `request_id, approval` (kind `opname`, owner decides); on approval each `diff` is added to the stock at that moment, so sales made meanwhile are kept. Every change is logged as a purchase row with supplier `STOK OPNAME` |
| `receive_payment` | any | `{customer_id, amount, method, note, pay_date}` | `payment, customer` |
| `save_purchase` | any | `{purchase_date, supplier, note, items:[{product_id, qty, cost_price, exp_date (YYYY-MM-DD) OR exp_none:true}]}`. v21: every line **must** carry an expiry — a date or `exp_none:true` (items like gelas/madu); a line with neither is rejected `INVALID`. The batch keeps its `exp_date`; the product's shown expiry becomes the soonest upcoming batch (a fresh/expired stock is replaced). | `stock: [{product_id, stock, cost_price, exp_date, exp_none}]` |
| `get_sales` | any (kasir: cost/profit stripped) | `{from: "YYYY-MM-DD", to: "YYYY-MM-DD"}` inclusive | `sales[], items[], payments[], purchases[]` |
| `save_settings` | owner | `{settings: {...}}` (merged) | `settings` |
| `save_user` | owner; manager for kasir / sales accounts only (v19) | `{name, role, pin_hash?, active}` (create or update by name) | `user` |

## Objects

**Product**: `id, sku, name, category, unit, cost_price, retail_price, wholesale_price, wholesale_min_qty, stock, min_stock, active (bool), notes`

**Customer**: `id, name, phone, type ("grosir"|"eceran"), address, notes, debt_balance, wa_optin (bool), source`

**Settings**: `store_name, address, phone, receipt_footer, paper ("58"|"80"), survey_questions: [string], wa_shop_number (shop WhatsApp to notify about new numbers), survey_voice (bool, default true)`

**Sale (request)**:
```json
{
  "client_id": "uuid generated on device (idempotency)",
  "sale_date": "YYYY-MM-DD (Asia/Jakarta)",
  "sale_time": "ISO timestamp",
  "customer_id": 12, "customer_name": "Toko Berkah", "customer_type": "grosir",
  "items": [{"product_id": 3, "qty": 2, "unit_price": 45000, "price_type": "grosir"}],
  "discount": 0,
  "payment_method": "tunai|transfer|qris|hutang",
  "paid_amount": 90000,
  "survey": [{"q": "Tahu Khair Mart dari mana?", "a": "dari TikTok"}],
  "survey_consent": true,
  "survey_transcript": "…text of the recorded survey conversation (≤ 4000 chars, stored only with survey_consent)…",
  "notes": ""
}
```
Server recomputes everything from the product table: `subtotal = Σ qty×unit_price`,
`total = subtotal − discount`, `total_cost = Σ qty×cost_price(current)`, `profit = total − total_cost`,
`debt_amount = max(0, total − paid_amount)` (only allowed when `customer_id` is set),
stock −= qty, customer `debt_balance += debt_amount`.

**Sale (stored)**: `id, invoice_no, sale_date, sale_time, cashier, customer_id, customer_name, customer_type,
subtotal, discount, total, total_cost, profit, payment_method, paid_amount, debt_amount, status ("ok"|"void"),
survey (JSON string), notes, client_id`

**Sale item**: `invoice_no, sale_date, product_id, sku, name, qty, unit_price, price_type, cost_price, line_total, line_profit, customer_name`

**Payment**: `id, pay_date, customer_id, customer_name, amount, method, note, cashier`

**Purchase line**: `id, purchase_date, supplier, product_id, name, qty, cost_price, total, note, user, photo_id`
(cost_price of the product becomes the weighted average of old stock and new stock).

## Roles (v2)

`owner` (everything), `manager` (like kasir, never sees cost/profit, but can APPROVE credit sales and
sees the approvals inbox), `kasir`. `save_user` accepts `role: "manager"`.

## Credit (hutang) approval (v2)

A sale with `debt_amount > 0` made by a `kasir` is refused with `APPROVAL_REQUIRED` unless it carries ONE of:

1. **On-site approval** — `data.approver = {user, pin_hash}` of an active owner/manager
   (`pin_hash` = sha256 of `${key}:${approver.toLowerCase()}:${pin}`), typed on the cashier device.
2. **Remote approval** — `data.approval_id` of an approval that is `approved`, has the same `client_id`
   and `customer_id`, and whose `total`/`debt_amount` are ≥ the sale's. The approval becomes `used`.

Owner/manager selling themselves need nothing extra. Stored sale gets `approved_by`.

| action | who | data | response |
|---|---|---|---|
| `request_credit` | any | the full Sale request (same fields as `save_sale`, incl. `client_id`, customer, items, paid_amount) | `request_id, approval` |
| `check_approval` | any | `{request_id}` | `approval: {request_id, status: pending/approved/rejected/used, decided_by, decided_at, note, total, debt_amount, ...}` |
| `list_approvals` | owner/manager | – | `approvals: [pending...]` |
| `decide_approval` | owner/manager | `{request_id, decision: "approved"|"rejected", note}` | `approval` |

`bootstrap` also returns `approvals_pending` (count) for owner/manager.

**Approval**: `request_id, client_id, created_at, cashier, customer_id, customer_name, customer_debt_before, total, debt_amount, summary, status, decided_by, decided_at, note`

## Photos: goods in / goods out (v2)

- **Barang masuk:** `save_purchase` requires `data.photo_id` (a photo of kind `masuk` created by the photo
  endpoint) unless setting `require_purchase_photo` is `false`. Every purchase line stores `photo_id`.
- **Barang keluar besar:** `save_sale` marks a sale `exit_photo: "required"` when `total ≥ exit_photo_min_total`
  (default 1 000 000) or any line `qty ≥ exit_photo_min_qty` (default 20); otherwise `""`.
  Response includes `exit_photo_required: bool`. When the exit photo is attached the sale gets
  `exit_photo = <photo_id>` and `exit_match = cocok | tidak_cocok | perlu_cek`.
- New settings keys: `exit_photo_min_total`, `exit_photo_min_qty`, `require_purchase_photo`.

**Photo endpoint:** `POST https://ziedapp.app.n8n.cloud/webhook/khair-pos-photo`, same envelope
(`text/plain` JSON), any role. Images: JPEG, resized on the device to max 1600 px, sent as base64
without the `data:` prefix (≈ 200–500 KB). Each call takes ~5–20 s (AI reading).

| action | data | response |
|---|---|---|
| `scan_purchase` | `{image_base64, mime}` photo of the supplier note / goods arriving | `photo_id, extracted: {supplier, date, invoice_no, items: [{name, qty, unit, unit_price, total}], total}, suggestions: [{index, product_id, product_name, score}], drive_url` |
| `scan_exit` | `{invoice_no, image_base64, mime}` photo of the printed receipt / goods leaving | `photo_id, extracted: {items: [...]}, match: {status: "cocok"|"tidak_cocok"|"perlu_cek", notes, diffs: [{name, recorded_qty, photo_qty}]}, drive_url` |
| `scan_supplier_return` | `{image_base64, mime, purchase_no?}` photo of the outgoing return note / goods going back to a supplier (v17) | `photo_id, extracted: {doc_no, supplier, date, items: [{name, qty, unit}], readable, notes}, drive_url` — stored with `kind = "retur"`, `ref = purchase_no` |
| `list_photos` | `{from, to}` | `photos: [{photo_id, kind, ref, created_at, photo_date, user, drive_url, extracted, match_status, match_notes}]` |

Photo kinds in `pos_photos.kind`: `masuk` (scan_purchase), `keluar` (scan_exit), `bayar` (scan_payment), `retur`
(scan_supplier_return, v17; before v17 supplier-return photos were stored as `masuk`). `request_return` with
`kind: "pemasok"` takes the `photo_id` of a `retur` photo; the return form fills `out_doc_no` from `extracted.doc_no`
when it is still empty.

**Stored photos (v36, Cloudflare R2 instead of Google Drive).** When the Worker has the R2 binding `PHOTOS`
(bucket `khair-mart-photos`, bound automatically by `.github/workflows/worker-deploy.yml` when the bucket exists), every
scan keeps the image exactly as uploaded under `photos/YYYY-MM/<photo_id>.<jpg|png|webp>`; the row gets
`drive_file_id = "r2:<key>"` and `drive_url = https://<worker>/webhook/khair-pos-photo/file/<photo_id>` (also in the scan
response and in `list_photos`). Without the binding `drive_url` stays empty and nothing else changes.

`GET /webhook/khair-pos-photo/file/<photo_id>` returns the image (`Content-Type` as uploaded,
`Cache-Control: private, max-age=31536000, immutable`). Credentials go in headers, never in the URL:
`X-Khair-Key` (store key), `X-Khair-User` (URI-encoded name), `X-Khair-Pin` (PIN hash or the owner's master code).
Only **owner / manager / akuntan**: `401 BAD_KEY|BAD_PIN|LOCKED`, `403 FORBIDDEN|PIN_CHANGE_REQUIRED`,
`404 NOT_FOUND` (not stored / storage off), `400 INVALID` (bad id) — JSON `{ok:false, error, message}`.
The owner app shows it with "📷 Lihat foto" (fetch → in-app viewer); any other `drive_url` opens as a plain link.

## Anti-tamper and account lock (v19)

Before cleaning, every request's raw string fields are scanned for a clear code attempt: a run of 3+ of `< > { } [ ] ; $ = | \\ \``,
or a code token (`</`, `<script`, `javascript:`, `${`, `=>`, `eval(`, `function(`, `document.`/`window.` property access, `require(`, `import(`).
A hit from a non-owner locks that account: the name is added to the setting `locked_accounts`, the response is `{error:"TAMPER", locked:true}`,
and every later action (except login/users/device_ping/change_pin/clear_tamper/report_tamper) returns `{error:"TAMPER_LOCKED", locked:true}`.
The owner is warned (`INVALID`) but never locked. `login` returns `tamper_locked` for a locked non-owner; `bootstrap` marks each locked user `tamper:true`.

| action | who | data | response |
|---|---|---|---|
| `report_tamper` | any role, sales and akuntan included (the app caught a code attempt) | `{where, kind?, sample?, shot_id?, photo_status?, photo?}` | `{ok, locked, shot_id, photo_status}` — locks a non-owner; the owner is only logged |
| `list_tamper_shots` | owner | `{name?}` | `{ok, shots:[{shot_id, at, shot_date, user, role, place, kind, sample, photo, photo_status, device}]}` — newest first, at most 30 |
| `clear_tamper` | owner | `{name}` | `{ok, user}` — removes the name from `locked_accounts` |

The three apps also detect code attempts in inputs client-side and log the user straight out to the lock screen.

**v36 (owner 2026-10-11): photo of whoever types code + sequential digits.** The apps call `report_tamper` twice with the same
`shot_id` (`TS` + 8–20 of A–Z/0–9): first at once with `photo_status:"pending"` (locks the account, writes one `pos_tamper_shots`
row and a `danger` activity entry), then with `photo` (a front-camera `data:image/jpeg;base64,…` ≤ 400,000 chars, ≤ 640 px) or the
reason there is none (`photo_status` `denied` = camera refused, `none` = no camera, `error`). The second call only fills a row
that is still `pending` and belongs to the same user (otherwise `FORBIDDEN`). `kind:"digits"` = a run of 8+ sequential / repeated
digits typed in a free-text field (detected client-side only — the server cannot tell a note from a barcode); `sample` keeps only
its digits. The photo is taken out of the request before the code scan and the 4000-character cut. The Worker creates
`pos_tamper_shots` itself on first use (no migration step).

## Protected changes: old invoices and prices (v3)

Owner's rules:

- Cancelling or fixing an old invoice needs the **owner** (personal approval).
- Changing a **wholesale (grosir) or retail price** needs the **owner or manager**.
- Changing the **cost price** (harga modal / harga masuk pertama) needs the **owner**.

All of them go through `pos_approvals`, which now also has `kind` (`credit` | `void` | `price`),
`ref` (invoice_no or product_id), `payload` (JSON string) and `approver_role` (`manager` = owner or
manager may decide, `owner` = only the owner). Every price change (direct or approved) leaves a row,
so the history of who changed which price and when is kept (`status: "auto"` when applied directly
by someone allowed to).

| action | who | data | response |
|---|---|---|---|
| `request_void` | any | `{invoice_no, reason}` | `request_id, approval` (kind `void`; approver_role `mgr_akuntan` for today's sale, `owner` for an earlier day's — v36) |
| `change_price` | any | `{product_id, retail_price?, wholesale_price?, cost_price?, reason}` (only the fields that change) | applied directly if the caller may (v87: the owner; the manager, a cost too while she sees costs): `applied: true, product, owner_told`; else `applied: false, request_id, approval, approver_role` (the manager; a cost while costs are hidden from her: the owner) |
| `decide_approval` | owner/manager (`approver_role` respected) | `{request_id, decision, note, invoice_no?}` — for kind `void` send `invoice_no: approval.ref` | `approval` (+ `sale` when a void was executed, + `product` when a price was applied, + `stock` when an `opname` count was applied) |
| `list_approvals` | owner/manager | – | `approvals: [pending...]`, each with `can_decide: bool` |

`void_sale` stays owner-only (owner can cancel directly). `save_product` stays owner-only; when it
changes prices of an existing product, an `auto` price row is logged too.
Error `NEEDS_OWNER` when a manager tries to decide an owner-only request.

To "edit" an old invoice: the void is approved, then the sale is entered again (new invoice).

## Expenses (v3)

| action | who | data | response |
|---|---|---|---|
| `save_expense` | any | `{expense_date, category, amount, note, photo_id?}` | `expense` |

`category`: `sewa` (rent), `gaji` (salary), `listrik_air` (power/water), `transport`, `iklan` (ads),
`kemasan` (packaging), `perawatan` (maintenance), `lain` (other).
`get_sales` also returns `expenses[]` (same date range; kasir/manager see them too).

**Expense**: `id, expense_date, category, amount, note, user, photo_id`

## Annual report (frontend, owner only)

`get_sales` for `YYYY-01-01..YYYY-12-31` (and the previous year for comparison). The frontend computes:

- per month: revenue (`Σ total`, status ok), cost of goods (`Σ total_cost`), gross profit, expenses, net profit, margin %;
- variance: change vs the previous month and vs the same month last year (%);
- per product: qty, revenue, cost, profit, margin %, share of total profit;
- per category and per expense category;
- year totals plus a P&L (laba rugi) summary that can be copied or printed.

## Shifts / Kas Kasir (v4)

Every kasir/manager must open a shift before selling (`SHIFT_REQUIRED` otherwise; owner exempt;
setting `require_shift`, default `true`). The server keeps running totals on the shift, so the
expected cash in the drawer is computed by the server, not the device.

| action | who | data | response |
|---|---|---|---|
| `open_shift` | any | `{opening_cash, shift_date?, note?}` | `shift` (`already: true` if one is open) |
| `cash_move` | any (own open shift) | `{type: "in"|"out", amount, note}` (note required) | `shift` |
| `close_shift` | any (own); owner/manager may pass `cashier` to close someone else's | `{counted_cash, note?, cashier?}` | `shift` with `expected_cash, counted_cash, difference` |

expected cash = opening_cash + cash_sales + cash_payments + cash_in − cash_out, where:

- `cash_sales` = Σ min(paid, total) of `tunai`/`hutang` sales;
- `cash_payments` = cash debt payments;
- `cash_out` includes expenses with `paid_from: "kas"`.

`difference` = counted − expected (negative = cash missing).

Blind count: while a shift is open, a kasir never receives `cash_sales, cash_payments, sales_total, expected_cash`.
`bootstrap` adds `shift` (mine or null) and, for owner/manager, `open_shifts[]`. `get_sales` adds `shifts[]` (by `shift_date`).

**Shift**: `shift_id, cashier, shift_date, opened_at, closed_at, status (open|closed), opening_cash, cash_sales, cash_payments, cash_in, cash_out, sales_count, sales_total, expected_cash, counted_cash, difference, moves (JSON list), note`

Sale gets `channel` (`toko|whatsapp|shopee|tiktok|tokopedia|web|lainnya`, default `toko`), `promo_code`
(uppercase A–Z 0–9 _ -, e.g. campaign code `KHAIR1111`) and `shift_id`. Expense gets `paid_from` (`kas|lain`).
Any failed request writes nothing.

## Field sales: Khair Sales (v8)

Endpoint: `POST https://ziedapp.app.n8n.cloud/webhook/khair-field` (separate workflow), same envelope and
auth as the main API (`key`, `user`, `pin_hash`). New role **`sales`** (field rep / distributor), created by
the owner with `save_user {role: "sales"}`. Sales reps use the app at `khair-pos/sales/`.

Tracking rules (privacy, UU PDP):
- GPS is recorded only between "Mulai kerja" and "Selesai kerja", which the rep presses.
- The rep gives one-time consent in the app, and the app shows a visible indicator while tracking.
- A web app cannot track while the phone is locked or the app is closed. Points are taken while the app is
  open, plus at every check-in.

| action | who | data | response |
|---|---|---|---|
| `field_bootstrap` | sales, owner, manager | – | `user, products[] (no cost fields), images_version, shops[] (mine for sales, all for owner/manager), customers[] (grosir only), day: {status: "off"|"working"|"ended", started_at, ended_at, visits_today, km_today}, orders[] (sales only: own orders of the last 30 days, with status + status_note; empty for owner/manager), settings` |
| `day_start` | sales | `{lat, lng, acc, at?}` | `day` |
| `day_end` | sales | `{lat, lng, acc, note, at?}` | `day` (with `km_today`, `visits_today`, `orders_today`) |
| `track` | sales | `{points: [{lat, lng, acc, t (ISO), speed?, battery?}]}` max 200 per call; ignored when the day is not started; a point already stored today (same `t` + position) is skipped, so a resent batch is safe | `saved, ignored` |
| `check_in` | sales | `{client_id, lat, lng, acc, shop_id?, shop: {name, owner_name, phone, address, area, type (one of the ids in `shared/shop-types.js`, e.g. perlengkapan_haji, toko_kurma, warung, grosir_sembako, minimarket, supermarket, bakery, masjid, lainnya), type_other? (own words when type is lainnya, ≤ 60), chain? (e.g. Indomaret, Superindo, ≤ 40)}; with `shop_id` a sent `shop.type`/`chain` re-categorises the shop, photo_base64? (JPEG ≤ 400 px, ≤ 45 KB of base64, stored as `photo_thumb` until Google Drive is connected), photo_consent: true, outcome (order/tertarik/tidak/tutup/sudah_pelanggan), notes, next_visit? (YYYY-MM-DD), at?}` | `visit, shop` (new shop created when `shop_id` is missing) |
| `field_order` | sales | `{client_id, shop_id, visit_id?, items: [{product_id, qty, unit_price, price_type}], notes, delivery_date?}` | `order` (status `baru`) |
| `list_field` | owner, manager | `{from, to (≤ 1 year), user?, include_tracks? (default true; tracks only for ranges ≤ 7 days), photo thumbnails only for ranges ≤ 31 days}` | `tracks[], visits[], shops[], orders[], days[]` |
| `update_order` | owner, manager | `{order_id, status: "diproses"|"dikirim"|"batal", note, invoice_no?}` | `order` |
| `set_product_image` | owner, manager | `{product_id, image_base64 (JPEG ≤ 400 px, ≤ 60 KB)}` | `ok` |
| `product_images` | any | `{ids?: [product_id]}` | `images: [{product_id, image_base64}]` |
| `link_shop` | owner, manager | `{shop_id, customer_id}` | `shop` (status `pelanggan`, linked to the customer; create the customer first with `save_customer`) |

`client_id` makes `check_in` and `field_order` idempotent: a resend returns the stored row.

`at` (ISO, optional) is when the rep actually tapped the button on the phone. The app sends it so that an action queued offline keeps its real time when it syncs later. The server uses it for `started_at`, `ended_at` and `visit_time` only if it is on the same Jakarta day, at most 36 h old and not in the future; otherwise it uses server time.

**Objects**:
- **Shop** (`pos_shops`): `shop_id, name, owner_name, phone, address, area, type, lat, lng, created_by, created_at, last_visit_at, visits, status (prospek/pelanggan), customer_id, next_visit`
- **Visit** (`pos_visits`): `visit_id, client_id, user, visit_date, visit_time, shop_id, shop_name, lat, lng, acc, distance_m (from the shop's saved location), outcome, notes, next_visit, photo_thumb (base64 ≈ 320 px), drive_url`
- **Track point** (`pos_tracks`): `user, track_date, t, lat, lng, acc, speed, battery`
- **Field day** (`pos_field_days`): `user, day_date, started_at, ended_at, start_lat, start_lng, end_lat, end_lng, km, visits, orders, note`
- **Field order** (`pos_field_orders`): `order_id, client_id, user, order_date, order_time, shop_id, shop_name, items (JSON), total, notes, delivery_date, status, status_note, invoice_no, updated_by`

Prices in field orders are set by the server: wholesale when the shop is linked to a grosir customer or qty ≥ wholesale_min_qty, otherwise retail. The rep cannot
change them. An order becomes a real sale only when the owner/manager or the store processes it in the owner
app ("Proses" loads it into the cart; `invoice_no` is saved back with `update_order`).

Images: the client resizes before sending. Products get `image_updated` (ISO) whenever their image changes;
clients cache images per product and re-fetch only the changed ones.

Mock mode: demo field rep **Ahmad** (role `sales`, PIN 4444) with about 14 days of seeded days, tracks around
Condet/Kramat Jati/Cililitan, visits, shops (prospek and pelanggan) and orders. Mock mode keeps these tables inside `kmock.db` under the keys `shops`, `visits`, `tracks`, `field_days`,
`field_orders` and `product_images`, with the shapes above.

### v36 (owner 2026-10-11): new-shop photos, visits table for the accountant, orders map, good streets to go back to

| action | who | data | response |
|---|---|---|---|
| `check_in` (new shop) | sales | as above, plus `shop_photo_base64` (shop front, ≤ 45 KB, a photo of the place: no consent needed) and `owner_photo_refused: true` when the owner does not want to be photographed. The app now requires phone, address, the shop photo and the owner photo (unless refused or a black result); the server still accepts an old app copy and returns `warnings[]` | the visit keeps `shop_photo`; the shop gets `photo_visit` (the visit holding its photos). Photos are never echoed back |
| `shop_photos` | sales, owner, manager, akuntan | `{shop_id}` | `owner_photo, shop_photo, visit_id, visit_time, user` (read only when opened; shops[] stay small) |
| `orders_map` | owner, manager, akuntan | `{from, to (≤ 3 months), user?}` | `orders[]` — not cancelled, oldest first (the number on the map), each with the shop's `lat, lng, area, address` |
| `street_returns` | sales (own streets, with `lines`), owner, manager, akuntan (all) | – | `days, today, streets[]: {skey, name, user, last_date, next_date, due_date, due, overdue, score, shops, customers, orders, value, interested, rating, drawn?, ref?}` — good streets only (score = orders×3 + customers×2 + interested visits + value/1,000,000 ≥ 2, shops ≤ 60 m of the line or with the street name in their address, last 90 days); `due` = the return time passed and not planned again |
| `street_return_set` | owner, manager | `{days: 3–90}` | `days` (setting `street_return_days`, default 14) |

`list_field`, `field_bootstrap` and `streets_worked` are also readable by the accountant. Visits carry `rating` (0–5) and, within 31 days, `shop_photo`.
New D1 columns (added by the Worker itself, once per isolate): `pos_visits.shop_photo`, `pos_shops.photo_visit`.

## Devices: where each app is open (v11)

Every request may carry `data.device = {id, app: "owner"|"kasir"|"sales", label, lat, lng, acc, loc_status: "granted"|"denied"|"unavailable"|"prompt"|"off", battery?}`.
`id` is a random id the app keeps per browser (8–64 chars `[A-Za-z0-9_-]`); `label` is a short device description made on the
phone (e.g. "Android · Chrome", "Windows · Edge"). The server writes the row (`pos_devices`) only when something changed
(new device, another user, status changed, moved more than 100 m) or every 10 minutes, so location costs no extra executions.
The server also stores the request IP and user agent. A first-time device is written to the activity log.

| Action | Who | `data` | Response |
|---|---|---|---|
| `device_ping` | any (also sales) | `{device}` — on app open/login and every 30 min while idle | `require_location` (bool), `server_time` |
| `list_devices` | owner | – | `devices: [{device_id, user, role, app, label, ua, ip, lat, lng, acc, loc_status, loc_at, first_seen, last_seen, pings, battery}]` (newest first), `store: {lat, lng}` |

Settings: `store_lat`, `store_lng` (shop location; "use my location" button), `require_device_location` (default false: when true the
kasir/manager apps do not open until location is allowed). Location is asked only after a consent notice
("Lokasi perangkat ini dibagikan ke pemilik toko selama aplikasi dibuka"); a computer's location is approximate (Wi-Fi/IP).

## Repacking in the shop, supplier per product (v12)

Products gain `supplier` (default supplier, ≤ 80), `repack_from` (id of the bulk product it is packed from, 0 = none) and
`repack_qty` (how much of the bulk product's unit goes into one piece, e.g. 0.5 kg). `save_product` (owner) accepts them;
`import_products` accepts `supplier`.

| Action | Who | `data` | Response |
|---|---|---|---|
| `repack` | owner, manager | `{to_product_id, to_qty (pieces made), from_qty? (bulk used; default to_qty × repack_qty), packaging_cost?, exp_date?, note, date?}` | `repack: {repack_id, repack_date, from_*, to_*, pack_size, expected_qty, yield_pct, loss_qty, exp_date, note, (owner: packaging_cost, unit_cost)}`, `stock` |

Bulk stock goes down, pack stock goes up; the pack's cost price becomes the weighted average with
`unit_cost = (from_qty × bulk cost + packaging_cost) / to_qty`. Two purchase rows with supplier `KEMAS ULANG` are logged
(−from_qty on the bulk product, +to_qty on the pack). `get_sales` also returns `repacks` for the range (cost fields owner only).
Fails if the bulk stock is not enough.

## Goods-in checked against the supplier note, locked after saving (v12)

`save_purchase` items may carry `photo_index` (the line of the photographed note they came from). With a `photo_id`, the server
compares every typed line with the note read by the photo workflow (`scan_purchase`): same product, same quantity.
- `match.status`: `cocok` (all equal), `tidak_cocok` (differences), `perlu_cek` (note unreadable or a quantity missing on the note),
  `tanpa_foto`. `match.diffs: [{name, recorded_qty, photo_qty}]` (`null` = missing on that side).
- `tidak_cocok` without `mismatch_reason` → `{ok: false, error: "MISMATCH", message, match}` and nothing is saved; the app shows the
  differences, the user corrects the quantities or writes the reason (e.g. "2 dus bonus") and sends again.
- Saved rows get `purchase_no` (one per note, `PB…`), `match_status`, `match_notes`. Response: `stock, purchase_no, match`.

After saving, quantities and prices can no longer be edited directly:

| Action | Who | `data` | Response |
|---|---|---|---|
| `request_purchase_fix` | any (sales excluded) | `{purchase_no, lines: [{product_id, qty, cost_price?}] (the corrected values), reason}` | owner/manager: `applied: true, changes, stock`; others: `applied: false, request_id, approval` (kind `purchase_fix`, decided by manager or owner) |

`decide_approval` for a `purchase_fix` must send `purchase_no: approval.ref`. Applying adds correction rows (same `purchase_no`,
`match_status: koreksi`, qty/total = the difference) and moves stock and cost price accordingly.

## Activity log for the owner (v12)

Every change, correction and decision is written to `pos_activity`: `{act_id, at (ISO), act_date, user, role, kind, summary, ref, amount, level: "info"|"warn"}`.
Kinds: `masuk`, `minta_koreksi`, `koreksi_masuk`, `harga`, `minta_harga`, `keputusan`, `batal`, `minta_batal`, `stok`, `opname`,
`minta_opname`, `kemas_ulang`, `biaya`, `kas`, `tutup_kas`, `hutang`, `produk`, `produk_baru`, `impor`, `pengaturan`, `pengguna`,
`perangkat_baru`, `bayar_masuk`, `bayar_keluar`, `alokasi`.

| Action | Who | `data` | Response |
|---|---|---|---|
| `list_activity` | owner | `{from, to}` | `activity` (newest first) |

`bootstrap` for the owner also returns `activity_recent` (last 7 days, newest first, max 100) so the app can show an unread badge.

## Payments: customers and suppliers, matched with the transfer slip (v13)

Every payment in or out is a row in `pos_payments`: `{pay_id, pay_date, direction: "in"|"out", party_type: "customer"|"supplier",
customer_id, customer_name, supplier, amount, method: "tunai"|"transfer"|"qris", bank, transfer_ref, proof_photo_id,
alloc (JSON [{ref, amount}] — ref = invoice_no for customers, purchase_no for suppliers), match_status, note, cashier}`.

The transfer slip photo goes through the photo workflow with kind `bayar` (`scan_payment {image_base64, mime}` →
`photo_id, extracted: {date, amount, sender_name, receiver_name, bank, transfer_ref, readable, notes}`). The app pre-fills
amount, bank, reference and date from it. With a `photo_id`, an amount that differs from the slip →
`{ok: false, error: "MISMATCH"}` unless `mismatch_reason` is sent.

| Action | Who | `data` | Response |
|---|---|---|---|
| `receive_payment` | any | existing fields + `{transfer_ref?, bank?, photo_id?, alloc?: [{ref: invoice_no, amount}], mismatch_reason?}` | `payment, customer` |
| `pay_supplier` | owner, manager | `{supplier, amount, method, bank?, transfer_ref?, photo_id?, pay_date?, alloc?: [{ref: purchase_no, amount}], note, paid_from?: "kas"|"lain", mismatch_reason?}` | `payment` |
| `allocate_payment` | owner, manager | `{pay_id, alloc: [{ref, amount}], note}` — set or change which invoices a payment covers (partial allowed) | `payment` |
| `party_ledger` | owner, manager (kasir: customers only, no cost) | `{party_type, customer_id? / supplier?}` | `docs: [{ref, date, total, paid, remaining}]` (customer: sales with debt; supplier: purchase notes), `payments: [...]`, `balance` |

Rules: allocation amounts must be > 0, each `ref` must belong to that customer/supplier, and an invoice cannot be allocated more than its
remaining amount; the sum of allocations cannot exceed the payment. `match_status`: `lunas` (allocations = payment and every invoice fully
paid), `sebagian` (an invoice is only partly paid), `belum_dialokasi` (no allocation yet), `lebih` (payment > allocations).
Cash supplier payments from the drawer count as cash out of the open shift. Every payment and allocation goes to the activity log.

## Company bank account: monthly statement vs recorded payments (v14)

Settings `bank_accounts: [{id, bank, account_no, holder, active}]` (owner edits; e.g. `{id: "BA1", bank: "BCA", account_no: "1234567890", holder: "Khair Mart"}`).
Transfer / QRIS payments (`receive_payment`, `pay_supplier`) may send `account_id`; without it the first active account is used.
They also store `slip_date` (the date read from the slip). A slip date different from `pay_date` is flagged in the activity log (warn).

| Action | Who | `data` | Response |
|---|---|---|---|
| `import_statement` | owner, manager | `{account_id, period: "YYYY-MM", lines: [{date, description, amount (+in / −out) or credit/debit, ref?, balance?}]}` (≤ 1500 lines, dates inside the month; re-importing replaces the month) | reconciliation report (below) |
| `bank_recon` | owner, manager | `{account_id, period}` | `imported` (bool) + report, recomputed, no writes |
| `match_bank_line` | owner, manager | `{account_id, period, line_id, pay_id? \| ignore: true, note}` — link a line to a payment by hand (`manual`), mark it ignored (bank fee, interest: `diabaikan`, note required), or reopen it (no pay_id, no ignore) | `line` |

Report: `lines: [{line_id, seq, line_date, description, amount, ref, status, pay_id, diff_days, pay_amount?, pay_date?, party?, note}]`,
`missing` (transfer/QRIS payments recorded in the app for that account and month that are not on the statement),
`counts` per status, `totals: {statement_in, statement_out, recorded_in, recorded_out}`.
Line status: `cocok` (same amount and direction, date within 1 day), `beda_tanggal` (2–3 days apart), `beda_jumlah` (the payment's transfer
reference appears in the line but the amount differs), `tidak_tercatat` (no payment in the app), `manual`, `diabaikan`.
Matching uses payments of the month ± 3 days; a reference match wins over a date match. Each import / manual match goes to the activity log.

## Cash drawer only for cashiers, morning approval, daily report (v15)

- `open_shift` is for **kasir** accounts only (owner / manager → `FORBIDDEN`). Only kasir sales need an open shift (`SHIFT_REQUIRED`);
  owner and manager sell without one.
- Every `open_shift` creates an approval `kind: "buka_kas"` (`approver_role: "mgr_akuntan"` since v36 — manager or accountant; the manager's own opening `"owner"`, `ref: shift_id`, `total: opening_cash`,
  `payload: {shift_id, opening_cash, last_counted, last_cashier}`) with a summary comparing the opening count with the last closed drawer
  (counted cash). Manager or owner approves / rejects it like any approval; selling is not blocked. It is also logged (`buka_kas`, warn when
  the opening differs from the last count).
- Shifts track sales per method: `transfer_sales`, `qris_sales`, `debt_sales`, `items_qty` (plus the existing `cash_sales`, `sales_count`,
  `sales_total`), returned by `close_shift` so the cashier's end-of-day message can show them.
- Settings: `wa_shop_number` (company), `wa_manager_number`, `wa_owner_number`, `report_time` ("21:00", when the app reminds to send the report).

| Action | Who | `data` | Response |
|---|---|---|---|
| `daily_report` | owner, manager | `{date}` | `report: {date, sales: {count, total, discount, items_qty, by_method: {tunai, transfer, qris}, debt, voids: {count, total}}, top_items (10, by value), payments_in / payments_out: {count, total, tunai, transfer, qris}, expenses: {count, total, from_kas}, shifts: [{cashier, status, opening_cash, cash_sales, cash_payments, cash_in, cash_out, expected_cash, counted_cash, difference, sales_count, sales_total}], bank: {sales_transfer, sales_qris, payments_transfer, payments_qris, in_total, out_transfer}, cash: {sales, payments_in, payments_out, expenses_from_kas, expected_total, counted_total, difference_total}, profit (owner only)}`, `send_to: {company, manager, owner}` (WhatsApp numbers) |

Sending: the apps build the message text and open `https://wa.me/<number>?text=…` — one tap per number (company, manager, owner); the
user presses Send in WhatsApp (no automatic sending without the WhatsApp Business API).

## Discount limit, members, receipts, owner master code, own PINs (v16)

### Discount limit (default 3 %)
- `computeSale` compares the sale with its **list total**: retail price per line, or the wholesale price when the customer is `grosir`
  or the line reaches `wholesale_min_qty`. `discount % = (list total − total) / list total` (both the discount field and lower unit
  prices count).
- Allowed without approval: `max_discount_pct` (setting, default 3) **plus the member discount** (below). Owner and manager may give
  more (note `[diskon X% disetujui <name>]`). A kasir above the limit gets `DISCOUNT_APPROVAL_REQUIRED` and sends `request_discount`.

| Action | Who | `data` | Response |
|---|---|---|---|
| `request_discount` | any (kasir) | same as `save_sale` (+ `reason`) — payment fields not needed | `request_id`, `approval` (`kind: "discount"`, `approver_role: "manager"`, `total` = total after discount, `debt_amount` = discount amount) |

- The approval `payload`: `{list_total, total, discount, pct, max_pct, reason, lines: [{name, qty, unit_price}]}` and, **owner only**,
  `profit_before, profit_after, margin_before, margin_after` (%). The summary ends with ` | laba 18.9% → 14.7% (Rp a → Rp b)` for the
  owner only; manager and kasir never see profit.
- `save_sale` with `data.discount_approval_id` = an approved `discount` request of the same `client_id` whose amount is ≥ this
  discount → the sale goes through and the approval becomes `used`. Pending → `Diskon belum disetujui`; rejected →
  `Diskon ditolak: <note>`; bigger discount or other sale → `Transaksi berubah…`.

### Members (pelanggan member)
- Customer fields: `email`, `member` (bool), `member_no` (server, `M` + 6 chars), `member_since` (date), `visits` (purchases counted
  by the server), `last_visit` (date).
- `save_customer` accepts `email` (lower-cased, checked) and `member: true|false`. Any user may register a member (logged
  `member_baru`); only owner / manager may remove membership (kasir → `FORBIDDEN`).
- Setting `member_tiers` (default `[{"from":2,"pct":2},{"from":5,"pct":3},{"from":10,"pct":5}]`): this sale's purchase number is
  `visits + 1`; the member gets the `pct` of the highest tier whose `from` ≤ that number (first purchase → 0 %). Setting
  `member_enabled` (default true).
- The app applies the member discount itself (put it in `discount`, show it as "Diskon member X%"); the server allows it on top of
  `max_discount_pct` and answers `member: {pct, purchase_no, member_no}`; the sale note gets `[member X% · pembelian ke-N]`.
- Every `save_sale` with a customer adds 1 to `visits` and sets `last_visit`; `void_sale` takes 1 off.

### Receipts by WhatsApp or e-mail
- No server action: the kasir app sends the receipt text with `https://wa.me/<customer phone>?text=…` or `mailto:<email>?subject=…&body=…`
  (shown when the customer has a phone / e-mail). Automatic e-mail from the server needs a Gmail credential in n8n (not connected yet).

### Owner master code and own PINs
- **Master code** (8 digits): the owner sets it with `set_master` `{master_hash}` where `master_hash = sha256(KEY + ':__master__:' + code)`
  (must be logged in with the real PIN, not via the master code). Stored as `master_hash` on the owner's user row.
- **Logging in to any account with it:** send the target `user` and `pin_hash = master_hash`. The server accepts it for every active
  user, the response has `via_master: true`, and `login` is logged `masuk_master` (warn). The apps keep using that hash for the session.
  `set_master` and `change_pin` of the owner's own row are refused via the master code.
- **Own PIN at first login:** `save_user` with a (new or reset) `pin_hash` marks the user `must_change: true` (except the owner's own
  row). `login` answers `must_change: true`; every other action → `PIN_CHANGE_REQUIRED` until `change_pin` `{new_pin_hash}`
  (`sha256(KEY:user:newpin)`, must differ from the current one). Owner / manager PINs: 6 digits; kasir / sales: 4–6 (apps enforce).
- **Lock after wrong PINs:** 5 wrong PINs in a row for a user → `LOCKED` for 15 minutes (`message` gives the time). Users fields
  `fail_count`, `locked_until`.

| Action | Who | `data` | Response |
|---|---|---|---|
| `change_pin` | any | `{new_pin_hash}` | `ok` |
| `set_master` | owner (real PIN) | `{master_hash}` | `ok` |

### Other v16 changes
- `open_shift` also returns `request_id` and `approval` (the `buka_kas` request).
- Cost never reaches kasir / manager: `request_purchase_fix` and `purchase_fix` approvals keep quantities only; `get_sales` purchases
  have no `total` for them.
- `party_ledger`: payments without allocation are applied to the oldest open invoices first (`auto: true` on those amounts).

### Warehouse (gudang) and shop shelf (toko) — sell only what came in with a note (v16)
- Products carry `stock` (total, as before) and `shop_stock` (on the shelf); the apps get `gudang_stock = stock − shop_stock` too.
  A product without `shop_stock` yet (rows from before v16) counts all its stock as on the shelf, so nothing is blocked at go-live.
- **Goods-in** (`save_purchase`, with the supplier-note photo) adds to the **warehouse** only. Repacking, goods-in corrections,
  stock counts and owner adjustments also change the warehouse; the shelf is capped at the total. A new product's opening stock
  (owner) is on the shelf.
- **`move_stock`** `{to: "toko" | "gudang", lines: [{product_id, qty}], note}` (any app user except sales): moves goods from the
  warehouse to the shelf (or back). Moving to the shelf needs that much in the warehouse → else `NOT_IN_GUDANG`, with
  "belum ada barang masuk dengan nota" when the warehouse is empty. Logged `pindah_stok`. Response `stock: [{product_id, stock,
  shop_stock, gudang_stock}]`.
- **`save_sale`** sells from the shelf only: a line above `shop_stock` → `NOT_ON_SHELF` with `items: [{product_id, name, need,
  shop, gudang}]` and a message telling the cashier to move the goods first (or that no goods-in exists). Setting
  `sell_from_shop_only` (default true) turns it off. Sales the app queued offline send `queued: true`: never refused (the customer
  already paid), logged `jual_tanpa_rak` (warn) for the owner. Sales and voids change the shelf; `save_sale.stock[]` has `shop_stock`.

### Who brought the goods (goods-in) (v16)
`save_purchase` needs `data.carrier` (setting `require_carrier`, default true → `CARRIER_REQUIRED`):
`{type: "umum" | "teman" | "pemasok" | "karyawan", kind, name, vehicle, phone}`.
- `umum` = public transport: `vehicle` (plate / angkot number) required, `kind` = ojek / angkot / taksi / truk… (free word).
- `teman` = a friend, `karyawan` = our staff: `name` required. `pemasok` = the supplier's own driver (name / plate optional).
- Names: letters (any language), digits, space, `. , ' -`; vehicle numbers: letters, digits, space, `/ - .`; phone: digits.
Stored on each goods-in row (`carrier_type, carrier_name, carrier_vehicle, carrier_phone`) and in the activity log.

### Cash paid from the drawer at delivery (v68)
`save_purchase` may carry `data.drawer_pay = {amount, purpose: "barang" | "ongkir" | "kuli" | "lain", note, photo_id}` (Khair Kasir
"Dibayar dari laci kasir"), written in the SAME request as the note (one D1 batch: all or nothing; a refusal writes nothing).
- Needs the user's own open shift (`SHIFT_REQUIRED`), `amount > 0`, a `note` (≤ 200) and a `photo_id` of kind `biaya` or `bayar`
  (the app uploads it with `scan_expense`) — else `INVALID`. `barang` needs a supplier and may not exceed the note's total when every
  line has a cost.
- `barang` (the goods' price, cash on delivery) → a supplier payment out: `method tunai`, note `… [dari kas] | <note>`, `proof_photo_id`,
  allocated to the new `purchase_no` (`lunas` / `sebagian`; no costs → `belum_dialokasi`). Covering the note → its lines get
  `pay_status 'lunas'`, `pay_method 'tunai'`, `paid_at` — it still waits for `confirm_purchase`, which then records no second payment
  and refuses `tempo`.
- `ongkir` / `kuli` → an expense `category 'transport'`, `lain` → `'lain'`; `paid_from 'kas'`, its photo, note
  `Barang masuk <no> — <purpose>: <note>`.
- Both: the shift's `cash_out` + a move; the lines keep `drawer_pay` (JSON `{amount, purpose, note, by, at, photo_id, pay_id | category}`;
  a cashier sees another cashier's `barang` without `amount`); one `notifikasi` to owner / manager / accountant; activity
  `bayar_keluar` / `biaya`. Response `drawer_pay: {purpose, amount, at, full, payment, expense, shift}`.

### Returns (retur) — customers and suppliers (v16)
| Action | Who | `data` | Response |
|---|---|---|---|
| `request_return` | kasir, manager, owner | customer: `{kind:"pelanggan", invoice_no, lines:[{product_id, qty, condition:"baik"\|"rusak"}], reason_code, reason_note, returned_by, returned_by_phone, refund_method:"tunai"\|"transfer"\|"potong_hutang"\|"tukar"}`; supplier: `{kind:"pemasok", purchase_no, lines:[{product_id, qty}], reason_code, reason_note, out_doc_no, photo_id, carrier}` | `request_id, return_id, approver_role, approval` |
| `list_returns` | owner, manager (kasir: customer returns only) | `{from, to}` | `returns: [...]` — pending requests first, then decided returns in the range |

- `reason_code`: `tidak_sesuai` (not to spec), `rusak`, `kadaluarsa`, `salah_kirim`, `kualitas_buruk`, `berubah_pikiran`, `lainnya`
  (`reason_note` required for `lainnya`).
- **Customer return:** the server reads the purchase invoice (who bought it, when, at what price after the sale discount) and refuses
  more than was bought minus what was already returned or is pending. `returned_by` = who brought it back (default the buyer).
  Refund = value of the returned lines; setting `return_fee_pct` (default 0) is a deduction for returned goods (`fee`).
  On approval: good items (`baik`) go back to the **warehouse** (they are checked before going back on the shelf), damaged ones (`rusak`) are
  not stock; `tunai` → cash out of the cashier's open drawer + payment row out; `transfer` → payment row out; `potong_hutang` → less debt.
  The return id (`RT…`) is the entry note for the returned goods.
- **Supplier return:** from a goods-in note (`purchase_no`): not more than came in minus earlier returns, and not more than in stock;
  needs the outgoing note number `out_doc_no` and a photo of the goods-exit receipt `photo_id` (setting `require_return_photo`, default
  true) and the carrier. On approval: stock goes down, and negative goods-in rows (`purchase_no` = return id, `match_status: "retur"`)
  lower what we owe the supplier. Values are purchase cost: owner only.
- **Approval:** every return is an approval `kind: "retur"`. The manager approves; when value ≥ `return_owner_min_value`
  (default Rp 1,000,000) or qty ≥ `return_owner_min_qty` (0 = off) only the owner may (`approver_role: "owner"`). The owner is always told
  (activity `minta_retur` on request, `retur` on the decision). Decided returns are kept in `pos_returns` with every detail.
- `daily_report.report.returns = {customer: {count, refund, tunai}, supplier: {count, value (owner)}}`.

### Plain-text input everywhere (v16)
Before any action the server cleans `data`: control and direction-override characters and HTML tags / `< >` are removed, the keys
`__proto__`, `constructor`, `prototype` are dropped, strings are cut at 4000 characters. Then each field is checked: person names,
product / customer / supplier names (letters, digits, `. , ' & ( ) / % + # -`), SKU / barcode (`A-Z 0-9 . _ -`), units, phone (digits),
e-mail, dates (`YYYY-MM-DD`), document and vehicle numbers. A field that does not fit is refused with a message saying what is allowed.
The apps must use the same rules in their inputs (`maxlength`, `inputmode`, `pattern`) and show the server message.

### Small v16 additions
- `get_sale` `{invoice_no}` (any app user except sales): `sale`, `items`, `returned` (qty per product already returned or pending),
  `customer_debt` — used to start a customer return at the counter.
- `LOCKED` answers carry `locked_until` (ISO time). Sales accounts may call `change_pin` (forced new PIN).
- Field and photo workflows accept the owner master code, refuse locked accounts and `must_change` users (PIN_CHANGE_REQUIRED),
  and the field workflow cleans its input the same way (photos as `data:` URLs are left alone).

### Owner decisions (07 Oct): manager sees profit on discounts; return limit agreed by owner and manager
- `discount` approvals: owner **and manager** see `profit_before/after`, `margin_before/after` and the ` | laba …` summary; kasir never.
- `return_owner_min_value` default **Rp 2,000,000**. `return_owner_min_value` and `return_owner_min_qty` cannot be changed with
  `save_settings` (`AGREEMENT_REQUIRED`); they change only by agreement:

| Action | Who | `data` | Response |
|---|---|---|---|
| `propose_agreement` | owner, manager | `{key: "return_owner_min_value" \| "return_owner_min_qty", value, note}` | `request_id`, `approval` (`kind: "kesepakatan"`, `approver_role` = the other party) |

  The other party confirms it with `decide_approval` (the proposer cannot; the owner cannot confirm a request meant for the manager).
  On approval the setting changes and setting `limit_agreements` keeps the history `[{key, value, from, proposed_by, confirmed_by, at, note}]`
  (newest first, 50 kept); logged `usul_kesepakatan` / `kesepakatan`.
- **Manager as cashier (07 Oct):** the manager may also `open_shift` (her own drawer, when everyone else is busy); her opening-count
  approval goes to the **owner** (`approver_role: "owner"`). Her cash sales then go into her drawer and she closes it like a kasir.
  Without an open drawer she can still sell (as before). Owner accounts still have no drawer.
- **Receipt sending fee (07 Oct):** `save_sale` with `send_receipt: true` (the app sends the receipt by WhatsApp / e-mail) needs a
  saved customer. The first receipt for a customer is free (that is how we collect the number); later ones add
  `receipt_send_fee` (setting, default Rp 500) to the bill: sale field `send_fee`, included in `total` (not counted against the discount
  limit). Customers keep `receipts_sent`. A customer who does not want it sent gets the printed / on-screen receipt as before.
- **Change the person in a role (07 Oct):** `save_user` `{name: <current>, new_name, role, pin_hash}` renames the account (another
  person takes the role); the PIN hash must be made with the new name, the new person must change it at first login; refused while
  that user has an open drawer. Logged "Ganti orang: A → B".

## Owner decisions 11 Oct (v36)

- **Old invoice = owner only.** `request_void` on a sale whose `sale_date` is TODAY (Jakarta) → `approver_role: "mgr_akuntan"`
  (manager or accountant decide, v29). A sale from an EARLIER day → `approver_role: "owner"`; the response carries
  `approver_role` and `old_invoice`; the approval `payload` holds `{invoice_no, sale_date, reason, total, old}`. A shared request
  still pending after midnight also becomes owner-only (`can_decide: false`, `decide_approval` → `NEEDS_OWNER`).
- **Morning opening → manager AND accountant.** A cashier's `open_shift` creates `buka_kas` with `approver_role: "mgr_akuntan"`
  (+ a `notifikasi` to `manager,akuntan`); the first decision wins, a second `decide_approval` gets `INVALID` "sudah diputuskan oleh
  <name>". When the manager decides, the accountant gets a notice. The manager's own opening still goes to the owner.
- **The manager renames the accountant.** `save_user` by a manager on an `akuntan` account is allowed only as a rename
  (`new_name` + the new temporary `pin_hash`, `role: "akuntan"`, same active state). No role change, PIN reset alone, suspension or
  new accountant account (still `FORBIDDEN`).
- **`profit_loss`** (owner only) `{from, to}` → `pl: {from, to, sales{count,total,discount}, voids{count,total}, cogs, gross_profit,
  expenses{count,total,by_category}, returns{count,refund,restock,net}, stock_diff{count,value}, corrections{count,net,overcharge,
  undercharge,refund_paid,collected,writeoff}, net_profit}`. `net_profit = gross_profit − expenses + returns.net + stock_diff.value +
  corrections.collected` (an overcharge correction is already inside the sale totals; a written-off undercharge never was).
  The Worker now also loads the decided price-correction history (`koreksi` / `refund` / `konsultasi`) for `list_corrections`,
  `daily_report` and `profit_loss`.
- **Attendance:** `att_settings` takes `att_ramadan_auto` (boolean, default true) and `att_ramadan_end` (HH:MM, default 23:00);
  `att_bootstrap.settings.ramadan` lists the next two computed seasons `{hijri, ramadan, eid, from, to}` (from = two months before
  1 Ramadan, to = Eid al-Fitr). A hand-typed `att_seasons` entry still wins on its days.

## Attendance by face (v17)

Endpoint `POST https://ziedapp.app.n8n.cloud/webhook/khair-att`, same envelope (`key`, `user`, `pin_hash`, `data`).
Workflow "Khair Mart POS – Absensi"; code: `backend/attendance/` (`att-core.js` is also the apps' mock).
Workers (`pos_workers`) have no app account: the shop device is logged in by a staff account and the worker taps
their name, looks at the camera; the device sends a 128-number face descriptor (face-api, `vendor/face-api`), never a photo.

| action | who | data | response |
|---|---|---|---|
| `att_bootstrap` | owner, manager, kasir | – | `today, hours: {start, end, season}, grace_min, radius_m, store, workers: [{worker_id, name, phone, job, active, enrolled, consent_at, today: {state: ""\|in\|out, at}, daily_wage (owner), face_thumb (owner/manager)}], settings (owner/manager)` |
| `worker_save` | owner, manager | `{worker_id?, name, job, phone, active?, daily_wage? (owner only)}` | `worker` |
| `worker_enroll` | owner, manager | `{worker_id, descriptor: [128], thumb: "data:image/jpeg;base64,…" (96×96), consent: true}` | `worker`; `CONSENT_REQUIRED`, `FACE_TAKEN` (same face on another worker) |
| `worker_forget` | owner | `{worker_id}` | `worker` (face numbers and thumbnail cleared; UU PDP request of a worker who leaves) |
| `att_mark` | owner, manager, kasir | `{worker_id, descriptor, loc: {lat, lng}, device: {id}, client_id}` | `record: {kind: in\|out, at, worker_name, late_min}`; `FACE_MISMATCH`, `OUTSIDE`, `LOCATION_REQUIRED`, `NOT_ENROLLED`; same `client_id` or < 2 min after the last mark → `duplicate: true` |
| `att_report` | owner, manager | `{from, to}` (≤ 62 days) | `rows: [{date, worker_id, name, first_in, last_out, open, minutes, late_min, status: hadir\|terlambat\|tidak_hadir\|libur\|belum, fails}], totals: [{…, present, late_days, absent, minutes, fails, daily_wage + wage_due (owner only)}], events, verify: {ok, count, issues}, sealed_days` |
| `att_settings` | owner | `{settings: {att_work_start, att_work_end, att_grace_min, att_radius_m, att_off_weekdays, att_seasons: [{name, from, to, work_end}]}}` | `settings` |

Rules: face distance ≤ `att_face_max` (0.5); with a shop location (`store_lat/lng`) the device must be within `att_radius_m`
(200 m). Every refused attempt is kept as a `fail` record. Late = first check-in after start + grace (10 min); today's
missing workers are `belum` (not arrived yet), earlier days `tidak_hadir`. Wage due = days present × daily wage (owner only).

No record is ever edited or deleted by any action. `pos_attendance` rows carry `seq, prev_hash, hash = sha256(prev_hash | fields)`;
each finished day is sealed in `pos_att_seals` (count, last hash, per-worker summary; seals chained too); the chain head is
`pos_settings.att_head`. `att_report` re-checks every hash and seal: an edited field, a deleted row or a removed day appears
in `verify.issues`. (The n8n account owner can still edit tables by hand; the report then shows it.)

## Khair Gudang Dingin (cold storage) — `POST /webhook/khair-cold` (v1)

Page `gudang/` (owner app menu "Gudang Dingin"; owner, manager, akuntan). n8n workflow "Khair Gudang Dingin" `1QRX6A1FU0PqRtTP`.
Same envelope as the POS: `{ action, key, user, pin_hash, data }` (text/plain), answer `{ ok: true, ... }` or `{ ok: false, error, message }`.
Users are `pos_users` (same PIN, master code, lock, must-change rules). Roles: owner everything; manager everything except settings and
storage rates/costs; akuntan read-only (also sees costs). Errors: `BAD_KEY`, `BAD_PIN`, `LOCKED`, `PIN_CHANGE_REQUIRED`, `FORBIDDEN`, `INVALID`, `NOT_FOUND`, `NOT_ENOUGH`.

Stock is never stored: balance(pallet, warehouse) = sum of `cold_movements.cartons`. Movements are append-only; `movement_reverse`
writes `REVERSE` rows with `ref_seq` (a transfer is undone as a pair). Daily checks are saved once; only one explanation can be added.

| action | who | data → answer |
|---|---|---|
| `login` | all 3 | → `me {name, role}` |
| `bootstrap` | all 3 | → warehouses, products, containers, pallets, `stock` rows, last 500 movements, last 60 checks, last 100 orders, drivers, company, `alerts {expiring (≤60 d), no_check_today, unexplained, storage?}`, vehicles |
| `warehouse_save` | owner | `{code? (made from the name when empty), name, rate_frozen, rate_chiller, rate_dry, address, pic_name, pic_wa, customer_id, rate, rate_unit: month\|day, parser: generic\|dpp\|bosko\|kawanishi, active}` |
| `product_save` | owner | `{code? (from the name), name, kg_per_ctn, ctn_per_pallet, aliases ("sukari, 157-007"), active}` — aliases are how report lines find the product |
| `settings_save` | owner | `{drivers: [{name, wa, vehicle, plate}]}` and/or `{company}` (pos_settings `cold_drivers`, `cold_company`) |
| `container_save` | owner, manager | `{container_no (4 letters + 7 digits), size 20\|40\|40HC, warehouse, arrival_date, supplier, note}` |
| `pallet_in` | owner, manager | `{warehouse, date, container_no?, pallets: [{pallet_code, product, lot, prod_date?, exp_date, cartons, kg_per_ctn?, position?, zone?}]}` → pallets + IN movements |
| `import_report` | owner (manager without new products) | same as pallet_in, from a parsed warehouse report: creates missing products (`product` = warehouse item code, `product_name`) and containers |
| `movement_add` | owner, manager | `{type: TRANSFER, pallet_code, warehouse, to_warehouse, cartons?}` or `{type: ADJUST, pallet_code, warehouse, cartons (signed), reason}` |
| `movement_reverse` | owner, manager | `{seq, reason}` |
| `check_preview` | all 3 | `{warehouse, text, check_date?}` → `{check_date, result}` (nothing saved) |
| `check_save` | owner, manager | same → `check {check_no CEK-YYMMDD-NNN, result, raw_text, n_diff}` |
| `check_note` | owner, manager | `{check_no, note}` once |
| `order_save` | owner, manager | `{order_no? (edit while open), warehouse, order_date, dest_type toko\|pelanggan, dest_name, dest_address, dest_phone?, customer_id?, pickup_person, vehicle, plate?, note, lines: [{pallet_code, cartons}]}` → `SPB-YYMMDD-NNN`; open orders reserve their cartons. v36: a `pelanggan` order always saves its customer to `pos_customers` (the picked one, or the one with the same name, gets the typed phone/address; a new name becomes a new customer; POS-only columns never touched); each stored line carries `container_no`, `full` (the whole pallet is taken) and `pallet_ctn` (the pallet's cartons then) |
| `order_status` | owner, manager | `{order_no, to, note?}` — flow open → sent → approved \| rejected(note) → ready → dispatch → driver (needs a trip driver; trip_save while dispatch does it) → picked → delivered; rejected → open by editing. Each step appends `{at, by, from, to, note}` to `log` |
| `order_pick` | owner, manager | `{order_no, pick_date?}` (any step before picked) → OUT movements; `NOT_ENOUGH` if stock changed |
| `order_cancel` | owner, manager | `{order_no, reason}` (open only; stays visible) |
| `trip_save` | owner, manager | `{order_no, via lalamove\|sopir, vehicle, driver, driver_wa, plate, cost}` |
| `fefo` | all 3 | `{warehouse, product, cartons, order_no?}` → `{lines, short}` (earliest expiry first, minus reserved) |
| `report` | all 3 | `{date?}` → rows, per_warehouse, per_product, expiring, storage? (pallet-days × rate; monthly rate = rate/30 per day) |

Check result: `{lines: [{kind pallet|product, key, label, theirs, ours, diff}], unknown, missing, unparsed, ignored, n_ok, n_diff, total_theirs, total_ours}`.
Report readers: `backend/cold/cold-parsers.js` (the DPP "LAPORAN STOCK PER-PID" Excel, its copied cells, WhatsApp lines like "Sukari 3kg 120 ctn").

v36 order output: every order's `lines[]` has `container_no`, `full`, `pallet_ctn` (live from the stock while the order is running,
as at the pick once picked); the order has `plate` and `dest_phone` (new `cold_orders` columns, added by the Worker itself).
Documents (`shared/docs-cold.js`: A4/Word, Excel/share file via `orderRows`, WhatsApp `waOrder`) show the container, the plate
(trip plate first, else the order's) and `PALET UTUH` / `Sebagian (n dari m ctn)` per line.

## Team chat — `POST /webhook/khair-chat` (Phase 3, v36 private rooms)

`chat_bootstrap`, `chat_poll {cursors: {room: last created_at}, seen: {room: last read created_at}}`, `chat_send {channel, body, image?, cid}`,
`chat_set_retention {days}` (owner). Rooms: `general` (everyone), `owner_mgr` (owner + manager) and, v36, a private room
`dm:<id>.<name>|<id>.<name>` between any two registered, active users (owner, manager, kasir, sales, akuntan) — only those two can
read or post in it; nobody else (the owner included) receives it. Bootstrap/poll answer `{me, channels (fixed rooms), messages
{room: [...]}, team: [{name, role, channel}], unread: {room: n}, last: {room: created_at}, retention_days}`; `messages` holds the
fixed rooms plus the private rooms named in `cursors`, `unread` covers every room of the user (from `seen`). No extra calls: the
existing poll (4 s open / 20 s closed, paused with the tab) carries it all. The apps show names only, never a role word.

v38 notice replies (owner 2026-10-12: "For any notice come to me make for me I can reply" + «نعم زر رد او اغلق مباشر ما في مشكل»):
- `chat_send` takes optional `quote {text ≤ 400, at, no ≤ 60, by}` (the notice answered — shown as a compact block above the
  message in every app) and `ref` (the notice id: `a:<act_id>` activity / server notice / invoice change, `r:<request_id>` result
  of my request, `att:<key>:<numbers>:<date>` a "Perlu perhatian" item). Stored on the message (`pos_chat.quote` JSON, `pos_chat.ref`,
  columns added by the Worker itself); messages return `quote` / `ref` only when present (old clients and old messages unchanged).
- `notice_close {ids: [...≤ 50]}` ("Tutup", any user, his own notices): one append-only row per id in the user's hidden channel
  `nt:<id>.<name>` (no room: never readable or postable). Answer `{closed, notices}`.
- `notices = {v, closed: {id: at}, replied: {id: {at, to}}}` (the last 60 days, ≤ 500): always on `chat_bootstrap`, on `chat_send` with
  a `ref` and on `notice_close`; on `chat_poll` only when `data.notice_v` is sent and differs from `v` — so other devices learn a
  close / reply on their normal poll, and old clients (no `notice_v`) get nothing extra.


## Expense invoice check and new products at goods-in (v36, owner 2026-10-11)

### Expense item lines + invoice check (`save_expense`)
- New optional `data.lines: [{name, qty, unit_price}]` (≤ 50). Each line needs a name and qty > 0; the server adds
  `total = round(qty × unit_price)`. When lines are given their sum must equal `amount` (else `INVALID`).
- With `photo_id` (a `scan_expense` photo, kind `biaya`) the read invoice is compared line by line: the total, the
  number of items (`count`), and for each line its `qty` and `unit_price` (lines matched by name, or by position when
  the counts agree); typed lines missing from the invoice are `extra`, invoice lines not typed are `missing`.
  Result `check: {status: cocok | selisih | cek_manual, diffs: [{field, name, typed, invoice}], rows, invoice: {count, total, vendor}}`.
- `selisih` without `mismatch_reason` → `{ok:false, error:'MISMATCH', check, photo_amount}`; nothing saved.
- `cek_manual` = the photo could not be read (no `ANTHROPIC_API_KEY` in the Worker, or an unreadable photo): saved at
  once, never blocked.
- `selisih` (with a reason) and `cek_manual` from a non-owner raise an approval `kind: 'expense_check'`
  (`approver_role` `mgr_akuntan` for a cashier, `owner` for a manager / accountant); response `check_request_id`.
- `pos_expenses` gains `lines` (JSON), `check_status` (`'' | cocok | selisih | cek_manual | disetujui | ditolak`),
  `request_id`, `checked_by`. `decide_approval` on an `expense_check` sets `check_status` disetujui / ditolak.
- `daily_report.report.expenses` gains `flagged`, `approved`, `rejected`, `flagged_total`.

### New product at goods-in (`save_product` with `from_goods_in: true`)
- Creating only (no `id`). `category` and `size` or `weight` are required; a cashier also needs `retail_price > 0`;
  a name that already exists (any case) is refused.
- Role `kasir` may call it (nothing else in `save_product`). The product is created with stock 0 (stock comes from the
  goods-in that follows) and `review` = the id of an approval `kind: 'product_new'`, `approver_role: 'mgr_akuntan'`;
  response `review_request_id`; the cost from the invoice is not echoed to the cashier.
- `decide_approval` on a `product_new`: approved → `review` cleared, optional `data.prices {retail_price,
  wholesale_price, wholesale_min_qty}` applied; rejected → the product is switched off (`active: false`), the stock stays.
  The payload's `cost_price` is shown only to whoever may see costs (owner; manager / accountant with `akuntan_sees_cost`).
- `pos_products` gains `review`. The Worker adds the new columns itself on the first request (`POS_MIGRATIONS` in
  `worker/src/core.js`).

## Invoice changes, stock count every two months, goods in today (v37, owner 2026-10-12)
Owner: «المتابعة اليومية للفواتير التي تم تنزيلها مع الكميات الموجودة والكميات التي يتم جردها آخر كل شهرين، وأي فاتورة يتم تنزيلها مصادَق عليها
لا يمكن تغييرها إلا بموافقة المدير، وإرسال إشعار إلى المالك: تم تغيير فاتورة، بالتاريخ والوقت، بالتدقيق، ومن قام بتغييرها ومن طلب تغييرها».
- **Invoice change record.** Every change to an already-saved invoice writes ONE `pos_activity` row of kind `ubah_faktur` (level `warn`,
  `ref` = invoice / goods-in no., new column `detail` = JSON `{doc: masuk|jual, what: koreksi_masuk|batal|koreksi_harga|retur, no, nos?,
  doc_date, party, changes: [{name, qty_from, qty_to, price_from, price_to, total_from, total_to, qty_ret, condition, qty, invoices}], reason,
  requested_by, requested_at, approved_by, approved_role, approved_at, request_id, amount, details?}`). Written by `decide_approval`
  approving `purchase_fix` (manager or owner), `void` and `retur`; `request_purchase_fix` by the owner (direct); `void_sale` (owner);
  `correct_price`. The summary reads "FAKTUR DIUBAH — … | diminta X <time> WIB, disetujui Y <time> WIB". The owner's bootstrap
  `notifications` include these rows made by others; the owner app shows them in the bell ("Faktur diubah (n)").
- A saved goods-in note is never edited in place: the only route is `request_purchase_fix` (cashier → manager, manager → owner, owner
  direct); a correction adds its own `KOREKSI` row.
- `list_invoice_changes {from, to}` (owner, manager, akuntan) → `{changes: [...]}` newest first; purchase prices of goods-in changes only
  for whoever may see costs (`akuntan_sees_cost`); `summary` only for the owner.
- **Stock count.** Setting `opname_every_days` (default 60, 7–180): `set_opname_every {days}` (owner or manager; `save_settings` for the
  owner too). Setting `opname_state` (kept by the server): `since`, `last_full`, `last_full_by`, `cycle_from`, `counted` (product ids; sent
  to the apps only as `counted_n`). Every APPLIED count (owner direct, or approved) adds its products to the cycle; when the cycle covers
  ≥ 90 % of the active products, `last_full` = today. `bootstrap.opname = {every_days, last_full, since, next_due, days_left,
  status: ok|due|overdue, counted_n, active_n}`; `stock_count` (owner) and `decide_approval` (opname) return the new `opname`. The first
  bootstrap sets `since`; once overdue, the next bootstrap writes one `notifikasi` (user `Sistem`, ref `owner,manager`) per due date.
- **`daily_report`** adds `report.goods_in = {count, lines, qty, mismatch, total?, notes: [{purchase_no, supplier, at, by, match_status,
  match_notes, carrier_*, lines: [{product_id, name, unit, qty, exp_date, stock_now, shop_now, cost_price?, total?}], changes_today}]}`
  and `report.invoice_changes = {count, list}` (cost fields only for whoever may see costs).
- Worker fix: `correct_price` now loads its sales date range (on the Worker it always answered NOT_FOUND before).

## Repack on a cashier's request (v38, owner 2026-10-12)

«المالك يصله إشعار فقط، والمدير والمحاسب يوافق على الكمية والعملية كلها، والكاشير هو الذي يطلب القيام بها، لكن يجب التأكد: ممكن 2 كاشير يقوم
بنفس الطلب والتعليب، انتبه منها»

- `request_repack {client_id, to_product_id, to_qty, from_qty?, packaging_cost?, exp_date?, note?}` — **kasir only** (owner / manager use
  `repack`). Nothing moves in stock. Creates approval `kind: 'repack'`, `approver_role: 'mgr_akuntan'`, `ref` = the BULK product id,
  `client_id`, payload `{to_product_id, to_name, to_unit, from_product_id, from_name, from_unit, pack_size, to_qty, from_qty, from_typed,
  expected_qty, yield_pct, loss_qty, bulk_stock, packaging_cost, exp_date, note}`. One `notifikasi` (ref `owner,manager,akuntan`; warn when
  the yield is below 95 %). → `{request_id, approval}`.
  - **Resend:** the same `client_id` returns the request already made (`duplicate: true`, decided or not) — a double tap / retry /
    offline resend never makes two.
  - **Lock:** while a repack request for the same bulk product is pending, a new request (any pack of that bulk, anyone) — and a direct
    `repack` by the owner / manager — answers `REPACK_PENDING` with `pending: {request_id, cashier, created_at, from_name, to_name, to_qty,
    stale}` and a message naming who asked and when. The Worker re-checks this on the database after writing (two requests at the same
    moment: the later one is cancelled at once, `decided_by: 'Sistem'`) — `ops.guard` `repack_lock` in `worker/src/core.js`.
- `decide_approval` on `repack` (manager or accountant; the owner may too; first decision wins — the Worker claims the row with one
  conditional UPDATE, `ops.guard` `decide`): `approved` with optional corrected `to_qty` / `from_qty` → validated again, the bulk stock is
  checked NOW (`REPACK_STOCK` with the stock left — nothing moves, still pending), then the same repack as `repack` (`pos_repacks` row with
  new columns `requested_by`, `approved_by`, `request_id`; `user` = the cashier; the KEMAS ULANG rows name both) → `{stock, repack}`; the
  approval payload gets `final: {to_qty, from_qty, expected_qty, yield_pct, loss_qty, repack_id, corrected}`. `rejected` → nothing moves.
  One `notifikasi` to the owner + the other approver (approved: final quantities, yield / loss, the correction; warn below 95 %).
  No generic `keputusan` line for repacks.
- `cancel_repack {request_id, note?}` — the cashier who asked or an approver (manager / accountant / owner), only once the request has
  waited 24 h (`TOO_EARLY` before) → status `cancelled`, notice to owner / manager / accountant. Frees the lock.
- `repack` by the manager now also sends the owner a `notifikasi` (the owner's own repack: no notice).
- Apps: Khair Kasir "Lainnya → Kemas ulang" (kasir: request; manager: direct), status in "Permintaan saya" (+ "Batalkan" after 24 h), the
  manager's inbox card; owner app Persetujuan card (manager + accountant, quantities editable, live yield), Gudang → Kemas ulang history
  "Diminta X · disetujui Y".

## Fingerprint / face login — passkeys (v77)
Owner 2026-11-06 («هل يمكن ان يتم الفتح ببصمة او بالوجه», choice «أ»). WebAuthn passkeys made by the phone's own lock (fingerprint, face
unlock, Face ID, Windows Hello); only the public key is kept (`pos_passkeys`: `cred_id`, `user_id` = `pos_users.id`, `public_key` SPKI,
`alg` −7 ES256 / −257 RS256, `sign_count`, `last_t`, `device`, `created_at`, `last_used_at`). Roles owner / manager / akuntan / sales;
a **kasir account never gets one** (shared shop device: a phone accepts any fingerprint enrolled on it). Worker: `src/passkey.js`;
checks shared with the apps' demo: `shared/passkey.js` (`KPasskey`), demo twin `shared/passkey-mock.js`.

| Action (POS endpoint) | Credentials | `data` | Response |
|---|---|---|---|
| `passkey_begin` | `key`, `user` (no PIN) | — | `{challenge, allow: [cred_id]}` · `NO_PASSKEY` · `LOCKED` |
| `passkey_login` | `key`, `user` (no PIN) | `{cred_id, authenticator_data, client_data, signature}` (base64url) + `device` | the ordinary `login` answer + `pin_hash`, `via_passkey: true` · `PASSKEY_FAIL` (counted like a wrong PIN; 5 → `LOCKED`) · `PASSKEY_EXPIRED` / `PASSKEY_GONE` / `NO_PASSKEY` (not counted) |
| `passkey_add` | own PIN (never the master code; not under `must_change`) | `{cred_id, public_key, alg, client_data, authenticator_data, label}` | `{passkey: {cred_id, device, created_at}}` · kasir → `FORBIDDEN` |
| `passkey_list` | own PIN | — | `{passkeys: [{cred_id, user, mine, device, created_at, last_used_at}]}` — the owner: every account's |
| `passkey_remove` | own PIN | `{cred_id}` | `{removed}` — own, or any for the owner |

- The challenge is `k1.<user id>.<ms>.<random>.<HMAC(store key)>`: nothing is written to make it; good for 3 minutes; a passkey keeps
  the time of the last challenge it answered (`last_t`), so a signed login can never be sent twice. Checked: client data type and
  challenge, origin (`https://officezied-prog.github.io`, more only through the dashboard variable `PASSKEY_ORIGINS`), the host hash,
  user present + **user verified** flags, the signature, the counter (never back when it counts).
- A verified `passkey_login` runs as the user's own `login` with the PIN hash the server keeps (lock-outs, `must_change`, tamper lock,
  activity log as with a PIN); the app then sends that `pin_hash` with each request as after a PIN login.
- A new PIN (`change_pin`, or `save_user` with a `pin_hash`) or an account switched off (`save_user` `active: false`) removes that
  account's passkeys. At most 10 an account (the oldest go). Each one turned on / off is in the owner's activity log (`keamanan`).

## A cancelled sale leaves its drawer (v78)
`void_sale` and an approved `request_void` take the sale out of its cashier's drawer (`pos_shifts` row of the sale's `shift_id`): its
cash / transfer / QRIS / card / debt parts, total and count; when the drawer is already closed, also `expected_cash` (− the cash part)
and `difference` (+ the cash part). Done once per sale (`pos_sales.drawer_undone`). Sales cancelled before v78 were corrected once by the
Worker (activity line by "Sistem", kind `kas`).

## Audit harian: the manager or the accountant sends it, once a day (v79)
- `audit_mark` (owner, manager, accountant) `{ date? }` (default today, Jakarta) → `{ audit: { date, by, role, at }, already }`. The
  first call of a day is kept in setting `audit_sent` (`{ 'YYYY-MM-DD': { by, role, at } }`, the last 40 days) and logged (activity kind
  `audit_harian`); a later call returns the first sender with `already: true` and changes nothing. `{ date, peek: true }` only reads
  (`audit: null` while nobody has sent it): the app's evening check, at most every 10 minutes while its reminder shows.
- `daily_report` also returns `audit` (the day's sender, or `null`).
- `audit_wa` (owner only, own PIN; handled by the Worker, `src/audit.js`) `{ op }`: `'status'` → `{ on, set: { token, phone, waba },
  template (APPROVED / PENDING / REJECTED / MISSING / UNKNOWN / null without the secrets), time, recipients: [{ role, name, has_number }],
  last }`; `'register'` → the template `khair_audit_harian` sent to Meta for review (`templates: [{ name, status }]`, `EXISTS` when it is
  already there); `'test'` → the template to `wa_owner_number`.
- The reminder (Worker cron, every 2 minutes): from `report_time` (default 21:00, Jakarta) until midnight, while `audit_sent` has no entry
  for today and `audit_remind.date` is not today, each active manager / accountant with a number (`wa_manager_number`,
  `wa_akuntan_number`) gets ONE message `khair_audit_harian` ({{1}} name, {{2}} "08 November 2026"); the day is claimed first in setting
  `audit_remind`, results kept there and logged for the owner (activity by "Sistem", kind `audit_harian`, `warn` on a missing number or
  a refusal). It shares the monthly WhatsApp cap `brad_wa_cap` and counter with Khair Order Brad. Without `WA_TOKEN` + `WA_PHONE_ID`
  nothing is read or sent.
- Settings key `wa_akuntan_number` (owner's Pengaturan → Laporan harian).

## The staff's cashier list (v81, 2026-12-08)
- `save_sale` takes `extra_fee` (Rp, ≥ 0, ≤ 1 000 000 000) + `extra_fee_note` (≤ 120 characters, required when there is a fee:
  `INVALID` "Tulis keterangan biaya tambahan"): an extra cost on the bill (ongkir, bongkar muat …), added to the total, never part of the
  discount (`total = subtotal − discount + send_fee + extra_fee`); stored on `pos_sales.extra_fee` / `extra_fee_note`, returned by
  `get_sales` / `get_sale`, printed on the receipt and the A4 invoice.
- A special price per line: an item's `unit_price` other than the system price (retail / wholesale by quantity) is the price of that
  invoice only; below the system price it counts as a discount (the cashier's limit and approval apply as before; owner / manager
  freely). The apps send it as `items[].unit_price` (Khair Kasir and the owner POS: tap the line's price).
- `save_expense`, `receive_payment`, `cash_move` keep the form's `client_id` (`pos_expenses.client_id`, `pos_payments.client_id`, the move's
  `cid` in the drawer's `moves`): the same form sent again (its answer was lost, the outbox sent it) answers `{ ok: true, duplicate: true,
  … }` and records nothing. `save_expense` also returns `shift` (the drawer with the expense in it).
- `set_kasir_show` (owner, manager) `{ items: [{ id, show }] }` (≤ 500 a request; the app sends longer lists in parts) → sets
  `pos_products.kasir_hide` (true = not in Khair Kasir's grid / name search; a scanned barcode still sells it; the product stays in the
  product list, never deleted) → `{ ok, shown, hidden, products }`; activity kind `produk_kasir`. Others: `FORBIDDEN`.
- `report_error` (any staff account) `{ app, view, version, message }` → one activity line (kind `app_error`, `warn`); the apps
  (`shared/err-guard.js`) send at most 5 a day per device, plain words only.
- `repack_setup_ask` (kasir, manager, owner) `{ bulk_id, pack, size?, materials?, note? }` → the manager and the owner are told (notice
  `warn` + activity kind `atur_kemas`) that a pack must be set up; nothing else changes. `NOT_FOUND` (no such bulk), `INVALID` (no pack name).
- `save_purchase`: a line without a price (`cost_price` 0) keeps the product's cost price (it used to average it towards 0); a priced line
  still gives the weighted average with the stock on hand.

## The manager and the accountant see purchase prices by default (v82, 2026-12-08)

- `settings.akuntan_sees_cost` defaults to `true`: whoever has `costOk()` (the owner; the manager and the accountant unless the owner
  switched it off with `save_settings { akuntan_sees_cost: false }`) gets `cost_price` / `total_cost` on products, goods-in, repacks,
  supplier returns (`list_returns`: `value`, `refund`, line `unit_price` — the manager too now) and the photo list's supplier prices.
  `profit` / `line_profit` stay the owner's. A cashier never gets costs.
- An older database that stored `false` is switched to `true` once by the last POS self-migration; a later `false` stays.

## Margins and profit are the owner's alone (v83, 2026-12-09)

- Whatever `akuntan_sees_cost` says, only the owner gets profit and margins. `profit` / `line_profit` (sales), `profit_loss` and the
  year report already were; now also:
  - notices (`bootstrap.notifications`): the "| laba x% → y% (Rp … → Rp …)" part is removed for every non-owner; "cost_price a→b"
    still follows `costOk()`;
  - discount approvals (`list_approvals`, `check_approval`, `request_discount`): `profit_before`, `profit_after`, `margin_before`,
    `margin_after` and the summary's "| laba …" are removed for every non-owner; the manager instead gets `under_cost: true|false`
    (the discount sells under cost or not). A cashier gets neither.
- `finance_position` is unchanged (stock at cost per `costOk()`); the apps show HPP / laba of the period to the owner only.

## The device pass: a stranger's wrong PINs cannot lock the staff out (v84, 2026-12-09)

- Every answer `ok: true` to a request signed with the account's OWN PIN (or its fingerprint / face login) carries
  `dev_trust` when the request sent none or an old one: base64url HMAC-SHA256 of a server-only random secret (table `pos_secret`,
  made on first use, never sent) over `trust|<user id>|<pin_hash>`. Never for the owner's master code, never on `change_pin` /
  `save_user` (a new PIN makes a new pass; it comes with the next request). The apps keep it per account on that phone
  (localStorage `kpos.trust`, shared by the Khair apps) and send it as `dev_trust` in every request body of that account, the login
  included; the stored-photo GET sends it as the header `X-Khair-Trust` (only when the phone has one).
- Wrong PINs (and refused fingerprint logins) from a request WITHOUT the account's pass count on `pos_users.ext_fail` and lock with
  `ext_locked_until` (same tiers as v71: 5 → 15 min, 10 → 1 h, 15 → 6 h, 20+ → 24 h); that lock refuses only requests without the
  pass, so the staff's own phones keep working while someone else guesses. Wrong PINs typed on a phone WITH the pass count on
  `fail_count` / `locked_until` as before (own typos). A right PIN clears `fail_count`, and `ext_fail` only while no stranger's
  lock runs (the guesser's count keeps growing). The owner's `clear_tamper` and a new PIN (`save_user`) clear both; `bootstrap.users[].locked`
  (owner) is true for either lock, and the owner app shows "Buka kunci" for it.
- Bodies over 12 MB are refused before they are read (`413`, `{ ok: false, error: 'INVALID' }`); the largest photo is 8 MB.

## Ekspor ke Excel (v85, 2026-12-30)

No new action: the owner app builds the file on the device (`shared/xlsx.js`, `KXlsx.make` → a real `.xlsx`) from `bootstrap` (asked
again just before the file is made, so the quantities are the server's) and, when "Jumlah terjual" is ticked, one `get_sales` of the
chosen period (≤ 365 days). What an account may see is decided by those two answers as before: no `cost_price` for a role the owner's cost
setting excludes, no profit for anybody but the owner. v86: the group "Pergerakan stok" (opening, in, sold, other, balance) comes from
`stock_report` below.

## Laporan inventaris (v86, 2026-12-30)

Owner, manager, accountant (a cashier: `FORBIDDEN`). Read only, counted as reports by the quota guard.

- `stock_report { from, to }` (Jakarta days, `to` ≤ today) → `{ from, to, at, see_cost, rows: [{ id, stock, open, in, sold, adj?, kemas?,
  retur?, close, cost? }] }`, one row per product. `close` = the balance at the end of `to`, `stock` = now; always `open + in − sold + adj +
  kemas + retur = close`. `in` = goods-in and their corrections; `adj` = counts, corrections, imported quantities; `kemas` = repacks; `retur` =
  good goods a customer brought back, goods sent back to a supplier, and a sale of before the period cancelled in it. A sale cancelled within
  the period never happened. `cost` only for whoever sees costs (`costOk()`). Movements are summed in SQL from `from` to now; the calculation is
  `shared/stock-moves.js` (`KStock.compute`), the same file for the Worker and the demo server. A product created with a stock has no
  movement: that quantity is opening stock.
- `cost_history { product_id }` (last 200) or `{ from, to }` (last 1,000) → `{ changes: [{ id, at, date, product_id, name, from, to, stock,
  source, ref, note, user }] }`, newest first; `source`: `ubah` (by hand / approved request), `masuk` (goods-in average), `kemas`, `impor`,
  `koreksi` (a corrected note). Whoever does not see costs: `FORBIDDEN`.
- Table `pos_cost_log`: one row per change of `pos_products.cost_price`, written in the same batch as the product (`logCosts` in `done()`,
  `backend/process.js`), whatever caused it. Filled once with the older changes made by hand (`pos_approvals` kind `price`).
- `change_price` with only `cost_price` is now allowed to the accountant who sees costs: it waits for an approval (since v87 the manager's; her own change applies at once);
  the owner's own change applies at once.
- `pos_sales.voided_at`: the moment a sale was cancelled (older ones: from their approval / the activity log, else the sale's day).
- `import_products`: a changed `stock` of an existing product writes a `PENYESUAIAN STOK` row (note "Impor produk (CSV)", cost 0: no gain or
  loss in the profit).

## Price changes, older products, stock below 0 (v87, 2026-12-30)

- `save_product` on an existing product checks only the fields that changed: a name, barcode, category, unit, supplier, size, weight or pack
  set-up left exactly as stored is accepted as it is (products imported before the rules existed), so a price can always be entered.
- `change_price`: see the table. `decide_approval` of kind `price`: the owner, or the manager (a cost change only while
  `akuntan_sees_cost` is on); the accountant no longer decides prices. Both answers carry `owner_told: true` when the owner got a copy.
- Notices (`pos_activity`, kind `notifikasi`) may carry `detail`: `{"k":"price","pid":<product id>,"cost":true|false}` or `{"k":"minus"}`. A
  notice by `Sistem` also reaches the person whose action caused it. `bootstrap.notifications`: the 40 newest, plus the 40 newest price
  ones, with only the last "sudah dikirim ke pemilik".
- `bootstrap` (any role) asks the manager about active products with a stock below 0: one notice for the new ones, again after 7 days; the
  setting `neg_told` (`{product id: day}`) is the server's own and never leaves it.
