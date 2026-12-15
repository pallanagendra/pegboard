// Shared by the PDF tools: page ranges, splitting, names and page sizes. Pure functions, tested in Node.

/**
 * Read a page selection like "1-3, 5, 8-" for a document with `total` pages.
 * Blank or "all" means every page. Returns { pages } (0-based, in the order given) or { error }.
 */
export function parsePages(text, total) {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s || s === 'all') return { pages: Array.from({ length: total }, (_, i) => i) };
  const pages = [];
  for (const raw of s.split(/[,;\s]+/).filter(Boolean)) {
    const token = raw.replace(/[–—]/g, '-');
    let m;
    if ((m = token.match(/^(\d+)$/))) {
      const n = Number(m[1]);
      if (n < 1 || n > total) return { error: outOfRange(n, total) };
      pages.push(n - 1);
    } else if ((m = token.match(/^(\d*)-(\d*)$/)) && (m[1] || m[2])) {
      const a = m[1] ? Number(m[1]) : 1;
      const b = m[2] ? Number(m[2]) : total;
      for (const n of [a, b]) if (n < 1 || n > total) return { error: outOfRange(n, total) };
      const step = a <= b ? 1 : -1; // "5-3" gives 5, 4, 3
      for (let n = a; step > 0 ? n <= b : n >= b; n += step) pages.push(n - 1);
    } else if (token === 'odd' || token === 'even') {
      for (let n = token === 'odd' ? 1 : 2; n <= total; n += 2) pages.push(n - 1);
    } else {
      return { error: `“${raw}” isn’t a page or a range. Use numbers like 1-3, 5.` };
    }
  }
  if (!pages.length) return { error: 'Choose at least one page.' };
  return { pages };
}

function outOfRange(n, total) {
  return n < 1 ? 'Pages start at 1.' : `There’s no page ${n}: this file has ${total} page${total === 1 ? '' : 's'}.`;
}

/** "All 12 pages", "Pages 1–3 and 5 (4 of 12)". */
export function describeSelection(text, total) {
  const r = parsePages(text, total);
  if (r.error) return r.error;
  if (!String(text ?? '').trim() || String(text).trim().toLowerCase() === 'all') return total === 1 ? '1 page' : `All ${total} pages`;
  return `${r.pages.length} of ${total} page${total === 1 ? '' : 's'}`;
}

/** A safe file name ending in .pdf. */
export function pdfName(text, fallback = 'merged') {
  const base = String(text ?? '').trim().replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').slice(0, 120).trim();
  return `${base || fallback}.pdf`;
}

// PDF points: 72 per inch
export const PAGE_SIZES = {
  letter: [612, 792],
  a4: [595.28, 841.89],
};

/**
 * Where an image goes on its page. `size` is 'image' (the page fits the picture, at 96 pixels per inch),
 * 'letter' or 'a4' (turned to match the picture, with a half-inch margin).
 * `margin` is in points; `orientation` is 'auto', 'portrait' or 'landscape'.
 */
export function placeImage(width, height, size = 'letter', { margin = 36, orientation = 'auto' } = {}) {
  if (size === 'image' || !PAGE_SIZES[size]) {
    // 0.75 pt per pixel = 96 ppi; PDF pages max out at 200 inches (14,400 pt)
    const scale = Math.min(0.75, 14400 / Math.max(width, height));
    const w = width * scale;
    const h = height * scale;
    return { pageWidth: w, pageHeight: h, x: 0, y: 0, width: w, height: h };
  }
  let [pw, ph] = PAGE_SIZES[size];
  if (orientation === 'landscape' || (orientation !== 'portrait' && width > height)) [pw, ph] = [ph, pw];
  const scale = Math.min((pw - margin * 2) / width, (ph - margin * 2) / height);
  const w = width * scale;
  const h = height * scale;
  return { pageWidth: pw, pageHeight: ph, x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h };
}

/** Move the item at `from` by `delta` places, returning a new array. */
export function move(list, from, delta) {
  const to = from + delta;
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list.slice();
  const out = list.slice();
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/** Natural A–Z by name, so "scan 2" comes before "scan 10". */
export function sortByName(list) {
  return list.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

// ------------------------------------------------------------------ splitting

/** [0, 1, 2, 4] → "1-3, 5". Counts down too: [4, 3, 2] → "5-3". */
export function formatPages(pages) {
  const out = [];
  for (let i = 0; i < pages.length; ) {
    const step = pages[i + 1] - pages[i];
    let j = i;
    if (step === 1 || step === -1) while (j + 1 < pages.length && pages[j + 1] - pages[j] === step) j++;
    out.push(j === i ? `${pages[i] + 1}` : `${pages[i] + 1}-${pages[j] + 1}`);
    i = j + 1;
  }
  return out.join(', ');
}

/**
 * Which pages go into which file. Returns { parts: [[0-based pages], …] } or { error }.
 *   pick    one new file with the pages in `pages` ("1-3, 5")
 *   ranges  one file per comma-separated part of `pages` ("1-3, 4-6, 7-")
 *   every   a new file every `every` pages
 *   single  one file per page
 */
export function planSplit(mode, total, { pages = '', every = 1 } = {}) {
  if (mode === 'single') return { parts: Array.from({ length: total }, (_, i) => [i]) };
  if (mode === 'every') {
    const n = Math.floor(Number(every));
    if (!(n >= 1)) return { error: 'Enter how many pages each file should have.' };
    const parts = [];
    for (let i = 0; i < total; i += n) parts.push(Array.from({ length: Math.min(n, total - i) }, (_, k) => i + k));
    return { parts };
  }
  const text = String(pages ?? '').trim();
  if (!text) return { error: mode === 'ranges' ? 'Type the pages for each file, for example 1-3, 4-6.' : 'Pick at least one page.' };
  if (mode === 'ranges') {
    const parts = [];
    for (const part of text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)) {
      const r = parsePages(part, total);
      if (r.error) return r;
      parts.push(r.pages);
    }
    return parts.length ? { parts } : { error: 'Type the pages for each file, for example 1-3, 4-6.' };
  }
  const r = parsePages(text, total);
  return r.error ? r : { parts: [r.pages] };
}

/** "report.pdf" + [0, 1, 2] → "report-pages-1-3.pdf"; single pages are padded so files sort in page order. */
export function partName(fileName, pages, total) {
  const base = pdfName(fileName, 'document').replace(/\.pdf$/i, '');
  const pad = String(total).length;
  if (pages.length === 1) return `${base}-page-${String(pages[0] + 1).padStart(pad, '0')}.pdf`;
  const label = formatPages(pages).replace(/, /g, '_');
  return `${base}-pages-${label.length > 40 ? `${label.slice(0, 40).replace(/[-_]\d*$/, '')}-etc` : label}.pdf`;
}

/** "report.pdf", page 3 of 120, "jpg" → "report-page-003.jpg" */
export function pageImageName(fileName, page, total, ext) {
  const base = pdfName(fileName, 'document').replace(/\.pdf$/i, '');
  return total === 1 ? `${base}.${ext}` : `${base}-page-${String(page).padStart(String(total).length, '0')}.${ext}`;
}

// ------------------------------------------------------------------ JPEG files going into a PDF

/**
 * Look through a JPEG's header. Returns null if it isn't one, else { orientation, components, width, height }.
 * `orientation` is the EXIF value (1 = upright).
 */
export function readJpeg(bytes) {
  if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = { orientation: 1, components: 0, width: 0, height: 0 };
  for (let i = 2; i + 4 <= bytes.length; ) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) { i += 1; continue; } // padding
    if (marker === 0xda) break; // image data starts
    const size = view.getUint16(i + 2);
    if (marker === 0xe1 && size > 14 && view.getUint32(i + 4) === 0x45786966) info.orientation = exifOrientation(view, i + 10, i + 2 + size) || 1;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && i + 10 <= bytes.length) {
      info.height = view.getUint16(i + 5);
      info.width = view.getUint16(i + 7);
      info.components = bytes[i + 9];
    }
    i += 2 + size;
  }
  return info.components ? info : null;
}

function exifOrientation(view, start, end) {
  if (start + 8 > end || end > view.byteLength) return 0;
  const little = view.getUint16(start) === 0x4949;
  const ifd = start + view.getUint32(start + 4, little);
  if (ifd + 2 > end) return 0;
  const count = view.getUint16(ifd, little);
  for (let n = 0; n < count; n++) {
    const at = ifd + 2 + n * 12;
    if (at + 12 > end) return 0;
    if (view.getUint16(at, little) === 0x0112) return view.getUint16(at + 8, little);
  }
  return 0;
}

/**
 * The same picture without its EXIF, XMP, Photoshop and comment blocks (camera, date, GPS location).
 * The image data is copied untouched, so nothing is lost in quality.
 */
export function stripJpeg(bytes) {
  if (!readJpeg(bytes)) return bytes;
  const keep = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= bytes.length) {
    const marker = bytes[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0xda) break;
    const size = (bytes[i + 2] << 8) | bytes[i + 3];
    // APP0 (JFIF), APP2 (color profile) and APP14 (Adobe color transform) affect how it looks; the rest is metadata
    const metadata = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && ![0xe0, 0xe2, 0xee].includes(marker));
    if (!metadata) keep.push(bytes.subarray(i, i + 2 + size));
    i += 2 + size;
  }
  keep.push(bytes.subarray(i));
  const out = new Uint8Array(keep.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of keep) { out.set(p, pos); pos += p.length; }
  return out;
}
