/* Khair Mart — a real Excel file (.xlsx) made on the device (v85, owner 2026-12-30: «لمراقبة المخزون عند إرسال المخزون من التطبيق إلى
   إكسل»). Why not CSV: Excel reads a long barcode in a CSV as a number ("2,26E+12": its digits are lost when the file is saved) and splits
   the columns only where the computer's list separator happens to match. Here a barcode is TEXT and a number is a number, on every
   computer, in Google Sheets and WPS too. No library, nothing leaves the phone.
     const blob = await KXlsx.make([{ name, rtl, cols: [{ head, kind, width }], rows: [[…], …] }, …])
       kind: 'text' (barcode, name — never read as a number or a formula) · 'money' (1.000) · 'qty' (as it is: 2,5) · 'pct' (12,3)
       a cell that is null / undefined / '' / not a finite number (in a number column) stays empty
       v86, optional: top: [[text or { v, kind }, …], …] = lines above the headings (the first one is the title), total: […] = a bold last
       line, outside the filter (a cell per column, as in rows; a text may stand in any column)
     KXlsx.save(name, blob) downloads it. */
(function () {
  'use strict';
  const enc = new TextEncoder();
  const NS = 'http://schemas.openxmlformats.org/', HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const STYLE = { text: 2, money: 3, qty: 4, pct: 5 }, BOLD = { text: 6, money: 7, qty: 8, pct: 9 }, TITLE = 10; // indexes into cellXfs below (1 = the bold heading)
  // XML 1.0 allows no control characters: one pasted into a product name would make Excel call the whole file damaged
  const xml = s => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function colName(i) { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; }
  const textCell = (ref, v, st) => `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xml(String(v).slice(0, 32000))}</t></is></c>`;
  function cell(ref, v, kind, S = STYLE) {
    if (v === null || v === undefined || v === '') return '';
    if (kind === 'text' || !S[kind]) return textCell(ref, v, S.text);
    const n = Number(v);
    return isFinite(n) ? `<c r="${ref}" s="${S[kind]}"><v>${n}</v></c>` : '';
  }
  const headRow = sh => sh.top && sh.top.length ? sh.top.length + 2 : 1; // the headings' row: under the title lines and an empty one
  function sheetXml(sh) {
    const last = colName(sh.cols.length - 1), h = headRow(sh), n = sh.rows.length + h, end = n + (sh.total ? 1 : 0), texts = sh.cols.map((c, i) => c.kind === 'text' && n > h ? `${colName(i)}${h + 1}:${colName(i)}${n}` : '').filter(Boolean);
    const top = (sh.top || []).map((r, y) => `<row r="${y + 1}">${r.map((c, i) => c && typeof c === 'object' ? cell(colName(i) + (y + 1), c.v, c.kind, BOLD) : c === null || c === undefined || c === '' ? '' : textCell(colName(i) + (y + 1), c, y ? STYLE.text : TITLE)).join('')}</row>`).join('');
    return HEAD + `<worksheet xmlns="${NS}spreadsheetml/2006/main"><dimension ref="A1:${last}${end}"/>`
      + `<sheetViews><sheetView workbookViewId="0"${sh.rtl ? ' rightToLeft="1"' : ''}><pane ySplit="${h}" topLeftCell="A${h + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      + `<cols>${sh.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(c.width) || 14}" customWidth="1"/>`).join('')}</cols>`
      + `<sheetData>${top}<row r="${h}">${sh.cols.map((c, i) => textCell(colName(i) + h, c.head, 1)).join('')}</row>`
      + sh.rows.map((r, y) => `<row r="${y + h + 1}">${sh.cols.map((c, i) => cell(colName(i) + (y + h + 1), r[i], c.kind)).join('')}</row>`).join('')
      + (sh.total ? `<row r="${end}">${sh.cols.map((c, i) => cell(colName(i) + end, sh.total[i], typeof sh.total[i] === 'string' ? 'text' : c.kind, BOLD)).join('')}</row>` : '')
      + `</sheetData>${sh.filter ? `<autoFilter ref="A${h}:${last}${n}"/>` : ''}`
      + (texts.length ? `<ignoredErrors><ignoredError sqref="${texts.join(' ')}" numberStoredAsText="1"/></ignoredErrors>` : '') + '</worksheet>';
  }
  /** Excel's own rules for a sheet name: at most 31 characters, none of []:*?/\ and no quote at its ends. */
  const sheetName = (s, i) => String(s || '').replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || 'Sheet' + (i + 1);
  function parts(sheets) {
    const names = sheets.map((s, i) => sheetName(s.name, i)), rel = NS + 'officeDocument/2006/relationships';
    const filters = sheets.map((s, i) => s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(names[i].replace(/'/g, "''"))}'!$A$${headRow(s)}:$${colName(s.cols.length - 1)}$${s.rows.length + headRow(s)}</definedName>` : '').join('');
    const f = [
      ['[Content_Types].xml', `<Types xmlns="${NS}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
      ['_rels/.rels', `<Relationships xmlns="${NS}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `<workbook xmlns="${NS}spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}</workbook>`],
      ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${NS}package/2006/relationships">${sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
      ['xl/styles.xml', `<styleSheet xmlns="${NS}spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDF1E6"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="11"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>${[49, 3, 0, 164].map(f => `<xf numFmtId="${f}" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`).join('')}<xf numFmtId="49" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`]
    ].map(([n, x]) => [n, HEAD + x]);
    sheets.forEach((s, i) => f.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]));
    return f.map(([name, text]) => ({ name, data: enc.encode(text) }));
  }

  /* ---------- the ZIP around it ---------- */
  let TABLE = null;
  function crc32(d) {
    if (!TABLE) { TABLE = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; TABLE[i] = c >>> 0; } }
    let c = 0xFFFFFFFF; for (let i = 0; i < d.length; i++) c = TABLE[(c ^ d[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  /** Compressed where the browser can (about a tenth of the size); null = stored as it is, which Excel opens just the same. */
  async function deflate(d) {
    try {
      if (typeof CompressionStream === 'undefined') return null;
      const out = new Uint8Array(await new Response(new Blob([d]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
      return out.length < d.length ? out : null;
    } catch (e) { return null; }
  }
  async function zip(files) {
    const now = new Date(), time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const out = [], dir = []; let at = 0;
    for (const f of files) {
      const name = enc.encode(f.name), z = await deflate(f.data), body = z || f.data;
      const common = v => { // the 26 bytes both records share: version, flags, method, time, date, crc, sizes, name length, extra length
        const b = new DataView(new ArrayBuffer(26));
        b.setUint16(0, 20, true); b.setUint16(2, 0x0800, true); b.setUint16(4, z ? 8 : 0, true); b.setUint16(6, time, true); b.setUint16(8, date, true);
        b.setUint32(10, v, true); b.setUint32(14, body.length, true); b.setUint32(18, f.data.length, true); b.setUint16(22, name.length, true);
        return new Uint8Array(b.buffer);
      }, crc = crc32(f.data);
      out.push(new Uint8Array([0x50, 0x4B, 3, 4]), common(crc), name, body);
      const tail = new DataView(new ArrayBuffer(14)); tail.setUint32(10, at, true);
      dir.push(new Uint8Array([0x50, 0x4B, 1, 2, 20, 0]), common(crc), new Uint8Array(tail.buffer), name);
      at += 30 + name.length + body.length;
    }
    const size = dir.reduce((s, b) => s + b.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
    return new Blob(out.concat(dir, new Uint8Array(end.buffer)), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  window.KXlsx = {
    make: sheets => zip(parts(sheets)),
    save(name, blob) {
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  };
})();
