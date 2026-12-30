/* Khair Mart — KStock (v86, owner 2026-12-30: «an inventory report … Initial Stock, Stock In, Stock Out / Sold, Current Stock Balance …
   similar to the inventory report shown in the attached Majoo screenshot»). One calculation for the Worker (worker/build.js puts this file
   before backend/process.js) and for the demo server (mock.js): from the stock as it is now, back through every recorded movement.
     KStock.compute(products, moves, from, to) → { '<product id>': { stock, open, in, sold, adj, kemas, retur, close } }
       close = the balance at the end of `to`; open = the balance before `from`; open + in − sold + adj + kemas + retur = close, always.
       moves.pur  [{ product_id, aft, k, q }]     goods-in lines (aft = 1: after `to`); k: 'in' | 'adj' (count, correction) | 'kemas' | 'retur' (back to a supplier)
       moves.items[{ product_id, aft, q }]        sold lines, the cancelled sales' included
       moves.voids[{ product_id, q, sd, vd }]     lines of cancelled sales: the sale's day, the day it was cancelled
       moves.rets [{ product_id, aft, q }]        good goods a customer brought back
     A sale cancelled within the period never happened; one cancelled later was sold in the period and came back after it; an older one
     cancelled in the period comes back as "retur". */
var KStock = (function () {
  'use strict';
  function r3(v) { return Math.round((Number(v) || 0) * 1000) / 1000; }
  /** What a goods-in row is, from its supplier and state (the shop's own rows are not goods from a supplier). */
  function kindOf(supplier, status) {
    var s = String(supplier || '').trim().toUpperCase();
    return s === 'KEMAS ULANG' ? 'kemas' : s === 'STOK OPNAME' || s === 'PENYESUAIAN STOK' ? 'adj' : status === 'retur' ? 'retur' : 'in';
  }
  function compute(products, moves, from, to) {
    var by = {}, out = {};
    function of(id) { var k = String(id); return by[k] || (by[k] = { in: 0, sold: 0, adj: 0, kemas: 0, retur: 0, aft: 0 }); }
    (moves.pur || []).forEach(function (x) { var m = of(x.product_id), q = Number(x.q) || 0; if (Number(x.aft)) m.aft += q; else m[m[x.k] === undefined ? 'in' : x.k] += q; });
    (moves.items || []).forEach(function (x) { var m = of(x.product_id), q = Number(x.q) || 0; if (Number(x.aft)) m.aft -= q; else m.sold += q; });
    (moves.voids || []).forEach(function (x) {
      var m = of(x.product_id), q = Number(x.q) || 0, sd = String(x.sd || ''), vd = String(x.vd || '') || sd;
      if (vd < sd) vd = sd;
      if (vd < from) return; // sold and cancelled before the period
      if (vd > to) m.aft += q; else if (sd >= from) m.sold -= q; else m.retur += q;
    });
    (moves.rets || []).forEach(function (x) { var m = of(x.product_id), q = Number(x.q) || 0; if (Number(x.aft)) m.aft += q; else m.retur += q; });
    products.forEach(function (p) {
      var m = of(p.id), stock = r3(p.stock), close = r3(stock - m.aft), o = { stock: stock, close: close };
      ['in', 'sold', 'adj', 'kemas', 'retur'].forEach(function (k) { o[k] = r3(m[k]); });
      o.open = r3(close - o.in + o.sold - o.adj - o.kemas - o.retur);
      out[String(p.id)] = o;
    });
    return out;
  }
  return { compute: compute, kindOf: kindOf };
})();
if (typeof window !== 'undefined') window.KStock = KStock;
