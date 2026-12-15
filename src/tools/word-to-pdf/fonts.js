// Which fonts stand in for Word's. The stand-ins have the same letter widths as the originals
// (Carlito = Calibri, Caladea = Cambria, Liberation = Arial, Times New Roman and Courier New),
// so lines and pages break where they do in Word.

const FILES = { sans: 'LiberationSans', serif: 'LiberationSerif', mono: 'LiberationMono', carlito: 'Carlito', caladea: 'Caladea' };
const FALLBACK = 'DejaVuSans-Regular'; // arrows, ticks, math and more scripts

const FAMILIES = [
  ['carlito', /^(calibri|carlito|candara|corbel)/],
  ['caladea', /^(cambria|caladea|georgia|constantia|book antiqua|palatino|bookman)/],
  ['mono', /^(courier|consolas|lucida console|menlo|monaco|cascadia|andale mono|liberation mono|source code|fira (code|mono)|jetbrains|roboto mono|dejavu sans mono|sf mono)|\bmono\b/],
  ['serif', /^(times|garamond|eb garamond|century(?! gothic)|baskerville|didot|minion|goudy|perpetua|rockwell|liberation serif|noto serif|source serif|merriweather|playfair|lora|pt serif|tinos|sitka|charter|cmu|latin modern)|\bserif\b(?<!sans.serif)/],
  ['sans', /^(arial|helvetica|liberation sans|arimo|aptos|segoe|verdana|tahoma|trebuchet|gill sans|franklin|century gothic|open sans|roboto|lato|inter|noto sans|montserrat)/],
];
// the same widths as the original, so nobody needs telling
const EXACT = /^(calibri|carlito|cambria|caladea|arial|helvetica|liberation|arimo|tinos|times new roman|times|courier new|courier)\b(?!.*(narrow|black|rounded))/;
// fonts much wider or narrower than their stand-in
const WIDTH = [[/^verdana/, 1.15], [/^georgia/, 1.05], [/^arial narrow/, 0.82], [/^garamond|^eb garamond/, 0.95], [/^century gothic/, 1.07]];

/** "Segoe UI" → { family: 'sans', exact: false, scale: 1 }. `info` is what the file says about the font. */
export function matchFont(name, info) {
  const n = String(name || 'times new roman').toLowerCase().trim();
  let family = FAMILIES.find(([, re]) => re.test(n))?.[0];
  if (!family) family = info?.pitch === 'fixed' || info?.family === 'modern' ? 'mono' : info?.family === 'roman' ? 'serif' : 'sans';
  return { family, exact: EXACT.test(n), scale: WIDTH.find(([re]) => re.test(n))?.[1] ?? 1 };
}

const suffix = (b, i) => (b && i ? 'BoldItalic' : b ? 'Bold' : i ? 'Italic' : 'Regular');

/**
 * Loads fonts and measures text with them.
 * env = { loadFont(file) → bytes, fontkit, measureText?(text, style) → width in points at 1pt }
 */
export function createFontBook(env, docFonts = new Map(), media = null) {
  const faces = new Map(); // key → face
  const pending = new Map();
  const substituted = new Map(); // "Aptos" → stand-in name
  let drawnAsPictures = false;

  function makeFace(key, bytes, extra = {}) {
    const fk = env.fontkit.create(bytes);
    const upem = fk.unitsPerEm;
    const widths = new Map();
    const has = new Map();
    const hhea = fk.hhea || {};
    return {
      key, bytes, ...extra,
      asc: (hhea.ascent ?? fk.ascent) / upem,
      desc: -(hhea.descent ?? fk.descent) / upem,
      gap: Math.max(0, (hhea.lineGap ?? fk.lineGap ?? 0) / upem),
      has(cp) {
        let v = has.get(cp);
        if (v === undefined) has.set(cp, (v = fk.hasGlyphForCodePoint(cp)));
        return v;
      },
      glyph: (cp) => fk.glyphForCodePoint(cp).id,
      width(cp) {
        let v = widths.get(cp);
        if (v === undefined) widths.set(cp, (v = fk.glyphForCodePoint(cp).advanceWidth / upem));
        return v;
      },
    };
  }

  function load(file) {
    if (!pending.has(file)) {
      pending.set(file, env.loadFont(`${file === FALLBACK ? 'DejaVuSans' : file}.ttf`).then((bytes) => faces.set(file, makeFace(file, bytes))));
    }
    return pending.get(file);
  }

  // ---- fonts saved inside the document (File → Options → Save → Embed fonts)
  async function loadEmbedded(name, b, i) {
    const info = docFonts.get(name.toLowerCase());
    const e = info?.embedded?.[b && i ? 'boldItalic' : b ? 'bold' : i ? 'italic' : 'regular'];
    if (!e || !media) return false;
    const key = `embedded:${name.toLowerCase()}:${suffix(b, i)}`;
    if (faces.has(key)) return true;
    try {
      const bytes = (await media(e.path)).slice();
      const guid = (e.key || '').replace(/[^0-9a-f]/gi, '');
      if (guid.length === 32) {
        const k = guid.match(/../g).map((x) => parseInt(x, 16)).reverse(); // the first 32 bytes are scrambled with this key
        for (let n = 0; n < 32; n++) bytes[n] ^= k[n % 16];
      }
      faces.set(key, makeFace(key, bytes));
      return true;
    } catch {
      return false;
    }
  }

  const faceList = new Map();
  function facesFor(name, b, i) {
    const id = `${name}|${b ? 1 : 0}${i ? 1 : 0}`;
    if (!faceList.has(id)) {
      const m = matchFont(name, docFonts.get(String(name).toLowerCase()));
      const list = [faces.get(`embedded:${String(name).toLowerCase()}:${suffix(b, i)}`), faces.get(`${FILES[m.family]}-${suffix(b, i)}`)];
      const second = m.family === 'caladea' ? 'serif' : m.family === 'carlito' ? 'sans' : null;
      if (second) list.push(faces.get(`${FILES[second]}-${suffix(b, i)}`));
      list.push(faces.get(FALLBACK));
      const embedded = !!list[0];
      faceList.set(id, { list: list.filter(Boolean), scale: embedded ? 1 : m.scale });
    }
    return faceList.get(id);
  }

  return {
    get substituted() { return substituted; },
    get drawnAsPictures() { return drawnAsPictures; },
    faces,

    /** Fetch every font a set of { font, b, i, text } uses. */
    async prepare(uses) {
      const jobs = [];
      let everything = '';
      for (const u of uses) {
        const m = matchFont(u.font, docFonts.get(String(u.font).toLowerCase()));
        jobs.push(
          loadEmbedded(u.font, u.b, u.i).then(async (ok) => {
            if (!ok && !m.exact && u.text.trim() && !/^(symbol|wingdings|webdings)/i.test(u.font)) substituted.set(u.font, { sans: 'Liberation Sans', serif: 'Liberation Serif', mono: 'Liberation Mono', carlito: 'Carlito', caladea: 'Caladea' }[m.family]);
            await load(`${FILES[m.family]}-${suffix(u.b, u.i)}`);
          }),
        );
        everything += u.text;
      }
      await Promise.all(jobs);
      // only fetch the wider-coverage fonts when a letter isn't in the main ones
      const missing = new Set();
      for (const u of uses) {
        const { list } = facesFor(u.font, u.b, u.i);
        for (const ch of u.text) if (!list.some((f) => f.has(ch.codePointAt(0)))) missing.add(u);
      }
      faceList.clear();
      for (const u of missing) {
        const m = matchFont(u.font, docFonts.get(String(u.font).toLowerCase()));
        if (m.family === 'caladea') await load(`${FILES.serif}-${suffix(u.b, u.i)}`);
        if (m.family === 'carlito') await load(`${FILES.sans}-${suffix(u.b, u.i)}`);
      }
      const still = [...missing].some((u) => { const { list } = facesFor(u.font, u.b, u.i); return [...u.text].some((ch) => !list.some((f) => f.has(ch.codePointAt(0)))); });
      faceList.clear();
      if (still) await load(FALLBACK);
      return everything.length;
    },

    /** Ascent, descent and extra leading of a style's main font, per point of size. */
    metrics(name, b, i) {
      const f = facesFor(name, b, i).list[0];
      return { asc: f.asc, desc: f.desc, gap: f.gap };
    },

    /** Cut text into pieces that one font can draw: [{ face | null, s, w }]. `w` is at the given size. */
    shape(text, name, b, i, size, spacing = 0, scale = 1) {
      const { list, scale: fit } = facesFor(name, b, i);
      const stretch = scale * fit;
      const out = [];
      let cur = null;
      for (const ch of text) {
        const cp = ch.codePointAt(0);
        if (cp === 0xad || cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff || (cp >= 0xfe00 && cp <= 0xfe0f && !(cur && !cur.face))) continue;
        let face = needsShaping(cp) ? null : list.find((f) => f.has(cp)) || null;
        let draw = ch;
        if (!face && cp === 0x2011) { face = list[0]; draw = '-'; } // non-breaking hyphen
        if (!face && /\s/.test(ch)) { face = list[0]; draw = ' '; }
        // spaces and punctuation inside Arabic, Hindi… stay with the words around them
        if (face && cur && !cur.face && /[\s\p{M}]/u.test(ch)) face = null;
        if (!cur || cur.face !== face) out.push((cur = { face, s: '', w: 0, stretch }));
        cur.s += draw;
        if (face) cur.w += face.width(draw.codePointAt(0)) * size * stretch + spacing;
      }
      for (const p of out) {
        if (p.face) continue;
        drawnAsPictures = true;
        p.w = env.measureText ? env.measureText(p.s, { family: matchFont(name).family, b, i }) * size : [...p.s].length * size;
      }
      return out;
    },
  };
}

/** Scripts whose letters join or change shape. The browser draws these, because it knows how. */
export function needsShaping(cp) {
  return (cp >= 0x0590 && cp <= 0x08ff) || (cp >= 0x0900 && cp <= 0x109f) || (cp >= 0x1780 && cp <= 0x18af) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff) || cp >= 0x1f000;
}
export const isRtl = (text) => /[֐-ࣿיִ-﷿ﹰ-ﻼ]/.test(text);
export const isWide = (cp) => (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x20000 && cp <= 0x3ffff);
