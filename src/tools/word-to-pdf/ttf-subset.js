// Cuts a TrueType font down to the letters a document uses, so a PDF carries about 20 KB per font instead of 600.
// Glyph numbers stay the same; unused outlines are emptied. (pdf-lib's own subsetting drops letters from fonts
// such as Carlito, whose outlines aren't padded to even lengths.)

const KEEP = ['OS/2', 'cvt ', 'fpgm', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'post', 'prep'];
const pad4 = (n) => (n + 3) & ~3;

/** `glyphOf(codePoint)` gives a glyph number. Returns new font bytes, or null if this isn't a plain TrueType font. */
export function subsetTrueType(bytes, codePoints, glyphOf) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(0);
  if (version !== 0x00010000 && version !== 0x74727565) return null;
  const tables = new Map();
  for (let i = 0; i < view.getUint16(4); i++) {
    const at = 12 + i * 16;
    tables.set(String.fromCharCode(...bytes.subarray(at, at + 4)), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) });
  }
  const [head, loca, glyf, maxp] = ['head', 'loca', 'glyf', 'maxp'].map((t) => tables.get(t));
  if (!head || !loca || !glyf || !maxp) return null;
  const count = view.getUint16(maxp.offset + 4);
  const long = view.getInt16(head.offset + 50) === 1;
  const start = (g) => (long ? view.getUint32(loca.offset + g * 4) : view.getUint16(loca.offset + g * 2) * 2);

  const map = [...new Set(codePoints)].map((c) => [c, glyphOf(c)]).filter(([, g]) => g > 0 && g < count).sort((a, b) => a[0] - b[0]);
  const wanted = new Set([0, ...map.map(([, g]) => g)]);
  for (const g of wanted) {
    // accented letters are often built from other glyphs, which have to come along
    const from = glyf.offset + start(g);
    if (start(g + 1) <= start(g) || view.getInt16(from) >= 0) continue;
    for (let at = from + 10, more = true; more; ) {
      const flags = view.getUint16(at);
      wanted.add(view.getUint16(at + 2));
      at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      more = !!(flags & 0x20);
    }
  }

  const size = [...wanted].reduce((n, g) => n + pad4(Math.max(0, start(g + 1) - start(g))), 0);
  const newGlyf = new Uint8Array(size);
  const newLoca = new DataView(new ArrayBuffer((count + 1) * 4));
  let pos = 0;
  for (let g = 0; g < count; g++) {
    newLoca.setUint32(g * 4, pos);
    const length = start(g + 1) - start(g);
    if (!wanted.has(g) || length <= 0) continue;
    newGlyf.set(bytes.subarray(glyf.offset + start(g), glyf.offset + start(g + 1)), pos);
    pos += pad4(length);
  }
  newLoca.setUint32(count * 4, pos);

  // a letter → glyph table with only the letters used (format 12)
  const cmap = new DataView(new ArrayBuffer(12 + 16 + map.length * 12));
  cmap.setUint16(2, 1);
  cmap.setUint16(4, 3);
  cmap.setUint16(6, 10);
  cmap.setUint32(8, 12);
  cmap.setUint16(12, 12);
  cmap.setUint32(16, 16 + map.length * 12);
  cmap.setUint32(24, map.length);
  map.forEach(([c, g], i) => { cmap.setUint32(28 + i * 12, c); cmap.setUint32(32 + i * 12, c); cmap.setUint32(36 + i * 12, g); });

  const out = new Map(KEEP.filter((t) => tables.has(t)).map((t) => [t, bytes.slice(tables.get(t).offset, tables.get(t).offset + tables.get(t).length)]));
  new DataView(out.get('head').buffer).setInt16(50, 1); // long offsets
  out.set('cmap', new Uint8Array(cmap.buffer));
  out.set('glyf', newGlyf);
  out.set('loca', new Uint8Array(newLoca.buffer));

  const names = [...out.keys()].sort();
  const total = 12 + names.length * 16 + names.reduce((n, t) => n + pad4(out.get(t).length), 0);
  const file = new Uint8Array(total);
  const dir = new DataView(file.buffer);
  const power = Math.floor(Math.log2(names.length));
  dir.setUint32(0, 0x00010000);
  dir.setUint16(4, names.length);
  dir.setUint16(6, 16 << power);
  dir.setUint16(8, power);
  dir.setUint16(10, (names.length - (1 << power)) * 16);
  let at = 12 + names.length * 16;
  names.forEach((t, i) => {
    const data = out.get(t);
    file.set(data, at);
    let sum = 0;
    for (let k = at; k < at + pad4(data.length); k += 4) sum = (sum + dir.getUint32(k)) >>> 0;
    const e = 12 + i * 16;
    for (let k = 0; k < 4; k++) file[e + k] = t.charCodeAt(k);
    dir.setUint32(e + 4, sum);
    dir.setUint32(e + 8, at);
    dir.setUint32(e + 12, data.length);
    at += pad4(data.length);
  });
  return file;
}
