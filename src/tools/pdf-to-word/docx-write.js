// Writes an analyzed PDF (from analyze.js) as a Word document: real styles for headings, real lists, tables,
// columns, headers and footers. Browser-free, so it's tested in Node.
import { createZip, deflateEntries, crc32 } from '../../assets/js/zip.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
const tw = (pt) => Math.round(pt * 20);
const emu = (pt) => Math.round(pt * 12700);
const half = (pt) => Math.max(2, Math.round(pt * 2)); // half points, to the nearest half point
const hex = (c) => c.slice(1).toUpperCase();

/** A one-pixel PNG in one color, stretched to make a background box. */
export function colorPng(color) {
  const rgb = [1, 3, 5].map((i) => parseInt(color.substr(i, 2), 16));
  const raw = [0, ...rgb]; // no filter, one pixel
  let [a, b] = [1, 0];
  for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  const idat = [0x78, 0x01, 0x01, raw.length, 0, 255 - raw.length, 255, ...raw, b >> 8, b & 255, a >> 8, a & 255];
  const chunk = (type, data) => {
    const body = [...[...type].map((c) => c.charCodeAt(0)), ...data];
    const crc = crc32(new Uint8Array(body));
    return [0, 0, 0, data.length, ...body, crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
  };
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]), ...chunk('IDAT', idat), ...chunk('IEND', [])]);
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/**
 * doc = analyze() result, with picture blocks carrying `image: { bytes, ext }` (pictures without one are skipped)
 * and scanned pages carrying `image` for the whole page.
 * Returns the .docx as bytes.
 */
export async function writeDocx(doc, { title = '', date = new Date() } = {}) {
  const rels = [];
  const media = [];
  const links = new Map();
  let pictureId = 1;
  const addRel = (type, target, external = false) => { const id = `rId${rels.length + 10}`; rels.push(`<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ''}/>`); return id; };

  // ---- the document's most common look becomes the Normal style
  const count = new Map();
  const manyColumns = doc.pages.some((p) => p.zones.some((z) => z.cols.length > 1));
  const eachRun = (blocks, f) => blocks.forEach((b) => { if (b.type === 'p') b.runs.forEach((r) => r.s && f(r)); else if (b.type === 'table') b.cells.forEach((c) => eachRun(c.blocks, f)); });
  for (const p of doc.pages) for (const z of p.zones) for (const c of z.cols) eachRun(c.blocks, (r) => { const k = `${r.style.font}|${half(r.style.size)}`; count.set(k, (count.get(k) || 0) + r.s.length); });
  const [normalFont, normalHalf] = ([...count].sort((a, b) => b[1] - a[1])[0]?.[0] || 'Calibri|22').split('|');
  const normal = { font: normalFont, size: Number(normalHalf) };

  // ---------------------------------------------------------------- text
  function runProps(st, { heading = false, link = false } = {}) {
    const out = [];
    if (link) out.push('<w:rStyle w:val="Hyperlink"/>');
    if (st.font !== normal.font) out.push(`<w:rFonts w:ascii="${esc(st.font)}" w:hAnsi="${esc(st.font)}" w:cs="${esc(st.font)}"/>`);
    if (st.bold) out.push('<w:b/>'); else if (heading) out.push('<w:b w:val="0"/>');
    if (st.italic) out.push('<w:i/>');
    if (st.strike) out.push('<w:strike/>');
    if (st.color && st.color !== '#000000' && !(link && /^#0(000|563)/i.test(st.color))) out.push(`<w:color w:val="${hex(st.color)}"/>`);
    if (half(st.size) !== normal.size || heading) out.push(`<w:sz w:val="${half(st.size)}"/><w:szCs w:val="${half(st.size)}"/>`);
    if (st.u && !link) out.push('<w:u w:val="single"/>');
    if (st.shade) out.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(st.shade)}"/>`);
    if (st.va) out.push(`<w:vertAlign w:val="${st.va}"/>`);
    if (st.rtl) out.push('<w:rtl/>');
    return out.length ? `<w:rPr>${out.join('')}</w:rPr>` : '';
  }

  function text(s) {
    // soft hyphens have their own element
    return s.split('­').map((part) => (part ? `<w:t xml:space="preserve">${esc(part)}</w:t>` : '')).join('<w:softHyphen/>');
  }

  function runXml(r, opts = {}) {
    if (r.tab) return '<w:r><w:tab/></w:r>';
    if (r.br) return '<w:r><w:br/></w:r>';
    const body = `<w:r>${runProps({ ...r.style, rtl: opts.rtl }, { ...opts, link: !!r.link })}${text(r.s)}</w:r>`;
    if (!r.link) return body;
    if (!links.has(r.link)) links.set(r.link, addRel('hyperlink', r.link, true));
    return `<w:hyperlink r:id="${links.get(r.link)}" w:history="1">${body}</w:hyperlink>`;
  }

  // ---------------------------------------------------------------- lists
  const nums = []; // { bullet, char | format, start }
  const numOf = new Map();
  function listOf(blocks) {
    // numbered items become a real list when they count up; anything else keeps its label as text
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.type !== 'p' || !b.list || b.numId) continue;
      if (b.list.bullet) {
        const key = `b${b.list.label}`;
        if (!numOf.has(key)) { nums.push({ bullet: true, char: b.list.label }); numOf.set(key, nums.length); }
        b.numId = numOf.get(key);
        continue;
      }
      const m = /^(\(?)(\d{1,3}|[a-z]|[A-Z])([.)])$/.exec(b.list.label);
      if (!m) continue;
      const format = /\d/.test(m[2]) ? 'decimal' : m[2] === m[2].toLowerCase() ? 'lowerLetter' : 'upperLetter';
      const value = (v) => (format === 'decimal' ? Number(v) : v.toLowerCase().charCodeAt(0) - 96);
      const start = value(m[2]);
      const members = [b];
      for (let j = i + 1, want = start + 1; j < blocks.length && j < i + 200; j++) {
        const c = blocks[j];
        if (c.type !== 'p' || c.heading) break;
        if (!c.list || c.list.bullet || Math.abs(c.list.x - b.list.x) > 4) { if (c.left <= b.list.x - 1 && !c.list && c.x0 < b.list.textX - 4) break; continue; }
        const n = /^(\(?)(\d{1,3}|[a-z]|[A-Z])([.)])$/.exec(c.list.label);
        if (!n || n[1] !== m[1] || n[3] !== m[3] || value(n[2]) !== want) break;
        members.push(c);
        want++;
      }
      if (members.length < 2 && (start !== 1 || format !== 'decimal')) {
        // a lone "A. Writer" or "3. Results" is just text
        if (b.lineCount === 1 || format !== 'decimal') {
          b.runs.unshift({ s: `${b.list.label} `, style: b.runs.find((r) => r.s)?.style || b.style });
          b.left = Math.max(0, b.left - (b.list.textX - b.list.x));
          b.list = null;
        }
        continue;
      }
      nums.push({ bullet: false, format, text: `${m[1]}%1${m[3]}`, start });
      members.forEach((c) => { c.numId = nums.length; });
    }
  }

  // ---------------------------------------------------------------- paragraphs
  /** `before` is the space above in points; `x0` the left edge everything is measured from. */
  function paragraph(b, { before = 0, after = 0, pageBreak = false, border = '', extra = '', cell = false } = {}) {
    const p = [];
    if (b.heading && !cell) p.push(`<w:pStyle w:val="Heading${Math.min(4, b.heading)}"/>`);
    if (pageBreak) p.push('<w:pageBreakBefore/>');
    if (b.numId) p.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${b.numId}"/></w:numPr>`);
    if (border) p.push(`<w:pBdr>${border}</w:pBdr>`);
    const shades = new Set(b.runs.filter((r) => r.s?.trim()).map((r) => r.style.shade));
    const wholeShade = shades.size === 1 && [...shades][0] && b.lineCount > 1 ? [...shades][0] : null;
    if (wholeShade) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(wholeShade)}"/>`);
    const tabs = b.tabs.slice();
    if (b.list && !b.numId) tabs.unshift({ at: b.left, type: 'left' });
    const unique = tabs.filter((t, i) => t.at > 0 && tabs.findIndex((q) => Math.abs(q.at - t.at) < 1) === i).sort((x, y) => x.at - y.at);
    if (unique.length) p.push(`<w:tabs>${unique.map((t) => `<w:tab w:val="${t.type}"${t.leader ? ` w:leader="${t.leader}"` : ''} w:pos="${tw(t.at)}"/>`).join('')}</w:tabs>`);
    if (b.rtl) p.push('<w:bidi/>');
    const single = (b.style?.height || 1.17) * b.size;
    const ratio = b.pitch ? Math.min(3, Math.max(0.7, b.pitch / single)) : 1;
    p.push(`<w:spacing w:before="${Math.max(0, tw(before))}" w:after="${Math.max(0, tw(after))}" w:line="${Math.round(ratio * 240)}" w:lineRule="auto"/>`);
    if (b.list) {
      const hang = Math.max(6, b.list.textX - b.list.x);
      p.push(`<w:ind w:left="${tw(b.left)}" w:hanging="${tw(hang)}"/>`);
    } else if (b.left || b.first || b.right) p.push(`<w:ind w:left="${tw(b.left)}"${b.right ? ` w:right="${tw(b.right)}"` : ''}${b.first > 0 ? ` w:firstLine="${tw(b.first)}"` : b.first < 0 ? ` w:hanging="${tw(-b.first)}"` : ''}/>`);
    if (b.align !== 'left') p.push(`<w:jc w:val="${b.align === 'justify' ? 'both' : b.align}"/>`);
    let runs = b.runs;
    if (wholeShade) runs = runs.map((r) => ({ ...r, style: { ...r.style, shade: undefined } }));
    const label = b.list && !b.numId ? `<w:r>${runProps(runs.find((r) => r.s)?.style || b.style)}<w:t>${esc(b.list.label)}</w:t></w:r><w:r><w:tab/></w:r>` : '';
    return `<w:p><w:pPr>${p.join('')}</w:pPr>${extra}${label}${runs.map((r) => runXml(r, { heading: !!b.heading && !cell, rtl: b.rtl })).join('')}</w:p>`;
  }

  // ---------------------------------------------------------------- pictures
  function pictureXml(image, w, h, anchor = null) {
    const id = pictureId++;
    if (!image.rid) {
      const name = `image${media.length + 1}.${image.ext}`;
      media.push({ name: `word/media/${name}`, data: image.bytes });
      image.rid = addRel('image', `media/${name}`);
    }
    const { rid } = image;
    const [cx, cy] = [emu(w), emu(h)];
    const graphic = `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
    const doc = `<wp:extent cx="${cx}" cy="${cy}"/>`;
    const props = `<wp:docPr id="${id}" name="Picture ${id}"/>`;
    if (!anchor) return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${doc}${props}${graphic}</wp:inline></w:drawing></w:r>`;
    const wrap = anchor.behind ? '<wp:wrapNone/>' : '<wp:wrapSquare wrapText="bothSides"/>';
    return `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="${emu(6)}" distR="${emu(6)}" simplePos="0" relativeHeight="${id}" behindDoc="${anchor.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${emu(anchor.x)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${emu(anchor.y)}</wp:posOffset></wp:positionV>${doc}<wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}${props}${graphic}</wp:anchor></w:drawing></w:r>`;
  }

  /** Pictures side by side share a paragraph, spaced with tabs. */
  function picturesXml(b, { page = null, before = 0, pageBreak = false, extra = '' }) {
    const items = b.items.filter((q) => q.image);
    if (!items.length && !pageBreak && !extra) return '';
    const room = b.colX1 - b.colX0;
    const x0 = items[0]?.x ?? b.colX0;
    const wide = items.length ? items[items.length - 1].x + items[items.length - 1].w - x0 : 0;
    const centered = items.length === 1 && Math.abs(x0 + wide / 2 - (b.colX0 + b.colX1) / 2) < room * 0.03 && wide < room * 0.97;
    // only a picture that runs off the page, or out of its table cell, shrinks
    const scale = Math.min(1, (page ? Math.max(room, page.width - Math.max(0, x0)) : room) / Math.max(1, wide));
    const tabs = items.slice(1).map((q) => `<w:tab w:val="left" w:pos="${tw((q.x - b.colX0) * scale)}"/>`).join('');
    const pics = items.map((q, k) => `${k && q.x > items[k - 1].x + items[k - 1].w + 1 ? '<w:r><w:tab/></w:r>' : ''}${pictureXml(q.image, q.w * scale, q.h * scale)}`).join('');
    return `<w:p><w:pPr>${pageBreak ? '<w:pageBreakBefore/>' : ''}${tabs ? `<w:tabs>${tabs}</w:tabs>` : ''}<w:spacing w:before="${Math.max(0, tw(before))}" w:after="0" w:line="240" w:lineRule="auto"/>${centered ? '<w:jc w:val="center"/>' : Math.abs(x0 - b.colX0) > 2 ? `<w:ind w:left="${tw(Math.min(x0 - b.colX0, Math.max(0, room - wide * scale)))}"/>` : ''}</w:pPr>${extra}${pics}</w:p>`;
  }

  // ---------------------------------------------------------------- tables
  const edge = (name, b) => (b?.w ? `<w:${name} w:val="single" w:sz="${Math.min(48, Math.max(2, Math.round(b.w * 8)))}" w:space="0" w:color="${hex(b.color || '#000000')}"/>` : `<w:${name} w:val="nil"/>`);
  function tableXml(t) {
    const cols = t.xs.length - 1;
    const rows = t.ys.length - 1;
    const widths = t.xs.slice(1).map((x, i) => x - t.xs[i]);
    const pad = 4;
    let xml = `<w:tbl><w:tblPr><w:tblW w:w="${tw(t.w)}" w:type="dxa"/><w:tblInd w:w="${tw(t.indent)}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="${tw(pad)}" w:type="dxa"/><w:right w:w="${tw(pad)}" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join('')}</w:tblGrid>`;
    for (let r = 0; r < rows; r++) {
      const height = t.ys[r + 1] - t.ys[r];
      xml += `<w:tr><w:trPr><w:trHeight w:val="${tw(height)}" w:hRule="atLeast"/></w:trPr>`;
      for (let c = 0; c < cols; ) {
        const cell = t.cells.find((q) => r >= q.r && r < q.r + q.rs && c >= q.c && c < q.c + q.cs);
        if (!cell) { xml += `<w:tc><w:tcPr><w:tcW w:w="${tw(widths[c])}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`; c++; continue; }
        const top = cell.r === r;
        const p = [`<w:tcW w:w="${tw(cell.w)}" w:type="dxa"/>`];
        if (cell.cs > 1) p.push(`<w:gridSpan w:val="${cell.cs}"/>`);
        if (cell.rs > 1) p.push(`<w:vMerge${top ? ' w:val="restart"' : ''}/>`);
        if (!t.plain || Object.values(cell.borders).some(Boolean)) p.push(`<w:tcBorders>${edge('top', top ? cell.borders.top : null)}${edge('left', cell.borders.left)}${edge('bottom', r === cell.r + cell.rs - 1 ? cell.borders.bottom : null)}${edge('right', cell.borders.right)}</w:tcBorders>`);
        if (cell.fill) p.push(`<w:shd w:val="clear" w:color="auto" w:fill="${hex(cell.fill)}"/>`);
        if (cell.turned) p.push(`<w:textDirection w:val="${cell.turned}"/>`);
        if (cell.vAlign !== 'top') p.push(`<w:vAlign w:val="${cell.vAlign}"/>`);
        let body = '';
        if (top) {
          listOf(cell.blocks);
          cell.blocks.forEach((b, i) => { body += b.type === 'pictures' ? picturesXml(b, { before: i ? Math.max(0, gap(cell.blocks[i - 1], b)) : Math.max(0, cell.above - 1) }) : paragraph(b, { cell: true, before: i ? Math.max(0, gap(cell.blocks[i - 1], b)) : t.panel ? cell.above : cell.vAlign === 'top' && !t.plain ? Math.min(12, Math.max(0, cell.above - 2)) : 0 }); });
        }
        xml += `<w:tc><w:tcPr>${p.join('')}</w:tcPr>${body || '<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>'}</w:tc>`;
        c += cell.cs;
      }
      xml += '</w:tr>';
    }
    return `${xml}</w:tbl>`;
  }

  /** Extra space between two blocks, beyond what their own lines take up. */
  function gap(prev, b) {
    const single = (q) => (q.style?.height || 1.17) * q.size;
    const bottomOf = (q) => (q.type === 'p' ? q.y1 + single(q) * 0.2 : q.bottom);
    const topOf = (q) => (q.type === 'p' ? q.y0 - single(q) * 0.8 - Math.max(0, (q.pitch || 0) - single(q)) : q.top);
    return topOf(b) - bottomOf(prev);
  }

  // ---------------------------------------------------------------- pages → sections
  // the same margins for every page that has the same size, so the result is one document and not a pile of pages
  const groups = new Map();
  const groupKey = (p) => `${Math.round(p.width)}x${Math.round(p.height)}`;
  for (const p of doc.pages) {
    const g = groups.get(groupKey(p)) || { left: Infinity, right: Infinity, top: Infinity, bottom: Infinity };
    if (!p.scan && p.content) {
      g.left = p.frame.x0;
      g.right = p.width - p.frame.x1;
      g.top = Math.min(g.top, p.content.top);
      g.bottom = Math.min(g.bottom, p.height - p.content.bottom);
    }
    groups.set(groupKey(p), g);
  }
  const marginsOf = (p) => {
    const g = groups.get(groupKey(p));
    const fit = (v, low, high, or) => (Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : or);
    const room = doc.running.footer ? 40 : 18;
    return { left: fit(g.left, 0, p.width * 0.4, 72), right: fit(g.right - 1.5, 0, p.width * 0.4, 72), top: fit(g.top, doc.running.header ? 30 : 12, 144, 72), bottom: fit(g.bottom - (manyColumns ? 40 : doc.pages.some((q) => q.flows) ? 3 : 30), room, manyColumns ? 40 : 72, 72) }; // without pages that run on, leave some slack
  };
  const fills = new Map(); // color → its one-pixel picture
  const sections = []; // { page, margins, cols, type, body: [xml], first }
  let section = null;
  let lastGap = 0;
  doc.pages.forEach((page, pageIndex) => {
    const margins = marginsOf(page);
    if (page.scan) {
      section = { page, margins: { left: 0, right: 0, top: 0, bottom: 0 }, cols: null, type: 'nextPage', body: [], scan: true };
      sections.push(section);
      section.body.push(`<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr>${page.image ? pictureXml(page.image, page.width, page.height, { x: 0, y: 0, behind: true }) : ''}</w:p>`);
      section = null;
      return;
    }
    let newPage = pageIndex > 0;
    for (const f of page.floats) if (f.fill) { if (!fills.has(f.fill)) fills.set(f.fill, { bytes: colorPng(f.fill), ext: 'png' }); f.image = fills.get(f.fill); }
    let floats = page.floats.filter((f) => f.image).map((f) => pictureXml(f.image, f.w, f.h, { x: f.x, y: f.y, behind: f.place === 'behind' })).join('');
    let cursor = margins.top; // where the last block ended
    const zones = page.zones.length ? page.zones : [{ cols: [{ x0: margins.left, x1: page.width - margins.right, blocks: [] }] }];
    const gaps = zones.flatMap((z) => z.cols.flatMap((c) => c.blocks.slice(1).map((b, i) => (b.type === 'p' && c.blocks[i].type === 'p' ? gap(c.blocks[i], b) : 0)))).filter((g) => g > 1).sort((x, y) => x - y);
    const usualGap = (lastGap = gaps[Math.floor(gaps.length / 2)] || lastGap);
    zones.forEach((zone, zi) => {
      const many = zone.cols.length > 1;
      const geometry = many ? zone.cols.map((c, i) => ({ w: c.x1 - c.x0 + 2, space: zone.cols[i + 1] ? Math.max(6, zone.cols[i + 1].x0 - c.x1 - 2) : 0 })) : null;
      const reusable = section && !section.cols && !many && groupKey(section.page) === groupKey(page);
      let breakBefore = false;
      if (!reusable) {
        section = { page, margins: many ? { ...margins, left: zone.cols[0].x0, right: Math.max(0, page.width - zone.cols[zone.cols.length - 1].x1 - 2) } : margins, cols: geometry, type: newPage || !sections.length ? 'nextPage' : 'continuous', body: [] };
        sections.push(section);
      } else breakBefore = newPage && !page.flows;
      newPage = false;

      let lowest = cursor;
      zone.cols.forEach((c, ci) => {
        const { blocks } = c;
        // the break sits in a line of its own, one point high, so it always fits at the end of a full column
        if (ci > 0) section.body.push('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:br w:type="column"/></w:r></w:p>');
        listOf(blocks);
        const top = zi === 0 && ci === 0;
        let prev = top ? page.joined || null : null; // the paragraph that started on the page before
        let y = cursor;
        blocks.forEach((b, i) => {
          let before = prev ? gap(prev, b) : gap({ type: 'edge', bottom: y }, b);
          before = Math.min(Math.max(0, before), page.height * 0.8);
          if (b.side) before = 6;
          if (top && i === 0 && page.flows && !page.joined) before = Math.max(before, Math.min(usualGap * (b.heading ? 1.6 : 1), 24));
          const opts = { before, pageBreak: breakBefore && i === 0, extra: floats };
          floats = '';
          if (b.type === 'p') section.body.push(paragraph(b, opts));
          else if (b.type === 'rule') section.body.push(paragraph({ runs: [], tabs: [], size: 2, style: { height: 1 }, align: 'left', left: b.x0 - b.colX0, right: Math.max(0, b.colX1 - b.x1), first: 0, lineCount: 1 }, { ...opts, border: `<w:bottom w:val="single" w:sz="${Math.min(48, Math.max(2, Math.round(b.w * 8)))}" w:space="0" w:color="${hex(b.color || '#000000')}"/>` }).replace('w:line="240" w:lineRule="auto"', 'w:line="20" w:lineRule="exact"'));
          else if (b.type === 'table') {
            // a table can't carry space, a break or a picture itself, so a thin paragraph above it does
            if (before > 1 || opts.pageBreak || opts.extra || prev?.type === 'table') section.body.push(`<w:p><w:pPr>${opts.pageBreak ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${Math.max(0, tw(before - 1))}" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr>${opts.extra}</w:p>`);
            section.body.push(tableXml(b));
          } else if (b.type === 'pictures') {
            const xml = picturesXml(b, { page, before, pageBreak: opts.pageBreak, extra: opts.extra });
            if (xml) section.body.push(xml);
          }
          prev = b;
          y = b.bottom;
        });
        if (!blocks.length && (breakBefore || floats)) { section.body.push(`<w:p><w:pPr>${breakBefore ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="0" w:after="0"/></w:pPr>${floats}</w:p>`); floats = ''; }
        lowest = Math.max(lowest, y);
      });
      cursor = lowest;
    });
  });

  // ---------------------------------------------------------------- headers and footers
  const parts = [];
  function runningPart(kind) {
    const r = doc.running[kind];
    if (!r) return null;
    const first = doc.pages[0];
    const m = marginsOf(first);
    const width = first.width - m.left - m.right;
    const body = r.lines.map(({ line, pageNumber, total }) => {
      // left, middle and right parts line up with tabs
      let seen = -1;
      const tabs = [];
      const xml = line.segs.map((seg, i) => {
        const center = (seg.x0 + seg.x1) / 2 - m.left;
        const type = Math.abs(center - width / 2) < 12 ? 'center' : seg.x1 - m.left > width - 8 && seg.x0 - m.left > width * 0.3 ? 'right' : 'left';
        const pos = type === 'center' ? width / 2 : type === 'right' ? seg.x1 - m.left : seg.x0 - m.left;
        const needs = i > 0 || pos > 3;
        if (needs) tabs.push({ at: pos, type });
        return (needs ? '<w:r><w:tab/></w:r>' : '') + seg.runs.map((run) => run.s.split(/(\d+)/).filter(Boolean).map((s) => {
          if (/^\d+$/.test(s) && (++seen === pageNumber || seen === total)) return `<w:r>${runProps(run.style)}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${runProps(run.style)}<w:instrText xml:space="preserve">${seen === total ? ' NUMPAGES ' : ' PAGE '}</w:instrText></w:r><w:r>${runProps(run.style)}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${runProps(run.style)}<w:t>${s}</w:t></w:r><w:r>${runProps(run.style)}<w:fldChar w:fldCharType="end"/></w:r>`;
          return runXml({ ...run, link: undefined, s });
        }).join('')).join('');
      }).join('');
      return `<w:p><w:pPr>${tabs.length ? `<w:tabs>${tabs.map((t) => `<w:tab w:val="${t.type}" w:pos="${tw(t.at)}"/>`).join('')}</w:tabs>` : ''}<w:spacing w:before="0" w:after="0"/></w:pPr>${xml}</w:p>`;
    }).join('');
    const tag = kind === 'header' ? 'hdr' : 'ftr';
    parts.push({ name: `word/${kind}1.xml`, type: kind, data: `${HEAD}<w:${tag} ${NS}>${body}</w:${tag}>` });
    const y = r.lines[0].line;
    return { id: addRel(kind, `${kind}1.xml`), distance: kind === 'header' ? Math.max(12, y.top) : Math.max(12, first.height - r.lines[r.lines.length - 1].line.bottom - (manyColumns ? 30 : 0)) };
  }
  const header = runningPart('header');
  const footer = runningPart('footer');
  const numbered = [...(doc.running.header?.lines || []), ...(doc.running.footer?.lines || [])].find((l) => l.pageNumber >= 0);

  const sectPr = (s, index) => {
    const m = s.margins;
    const refs = s.scan ? '' : `${header ? `<w:headerReference w:type="default" r:id="${header.id}"/>` : ''}${footer ? `<w:footerReference w:type="default" r:id="${footer.id}"/>` : ''}`;
    const wide = s.page.width > s.page.height ? ' w:orient="landscape"' : '';
    const cols = s.cols ? `<w:cols w:num="${s.cols.length}" w:space="${tw(s.cols[0].space)}" w:equalWidth="0">${s.cols.map((c) => `<w:col w:w="${tw(c.w)}"${c.space ? ` w:space="${tw(c.space)}"` : ''}/>`).join('')}</w:cols>` : '<w:cols w:space="720"/>';
    return `<w:sectPr>${refs}<w:type w:val="${s.type}"/><w:pgSz w:w="${tw(s.page.width)}" w:h="${tw(s.page.height)}"${wide}/><w:pgMar w:top="${tw(m.top)}" w:right="${tw(m.right)}" w:bottom="${tw(m.bottom)}" w:left="${tw(m.left)}" w:header="${tw(header?.distance || 36)}" w:footer="${tw(footer?.distance || 36)}" w:gutter="0"/>${numbered && numbered.offset && index === 0 ? `<w:pgNumType w:start="${numbered.offset + 1}"/>` : ''}${cols}${doc.running.skipFirst && index === 0 ? '<w:titlePg/>' : ''}</w:sectPr>`;
  };
  const bodyXml = sections.map((s, i) => {
    const own = s.body.join('');
    if (i === sections.length - 1) return `${own}${own.endsWith('</w:tbl>') || !own ? '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr></w:p>' : ''}${sectPr(s, i)}`;
    // the last paragraph of a section carries its settings
    const last = own.lastIndexOf('<w:p><w:pPr>');
    if (!own.endsWith('</w:tbl>') && last >= 0) return own.slice(0, last) + own.slice(last).replace('</w:pPr>', `${sectPr(s, i)}</w:pPr>`);
    return `${own}<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>${sectPr(s, i)}</w:pPr></w:p>`;
  }).join('');

  // ---------------------------------------------------------------- styles, lists and the rest of the package
  const headingStyle = (n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>`;
  const styles = `${HEAD}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${esc(normal.font)}" w:hAnsi="${esc(normal.font)}" w:eastAsia="${esc(normal.font)}" w:cs="${esc(normal.font)}"/><w:sz w:val="${normal.size}"/><w:szCs w:val="${normal.size}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>${[1, 2, 3, 4].map(headingStyle).join('')}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
  const numbering = nums.length
    ? `${HEAD}<w:numbering ${NS}>${nums.map((n, i) => `<w:abstractNum w:abstractNumId="${i + 1}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="${n.start || 1}"/><w:numFmt w:val="${n.bullet ? 'bullet' : n.format}"/><w:lvlText w:val="${esc(n.bullet ? (n.char === '•' ? '\uf0b7' : n.char) : n.text)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr>${n.char === '•' ? '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>' : ''}</w:lvl></w:abstractNum>`).join('')}${nums.map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i + 1}"/></w:num>`).join('')}</w:numbering>`
    : null;
  const settings = `${HEAD}<w:settings ${NS}><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
  rels.push(`<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>`, `<Relationship Id="rId2" Type="${REL}/settings" Target="settings.xml"/>`);
  if (numbering) rels.push(`<Relationship Id="rId3" Type="${REL}/numbering" Target="numbering.xml"/>`);

  const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const exts = [...new Set(media.map((m) => m.name.split('.').pop()))];
  const types = `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${exts.map((e) => `<Default Extension="${e}" ContentType="image/${e === 'jpg' ? 'jpeg' : e}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/><Override PartName="/word/settings.xml" ContentType="${WML}.settings+xml"/>${numbering ? `<Override PartName="/word/numbering.xml" ContentType="${WML}.numbering+xml"/>` : ''}${parts.map((p) => `<Override PartName="/${p.name}" ContentType="${WML}.${p.type}+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const stamp = `${date.toISOString().slice(0, 19)}Z`;
  const core = `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`;
  const packageRels = `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const relsXml = `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;

  const enc = new TextEncoder();
  const entry = (name, data) => ({ name, data: typeof data === 'string' ? enc.encode(data) : data, date });
  const files = [
    entry('[Content_Types].xml', types), entry('_rels/.rels', packageRels), entry('docProps/core.xml', core),
    entry('word/document.xml', `${HEAD}<w:document ${NS}><w:body>${bodyXml}</w:body></w:document>`),
    entry('word/_rels/document.xml.rels', relsXml), entry('word/styles.xml', styles), entry('word/settings.xml', settings),
    ...(numbering ? [entry('word/numbering.xml', numbering)] : []), ...parts.map((p) => entry(p.name, p.data)), ...media.map((m) => entry(m.name, m.data)),
  ];
  return createZip(await deflateEntries(files));
}
