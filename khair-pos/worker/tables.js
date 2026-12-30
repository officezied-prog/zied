// Column names + types for every pos_* data table, transcribed exactly from the live
// n8n data-table definitions (search_data_tables, project w58qjNXPtPmWJPB6). This is the
// single source of truth for the D1 schema (schema.sql) AND for runtime coercion:
//  - 'boolean' columns are read back as real true/false and written as 1/0 so process.js
//    boolean checks (u.active !== false, x === true, …) behave exactly as under n8n.
//  - 'number' columns are REAL (qty can be fractional, e.g. 0.5 kg).
//  - every table has an implicit INTEGER PRIMARY KEY `id` (the n8n system row id).
// Column ORDER here is irrelevant (all access is by name); it follows the n8n index order.

export const TABLES = {
  pos_users: {
    name: 'string', role: 'string', pin_hash: 'string', active: 'boolean',
    must_change: 'boolean', master_hash: 'string', fail_count: 'number', locked_until: 'string',
    ext_fail: 'number', ext_locked_until: 'string', // v84: wrong PINs from phones without the account's device pass (src/authgate.js)
  },
  pos_settings: {
    skey: 'string', svalue: 'string',
  },
  pos_products: {
    sku: 'string', name: 'string', category: 'string', unit: 'string', cost_price: 'number',
    retail_price: 'number', wholesale_price: 'number', wholesale_min_qty: 'number',
    stock: 'number', min_stock: 'number', active: 'boolean', notes: 'string',
    image_updated: 'string', supplier: 'string', repack_from: 'number', repack_qty: 'number',
    shop_stock: 'number', size: 'string', weight: 'string', exp_date: 'string', exp_none: 'boolean',
    // v52: shown loose, sold by weight (grams typed at the till)
    loose: 'boolean',
    // v36: a product the cashier added at goods-in waits for the manager / accountant: review = that approval's id
    review: 'string',
    // v48: a pack product's materials (sticker, lid, jar …) with their cost per pack, JSON [{n, c}] — set in the repack setup
    repack_costs: 'string',
    // v63: a packaging material (category "Bahan kemasan") received at goods-in: the packs it is used for, JSON [{p: pack id, q}]
    use_for: 'string',
    // v73: can it be split into small packs in the shop (repacked)? Asked when the product is entered; yes = in the repackable list
    repackable: 'boolean',
    // v81 (staff 2026-12-08: «choose which products appear in the cashier menu»): hidden from Khair Kasir's product grid (kept, never deleted)
    kasir_hide: 'boolean',
  },
  pos_customers: {
    name: 'string', phone: 'string', type: 'string', address: 'string', notes: 'string',
    debt_balance: 'number', wa_optin: 'boolean', source: 'string', email: 'string',
    member: 'boolean', member_no: 'string', member_since: 'string', visits: 'number',
    last_visit: 'string', receipts_sent: 'number',
  },
  pos_sales: {
    invoice_no: 'string', sale_date: 'string', sale_time: 'string', cashier: 'string',
    customer_id: 'number', customer_name: 'string', customer_type: 'string', subtotal: 'number',
    discount: 'number', total: 'number', total_cost: 'number', profit: 'number',
    payment_method: 'string', pay_parts: 'string', paid_amount: 'number', debt_amount: 'number', status: 'string',
    survey: 'string', notes: 'string', client_id: 'string', approved_by: 'string',
    exit_photo: 'string', exit_match: 'string', channel: 'string', promo_code: 'string',
    shift_id: 'string', survey_transcript: 'string', send_fee: 'number',
    day_seq: 'number', // v68: the sale's number in its day (the invoice no. DD/MM/YYYY/HHmm/N)
    // v57: a sale paid (partly) by transfer — the store account it went to, the sender's bank, the transfer no. and the slip photo
    account_id: 'string', bank: 'string', transfer_ref: 'string', proof_photo_id: 'string',
    drawer_undone: 'boolean', // v78: a cancelled sale already taken out of its drawer's totals (src/core.js)
    // v81 (staff 2026-12-08: «no notes feature for additional costs, such as ongkir»): an extra cost added to the bill and its note
    extra_fee: 'number', extra_fee_note: 'string',
    voided_at: 'string', // v86: when a sale was cancelled (its goods came back that day: the inventory report, the stock card)
  },
  pos_sale_items: {
    invoice_no: 'string', sale_date: 'string', product_id: 'number', sku: 'string',
    name: 'string', qty: 'number', unit_price: 'number', price_type: 'string',
    cost_price: 'number', line_total: 'number', line_profit: 'number', customer_name: 'string',
  },
  pos_payments: {
    pay_date: 'string', customer_id: 'number', customer_name: 'string', amount: 'number',
    method: 'string', note: 'string', cashier: 'string', pay_id: 'string', direction: 'string',
    party_type: 'string', supplier: 'string', bank: 'string', transfer_ref: 'string',
    proof_photo_id: 'string', alloc: 'string', match_status: 'string', pay_time: 'string',
    account_id: 'string', slip_date: 'string',
    // v57: who a bank transfer out went to (record_transfer) — it was sent but never stored before
    payee: 'string',
    client_id: 'string', // v81: the form's id — a resent payment (a lost answer, the outbox) is recorded once
  },
  pos_purchases: {
    purchase_date: 'string', supplier: 'string', product_id: 'number', name: 'string',
    qty: 'number', cost_price: 'number', total: 'number', note: 'string', user: 'string',
    photo_id: 'string', exp_date: 'string', purchase_no: 'string', match_status: 'string',
    match_notes: 'string', carrier_type: 'string', carrier_name: 'string',
    carrier_vehicle: 'string', carrier_phone: 'string',
    // v65: the manager's / accountant's confirmation of the note and how it was paid (on every line of the note)
    check_status: 'string', checked_by: 'string', checked_at: 'string', pay_status: 'string', pay_method: 'string', due_date: 'string', paid_at: 'string',
    // v68: the cash the cashier paid from the drawer when the goods arrived (JSON {amount, purpose, note, by, at, photo_id, pay_id | category})
    drawer_pay: 'string',
  },
  pos_approvals: {
    request_id: 'string', client_id: 'string', created_at: 'string', cashier: 'string',
    customer_id: 'number', customer_name: 'string', customer_debt_before: 'number',
    total: 'number', debt_amount: 'number', summary: 'string', status: 'string',
    decided_by: 'string', decided_at: 'string', note: 'string', kind: 'string', ref: 'string',
    payload: 'string', approver_role: 'string',
  },
  pos_expenses: {
    expense_date: 'string', category: 'string', amount: 'number', note: 'string',
    user: 'string', photo_id: 'string', paid_from: 'string',
    // v36 expense invoice check: item lines (JSON), the check result, its approval and who checked it
    lines: 'string', check_status: 'string', request_id: 'string', checked_by: 'string',
    client_id: 'string', // v81 (staff 2026-12-08: «the same expense appears twice»): the form's id — a resent expense is recorded once
  },
  pos_shifts: {
    shift_id: 'string', cashier: 'string', shift_date: 'string', opened_at: 'string',
    closed_at: 'string', status: 'string', opening_cash: 'number', cash_sales: 'number',
    cash_payments: 'number', cash_in: 'number', cash_out: 'number', sales_count: 'number',
    sales_total: 'number', expected_cash: 'number', counted_cash: 'number',
    difference: 'number', moves: 'string', note: 'string', transfer_sales: 'number',
    qris_sales: 'number', debt_sales: 'number', items_qty: 'number',
    card_sales: 'number', // v53: debit / credit card (EDC) sales — bank money, not in the drawer
  },
  pos_devices: {
    device_id: 'string', user: 'string', role: 'string', app: 'string', label: 'string',
    ua: 'string', ip: 'string', lat: 'number', lng: 'number', acc: 'number',
    loc_status: 'string', loc_at: 'string', first_seen: 'string', last_seen: 'string',
    pings: 'number', battery: 'number',
  },
  pos_repacks: {
    repack_id: 'string', repack_date: 'string', repack_time: 'string', user: 'string',
    from_product_id: 'number', from_name: 'string', from_unit: 'string', from_qty: 'number',
    to_product_id: 'number', to_name: 'string', to_unit: 'string', to_qty: 'number',
    pack_size: 'number', expected_qty: 'number', yield_pct: 'number', loss_qty: 'number',
    packaging_cost: 'number', unit_cost: 'number', exp_date: 'string', note: 'string',
    // v38: a repack made on a cashier's request — who asked, who approved, which request
    requested_by: 'string', approved_by: 'string', request_id: 'string',
    client_id: 'string', // v39: the form's id — a double tap / retry / resend of the same repack is recorded once
    materials_cost: 'number', // v48: the pack's materials × packs made (part of packaging_cost)
    // v50: two steps — started (status 'proses', the bulk taken out) → confirmed by the manager ('selesai' / 'batal')
    status: 'string', planned_qty: 'number', planned_from_qty: 'number', remaining_qty: 'number', bulk_cost: 'number',
    started_by: 'string', started_at: 'string', confirmed_by: 'string', confirmed_at: 'string',
  },
  pos_activity: {
    act_id: 'string', at: 'string', act_date: 'string', user: 'string', role: 'string',
    kind: 'string', summary: 'string', ref: 'string', amount: 'number', level: 'string',
    detail: 'string', // v37: JSON of an invoice change (kind 'ubah_faktur')
  },
  // v86 (owner 2026-12-30: «keep a record of previous cost prices and any changes made, including the date»): one row each time a
  // product's cost price changes, whatever changed it (source: ubah / masuk / kemas / impor / koreksi — backend/process.js logCosts)
  pos_cost_log: {
    at: 'string', log_date: 'string', product_id: 'number', name: 'string', from_cost: 'number', to_cost: 'number', stock: 'number',
    source: 'string', ref: 'string', note: 'string', user: 'string', role: 'string',
  },
  pos_bank_lines: {
    line_id: 'string', account_id: 'string', period: 'string', seq: 'number',
    line_date: 'string', description: 'string', amount: 'number', ref: 'string',
    balance: 'number', status: 'string', pay_id: 'string', note: 'string',
    imported_at: 'string', imported_by: 'string',
  },
  pos_returns: {
    return_id: 'string', kind: 'string', status: 'string', return_date: 'string', at: 'string',
    user: 'string', approved_by: 'string', request_id: 'string', ref: 'string',
    party_id: 'number', party_name: 'string', bought_by: 'string', bought_date: 'string',
    returned_by: 'string', returned_by_phone: 'string', lines: 'string', qty_total: 'number',
    value: 'number', fee_pct: 'number', fee: 'number', refund: 'number', refund_method: 'string',
    reason_code: 'string', reason_note: 'string', photo_id: 'string', out_doc_no: 'string',
    carrier_type: 'string', carrier_name: 'string', carrier_vehicle: 'string', carrier_phone: 'string',
  },
  // v36 (owner 2026-10-11: «صور من يحاول كتابة الكود»): one row per code / sequential-digit attempt that locked an account,
  // with the small front-camera JPEG (data URL) or why there is none (photo_status ok|pending|denied|none|error).
  // Created at runtime on the live D1 (src/core.js POS_MIGRATIONS) — no separate migration step.
  pos_tamper_shots: {
    shot_id: 'string', at: 'string', shot_date: 'string', user: 'string', role: 'string', place: 'string',
    kind: 'string', sample: 'string', photo: 'string', photo_status: 'string', device: 'string',
  },
  // v77 (owner 2026-11-06: «هل يمكن ان يتم الفتح ببصمة او بالوجه»): the passkeys that open an account with the phone's own
  // fingerprint / face (src/passkey.js) — only the PUBLIC half of each key; user_id = pos_users.id (a renamed account keeps them);
  // last_t = the time of the last challenge used (an older one is refused: a signed login can never be sent again).
  // Created at runtime on the live D1 (src/core.js POS_MIGRATIONS).
  pos_passkeys: {
    cred_id: 'string', user_id: 'number', user: 'string', public_key: 'string', alg: 'number', sign_count: 'number',
    last_t: 'number', device: 'string', created_at: 'string', last_used_at: 'string',
  },
  pos_photos: {
    photo_id: 'string', kind: 'string', ref: 'string', created_at: 'string',
    photo_date: 'string', user: 'string', drive_file_id: 'string', drive_url: 'string',
    extracted: 'string', match_status: 'string', match_notes: 'string',
  },
  // ---- field / sales-lapangan (loaded by the separate Field workflow; included so the
  //      single D1 database is complete for later migration of that workflow) ----
  pos_shops: {
    shop_id: 'string', name: 'string', owner_name: 'string', phone: 'string', address: 'string',
    area: 'string', type: 'string', lat: 'number', lng: 'number', created_by: 'string',
    created_at: 'string', last_visit_at: 'string', visits: 'number', status: 'string',
    customer_id: 'number', next_visit: 'string', type_other: 'string', chain: 'string',
    photo_visit: 'string', // v36: the visit holding the shop's photos (owner + shop front)
  },
  pos_visits: {
    visit_id: 'string', client_id: 'string', user: 'string', visit_date: 'string',
    visit_time: 'string', shop_id: 'string', shop_name: 'string', lat: 'number', lng: 'number',
    acc: 'number', distance_m: 'number', outcome: 'string', notes: 'string', next_visit: 'string',
    photo_thumb: 'string', drive_url: 'string', rating: 'number',
    shop_photo: 'string', // v36: photo of the shop front (new shop)
  },
  pos_tracks: {
    user: 'string', track_date: 'string', t: 'string', lat: 'number', lng: 'number',
    acc: 'number', speed: 'number', battery: 'number',
  },
  pos_field_days: {
    user: 'string', day_date: 'string', started_at: 'string', ended_at: 'string',
    start_lat: 'number', start_lng: 'number', end_lat: 'number', end_lng: 'number',
    km: 'number', visits: 'number', orders: 'number', note: 'string',
  },
  pos_field_orders: {
    order_id: 'string', client_id: 'string', user: 'string', order_date: 'string',
    shop_id: 'string', shop_name: 'string', items: 'string', total: 'number', notes: 'string',
    delivery_date: 'string', status: 'string', invoice_no: 'string', updated_by: 'string',
    order_time: 'string', status_note: 'string', payment_method: 'string',
  },
  pos_product_images: {
    product_id: 'number', image_base64: 'string', updated_at: 'string',
  },
  // v31 (owner 2026-10-11): the rep's route plan for a day, made before setting off. stops = JSON text.
  pos_route_plans: {
    plan_id: 'string', user: 'string', plan_date: 'string', start_label: 'string', start_lat: 'number',
    start_lng: 'number', stops: 'string', note: 'string', created_at: 'string', updated_at: 'string',
    end_label: 'string', end_lat: 'number', end_lng: 'number', streets: 'string',
  },
  // v32: permanent log of every planned street / drawn work line (one row per street per plan) — the shared map
  pos_street_log: {
    skey: 'string', user: 'string', name: 'string', plan_date: 'string', plan_id: 'string', drawn: 'number', ref: 'string',
    lines: 'string', min_lat: 'number', max_lat: 'number', min_lng: 'number', max_lng: 'number', removed: 'number', updated_at: 'string',
  },
  // v33: shop lists (Google Maps places of a street) the office sends to a rep
  pos_shop_lists: {
    list_id: 'string', from_user: 'string', from_role: 'string', to_user: 'string', plan_date: 'string', street: 'string',
    places: 'string', note: 'string', status: 'string', created_at: 'string', received_at: 'string',
  },
  // v34: monthly counter of paid-API calls (Google Places) — the hard cap
  pos_api_usage: { api: 'string', month: 'string', n: 'number', updated_at: 'string' },
  // ---- chat / attendance (separate workflows; included for a complete database) ----
  pos_chat: {
    channel: 'string', cid: 'string', from_user: 'string', from_name: 'string',
    from_role: 'string', body: 'string', image: 'string', created_at: 'string', deleted: 'boolean',
    // v38 (owner 2026-10-12: "For any notice come to me make for me I can reply"): the quoted notice (JSON) and the notice id
    quote: 'string', ref: 'string',
  },
  pos_workers: {
    worker_id: 'string', name: 'string', phone: 'string', job: 'string', daily_wage: 'number',
    active: 'boolean', face_desc: 'string', face_thumb: 'string', consent_at: 'string',
    consent_by: 'string', created_at: 'string', created_by: 'string',
  },
  pos_attendance: {
    seq: 'number', at: 'string', att_date: 'string', worker_id: 'string', worker_name: 'string',
    kind: 'string', score: 'string', face_ok: 'boolean', device_id: 'string', by_user: 'string',
    lat: 'string', lng: 'string', dist_m: 'string', note: 'string', client_id: 'string',
    prev_hash: 'string', hash: 'string',
  },
  pos_att_seals: {
    period: 'string', kind: 'string', count: 'number', first_seq: 'number', last_seq: 'number',
    last_hash: 'string', summary: 'string', created_at: 'string', prev_hash: 'string', hash: 'string',
  },
  // ---- cold storage / gudang (the "Khair Gudang Dingin" workflow, POST /webhook/khair-cold).
  //      Ported from n8n; cold reuses pos_users + pos_settings, all else is its own cold_* tables.
  //      Columns transcribed from backend/cold/build-workflow.js. `mode` on a warehouse (the
  //      cooler) is the owner's Batch-C addition: tabrid/takhzin/tajmid/biasa.
  cold_warehouses: {
    code: 'string', name: 'string', address: 'string', pic_name: 'string', pic_wa: 'string',
    customer_id: 'string', rate: 'number', rate_unit: 'string', parser: 'string', active: 'boolean',
    created_at: 'string', created_by: 'string', rate_frozen: 'number', rate_chiller: 'number',
    rate_dry: 'number', mode: 'string',
  },
  cold_products: {
    code: 'string', name: 'string', kg_per_ctn: 'number', aliases: 'string', active: 'boolean',
    created_at: 'string', created_by: 'string', ctn_per_pallet: 'number',
  },
  cold_containers: {
    container_no: 'string', size: 'string', arrival_date: 'string', supplier: 'string',
    warehouse: 'string', note: 'string', created_at: 'string', created_by: 'string', origin: 'string',
    product: 'string', cartons: 'number', kind: 'string', status: 'string', log: 'string',
  },
  cold_pallets: {
    pallet_code: 'string', product: 'string', lot: 'string', prod_date: 'string', exp_date: 'string',
    kg_per_ctn: 'number', position: 'string', zone: 'string', container_no: 'string', date_in: 'string',
    ext_item: 'string', warehouse: 'string', created_at: 'string', created_by: 'string',
  },
  cold_movements: {
    seq: 'number', move_date: 'string', at: 'string', type: 'string', pallet_code: 'string',
    warehouse: 'string', cartons: 'number', ref_seq: 'number', grp: 'number', order_no: 'string',
    reason: 'string', by_user: 'string',
  },
  cold_checks: {
    check_no: 'string', check_date: 'string', warehouse: 'string', at: 'string', by_user: 'string',
    raw_text: 'string', result: 'string', n_diff: 'number', explained_note: 'string',
    explained_by: 'string', explained_at: 'string',
  },
  cold_orders: {
    order_no: 'string', order_date: 'string', warehouse: 'string', dest_type: 'string',
    dest_name: 'string', dest_address: 'string', pickup_person: 'string', vehicle: 'string',
    note: 'string', lines: 'string', status: 'string', created_at: 'string', created_by: 'string',
    picked_at: 'string', picked_by: 'string', pick_date: 'string', cancel_reason: 'string',
    cancelled_at: 'string', cancelled_by: 'string', trip: 'string', log: 'string', customer_id: 'number',
    plate: 'string', dest_phone: 'string', // v36: truck plate on the order + the customer's phone
  },
  // v62 (owner 2026-10-19: «المدير يعدل و المحاسب بإذن من المدير»): the accountant's product proposals, decided by the manager / owner.
  cold_product_requests: {
    kind: 'string', code: 'string', is_new: 'boolean', data: 'string', status: 'string', note: 'string',
    requested_by: 'string', requested_at: 'string', decided_by: 'string', decided_at: 'string', decide_note: 'string', result_code: 'string',
  },
  // v60 (owner 2026-10-18): Khair Order Brad — the cold-store order process as its own app until it is proven. Its own
  // orders; the gudang tables are only read (the goods go out of cold_movements when the car leaves).
  brad_orders: {
    order_no: 'string', order_date: 'string', warehouse: 'string', status: 'string', created_at: 'string', created_by: 'string',
    source: 'string', read_by: 'string', dest_type: 'string', dest_name: 'string', dest_phone: 'string', dest_address: 'string',
    customer_id: 'number', note: 'string', lines: 'string', log: 'string', sent_at: 'string', approved_at: 'string',
    rejected_reason: 'string', ready_at: 'string', extra_cost: 'number', extra_note: 'string', car: 'string', eta_at: 'string',
    car_cancels: 'number', arrived_at: 'string', door: 'string', ot_hours: 'number', ot_cost: 'number', ot_cause: 'string',
    ot_note: 'string', load_at: 'string', load_end_est: 'string', departed_at: 'string', stock_note: 'string',
    delivered_at: 'string', cancelled_at: 'string', cancel_reason: 'string',
    dest_lat: 'number', dest_lng: 'number', // v63 (owner 2026-10-20: «طلب سيارة لالاموف تلقائيًا»): where the goods go, for Lalamove
  },
  // v61 (owner 2026-10-18: «ابدأ المرحلة الثانية: إرسال الواتساب تلقائيًا»): every WhatsApp message of the order flow — sent
  // (its wamid, then sent / delivered / read / failed from Meta's webhook) and received (the cold store's buttons and replies).
  brad_wa_log: {
    wamid: 'string', dir: 'string', peer: 'string', order_no: 'string', kind: 'string', template: 'string', text: 'string',
    status: 'string', error: 'string', applied: 'string', at: 'string', updated_at: 'string',
  },
};

// Convenience: boolean column lookup per table (used by the D1 read/write coercion).
export const BOOL_COLS = Object.fromEntries(
  Object.entries(TABLES).map(([t, cols]) => [t, Object.keys(cols).filter((c) => cols[c] === 'boolean')])
);

// The ops-object key → data-table name. process.js emits ops keyed by these short names;
// the live workflow has one Ops/Has/Upsert chain per key. (ops also has sale_items.)
export const OPS_TABLE = {
  sales: 'pos_sales', sale_items: 'pos_sale_items', payments: 'pos_payments',
  purchases: 'pos_purchases', products: 'pos_products', customers: 'pos_customers',
  users: 'pos_users', settings: 'pos_settings', approvals: 'pos_approvals',
  expenses: 'pos_expenses', shifts: 'pos_shifts', devices: 'pos_devices',
  repacks: 'pos_repacks', activity: 'pos_activity', bank_lines: 'pos_bank_lines',
  returns: 'pos_returns', tamper_shots: 'pos_tamper_shots', cost_log: 'pos_cost_log',
};

// Field (sales-lapangan) workflow ops key → table. `product_flags` is a partial UPDATE of
// pos_products.image_updated (the live "Update product_flags" node); the writer only touches
// the columns present in the row, so a {_id, image_updated} row updates just that column.
export const OPS_TABLE_FIELD = {
  shops: 'pos_shops', visits: 'pos_visits', tracks: 'pos_tracks',
  days: 'pos_field_days', orders: 'pos_field_orders', images: 'pos_product_images',
  product_flags: 'pos_products', plans: 'pos_route_plans', street_log: 'pos_street_log', shop_lists: 'pos_shop_lists', api_usage: 'pos_api_usage',
  settings: 'pos_settings', // v36: street_return_days (the return time to a good street)
};

// Chat workflow ops key → table.
export const OPS_TABLE_CHAT = { chat: 'pos_chat', settings: 'pos_settings' };

// Attendance workflow ops key → table.
export const OPS_TABLE_ATT = {
  workers: 'pos_workers', records: 'pos_attendance', seals: 'pos_att_seals', settings: 'pos_settings',
};

// Cold-storage (gudang) workflow ops key → table. process-cold.js emits ops keyed by the short
// name; settings (cold_company / cold_drivers) live in the shared pos_settings. customers is the
// Batch-C registry, reusing pos_customers (same table the POS + Field apps share).
export const OPS_TABLE_COLD = {
  warehouses: 'cold_warehouses', products: 'cold_products', containers: 'cold_containers',
  pallets: 'cold_pallets', movements: 'cold_movements', checks: 'cold_checks',
  orders: 'cold_orders', customers: 'pos_customers', settings: 'pos_settings', requests: 'cold_product_requests',
};

// Khair Order Brad (v60) ops key → table: its own orders, the brad_* settings, and the goods out of the gudang ledger
// when a car leaves. Nothing else of the gudang data is ever written by it.
export const OPS_TABLE_BRAD = { orders: 'brad_orders', movements: 'cold_movements', settings: 'pos_settings', log: 'brad_wa_log' };
