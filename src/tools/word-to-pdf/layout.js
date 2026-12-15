// Lays a document (from docx-read.js) out on pages: line breaking, tabs, lists, tables, columns, floating
// pictures, headers, footnotes and page breaks. The result is a list of things to draw per page, in points
// from the top left corner. Browser-free, so it's tested in Node.
import { formatNumber } from './docx-read.js';
import { isRtl, isWide } from './fonts.js';

const EPS = 0.01;
const NO_START = /^[、。，．・：；？！）」』】〕〉》’”%)\]}!,.:;?]/; // never first on a line
const NO_END = /[（「『【〔〈《‘“([{]$/; // never last on a line

const shift = (ops, dx, dy) => ops.map((o) => (o.k === 'line' ? { ...o, x: o.x + dx, y: o.y + dy, x2: o.x2 + dx, y2: o.y2 + dy } : { ...o, x: (o.x || 0) + dx, y: o.y + dy }));
const dark = (hex) => !!hex && 0.299 * parseInt(hex.substr(1, 2), 16) + 0.587 * parseInt(hex.substr(3, 2), 16) + 0.114 * parseInt(hex.substr(5, 2), 16) < 90;
const sameBorder = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});
const hasBox = (p) => p?.type === 'p' && ((p.para.bdr && Object.values(p.para.bdr).some(Boolean)) || p.para.shd);
const sameBox = (a, b) => hasBox(a) && hasBox(b) && sameBorder(a.para.bdr, b.para.bdr) && (a.para.ind?.left || 0) === (b.para.ind?.left || 0) && (a.para.ind?.right || 0) === (b.para.ind?.right || 0);

/** Every font, style and letter a document uses, so the fonts can be fetched before layout. */
export function collectText(doc) {
  const uses = new Map();
  const add = (run, text) => {
    if (!run) return;
    const font = run.font.ascii || run.font.hAnsi || 'Times New Roman';
    const key = `${font}|${run.b ? 1 : 0}|${run.i ? 1 : 0}`;
    if (!uses.has(key)) uses.set(key, { font, b: !!run.b, i: !!run.i, chars: new Set() });
    const set = uses.get(key).chars;
    for (const ch of run.caps || run.smallCaps ? text + text.toUpperCase() : text) set.add(ch);
  };
  const parts = (list) => list?.forEach((p) => walk(p.blocks));
  const walk = (blocks) => {
    for (const b of blocks || []) {
      if (b.type === 'tbl') { b.rows.forEach((r) => r.cells.forEach((c) => walk(c.blocks))); continue; }
      add(b.mark, '');
      if (b.list) add(b.list.run, b.list.label);
      for (const it of b.items) {
        if (it.t === 'text') add(it.run, it.s);
        else if (it.t === 'field') add(it.run, `${it.shown || ''}0123456789ivxlcdmIVXLCDM-`);
        else if (it.t === 'note' || it.t === 'noteNumber') add(it.run, '0123456789ivxlcdm');
        else if (it.parts) parts(it.parts);
      }
    }
  };
  for (const s of doc.sections) {
    walk(s.blocks);
    for (const h of [...Object.values(s.headers), ...Object.values(s.footers)]) walk(h);
  }
  for (const map of [doc.notes.foot, doc.notes.end]) for (const blocks of map.values()) walk(blocks);
  return [...uses.values()].map((u) => ({ ...u, text: [...u.chars].join('') }));
}

/**
 * Lay the document out. Returns { pages, outline, bookmarks, usesTotals }.
 * When `usesTotals` is true, call it again with `totals` = the first result, so "Page 1 of 9" and the
 * contents page show the right numbers.
 */
export function layoutDocument(doc, fonts, totals = null) {
  const result = { pages: [], outline: [], bookmarks: new Map(), usesTotals: false, sectionPages: [] };
  const { settings } = doc;

  // ---------------------------------------------------------------- note numbers, in reading order
  const noteNumbers = new Map();
  const endnotes = [];
  {
    let foot = 0;
    const walk = (blocks) => {
      for (const b of blocks || []) {
        if (b.type === 'tbl') b.rows.forEach((r) => r.cells.forEach((c) => walk(c.blocks)));
        else for (const it of b.items) {
          if (it.t !== 'note' || noteNumbers.has(`${it.kind}:${it.id}`)) continue;
          if (it.kind === 'foot') noteNumbers.set(`foot:${it.id}`, String(++foot));
          else { endnotes.push(it.id); noteNumbers.set(`end:${it.id}`, formatNumber(endnotes.length, 'lowerRoman')); }
        }
      }
    };
    doc.sections.forEach((s) => walk(s.blocks));
  }

  // ---------------------------------------------------------------- text → tokens
  const styleCache = new WeakMap();
  function styleOf(run, background) {
    const cached = styleCache.get(run);
    if (cached && cached.background === background) return cached.style;
    const font = run.font.ascii || run.font.hAnsi || 'Times New Roman';
    const full = run.size || 10;
    const raised = run.va === 'superscript' || run.va === 'subscript';
    const size = raised ? full * 0.65 : full;
    const m = fonts.metrics(font, !!run.b, !!run.i);
    const behind = run.hl || run.shd || background;
    const style = {
      font, b: !!run.b, i: !!run.i, size,
      color: !run.color || run.color === 'auto' ? (dark(behind) ? '#FFFFFF' : '#000000') : run.color,
      u: run.u || '', uColor: run.uColor, strike: run.strike || run.dstrike ? (run.dstrike ? 2 : 1) : 0,
      back: run.hl || run.shd || '',
      rise: (run.va === 'superscript' ? full * 0.34 : run.va === 'subscript' ? -full * 0.14 : 0) + (run.pos || 0),
      cs: run.cs || 0, scale: run.scale || 1, caps: !!run.caps, smallCaps: !!run.smallCaps,
      asc: m.asc * full, desc: m.desc * full, gap: m.gap * full,
    };
    styleCache.set(run, { background, style });
    return style;
  }

  function textTokens(text, run, link, ctx, out, extra = {}) {
    const st = styleOf(run, ctx.background);
    const push = (s, style, opts) => {
      const pieces = fonts.shape(s, style.font, style.b, style.i, style.size, style.cs, style.scale);
      if (pieces.length || opts.space) out.push({ k: 'text', s, pieces, w: pieces.reduce((n, p) => n + p.w, 0), st: style, link, ...opts, ...extra });
    };
    // small capitals: lowercase letters become capitals at 80% size
    const chunks = st.smallCaps && !st.caps ? text.match(/[\p{Ll}]+|[^\p{Ll}]+/gu) || [] : [st.caps ? text.toUpperCase() : text];
    for (const chunk of chunks) {
      const small = st.smallCaps && !st.caps && /^\p{Ll}/u.test(chunk);
      const style = small ? { ...st, size: st.size * 0.8 } : st;
      for (const word of (small ? chunk.toUpperCase() : chunk).match(/[  - 　]+|[^  - 　]+/g) || []) {
        if (/^[  - 　]/.test(word)) { push(word, style, { space: true }); continue; }
        // a line may break after a hyphen or dash, at a soft hyphen, and between Chinese, Japanese and Korean characters
        for (const part of word.split(/(?<=[^\s\d-]-)(?=[\p{L}\p{N}])|(?<=[–—​])|(?<=­)/u)) {
          if (![...part].some((c) => isWide(c.codePointAt(0)))) { push(part, style, { brk: /[-–—​­]$/.test(part), soft: part.endsWith('­') }); continue; }
          const chars = [...part];
          let buf = '';
          chars.forEach((ch, i) => {
            buf += ch;
            const next = chars[i + 1];
            const breakable = next && (isWide(ch.codePointAt(0)) || isWide(next.codePointAt(0))) && !NO_START.test(next) && !NO_END.test(ch);
            if (breakable || !next) { push(buf, style, { brk: !!breakable || (!next && isWide(ch.codePointAt(0))) }); buf = ''; }
          });
        }
      }
    }
  }

  function tokenize(p, ctx) {
    const out = [];
    for (const it of p.items) {
      switch (it.t) {
        case 'text': textTokens(it.s, it.run, it.link, ctx, out); break;
        case 'field': textTokens(fieldText(it, ctx), it.run, it.link, ctx, out); break;
        case 'note': {
          const key = `${it.kind}:${it.id}`;
          textTokens(noteNumbers.get(key) || '*', it.run.va ? it.run : { ...it.run, va: 'superscript' }, it.link, ctx, out, it.kind === 'foot' ? { note: it.id } : {});
          break;
        }
        case 'noteNumber': textTokens(ctx.noteNumber || '', it.run.va ? it.run : { ...it.run, va: 'superscript' }, null, ctx, out); break;
        case 'tab': out.push({ k: 'tab', st: styleOf(it.run, ctx.background), to: it.to }); break;
        case 'br': out.push({ k: 'br', kind: it.kind, st: styleOf(it.run, ctx.background) }); break;
        case 'object': out.push({ k: 'object', w: it.w, h: it.h, parts: it.parts, st: styleOf(it.run, ctx.background), link: it.link }); break;
        case 'rule': out.push({ k: 'rule', h: it.h, color: it.color, st: styleOf(it.run, ctx.background) }); break;
        case 'mark': out.push({ k: 'mark', name: it.name }); break;
        default: // floats are placed separately
      }
    }
    return out;
  }

  function fieldText(f, ctx) {
    if (f.dynamic === 'PAGE') return formatNumber(ctx.pageNumber || 1, f.format || ctx.pageFormat);
    result.usesTotals = true;
    if (!totals) return f.shown || '1';
    if (f.dynamic === 'NUMPAGES') return formatNumber(totals.pages.length, f.format);
    if (f.dynamic === 'SECTIONPAGES') return formatNumber(totals.sectionPages[ctx.section] || 1, f.format);
    return totals.bookmarks.get(f.target)?.label ?? (f.shown || '');
  }

  // ---------------------------------------------------------------- tokens → lines
  /**
   * Break a paragraph into lines for a column `width` wide. `band(y, h)` may narrow a line that runs beside a
   * picture: it returns { x, w, skip } for a line starting y points into the paragraph.
   */
  function breakLines(p, tokens, width, ctx, band) {
    const { para } = p;
    const ind = para.ind || {};
    const left = ind.left || 0;
    const right = ind.right || 0;
    const first = ind.first || 0;
    const lines = [];
    const mark = styleOf(p.mark, ctx.background);
    let i = 0;
    let y = 0;
    let finished = false;
    while (!finished) {
      const opening = lines.length === 0;
      const line = { items: [], x: 0, notes: [], marks: [], after: null, skip: 0 };
      const guess = mark.asc + mark.desc + mark.gap;
      const b = band ? band(y, guess) : { x: 0, w: width, skip: 0 };
      line.skip = b.skip;
      const start = b.x + left + (opening ? first : 0);
      let max = b.x + b.w - right;
      let x = start;
      let content = false;

      const nextStop = (from) => {
        const at = from - b.x;
        const custom = (para.tabs || []).filter((t) => t.type !== 'bar' && t.at > at + EPS);
        const hang = at < left - EPS ? { at: left, type: 'left' } : null;
        const c = custom[0];
        if (c && (!hang || c.at <= hang.at)) return c;
        if (hang) return hang;
        return { at: (Math.floor((at + EPS) / settings.defaultTab) + 1) * settings.defaultTab, type: 'left', auto: true };
      };

      if (opening && p.list) {
        const toks = [];
        textTokens(p.list.label, p.list.run, null, ctx, toks);
        const w = toks.reduce((n, t) => n + t.w, 0);
        let lx = start - (p.list.align === 'right' ? w : p.list.align === 'center' ? w / 2 : 0);
        for (const t of toks) { line.items.push({ tok: t, x: lx, w: t.w, label: true }); lx += t.w; }
        x = Math.max(start, lx);
        if (p.list.suffix === 'tab') x = b.x + nextStop(x).at;
        else if (p.list.suffix === 'space') x += fonts.shape(' ', styleOf(p.list.run).font, false, false, styleOf(p.list.run).size).reduce((n, s) => n + s.w, 0);
      }

      for (;;) {
        const t = tokens[i];
        if (!t) { finished = true; break; }
        if (t.k === 'mark') { line.marks.push(t.name); i++; continue; }
        if (t.k === 'br') {
          i++;
          line.breakStyle = t.st;
          if (t.kind !== 'line') {
            line.after = t.kind;
            if (!tokens.slice(i).some((n) => n.k !== 'mark' && !n.space)) finished = true; // nothing but the paragraph mark follows
          }
          line.ended = true;
          break;
        }
        if (t.k === 'rule') { line.items.push({ tok: t, x, w: Math.max(0, max - x) }); x = max; content = true; i++; continue; }
        if (t.k === 'tab') {
          let stop;
          if (t.to) stop = { at: t.to === 'center' ? (b.w - right) / 2 : t.to === 'right' ? b.w - right : 0, type: t.to };
          else stop = nextStop(x);
          if (stop.auto && b.x + stop.at > max + EPS && content) break; // no room for another tab: wrap
          if (!stop.auto) max = Math.max(max, b.x + stop.at); // a tab stop past the margin takes the text with it
          let w = b.x + stop.at - x;
          if (stop.type === 'right' || stop.type === 'center' || stop.type === 'decimal') {
            let after = 0;
            let trailing = 0;
            for (let j = i + 1; tokens[j] && !['tab', 'br'].includes(tokens[j].k); j++) {
              const n = tokens[j];
              if (n.k === 'mark') continue;
              if (stop.type === 'decimal' && n.k === 'text') {
                const dot = n.s.search(/[.,]\d*$/);
                if (dot >= 0) { after += (n.w * dot) / n.s.length; trailing = 0; break; }
              }
              after += n.w || 0;
              trailing = n.space ? trailing + n.w : 0;
            }
            after -= trailing;
            w = Math.max(0, w - (stop.type === 'center' ? after / 2 : after));
          }
          line.items.push({ tok: t, x, w: Math.max(0, w), leader: stop.leader });
          x += Math.max(0, w);
          content = true;
          line.lastTab = line.items.length;
          i++;
          continue;
        }
        if (t.space) { line.items.push({ tok: t, x, w: t.w }); x += t.w; i++; continue; }
        // everything up to the next place a line may break stays together
        let j = i;
        let w = 0;
        while (tokens[j]) {
          const n = tokens[j];
          if (n.k === 'mark') { j++; continue; }
          if (n.space || n.k === 'tab' || n.k === 'br' || n.k === 'rule') break;
          if (n.k === 'object' && j > i) break;
          w += n.w;
          j++;
          if (n.brk || n.k === 'object') break;
        }
        if (x + w > max + EPS) {
          if (content) break;
          if (tokens[i].k === 'text' && w > max - x + EPS) {
            // one word wider than the line: cut it where it stops fitting
            const word = tokens[i];
            const chars = [...word.s];
            if (chars.length > 1) {
              let n = 1;
              const widthOf = (c) => fonts.shape(chars.slice(0, c).join(''), word.st.font, word.st.b, word.st.i, word.st.size, word.st.cs, word.st.scale).reduce((s, q) => s + q.w, 0);
              if (word.w > max - x) while (n < chars.length - 1 && x + widthOf(n + 1) <= max) n++;
              else n = chars.length;
              if (n < chars.length) {
                const make = (s) => { const pieces = fonts.shape(s, word.st.font, word.st.b, word.st.i, word.st.size, word.st.cs, word.st.scale); return { ...word, s, pieces, w: pieces.reduce((a, q) => a + q.w, 0) }; };
                tokens.splice(i, 1, { ...make(chars.slice(0, n).join('')), brk: true, note: undefined }, make(chars.slice(n).join('')));
                j = i + 1;
              } else j = i + 1;
            }
          }
        }
        for (; i < j; i++) {
          const n = tokens[i];
          if (n.k === 'mark') { line.marks.push(n.name); continue; }
          line.items.push({ tok: n, x, w: n.w });
          if (n.note) line.notes.push(n.note);
          x += n.w;
          content = true;
        }
      }
      // a word that broke at a soft hyphen shows the hyphen
      const tail = line.items[line.items.length - 1];
      if (tail?.tok.soft && !finished) {
        const pieces = fonts.shape(`${tail.tok.s}-`, tail.tok.st.font, tail.tok.st.b, tail.tok.st.i, tail.tok.st.size, tail.tok.st.cs, tail.tok.st.scale);
        tail.tok = { ...tail.tok, pieces, w: pieces.reduce((n, q) => n + q.w, 0) };
        tail.w = tail.tok.w;
      }
      line.last = finished || line.ended;
      align(line, p, start, b.x + b.w - right);
      measure(line, para, mark);
      lines.push(line);
      y += line.skip + line.h;
      if (finished) break;
      while (tokens[i]?.space) i++; // spaces at a line break aren't drawn on the next line
      if (!tokens.slice(i).some((n) => n.k !== 'mark') && !line.ended) { tokens.slice(i).forEach((n) => line.marks.push(n.name)); break; }
      if (lines.length > 20000) break;
    }
    return lines;
  }

  /** Move a finished line to the right, center it, or spread its words. */
  function align(line, p, start, max) {
    let jc = p.para.jc || 'left';
    const rtl = !!p.para.bidi;
    if (rtl) jc = { left: 'right', right: 'left' }[jc] || jc;
    let end = line.items.length;
    while (end && line.items[end - 1].tok.space) end--;
    const shown = line.items.slice(0, end);
    if (rtl || shown.some((it) => it.tok.k === 'text' && isRtl(it.tok.s))) reorder(shown, rtl);
    line.items = shown;
    if (!end) return;
    const right = Math.max(...shown.map((it) => it.x + it.w));
    const extra = max - right;
    if (extra <= EPS) return;
    if (jc === 'center' || jc === 'right') {
      const dx = jc === 'center' ? extra / 2 : extra;
      for (const it of shown) it.x += dx;
    } else if (jc === 'justify' && !line.last) {
      const from = line.lastTab || 0;
      const gaps = shown.slice(from).filter((it) => it.tok.space && !it.label).length;
      if (!gaps) return;
      let dx = 0;
      shown.forEach((it, n) => {
        it.x += dx;
        if (n >= from && it.tok.space && !it.label) { it.w += extra / gaps; dx += extra / gaps; it.stretched = true; }
      });
    }
  }

  /** Put right-to-left words in visual order. Letters inside a word are ordered by the browser when drawn. */
  function reorder(items, baseRtl) {
    const origin = Math.min(...items.map((it) => it.x));
    const groups = [];
    for (const it of items) {
      const rtl = it.tok.k === 'text' && isRtl(it.tok.s);
      const neutral = it.tok.space;
      const g = groups[groups.length - 1];
      if (g && (neutral || g.rtl === rtl)) g.items.push(it);
      else groups.push({ rtl, items: [it] });
    }
    for (const g of groups) {
      const tail = [];
      while (g.items.length > 1 && g.items[g.items.length - 1].tok.space) tail.unshift(g.items.pop());
      if (g.rtl) g.items.reverse();
      if (baseRtl) g.items.unshift(...tail); else g.items.push(...tail);
    }
    if (baseRtl) groups.reverse();
    let x = origin;
    for (const g of groups) for (const it of g.items) { it.x = x; x += it.w; }
    items.sort((a, b) => a.x - b.x);
  }

  function measure(line, para, mark) {
    let asc = 0; let desc = 0; let gap = 0; let object = 0;
    for (const it of line.items) {
      const { tok } = it;
      if (tok.k === 'object') { object = Math.max(object, tok.h); continue; }
      if (!tok.st) continue;
      asc = Math.max(asc, tok.st.asc);
      desc = Math.max(desc, tok.st.desc);
      gap = Math.max(gap, tok.st.gap);
    }
    if (!asc) { const s = line.breakStyle || mark; ({ asc, desc, gap } = s); }
    const sp = para.sp || {};
    const text = asc + desc + gap;
    const natural = Math.max(text, object ? object + desc : 0);
    line.asc = asc;
    line.desc = desc;
    let base = Math.max(asc + gap, object);
    let h = natural;
    if (sp.rule === 'exact') { h = sp.line; base = h * 0.8; } else if (sp.rule === 'atLeast') { h = Math.max(natural, sp.line); base += h - natural; } else if (sp.line) {
      const grow = (sp.line - 1) * text;
      h = natural + grow;
      base += grow; // like Word, extra spacing goes above the text
    }
    line.h = h;
    line.base = base;
  }

  // ---------------------------------------------------------------- lines → things to draw
  function drawLine(line, ctx) {
    const back = [];
    const ops = [];
    const base = line.base;
    for (const it of line.items) {
      const { tok } = it;
      const { st } = tok;
      if (tok.k === 'object') { ops.push(...drawParts(tok.parts, it.x, base - tok.h, ctx)); if (tok.link) ops.push({ k: 'link', x: it.x, y: base - tok.h, w: tok.w, h: tok.h, ...tok.link }); continue; }
      if (tok.k === 'rule') { ops.push({ k: 'rect', x: it.x, y: base - tok.h - 2, w: it.w, h: tok.h, fill: tok.color }); continue; }
      if (tok.k === 'tab') {
        if (it.leader && it.leader !== 'none' && it.w > 4) {
          const ch = { dot: '.', hyphen: '-', underscore: '_', middleDot: '·', heavy: '_' }[it.leader] || '.';
          const one = fonts.shape(ch, st.font, false, false, st.size)[0];
          const n = Math.floor((it.w - 2) / one.w);
          // dots line up from page edge to page edge, like Word's
          if (n > 0) ops.push({ k: 'text', x: it.x + it.w - n * one.w - 1, y: base, s: ch.repeat(n), face: one.face, size: st.size, color: st.color, stretch: one.stretch, cs: 0, w: n * one.w });
        }
        if (st.u) underline(ops, it, st, base);
        continue;
      }
      if (st.back) back.push({ k: 'rect', x: it.x, y: base - line.asc, w: it.w, h: line.asc + line.desc, fill: st.back });
      let x = it.x;
      for (const piece of tok.pieces) {
        const y = base - st.rise;
        if (piece.face) {
          const last = ops[ops.length - 1];
          if (last?.k === 'text' && last.face === piece.face && last.st === st && Math.abs(last.x + last.w - x) < 0.02 && last.y === y && !last.closed) { last.s += piece.s; last.w += piece.w; } else ops.push({ k: 'text', x, y, s: piece.s, face: piece.face, size: st.size, color: st.color, cs: st.cs, stretch: piece.stretch, w: piece.w, st, bold: st.b && !/Bold/.test(piece.face.key), slant: st.i && !/Italic/.test(piece.face.key) });
        } else if (/\S/.test(piece.s)) ops.push({ k: 'script', x, y, s: piece.s, size: st.size, color: st.color, b: st.b, i: st.i, font: st.font, w: piece.w });
        x += piece.w;
      }
      if (it.stretched) { const last = ops[ops.length - 1]; if (last?.k === 'text') last.closed = true; }
      if (st.u && !(st.u === 'words' && tok.space)) underline(ops, it, st, base);
      if (st.strike) for (let n = 0; n < st.strike; n++) ops.push({ k: 'line', x: it.x, y: base - st.rise - st.size * (0.27 - n * 0.1), x2: it.x + it.w, y2: base - st.rise - st.size * (0.27 - n * 0.1), width: Math.max(0.4, st.size * 0.05), color: st.color });
      if (tok.link) {
        const last = ops.findLast((o) => o.k === 'link');
        if (last && last.url === tok.link.url && last.anchor === tok.link.anchor && Math.abs(last.x + last.w - it.x) < 1) last.w = it.x + it.w - last.x;
        else ops.push({ k: 'link', x: it.x, y: base - line.asc, w: it.w, h: line.asc + line.desc, ...tok.link });
      }
    }
    return [...back, ...ops];
  }

  function underline(ops, it, st, base) {
    const width = Math.max(0.4, st.size * (/thick|heavy/i.test(st.u) ? 0.1 : 0.05));
    const color = st.uColor || st.color;
    const y = base - Math.min(0, st.rise) + st.size * 0.12;
    const dash = /dot/i.test(st.u) ? [width, width * 1.5] : /dash/i.test(st.u) ? [width * 4, width * 3] : null;
    const add = (at) => {
      const last = ops.findLast((o) => o.k === 'line');
      if (last && last.y === at && last.color === color && last.width === width && Math.abs(last.x2 - it.x) < 0.05) last.x2 = it.x + it.w;
      else ops.push({ k: 'line', x: it.x, y: at, x2: it.x + it.w, y2: at, width, color, dash });
    };
    add(y);
    if (/double/i.test(st.u)) add(y + width * 2.2);
  }

  function drawParts(parts, x, y, ctx) {
    const ops = [];
    for (const p of parts) {
      const at = { x: x + p.x, y: y + p.y, w: p.w, h: p.h };
      if (p.kind === 'image') ops.push({ k: 'image', ...at, path: p.path, crop: p.crop, rotate: p.rotate, line: p.line });
      else if (p.kind === 'missing') ops.push({ k: 'shape', shape: 'rect', ...at, fill: '#F3F4F6', line: { color: '#9AA3AD', width: 0.75, dash: true } }, ...labelOps(p.label, at));
      else if (p.kind === 'watermark') ops.push({ k: 'watermark', ...at, s: p.text, rotate: p.rotate, color: p.color });
      else {
        ops.push({ k: 'shape', shape: p.shape, ...at, fill: p.fill, line: p.line, rotate: p.rotate, flipV: p.flipV, flipH: p.flipH });
        if (p.blocks) {
          const inner = stack(p.blocks, Math.max(10, p.w - p.inset.left - p.inset.right), { ...ctx, background: p.fill || ctx.background });
          const spare = p.h - p.inset.top - p.inset.bottom - inner.h;
          const dy = p.anchor === 'ctr' ? Math.max(0, spare / 2) : p.anchor === 'b' ? Math.max(0, spare) : 0;
          ops.push(...shift(inner.ops, at.x + p.inset.left, at.y + p.inset.top + dy));
        }
      }
    }
    return ops;
  }

  function labelOps(text, at) {
    const pieces = fonts.shape(text, 'Arial', false, false, 8);
    const w = pieces.reduce((n, p) => n + p.w, 0);
    return w < at.w ? [{ k: 'text', x: at.x + (at.w - w) / 2, y: at.y + at.h / 2 + 3, s: text, face: pieces[0].face, size: 8, color: '#6B7885', cs: 0, stretch: 1, w }] : [];
  }

  // ---------------------------------------------------------------- paragraphs
  const paragraphs = new WeakMap(); // block → Map(width → result)
  /** Returns { frags, h } — one fragment per line, each { h, ops, notes, after, marks }. */
  function layoutParagraph(p, width, ctx, { joinTop = false, joinBottom = false, band = null } = {}) {
    const moving = p.items.some((it) => it.t === 'field' || it.t === 'noteNumber');
    const key = `${width.toFixed(2)}|${joinTop}|${joinBottom}|${ctx.background || ''}`;
    if (!band && !moving) {
      const hit = paragraphs.get(p)?.get(key);
      if (hit) return hit;
    }
    const background = p.para.shd || ctx.background;
    const inner = background === ctx.background ? ctx : { ...ctx, background };
    const lines = breakLines(p, tokenize(p, inner), width, inner, band);
    const bdr = p.para.bdr || {};
    const ind = p.para.ind || {};
    const x0 = Math.min(ind.left || 0, (ind.left || 0) + (ind.first || 0)) - (bdr.left ? bdr.left.space + bdr.left.width / 2 : 0);
    const x1 = width - (ind.right || 0) + (bdr.right ? bdr.right.space + bdr.right.width / 2 : 0);
    const frags = lines.map((line, n) => {
      const isFirst = n === 0;
      const isLast = n === lines.length - 1;
      const top = joinTop ? (isFirst ? bdr.between : null) : isFirst ? bdr.top : null;
      const bottom = isLast && !joinBottom ? bdr.bottom : null;
      const padTop = line.skip + (top ? top.space + top.width : 0);
      const padBottom = bottom ? bottom.space + bottom.width : 0;
      const h = padTop + line.h + padBottom;
      const ops = [];
      if (p.para.shd) ops.push({ k: 'rect', x: x0, y: line.skip, w: x1 - x0, h: h - line.skip, fill: p.para.shd });
      ops.push(...shift(drawLine(line, inner), 0, padTop));
      const edge = (b, ax, ay, bx, by) => b && ops.push({ k: 'line', x: ax, y: ay, x2: bx, y2: by, width: b.width, color: b.color, dash: dashOf(b), double: b.style === 'double' });
      edge(top, x0, line.skip + (top?.width || 0) / 2, x1, line.skip + (top?.width || 0) / 2);
      edge(bottom, x0, h - (bottom?.width || 0) / 2, x1, h - (bottom?.width || 0) / 2);
      edge(bdr.left, x0, line.skip, x0, h);
      edge(bdr.right, x1, line.skip, x1, h);
      return { h, ops, notes: line.notes, after: line.after, marks: line.marks, block: isFirst ? p : null };
    });
    const out = { frags, h: frags.reduce((n, f) => n + f.h, 0) };
    if (!band && !moving) {
      if (!paragraphs.has(p)) paragraphs.set(p, new Map());
      paragraphs.get(p).set(key, out);
    }
    return out;
  }
  const dashOf = (b) => (/dot/i.test(b.style) ? [b.width, b.width * 2] : /dash/i.test(b.style) ? [b.width * 4, b.width * 3] : null);

  /** Space between two blocks (the larger of after and before), minus what "don't add space between paragraphs of the same style" drops. */
  function gapBetween(prev, next) {
    const same = prev?.type === 'p' && next?.type === 'p' && prev.styleId === next.styleId;
    const after = prev?.type === 'p' ? (same && prev.para.contextual ? 0 : prev.para.sp?.after || 0) : 0;
    const before = next?.type === 'p' ? (same && next.para.contextual ? 0 : next.para.sp?.before || 0) : 0;
    return { after, before: settings.addSpacing ? before : Math.max(0, before - after), own: before };
  }

  // ---------------------------------------------------------------- stacks: cells, headers, notes, text boxes
  /** Lay blocks out one below the other. Returns { frags, ops, h, notes }. */
  function stack(blocks, width, ctx) {
    const frags = [];
    blocks.forEach((b, n) => {
      const prev = blocks[n - 1];
      const next = blocks[n + 1];
      if (b.type === 'tbl') {
        const { after } = gapBetween(prev, b);
        if (after) frags.push({ h: after, ops: [], space: true });
        const t = layoutTable(b, width, ctx);
        t.rows.forEach((row, r) => frags.push({ h: row.h, ops: paintWhole(t, r), notes: row.notes }));
        return;
      }
      if (b.type !== 'p') return;
      // Word always ends a cell with a paragraph; after a nested table an empty one takes no visible room
      if (!next && prev?.type === 'tbl' && !b.items.length) { frags.push({ h: 1, ops: [], space: true }); return; }
      const { after, before } = gapBetween(prev, b);
      if (after + before > 0) frags.push({ h: after + before, ops: [], space: true });
      const lay = layoutParagraph(b, width, ctx, { joinTop: sameBox(prev, b), joinBottom: sameBox(b, next) });
      for (const f of b.items.filter((it) => it.t === 'float')) frags.push({ h: 0, ops: [], float: f, anchorWidth: width });
      frags.push(...lay.frags);
      if (!next && b.para.sp?.after) frags.push({ h: b.para.sp.after, ops: [], space: true, tail: true });
    });
    let y = 0;
    const ops = [];
    const notes = [];
    for (const f of frags) {
      if (f.float) {
        const at = floatPosition(f.float, { colX: 0, colW: f.anchorWidth, y }, ctx, true);
        f.ops = drawParts(f.float.parts, at.x, at.y - y, ctx);
        f.y = y;
      }
      ops.push(...shift(f.ops, 0, y));
      if (f.notes) notes.push(...f.notes);
      y += f.h;
    }
    return { frags, ops, h: y, notes };
  }

  // ---------------------------------------------------------------- tables
  function layoutTable(t, width, ctx) {
    const n = Math.max(t.grid.length, ...t.rows.map((r) => r.cells.reduce((m, c) => Math.max(m, c.col + c.span), 0)));
    const widths = columnWidths(t, n, width, ctx);
    const edges = [0];
    widths.forEach((w) => edges.push(edges[edges.length - 1] + w));
    const total = edges[n];
    // up to Word 2010 mode, the table's text lines up with the paragraph text, so the cell sticks out by its margin
    const outdent = settings.compat < 15 ? t.margins.left : 0;
    const x = t.jc === 'center' ? (width - total) / 2 : t.jc === 'right' ? width - total : t.indent - outdent;
    const rows = t.rows.map((r, ri) => {
      const cells = r.cells.map((c) => {
        const left = edges[c.col];
        const w = edges[Math.min(n, c.col + c.span)] - left;
        const m = c.margins;
        const innerWidth = Math.max(4, w - m.left - m.right);
        const content = c.vMerge === 'continue' ? { frags: [], h: 0, notes: [] } : stack(c.blocks, c.turned ? 2000 : innerWidth, { ...ctx, background: c.shd || ctx.background });
        return { ...c, x: left, w, frags: c.turned ? [turnedFrag(c, content)] : content.frags, contentH: c.turned ? turnedLength(content) : content.h, notes: content.notes };
      });
      const pad = Math.max(0, ...cells.map((c) => edgeWidth(t, r, c, ri))); // text starts below the row's top border
      let h = r.height;
      if (!r.exact) for (const c of cells) if (!c.vMerge) h = Math.max(h, c.contentH + c.margins.top + c.margins.bottom + pad);
      return { ...r, cells, h, pad, notes: cells.flatMap((c) => c.notes) };
    });
    // a cell merged downwards makes its last row taller if its content needs the room
    rows.forEach((r, ri) => {
      for (const c of r.cells) {
        if (c.vMerge !== 'start') continue;
        let end = ri;
        while (rows[end + 1]?.cells.some((d) => d.col === c.col && d.vMerge === 'continue')) end++;
        c.lastRow = end;
        const have = rows.slice(ri, end + 1).reduce((s, q) => s + q.h, 0);
        const need = c.contentH + c.margins.top + c.margins.bottom + r.pad;
        if (need > have && !rows[end].exact) rows[end].h += need - have;
      }
    });
    return { table: t, x, total, rows, edges };
  }
  const edgeWidth = (t, r, c, ri) => (borderOf(t, r, c, ri, 'top')?.width || 0);

  // vertical text is measured on one long line, then turned
  const turnedLength = (content) => Math.max(0, ...content.ops.filter((o) => o.k === 'text').map((o) => o.x + o.w));
  const turnedFrag = (c, content) => ({ h: turnedLength(content), ops: [{ k: 'turned', x: 0, y: 0, dir: c.turned, length: turnedLength(content), across: content.h, width: 0, ops: content.ops }] });

  function borderOf(t, row, cell, ri, side) {
    const own = cell.borders[side];
    if (own !== undefined) return own;
    const outer = side === 'top' ? ri === 0 : side === 'bottom' ? (cell.lastRow ?? ri) >= t.rows.length - 1 : side === 'left' ? cell.col === 0 : cell === row.cells[row.cells.length - 1] || cell.col + cell.span >= Math.max(...t.rows.map((r) => r.cells.reduce((m, c) => Math.max(m, c.col + c.span), 0)));
    return t.borders[outer ? side : side === 'top' || side === 'bottom' ? 'insideH' : 'insideV'];
  }

  function columnWidths(t, n, avail, ctx) {
    const preferred = new Array(n).fill(0);
    for (const r of t.rows) for (const c of r.cells) if (c.span === 1 && c.width) preferred[c.col] = Math.max(preferred[c.col], c.width.pt ?? c.width.pct * avail);
    const target = t.width ? t.width.pt ?? t.width.pct * avail : null;
    const sum = (a) => a.reduce((x, y) => x + y, 0);
    let widths = null;
    if (preferred.every((w) => w > 0)) widths = preferred;
    else if (t.grid.length === n && sum(t.grid) > 0) widths = t.grid.map((w, i) => preferred[i] || w || 1);
    const flexible = !t.fixed;
    const limits = flexible || !widths ? contentWidths(t, n, ctx) : null;
    if (!widths) {
      const room = target ?? avail;
      const most = sum(limits.max);
      if (most <= room && target === null) widths = limits.max.slice();
      else { const spare = Math.max(0, room - sum(limits.min)); const want = sum(limits.max.map((w, i) => w - limits.min[i])) || 1; widths = limits.min.map((w, i) => w + (spare * (limits.max[i] - w)) / want); }
    } else widths = widths.slice();
    const now = sum(widths);
    if (target && Math.abs(now - target) > 1 && (t.width.pct || flexible)) widths = widths.map((w) => (w * target) / now);
    else if (!target && flexible && now > avail + t.margins.left + t.margins.right + 1) widths = widths.map((w) => (w * avail) / now);
    if (flexible) {
      // a column is never narrower than its longest word, as long as the others can give way
      const short = limits.min.map((m, i) => Math.max(0, m - widths[i]));
      const need = sum(short);
      const slack = widths.map((w, i) => Math.max(0, w - limits.min[i]));
      const give = Math.min(need, sum(slack));
      if (need > 0.5 && give > 0) widths = widths.map((w, i) => (short[i] ? w + (short[i] * give) / need : w - (slack[i] * give) / sum(slack)));
    }
    return widths;
  }

  function contentWidths(t, n, ctx) {
    const min = new Array(n).fill(0);
    const max = new Array(n).fill(0);
    for (const r of t.rows) {
      for (const c of r.cells) {
        if (c.span !== 1) continue;
        const pad = c.margins.left + c.margins.right;
        for (const b of c.blocks) {
          if (b.type !== 'p') continue;
          const side = (b.para.ind?.left || 0) + (b.para.ind?.right || 0);
          let word = 0; let line = 0;
          if (b.list) line += 18;
          for (const tok of c.turned ? [] : tokenize(b, ctx)) {
            if (tok.k === 'br') { max[c.col] = Math.max(max[c.col], line + side + pad); line = 0; word = 0; continue; }
            if (tok.space || tok.k === 'tab') { word = 0; line += tok.w || 18; continue; }
            word += tok.w || 0;
            line += tok.w || 0;
            min[c.col] = Math.max(min[c.col], word + side + pad + 0.5);
            if (tok.brk) word = 0;
          }
          max[c.col] = Math.max(max[c.col], line + side + pad + 0.5);
        }
      }
    }
    return { min: min.map((w) => Math.max(w, 8)), max: max.map((w, i) => Math.max(w, min[i], 12)) };
  }

  /** Draw one cell into the box (x, y, w, h) with the fragments given. Returns { fill, body, rules }. */
  function paintCell(t, row, ri, c, x, y, h, frags) {
    const fill = c.shd ? [{ k: 'rect', x, y, w: c.w, h, fill: c.shd }] : [];
    const body = [];
    const contentH = frags.reduce((s, f) => s + f.h, 0) - (frags[frags.length - 1]?.tail ? frags[frags.length - 1].h : 0);
    const spare = h - row.pad - c.margins.top - c.margins.bottom - contentH;
    let cy = y + row.pad + c.margins.top + (c.turned ? 0 : c.vAlign === 'center' ? Math.max(0, spare / 2) : c.vAlign === 'bottom' ? Math.max(0, spare) : 0);
    for (const f of frags) {
      if (c.turned) f.ops.forEach((o) => { if (o.k === 'turned') Object.assign(o, { width: c.w - c.margins.left - c.margins.right, room: h - row.pad - c.margins.top - c.margins.bottom }); });
      body.push(...shift(f.ops, x + c.margins.left, cy));
      cy += f.h;
    }
    const rules = [];
    const edge = (side, x1, y1, x2, y2) => {
      const b = borderOf(t.table, row, c, ri, side);
      if (b) rules.push({ k: 'line', x: x1, y: y1, x2, y2, width: b.width, color: b.color, dash: dashOf(b), double: b.style === 'double', square: true });
    };
    edge('top', x, y, x + c.w, y);
    edge('bottom', x, y + h, x + c.w, y + h);
    edge('left', x, y, x, y + h);
    edge('right', x + c.w, y, x + c.w, y + h);
    return { fill, body, rules };
  }

  /** A row of a nested table, drawn whole. */
  function paintWhole(t, ri) {
    const row = t.rows[ri];
    const layers = { fill: [], body: [], rules: [] };
    for (const c of row.cells) {
      if (c.vMerge === 'continue') continue;
      const h = c.vMerge === 'start' ? t.rows.slice(ri, c.lastRow + 1).reduce((s, r) => s + r.h, 0) : row.h;
      const p = paintCell(t, row, ri, c, t.x + c.x, 0, h, c.frags);
      for (const k of Object.keys(layers)) layers[k].push(...p[k]);
    }
    return [...layers.fill, ...layers.body, ...layers.rules];
  }

  // ---------------------------------------------------------------- pages
  let page = null;
  let section = null;
  let sectionIndex = 0;
  let cols = [];
  let col = 0;
  let y = 0;
  let columnTop = 0;
  let atTop = true; // nothing placed in this column yet
  let natural = false; // …because the last column filled up, not because of a break
  let lowest = 0; // the deepest any column reached in this section on this page
  let number = 0;
  let turnDue = false; // a page break waiting for something to put after it
  let limit = Infinity; // a lower floor while balancing columns…
  let limitPage = 0; // …on this page (a count, not an index)

  const context = (extra = {}) => ({ pageNumber: page?.number || 1, pageFormat: section?.pageFormat, section: sectionIndex, page, ...extra });

  function newPage(firstOfSection = false) {
    number = firstOfSection && section.pageStart !== null ? section.pageStart : number + 1;
    const m = section.margin;
    page = { width: section.width, height: section.height, number, label: formatNumber(number, section.pageFormat), section: sectionIndex, head: [], under: [], main: [], rules: [], over: [], notes: [], noteH: 0, walls: [], top: Math.abs(m.top), bottom: section.height - Math.abs(m.bottom) };
    result.pages.push(page);
    result.sectionPages[sectionIndex] = (result.sectionPages[sectionIndex] || 0) + 1;
    const which = firstOfSection && section.titlePage ? 'first' : settings.evenOdd && number % 2 === 0 ? 'even' : 'default';
    const width = section.width - m.left - m.right;
    for (const [list, isHead] of [[section.headers, true], [section.footers, false]]) {
      const blocks = list[which];
      if (!blocks?.length) continue;
      const s = stack(blocks, width, { ...context(), inHeader: true });
      const at = isHead ? m.header : section.height - m.footer - s.h;
      page.head.push(...shift(s.ops, m.left, at));
      if (isHead && m.top >= 0) page.top = Math.max(page.top, at + s.h);
      if (!isHead && m.bottom >= 0) page.bottom = Math.min(page.bottom, at);
    }
    if (page.bottom - page.top < 36) page.bottom = Math.min(section.height, page.top + 36);
    if (section.border) {
      const b = section.border;
      const r = { l: b.left?.space ?? 24, t: b.top?.space ?? 24, r: section.width - (b.right?.space ?? 24), b: section.height - (b.bottom?.space ?? 24) };
      for (const [side, p] of [['top', [r.l, r.t, r.r, r.t]], ['bottom', [r.l, r.b, r.r, r.b]], ['left', [r.l, r.t, r.l, r.b]], ['right', [r.r, r.t, r.r, r.b]]]) if (b[side]) page.head.push({ k: 'line', x: p[0], y: p[1], x2: p[2], y2: p[3], width: b[side].width, color: b[side].color, dash: dashOf(b[side]), double: b[side].style === 'double' });
    }
    startColumns(page.top);
  }

  function startColumns(top) {
    turnDue = false;
    const m = section.margin;
    const width = section.width - m.left - m.right;
    const { count, space, list } = section.cols;
    cols = [];
    if (list?.length) { let x = m.left; for (const c of list) { cols.push({ x, w: c.w }); x += c.w + c.space; } } else {
      const w = (width - space * (count - 1)) / count;
      for (let i = 0; i < count; i++) cols.push({ x: m.left + i * (w + space), w });
    }
    col = 0;
    y = top;
    columnTop = top;
    lowest = top;
    atTop = true;
    natural = false;
  }

  function advance(wasNatural) {
    lowest = Math.max(lowest, y);
    if (col + 1 < cols.length) { col++; y = columnTop; atTop = true; natural = wasNatural; } else { columnLines(); newPage(); natural = wasNatural; }
  }
  function columnLines() {
    if (!section.cols.line) return;
    for (let i = 1; i < cols.length; i++) {
      const x = (cols[i - 1].x + cols[i - 1].w + cols[i].x) / 2;
      page.rules.push({ k: 'line', x, y: columnTop, x2: x, y2: Math.max(lowest, y), width: 0.5, color: '#000000' });
    }
  }
  const floor = () => Math.min(page.bottom - page.noteH, result.pages.length === limitPage ? limit : Infinity);

  // ---- footnotes sit at the bottom of the page they're mentioned on
  const noteCache = new Map();
  function noteBlock(id) {
    const key = `${id}|${cols[0].w}`;
    if (!noteCache.has(key)) noteCache.set(key, stack(doc.notes.foot.get(id) || [], section.width - section.margin.left - section.margin.right, { ...context(), noteNumber: noteNumbers.get(`foot:${id}`) }));
    return noteCache.get(key);
  }
  const NOTE_RULE = 9;
  const noteHeight = (ids) => {
    const fresh = [...new Set(ids || [])].filter((id) => !page.notes.includes(id));
    return fresh.length ? fresh.reduce((h, id) => h + noteBlock(id).h, 0) + (page.notes.length ? 0 : NOTE_RULE) : 0;
  };
  function addNotes(ids) {
    if (!ids?.length) return;
    page.noteH += noteHeight(ids);
    for (const id of ids) if (!page.notes.includes(id)) page.notes.push(id);
  }

  function put(frag, x) {
    page.main.push(...shift(frag.ops, x, y));
    for (const name of frag.marks || []) result.bookmarks.set(name, { page: result.pages.length - 1, y, label: page.label });
    if (frag.block?.heading) {
      const title = frag.block.items.map((it) => (it.t === 'text' ? it.s : it.t === 'tab' ? ' ' : '')).join('').trim();
      if (title) result.outline.push({ title: `${frag.block.list && !frag.block.list.bullet ? `${frag.block.list.label} ` : ''}${title}`.slice(0, 200), level: frag.block.heading, page: result.pages.length - 1, y });
    }
    addNotes(frag.notes);
    y += frag.h;
    atTop = false;
    natural = false;
  }

  // ---- floating pictures and text boxes
  function floatPosition(f, anchor, ctx, inStack = false) {
    const s = section;
    const m = s.margin;
    const pageNow = ctx.page || page;
    // inside a cell or header, positions relative to the page still count from the page edge
    const originX = inStack ? m.left : 0;
    const boxH = {
      page: [0, s.width], margin: [m.left, s.width - m.right], leftMargin: [0, m.left], rightMargin: [s.width - m.right, s.width], insideMargin: [0, m.left], outsideMargin: [s.width - m.right, s.width],
    }[f.hPos.from];
    const [hx0, hx1] = boxH ? [boxH[0] - originX, boxH[1] - originX] : [anchor.colX, anchor.colX + anchor.colW];
    const h = f.hPos.align;
    const x = h === 'center' ? (hx0 + hx1 - f.w) / 2 : h === 'right' || h === 'outside' ? hx1 - f.w : h ? hx0 : hx0 + f.hPos.offset;
    const top = pageNow?.top ?? m.top;
    const bottom = pageNow?.bottom ?? s.height - m.bottom;
    // headers are drawn from the header margin, footers from wherever they end up, so this is only exact for headers
    const originY = inStack && ctx.inHeader ? m.header : 0;
    const boxV = { page: [0, s.height], margin: [top, bottom], topMargin: [0, m.top], bottomMargin: [s.height - m.bottom, s.height] }[f.vPos.from];
    const [vy0, vy1] = boxV && !(inStack && !ctx.inHeader) ? [boxV[0] - originY, boxV[1] - originY] : [anchor.y, anchor.y];
    const v = f.vPos.align;
    const yy = v === 'center' ? (vy0 + vy1 - f.h) / 2 : v === 'bottom' || v === 'outside' ? vy1 - f.h : v ? vy0 : vy0 + f.vPos.offset;
    return { x, y: yy };
  }

  function placeFloat(f, anchorY) {
    const c = cols[col];
    const at = floatPosition(f, { colX: c.x, colW: c.w, y: anchorY }, context());
    if (f.vPos.from === 'paragraph' || f.vPos.from === 'line') at.y = Math.max(0, Math.min(at.y, Math.max(page.bottom - f.h, page.top)));
    page[f.behind ? 'under' : f.wrap === 'none' ? 'over' : 'main'].push(...drawParts(f.parts, at.x, at.y, context()));
    if (f.wrap === 'none') return;
    const wide = f.wrap === 'topBottom';
    page.walls.push({ x0: wide ? -1e4 : at.x - f.dist.left, x1: wide ? 1e4 : at.x + f.w + f.dist.right, y0: at.y - f.dist.top, y1: at.y + f.h + f.dist.bottom });
  }

  /** The widest free stretch of the column for a line at `top`, or how far to move down to find one. */
  function freeBand(top, h) {
    const c = cols[col];
    let skip = 0;
    for (let tries = 0; tries < 50; tries++) {
      const walls = page.walls.filter((w) => w.y1 > top + skip + EPS && w.y0 < top + skip + h - EPS && w.x1 > c.x && w.x0 < c.x + c.w).sort((a, b) => a.x0 - b.x0);
      if (!walls.length) return { x: 0, w: c.w, skip };
      let best = { x: 0, w: 0 };
      let from = c.x;
      for (const w of [...walls, { x0: c.x + c.w, x1: c.x + c.w }]) {
        if (w.x0 - from > best.w) best = { x: from - c.x, w: w.x0 - from };
        from = Math.max(from, w.x1);
      }
      if (best.w >= Math.min(72, c.w * 0.5)) return { ...best, skip };
      skip = Math.min(...walls.map((w) => w.y1)) - top;
    }
    return { x: 0, w: c.w, skip };
  }
  const wallsBelow = (top) => { const c = cols[col]; return page.walls.some((w) => w.y1 > top && w.x1 > c.x && w.x0 < c.x + c.w); };

  // ---- paragraphs onto pages
  function placeParagraph(blocks, n) {
    const p = blocks[n];
    const prev = blocks[n - 1];
    const next = blocks[n + 1];
    if (p.para.pageBreak && !(atTop && col === 0 && y === page.top)) newPage();
    const join = { joinTop: sameBox(prev, p), joinBottom: sameBox(p, next) };
    const spaceAbove = () => { const g = gapBetween(prev, p); return atTop ? (natural ? 0 : g.own) : g.after + g.before; };
    let gap = spaceAbove();
    let lay = layoutParagraph(p, cols[col].w, context(), join);

    // keep with next: if this paragraph and the start of what follows don't fit together, move on first
    if (p.para.keepNext && !atTop) {
      let need = gap + lay.h;
      for (let j = n + 1; j < Math.min(blocks.length, n + 12); j++) {
        const b = blocks[j];
        if (b.type === 'tbl') { need += layoutTable(b, cols[col].w, context()).rows.slice(0, 2).reduce((s, r) => s + r.h, 0); break; }
        const g = gapBetween(blocks[j - 1], b);
        const l = layoutParagraph(b, cols[col].w, context(), { joinTop: sameBox(blocks[j - 1], b), joinBottom: sameBox(b, blocks[j + 1]) });
        need += g.after + g.before;
        if (b.para.keepNext) { need += l.h; continue; }
        const lines = l.frags.length <= 3 || b.para.keepLines ? l.frags : l.frags.slice(0, 2);
        need += lines.reduce((s, f) => s + f.h, 0);
        break;
      }
      if (y + need > floor() + EPS && need <= page.bottom - page.top) { advance(true); gap = spaceAbove(); lay = layoutParagraph(p, cols[col].w, context(), join); }
    }

    const floats = p.items.filter((it) => it.t === 'float');
    if (floats.length) {
      if (!atTop && y + gap + lay.frags[0].h > floor() + EPS) { advance(true); gap = spaceAbove(); }
      const held = floats.filter((f) => f.wrap !== 'none' && (f.vPos.from === 'paragraph' || f.vPos.from === 'line'));
      if (!atTop && held.some((f) => y + gap + f.vPos.offset + f.h > page.bottom + 2 && f.h < page.bottom - page.top)) { advance(true); gap = spaceAbove(); }
      for (const f of floats) placeFloat(f, y + gap);
    }
    if (wallsBelow(y + gap)) {
      const start = y + gap;
      lay = layoutParagraph(p, cols[col].w, context(), { ...join, band: (dy, h) => freeBand(start + dy, h) });
    }

    let { frags } = lay;
    while (frags.length) {
      // up to a page break inside the paragraph, or its end
      const cut = frags.findIndex((f) => f.after);
      const part = cut >= 0 ? frags.slice(0, cut + 1) : frags;
      let i = 0;
      while (i < part.length) {
        let fits = 0;
        let used = y + gap;
        const notes = [];
        while (i + fits < part.length) {
          const f = part[i + fits];
          const more = [...notes, ...(f.notes || [])];
          if (used + f.h + noteHeight(more) > floor() + EPS) break;
          notes.push(...(f.notes || []));
          used += f.h;
          fits++;
        }
        const left = part.length - i;
        let take = fits;
        if (fits < left) {
          if (p.para.keepLines && i === 0 && !atTop) take = 0;
          else if (p.para.widow !== false && left > 1) {
            if (left - take === 1) take--;
            if (i === 0 && take === 1) take = 0;
          }
          if (take <= 0) take = atTop ? Math.max(1, fits) : 0;
        }
        if (take) y += gap;
        for (let k = 0; k < take; k++) put(part[i + k], cols[col].x);
        i += take;
        if (i < part.length) { advance(true); gap = i === 0 ? spaceAbove() : 0; } else gap = 0;
      }
      frags = cut >= 0 ? frags.slice(cut + 1) : [];
      if (cut >= 0) {
        if (part[cut].after === 'column') advance(false);
        else if (frags.length) { columnLines(); newPage(); } else turnDue = true; // no blank page when nothing follows
        gap = 0;
      }
    }
  }

  // ---- tables onto pages
  function placeTable(blocks, n) {
    const { after } = gapBetween(blocks[n - 1], blocks[n]);
    if (!atTop) y += after;
    if (page.walls.length && wallsBelow(y)) { const b = freeBand(y, 20); if (b.w < cols[col].w - 1) y = Math.max(y, ...page.walls.filter((w) => w.x1 > cols[col].x && w.x0 < cols[col].x + cols[col].w && w.y0 < y + 40).map((w) => w.y1)); }
    const t = layoutTable(blocks[n], cols[col].w, context());
    const headers = [];
    for (const r of t.rows) { if (!r.header) break; headers.push(r); }
    const headerH = headers.reduce((s, r) => s + r.h, 0);
    const repeat = headers.length && headers.length < t.rows.length && headerH < (page.bottom - page.top) / 2;
    const open = new Map(); // column → a merged cell still being drawn: { cell, row, ri, top, frags }

    const draw = (painted) => { page.main.push(...painted.fill, ...painted.body); page.rules.push(...painted.rules); };
    const takeFrags = (frags, room) => {
      let h = 0; let k = 0;
      while (k < frags.length && h + frags[k].h <= room + EPS) h += frags[k++].h;
      return [frags.slice(0, k), frags.slice(k)];
    };
    const closeMerged = (key, bottom, last) => {
      const m = open.get(key);
      const h = bottom - m.top;
      const [now, later] = last ? [m.frags, []] : takeFrags(m.frags, h - m.row.pad - m.cell.margins.top - m.cell.margins.bottom);
      if (h > EPS) draw(paintCell(t, m.row, m.ri, m.cell, cols[col].x + t.x + m.cell.x, m.top, h, now));
      m.frags = later;
      if (last) open.delete(key);
    };
    const turnPage = (ri) => {
      for (const key of open.keys()) closeMerged(key, y, false);
      advance(true);
      if (repeat && ri >= headers.length) headers.forEach((r, k) => { placeRow(r, k, true); });
      for (const m of open.values()) m.top = y;
    };
    const placeRow = (row, ri, isRepeat = false) => {
      for (const c of row.cells) {
        const x = cols[col].x + t.x + c.x;
        if (c.vMerge === 'continue') continue;
        if (c.vMerge === 'start' && !isRepeat && c.lastRow > ri) { open.set(c.col, { cell: c, row, ri, top: y, frags: c.frags }); continue; }
        const h = c.vMerge === 'start' && isRepeat ? t.rows.slice(ri, c.lastRow + 1).reduce((s, r) => s + r.h, 0) : row.h;
        draw(paintCell(t, row, ri, c, x, y, h, c.frags));
        if (!isRepeat) for (const f of c.frags) for (const name of f.marks || []) result.bookmarks.set(name, { page: result.pages.length - 1, y, label: page.label });
      }
      if (!isRepeat) addNotes(row.notes);
      y += row.h;
      atTop = false;
      natural = false;
      if (!isRepeat) for (const [key, m] of open) if (m.cell.lastRow === ri) closeMerged(key, y, true);
    };

    t.rows.forEach((full, ri) => {
      let row = full;
      for (let guard = 0; guard < 500; guard++) {
        const room = floor() - y - noteHeight(row.notes);
        if (row.h <= room + EPS) break;
        const pageRoom = page.bottom - page.top - (repeat && ri >= headers.length ? headerH : 0);
        const simple = row.cells.filter((c) => c.vMerge !== 'continue');
        // split a tall row between pages when each cell can show at least a line here
        const canSplit = !row.exact && (!row.cantSplit || row.h > pageRoom) && !row.header && room > 20;
        const pieces = canSplit ? simple.map((c) => [c, takeFrags(c.frags, room - row.pad - c.margins.top - c.margins.bottom)]) : [];
        const useful = pieces.length && pieces.every(([c, [now]]) => !c.frags.length || now.some((f) => !f.space)) && pieces.some(([, [, later]]) => later.length);
        if (!useful) {
          if (atTop) break; // taller than a page and can't be cut: let it run over
          turnPage(ri);
          if (row.h <= floor() - y + EPS || !canSplit) { if (row.h <= floor() - y + EPS || row.cantSplit || row.exact) break; }
          if (atTop && !canSplit) break;
          continue;
        }
        const height = (list) => Math.max(0, ...list.map(([c, frags]) => frags.reduce((s, f) => s + f.h, 0) + row.pad + c.margins.top + c.margins.bottom));
        const firstH = Math.min(room, height(pieces.map(([c, [now]]) => [c, now])));
        const later = pieces.map(([c, [, rest]]) => [c, rest]);
        const part = (which, h) => ({ ...row, h, notes: [], cells: row.cells.map((c) => { const p = pieces.find(([d]) => d === c); return p ? { ...c, frags: which === 0 ? p[1][0] : p[1][1], lastRow: c.vMerge === 'start' ? c.lastRow : undefined, vMerge: c.vMerge } : c; }) });
        const a = part(0, firstH);
        const b = part(1, Math.max(height(later), 4));
        const starts = a.cells.filter((c) => c.vMerge === 'start');
        for (const c of starts) c.vMerge = null; // drawn piece by piece from here on
        placeRow(a, ri);
        turnPage(ri);
        row = b;
      }
      placeRow(row, ri);
    });
    for (const key of [...open.keys()]) closeMerged(key, y, true);
  }

  function placeBlocks(blocks) {
    blocks.forEach((b, n) => {
      if (turnDue) { columnLines(); newPage(); }
      if (b.type === 'p') {
        // Word needs an empty paragraph after a table at the end of a section; it shouldn't start a page of its own
        if (!b.items.length && !b.list && n === blocks.length - 1 && n > 0 && y + b.mark.size * 1.2 > floor()) return;
        placeParagraph(blocks, n);
      } else if (b.type === 'tbl') placeTable(blocks, n);
    });
  }

  // ---------------------------------------------------------------- sections
  const snapshot = () => ({ count: result.pages.length, page, col, y, columnTop, atTop, natural, lowest, number, noteH: page.noteH, notes: page.notes.length, walls: page.walls.length, lens: ['head', 'under', 'main', 'rules', 'over'].map((k) => [k, page[k].length]), outline: result.outline.length, sectionPages: result.sectionPages.slice() });
  const restore = (s) => {
    result.pages.length = s.count;
    ({ page, col, y, columnTop, atTop, natural, lowest, number } = s);
    page.noteH = s.noteH; page.notes.length = s.notes; page.walls.length = s.walls;
    for (const [k, len] of s.lens) page[k].length = len;
    result.outline.length = s.outline;
    result.sectionPages = s.sectionPages.slice();
  };

  doc.sections.forEach((s, index) => {
    const before = section;
    section = s;
    sectionIndex = index;
    const continuous = index > 0 && s.start === 'continuous' && before.width === s.width && before.height === s.height;
    if (continuous && !turnDue) {
      const from = Math.max(lowest, y);
      const spaceAfter = index > 0 ? before.blocks[before.blocks.length - 1]?.para?.sp?.after || 0 : 0;
      result.sectionPages[index] = 1;
      startColumns(from + (atTop ? 0 : spaceAfter));
      if (y > page.bottom - 24) newPage();
    } else {
      if (index > 0 && (s.start === 'evenPage' || s.start === 'oddPage')) {
        const nextNumber = s.pageStart ?? number + 1;
        if ((nextNumber % 2 === 0) !== (s.start === 'evenPage')) { section = { ...s, headers: {}, footers: {} }; newPage(); section = s; }
      }
      newPage(true);
    }
    const following = doc.sections[index + 1];
    const balance = cols.length > 1 && following?.start === 'continuous';
    const start = balance ? snapshot() : null;
    placeBlocks(s.blocks);
    if (balance) {
      // columns that end mid-page: find the shortest height on the last page that still fits everything
      const last = result.pages.length;
      let low = last === start.count ? start.y : page.top;
      let high = page.bottom;
      const attempt = (height) => {
        restore(start);
        limit = height;
        limitPage = last;
        placeBlocks(s.blocks);
        return result.pages.length <= last;
      };
      for (let k = 0; k < 9; k++) {
        const mid = (low + high) / 2;
        if (attempt(mid)) high = mid; else low = mid;
      }
      attempt(high);
      limit = Infinity;
    }
    lowest = Math.max(lowest, y);
    columnLines();
    if (s.vAlign === 'center' || s.vAlign === 'bottom') {
      const spare = page.bottom - Math.max(lowest, y);
      const dy = s.vAlign === 'center' ? spare / 2 : spare;
      if (dy > 0 && !following?.start?.startsWith('cont')) { page.main = shift(page.main, 0, dy); page.rules = shift(page.rules, 0, dy); }
    }
  });

  if (endnotes.length) {
    y += 12;
    page.main.push({ k: 'line', x: cols[col].x, y, x2: cols[col].x + 144, y2: y, width: 0.5, color: '#000000' });
    y += 6;
    for (const id of endnotes) {
      const s = stack(doc.notes.end.get(id) || [], cols[col].w, { ...context(), noteNumber: noteNumbers.get(`end:${id}`) });
      for (const f of s.frags) { if (y + f.h > floor() && !atTop) advance(true); put(f, cols[col].x); }
    }
  }

  for (const p of result.pages) {
    if (!p.notes.length) continue;
    section = doc.sections[p.section];
    page = p;
    cols = [{ x: section.margin.left, w: section.width - section.margin.left - section.margin.right }];
    let at = p.bottom - p.noteH;
    p.main.push({ k: 'line', x: section.margin.left, y: at + 3, x2: section.margin.left + 144, y2: at + 3, width: 0.5, color: '#000000' });
    at += NOTE_RULE;
    for (const id of p.notes) {
      const s = stack(doc.notes.foot.get(id) || [], cols[0].w, { ...context(), noteNumber: noteNumbers.get(`foot:${id}`) });
      p.main.push(...shift(s.ops, section.margin.left, at));
      at += s.h;
    }
  }
  return result;
}

/** Run the layout, twice when page totals or a contents list need the first result. */
export function layoutAll(doc, fonts) {
  let result = layoutDocument(doc, fonts);
  if (result.usesTotals) result = layoutDocument(doc, fonts, result);
  return result;
}
