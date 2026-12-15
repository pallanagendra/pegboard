// Pulls what's on a PDF page out of pdf.js as plain data: text with its font, size and color, ruled lines,
// filled boxes, pictures and links. Positions are in points from the top left corner of the page.

const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const boxOf = (points) => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};
const cornersOf = (m, x0, y0, x1, y1) => boxOf([at(m, x0, y0), at(m, x1, y0), at(m, x0, y1), at(m, x1, y1)]);
const meet = (a, b) => {
  if (!a) return b;
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
};

// ------------------------------------------------------------------ fonts
// The fonts free converters embed, back to the Word fonts they stand for
const KNOWN = [
  [/^(arial|helvetica|liberationsans|arimo|nimbussans?)(mt|ps|neue|l)*$/, 'Arial'], [/^(timesnewroman|times|liberationserif|tinos|nimbusrom\w*)(ps|mt|roman)*$/, 'Times New Roman'],
  [/^(couriernew|courier|liberationmono|cousine|nimbusmon\w*)(ps|mt|std)*$/, 'Courier New'], [/^carlito$/, 'Calibri'], [/^caladea$/, 'Cambria'],
  [/^(cm|sf|lm)(r|ti|bx|sl|rm|bt|roman)\w*$/, 'Times New Roman'], [/^(cm|sf|lm)(ss|sans)\w*$/, 'Arial'], [/^(cm|sf|lm)(tt|mono)\w*$/, 'Courier New'],
];

// single line spacing of the Word fonts above, per point of size
const LINE = { Arial: 1.15, 'Times New Roman': 1.15, 'Courier New': 1.13, Calibri: 1.22, Cambria: 1.17 };

/** "BCDEEE+Calibri-BoldItalic" → { name: "Calibri", bold: true, italic: true } */
export function readFontName(raw, { serif = false, mono = false } = {}) {
  let s = String(raw || '').replace(/^[A-Z]{6}\+/, '');
  const bold = /bold|black|heavy|semibold|demi|cmbx|,b/i.test(s);
  const italic = /ital|obliq|cmti|cmmi|cmsl/i.test(s);
  s = s.replace(/[-,_]?(regular|roman|book|normal|medium|(semi|demi|extra|ultra)?(bold|light)|black|heavy|thin|italic|ital|oblique|obl|it|bd|mt|psmt|ps|identity-h)+$/gi, '').replace(/[-,].*$/, '').trim();
  const flat = s.toLowerCase().replace(/[\s_]/g, '');
  const known = KNOWN.find(([re]) => re.test(flat))?.[1];
  // names such as "F1", "TT2" or "CIDFont+F3" say nothing
  if (!known && (!/[a-z]{3}/i.test(s) || /^(cidfont|font|tt|f|g_d)\W*\w{0,3}\d*$/i.test(s))) return { name: mono ? 'Courier New' : serif ? 'Times New Roman' : 'Arial', bold, italic };
  return { name: known || s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').trim(), bold, italic };
}

// ------------------------------------------------------------------ one page
/** Returns { width, height, texts, rules, boxes, pictures, art, links, hidden }. */
export async function readPage(page, lib) {
  const { OPS } = lib;
  const viewport = page.getViewport({ scale: 1 });
  const base = viewport.transform;
  const list = await page.getOperatorList(); // first, so the fonts are loaded
  const content = await page.getTextContent({ disableNormalization: false });
  const out = { width: viewport.width, height: viewport.height, texts: [], rules: [], boxes: [], pictures: [], art: [], links: [], hidden: false };

  // ---- walk the drawing commands, keeping track of where the pen is
  const shows = []; // every piece of text drawn: where, in which color
  let s = { m: base, fill: '#000000', stroke: '#000000', width: 1, clip: null, size: 1, tx: 0, ty: 0, lx: 0, ly: 0, tm: [1, 0, 0, 1, 0, 0], cs: 0, ws: 0, hs: 1, rise: 0, lead: 0, mode: 0, font: null, alpha: 1, masked: false };
  const stack = [];
  let clipNext = false;
  const groups = []; // true for each open group that only defines a mask
  const masking = () => groups.includes(true);
  const color = (c) => (typeof c === 'string' && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7).toUpperCase() : null);
  /** What a see-through color looks like on white paper. */
  const onWhite = (hex, alpha) => (alpha >= 0.99 ? hex : `#${[1, 3, 5].map((i) => Math.round(255 - (255 - parseInt(hex.substr(i, 2), 16)) * alpha).toString(16).padStart(2, '0')).join('')}`.toUpperCase());
  const visible = (b) => { const c = meet(s.clip, b); return c.w > 0 && c.h > 0 ? c : null; };

  const units = new Map();
  const unitOf = (id) => {
    if (!units.has(id)) { let f = null; try { f = page.commonObjs.get(id); } catch { /* not loaded */ } units.set(id, f?.isType3Font && f.fontMatrix ? Math.abs(f.fontMatrix[0]) : 0.001); }
    return units.get(id);
  };

  const picture = (objId, extra = {}) => {
    if (masking()) return;
    const b = cornersOf(s.m, 0, 0, 1, 1);
    const seen = s.clip ? visible(b) : b;
    if (!seen || seen.w < 3 || seen.h < 3) return;
    const upright = Math.abs(s.m[1]) < 0.01 && Math.abs(s.m[2]) < 0.01 && s.m[0] > 0 && s.m[3] < 0;
    const whole = Math.abs(seen.w - b.w) < 1 && Math.abs(seen.h - b.h) < 1;
    out.pictures.push({ ...seen, objId: upright && whole ? objId : null, ...extra });
  };

  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i];
    switch (fn) {
      case OPS.save: stack.push(s); s = { ...s }; break;
      case OPS.restore: if (stack.length) s = stack.pop(); break;
      case OPS.transform: s.m = mul(s.m, a); break;
      case OPS.paintFormXObjectBegin: stack.push(s); s = { ...s }; if (a[0]) s.m = mul(s.m, a[0]); if (a[1]) s.clip = meet(s.clip, cornersOf(s.m, a[1][0], a[1][1], a[1][2], a[1][3])); break;
      case OPS.paintFormXObjectEnd: if (stack.length) s = stack.pop(); break;
      case OPS.beginAnnotation: stack.push(s); s = { ...s, m: base }; if (a[2]) s.m = mul(s.m, a[2]); if (a[3]) s.m = mul(s.m, a[3]); break;
      case OPS.endAnnotation: if (stack.length) s = stack.pop(); break;
      case OPS.beginGroup: groups.push(!!a[0]?.smask); break;
      case OPS.endGroup: groups.pop(); break;
      case OPS.setLineWidth: s.width = a[0]; break;
      case OPS.setFillRGBColor: s.fill = color(a[0]) || s.fill; break;
      case OPS.setStrokeRGBColor: s.stroke = color(a[0]) || s.stroke; break;
      case OPS.setGState: for (const [k, v] of a[0] || []) { if (k === 'ca') s.alpha = v; else if (k === 'SMask') s.masked = !!v; else if (k === 'LW') s.width = v; else if (k === 'Font') [s.font, s.size] = v; } break;
      case OPS.setFillColorN: case OPS.setFillTransparent: s.fill = null; break;
      case OPS.clip: case OPS.eoClip: clipNext = true; break;

      case OPS.beginText: s.tm = [1, 0, 0, 1, 0, 0]; s.tx = s.ty = s.lx = s.ly = 0; break;
      case OPS.setCharSpacing: s.cs = a[0]; break;
      case OPS.setWordSpacing: s.ws = a[0]; break;
      case OPS.setHScale: s.hs = a[0] / 100; break;
      case OPS.setLeading: s.lead = -a[0]; break;
      case OPS.setFont: s.font = a[0]; s.size = a[1]; break;
      case OPS.setTextRise: s.rise = a[0]; break;
      case OPS.setTextRenderingMode: s.mode = a[0]; break;
      case OPS.moveText: s.lx += a[0]; s.ly += a[1]; s.tx = s.lx; s.ty = s.ly; break;
      case OPS.setLeadingMoveText: s.lead = a[1]; s.lx += a[0]; s.ly += a[1]; s.tx = s.lx; s.ty = s.ly; break;
      case OPS.setTextMatrix: s.tm = [...(a.length === 1 ? a[0] : a)]; s.tx = s.ty = s.lx = s.ly = 0; break;
      case OPS.nextLine: s.ly += s.lead; s.tx = s.lx; s.ty = s.ly; break;
      case OPS.showText: {
        const m = mul(s.m, s.tm);
        const from = at(m, s.tx, s.ty + s.rise);
        let wide = 0;
        const letters = []; // where each visible letter starts
        const unit = unitOf(s.font); // glyph widths are in thousandths, except in fonts that are drawn
        for (const g of a[0] || []) {
          if (typeof g === 'number') wide -= (g * s.size) / 1000;
          else if (g) {
            const n = (g.unicode || '').normalize('NFKC').replace(/\s/g, '').length;
            if (n) letters.push({ x: at(m, s.tx + wide * s.hs, s.ty + s.rise)[0], n });
            wide += g.width * unit * s.size + s.cs + (g.isSpace ? s.ws : 0);
          }
        }
        s.tx += wide * s.hs;
        const to = at(m, s.tx, s.ty + s.rise);
        shows.push({ x: from[0], y: from[1], x2: to[0], y2: to[1], letters, color: s.mode === 1 ? s.stroke : s.fill || '#000000', hidden: s.mode === 3 || s.mode === 7 });
        break;
      }

      case OPS.constructPath: {
        const [op, data, minMax] = a;
        const path = data?.[0];
        const bounds = minMax && minMax[0] <= minMax[2] ? cornersOf(s.m, ...minMax) : null;
        if (clipNext) { clipNext = false; if (bounds) s.clip = meet(s.clip, bounds); }
        if (op === OPS.endPath || !bounds) break;
        const fills = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(op);
        const strokes = ![OPS.fill, OPS.eoFill].includes(op);
        readPath(path, fills, strokes, bounds);
        break;
      }
      case OPS.shadingFill: { const b = visible(s.clip || { x: 0, y: 0, w: out.width, h: out.height }); if (b) out.art.push({ ...b, solid: true }); break; }
      case OPS.paintImageXObject: picture(a[0], { pw: a[1], ph: a[2] }); break;
      case OPS.paintInlineImageXObject: case OPS.paintInlineImageXObjectGroup: case OPS.paintImageXObjectRepeat: case OPS.paintImageMaskXObject: case OPS.paintImageMaskXObjectGroup: case OPS.paintImageMaskXObjectRepeat: case OPS.paintSolidColorImageMask: {
        // repeated and masked pictures are copied from the drawn page instead
        if (fn === OPS.paintSolidColorImageMask) { const b = visible(cornersOf(s.m, 0, 0, 1, 1)); if (b) addBox(b, s.fill); } else if (fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) picture(null);
        else { const b = s.clip && visible(s.clip); if (b) out.art.push(b); }
        break;
      }
      default:
    }
  });

  function addBox(b, solid) {
    if (s.alpha < 0.04 || s.masked || masking()) return; // shadows and fades have no place in a Word file
    if (!solid) { out.art.push(b); return; }
    const fill = onWhite(solid, s.alpha);
    if (b.h <= 2.6 && b.w > b.h * 2) out.rules.push({ x0: b.x, x1: b.x + b.w, y0: b.y + b.h / 2, y1: b.y + b.h / 2, w: b.h, color: fill });
    else if (b.w <= 2.6 && b.h > b.w * 2) out.rules.push({ x0: b.x + b.w / 2, x1: b.x + b.w / 2, y0: b.y, y1: b.y + b.h, w: b.w, color: fill });
    else out.boxes.push({ ...b, fill });
  }

  function readPath(path, fills, strokes, bounds) {
    const seen = visible({ x: bounds.x - 0.5, y: bounds.y - 0.5, w: bounds.w + 1, h: bounds.h + 1 });
    if (!seen || !path || masking()) return;
    const subs = [];
    let cur = null;
    let curved = false;
    for (let i = 0; i < path.length; ) {
      const op = path[i++];
      if (op === 0) { cur = { points: [at(s.m, path[i], path[i + 1])], closed: false }; subs.push(cur); i += 2; } else if (op === 1) { cur?.points.push(at(s.m, path[i], path[i + 1])); i += 2; } else if (op === 2) { curved = true; i += 6; } else if (op === 3) { curved = true; i += 4; } else { if (cur) cur.closed = true; }
    }
    const straight = (p, q) => Math.abs(p[0] - q[0]) < 0.3 || Math.abs(p[1] - q[1]) < 0.3;
    const boxy = !curved && subs.every((u) => u.points.every((p, k) => !k || straight(p, u.points[k - 1])));
    if (!boxy) { if (s.alpha >= 0.04 && !s.masked) out.art.push({ ...meet(s.clip, bounds), curved }); return; }
    const width = Math.max(0.25, s.width * Math.sqrt(Math.abs(s.m[0] * s.m[3] - s.m[1] * s.m[2])));
    for (const u of subs) {
      const b = boxOf(u.points);
      const shown = s.clip ? meet(s.clip, b) : b;
      if (fills && u.points.length >= 3 && shown.w > 0.1 && shown.h > 0.1) addBox(shown, s.fill);
      if (!strokes) continue;
      const points = u.closed ? [...u.points, u.points[0]] : u.points;
      for (let k = 1; k < points.length; k++) {
        const [p, q] = [points[k - 1], points[k]];
        if (Math.abs(p[0] - q[0]) < 0.3 && Math.abs(p[1] - q[1]) < 0.3) continue;
        const r = { x0: Math.min(p[0], q[0]), x1: Math.max(p[0], q[0]), y0: Math.min(p[1], q[1]), y1: Math.max(p[1], q[1]), w: width, color: s.stroke };
        if (!s.clip || (r.x1 >= s.clip.x - 1 && r.x0 <= s.clip.x + s.clip.w + 1 && r.y1 >= s.clip.y - 1 && r.y0 <= s.clip.y + s.clip.h + 1)) out.rules.push(r);
      }
    }
  }

  // ---- links
  for (const a of await page.getAnnotations()) if (a.subtype === 'Link' && a.url) out.links.push({ ...cornersOf(base, ...a.rect), url: a.url });
  const { links } = out;

  // ---- text, with the color found above
  const fonts = new Map();
  const fontOf = (id) => {
    if (!fonts.has(id)) {
      let f = null;
      try { f = page.commonObjs.get(id); } catch { /* not loaded: fall back to what the text layer says */ }
      const style = content.styles[id] || {};
      const serif = f ? !!f.isSerifFont : /(^|[^-])serif/.test(style.fontFamily || '') && !/sans/.test(style.fontFamily || '');
      const named = readFontName(f?.name || '', { serif, mono: !!f?.isMonospace || /monospace/.test(style.fontFamily || '') });
      const height = (style.ascent || 0) - (style.descent || 0);
      fonts.set(id, { ...named, bold: named.bold || !!f?.bold || !!f?.black, italic: named.italic || !!f?.italic, height: LINE[named.name] || (height > 1 && height < 1.6 ? height : 1.17), key: f?.name || id, drawn: f?.isType3Font || f?.type === 'Type3' || f?.name === 'Type3' });
    }
    return fonts.get(id);
  };
  let hiddenChars = 0;
  let chars = 0;
  for (const item of content.items) {
    if (!item.str) continue;
    // a lone control character is a bullet from a font with its own numbering
    item.str = /^\s*[\u0000-\u0008\u000e-\u001f\u007f-\u009f]\s*$/.test(item.str) ? '•' : item.str.replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g, '');
    if (!item.str.trim()) continue;
    const m = mul(base, item.transform);
    const size = Math.hypot(m[2], m[3]);
    if (!(size > 0.5)) continue;
    const angle = Math.round((Math.atan2(m[1], m[0]) * 180) / Math.PI);
    const font = fontOf(item.fontName);
    const item0 = { x: m[4], y: m[5], w: item.width, size, font, angle, rtl: item.dir === 'rtl' };
    const mine = angle === 0 ? shows.filter((h) => Math.abs(h.y - m[5]) < Math.max(1, size * 0.15) && h.x2 > m[4] + 0.2 && h.x < m[4] + item.width - 0.2).sort((p, q) => p.x - q.x) : [];
    chars += item.str.length;
    if (mine.length && mine.every((h) => h.hidden)) hiddenChars += item.str.length;
    // one piece of text can change color or enter a link halfway: cut it exactly there
    const color0 = mine[0]?.color || '#000000';
    const cuts = [];
    if (angle === 0 && !item0.rtl && mine.length) {
      let color1 = color0;
      for (const h of mine) if (h.color !== color1) { cuts.push(h.x); color1 = h.color; }
      for (const k of links) if (m[5] - size * 0.3 > k.y - 1 && m[5] - size * 0.3 < k.y + k.h + 1) for (const x of [k.x, k.x + k.w]) if (x > m[4] + 1 && x < m[4] + item.width - 1) cuts.push(x - 0.5);
    }
    const letters = cuts.length ? mine.flatMap((h) => h.letters) : [];
    const colorAt = (x) => (mine.filter((h) => h.x <= x + 0.05).pop() || mine[0])?.color || '#000000';
    let from = 0;
    let fromX = m[4];
    for (const x of [...cuts.sort((p, q) => p - q), Infinity]) {
      let to = item.str.length;
      let toX = m[4] + item.width;
      if (x !== Infinity) {
        let before = 0; // letters left of the cut
        const next = letters.find((l) => l.x >= x - 0.01);
        for (const l of letters) if (l.x < x - 0.01) before += l.n;
        if (!next) continue;
        to = 0;
        for (let n = 0; to < item.str.length && (n < before || /\s/.test(item.str[to])); to++) if (!/\s/.test(item.str[to])) n++;
        toX = next.x;
      }
      if (to > from) out.texts.push({ ...item0, s: item.str.slice(from, to), x: fromX, w: toX - fromX, color: colorAt(fromX) });
      from = Math.max(from, to);
      fromX = Math.max(fromX, toX);
    }
  }
  out.hidden = chars > 0 && hiddenChars / chars > 0.8;

  return out;
}
