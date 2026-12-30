// Reads the .xlsx files the app makes (shared/xlsx.js), for the tests: no library, every checksum verified.
const { expect } = require('@playwright/test');
const zlib = require('zlib');

/** The files of a zip, read through its central directory (every CRC checked). */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4B, 5, 6])), out = {};
  expect(end).toBeGreaterThan(0);
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014B50);
    const method = buf.readUInt16LE(at + 10), crc = buf.readUInt32LE(at + 16), size = buf.readUInt32LE(at + 20), full = buf.readUInt32LE(at + 24), n = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + n), body = buf.subarray(local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)).subarray(0, size);
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    expect(data.length).toBe(full);
    let c = 0xFFFFFFFF; for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; }
    expect((c ^ 0xFFFFFFFF) >>> 0).toBe(crc);
    out[name] = data.toString('utf8'); at += 46 + n + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** A sheet's cells: { rowNumber: { column letter: value } }; text cells are strings, number cells numbers, empty ones absent. */
function grid(files, n) {
  const out = {};
  for (const r of files[`xl/worksheets/sheet${n}.xml`].matchAll(/<row r="(\d+)">(.*?)<\/row>/gs)) {
    const o = out[r[1]] = {};
    for (const c of r[2].matchAll(/<c r="([A-Z]+)\d+" s="\d+"(?: t="inlineStr"><is><t xml:space="preserve">(.*?)<\/t><\/is>|><v>(.*?)<\/v>)<\/c>/gs)) o[c[1]] = c[2] !== undefined ? unxml(c[2]) : Number(c[3]);
  }
  return out;
}
/** A sheet without title lines as { head: [...], rows: [{ heading: value }] }. */
function sheet(files, n) {
  const rows = Object.values(grid(files, n)), head = rows[0];
  return { head: Object.values(head), rows: rows.slice(1).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [head[k], v]))) };
}
module.exports = { unzip, grid, sheet };
