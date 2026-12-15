// Draws laid-out pages (from layout.js) into a PDF with pdf-lib: real, selectable text with embedded fonts,
// links that work and a bookmarks panel made from the headings.

import { subsetTrueType } from './ttf-subset.js';

const FEATURES = { liga: false, clig: false, dlig: false, hlig: false, calt: false }; // Word doesn't join letters by default

/**
 * env = { PDFLib, fontkit, image(path, bytes) → { png | jpg } | null, scriptText?(op) → { png, w, h, asc } | null, tick?() }
 * Returns { bytes, missingImages }.
 */
export async function writePdf(result, fonts, env, { media, title = '', creator = 'Pegboard Word to PDF' } = {}) {
  const L = env.PDFLib;
  const pdf = await L.PDFDocument.create();
  pdf.registerFontkit(env.fontkit);
  if (title) pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setCreator(creator);
  pdf.setProducer('Pegboard (pdf-lib)');

  // which letters each font has to carry
  const letters = new Map();
  const collect = (ops) => {
    for (const o of ops) {
      if (o.k === 'turned') collect(o.ops);
      if (o.k !== 'text') continue;
      if (!letters.has(o.face.key)) letters.set(o.face.key, new Set());
      const set = letters.get(o.face.key);
      for (const ch of o.s) set.add(ch.codePointAt(0));
    }
  };
  for (const p of result.pages) for (const layer of [p.head, p.under, p.main, p.rules, p.over]) collect(layer);

  const embedded = new Map(); // font key → { font, name }
  async function fontFor(face) {
    if (!embedded.has(face.key)) {
      const small = subsetTrueType(face.bytes, letters.get(face.key), face.glyph);
      const font = small ? await pdf.embedFont(small) : await pdf.embedFont(face.bytes, { subset: true, features: FEATURES });
      embedded.set(face.key, { font, name: L.PDFName.of(`F${embedded.size + 1}`) });
    }
    return embedded.get(face.key);
  }

  const images = new Map();
  let missingImages = 0;
  async function imageFor(path) {
    if (!images.has(path)) {
      let img = null;
      try {
        const bytes = await media(path);
        const ready = bytes && (await env.image(path, bytes));
        if (ready?.jpg) img = await pdf.embedJpg(ready.jpg);
        else if (ready?.png) img = await pdf.embedPng(ready.png);
      } catch { img = null; }
      if (!img) missingImages++;
      images.set(path, img);
    }
    return images.get(path);
  }

  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255);
  const pages = result.pages.map((p) => pdf.addPage([p.width, p.height]));
  const scripts = new Map();
  let helvetica = null;

  for (const [n, p] of result.pages.entries()) {
    const page = pages[n];
    const H = p.height;
    const out = [];
    const used = new Set();
    let fill = '';
    const setFill = (hex) => { if (hex !== fill) { out.push(L.setFillingRgbColor(...rgb(hex))); fill = hex; } };

    const drawText = async (o) => {
      const f = await fontFor(o.face);
      if (!used.has(f.name)) { page.node.setFontDictionary(f.name, f.font.ref); used.add(f.name); }
      setFill(o.color);
      out.push(L.beginText(), L.setFontAndSize(f.name, o.size), L.setTextMatrix(1, 0, o.slant ? 0.2 : 0, 1, o.x, H - o.y));
      if (o.cs) out.push(L.setCharacterSpacing(o.cs));
      if (o.stretch && o.stretch !== 1) out.push(L.setCharacterSqueeze(o.stretch * 100));
      if (o.bold) out.push(L.setTextRenderingMode(L.TextRenderingMode.FillAndOutline), L.setStrokingRgbColor(...rgb(o.color)), L.setLineWidth(o.size * 0.03));
      out.push(L.showText(f.font.encodeText(o.s)));
      if (o.bold) out.push(L.setTextRenderingMode(L.TextRenderingMode.Fill));
      if (o.stretch && o.stretch !== 1) out.push(L.setCharacterSqueeze(100));
      if (o.cs) out.push(L.setCharacterSpacing(0));
      out.push(L.endText());
    };

    const placeImage = (img, x, y, w, h, { crop = null, rotate = 0 } = {}) => {
      const name = page.node.newXObject('Im', img.ref);
      out.push(L.pushGraphicsState());
      if (rotate) {
        const a = (-rotate * Math.PI) / 180;
        const [cx, cy] = [x + w / 2, H - y - h / 2];
        out.push(L.concatTransformationMatrix(1, 0, 0, 1, cx, cy), L.concatTransformationMatrix(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0), L.concatTransformationMatrix(1, 0, 0, 1, -cx, -cy));
      }
      let [ix, iy, iw, ih] = [x, H - y - h, w, h];
      if (crop) {
        out.push(L.rectangle(x, H - y - h, w, h), L.clip(), L.endPath());
        iw = w / Math.max(0.01, 1 - crop.l - crop.r);
        ih = h / Math.max(0.01, 1 - crop.t - crop.b);
        ix = x - crop.l * iw;
        iy = H - y - h - crop.b * ih;
      }
      out.push(L.concatTransformationMatrix(iw, 0, 0, ih, ix, iy), L.drawObject(name), L.popGraphicsState());
    };

    const stroke = (o) => [L.setStrokingRgbColor(...rgb(o.color)), L.setLineWidth(o.width), L.setDashPattern(o.dash ? (Array.isArray(o.dash) ? o.dash : [o.width * 3, o.width * 2]) : [], 0)];

    const drawOps = async (ops) => {
      for (const o of ops) {
        switch (o.k) {
          case 'text': await drawText(o); break;
          case 'rect': setFill(o.fill); out.push(L.rectangle(o.x, H - o.y - o.h, o.w, o.h), L.fill()); break;
          case 'line': {
            const off = o.double ? o.width * 1.2 : 0;
            const across = Math.abs(o.x2 - o.x) >= Math.abs(o.y2 - o.y);
            out.push(L.pushGraphicsState(), ...stroke(o));
            if (o.square) out.push(L.setLineCap(L.LineCapStyle.Projecting));
            for (const d of o.double ? [-off, off] : [0]) out.push(L.moveTo(o.x + (across ? 0 : d), H - o.y - (across ? d : 0)), L.lineTo(o.x2 + (across ? 0 : d), H - o.y2 - (across ? d : 0)), L.stroke());
            out.push(L.popGraphicsState());
            break;
          }
          case 'image': {
            const img = await imageFor(o.path);
            if (img) placeImage(img, o.x, o.y, o.w, o.h, o);
            if (o.line) { out.push(L.pushGraphicsState(), ...stroke(o.line), L.rectangle(o.x, H - o.y - o.h, o.w, o.h), L.stroke(), L.popGraphicsState()); }
            break;
          }
          case 'shape': drawShape(L, out, o, H, rgb, stroke); fill = ''; break;
          case 'script': {
            const key = JSON.stringify([o.s, o.size, o.color, o.b, o.i, o.font]);
            if (!scripts.has(key)) {
              const r = env.scriptText ? await env.scriptText(o) : null;
              scripts.set(key, r && { ...r, img: await pdf.embedPng(r.png) });
            }
            const r = scripts.get(key);
            if (r) placeImage(r.img, o.x - (r.pad || 0), o.y - r.asc, r.w, r.h);
            break;
          }
          case 'turned': {
            // a table cell with vertical text: draw it flat, then turn it a quarter
            out.push(L.pushGraphicsState());
            if (o.dir === 'btLr') out.push(L.concatTransformationMatrix(0, 1, -1, 0, o.x + H, H - o.y - o.room));
            else out.push(L.concatTransformationMatrix(0, -1, 1, 0, o.x + o.width - H, H - o.y));
            fill = '';
            await drawOps(o.ops);
            out.push(L.popGraphicsState());
            fill = '';
            break;
          }
          case 'watermark': {
            helvetica ||= await pdf.embedFont(L.StandardFonts.HelveticaBold);
            let text;
            try { text = helvetica.encodeText(o.s); } catch { break; } // letters this font doesn't have
            const name = page.node.newFontDictionary('Hv', helvetica.ref);
            const width = helvetica.widthOfTextAtSize(o.s, 1);
            const size = o.h * 0.95;
            const a = (-o.rotate * Math.PI) / 180;
            const gs = page.node.newExtGState('GS', pdf.context.obj({ Type: 'ExtGState', ca: 0.5 }));
            out.push(L.pushGraphicsState(), L.setGraphicsState(gs), L.setFillingRgbColor(...rgb(o.color)), L.concatTransformationMatrix(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), o.x + o.w / 2, H - o.y - o.h / 2), L.beginText(), L.setFontAndSize(name, size), L.setCharacterSqueeze((o.w / (width * size)) * 100), L.setTextMatrix(1, 0, 0, 1, -o.w / 2, -size * 0.36), L.showText(text), L.endText(), L.popGraphicsState());
            fill = '';
            break;
          }
          case 'link': {
            const rect = [o.x, H - o.y - o.h, o.x + o.w, H - o.y];
            let action = null;
            if (o.anchor) {
              const b = result.bookmarks.get(o.anchor);
              if (b) action = { Dest: [pages[b.page].ref, 'XYZ', 0, result.pages[b.page].height - b.y + 4, null] };
            } else if (/^(https?|mailto|ftp|tel):/i.test(o.url || '')) {
              let url = o.url;
              try { url = encodeURI(decodeURI(url)); } catch { url = encodeURI(url); }
              action = { A: { Type: 'Action', S: 'URI', URI: L.PDFString.of(url.replace(/[()\\]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)) } };
            }
            if (action) page.node.addAnnot(pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...action })));
            break;
          }
          default:
        }
      }
    };
    for (const layer of [p.head, p.under, p.main, p.rules, p.over]) await drawOps(layer);
    page.pushOperators(...out);
    if (env.tick) await env.tick(n + 1, result.pages.length);
  }

  if (result.outline.length) writeOutline(L, pdf, result, pages);
  return { bytes: await pdf.save(), missingImages };
}

function drawShape(L, out, o, H, rgb, stroke) {
  if (!o.fill && !o.line) return;
  const { x, w, h } = o;
  const y = H - o.y - h; // bottom edge
  out.push(L.pushGraphicsState());
  if (o.rotate) {
    const a = (-o.rotate * Math.PI) / 180;
    out.push(L.concatTransformationMatrix(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), x + w / 2, y + h / 2), L.concatTransformationMatrix(1, 0, 0, 1, -x - w / 2, -y - h / 2));
  }
  const polygon = (points) => { points.forEach(([px, py], i) => out.push((i ? L.lineTo : L.moveTo)(x + px * w, y + py * h))); out.push(L.closePath()); };
  let open = false;
  const K = 0.5523;
  switch (o.shape) {
    case 'line': case 'straightConnector1': {
      open = true;
      const up = !!o.flipV !== !!o.flipH;
      out.push(L.moveTo(x, up ? y : y + h), L.lineTo(x + w, up ? y + h : y));
      break;
    }
    case 'ellipse': case 'flowChartConnector': {
      const [rx, ry, cx, cy] = [w / 2, h / 2, x + w / 2, y + h / 2];
      out.push(L.moveTo(cx - rx, cy), L.appendBezierCurve(cx - rx, cy + ry * K, cx - rx * K, cy + ry, cx, cy + ry), L.appendBezierCurve(cx + rx * K, cy + ry, cx + rx, cy + ry * K, cx + rx, cy), L.appendBezierCurve(cx + rx, cy - ry * K, cx + rx * K, cy - ry, cx, cy - ry), L.appendBezierCurve(cx - rx * K, cy - ry, cx - rx, cy - ry * K, cx - rx, cy), L.closePath());
      break;
    }
    case 'roundRect': case 'flowChartAlternateProcess': {
      const r = Math.min(w, h) * 0.1667;
      const c = r * (1 - K);
      out.push(L.moveTo(x + r, y), L.lineTo(x + w - r, y), L.appendBezierCurve(x + w - c, y, x + w, y + c, x + w, y + r), L.lineTo(x + w, y + h - r), L.appendBezierCurve(x + w, y + h - c, x + w - c, y + h, x + w - r, y + h), L.lineTo(x + r, y + h), L.appendBezierCurve(x + c, y + h, x, y + h - c, x, y + h - r), L.lineTo(x, y + r), L.appendBezierCurve(x, y + c, x + c, y, x + r, y), L.closePath());
      break;
    }
    case 'triangle': polygon([[0, 0], [1, 0], [0.5, 1]]); break;
    case 'diamond': case 'flowChartDecision': polygon([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]); break;
    case 'rightArrow': polygon([[0, 0.25], [0.65, 0.25], [0.65, 0], [1, 0.5], [0.65, 1], [0.65, 0.75], [0, 0.75]]); break;
    case 'leftArrow': polygon([[1, 0.25], [0.35, 0.25], [0.35, 0], [0, 0.5], [0.35, 1], [0.35, 0.75], [1, 0.75]]); break;
    case 'downArrow': polygon([[0.5, 0], [1, 0.35], [0.75, 0.35], [0.75, 1], [0.25, 1], [0.25, 0.35], [0, 0.35]]); break;
    case 'upArrow': polygon([[0.5, 1], [1, 0.65], [0.75, 0.65], [0.75, 0], [0.25, 0], [0.25, 0.65], [0, 0.65]]); break;
    case 'homePlate': polygon([[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1]]); break;
    case 'chevron': polygon([[0, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0, 1], [0.25, 0.5]]); break;
    case 'hexagon': polygon([[0.2, 0], [0.8, 0], [1, 0.5], [0.8, 1], [0.2, 1], [0, 0.5]]); break;
    default: out.push(L.rectangle(x, y, w, h));
  }
  if (o.fill && !open) out.push(L.setFillingRgbColor(...rgb(o.fill)));
  if (o.line) out.push(...stroke(o.line));
  out.push(o.fill && !open && o.line ? L.fillAndStroke() : o.fill && !open ? L.fill() : o.line ? L.stroke() : L.endPath(), L.popGraphicsState());
}

/** The bookmarks panel: headings, nested by level. */
function writeOutline(L, pdf, result, pages) {
  const { context } = pdf;
  const root = { ref: context.nextRef(), kids: [], level: 0 };
  const stack = [root];
  for (const h of result.outline) {
    while (stack[stack.length - 1].level >= h.level) stack.pop();
    const node = { ref: context.nextRef(), kids: [], ...h };
    const parent = stack[stack.length - 1];
    node.parent = parent;
    parent.kids.push(node);
    stack.push(node);
  }
  const count = (n) => n.kids.reduce((s, k) => s + 1 + count(k), 0);
  const write = (node) => {
    node.kids.forEach((k, i) => {
      const dict = {
        Title: L.PDFHexString.fromText(k.title), Parent: node.ref,
        Dest: [pages[k.page].ref, 'XYZ', 0, result.pages[k.page].height - k.y + 6, null],
      };
      if (i > 0) dict.Prev = node.kids[i - 1].ref;
      if (i < node.kids.length - 1) dict.Next = node.kids[i + 1].ref;
      if (k.kids.length) Object.assign(dict, { First: k.kids[0].ref, Last: k.kids[k.kids.length - 1].ref, Count: -count(k) });
      context.assign(k.ref, context.obj(dict));
      write(k);
    });
  };
  write(root);
  context.assign(root.ref, context.obj({ Type: 'Outlines', First: root.kids[0].ref, Last: root.kids[root.kids.length - 1].ref, Count: root.kids.length }));
  pdf.catalog.set(L.PDFName.of('Outlines'), root.ref);
}
