// Works out the structure of a PDF page from positions alone: lines, paragraphs, headings, lists, tables,
// columns, headers and footers. Takes the plain data from extract.js. Browser-free, so it's tested in Node.

const sum = (a) => a.reduce((x, y) => x + y, 0);
const median = (a) => (a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);
const white = (hex) => /^#F[A-F0-9]F[A-F0-9]F[A-F0-9]$/i.test(hex || '') && parseInt(hex.slice(1), 16) >= 0xfcfcfc;
const inside = (x, y, b, pad = 0) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

const BULLET = /^[•●○◦▪■□▫◆◇❖➢➤►▶✓✔✗✘☐☑☒❑❒‣⁃·∙]$/;
const NUMBER = /^(\(?(?:\d{1,3}(?:\.\d{1,3})*|[a-zA-Z]|[ivxIVX]{1,5})[.)]|\d{1,3}(?:\.\d{1,3})+)$/;
export const plainBullet = (ch) => ({ '': '•', '': '▪', '': '➢', '': '✓', '': 'o', '': '❖', '·': '•', '∙': '•', '●': '•' })[ch] || ch;

// ------------------------------------------------------------------ text → lines
/**
 * Group pieces of text into lines. Each line is { x0, x1, y (baseline), top, bottom, size, runs, segs } where
 * `segs` are stretches separated by gaps too wide to be word spaces.
 */
export function buildLines(texts) {
  const flat = texts.filter((t) => t.angle === 0).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const t of flat.slice().sort((a, b) => b.size - a.size)) {
    const row = rows.find((r) => {
      const dy = Math.abs(r.y - t.y);
      if (dy < Math.min(t.size, r.size) * 0.12) return true; // the same baseline, whatever the size
      if (t.size > r.size * 0.8) return dy < Math.min(t.size, r.size) * 0.3;
      // small raised or lowered text joins the bigger line it sits on
      return dy < r.size * 0.55 && t.y - t.size * 0.8 < r.y && near(r, t, 0.4);
    });
    if (row) row.items.push(t); else rows.push({ y: t.y, size: t.size, items: [t] });
  }
  function near(r, t, reach) {
    return r.items.some((i) => t.x < i.x + i.w + r.size * reach && t.x + t.w > i.x - r.size * reach);
  }
  return rows
    .map((r) => {
      // the line's own size and baseline are those most of its letters have
      const weight = new Map();
      for (const i of r.items) { const k = Math.round(i.size * 2); weight.set(k, (weight.get(k) || 0) + i.s.length); }
      const usual = [...weight].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0] / 2;
      const main = r.items.filter((i) => Math.abs(i.size - usual) < 0.5);
      if (main.length) { r.size = main[0].size; r.y = median(main.map((i) => i.y)); }
      const rtl = sum(r.items.map((i) => (i.rtl ? i.s.length : 0))) > sum(r.items.map((i) => i.s.length)) / 2;
      const items = r.items.sort((a, b) => (rtl ? b.x + b.w - a.x - a.w : a.x - b.x));
      const runs = [];
      for (const i of items) {
        const style = { font: i.font.name, size: i.size, bold: i.font.bold, italic: i.font.italic, color: i.color, height: i.font.height };
        if (i.size < r.size * 0.8) {
          const dy = r.y - i.y;
          if (dy > r.size * 0.12) style.va = 'superscript';
          else if (dy < -r.size * 0.05) style.va = 'subscript';
          if (style.va) style.size = r.size;
        }
        const prev = runs[runs.length - 1];
        // the same words drawn twice, a hair apart, is a cheap way to fake bold
        if (prev && prev.s === i.s && Math.abs(prev.x - i.x) < i.size * 0.1) { prev.style.bold = true; continue; }
        runs.push({ s: i.s.replace(/ /g, ' '), x: i.x, w: i.w, y: i.y, style });
      }
      const segs = [];
      for (const run of runs) {
        const seg = segs[segs.length - 1];
        const gap = seg ? (rtl ? seg.x0 - (run.x + run.w) : run.x - seg.x1) : 0;
        if (seg && gap < Math.max(r.size * 1.4, 9)) {
          const last = seg.runs[seg.runs.length - 1];
          if (gap > r.size * 0.16 && !/\s$/.test(last.s) && !/^\s/.test(run.s)) last.s += ' ';
          seg.runs.push(run);
          seg.x0 = Math.min(seg.x0, run.x);
          seg.x1 = Math.max(seg.x1, run.x + run.w);
        } else segs.push({ runs: [run], x0: run.x, x1: run.x + run.w });
      }
      for (const seg of segs) seg.text = seg.runs.map((q) => q.s).join('');
      return { y: r.y, size: r.size, rtl, segs, x0: Math.min(...segs.map((q) => q.x0)), x1: Math.max(...segs.map((q) => q.x1)), top: r.y - r.size * 0.8, bottom: r.y + r.size * 0.22 };
    })
    .sort((a, b) => a.y - b.y);
}

/**
 * Columns can sit closer together than a wide word space. Where five or more lines in a row leave the same narrow
 * strip empty and start right after it, that strip separates columns.
 */
export function splitAtGutters(lines) {
  const strips = [];
  for (const l of lines) {
    for (const seg of l.segs) {
      for (let k = 1; k < seg.runs.length; k++) {
        const a = seg.runs[k - 1].x + seg.runs[k - 1].w;
        const b = seg.runs[k].x;
        if (b - a > l.size * 0.55) strips.push({ a, b });
      }
    }
  }
  if (!strips.length) return lines;
  const starts = (ls, x) => ls.filter((l) => l.segs.some((q) => Math.abs(q.x0 - x) < 1.5 || q.runs.some((r, k) => k && Math.abs(r.x - x) < 1.5 && r.x - q.runs[k - 1].x - q.runs[k - 1].w > l.size * 0.55))).length;
  const marks = cluster(strips.map((q) => q.b), 1).filter((x) => starts(lines, x) >= 5);
  let out = lines;
  for (const mark of marks) {
    const x = mark - 1.5;
    const next = [];
    let band = [];
    const flush = () => {
      if (starts(band, mark) >= 5 && band.filter((l) => l.x0 < x - 40).length >= 4) {
        for (const l of band) {
          next.push(withSegs(l, l.segs.flatMap((s) => {
            const left = s.runs.filter((r) => r.x + r.w / 2 < x);
            const right = s.runs.filter((r) => r.x + r.w / 2 >= x);
            return left.length && right.length ? [left, right].map((runs) => segOf(runs)) : [s];
          })));
        }
      } else next.push(...band);
      band = [];
    };
    for (const l of out) {
      if (l.segs.some((s) => s.runs.some((r) => r.x < x - 1 && r.x + r.w > x + 1))) { flush(); next.push(l); } else band.push(l);
    }
    flush();
    out = next;
  }
  return out;
}
const segOf = (runs) => ({ runs, x0: Math.min(...runs.map((r) => r.x)), x1: Math.max(...runs.map((r) => r.x + r.w)), text: runs.map((r) => r.s).join('') });

const lineText = (l) => l.segs.map((s) => s.text).join(' ').trim();
/** Cut a line down to some of its segments. */
const withSegs = (l, segs) => ({ ...l, segs, x0: Math.min(...segs.map((s) => s.x0)), x1: Math.max(...segs.map((s) => s.x1)) });

// ------------------------------------------------------------------ underlines, highlights and links
function decorate(page, lines) {
  const used = new Set();
  for (const l of lines) {
    for (const seg of l.segs) {
      for (const run of seg.runs) {
        const mid = run.x + run.w / 2;
        for (const r of page.rules) {
          if (Math.abs(r.y1 - r.y0) > 0.5 || r.x1 - r.x0 < 2) continue;
          if (overlap(r.x0, r.x1, run.x, run.x + run.w) < run.w * 0.6) continue;
          const below = r.y0 - l.y;
          // a line much longer than the text is a rule across the page, not an underline
          if (r.x1 - r.x0 > (l.x1 - l.x0) * 1.15 + 6) continue;
          if (below > -l.size * 0.02 && below < l.size * 0.24) { run.style = { ...run.style, u: true }; used.add(r); } else if (below < -l.size * 0.18 && below > -l.size * 0.42) { run.style = { ...run.style, strike: true }; used.add(r); }
        }
        const link = page.links.find((k) => inside(mid, l.y - l.size * 0.3, k, 1));
        if (link) run.link = link.url;
      }
    }
  }
  return page.rules.filter((r) => !used.has(r));
}

// ------------------------------------------------------------------ ruled tables
const cluster = (values, tolerance) => {
  const out = [];
  for (const v of values.slice().sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && v - last.max <= tolerance) { last.max = v; last.all.push(v); } else out.push({ max: v, all: [v] });
  }
  return out.map((c) => sum(c.all) / c.all.length);
};

/** Tables drawn with lines. Returns { tables, rest } where rest are lines that belong to none. */
export function findRuledTables(page, rules) {
  const T = 3; // points of slack where lines meet
  const hs = rules.filter((r) => r.y1 - r.y0 < 0.6 && r.x1 - r.x0 > 8).map((r) => ({ ...r, y: (r.y0 + r.y1) / 2 }));
  const vs = rules.filter((r) => r.x1 - r.x0 < 0.6 && r.y1 - r.y0 > 5).map((r) => ({ ...r, x: (r.x0 + r.x1) / 2 }));
  // colored cells often have no lines: their edges count as lines without ink
  const cells = page.boxes.filter((b) => b.w > 12 && b.h > 8 && b.h < 200 && b.w < page.width * 0.95);
  const touching = cells.filter((b) => cells.some((c) => c !== b && ((Math.abs(c.x - b.x - b.w) < 2 || Math.abs(b.x - c.x - c.w) < 2) && overlap(b.y, b.y + b.h, c.y, c.y + c.h) > 4)));
  for (const b of touching) {
    hs.push({ x0: b.x, x1: b.x + b.w, y: b.y, bare: true }, { x0: b.x, x1: b.x + b.w, y: b.y + b.h, bare: true });
    vs.push({ y0: b.y, y1: b.y + b.h, x: b.x, bare: true }, { y0: b.y, y1: b.y + b.h, x: b.x + b.w, bare: true });
  }
  // lines that cross or touch belong to the same table
  const parent = [...hs, ...vs].map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  hs.forEach((h, i) => vs.forEach((v, j) => { if (v.x >= h.x0 - T && v.x <= h.x1 + T && h.y >= v.y0 - T && h.y <= v.y1 + T) parent[find(i)] = find(hs.length + j); }));
  const groups = new Map();
  hs.forEach((h, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, { hs: [], vs: [] }); groups.get(g).hs.push(h); });
  vs.forEach((v, j) => { const g = find(hs.length + j); if (!groups.has(g)) groups.set(g, { hs: [], vs: [] }); groups.get(g).vs.push(v); });

  const tables = [];
  const rest = [];
  for (const g of groups.values()) {
    const ys = cluster(g.hs.map((h) => h.y), T);
    const xs = cluster(g.vs.map((v) => v.x), T);
    if (xs.length < 2 || ys.length < 2 || (xs.length - 1) * (ys.length - 1) < 2) { rest.push(...g.hs.filter((h) => !h.bare)); continue; }
    const cols = xs.length - 1;
    const rows = ys.length - 1;
    // is there a line between two neighbouring cells?
    const lineAt = (list, pos, from, to, axis) => {
      const hits = list.filter((r) => Math.abs((axis === 'h' ? r.y : r.x) - pos) <= T);
      let covered = 0;
      for (const r of hits) covered = Math.max(covered, overlap(axis === 'h' ? r.x0 : r.y0, axis === 'h' ? r.x1 : r.y1, from, to));
      if (covered < (to - from) * 0.6) return null;
      const reach = (r) => overlap(axis === 'h' ? r.x0 : r.y0, axis === 'h' ? r.x1 : r.y1, from, to);
      const ink = hits.filter((r) => !r.bare && reach(r) > 0).sort((p, q) => reach(q) - reach(p));
      return ink.length ? { w: ink[0].w, color: ink[0].color } : { none: true };
    };
    const H = ys.map((y) => Array.from({ length: cols }, (_, c) => lineAt(g.hs, y, xs[c], xs[c + 1], 'h')));
    const V = Array.from({ length: rows }, (_, r) => xs.map((x) => lineAt(g.vs, x, ys[r], ys[r + 1], 'v')));
    const taken = Array.from({ length: rows }, () => new Array(cols).fill(null));
    const out = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (taken[r][c]) continue;
        let cs = 1;
        while (c + cs < cols && !V[r][c + cs] && !taken[r][c + cs]) cs++;
        let rs = 1;
        const open = (row) => Array.from({ length: cs }, (_, k) => k).every((k) => !H[row][c + k] && !taken[row]?.[c + k]) && Array.from({ length: cs - 1 }, (_, k) => k + 1).every((k) => !V[row][c + k]);
        while (r + rs < rows && open(r + rs)) rs++;
        const cell = { r, c, rs, cs, x: xs[c], y: ys[r], w: xs[c + cs] - xs[c], h: ys[r + rs] - ys[r], borders: { top: H[r][c], bottom: H[r + rs][c], left: V[r][c], right: V[r][c + cs] } };
        for (let i = 0; i < rs; i++) for (let k = 0; k < cs; k++) taken[r + i][c + k] = cell;
        out.push(cell);
      }
    }
    tables.push({ x: xs[0], y: ys[0], w: xs[cols] - xs[0], h: ys[rows] - ys[0], xs, ys, cells: out });
  }
  return { tables, rest };
}

function fillTable(table, page, lines) {
  const kept = [];
  for (const cell of table.cells) cell.lines = [];
  for (const l of lines) {
    if (l.y < table.y - 2 || l.y - l.size * 0.4 > table.y + table.h) { kept.push(l); continue; }
    const out = [];
    const split = new Map();
    for (const seg of l.segs) {
      // a segment can run across cells that sit close together, so place each piece of text
      for (const run of seg.runs) {
        const cell = table.cells.find((c) => inside(run.x + Math.min(run.w / 2, c.w / 2), l.y - l.size * 0.3, c, 1));
        if (!cell) { if (!out.includes(seg)) out.push(seg); continue; }
        if (!split.has(cell)) split.set(cell, new Map());
        const m = split.get(cell);
        if (!m.has(seg)) m.set(seg, []);
        m.get(seg).push(run);
      }
    }
    for (const [cell, segs] of split) {
      const made = [...segs.values()].map((runs) => ({ runs, x0: Math.min(...runs.map((r) => r.x)), x1: Math.max(...runs.map((r) => r.x + r.w)), text: runs.map((r) => r.s).join('') }));
      cell.lines.push(withSegs(l, made));
    }
    if (out.length) kept.push(withSegs(l, out));
  }
  for (const cell of table.cells) {
    const b = page.boxes.filter((q) => !white(q.fill) && overlap(q.x, q.x + q.w, cell.x, cell.x + cell.w) > cell.w * 0.8 && overlap(q.y, q.y + q.h, cell.y, cell.y + cell.h) > cell.h * 0.7);
    if (b.length) { cell.fill = b[b.length - 1].fill; b.forEach((q) => { q.used = true; }); }
  }
  return kept;
}

// ------------------------------------------------------------------ tables without lines
/** Rows of short texts that line up in columns. Returns { tables, lines }. */
export function findPlainTables(lines) {
  const tables = [];
  const left = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    let gaps = null; // x-ranges that stay empty on every row
    const rows = [];
    while (j < lines.length) {
      const l = lines[j];
      const prev = rows[rows.length - 1];
      if (prev && l.y - prev.y > Math.max(prev.size, l.size) * 3.2) break;
      if (l.segs.length < 2 && !(rows.length && l.segs.length === 1)) break;
      const mine = [];
      const segs = l.segs.slice().sort((a, b) => a.x0 - b.x0);
      for (let k = 1; k < segs.length; k++) mine.push([segs[k - 1].x1, segs[k].x0]);
      let next;
      if (!gaps) next = mine;
      else {
        // keep the part of each gap this row leaves empty too
        next = [];
        for (const [a, b] of gaps) {
          let parts = [[a, b]];
          for (const s of segs) parts = parts.flatMap(([p, q]) => (s.x1 <= p || s.x0 >= q ? [[p, q]] : [[p, Math.min(q, s.x0)], [Math.max(p, s.x1), q]].filter(([u, v]) => v - u > 0)));
          next.push(...parts);
        }
        next = next.filter(([a, b]) => b - a >= 7);
      }
      if (!next.length) break;
      if (gaps && next.length < gaps.length && rows.length >= 3 && l.segs.length < 2) break;
      gaps = next;
      rows.push(l);
      j++;
    }
    while (rows.length && rows[rows.length - 1].segs.length < 2) { rows.pop(); j--; }
    const multi = rows.filter((r) => r.segs.length >= 2);
    const textLength = median(multi.flatMap((r) => r.segs.map((s) => s.text.trim().length)));
    const dotted = multi.filter((r) => /(\.\s?){4,}/.test(lineText(r))).length;
    const listLike = multi.filter((r) => { const first = r.segs[0].text.trim(); return r.segs.length === 2 && (BULLET.test(first) || NUMBER.test(first)); }).length;
    if (multi.length >= 3 && multi.length >= rows.length * 0.6 && gaps?.length && textLength <= 28 && dotted < multi.length / 2 && listLike < multi.length * 0.6) {
      const edges = [Math.min(...rows.map((r) => r.x0)) - 4];
      for (const [a, b] of gaps.sort((p, q) => p[0] - q[0])) {
        // put the column edge just before where the next column's text starts, or just after right-aligned text
        const starts = rows.flatMap((r) => r.segs.map((s) => s.x0)).filter((x) => x >= b - 1);
        edges.push(starts.length ? Math.max((a + b) / 2, Math.min(...starts) - 8) : (a + b) / 2);
      }
      edges.push(Math.max(...rows.map((r) => r.x1)) + 4);
      const ys = [rows[0].top - 2];
      for (let k = 1; k < rows.length; k++) ys.push((rows[k - 1].bottom + rows[k].top) / 2);
      ys.push(rows[rows.length - 1].bottom + 2);
      const cells = [];
      rows.forEach((row, r) => {
        for (let c = 0; c < edges.length - 1; c++) {
          const segs = row.segs.filter((s) => (s.x0 + s.x1) / 2 >= edges[c] && (s.x0 + s.x1) / 2 < edges[c + 1]);
          cells.push({ r, c, rs: 1, cs: 1, x: edges[c], y: ys[r], w: edges[c + 1] - edges[c], h: ys[r + 1] - ys[r], borders: {}, lines: segs.length ? [withSegs(row, segs)] : [] });
        }
      });
      tables.push({ x: edges[0], y: ys[0], w: edges[edges.length - 1] - edges[0], h: ys[ys.length - 1] - ys[0], xs: edges, ys, cells, plain: true });
      i = j;
    } else {
      left.push(lines[i]);
      i++;
    }
  }
  return { tables, lines: left };
}

// ------------------------------------------------------------------ columns
/**
 * Split the things on a page into zones from top to bottom. A zone has one column, or several side by side.
 * Things are { x0, x1, top, bottom, chars, line? }.
 */
export function findZones(things, depth = 0) {
  if (!things.length) return [];
  const best = { score: 0 };
  if (depth < 3) {
    const texts = things.filter((t) => t.line);
    const candidates = cluster(texts.map((t) => t.x0), 4).map((x) => x - 5);
    for (const g of candidates) {
      // stretches of the page that nothing crosses at x = g
      const sorted = things.slice().sort((a, b) => a.top - b.top);
      let band = [];
      const check = () => {
        // columns start together: whatever sits above the later one belongs to the page above them
        const starts = [band.filter((t) => t.x1 <= g + 1), band.filter((t) => t.x0 >= g - 1)].map((half) => Math.min(...half.map((t) => t.top)));
        band = band.filter((t) => t.bottom > Math.max(...starts) + 1);
        const l = band.filter((t) => t.x1 <= g + 1);
        const r = band.filter((t) => t.x0 >= g - 1);
        const [lt, rt] = [l.filter((t) => t.line), r.filter((t) => t.line)];
        // both sides need real sentences: at least four long lines, holding most of the side's text
        const prose = (side) => {
          const rows = new Map();
          for (const t of side) rows.set(Math.round(t.line.y), (rows.get(Math.round(t.line.y)) || 0) + t.chars);
          const long = [...rows.values()].filter((n) => n >= 18);
          return long.length >= 4 && sum(long) > sum([...rows.values()]) * 0.6;
        };
        if (!prose(lt) || !prose(rt)) return;
        const span = (a) => [Math.min(...a.map((t) => t.top)), Math.max(...a.map((t) => t.bottom))];
        const [a, b] = [span(lt), span(rt)];
        if (overlap(a[0], a[1], b[0], b[1]) < Math.min(a[1] - a[0], b[1] - b[0]) * 0.5) return;
        if (g + 5 - Math.max(...l.map((t) => t.x1)) < 6) return; // the gap between columns is at least this wide
        const score = sum(band.map((t) => t.chars));
        if (score > best.score) Object.assign(best, { score, g, band: band.slice(), l, r });
      };
      for (const t of sorted) {
        if (t.x0 < g - 1 && t.x1 > g + 1) { check(); band = []; } else band.push(t);
      }
      check();
    }
  }
  if (!best.score) return depth ? [{ cols: [things] }] : findPanels(things);
  const top = Math.min(...best.band.map((t) => t.top));
  const bottom = Math.max(...best.band.map((t) => t.bottom));
  const others = things.filter((t) => !best.band.includes(t));
  const above = others.filter((t) => (t.top + t.bottom) / 2 < top);
  const below = others.filter((t) => (t.top + t.bottom) / 2 >= bottom);
  // more columns inside one half become columns of the same zone
  const widen = (half) => { const z = findZones(half, depth + 1); return z.length === 1 ? z[0].cols : [half]; };
  return [...findZones(above, depth), { cols: [...widen(best.l), ...widen(best.r)], top, bottom }, ...findZones(below, depth)];
}

/**
 * Short blocks side by side whose lines don't share baselines, such as a letterhead: too little text for columns,
 * and not a table either. They're kept next to each other with an invisible table.
 */
function findPanels(things) {
  const texts = things.filter((t) => t.line);
  let best = null;
  for (const g of cluster(texts.map((t) => t.x0), 4).map((x) => x - 5)) {
    let band = [];
    const check = () => {
      const l = band.filter((t) => t.x1 <= g + 1);
      const r = band.filter((t) => t.x0 >= g - 1);
      if (!l.length || !r.length || l.length + r.length < 3 || l.length + r.length > 24) return;
      const span = (a) => [Math.min(...a.map((t) => t.top)), Math.max(...a.map((t) => t.bottom))];
      const [a, b] = [span(l), span(r)];
      if (overlap(a[0], a[1], b[0], b[1]) < Math.min(a[1] - a[0], b[1] - b[0]) * 0.5) return;
      if (Math.min(...r.map((t) => t.x0)) - Math.max(...l.map((t) => t.x1)) < 12) return;
      const among = (t, others) => others.some((o) => o.line && t.line && Math.abs(o.line.y - t.line.y) < 1.5);
      const within = (t, s) => t.bottom > s[0] && t.top < s[1];
      const odd = r.filter((t) => within(t, a) && !among(t, l)).length + l.filter((t) => within(t, b) && !among(t, r)).length;
      if (odd < 2 || odd < (l.length + r.length) * 0.4) return;
      if (!best || band.length > best.band.length) best = { band: band.slice(), l, r };
    };
    // a band ends where something crosses the gap, or where both sides stop for a while
    for (const t of things.slice().sort((p, q) => p.top - q.top)) {
      const deepest = Math.max(...band.map((q) => q.bottom), -Infinity);
      if (t.x0 < g - 1 && t.x1 > g + 1) { check(); band = []; } else { if (band.length && t.top - deepest > 14) { check(); band = []; } band.push(t); }
    }
    check();
  }
  if (!best) return [{ cols: [things] }];
  const top = Math.min(...best.band.map((t) => t.top));
  const others = things.filter((t) => !best.band.includes(t));
  const above = others.filter((t) => t.top < top);
  const below = others.filter((t) => t.top >= top);
  return [...(above.length ? findPanels(above) : []), { cols: [best.l, best.r], panel: true, top, bottom: Math.max(...best.band.map((t) => t.bottom)) }, ...(below.length ? findPanels(below) : [])];
}

// ------------------------------------------------------------------ lines → paragraphs
const styleKey = (s) => [s.font, Math.round(s.size * 2), s.bold, s.italic, s.color, s.u, s.strike, s.va, s.shade].join('|');

/** The main style of a line, by how much text uses it. */
function mainStyle(l) {
  const count = new Map();
  for (const seg of l.segs) for (const r of seg.runs) { const k = styleKey({ ...r.style, u: 0, va: 0 }); count.set(k, { n: (count.get(k)?.n || 0) + r.s.length, style: r.style }); }
  return [...count.values()].sort((a, b) => b.n - a.n)[0].style;
}

/** Split a list label off the start of a line: "• text", "1. text". */
export function readLabel(l) {
  const first = l.segs[0];
  const run = first.runs[0];
  const m = /^\s*(\S+)(\s+|$)/.exec(first.text);
  if (!m || l.rtl) return null;
  const label = m[1];
  const isBullet = BULLET.test(label) || (/^[-–—*o]$/.test(label) && (m[2] || first.runs.length > 1 || l.segs.length > 1));
  const isNumber = NUMBER.test(label);
  if (!isBullet && !isNumber) return null;
  const rest = first.text.slice(m[0].length);
  if (!rest && l.segs.length < 2 && first.runs.length < 2) return null; // nothing after it: it's just a number
  if (label === 'o' && !/mono|courier|symbol/i.test(run.style.font)) return null;
  // take the label out of the runs
  const runs = [];
  let skip = m[0].length;
  for (const seg of l.segs) {
    for (const r of seg.runs) {
      if (skip >= r.s.length) { skip -= r.s.length; continue; }
      const s = r.s.slice(skip);
      const dx = (r.w * skip) / r.s.length;
      runs.push({ ...r, s, x: r.x + dx, w: r.w - dx, seg });
      skip = 0;
    }
    if (seg === first) skip = 0;
  }
  if (!runs.length) return null;
  const segs = [];
  for (const r of runs) { const { seg, ...run2 } = r; const last = segs[segs.length - 1]; if (last?.from === seg) last.runs.push(run2); else segs.push({ from: seg, runs: [run2] }); }
  const clean = segs.map((s) => ({ runs: s.runs, x0: s.runs[0].x, x1: s.from.x1, text: s.runs.map((q) => q.s).join('') }));
  return { label: isBullet ? plainBullet(label) : label, bullet: isBullet, x: first.x0, textX: clean[0].x0, line: { ...l, segs: clean, x0: clean[0].x0 } };
}

/**
 * Turn the lines of one column into paragraphs. `box` is the column's { x0, x1 }; `obstacles` are pictures the
 * text runs around.
 * Each paragraph: { type: 'p', runs, align, left, first, right, before, pitch, list, top, bottom, size }.
 */
export function buildParagraphs(lines, box, vocabulary = new Set(), obstacles = []) {
  const out = [];
  const width = box.x1 - box.x0;
  const steps = lines.slice(1).map((l, i) => ({ dy: l.y - lines[i].y, size: l.size, same: Math.abs(l.size - lines[i].size) < 1 })).filter((s) => s.same && s.dy > s.size * 0.8 && s.dy < s.size * 2.2);
  const pitchFor = (size) => { const near = steps.filter((s) => Math.abs(s.size - size) < 1).map((s) => s.dy); return near.length ? near.sort((a, b) => a - b)[Math.floor(near.length * 0.3)] : size * 1.2; };
  const center = (box.x0 + box.x1) / 2;
  const isCentered = (l) => Math.abs((l.x0 + l.x1) / 2 - center) < Math.max(3, width * 0.012) && l.x0 - box.x0 > width * 0.04;
  const isRight = (l) => box.x1 - l.x1 < 3 && l.x0 - box.x0 > width * 0.25;

  const beside = (l) => obstacles.filter((o) => overlap(l.top, l.bottom, o.y - 4, o.y + o.h + 4) > 0);
  const edgeRight = (l) => Math.min(box.x1, ...beside(l).filter((o) => o.x > l.x0 + 20).map((o) => o.x - 5));
  const edgeLeft = (l) => Math.max(box.x0, ...beside(l).filter((o) => o.x + o.w < l.x1 - 20).map((o) => o.x + o.w + 5));
  const dotted = (l) => /([.·…_]\s?){5,}\s*\S{0,6}\s*$/.test(lineText(l));

  let para = null;
  const finish = () => { if (para) out.push(close(para)); para = null; };
  for (const raw of lines) {
    let found = readLabel(raw);
    const above = para?.lines[para.lines.length - 1];
    // a dash or number that merely wrapped to the start of a line isn't a list label
    if (found && above && !/^[•▪◦➢✓❖●■□]$/.test(found.label) && !para.list && Math.abs(raw.x0 - above.x0) < 2 && raw.y - above.y < (para.pitch || pitchFor(raw.size)) * 1.15 && box.x1 - above.x1 < width * 0.12 && para.lines[0].size === raw.size) found = null;
    const l = found ? found.line : raw;
    const style = mainStyle(l);
    const prev = para?.lines[para.lines.length - 1];
    let joins = !!prev && !found;
    if (joins) {
      const dy = raw.y - prev.y;
      const pitch = para.pitch || pitchFor(l.size);
      const firstWord = l.segs[0].text.trim().split(/\s+/)[0] || '';
      const wordWidth = (firstWord.length / Math.max(1, l.segs[0].text.length)) * (l.segs[0].x1 - l.segs[0].x0);
      const roomLeft = edgeRight(prev) - prev.x1;
      const centered = isCentered(l) && isCentered(prev);
      if (dy > pitch * 1.28 || dy < l.size * 0.6) joins = false;
      else if (Math.abs(l.size - para.size) > para.size * 0.1 || style.bold !== para.style.bold) joins = false;
      else if (raw.rtl !== para.rtl || dotted(prev)) joins = false;
      else if (l.segs.length > 1 || prev.segs.length > 1) joins = false; // text with tabs keeps its own lines
      else if (centered) { if (!para.centered && para.lines.length > 1) joins = false; else para.centered = true; } else if (para.centered) joins = false;
      else if (raw.rtl) joins = prev.x0 - box.x0 < wordWidth + width * 0.12;
      else if (roomLeft > wordWidth + l.size * 0.5 + width * 0.03) joins = false; // the next word would have fit: the paragraph ended here
      else {
        const from = l.x0 - edgeLeft(l); // how far in this line starts
        const start = para.list ? para.list.textX - box.x0 : para.lines.length > 1 ? prev.x0 - edgeLeft(prev) : null;
        if (start !== null && Math.abs(from - start) > l.size * 0.9) joins = false;
        else if (start === null && !para.list && l.x0 - prev.x0 > width * 0.2 && !beside(l).length && !beside(prev).length) joins = false; // too far in to be a hanging indent
      }
      if (joins && !para.pitch) para.pitch = dy;
    }
    if (!joins) {
      finish();
      para = { lines: [], size: l.size, style, rtl: raw.rtl, list: found ? { label: found.label, bullet: found.bullet, x: found.x, textX: found.textX } : null, pitch: 0, centered: false, top: raw.top };
    }
    para.lines.push(l);
  }
  finish();

  function close(p) {
    const { lines: ls } = p;
    const only = ls.length === 1;
    const first = ls[0];
    const last = ls[ls.length - 1];
    let align = 'left';
    if (p.rtl) align = 'left';
    else if (p.centered || (only && !p.list && first.segs.length === 1 && isCentered(first))) align = 'center';
    else if (only && !p.list && first.segs.length === 1 && isRight(first)) align = 'right';
    else if (!only) {
      const full = ls.slice(0, -1).filter((l) => Math.abs(box.x1 - l.x1) < 1.5 || (beside(l).length && Math.abs(edgeRight(l) - l.x1) < 8)).length;
      if (ls.length > 2 ? full >= (ls.length - 1) * 0.9 : full === 1 && Math.abs(box.x1 - first.x1) < 0.6) align = 'justify';
      else if (ls.every(isRight)) align = 'right';
    }
    const runs = [];
    const tabs = [];
    const add = (r) => {
      const prev = runs[runs.length - 1];
      if (prev && !prev.tab && !prev.br && styleKey(prev.style) === styleKey(r.style) && prev.link === r.link) prev.s += r.s;
      else runs.push({ s: r.s, style: r.style, ...(r.link ? { link: r.link } : {}) });
    };
    ls.forEach((l, n) => {
      l.segs.forEach((seg, k) => {
        if (k > 0) {
          const before = runs[runs.length - 1];
          if (before?.s) before.s = before.s.trimEnd();
          // numbers at the right edge keep to the right edge
          const right = k === l.segs.length - 1 && box.x1 - seg.x1 < 4;
          tabs.push({ at: right ? seg.x1 - box.x0 : seg.x0 - box.x0, type: right ? 'right' : 'left' });
          runs.push({ tab: true, style: seg.runs[0].style });
        }
        const isLastSeg = k === l.segs.length - 1;
        seg.runs.forEach((r, q) => {
          let { s } = r;
          if (isLastSeg && q === seg.runs.length - 1) {
            s = s.trimEnd();
            const next = ls[n + 1];
            if (next && align !== 'center') {
              const nextWord = next.segs[0].text.trim().split(/\s+/)[0] || '';
              const split = /(\p{L}+)[-‐­]$/u.exec(s);
              if (split && /^\p{Ll}/u.test(nextWord)) {
                // a word split over two lines gets a hyphen that only shows at a line end
                const whole = `${split[1]}-${nextWord}`.toLowerCase().replace(/[^\p{L}-]+$/u, '');
                s = vocabulary.has(whole) ? s : `${s.slice(0, -1)}­`;
              } else if (!/[–—/-]$/.test(s)) s += ' ';
            }
          }
          add({ ...r, s });
        });
      });
      if (align === 'center' && n < ls.length - 1) runs.push({ br: true, style: l.segs[0].runs[0].style });
    });
    if (runs[0]?.s) runs[0].s = runs[0].s.trimStart();
    leaders(runs, tabs, box);
    const free = ls.slice(1).filter((l) => !beside(l).length); // lines next to a picture say nothing about the indent
    const body = p.list ? p.list.textX : Math.min(...(free.length ? free : only ? [first] : ls.slice(1)).map((l) => l.x0));
    // right-to-left text is indented from the right
    const indent = p.rtl ? box.x1 - Math.max(...ls.map((l) => l.x1)) : align === 'center' || align === 'right' ? 0 : body - box.x0;
    return {
      type: 'p', runs: runs.filter((r) => r.tab || r.br || r.s), align, rtl: p.rtl, tabs, list: p.list,
      left: Math.abs(indent) < 2 ? 0 : indent, first: p.list || p.rtl || align !== 'left' && align !== 'justify' ? 0 : Math.abs(first.x0 - body) < 2 ? 0 : first.x0 - body,
      right: 0, size: p.size, style: p.style, pitch: p.pitch || 0, lineCount: ls.length, y0: first.y, y1: last.y, endX: last.x1, top: p.top, bottom: last.bottom, x0: Math.min(...ls.map((l) => l.x0)), x1: Math.max(...ls.map((l) => l.x1)),
    };
  }
  return out;
}

/** "Chapter 1 ........ 12" → a tab with dots, which Word keeps lined up. */
function leaders(runs, tabs, box) {
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (!r.s) continue;
    const m = /^(.*?)\s*((?:[.·…_]\s?){5,})\s*(\S*)$/.exec(r.s);
    if (!m) continue;
    const leader = m[2].includes('_') ? 'underscore' : 'dot';
    const made = [];
    if (m[1]) made.push({ ...r, s: m[1] });
    made.push({ tab: true, style: r.style });
    if (m[3]) made.push({ ...r, s: m[3] });
    runs.splice(i, 1, ...made);
    // dots followed by a gap and the number: one tab is enough
    const t = runs.findIndex((q) => q.tab);
    if (runs[t + 1]?.tab) { runs.splice(t + 1, 1); tabs.pop(); }
    tabs.push({ at: box.x1 - box.x0, type: 'right', leader });
    return;
  }
}

// ------------------------------------------------------------------ headers and footers
/** Lines that come back at the same height on most pages. Marks them and returns { header, footer, skipFirst }. */
export function findRunning(pages) {
  const out = { header: null, footer: null, skipFirst: false };
  if (pages.length < 2) return out;
  for (const where of ['header', 'footer']) {
    // measured from the nearest page edge, so landscape pages match too
    const tall = new Map(pages.flatMap((p) => p.lines.map((l) => [l, p.height])));
    const shape = (l) => `${lineText(l).replace(/\d+/g, '#').toLowerCase()}|${Math.round((where === 'header' ? l.y : tall.get(l) - l.y) / 4)}`;
    const edge = pages.map((p) => p.lines.filter((l) => (where === 'header' ? l.y < p.height * 0.12 : l.y > p.height * 0.9 || (l.y > p.height * 0.85 && l.size <= 10))));
    const count = new Map();
    edge.forEach((ls) => new Set(ls.map(shape)).forEach((k) => count.set(k, (count.get(k) || 0) + 1)));
    const usual = [...count].filter(([k, n]) => n >= Math.max(3, pages.length * 0.6) || (n === pages.length && n === 2) || (n >= pages.length - 1 && n > 1 && k.startsWith('#|'))).map(([k]) => k);
    if (!usual.length) continue;
    const having = edge.map((ls) => ls.filter((l) => usual.includes(shape(l))));
    // if hardly anything else is on the pages, this is the content itself
    if (having.filter((ls, i) => ls.length && ls.length === pages[i].lines.length).length > pages.length / 2) continue;
    const model = having.findIndex((ls, i) => i > 0 && ls.length);
    if (model < 0) continue;
    // which number in it is the page number?
    const lines = having[model].map((l) => {
      const index = model;
      const key = shape(l);
      const same = having.map((ls, i) => ({ i, l: ls.find((q) => shape(q) === key) })).filter((q) => q.l);
      const numbers = same.map((q) => ({ i: q.i, n: (lineText(q.l).match(/\d+/g) || []).map(Number) }));
      const which = numbers[0].n.findIndex((_, k) => same.length > 1 && numbers.every((q) => q.n[k] - q.i === numbers[0].n[k] - numbers[0].i));
      const total = lineText(l).match(/\d+/g)?.map(Number).findIndex((n, k) => k !== which && n === pages.length && same.length > 2 && /(of|\/|von|de|sur)\s*\d+\D*$/i.test(lineText(l))) ?? -1;
      return { line: l, pageNumber: which, total, offset: which >= 0 ? numbers[0].n[which] - numbers[0].i - 1 : 0, index };
    });
    out[where] = { lines };
    if (!having[0].length && pages.length > 2) out.skipFirst = true;
    pages.forEach((p, i) => { p.lines = p.lines.filter((l) => !having[i].includes(l)); });
  }
  return out;
}

// ------------------------------------------------------------------ the whole document
/**
 * Analyze pages from extract.js. Returns { pages: [{ width, height, zones | scan, … }], running, body, margins }.
 * Zones hold columns of blocks: paragraphs, tables, pictures and rules.
 */
export function analyze(pages, { pictures = true } = {}) {
  // ---- browsers print every weight of a variable font under one name: the weight used most is the regular one
  const families = new Map();
  for (const p of pages) for (const t of p.texts) if (t.font.drawn && t.font.bold) { const base = t.font.key.replace(/^[A-Z]{6}\+/, ''); if (!families.has(base)) families.set(base, new Map()); const f = families.get(base); f.set(t.font.key, (f.get(t.font.key) || 0) + t.s.length); }
  for (const f of families.values()) {
    if (f.size < 2) continue;
    const [regular] = [...f].sort((a, b) => b[1] - a[1])[0];
    for (const p of pages) for (const t of p.texts) if (t.font.key === regular) t.font.bold = false;
  }

  // ---- which words are written with a hyphen anywhere?
  const vocabulary = new Set();
  for (const p of pages) for (const t of p.texts) for (const w of t.s.toLowerCase().match(/\p{L}+-\p{L}+/gu) || []) vocabulary.add(w);

  const work = pages.map((p) => {
    const chars = sum(p.texts.map((t) => t.s.length));
    const area = p.width * p.height;
    const big = p.pictures.filter((q) => q.w * q.h > area * 0.6);
    // a photo of a page with no text behind it
    if (big.length && chars < 20) return { ...p, scan: true, lines: [], marks: [] };
    const texts = p.texts.map((t) => ({ ...t }));
    const ocr = big.length > 0 && p.hidden; // a scan with recognised text: keep the text, drop the photo
    const page = { ...p, boxes: p.boxes.map((b) => ({ ...b })), pictures: ocr ? p.pictures.filter((q) => !big.includes(q)) : p.pictures, ocr };
    const art = findArt(page, texts);
    page.boxes = page.boxes.filter((b) => !art.some((a) => inside(b.x + b.w / 2, b.y + b.h / 2, a)));
    const lines = splitAtGutters(buildLines(texts.filter((t) => !art.some((a) => inside(t.x + t.w / 2, t.y - t.size * 0.3, a)))));
    const sideways = texts.filter((t) => t.angle !== 0 && !art.some((a) => inside(t.x, t.y, a, 2)));
    const rules = decorate(page, lines).filter((r) => !art.some((a) => inside((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, a, 1)));
    return { ...page, lines, rules, art, sideways };
  });
  const running = findRunning(work.filter((p) => !p.scan).length === work.length ? work : []);

  // ---- body size: the one most text uses
  const sizes = new Map();
  for (const p of work) for (const l of p.lines) for (const s of l.segs) sizes.set(Math.round(l.size * 2) / 2, (sizes.get(Math.round(l.size * 2) / 2) || 0) + s.text.length);
  const body = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 11;

  // ---- the text's left and right edge, shared by pages of the same size so indents mean the same on each
  const frames = new Map();
  const key = (p) => `${Math.round(p.width)}x${Math.round(p.height)}`;
  for (const k of new Set(work.map(key))) {
    const ls = work.filter((p) => !p.scan && key(p) === k).flatMap((p) => p.lines);
    const first = work.find((p) => key(p) === k);
    if (!ls.length) { frames.set(k, { x0: 72, x1: first.width - 72 }); continue; }
    // left: the outermost position several lines share, so one stray label doesn't move the margin
    const lefts = ls.map((l) => l.x0).sort((a, b) => a - b);
    const need = Math.min(3, Math.ceil(lefts.length / 12) + 1);
    const x0 = lefts.find((v, i) => lefts[i + need - 1] !== undefined && lefts[i + need - 1] - v < 2) ?? lefts[0];
    // right: at least as far as the longest line. Where a line broke, the next word didn't fit, which says how far at most
    const reach = Math.max(...ls.map((l) => l.x1));
    let most = Infinity;
    ls.forEach((l, i) => {
      const next = ls[i + 1];
      if (!next || next.y <= l.y || next.y - l.y > l.size * 2 || Math.abs(next.size - l.size) > 0.6) return;
      const word = next.segs[0].text.trim().split(/\s+/)[0] || '';
      const end = l.x1 + l.size * 0.25 + (word.length / Math.max(1, next.segs[0].text.length)) * (next.segs[0].x1 - next.segs[0].x0);
      if (end > reach + 0.5) most = Math.min(most, end);
    });
    const mirrored = first.width - x0; // most documents have the same margin on both sides
    const shared = ls.filter((l) => reach - l.x1 < 0.8).length >= 3;
    const x1 = shared || mirrored < reach ? reach : mirrored <= most && mirrored - reach < first.width * 0.35 ? mirrored : reach + Math.min(4, (most - reach) / 2);
    frames.set(k, { x0, x1 });
  }

  const result = work.map((p) => (p.scan ? { width: p.width, height: p.height, scan: true, zones: [] } : layoutOf(p, vocabulary, pictures, frames.get(key(p)))));

  // ---- headings: bigger than the body text, ranked by size
  const paragraphs = result.flatMap((p) => p.zones.flatMap((z) => z.cols.flatMap((c) => c.blocks.filter((b) => b.type === 'p'))));
  const textOf = (b) => b.runs.map((r) => r.s || '').join('');
  const bigOnes = paragraphs.filter((b) => !b.list && b.size >= body * 1.13 && b.lineCount <= 3 && textOf(b).length < 200 && /\p{L}/u.test(textOf(b)));
  const ranks = cluster(bigOnes.map((b) => b.size), 0.6).sort((a, b) => b - a).slice(0, 4);
  for (const b of bigOnes) {
    const level = ranks.findIndex((s) => Math.abs(s - b.size) <= 0.9);
    b.heading = level < 0 ? ranks.length : level + 1;
  }
  for (const b of paragraphs) {
    const t = textOf(b).trim();
    if (!b.heading && !b.list && b.lineCount === 1 && b.runs.every((r) => !r.s?.trim() || r.style.bold) && t.length > 2 && t.length < 80 && !/[.,;:]$/.test(t) && !b.tabs.length && b.align !== 'right') b.heading = Math.min(4, ranks.length + 1);
  }
  connectPages(result, running.footer ? Math.min(...running.footer.lines.map((l) => l.line.top)) : 0);
  return { pages: result, running, body };
}

/**
 * A page that ended because it was full simply runs on into the next one, so the Word file can reflow when it's
 * edited or a font is different. A paragraph cut in two by the page end is put back together.
 */
function connectPages(pages, footerTop) {
  const same = (a, b) => Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
  for (let i = 1; i < pages.length; i++) {
    const [a, b] = [pages[i - 1], pages[i]];
    const last = a.zones[a.zones.length - 1];
    if (a.scan || b.scan || !same(a, b) || last?.cols.length !== 1 || b.zones[0]?.cols.length !== 1 || b.floats.length) continue;
    // was there room left for what comes next? Then the page break was put there on purpose
    const deepest = Math.max(...pages.filter((p) => !p.scan && same(p, a)).map((p) => p.content.bottom));
    const usual = a.height - Math.min(72, Math.max(36, a.content.top));
    const limit = Math.max(deepest, footerTop ? Math.min(usual, footerTop - 8) : usual);
    const [next, after] = b.zones[0].cols[0].blocks;
    const size = (q) => (!q ? 0 : q.type === 'p' ? Math.min(q.bottom - q.top, (q.pitch || q.size * 1.2) * 2) : q.type === 'table' ? q.ys[1] - q.ys[0] : q.bottom - q.top);
    if (a.content.bottom < a.height * 0.4 || limit - a.content.bottom > size(next) + (next?.heading ? size(after) : 0) + 14) continue;
    b.flows = true;
    const from = last.cols[0].blocks.at(-1);
    const to = b.zones[0].cols[0].blocks[0];
    if (from?.type !== 'p' || to?.type !== 'p' || from.heading || to.heading || to.list || from.side || to.side) continue;
    if (Math.abs(from.size - to.size) > 0.6 || from.rtl !== to.rtl || from.align === 'center' || to.align === 'center' || to.first > 2 || from.tabs.length || to.tabs.length) continue;
    const end = from.runs.at(-1);
    const start = to.runs[0];
    if (!end?.s || !start?.s) continue;
    const wide = a.frame.x1 - a.frame.x0;
    const running = /^[\p{Ll}\d]/u.test(start.s) || !/[.!?:]["”’)]?\s*$/.test(end.s);
    if (!running || from.endX < a.frame.x1 - wide * 0.15) continue;
    if (/\p{L}-$/u.test(end.s) && /^\p{Ll}/u.test(start.s)) end.s = `${end.s.slice(0, -1)}\u00ad`;
    else if (!/[\s\u2013\u2014/-]$/.test(end.s)) end.s += ' ';
    if (styleKey(end.style) === styleKey(start.style) && end.link === start.link) { end.s += start.s; from.runs.push(...to.runs.slice(1)); } else from.runs.push(...to.runs);
    from.lineCount += to.lineCount;
    from.pitch ||= to.pitch;
    b.joined = to;
    b.zones[0].cols[0].blocks.shift();
  }
}

/** Drawings (charts, logos, diagrams) that Word can only keep as pictures. Also turns tiny dots into bullets. */
function findArt(page, texts) {
  const shapes = [];
  for (const a of page.art) {
    if (a.w < 10 && a.h < 10 && a.w > 1.5 && a.h > 1.5 && a.w / a.h > 0.6 && a.w / a.h < 1.7) {
      // a small drawn dot just left of some text is a bullet
      const t = texts.find((q) => q.angle === 0 && q.x - a.x - a.w > 0 && q.x - a.x - a.w < 30 && a.y + a.h / 2 > q.y - q.size * 0.8 && a.y + a.h / 2 < q.y + q.size * 0.1 && !texts.some((o) => o !== q && Math.abs(o.y - q.y) < 1 && o.x < q.x && o.x > a.x));
      if (t) { texts.push({ ...t, s: '•', x: a.x, w: Math.max(a.w, t.size * 0.35) }); continue; }
    }
    shapes.push({ ...a });
  }
  // bars that stand on the same line (or start at the same edge) and differ in length are a chart, not a table
  const holdsText = (b) => texts.some((t) => inside(t.x + t.w / 2, t.y - t.size * 0.3, b));
  const bars = page.boxes.filter((b) => !white(b.fill) && b.w * b.h < page.width * page.height * 0.2 && !holdsText(b));
  for (const [end, length] of [[(b) => b.y + b.h, (b) => b.h], [(b) => b.x, (b) => b.w]]) {
    for (const v of cluster(bars.map(end), 1)) {
      const same = bars.filter((b) => Math.abs(end(b) - v) < 1.2);
      const sizes = same.map(length);
      if (same.length >= 3 && Math.max(...sizes) > Math.min(...sizes) * 1.1 + 2 && new Set(sizes.map((q) => Math.round(q))).size >= 3) for (const b of same) { shapes.push({ x: b.x, y: b.y, w: b.w, h: b.h }); }
    }
  }
  if (!shapes.length) return [];
  // join shapes that touch, together with the boxes and lines among them
  const extra = [...page.boxes.filter((b) => b.w * b.h < page.width * page.height * 0.5), ...page.rules.map((r) => ({ x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 }))];
  const PAD = 8;
  let groups = shapes.map((s) => ({ ...s, n: 1 }));
  const touch = (a, b, pad = PAD) => overlap(a.x - pad, a.x + a.w + pad, b.x - 0.5, b.x + b.w + 0.5) > 0 && overlap(a.y - pad, a.y + a.h + pad, b.y - 0.5, b.y + b.h + 0.5) > 0;
  const join = (a, b) => { const x = Math.min(a.x, b.x); const y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, n: a.n + (b.n || 0) }; };
  if (groups.length > 4000) return [];
  for (let changed = true; changed; ) {
    changed = false;
    const next = [];
    for (const g of groups) {
      const i = next.findIndex((q) => touch(q, g));
      if (i >= 0) { next[i] = join(next[i], g); changed = true; } else next.push(g);
    }
    groups = next;
    for (const e of extra) {
      if (e.taken) continue;
      const i = groups.findIndex((g) => touch(g, e, g.w > 80 && g.h > 60 ? 14 : PAD)); // a chart's legend sits a little apart
      if (i >= 0) { const grown = join(groups[i], e); if (grown.w * grown.h < page.width * page.height * 0.6) { e.taken = true; groups[i] = grown; changed = true; } }
    }
  }
  // axis labels and other short words right next to a drawing belong to it
  const flat = texts.filter((t) => t.angle === 0);
  for (const g of groups) {
    if (g.w < 40 || g.h < 40) continue;
    for (let pass = 0; pass < 2; pass++) {
      for (const t of flat) {
        if (t.s.trim().length > (g.w > 100 ? 24 : 14) || /^(fig|table|chart|source)/i.test(t.s.trim())) continue;
        const b = { x: t.x, y: t.y - t.size * 0.8, w: t.w, h: t.size };
        if (overlap(g.x - 12, g.x + g.w + 12, b.x, b.x + b.w) <= 0 || overlap(g.y - 12, g.y + g.h + 12, b.y, b.y + b.h) <= 0) continue;
        if (inside(t.x, t.y, g) && inside(t.x + t.w, t.y - t.size * 0.7, g)) continue;
        if (flat.some((o) => o !== t && Math.abs(o.y - t.y) < 2 && !inside(o.x + o.w / 2, o.y, g, 12) && (Math.abs(o.x - t.x - t.w) < 10 || Math.abs(t.x - o.x - o.w) < 10))) continue;
        Object.assign(g, join(g, b));
      }
    }
  }
  const pageChars = sum(texts.map((t) => t.s.length)) || 1;
  return groups.filter((g) => {
    if (g.w < 14 || g.h < 10) return false;
    const within = sum(texts.filter((t) => inside(t.x + t.w / 2, t.y - t.size * 0.3, g)).map((t) => t.s.length));
    // a decoration behind running text isn't worth losing the text for
    return !(within > 400 || (within > 60 && within > pageChars * 0.35) || g.w * g.h > page.width * page.height * 0.7);
  });
}

function layoutOf(p, vocabulary, pictures, frame) {
  const { tables, rest } = findRuledTables(p, p.rules);
  let { lines } = p;
  const kept = [];
  for (const t of tables) {
    const after = fillTable(t, p, lines);
    // a frame around one block of text isn't a table
    if (t.cells.length < 3 && t.cells.filter((c) => c.lines.length).length < 2) { for (const c of t.cells) for (const l of c.lines) after.push(l); after.sort((a, b) => a.y - b.y); lines = after; continue; }
    lines = after;
    for (const c of t.cells) {
      c.sideways = p.sideways.filter((q) => Math.abs(Math.abs(q.angle) - 90) < 3 && inside(q.x, q.y, c, 2));
      if (c.sideways.length) p.sideways = p.sideways.filter((q) => !c.sideways.includes(q));
    }
    kept.push(t);
  }
  const bands = shade(p, lines);

  const things = [
    ...lines.map((l) => ({ x0: l.x0, x1: l.x1, top: l.top, bottom: l.bottom, chars: lineText(l).length, line: l })),
    ...kept.map((t) => ({ x0: t.x, x1: t.x + t.w, top: t.y, bottom: t.y + t.h, chars: 40, table: t })),
  ];
  const photos = pictures ? [...p.pictures.map((q) => ({ ...q })), ...p.art.map((a) => ({ x: a.x - 1.5, y: a.y - 1.5, w: a.w + 3, h: a.h + 3, drawn: true }))].filter((q) => q.w >= 8 && q.h >= 8) : [];
  for (const q of photos) {
    const cell = kept.flatMap((t) => t.cells).find((c) => inside(q.x + q.w / 2, q.y + q.h / 2, c) && q.w < c.w + 6 && q.h < c.h + 6);
    if (cell) { (cell.pictures ||= []).push(q); q.place = 'cell'; continue; }
    const under = lines.some((l) => overlap(l.top, l.bottom, q.y, q.y + q.h) > l.size * 0.4 && overlap(l.x0, l.x1, q.x, q.x + q.w) > (l.x1 - l.x0) * 0.3);
    q.place = under ? 'behind' : 'line';
    if (!under) things.push({ x0: q.x, x1: q.x + q.w, top: q.y, bottom: q.y + q.h, chars: 20, picture: q });
  }
  // lines that stretch over columns: split rows whose halves belong to different columns
  const split = things.flatMap((t) => (t.line && t.line.segs.length > 1 ? t.line.segs.map((s) => { const l = withSegs(t.line, [s]); return { ...t, x0: l.x0, x1: l.x1, chars: s.text.trim().length, line: l, whole: t }; }) : [t]));
  let zones = findZones(split);
  // the parts of a row that ended up in the same column are one line again, with tabs between them
  zones = zones.map((z) => ({
    ...z,
    cols: z.cols.map((c) => {
      const rows = new Map();
      return c.flatMap((t) => {
        if (!t.whole) return [t];
        const first = rows.get(t.whole);
        if (!first) { const joined = { ...t }; rows.set(t.whole, joined); return [joined]; }
        first.line = withSegs(t.whole.line, t.whole.line.segs.filter((s) => first.line.segs.includes(s) || t.line.segs.includes(s)));
        Object.assign(first, { x0: first.line.x0, x1: first.line.x1, chars: first.chars + t.chars });
        return [];
      });
    }),
  }));
  // which zone and column each remaining line across the page belongs to
  const ranges = zones.map((z) => { const all = z.cols.flat(); return [Math.min(...all.map((t) => t.top)), Math.max(...all.map((t) => t.bottom))]; });
  for (const r of rest) {
    let zi = ranges.findIndex(([a, b]) => r.y >= a - 4 && r.y <= b + 4);
    if (zi < 0) zi = Math.max(0, ranges.findLastIndex(([a]) => a <= r.y));
    const spans = (zones[zi]?.cols || []).map((c) => overlap(r.x0, r.x1, Math.min(...c.map((t) => t.x0)), Math.max(...c.map((t) => t.x1))));
    r.owner = `${zi}:${spans.indexOf(Math.max(...spans))}`;
  }

  const content = { top: Math.min(...things.map((t) => t.top), p.height), bottom: Math.max(...things.map((t) => t.bottom), 0) };
  const isRule = (r) => r.x1 - r.x0 > 40;

  const done = zones.map((z, zi) => {
    const single = z.cols.length === 1;
    const cols = z.cols.map((things2, ci) => {
      const x0 = single ? frame.x0 : Math.min(...things2.map((t) => t.x0));
      const x1 = single ? frame.x1 : Math.max(...things2.map((t) => t.x1));
      // a picture with text of its own column next to it keeps its place on the page, and the text runs around it
      const around = things2.filter((t) => t.picture && things2.some((o) => o.line && overlap(o.top, o.bottom, t.top, t.bottom) > o.line.size * 0.7)).map((t) => t.picture);
      for (const q of around) q.place = 'beside';
      const own = things2.filter((t) => t.line).map((t) => t.line).sort((a, b) => a.y - b.y || a.x0 - b.x0);
      const { tables: plain, lines: prose } = findPlainTables(own);
      for (const t of plain) dressPlainTable(t, p, rest);
      // paragraphs never run across a table or picture
      const stops = [...things2.filter((t) => !t.line && t.picture?.place !== 'beside').map((t) => t.top), ...plain.map((t) => t.y)].sort((a, b) => a - b);
      const groups = [];
      for (const l of prose) { const n = stops.filter((s) => s < l.y).length; if (groups[groups.length - 1]?.n === n) groups[groups.length - 1].lines.push(l); else groups.push({ n, lines: [l] }); }
      const blocks = groups.flatMap((g) => buildParagraphs(g.lines, { x0, x1 }, vocabulary, around));
      for (const t of [...things2.filter((q) => q.table).map((q) => q.table), ...plain]) blocks.push(tableBlock(t, vocabulary, x0));
      const rowsOfPictures = [];
      for (const { picture: q } of things2.filter((t) => t.picture?.place === 'line').sort((a, b) => a.picture.x - b.picture.x)) {
        const row = rowsOfPictures.find((r) => overlap(r.top, r.bottom, q.y, q.y + q.h) > Math.min(r.bottom - r.top, q.h) * 0.5);
        if (row) { row.items.push(q); row.top = Math.min(row.top, q.y); row.bottom = Math.max(row.bottom, q.y + q.h); } else rowsOfPictures.push({ type: 'pictures', items: [q], top: q.y, bottom: q.y + q.h, colX0: x0, colX1: x1 });
      }
      blocks.push(...rowsOfPictures);
      for (const r of rest) if (isRule(r) && r.owner === `${zi}:${ci}` && !r.placed) { r.placed = true; blocks.push({ type: 'rule', top: r.y, bottom: r.y, x0: r.x0, x1: r.x1, w: r.w, color: r.color, colX0: x0, colX1: x1 }); }
      blocks.sort((a, b) => a.top - b.top);
      return { x0, x1, blocks };
    });
    if (!z.panel) return { cols };
    // side by side: an invisible table with one row
    const xs = [frame.x0 - 4, ...cols.slice(1).map((c) => c.x0 - 6), Math.max(frame.x1, cols[cols.length - 1].x1) + 4];
    const cells = cols.map((c, i) => {
      return { r: 0, c: i, rs: 1, cs: 1, x: xs[i], y: z.top, w: xs[i + 1] - xs[i], h: z.bottom - z.top, borders: {}, blocks: rebase(c, xs[i] + 4, xs[i + 1] - 4), vAlign: 'top', above: c.blocks.length ? c.blocks[0].top - z.top : 0 };
    });
    return { cols: [{ x0: frame.x0, x1: frame.x1, blocks: [{ type: 'table', top: z.top, bottom: z.bottom, x: xs[0], w: xs[xs.length - 1] - xs[0], xs, ys: [z.top, z.bottom], cells, plain: true, panel: true, indent: xs[0] - frame.x0 }] }] };
  });
  const floats = [...bands.filter((b) => !b.used).slice(0, 80).map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, place: 'behind', fill: b.fill })), ...photos.filter((q) => q.place === 'behind' || q.place === 'beside')];
  if (p.sideways.length) {
    const blocks = p.sideways.map((t) => sidewaysBlock(t, content.bottom));
    if (done.length) done[done.length - 1].cols[done[done.length - 1].cols.length - 1].blocks.push(...blocks);
    else done.push({ cols: [{ x0: 72, x1: p.width - 72, blocks }] });
  }
  return { width: p.width, height: p.height, zones: done, floats, content, frame, ocr: p.ocr };
}

/** Move a column's paragraphs into a wider cell: what was flush right stays flush right. */
function rebase(col, x0, x1) {
  const ps = col.blocks.filter((b) => b.type === 'p');
  const flush = ps.length > 1 && ps.every((b) => Math.abs(b.x1 - col.x1) < 1.5) && ps.some((b) => Math.abs(b.x0 - col.x0) > 4);
  for (const b of ps) {
    if (flush || (b.align === 'right' && ps.length > 1)) { b.align = 'right'; b.right = Math.max(0, x1 - col.x1); b.left = 0; b.first = 0; } else if (b.align === 'left' || b.align === 'justify') b.left += col.x0 - x0;
    else if (b.align === 'center') { b.left = Math.max(0, col.x0 - x0); b.right = Math.max(0, x1 - col.x1); }
  }
  return ps;
}

/** Text drawn at an angle, as a paragraph of its own. */
function sidewaysBlock(t, y = t.y) {
  const style = { font: t.font.name, size: t.size, bold: t.font.bold, italic: t.font.italic, color: t.color, height: t.font.height };
  return { type: 'p', runs: [{ s: t.s.trim(), style }], align: 'left', tabs: [], list: null, left: 0, first: 0, size: t.size, style, pitch: 0, lineCount: 1, top: y + 6, bottom: y + 6 + t.size, y0: y, y1: y, side: true };
}

/**
 * Colored boxes behind text. A box that hugs its words shades them, like a highlighter. Bigger ones are returned,
 * to be placed behind the text as backgrounds.
 */
function shade(p, lines) {
  const boxes = p.boxes.filter((b) => !b.used && b.w * b.h < p.width * p.height * 0.95);
  for (const l of lines) {
    for (const seg of l.segs) {
      for (const r of seg.runs) {
        const hit = boxes.filter((b) => inside(r.x + r.w / 2, l.y - l.size * 0.3, b)).pop(); // the last one drawn is on top
        if (!hit || white(hit.fill)) continue;
        if (hit.h < l.size * 1.9 && hit.x >= seg.x0 - l.size && hit.x + hit.w <= seg.x1 + l.size) { r.style = { ...r.style, shade: hit.fill }; hit.hugs = true; }
      }
    }
  }
  // boxes painted over by a later one don't show
  const covered = (b) => p.boxes.slice(p.boxes.indexOf(b) + 1).some((c) => overlap(b.x, b.x + b.w, c.x, c.x + c.w) > b.w * 0.95 && overlap(b.y, b.y + b.h, c.y, c.y + c.h) > b.h * 0.95);
  return boxes.filter((b) => !b.hugs && !white(b.fill) && b.w * b.h > 60 && !covered(b));
}

/** Lines and colored bands that belong to a table found by alignment. */
function dressPlainTable(t, p, rest) {
  const near = (y) => { let best = 0; t.ys.forEach((v, i) => { if (Math.abs(v - y) < Math.abs(t.ys[best] - y)) best = i; }); return best; };
  for (const r of rest) {
    if (r.placed || r.y < t.y - 8 || r.y > t.y + t.h + 8 || overlap(r.x0, r.x1, t.x, t.x + t.w) < t.w * 0.6) continue;
    r.placed = true;
    const i = near(r.y);
    for (const c of t.cells) { if (c.r === i) c.borders.top = { w: r.w, color: r.color }; if (c.r === i - 1) c.borders.bottom = { w: r.w, color: r.color }; }
    // the table reaches as far as its lines do
    t.x1 = Math.max(t.x1 ?? t.x + t.w, r.x1);
    t.x0 = Math.min(t.x0 ?? t.x, r.x0);
  }
  for (const b of p.boxes) {
    if (b.used || white(b.fill) || overlap(b.x, b.x + b.w, t.x, t.x + t.w) < t.w * 0.7) continue;
    const rows = t.cells.filter((c) => inside(c.x + c.w / 2, c.y + c.h / 2, b, 1) && b.h < c.h * 1.8);
    if (!rows.length) continue;
    b.used = true;
    for (const c of rows) c.fill = b.fill;
    t.x1 = Math.max(t.x1 ?? t.x + t.w, b.x + b.w);
    t.x0 = Math.min(t.x0 ?? t.x, b.x);
  }
  if (t.x0 !== undefined) {
    const [a, b] = [Math.min(t.x, t.x0), Math.max(t.x + t.w, t.x1)];
    t.xs = [a, ...t.xs.slice(1, -1), b];
    for (const c of t.cells) { const right = c.x + c.w; if (c.c === 0) c.x = a; c.w = (c.c === t.xs.length - 2 ? b : right) - c.x; }
    t.x = a;
    t.w = b - a;
  }
}

function tableBlock(t, vocabulary, colX0) {
  const cells = t.cells.map((c) => {
    const ls = c.lines.slice().sort((a, b) => a.y - b.y);
    const pad = 4;
    if (!ls.length && c.sideways?.length) {
      const up = c.sideways[0].angle < 0;
      const rows = c.sideways.sort((a, b) => (up ? a.x - b.x || b.y - a.y : b.x - a.x || a.y - b.y));
      const blocks = rows.map((q) => sidewaysBlock(q));
      return { ...c, lines: undefined, blocks, vAlign: 'center', above: 0, turned: up ? 'btLr' : 'tbRl' };
    }
    const blocks = ls.length ? buildParagraphs(ls, { x0: Math.min(c.x + pad, ...ls.map((l) => l.x0)), x1: Math.max(c.x + c.w - pad, ...ls.map((l) => l.x1)) }, vocabulary) : [];
    if (t.plain && blocks.length === 1 && c.w > 20) {
      // columns found by alignment keep it: numbers to the right, the rest to the left
      const l = ls[0];
      const column = t.cells.filter((q) => q.c === c.c && (q.edge ||= q.lines?.length ? [q.lines[0].x0, q.lines[q.lines.length - 1].x1] : null));
      const spread = (k) => Math.max(...column.map((q) => q.edge[k])) - Math.min(...column.map((q) => q.edge[k]));
      const right = column.length > 1 && spread(1) < 2.5 && spread(0) > 3;
      blocks[0].align = right ? 'right' : 'left';
      blocks[0].left = right ? 0 : Math.max(0, Math.min(...column.map((q) => q.edge[0])) - c.x - pad);
      blocks[0].right = right ? Math.max(0, c.x + c.w - pad - l.x1) : 0;
      blocks[0].first = 0;
    }
    if (c.fill) for (const b of blocks) for (const r of b.runs) if (r.style.shade === c.fill) r.style = { ...r.style, shade: undefined };
    for (const q of c.pictures || []) blocks.push({ type: 'pictures', items: [q], top: q.y, bottom: q.y + q.h, colX0: c.x + pad, colX1: c.x + c.w - pad });
    if (c.pictures) { blocks.sort((a, b) => a.top - b.top); return { ...c, lines: undefined, blocks, vAlign: 'top', above: Math.max(0, blocks[0].top - c.y) }; }
    const height = ls.length ? ls[ls.length - 1].bottom - ls[0].top : 0;
    const above = ls.length ? ls[0].top - c.y : 0;
    const under = ls.length ? c.y + c.h - ls[ls.length - 1].bottom : 0;
    const vAlign = t.plain ? 'center' : !ls.length || c.h < height * 1.4 ? 'top' : Math.abs(above - under) < 4 ? 'center' : above > under + 6 && under < 6 ? 'bottom' : 'top';
    return { ...c, lines: undefined, blocks, vAlign, above: Math.max(0, above) };
  });
  return { type: 'table', top: t.y, bottom: t.y + t.h, x: t.x, w: t.w, xs: t.xs, ys: t.ys, cells, plain: !!t.plain, indent: t.x - colX0 };
}
