# Khair Mart POS — project notes

Self-contained HTML PWAs under `khair-pos/` (owner `index.html`, cashier `kasir/`,
field-sales `sales/`, cold-storage `gudang/`), served via GitHub Pages from `main`.
Tests: Playwright under `khair-pos/tests*`.

**Live app links (GitHub Pages):**
- Owner / manager / accountant (المالك/المدير/المحاسب): https://officezied-prog.github.io/zied/khair-pos/
- Cashier (الكاشير): https://officezied-prog.github.io/zied/khair-pos/kasir/
- Field sales rep (المندوب): https://officezied-prog.github.io/zied/khair-pos/sales/
- Cold storage (البرادات): https://officezied-prog.github.io/zied/khair-pos/gudang/
- Cold-store orders, trial app (طلبيات البراد — تجريبي): https://officezied-prog.github.io/zied/khair-pos/brad/ (demo: `?mock=1`)

**Installing on phones (v45–v46):** recommended = Chrome install (a WebAPK Google signs: no warning). Each login card
shows a green "Pasang / تثبيت" card from `shared/install-btn.js` (Chrome's `beforeinstallprompt`; iPhone: Share → Add to
Home Screen hint). Alternative = APKs (Trusted Web Activities) on the release `android`
(`…/releases/download/android/khair-<owner|kasir|sales|gudang>.apk`), built by `.github/workflows/android.yml`
from `khair-pos/android/`; the signing key is `khair-pos/android/khair-release.p12.enc`, encrypted with the repo secret
`ANDROID_KEY_PASSWORD` (never lose it: a new key means everyone reinstalls). Digital Asset Links live in the repo
`officezied-prog/officezied-prog.github.io` (`.well-known/assetlinks.json`, copied from `khair-pos/android/assetlinks.json`).
The owner APK (also the manager's and the accountant's app) and the kasir APK also print on a paired Bluetooth receipt printer by themselves (v58: `khair-pos/android/native/KhairPrintActivity.java`,
added by `build.mjs`; the page opens `intent:…;scheme=khairprint`; v59: `intent:site-settings…` opens Chrome's site settings, where the
attendance camera is allowed again after a refusal); a Chrome install prints through RawBT / BLE / USB instead.

**Printer + scanner fix (v64, owner 2026-10-20: «لا يمكن تواصل التطبيق بآلة استخراج فاتورة الدفع الصغيرة ولا يمكن التواصل مع قارئ الباركود»):**
the APK print activity called `isDiscovering()` / `cancelDiscovery()`, which need `BLUETOOTH_SCAN` on Android 12+ (not declared, not
needed: it never searches) — every print failed before the printer was called; now best effort, a failed print shows why with "Coba
lagi" / "Pilih printer lain", a refused permission opens the app's settings. **The APKs must be reinstalled once** (same key: over the
old one, data kept). `printer.js` keeps the APK's own printer way (`kprint.cfg.app`) and its package per app (`kprint.app:<package>`), so
a Chrome tab's choice or the other Khair app no longer hijacks it. Scanners: `shared/scan-wedge.js` (KWedge) reads keyboard-type
(USB / Bluetooth HID) scanners on every screen with nothing focused, over the last receipt / quantity sheet, in goods-in one item after
another (a burst typed into a number box is put back and read as a scan); UPC-A ↔ EAN-13 leading zeros match; "Pemindai barcode"
(Lainnya / Pengaturan) = the steps + a test scan.

**Daily summary + goods-in confirmation (v65, owner 2026-10-20):** Laporan → Harian lists EVERY invoice of the day (each opens with all its
lines, discount, fee, how it was paid, the debt) and EVERY product sold, with "Cetak / PDF" and two CSV files; the accountant sees it too.
Sales are kept for good (nothing deletes a sale; a void only marks it). Goods-in: every supplier note of the last 30 days (v66: also the ones from before 2026-10-20) waits for the manager /
accountant (`confirm_purchase`, Perhatian), who mark it paid now (cash / transfer / QRIS → a supplier payment allocated to the note, money
out of the day; "from my drawer" only with an open shift) or on credit until an agreed date (`pay_status 'tempo'`, `due_date` on the note's
lines = the supplier's debt; due ≤ 3 days / late in Perhatian and in the supplier's ledger; a later payment covering it marks it 'lunas').
An older note already paid and recorded is confirmed "Sudah dibayar sebelumnya" (`paid_before`: no second payment). Not an expense (the goods' cost counts when sold). Paying a debt later still goes through the owner's pay plan.

**majoo-like screens (v67, owner app 3.0.0; owner 2026-10-20, four majoo screenshots: «اضف هذه المميزات»):** Laporan modes "Detail"
(every invoice of a range: cards total / transaksi / bersih / pembayaran / piutang, search, filters, eye → the receipt, CSV) and "Grafik"
(sales / transaksi / produk per day / week / month, SVG line chart + table + CSV) — owner, manager, accountant, from `get_sales` only.
View "Keuangan" (owner + accountant; the manager only with the owner's cost setting): laba rugi chart + table (same numbers as Laporan),
saldo kas & bank (open drawers' cash; each store account = the owner's "saldo awal" `acct_opening` via `set_account_opening` + money in −
out on that account since; money tied to no account shown apart), neraca (receivables, stock at cost, supplier debt / prepaid) — one
aggregate-SQL call `finance_position`. Gudang tabs "Bahan baku" (bulk goods + packaging materials + price list, CSV, import) and "Produksi
stok" (repacks of a range incl. open / cancelled, CSV, "Tambah" → Kemas ulang). A repack's costs follow the owner's cost setting.

**v68 (owner 3.1.0, kasir 1.8.0; owner 2026-10-20):** the accountant opens Gudang with "Bahan baku" + "Produksi stok" only (`gdTabs()`).
Receipt printers print the store logo (logo.png → black / white GS v 0 raster, small: 160 dots on 58 mm, 192 on 80 mm, centred by blank
dots; "Cetak logo toko" in Printer struk) and a SHORT receipt («اريد عدم اضاعة الورق»: one line an item, the number with the employee,
no Umum / Kasir lines, ESC 3 26). **Invoice number `DD/MM/YYYY/HHmm/N`** (owner's choice «20/10/2026/1542/12»): the sale's day + time
(Jakarta), N = its number in that day for the whole store (`pos_sales.day_seq`, unique (sale_date, day_seq); the day's older KM… count;
a void keeps its number); two cashiers at the same moment → the Worker runs the later request again (`handleRequest` retry); the
employee's name is printed beside it. Goods-in "Dibayar dari laci kasir" (cashier app): cash paid at delivery with amount, why
(barang → a supplier payment `[dari kas]` allocated to the note; ongkos kirim / bongkar / lainnya → a drawer expense), time, note and a
required photo, all inside the same `save_purchase` (`data.drawer_pay`, `pos_purchases.drawer_pay`); the confirmation then records no
second payment.

**New versions reach phones by themselves (v49):** `shared/app-update.js` (KUpdate) re-reads the app's own page
(`cache:'no-cache'`, a 304 when unchanged) on open, on return to the screen (≥5 min) and every 30 min; another
`APP_VERSION` there → it reloads itself on the login screen / when untouched since it opened, otherwise a green
"Perbarui / تحديث" bar (one tap, the session stays); never twice for the same version. The service workers fetch pages
and code with `cache:'no-cache'` too. So **always bump `APP_VERSION`** with every app change: it is the update signal.
**The version is always on screen (v69, owner 2026-10-20: «عند فتح التطبيق اريد ان ارى عدد الإصدار»):** on every login screen and in
every app's top bar, phones included (owner `#tb-sub` "POS · v…", the store key only on computers; kasir `#tb-ver`; sales `#tb-user`;
gudang (now `APP_VERSION` + KUpdate too) and Brad `#hd-ver` under the title). The first time a new version opens on a phone, KUpdate
shows a short green note "Aplikasi diperbarui ke versi …" (`#kupd-ok`, `localStorage kupd.seen:<app folder>`; never on a first
install, never blocks a tap).
**v70 (owner 3.1.2, kasir 1.8.2, sales 1.9.9):** text keys defined twice with different texts showed the later text on both
screens (Beranda "Semua aman" → "Belum ada pekerja…", the drawer-opening approval → the bank help, the field orders map → "Penjualan &
faktur hari ini", the photo list's "Referensi"); each screen now has its own key, and `tests/i18n-keys.spec.js` fails on any new such
clash (add a deliberate replacement to its `REPLACED` list). Photo API `scan_expense` with `data.read === false` = an evidence photo
(the cashier's drawer payment at goods-in): stored in R2 + `pos_photos` without the AI call (`ai: 'skipped'`, `extracted.stored_only`,
no "perlu cek").
**Security (v71, owner 2026-10-21: «حماية التطبيق حتى لا يتمكن أي شخص من اختراقه … سرية تامة»):** one login gate in front of EVERY
endpoint (`worker/src/authgate.js`, called by `index.js` for POS / field / chat / att / photo + its file GET / cold / Brad): the store key
first (constant time, no D1 read when wrong — a flood cannot use up the free reads), then the PIN against `pos_users` only; wrong PINs
are counted on all endpoints together and lock longer each time (5 → 15 min, 10 → 1 h, 15 → 6 h, 20+ → 24 h), each lock logged for the
owner (activity kind `keamanan`, danger); a refusal writes nothing else. Data per role: no POS bootstrap for sales reps; a cashier's
settings without `brad_*` / `cold_*` / `att_*` / lala / `locked_accounts` / `limit_agreements`; a cashier's `get_sales` = 62 days of
sales / items / goods-in + own drawer via `shiftOut`; `list_photos` owner / manager / accountant only (supplier unit prices per
`akuntan_sees_cost`); notices and the "Balas" quote hide cost prices / margins (`noticeOut`, `ntSafeText`); a master-code session never
edits an owner account. Never put personal data (names, phones, bank accounts, addresses) or anything about the store key (length,
hashes) in the repo: it is PUBLIC.
**v72 (owner 3.2.0, kasir 1.9.0; owner + manager 2026-10-22):** `shared/measure.js` (KMeasure — sizes written in product names: kg / g /
gr / ons / L / ml, ½, 1/2, "10 x 500 g"; a kg / liter UNIT wins over the name; two different sizes = unclear → no check) is loaded by the
owner and cashier apps AND concatenated before `backend/process.js` by `worker/build.js`. A pack's content (`repack_qty`, in the bulk's
unit) must match the names within 3 % («هناك خطاء في العملية الحسابية»: "Garam Himalaya 1 kg" from "… 25 Kg" set up as 1 karung → 2 karung
planned 2): `set_repack` / `save_product` refuse `SIZE_MISMATCH` (with `want`), `repack_start` refuses a wrong set-up, `repack_finish`
confirms an older wrong start with the right size; stored exact (12 decimals: 1/18 must not plan 17); `KMeasure.packs()` = the planned
packs everywhere. The content box takes "1 kg" / "500 g" (auto-filled from the names); a wrong set-up is red with a one-tap fix
(owner / manager; also in Khair Kasir); the repack screens show "1 karung (25 kg) = 25 pcs" and, for whoever sees costs, the raw material
per pack (bulk cost ÷ that). Khair Kasir: "Catatan keuangan hari ini" (the cashier's OWN sales by method, debt payments, drawer
expenses / payments / cash moves — the cash total hidden while his drawer is open; `get_sales` now gives a cashier his own payments and
expenses) and "Daftar faktur" (every invoice of a day, mine / all, search, open → receipt; a voided one stamped, never printed again).
Nothing deletes a record (a shift keeps every move — it kept 100). Goods-in history: `list_purchases` (light: only pos_purchases, any
period ≤ 400 days, supplier / note search; a cashier 62 days) + date range, search, total, CSV in the owner app. Khair Kasir sells by
weight ANY product whose name says its weight ("Madu … 1 Kg", "Coklat 2 kg"): "⚖ Timbang" in its quantity sheet → grams → qty =
grams ÷ the unit's grams (0.35 of a jar, priced and taken from stock as such; receipts print "350 g"); cards show Rak AND Gudang always
(an opened unit as "1 pcs + 650 g"); more than the shelf → "Ambil … dari gudang & tambahkan" (a recorded `move_stock`, then into the cart).
**v73 (owner 3.3.0, kasir 1.10.0; owner 2026-10-22: «عند إدخال … أي بضاعة جديدة هل يمكن … إعادة التعبئة أم لا؟ يجب أن يجيب عنها الموظف»):**
`pos_products.repackable` (self-migration): every NEW product must answer "Bisa dikemas ulang?" (Khair Kasir's "Produk baru" and the owner
app's product form; not for a packaging material, not for a pack made from a bulk); a cashier's answer rides on the manager's review card.
Yes = listed at once in Gudang → Bahan baku as "Barang curah" ("kemasannya belum diatur" until a pack is set up) and offered right after
the packed bulks in the repack picker. An older app that does not send it changes nothing (the server keeps the stored answer).
**v74 — the free D1 day can no longer stop the shop (owner 3.4.0, kasir 1.11.0, sales 1.9.11; owner 2026-10-25: the shop stopped at
15:00 and sold with majoo — «أريد أصلح هذه نهائياً … مجانية وآمنة»):** that day 6.1 M rows were read (free: 5 M a day, reset 07:00 WIB):
every request read the tables it loads whole (all 1,873 products …, ≈2,700 rows), and the apps re-sent an outbox item the server
REFUSED every 30 s all day. Now (1) `worker/src/tablecache.js`: the tables read whole (`CACHE_TABLES`, checked by test/v74.test.js against
every `Q.all` / `all()` loader) are kept in the Worker's memory by version — table `pos_meta` (`epoch` + `ver:<table>`), raised by the
adapter IN THE SAME D1 batch as every write to the table (`writtenTable`), read with today's count each request (a few rows); stale
tables are read again with their version, and at least every 30 min; any failure of that path falls back to the plain reads.
(2) Quota guard: today's reads ≥ 70 % → reports + chat answer `QUOTA`; ≥ 90 % → only `ESSENTIAL` actions (login, bootstrap, sales,
payments, the drawer, field visits). (3) `recordUsage` also counts `rd:<route>:<action>` per UTC day (what read the most); a server
fault is logged (`console.error('khair-pos fault' …)`, `wrangler tail`), never sent to the app. (4) Apps (owner, kasir, sales): an
answer `SERVER` / `QUOTA` / a non-JSON answer = `serverDown()` → a NetError (offline sign-in with the known PIN, sales into the outbox,
sent later); the outbox (`outboxDue` / `outboxFailed`) sends a refused item only by hand ("Kirim sekarang") or drops it, and after a
server fault waits 30 s, 1, 2, 4 … 30 min (a lost connection: every 30 s, as before).
**v75 — reads through indexes only (server only, apps unchanged; 2026-10-28 review: 27/10 read 2,477,882 rows for 13 sales):**
SQLite reads `col >= ? ORDER BY id` by scanning the whole table, so every open range is closed at `HIGH` (`'~'`, `src/db.js`; `Q.gte`
too); the goods-in attention lists (`Get Unchecked / Due Purchases`, 573 rows a request) run at bootstrap only; `Get D1 Usage` only
for `list_approvals` and only `d1_read` / `d1_write`; `Get Approvals` is a UNION of index lookups (the OR scanned every approval).
Missing indexes added (`build.js` INDEXES → schema.sql, and the self-migrations for the live D1: pos_api_usage month, pos_approvals
kind, the field tables' date / client-id / order-id / status, pos_tracks, pos_attendance). `test/v75.test.js` runs the frequent
requests of every endpoint and fails on any read that scans a growing table (whole cached tables and `pos_settings` / `pos_users`
excepted). `recordUsage` makes the day's counter row and counts it in ONE batch (concurrent requests made 7 rows of one counter).
The self-migrations run once per DATABASE (`src/migrate.js`: `pos_meta` 'schema:pos' / 'schema:field' = statements applied;
at most 40 a request) instead of all 55 on every new Worker instance. Still read in full after each product write: the 1,873
products (≈ 0.5 M rows a day at 13 sales) — the next step if a day gets close to the limit.
**v76 — Audit harian, the shop's daily paper (owner 3.5.0; owner 2026-11-05, his paper «TOKO KHAIR MART — AUDIT HARIAN» as a PDF: «اريدك ان
تجهز مثل هذه كل يوم و ترسلها الى الواتس مع شعار الخير مارت», his choice «أ» = one tap, free; «أرسلها لي وللمدير»):** Laporan → Harian (owner,
manager, accountant) shows the paper filled from the day's records, column by column as the staff wrote it (`auditOf` / `auditGrid` in
index.html, from `daily_report` + the day's `get_sales`, no server change): PEMBAYARAN TUNDA + PEMBELI = every cash-out of the day's drawers
(shift `moves` type out: expenses, staff advances, a supplier paid from the drawer, refunds; a cashier-typed note naming a bank / "setor" =
STOR TUNAI instead), CASH / TRANSFER (running totals) / EDC (QRIS + card) per receipt incl. older debts paid today, SHOPEE / TOKOPEDIA = sales
with that `channel` (whole total), KET = debts given, debts paid, cash added; Zero Pagi = the drawers' opening cash, Zero Malam = the counted
cash once every drawer is closed ("KAS MASIH BUKA" before) with SEHARUSNYA / SELISIH; PENDAPATAN TOKO = cash + transfer + EDC + marketplaces,
PENDAPATAN ONLINE = EDC (as on the paper). "Kirim audit harian" (top of the view, one tap) draws it on a canvas with logo.png, wraps the
JPEG in a one-page PDF (`pdfOfJpeg`, `AUDIT_HARIAN_DD_MONTH_YYYY.pdf`) and opens the phone's share sheet (WhatsApp: the owner's and the
manager's chats, named on the card from `send_to`); without a share sheet (a computer) it is downloaded. Sending today's marks the evening
reminder (`daily_sent`) done. Automatic sending without a tap would need WhatsApp's official API (not set up: no `WA_*` secrets).
**v77 — open the apps with the phone's own fingerprint / face (owner 3.6.0, sales 1.10.0; owner 2026-11-06: «هل يمكن ان يتم الفتح ببصمة او
بالوجه», his choice «أ»):** WebAuthn passkeys (the phone's own lock: fingerprint, face unlock, Face ID, Windows Hello) for the owner, the
manager, the accountant (owner app) and the sales reps (Khair Sales), each on his own phone. **The cashiers' shared device keeps its PIN**
(a phone accepts any fingerprint enrolled on it, so it cannot tell two cashiers apart): the server refuses a kasir account. Turned on once
with the PIN (offered once after a PIN login — "Nanti" = not again on that phone — or Pengaturan / Khair Sales menu → "Masuk dengan sidik
jari / wajah"); then the login screen opens straight into the phone's check when the app is opened (not after an idle lock or "Keluar"),
and the button stays above the PIN pad. The PIN always works (no internet, a new phone). Worker `src/passkey.js` (table `pos_passkeys`,
public keys only; `passkey_begin` / `passkey_login` need only the store key — a verified one runs as the user's own ordinary `login` and
answers its `pin_hash`; `passkey_add` / `_list` / `_remove` need the person's OWN PIN, never the master code); checks in
`shared/passkey.js` (KPasskey: HMAC challenge from the store key, 3 minutes, never twice per passkey; origin, host hash, user-verified
flag, ES256 / RS256 signature, counter), built into the Worker by `build.js` (`src/generated/passkey.gen.js`) and loaded by the apps; demo
twin `shared/passkey-mock.js`. A refused signature counts as a wrong PIN (same lock-out, `authgate.js` `countWrong`). A new PIN or an
account switched off removes its passkeys. The owner sees every account's devices in Pengaturan and removes a lost phone's. The device
keeps only which accounts have one there (`kpos.pk`, shared by both apps). Tests: `worker/test/passkey.test.js` (a real P-256 / RSA key
plays the phone), `tests/passkey.spec.js` + `tests-sales/passkey.spec.js` (Chromium's virtual authenticator; pages on `localhost`, as a
passkey needs a host name). Extra allowed origins only through the dashboard variable `PASSKEY_ORIGINS` (never in `wrangler.toml`).
**v78 — a cancelled sale leaves its cashier's drawer (owner 3.6.1, server; manager 2026-11-06, the Audit harian of 03/11: «customer
payment transfer, kita input cash. sudah ubah ke transfer, tapi di report harian detect minus»):** a cash sale entered by mistake was
cancelled and entered again as a transfer, but `doVoid` never took it out of the drawer — the shift's `cash_sales` (added at each sale)
still held it, so "seharusnya" read Rp 3.266.000 instead of 666.000 and "selisih" -Rp 2.600.000 although the drawer was right. Now
`doVoid` (process.js; `void_sale` and an approved `request_void`) sends `ops.shift_undo`: the Worker (src/core.js `shiftUndoStatements`,
first in the request's write batch via `applyOps(…, pre)`) takes the sale's parts (cash / transfer / QRIS / card / debt, total, count) out
of its drawer with ONE UPDATE — a closed drawer's `expected_cash` and `difference` too — only while `pos_sales.drawer_undone` is not set
(then set): never twice. The sales cancelled before were taken out once per database (`repairVoidDrawers`, pos_meta `repair:void_drawer`,
≤ 200 a request in one batch, one line "Kas kasir disesuaikan …" for the owner); its flag is read with the migrations' own pos_meta read.
Indexes `pos_sales.status`, `pos_shifts.shift_id`. Tests `worker/test/v78.test.js` (the 03/11 numbers), `tests/audit-harian.spec.js`.
**v79 — the Audit harian is sent by the manager or the accountant, once a day, with an evening WhatsApp reminder (owner 3.7.0, server;
owner 2026-11-08: «اجعل المدير ووحيه هو من يرسل هذه الورقة الأخيرة. كل يوم إذا تم إرسالها من واحد فيهما لا يرسلها الثاني. إلى الواتساب يجب أن
يأتي إشعار لهم بإرسالها الساعة 9 بالليل», his choice «أ» = Meta's official WhatsApp API; Wahyu = the accountant):** sharing the paper
("Kirim audit harian") records `audit_mark` (process.js): the first sender of a day is kept in setting `audit_sent` (`{ day: { by, role,
at } }`, 40 days, activity kind `audit_harian`); `daily_report` returns it as `audit`. The card says "Sudah dikirim oleh {by} ({role}),
jam …" / "Belum dikirim hari ini"; the other one is asked ("Kirim lagi?") before sending it again; a mark made offline is sent later
(`au_pending`). The in-app reminder at `report_time` (default 21:00) is the manager's and the accountant's only (no longer the owner's,
who receives the paper), and gone once either has sent it — the app asks the server (`audit_mark` `peek`, a few rows, ≤ every 10 min)
while it shows. **Fixed:** the accountant's app refused "Kirim audit harian" (AUDIT_ACTS lacked `au-send` / `au-pdf`). The WhatsApp
reminder: `worker/src/audit.js` `auditReminderTick` in the 2-minute cron — from that hour until midnight, while nobody has sent it, ONE
template message `khair_audit_harian` to each active manager / accountant with a number (`wa_manager_number`, new `wa_akuntan_number`),
the day claimed first (setting `audit_remind`), the result logged for the owner; nothing is read without `WA_TOKEN` + `WA_PHONE_ID`
(same secrets as Brad, not set yet), shares `brad_wa_cap` / the counter. Owner's Pengaturan: "WhatsApp akuntan" + panel "Pengingat
WhatsApp audit harian" (`audit_wa`: status / "Daftarkan template ke Meta" / "Kirim tes ke WhatsApp saya", owner only). Setup:
`worker/docs/whatsapp-setup.md`. Tests `worker/test/v79.test.js`, `tests/audit-harian.spec.js` (4th–5th).
**v81 — the staff's cashier list (owner 3.9.0, kasir 1.13.0, server; staff 2026-12-08, "pak, for sistem kasir khair mart", owner:
«أريد أن تصلح هذه الأشياء»):** (1) "Daftar harga modal" in Produk (whoever sees costs): cost, last goods-in price / date / supplier, margin,
the products without a cost first, CSV; a goods-in line without a price no longer pulls the cost towards 0 (`save_purchase`). (2/3) Khair
Kasir's Kemas ulang shows its steps and "Kemasan belum ada?" → `repack_setup_ask` (the manager and the owner are told; the manager sets
the pack up, its cost = curah + bahan, in the owner app — Khair Kasir never holds costs). (4) Attendance camera: the face model is loaded
and warmed up (`KFace.warm`) and the location asked for when the kiosk opens, reads at 224 every 120 ms, the check-in sends the average
of two clear readings (fewer "tidak cocok"); a location the server accepted serves 10 min, a refusal asks afresh. (5) A special price per
line (tap the line's price, both POS apps), below the system price = a discount under the usual limit. (6) "+ Biaya tambahan" (ongkir /
bongkar muat / lainnya + note) on the bill, the receipt, the A4 invoice and the daily report (`extra_fee`, `extra_fee_note`). (7) The
"Kasir" tick per product + "Menu kasir sesuai stok" (`set_kasir_show`, `kasir_hide`: never deleted, a barcode still sells it). (8) Every
Rupiah box shows 100.000 while typing (`liveMoney`). (9) Khair Kasir: the payment window is step 2 and nothing is assumed — the way of
paying must be tapped (the v78 cash-instead-of-transfer mistake). (10) An expense / payment / cash move resent by the outbox is recorded
once (`client_id`), the drawer shows it at once; `shared/err-guard.js` (KErr) shows a calm bar on an unexpected error and reports it
(`report_error`, Aktivitas `app_error`). KWedge: typing that moves on to another box starts a new burst (a fast "50000" in Ongkir then
"500000" in Dibayar was read as one scan and emptied Ongkir). Tests `tests/v81.spec.js`, `tests-kasir/v81.spec.js`, `worker/test/v81.test.js`.
**v82 — the manager and the accountant see the purchase price (owner 3.9.1, server; owner 2026-12-08: «الثمن الأول تكلفة الشراء يمكن أن
يراها المحاسب والمدير … المحاسب والمدير والمالك»):** `settings.akuntan_sees_cost` is ON by default (process.js DEFAULT_SETTINGS, the
owner mock): product cost, margins, "Daftar harga modal", goods-in unit prices, the photo list's supplier prices, repack costs, Keuangan
for the manager — profit stays the owner's. A database in use before v81 that stored "off" (the old default) is switched on ONCE by the
last POS self-migration (only where pos_meta `schema:pos` ≥ 61, so a new / test database is untouched); the owner's later "off"
(Pengaturan → "Akuntan & manajer boleh melihat harga beli") stays. Supplier returns' prices now follow `costOk()` (the manager too);
the photo list reads a missing row as the default. Khair Kasir still never holds costs. Tests `worker/test/v82.test.js`.
**v83 — margins and profit are the owner's alone (owner 3.9.2, kasir 1.13.1, server; owner 2026-12-09: «انزع نسبة الربح. لا أريد أن يرى
نسبة الربح المدير والمحاسب»):** whatever the cost setting, the manager and the accountant keep the purchase price only. Owner app
`canSeeMargin()` (= `isOwner()`): the product table's margin line, the "Daftar harga modal" margin column + CSV, the product form's
margin, Keuangan's HPP / laba / margin (`finProfit`; the stock value and equity stay with `finCost` = `canSeeCost`), the discount card's
profit before / after; a price under cost is flagged without a % ("di bawah harga modal", `[data-under-cost]`). Server: `noticeOut`
drops "| laba …" for every non-owner (the cost per `costOk()`); `approvalOut` strips a discount's `profit_*` / `margin_*` for every
non-owner and tells the manager only `under_cost` (07 Oct she saw the profit; Khair Kasir's approval card shows the same note). Sales'
`profit` / `line_profit`, `profit_loss` and the year report were already the owner's. Tests `worker/test/v83.test.js`.
**v84 — a stranger's wrong PINs can no longer lock the staff out (owner 3.10.0, kasir 1.14.0, sales 1.11.0, gudang 1.1.2, Brad 1.3.3,
server; owner 2026-12-09: «وانطلق في الحماية الآن»):** since v71 anyone with the store key could type wrong PINs on a name and lock
that person out of every phone for up to 24 h. Now each phone gets a device pass after a login with the account's own PIN or
fingerprint (`dev_trust` = HMAC of a server-only secret, table `pos_secret`, over `trust|id|pin_hash`; never via the master code; kept
in localStorage `kpos.trust` per account, shared by the Khair apps, sent with every request of that account and as `X-Khair-Trust` on
the photo GET). Wrong PINs from a request without the pass count on `ext_fail` / `ext_locked_until` (same tiers) and lock only phones
without it; the phone's own typos still count on `fail_count` (`worker/src/authgate.js` `countWrong(…, { ext })`, `isTrusted`,
`trustToken`; `passkey.js` too). The owner's "Buka kunci" (Pengaturan → Pengguna) now also shows for a PIN lock and clears both;
a new PIN clears both. Bodies over 12 MB are refused (413) before being read. Tests `worker/test/v84.test.js`,
`tests/device-pass.spec.js`, `tests-kasir/device-pass.spec.js`.
**v85 — "Ekspor ke Excel": whoever exports chooses what (owner 3.11.0; owner 2026-12-30: «عند إرسال المخزون من التطبيق إلى إكسل … نحتاج
الكمية. واجعل هناك خيار ماذا تريد أن ترسل: نوع البضاعة، الكمية، الأثمان، الكمية المباعة خلال فترة … المالك، المدير، المحاسب»):** button
"Ekspor Excel" in Produk and in Gudang (owner, manager, accountant: `openExcelExport`, `XL_COLS`): tick the columns in four groups —
Jenis barang, Jumlah stok (total / rak / gudang / minimum), Harga (the cost per `canSeeCost()`, the margin per `canSeeMargin()`), Jumlah
terjual (qty / value / invoices between two dates, void sales left out) — and the goods (category; all / in stock / low / out / sold in the
period); the choice is kept per account on the device (`kpos.xl`). The stock is read again just before; without internet the file says it
is the device's last stock, and sold quantities that could not be read give a message, never zeros. A real `.xlsx` made on the device
(`shared/xlsx.js`, KXlsx: no library), a barcode as text (a CSV opened in Excel showed "2,26E+12"); second sheet "Info". "Daftar harga
modal" now downloads such a file too, with the stock (it had none). No server change. Tests `tests/excel-export.spec.js`.
**v86 — "Laporan inventaris": the stock report like Majoo's, the stock's value, the cost menu and its history (owner 3.12.0, server; owner
2026-12-30: «a complete Inventory Management and Reporting System, similar to the inventory report shown in the attached Majoo screenshot»):**
new view `inventaris` (owner, manager, accountant), tabs "Laporan stok" (period; Awal, Masuk, Terjual, Lainnya ±, Akhir, Satuan, Harga modal,
Nilai per product; total value = cost × stock of active products, a stock below 0 worth 0, exactly Keuangan's number; value per category;
Excel with a title block — `KXlsx` `top` / `total`), "Harga modal (HPP)" (the v81 cost list, no longer a window, with "Ubah" on each line: the
effect on the total is shown before saving) and "Riwayat harga modal". Server `stock_report` (SQL sums per product, `shared/stock-moves.js`
KStock, shared with mock.js; opening = stock now minus every movement since, so it always adds up) and `cost_history`. **Every cost change is
logged centrally** (`logCosts` in `done()`: table `pos_cost_log`; a handler may set `costWhy`), so a new way of changing a cost is logged by
itself. Who may change a cost: see v87. New
`pos_sales.voided_at`; an import that changes a stock leaves a movement row (cost 0); `stock_adjust` is dated in Jakarta time; the stock card
shows customer returns. Column chooser (v85): + Outlet and "Pergerakan stok". Tests `worker/test/v86.test.js`, `tests/inventaris.spec.js`
(`tests/xlsx-read.js` reads the files).
**v87 — old products take their price; price changes go to the manager, a copy to the owner; a stock below 0 asks the manager (owner
3.13.0, kasir 1.15.0, server; owner 2026-12-30: «بعض الأصناف لا يمكن إدخال تسعيرتها، وهي أصناف قديمة … الصنف الذي مخزونه أقل من 0 ترسل رسالة إلى
المدير … وأي تغييرات في الأسعار ترسل إلى المدير ليتم الموافقة، وترسل لي نسخة أنا … المدير يعدل السعر التكلفة، ولكن ترسل إشعار إلي أنا»):** (1) why:
products imported at the start keep names / barcodes / categories / units / a pack set-up the form's rules refuse, so a new price was
refused with them; and the cost list stopped at 600 of ~1,900 products without a word. `save_product` (and the form, and mock.js) now
checks only what CHANGED (`kept()`, `sameSetup`), the lists go on with "Tampilkan … lagi" (`listMax` / `listMoreHTML`), a first price
needs no reason. (2) `change_price`: the manager's own change applies at once, a cost too; everybody else's request has
`approver_role 'manager'` (the accountant no longer decides prices); only while the owner hides costs (`akuntan_sees_cost` off) a cost
still waits for him. `canDecide` for kind `price` = owner, or the manager (with a cost: while she sees costs), older pending ones
included; `approvalOut` shows her the cost numbers. (3) `tellPrice` / `priceText`: every change, request and decision → a full notice to the
owner (old → new, stock and its value, who, why; detail `{k:'price',pid,cost}`), first on his Beranda ("… kabar perubahan harga" →
`openPriceNews`); the manager gets a 'Sistem' notice "Perubahan harga terakhir sudah dikirim ke pemilik" (only the last is sent,
`noticeCap`: 40 price notices beside 40 others). `noticeOut` hides "harga modal Rp … → …" (`COST_TEXT`) from whoever may not see costs:
keep that wording. (4) `tellNegative` at bootstrap: products below 0 → one 'Sistem' notice to the manager, again after 7 days (setting
`neg_told`); "Lihat" opens Laporan inventaris → minus, "Sesuaikan" is on the stock card, "Balas" answers the owner. (5) Khair Kasir
never holds costs: a request with a cost shows no number and no buttons there (`aprNoCost`), it is decided in the manager's app.
(6) The fresh data that comes in after a login redraws the screen (`refreshData`): Persetujuan keeps the notes, a pay plan's ticks (a
payment the owner had dropped came back ticked and would have been authorized), repack quantities and corrected prices (`aprTyped`,
`AP.kept`, the same person only), and the redraw waits while a finger is down (`tapDone`, ≤ 1.5 s: the tap was lost, a PIN digit on the login screen too). Another person's
login on the same device forgets the last one's approvals, sales and stock numbers first (`forgetUser`), and an approvals list asked for
before the last decision is dropped (`AP.n` / `AP.from`, Khair Kasir too: a decided card came back).
Tests `worker/test/v87.test.js`, `tests/v87.spec.js`, `tests/refresh-keeps.spec.js`, `tests-kasir/credit.spec.js`.
**History cleaned (2026-10-23; owner chose «ب»: the repo stays public and free):** every branch and the `android` tag were rewritten once
(git-filter-repo `--sensitive-data-removal`): the owner's full name, the owner's and the manager's personal WhatsApp numbers, the bank
account, the old notes' store-key hints, the cold stores' agreed rates and a supplier's name are gone from every old version; the owner's
email on old commits became his GitHub no-reply address. The app files are byte-identical; every older commit hash changed. **Never push
or merge from a clone or branch made before 2026-10-23** (it would bring the old history back): clone again. The owner asks GitHub
Support to drop the old pull-request diffs and run the clean-up. Placeholders and test data use made-up names (e.g. "CV Sumber Makmur").


**Backend = "Khair Mart Jumla" (الخير مارت جملة) — LIVE since 2026-10-10.** The owner, cashier
and field-sales apps point at the Cloudflare Worker `https://khair-mart-jumla.officezied.workers.dev`
(D1 database `khair_mart_jumla`, account `c82e2561b81c97de7c59166d7a915924`). Source under
`khair-pos/worker/`: all five workflows (POS, Field, Chat, Attendance, Photo) built from
`khair-pos/backend/*` (the single source of truth, wrapped at build time) — so edit backend
logic in `backend/*`. **Deploy is automatic (v36):** `.github/workflows/worker-deploy.yml` tests and deploys the
Worker on every push to `main` that touches `khair-pos/backend/**` or `khair-pos/worker/**`, once the owner has added
the repo secret `CLOUDFLARE_API_TOKEN` (Workers Scripts:Edit + D1:Edit + Workers R2 Storage:Edit); it creates/binds
the R2 photo bucket `khair-mart-photos` when it can, smoke-tests and rolls back on failure. Without the secret it
skips with a notice (manual fallback: `cd khair-pos/worker && npm run build && npx wrangler deploy`). New D1
columns/tables are added by the Worker itself at runtime (no migration step). `.github/workflows/tests.yml` runs
the worker tests + the three Playwright suites on every PR. This removed n8n's monthly execution wall (the outage cause).

- **n8n (ziedapp.app.n8n.cloud) is KEPT PERMANENTLY as a reference — NEVER delete or modify it**
  (owner's standing instruction). It also stands as instant rollback: revert the apps' host
  swap (`ziedapp.app.n8n.cloud` ↔ the Worker host) in `index.html`/`kasir/`/`sales/` + CSP.
- Google Places search (field app, v34) runs ONLY in the Worker with the secret `GOOGLE_PLACES_KEY` (set by the owner in the
  Cloudflare dashboard — never in the repo/apps); hard cap 4,500 calls/month (`pos_api_usage`) < Google's free 5,000 →
  bill 0; over the cap / no key → the apps keep the free OpenStreetMap search. Only "Pro" fields (no phone/rating/hours).
- `gudang/` (cold storage, `/webhook/khair-cold`) moved to the Worker in Batch C (PR #22) and is shown inside the owner
  app; Phase 2 proper (WhatsApp + Lalamove) is still to do (plan in `khair-pos/worker/docs/phase2-plan.md`).
  Products (v62, owner 2026-10-19: «المدير يعدل و المحاسب بإذن من المدير»): owner and manager edit them (`product_save`); the accountant
  only proposes (`product_request` → table `cold_product_requests`), applied when the manager / owner approves (`request_decide`). The
  manager and the accountant see a "Produk" tab (products only — the rest of the settings stay the owner's).
- **Packaging materials (v63, owner 2026-10-20):** a sticker / jar / box is received at goods-in like any goods (cashier "Produk baru" →
  "Bahan kemasan"): category `Bahan kemasan`, no selling price, `use_for` = JSON `[{p: packId, q: pieces per pack}]`; its price per piece is
  its goods-in cost (weighted average). Never sold (`computeSale` refuses it). The pack's cost includes `cost_price × q` of each material;
  a confirmed repack (`repack_finish` / `applyRepack`) takes `q × made` out of its stock (never below 0, "STOK KURANG" in the notice) with
  a `KEMAS ULANG` purchase row. The manager OR the accountant confirms the packs made (the accountant from her approvals screen); the
  owner's notice carries the cost of one pack (curah, bahan, upah & lain).
- **Khair Order Brad (`brad/`, v60) = stage 1 of that plan as its OWN app until the owner has proven it** (owner 2026-10-18: «في تطبيق
  اخر الان منفصل حتى نتأكد منه قبل دمجه مع القديم»; the gudang app stays exactly as before — do not add the order process to it until he
  says so). Logic `backend/brad/brad-core.js` (KBrad, loaded after cold-parsers + cold-core), Worker `/webhook/khair-brad` (`worker/src/brad.js`).
  Own table `brad_orders` + `pos_settings` keys `brad_*`; it only READS the gudang tables, except the OUT movements written when a car
  leaves (`depart`). The owner's 9 steps with one-tap `wa.me` messages (the cold stores accept only WhatsApp), the order read from a photo /
  message (`claude-haiku-5-5`, unclear photo lines once more by `claude-sonnet-5-5`; no key → rules), the coolers' hours (last order 16:00,
  overtime Rp 300k per started hour after 17:00, Sunday by arrangement with an agreed cost, holidays, Lalamove minutes + 20 %, loading
  30 min a pallet). Time-dependent, so its Playwright tests (`tests/brad.spec.js`) fix the page clock. Own `APP_VERSION` in `brad/index.html`.
  **Stage 2 (v61): automatic WhatsApp** through Meta's official Cloud API (`worker/src/wa.js`, webhook `/webhook/wa`, log `brad_wa_log`):
  the order / car / door / departure go out as approved templates; the cold store's quick-reply buttons and replies ("pintu 12") move the
  order only from its own number (`KBrad.waEvent`, fixed rules). Secrets `WA_TOKEN`, `WA_PHONE_ID`, `WA_WABA_ID`, `WA_APP_SECRET`,
  `WA_VERIFY_TOKEN` (owner, Cloudflare dashboard — never in the repo); without them, over the monthly cap (`brad_wa_cap`, default 3,000)
  or on a refusal, the app sends by hand (wa.me) as in stage 1. Setup steps: `worker/docs/whatsapp-setup.md`. Demo of the whole
  automatic process: `brad/?mock=1&wa=1` (v61.1: on each order a simulated phone of the cold store / driver / customer, with the
  cold store's buttons and a "pintu N" reply to tap). **v62 (app 1.2.0):** the customer books the car himself ("Dipesan pelanggan",
  `via 'pelanggan'`): his WhatsApp message is pasted, `KBrad.parseCarMsg` proposes driver / plate / WhatsApp / vehicle / minutes /
  tracking link (fixed rules), the trip keeps `customer_msg` + `track_url`; the hand-sent car text carries the link, the approved car
  template keeps its six values (no link).
  **Stage 3 (v63 Brad 1.3.0): the Lalamove car booked automatically** (owner 2026-10-20: «ابدأ المرحلة الثالثة: طلب سيارة لالاموف تلقائيًا»),
  Lalamove's official Partner API v3 (`worker/src/lalamove.js`, HMAC-signed like its SDK `@lalamove/lalamove-js` 1.1.0): a fourth
  way in the car step, "Pesan Lalamove otomatis" — `lala_quote` (the cooler → `dest_lat`/`dest_lng` of the order, else the shop's
  `brad_store_geo`) → `lala_book` (priced again; > 5 % above what staff saw = `PRICE_CHANGED`; the month's cap `brad_lala_cap`,
  default Rp 10 jt, 0 = off; a booking lock `brad_lala_locks`) → the trip in `car` (`via 'lalamove_api'`, `lala_order_id`,
  `share_link`, `lala_status` …). The pure core decides everything (`lala_plan`, and system requests `req.__sys === 'lalamove'`
  that only the Worker sets: `lala_booked`, `lala_sync`, `lala_cancelled`, `lala_due`, `lala_services`); the Worker only talks to
  Lalamove. Followed by a cron every 2 min (`wrangler.toml [triggers]`, no-op without keys), the app's refresh (≥ 90 s, ≤ 5 trips)
  and `/webhook/lalamove` (body never trusted: it only triggers a signed re-read): driver found → driver/plate to the cold store
  (the stage-2 car template); picked up at door/loading → `depart`; completed → delivered; cancelled/expired → back to ready.
  "Batalkan Lalamove" = DELETE at Lalamove first. Places pasted as Maps links / WhatsApp locations / "lat,lng" (`KBrad.geoOf`;
  short links via `gmaps.js`). Secrets `LALAMOVE_KEY`, `LALAMOVE_SECRET`; plain var `LALAMOVE_ENV=production` to go live
  (sandbox by default) — dashboard only, never `[vars]` in `wrangler.toml`. Without them / over the cap / refused → the three
  manual ways. Setup: `worker/docs/lalamove-setup.md`; demo `brad/?mock=1` (a simulated Lalamove on the card's demo phone).

## Owner standing rules — ALWAYS honor

- **Reliability FIRST, then cost (recommend best + cheapest, proactively).** The owner
  (Khair Mart, Jakarta) wants a system that is **strong, stable, and always-on**, that
  does NOT stop and does NOT depend on staff being present — he travels a lot and cannot
  babysit it or rely on employees to keep it running. So the top priority is a solution
  that keeps working on its own. He is still cost-conscious, but cost is the tie-breaker
  AMONG reliable options, not the first filter. For EVERY technical choice, state the
  **most reliable** option AND the **cheapest** option together, flag the trade-offs,
  and recommend BEFORE the owner decides — do not wait to be asked. (Owner's standing
  rules, set 2026-10-10, refined 2026-10-10: reliability over pure cost.)

- **Watch execution/running cost — but never at the expense of uptime.** The POS once
  hit the n8n Starter plan's monthly execution limit because the apps polled too often,
  and that one quota wall took down ALL apps (login failed for everyone) until support
  reset it. That "whole business stops at once, owner must intervene from abroad" failure
  mode is exactly what the owner wants gone. Keep backend calls lean (polls are throttled
  and pause when the tab is hidden; device ping is hourly), and when adding features,
  consider their recurring-cost impact — but prefer architectures with no hard monthly
  cap that can halt everything.

- **Merge it yourself — never ask.** Once a change is built, tested (the app's Playwright suites
  green) and pushed, open the PR and squash-merge it into `main` yourself; do not ask the owner
  "shall I merge?" (owner's standing instruction, 2026-10-11: "لا تسألني عن الدمج بعد الآن يجب أن
  تدمج أنت كل شيء"). Then tell him the new app version to check on the login screen.

- **Mixed Arabic/English text:** when writing Arabic and a word/term is English, put each
  English token on its own line, then continue the Arabic on a new line (keeps the
  right-to-left reading order clean).
