// Reads a .docx into a plain model: sections of paragraphs and tables with every style already worked out.
// Sizes come out in points. Browser-free, so it's tested in Node.
import { openZip, parseXml, kid, kids, all, textOf } from '../../assets/js/ooxml.js';

const W = 'w:val';
const twip = (v) => (v === undefined || v === null || v === '' ? undefined : /pt$/.test(v) ? parseFloat(v) : /in$/.test(v) ? parseFloat(v) * 72 : /cm$/.test(v) ? (parseFloat(v) * 72) / 2.54 : /mm$/.test(v) ? (parseFloat(v) * 72) / 25.4 : Number(v) / 20);
const emu = (v) => Number(v || 0) / 12700;
const on = (node) => (node ? !['0', 'false', 'off', 'none'].includes(node.attrs[W]) : undefined);
const hex = (v) => (/^[0-9a-f]{6}$/i.test(v || '') ? `#${v.toUpperCase()}` : undefined);
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const HIGHLIGHT = { yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#C0C0C0', black: '#000000', white: '#FFFFFF' };

// Bullets and symbols stored as positions in Microsoft's symbol fonts → the matching Unicode character
const SYMBOLS = {
  symbol: { b7: '•', a7: '♣', a8: '♦', a9: '♥', aa: '♠', ab: '↔', ac: '←', ad: '↑', ae: '→', af: '↓', b0: '°', b1: '±', b3: '≥', b4: '×', b5: '∝', b6: '∂', b8: '÷', b9: '≠', ba: '≡', bb: '≈', bc: '…', a3: '≤', a5: '∞', c5: '⊕', c7: '∩', c8: '∪', ce: '∈', d2: '®', d3: '©', d4: '™', d5: '∏', d6: '√', d7: '⋅', d8: '¬', db: '⇔', de: '⇒', e5: '∑', f2: '∫', '2d': '−' },
  wingdings: { '28': '☎', '2a': '✉', '4a': '☺', '4c': '☹', '6c': '●', '6d': '❍', '6e': '■', '6f': '□', '70': '□', '71': '❑', '72': '❒', '73': '⬧', '74': '⧫', '75': '◆', '76': '❖', '77': '◆', '9f': '•', a0: ' ', a7: '▪', a8: '☐', d8: '➢', dc: '➲', df: '←', e0: '→', e1: '↑', e2: '↓', e8: '➔', f0: '⇨', fb: '✗', fc: '✓', fd: '☒', fe: '☑' },
  'wingdings 2': { '4f': '✗', '50': '✓', '51': '☒', '52': '☑', '53': '☒', '54': '☒', '97': '●', '98': '•', a2: '☐', a3: '☐' },
  'wingdings 3': { '70': '▲', '71': '▼', '72': '△', '73': '▽', '75': '▲', '7d': '▶', '84': '◀' },
  webdings: { '61': '✓', '63': '□', '67': '■', '6e': '●', '72': '✗' },
};
const GREEK = { a: 'α', b: 'β', c: 'χ', d: 'δ', e: 'ε', f: 'φ', g: 'γ', h: 'η', i: 'ι', k: 'κ', l: 'λ', m: 'μ', n: 'ν', o: 'ο', p: 'π', q: 'θ', r: 'ρ', s: 'σ', t: 'τ', u: 'υ', w: 'ω', x: 'ξ', y: 'ψ', z: 'ζ', D: 'Δ', F: 'Φ', G: 'Γ', L: 'Λ', P: 'Π', Q: 'Θ', S: 'Σ', W: 'Ω', X: 'Ξ', Y: 'Ψ' };

/** A character in a symbol font as ordinary Unicode, or the text unchanged for ordinary fonts. */
export function fromSymbolFont(text, font) {
  const name = String(font || '').toLowerCase();
  const table = SYMBOLS[name];
  if (!table) return text.replace(/[-]/g, '•');
  return [...text]
    .map((ch) => {
      const code = ch.codePointAt(0);
      if (code > 0xff && !(code >= 0xf000 && code <= 0xf0ff)) return ch;
      const key = (code & 0xff).toString(16).padStart(2, '0');
      if (table[key]) return table[key];
      const plain = String.fromCharCode(code & 0xff);
      if (name === 'symbol') return GREEK[plain] || plain;
      return plain === ' ' ? ' ' : '•';
    })
    .join('');
}

// ------------------------------------------------------------------ number formats
const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
export function formatNumber(n, format = 'decimal') {
  if (format === 'none') return '';
  if (format === 'lowerRoman' || format === 'upperRoman') {
    let s = '';
    for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; }
    return format === 'upperRoman' ? s.toUpperCase() : s;
  }
  if (format === 'lowerLetter' || format === 'upperLetter') {
    if (n < 1) return '';
    const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26));
    return format === 'upperLetter' ? s.toUpperCase() : s;
  }
  if (format === 'decimalZero') return String(n).padStart(2, '0');
  if (format === 'ordinal') return `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
  if (format === 'numberInDash') return `- ${n} -`;
  return String(n);
}

// ------------------------------------------------------------------ property readers
function readRun(node, theme) {
  if (!node) return {};
  const out = {};
  for (const k of node.kids) {
    const a = k.attrs;
    switch (k.name) {
      case 'w:rFonts': {
        const pick = (slot) => (a[`w:${slot}Theme`] ? theme.font(a[`w:${slot}Theme`]) : undefined) || a[`w:${slot}`];
        out.font = { ...out.font, ...defined({ ascii: pick('ascii'), hAnsi: pick('hAnsi'), ea: pick('eastAsia'), cs: a['w:cstheme'] ? theme.font(a['w:cstheme']) : a['w:cs'] }) };
        break;
      }
      case 'w:sz': out.size = Number(a[W]) / 2; break;
      case 'w:b': out.b = on(k); break;
      case 'w:i': out.i = on(k); break;
      case 'w:caps': out.caps = on(k); break;
      case 'w:smallCaps': out.smallCaps = on(k); break;
      case 'w:strike': out.strike = on(k); break;
      case 'w:dstrike': out.dstrike = on(k); break;
      case 'w:vanish': out.vanish = on(k); break;
      case 'w:rtl': out.rtl = on(k); break;
      case 'w:u': if (a[W]) out.u = a[W] === 'none' ? '' : a[W]; out.uColor = hex(a['w:color']); break;
      case 'w:color': out.color = a[W] === 'auto' ? 'auto' : hex(a[W]) || theme.color(a['w:themeColor']); break;
      case 'w:highlight': out.hl = HIGHLIGHT[a[W]] || ''; break;
      case 'w:shd': out.shd = readShade(k, theme) || ''; break;
      case 'w:vertAlign': out.va = a[W] === 'baseline' ? '' : a[W]; break;
      case 'w:position': out.pos = Number(a[W]) / 2; break;
      case 'w:spacing': out.cs = twip(a[W]) || 0; break;
      case 'w:w': out.scale = (parseFloat(a[W]) || 100) / 100; break;
      default:
    }
  }
  return out;
}

function readShade(node, theme) {
  if (!node) return undefined;
  const fill = node.attrs['w:fill'];
  const pattern = node.attrs[W] || 'clear';
  const back = hex(fill) || (fill === 'auto' || !fill ? theme.color(node.attrs['w:themeFill']) : undefined);
  if (pattern === 'solid') return hex(node.attrs['w:color']) || '#000000';
  const pct = /^pct(\d+)$/.exec(pattern);
  if (pct) {
    const mix = (Number(pct[1]) || 0) / 100;
    const f = hex(node.attrs['w:color']) || '#000000';
    const b = back || '#FFFFFF';
    const ch = (i) => Math.round(parseInt(f.substr(i, 2), 16) * mix + parseInt(b.substr(i, 2), 16) * (1 - mix)).toString(16).padStart(2, '0');
    return `#${ch(1)}${ch(3)}${ch(5)}`.toUpperCase();
  }
  return back;
}

function readBorder(node) {
  if (!node) return undefined;
  const style = node.attrs[W];
  if (!style || style === 'nil' || style === 'none') return null;
  const width = Math.max(0.25, Number(node.attrs['w:sz'] || 4) / 8);
  return { style, width, space: Number(node.attrs['w:space'] || 0), color: hex(node.attrs['w:color']) || '#000000' };
}

function readBorders(node, sides) {
  if (!node) return undefined;
  const out = {};
  for (const [side, ...names] of sides) {
    for (const n of names) {
      const b = readBorder(kid(node, `w:${n}`));
      if (b !== undefined) out[side] = b;
    }
  }
  return out;
}
const BOX = [['top', 'top'], ['left', 'left', 'start'], ['bottom', 'bottom'], ['right', 'right', 'end']];

function readPara(node, theme) {
  if (!node) return {};
  const out = {};
  for (const k of node.kids) {
    const a = k.attrs;
    switch (k.name) {
      case 'w:jc': out.jc = { start: 'left', end: 'right', both: 'justify', distribute: 'justify' }[a[W]] || a[W]; break;
      case 'w:ind':
        out.ind = defined({
          left: twip(a['w:left'] ?? a['w:start']),
          right: twip(a['w:right'] ?? a['w:end']),
          first: a['w:hanging'] !== undefined ? -twip(a['w:hanging']) : twip(a['w:firstLine']),
        });
        break;
      case 'w:spacing':
        out.sp = defined({
          before: ['1', 'true', 'on'].includes(a['w:beforeAutospacing']) ? 14 : twip(a['w:before']),
          after: ['1', 'true', 'on'].includes(a['w:afterAutospacing']) ? 14 : twip(a['w:after']),
          line: a['w:line'] === undefined ? undefined : (a['w:lineRule'] || 'auto') === 'auto' ? Number(a['w:line']) / 240 : twip(a['w:line']),
          rule: a['w:line'] === undefined ? undefined : a['w:lineRule'] || 'auto',
        });
        break;
      case 'w:contextualSpacing': out.contextual = on(k); break;
      case 'w:keepNext': out.keepNext = on(k); break;
      case 'w:keepLines': out.keepLines = on(k); break;
      case 'w:pageBreakBefore': out.pageBreak = on(k); break;
      case 'w:widowControl': out.widow = on(k); break;
      case 'w:bidi': out.bidi = on(k); break;
      case 'w:outlineLvl': out.outline = Number(a[W]); break;
      case 'w:shd': out.shd = readShade(k, theme) || ''; break;
      case 'w:pBdr': out.bdr = readBorders(k, [...BOX, ['between', 'between']]); break;
      case 'w:tabs':
        out.tabs = kids(k, 'w:tab').map((t) => ({ at: twip(t.attrs['w:pos']), type: { start: 'left', end: 'right', num: 'left' }[t.attrs[W]] || t.attrs[W], leader: t.attrs['w:leader'] }));
        break;
      case 'w:numPr': out.num = defined({ id: kid(k, 'w:numId')?.attrs[W], level: kid(k, 'w:ilvl') ? Number(kid(k, 'w:ilvl').attrs[W]) : undefined }); break;
      default:
    }
  }
  return out;
}

const mergeRun = (a, b) => ({ ...a, ...b, font: { ...a.font, ...b.font } });
function mergePara(a, b) {
  const out = { ...a, ...b, ind: { ...a.ind, ...b.ind }, sp: { ...a.sp, ...b.sp }, bdr: { ...a.bdr, ...b.bdr }, num: b.num ? { ...a.num, ...b.num } : a.num };
  if (b.tabs) {
    const clear = new Set(b.tabs.filter((t) => t.type === 'clear').map((t) => t.at));
    const mine = b.tabs.filter((t) => t.type !== 'clear');
    out.tabs = [...(a.tabs || []).filter((t) => !clear.has(t.at) && !mine.some((m) => m.at === t.at)), ...mine].sort((x, y) => x.at - y.at);
  }
  return out;
}

// ------------------------------------------------------------------ theme
function readTheme(xml) {
  const colors = {};
  const fonts = { major: {}, minor: {} };
  if (xml) {
    for (const c of kids(all(xml, 'a:clrScheme')[0])) {
      const v = kids(c)[0];
      colors[c.name.slice(2)] = `#${(v?.attrs.lastClr || v?.attrs.val || '000000').toUpperCase()}`;
    }
    for (const which of ['major', 'minor']) {
      const f = all(xml, `a:${which}Font`)[0];
      fonts[which] = { latin: kid(f, 'a:latin')?.attrs.typeface, ea: kid(f, 'a:ea')?.attrs.typeface, cs: kid(f, 'a:cs')?.attrs.typeface };
    }
  }
  const alias = { tx1: 'dk1', text1: 'dk1', dark1: 'dk1', bg1: 'lt1', background1: 'lt1', light1: 'lt1', tx2: 'dk2', text2: 'dk2', dark2: 'dk2', bg2: 'lt2', background2: 'lt2', light2: 'lt2', hyperlink: 'hlink', followedHyperlink: 'folHlink' };
  return {
    color: (name) => (name ? colors[alias[name] || name] : undefined),
    font(name) {
      const set = /^major/.test(name) ? fonts.major : fonts.minor;
      return (/EastAsia$/.test(name) ? set.ea : /Bidi$/.test(name) ? set.cs : set.latin) || undefined;
    },
  };
}

/** A DrawingML color element (a:solidFill and friends) as "#RRGGBB". */
function drawingColor(fill, theme) {
  const c = kids(fill)[0];
  if (!c) return undefined;
  let rgb = c.name === 'a:srgbClr' ? `#${c.attrs.val}` : c.name === 'a:schemeClr' ? theme.color(c.attrs.val) : c.name === 'a:sysClr' ? `#${c.attrs.lastClr || '000000'}` : { black: '#000000', white: '#FFFFFF', red: '#FF0000', blue: '#0000FF', green: '#008000', yellow: '#FFFF00' }[c.attrs.val];
  if (!rgb || !/^#[0-9a-f]{6}$/i.test(rgb)) return undefined;
  let [r, g, b] = [1, 3, 5].map((i) => parseInt(rgb.substr(i, 2), 16) / 255);
  for (const m of kids(c)) {
    const v = Number(m.attrs.val) / 100000;
    if (m.name === 'a:lumMod' || m.name === 'a:lumOff') {
      // lightness in HSL: scaling toward black or shifting toward white keeps the hue
      const max = Math.max(r, g, b); const min = Math.min(r, g, b); const l = (max + min) / 2;
      const target = Math.min(1, Math.max(0, m.name === 'a:lumMod' ? l * v : l + v));
      const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1) || 1);
      const chroma = (1 - Math.abs(2 * target - 1)) * s;
      const scale = max === min ? 0 : chroma / (max - min);
      [r, g, b] = [r, g, b].map((x) => (x - l) * scale + target);
    } else if (m.name === 'a:shade') [r, g, b] = [r, g, b].map((x) => x * v);
    else if (m.name === 'a:tint') [r, g, b] = [r, g, b].map((x) => x * v + (1 - v));
  }
  rgb = [r, g, b].map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('');
  return `#${rgb.toUpperCase()}`;
}

// ------------------------------------------------------------------ the document
const relsPath = (part) => (part ? part.replace(/([^/]+)$/, '_rels/$1.rels') : '_rels/.rels');
const resolvePath = (part, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const out = part.split('/').slice(0, -1);
  for (const s of target.split('/')) { if (s === '..') out.pop(); else if (s !== '.') out.push(s); }
  return out.join('/');
};

/**
 * Read a .docx from its bytes.
 * Returns { sections, notes, styles…, media(path) } ready for layout, plus `found`: things worth telling the person.
 */
export async function readDocx(bytes) {
  const zip = openZip(bytes);
  const xml = async (name) => { const t = name && (await zip.text(name)); return t ? parseXml(t) : null; };
  const relsOf = async (part) => {
    const out = {};
    for (const r of kids(await xml(relsPath(part)))) out[r.attrs.Id] = { type: (r.attrs.Type || '').split('/').pop(), target: r.attrs.TargetMode === 'External' ? r.attrs.Target : resolvePath(part, r.attrs.Target || ''), external: r.attrs.TargetMode === 'External' };
    return out;
  };
  const packageRels = await relsOf('');
  const main = Object.values(packageRels).find((r) => r.type === 'officeDocument')?.target || 'word/document.xml';
  const document = await xml(main);
  const body = kid(document, 'w:body');
  if (!body) throw new Error('This file isn’t a Word document, or it’s damaged.');
  const rels = await relsOf(main);
  const partOf = (type) => Object.values(rels).find((r) => r.type === type)?.target;
  const [themeXml, stylesXml, numberingXml, settingsXml, fontTable, footXml, endXml] = await Promise.all(['theme', 'styles', 'numbering', 'settings', 'fontTable', 'footnotes', 'endnotes'].map((t) => xml(partOf(t))));

  const found = { charts: 0, oldPictures: 0, trackedChanges: 0, equations: 0 };
  const theme = readTheme(themeXml);

  // ---- styles
  const defaultsNode = kid(stylesXml, 'w:docDefaults');
  const base = {
    run: mergeRun({ size: 10, font: { ascii: 'Times New Roman', hAnsi: 'Times New Roman' } }, readRun(kid(kid(defaultsNode, 'w:rPrDefault'), 'w:rPr'), theme)),
    para: mergePara({ widow: true }, readPara(kid(kid(defaultsNode, 'w:pPrDefault'), 'w:pPr'), theme)),
  };
  const styles = new Map();
  const defaultStyle = {};
  for (const s of kids(stylesXml, 'w:style')) {
    const id = s.attrs['w:styleId'];
    const type = s.attrs['w:type'];
    styles.set(id, { id, type, node: s, basedOn: kid(s, 'w:basedOn')?.attrs[W], name: (kid(s, 'w:name')?.attrs[W] || '').toLowerCase() });
    if (['1', 'true', 'on'].includes(s.attrs['w:default'])) defaultStyle[type] = id;
  }
  const chain = (id) => {
    const out = [];
    for (let s = styles.get(id); s && !out.includes(s); s = styles.get(s.basedOn)) out.unshift(s);
    return out;
  };
  const resolved = new Map();
  /** A style with everything it's based on: { run, para }. */
  function styleProps(id) {
    if (!id || !styles.has(id)) return { run: {}, para: {} };
    if (resolved.has(id)) return resolved.get(id);
    let run = {}; let para = {};
    for (const s of chain(id)) {
      const own = readPara(kid(s.node, 'w:pPr'), theme);
      if (own.num) para = mergePara(para, levelOf({ ...para.num, ...own.num })?.para || {}); // the list's indents come before the style's own
      run = mergeRun(run, readRun(kid(s.node, 'w:rPr'), theme));
      para = mergePara(para, own);
    }
    const out = { run, para };
    resolved.set(id, out);
    return out;
  }

  // ---- lists
  const abstracts = new Map();
  for (const n of kids(numberingXml, 'w:abstractNum')) {
    abstracts.set(n.attrs['w:abstractNumId'], { id: n.attrs['w:abstractNumId'], link: kid(n, 'w:numStyleLink')?.attrs[W], levels: new Map(kids(n, 'w:lvl').map((l) => [Number(l.attrs['w:ilvl']), l])) });
  }
  const nums = new Map();
  for (const n of kids(numberingXml, 'w:num')) {
    const over = new Map(kids(n, 'w:lvlOverride').map((o) => [Number(o.attrs['w:ilvl']), { start: kid(o, 'w:startOverride')?.attrs[W], level: kid(o, 'w:lvl') }]));
    nums.set(n.attrs['w:numId'], { abstract: kid(n, 'w:abstractNumId')?.attrs[W], over, used: new Set() });
  }
  function abstractOf(num) {
    let a = abstracts.get(num?.abstract);
    if (a?.link) {
      const linked = readPara(kid(styles.get(a.link)?.node, 'w:pPr'), theme).num;
      a = abstracts.get(nums.get(linked?.id)?.abstract) || a;
    }
    return a;
  }
  function levelOf(ref) {
    if (!ref?.id || ref.id === '0') return null;
    const num = nums.get(ref.id);
    const abstract = abstractOf(num);
    if (!abstract) return null;
    const level = Math.min(8, ref.level || 0);
    const node = num.over.get(level)?.level || abstract.levels.get(level);
    if (!node) return null;
    return {
      num, abstract, level,
      start: Number(num.over.get(level)?.start ?? kid(node, 'w:start')?.attrs[W] ?? 1),
      format: kid(node, 'w:numFmt')?.attrs[W] || 'decimal',
      text: kid(node, 'w:lvlText')?.attrs[W] ?? '',
      suffix: kid(node, 'w:suff')?.attrs[W] || 'tab',
      align: { start: 'left', end: 'right' }[kid(node, 'w:lvlJc')?.attrs[W]] || kid(node, 'w:lvlJc')?.attrs[W] || 'left',
      legal: on(kid(node, 'w:isLgl')),
      restart: kid(node, 'w:lvlRestart')?.attrs[W],
      para: readPara(kid(node, 'w:pPr'), theme),
      run: readRun(kid(node, 'w:rPr'), theme),
    };
  }
  const counters = new Map(); // abstractNum id → [count per level]
  function nextLabel(ref) {
    const l = levelOf(ref);
    if (!l) return null;
    if (!counters.has(l.abstract.id)) counters.set(l.abstract.id, []);
    const count = counters.get(l.abstract.id);
    const restartHere = l.num.over.get(l.level)?.start !== undefined && !l.num.used.has(l.level);
    l.num.used.add(l.level);
    count[l.level] = count[l.level] === undefined || restartHere ? l.start : count[l.level] + 1;
    for (let i = l.level + 1; i < 9; i++) if (levelOf({ id: ref.id, level: i })?.restart !== '0') count[i] = undefined;
    if (l.format === 'bullet') return { ...l, label: fromSymbolFont(l.text, l.run.font?.ascii || l.run.font?.hAnsi) };
    const label = l.text.replace(/%(\d)/g, (_, d) => {
      const i = Number(d) - 1;
      const other = i === l.level ? l : levelOf({ id: ref.id, level: i });
      if (count[i] === undefined) count[i] = other?.start ?? 1;
      return formatNumber(count[i], l.legal && i !== l.level ? 'decimal' : other?.format);
    });
    return { ...l, label };
  }

  // ---- settings
  const compat = Number(kids(kid(settingsXml, 'w:compat'), 'w:compatSetting').find((c) => c.attrs['w:name'] === 'compatibilityMode')?.attrs[W] || 12);
  const settings = {
    defaultTab: twip(kid(settingsXml, 'w:defaultTabStop')?.attrs[W]) || 36,
    evenOdd: !!on(kid(settingsXml, 'w:evenAndOddHeaders')),
    compat,
    // Word uses the larger of "space after" and the next paragraph's "space before", unless this old option is on
    addSpacing: !!on(kid(kid(settingsXml, 'w:compat'), 'w:doNotUseHTMLParagraphAutoSpacing')),
  };

  // ---- fonts described or embedded in the file
  const fonts = new Map();
  const fontRels = partOf('fontTable') ? await relsOf(partOf('fontTable')) : {};
  for (const f of kids(fontTable, 'w:font')) {
    const embedded = {};
    for (const [slot, name] of [['regular', 'w:embedRegular'], ['bold', 'w:embedBold'], ['italic', 'w:embedItalic'], ['boldItalic', 'w:embedBoldItalic']]) {
      const e = kid(f, name);
      const target = fontRels[e?.attrs['r:id']]?.target;
      if (target) embedded[slot] = { path: target, key: e.attrs['w:fontKey'] };
    }
    fonts.set((f.attrs['w:name'] || '').toLowerCase(), { family: kid(f, 'w:family')?.attrs[W], pitch: kid(f, 'w:pitch')?.attrs[W], embedded });
  }

  // ---------------------------------------------------------------- paragraphs
  /** `scope` carries the part being read (for its links and pictures) and what a table style adds to its cells. */
  function readParagraph(p, scope) {
    const pPr = kid(p, 'w:pPr');
    const direct = readPara(pPr, theme);
    const styleId = kid(pPr, 'w:pStyle')?.attrs[W] && styles.has(kid(pPr, 'w:pStyle').attrs[W]) ? kid(pPr, 'w:pStyle').attrs[W] : defaultStyle.paragraph;
    const style = styleProps(styleId);
    let para = mergePara(mergePara(base.para, scope.table?.para || {}), style.para);
    const numRef = direct.num ? { ...style.para.num, ...direct.num } : style.para.num;
    if (direct.num) para = mergePara(para, levelOf(numRef)?.para || {});
    para = mergePara(para, direct);
    const baseRun = mergeRun(mergeRun(base.run, scope.table?.run || {}), style.run);
    const mark = applyRun(baseRun, style.run, kid(pPr, 'w:rPr'));
    const list = numRef?.id && numRef.id !== '0' ? nextLabel(numRef) : null;
    const styleName = styles.get(styleId)?.name || '';
    const heading = /^heading (\d)$/.exec(styleName);
    const out = { type: 'p', para, mark, styleId, items: [], bookmarks: [], heading: heading ? Number(heading[1]) : para.outline !== undefined && para.outline < 9 ? para.outline + 1 : 0, list: null };
    if (list) out.list = { label: list.label, suffix: list.suffix, align: list.align, run: mergeRun(mark, list.run), bullet: list.format === 'bullet' };
    if (out.list && out.list.run.u && !list.run.u) out.list.run = { ...out.list.run, u: '' };
    readInline(p, out, scope, { baseRun, styleRun: style.run, link: null, fields: [] });
    return out;
  }

  const TOGGLES = ['b', 'i', 'caps', 'smallCaps', 'strike', 'dstrike', 'vanish'];
  function applyRun(baseRun, styleRun, rPr) {
    const own = readRun(rPr, theme);
    const charStyle = kid(rPr, 'w:rStyle')?.attrs[W];
    let out = baseRun;
    if (charStyle && styles.has(charStyle)) {
      const c = { ...styleProps(charStyle).run };
      for (const t of TOGGLES) if (c[t] && styleRun[t]) c[t] = false; // "Strong" inside a bold heading turns bold off, as in Word
      out = mergeRun(out, c);
    }
    return mergeRun(out, own);
  }

  const fieldOf = (instr) => {
    const parts = instr.trim().match(/"[^"]*"|\S+/g) || [];
    const name = (parts[0] || '').toUpperCase();
    const plain = (s) => (s || '').replace(/^"|"$/g, '');
    const flag = (f) => { const i = parts.indexOf(f); return i > 0 ? plain(parts[i + 1]) : undefined; };
    if (['PAGE', 'NUMPAGES', 'SECTIONPAGES'].includes(name)) return { dynamic: name, format: { roman: 'lowerRoman', ROMAN: 'upperRoman', alphabetic: 'lowerLetter', ALPHABETIC: 'upperLetter', Arabic: 'decimal' }[flag('\\*')] };
    if (name === 'PAGEREF') return { dynamic: 'PAGEREF', target: plain(parts[1]) };
    if (name === 'HYPERLINK') {
      const url = parts[1] && !parts[1].startsWith('\\') ? plain(parts[1]) : '';
      const anchor = flag('\\l');
      return { link: url ? { url: anchor ? `${url}#${anchor}` : url } : anchor ? { anchor } : null };
    }
    return {};
  };

  function readInline(node, out, scope, ctx) {
    for (const n of node.kids) {
      if (typeof n !== 'object') continue;
      switch (n.name) {
        case 'w:r': readOneRun(n, out, scope, ctx); break;
        case 'w:hyperlink': {
          const r = scope.rels[n.attrs['r:id']];
          const anchor = n.attrs['w:anchor'];
          const link = r?.external ? { url: anchor ? `${r.target}#${anchor}` : r.target } : anchor ? { anchor } : ctx.link;
          const inner = { ...ctx, link };
          readInline(n, out, scope, inner);
          break;
        }
        case 'w:fldSimple': {
          const f = fieldOf(n.attrs['w:instr'] || '');
          const start = out.items.length;
          readInline(n, out, scope, { ...ctx, link: f.link || ctx.link });
          if (f.dynamic) {
            const shown = out.items.splice(start);
            out.items.push({ t: 'field', ...f, shown: shown.map((i) => i.s || '').join(''), run: shown[0]?.run || ctx.baseRun, link: ctx.link });
          }
          break;
        }
        case 'w:bookmarkStart': if (n.attrs['w:name']) out.items.push({ t: 'mark', name: n.attrs['w:name'] }); break;
        case 'w:del': case 'w:moveFrom': found.trackedChanges++; break;
        case 'w:ins': case 'w:moveTo': found.trackedChanges++; readInline(n, out, scope, ctx); break;
        case 'w:sdt': readInline(kid(n, 'w:sdtContent') || { kids: [] }, out, scope, ctx); break;
        case 'm:oMath': case 'm:oMathPara': {
          const s = mathText(n);
          found.equations++;
          if (s) out.items.push({ t: 'text', s, run: mergeRun(ctx.baseRun, { font: { ascii: 'Cambria Math', hAnsi: 'Cambria Math' } }), link: ctx.link });
          break;
        }
        case 'mc:AlternateContent': readInline(chooseAlternate(n), out, scope, ctx); break;
        case 'w:smartTag': case 'w:customXml': case 'w:dir': case 'w:bdo': readInline(n, out, scope, ctx); break;
        default:
      }
    }
  }

  const KNOWN = new Set(['wps', 'wpg', 'w14', 'wp14', 'w15', 'a14']);
  function chooseAlternate(n) {
    const choice = kids(n, 'mc:Choice').find((c) => (c.attrs.Requires || '').split(/\s+/).every((r) => KNOWN.has(r)));
    return choice || kid(n, 'mc:Fallback') || { kids: [] };
  }

  function readOneRun(r, out, scope, ctx) {
    const rPr = kid(r, 'w:rPr');
    const run = applyRun(ctx.baseRun, ctx.styleRun, rPr);
    const hidden = run.vanish;
    const field = ctx.fields[ctx.fields.length - 1];
    const link = ctx.fields.findLast?.((f) => f.link)?.link || ctx.link;
    const push = (item) => {
      if (hidden) return;
      for (const f of ctx.fields) if (!f.separated) return; // still inside the field's code
      const dynamic = ctx.fields.find((f) => f.dynamic);
      if (dynamic) {
        dynamic.run ||= run;
        dynamic.shown = (dynamic.shown || '') + (item.s || '');
        return;
      }
      out.items.push({ ...item, run, link });
    };
    const walk = (nodes) => {
      for (const n of nodes) {
        if (typeof n !== 'object') continue;
        const a = n.attrs;
        switch (n.name) {
          case 'w:t': {
            let s = textOf(n);
            if (a['xml:space'] !== 'preserve') s = s.trim();
            s = s.replace(/[\r\n\t]+/g, ' ');
            const font = run.font.ascii;
            if (SYMBOLS[String(font).toLowerCase()] || /[-]/.test(s)) s = fromSymbolFont(s, font);
            if (s) push({ t: 'text', s });
            break;
          }
          case 'w:tab': push({ t: 'tab' }); break;
          case 'w:ptab': push({ t: 'tab', to: a['w:alignment'] }); break;
          case 'w:br': push({ t: 'br', kind: a['w:type'] === 'page' || a['w:type'] === 'column' ? a['w:type'] : 'line' }); break;
          case 'w:cr': push({ t: 'br', kind: 'line' }); break;
          case 'w:noBreakHyphen': push({ t: 'text', s: '‑' }); break;
          case 'w:softHyphen': push({ t: 'text', s: '­' }); break;
          case 'w:sym': push({ t: 'text', s: fromSymbolFont(String.fromCharCode(parseInt(a['w:char'], 16) || 0x2022), a['w:font']) }); break;
          case 'w:footnoteReference': case 'w:endnoteReference': {
            const kind = n.name === 'w:footnoteReference' ? 'foot' : 'end';
            if (!on({ attrs: { [W]: a['w:customMarkFollows'] || '0' } })) push({ t: 'note', kind, id: a['w:id'] });
            break;
          }
          case 'w:footnoteRef': case 'w:endnoteRef': push({ t: 'noteNumber' }); break;
          case 'w:ruby': walk(kids(kid(n, 'w:rubyBase')).flatMap((x) => x.kids)); break;
          case 'mc:AlternateContent': walk(chooseAlternate(n).kids); break;
          case 'w:drawing': for (const d of readDrawing(n, scope)) push(d); break;
          case 'w:pict': case 'w:object': for (const d of readVml(n, scope)) push(d); break;
          case 'w:instrText': if (field && !field.separated) field.instr += textOf(n); break;
          case 'w:fldChar': {
            const type = a['w:fldCharType'];
            if (type === 'begin') {
              const f = { instr: '', separated: false };
              const box = kid(kid(n, 'w:ffData'), 'w:checkBox');
              if (box) f.checkbox = on(kid(box, 'w:checked')) ?? on(kid(box, 'w:default')) ?? false;
              ctx.fields.push(f);
            } else if (type === 'separate' && ctx.fields.length) {
              const f = ctx.fields[ctx.fields.length - 1];
              f.separated = true;
              Object.assign(f, fieldOf(f.instr));
            } else if (type === 'end' && ctx.fields.length) {
              const f = ctx.fields.pop();
              if (!f.separated) Object.assign(f, fieldOf(f.instr));
              if (f.checkbox !== undefined) push({ t: 'text', s: f.checkbox ? '☒' : '☐' });
              else if (f.dynamic) {
                const outer = ctx.fields.findLast?.((x) => x.link)?.link || ctx.link;
                if (!hidden) out.items.push({ t: 'field', dynamic: f.dynamic, format: f.format, target: f.target, shown: f.shown, run: f.run || run, link: outer });
              }
            }
            break;
          }
          default:
        }
      }
    };
    walk(r.kids);
  }

  // ---------------------------------------------------------------- pictures, text boxes and shapes
  function readDrawing(drawing, scope) {
    const holder = kid(drawing, 'wp:inline') || kid(drawing, 'wp:anchor');
    if (!holder) return [];
    const extent = kid(holder, 'wp:extent');
    const w = emu(extent?.attrs.cx);
    const h = emu(extent?.attrs.cy);
    const data = kid(kid(holder, 'a:graphic'), 'a:graphicData');
    const parts = readGraphic(data, { x: 0, y: 0, w, h }, scope);
    if (!parts.length) return [];
    if (holder.name === 'wp:inline') return [{ t: 'object', w, h, parts }];
    const pos = (axis) => {
      const p = kid(holder, axis === 'h' ? 'wp:positionH' : 'wp:positionV');
      return { from: p?.attrs.relativeFrom || 'column', align: kid(p, 'wp:align') ? textOf(kid(p, 'wp:align')) : undefined, offset: kid(p, 'wp:posOffset') ? emu(textOf(kid(p, 'wp:posOffset'))) : 0 };
    };
    const wrapNode = kids(holder).find((k) => k.name.startsWith('wp:wrap'));
    const a = holder.attrs;
    return [{
      t: 'float', w, h, parts, hPos: pos('h'), vPos: pos('v'),
      behind: ['1', 'true'].includes(a.behindDoc),
      wrap: { 'wp:wrapSquare': 'square', 'wp:wrapTight': 'square', 'wp:wrapThrough': 'square', 'wp:wrapTopAndBottom': 'topBottom' }[wrapNode?.name] || 'none',
      side: wrapNode?.attrs.wrapText,
      dist: { top: emu(a.distT), bottom: emu(a.distB), left: emu(a.distL), right: emu(a.distR) },
    }];
  }

  function readGraphic(node, box, scope) {
    const out = [];
    for (const n of kids(node)) {
      if (n.name === 'pic:pic') {
        const blip = all(n, 'a:blip')[0];
        const rel = scope.rels[blip?.attrs['r:embed'] || blip?.attrs['r:link']];
        if (!rel || rel.external) continue;
        const src = all(n, 'a:srcRect')[0]?.attrs || {};
        const crop = { l: Number(src.l || 0) / 1e5, t: Number(src.t || 0) / 1e5, r: Number(src.r || 0) / 1e5, b: Number(src.b || 0) / 1e5 };
        const spPr = kid(n, 'pic:spPr');
        out.push({ kind: 'image', ...box, path: rel.target, crop: crop.l || crop.t || crop.r || crop.b ? crop : null, rotate: Number(all(spPr, 'a:xfrm')[0]?.attrs.rot || 0) / 60000, line: readLine(spPr, null) });
      } else if (n.name === 'wps:wsp') {
        const spPr = kid(n, 'wps:spPr');
        const style = kid(n, 'wps:style');
        const solid = kid(spPr, 'a:solidFill');
        const ref = kid(style, 'a:fillRef');
        const fill = solid ? drawingColor(solid, theme) : kid(spPr, 'a:gradFill') ? drawingColor(all(spPr, 'a:gs')[0], theme) : kid(spPr, 'a:noFill') || !ref || ref.attrs.idx === '0' ? undefined : drawingColor(ref, theme);
        const content = kid(kid(n, 'wps:txbx'), 'w:txbxContent');
        const bodyPr = kid(n, 'wps:bodyPr')?.attrs || {};
        const inset = (k, d) => (bodyPr[k] === undefined ? d : emu(bodyPr[k]));
        const fontRef = drawingColor(kid(style, 'a:fontRef'), theme);
        out.push({
          kind: 'shape', ...box, shape: all(spPr, 'a:prstGeom')[0]?.attrs.prst || 'rect', fill, line: readLine(spPr, style),
          rotate: Number(all(spPr, 'a:xfrm')[0]?.attrs.rot || 0) / 60000, flipV: ['1', 'true'].includes(all(spPr, 'a:xfrm')[0]?.attrs.flipV), flipH: ['1', 'true'].includes(all(spPr, 'a:xfrm')[0]?.attrs.flipH),
          blocks: content ? readBlocks(content, { ...scope, table: fontRef ? { run: { color: fontRef }, para: {} } : undefined }) : null,
          inset: { left: inset('lIns', 7.2), top: inset('tIns', 3.6), right: inset('rIns', 7.2), bottom: inset('bIns', 3.6) }, anchor: bodyPr.anchor || 't',
        });
      } else if (n.name === 'wpg:wgp' || n.name === 'wpg:grpSp') {
        const x = all(kid(n, 'wpg:grpSpPr'), 'a:xfrm')[0];
        const off = kid(x, 'a:chOff')?.attrs || { x: 0, y: 0 };
        const ext = kid(x, 'a:chExt')?.attrs;
        const sx = ext && Number(ext.cx) ? box.w / emu(ext.cx) : 1;
        const sy = ext && Number(ext.cy) ? box.h / emu(ext.cy) : 1;
        for (const c of kids(n)) {
          const cx = all(kid(c, 'wps:spPr') || kid(c, 'pic:spPr') || kid(c, 'wpg:grpSpPr'), 'a:xfrm')[0];
          if (!cx) continue;
          const o = kid(cx, 'a:off')?.attrs || { x: 0, y: 0 };
          const e = kid(cx, 'a:ext')?.attrs || { cx: 0, cy: 0 };
          out.push(...readGraphic({ kids: [c] }, { x: box.x + (emu(o.x) - emu(off.x)) * sx, y: box.y + (emu(o.y) - emu(off.y)) * sy, w: emu(e.cx) * sx, h: emu(e.cy) * sy }, scope));
        }
      } else if (n.name === 'c:chart' || n.name.startsWith('dgm:') || /chart/.test(n.name)) {
        found.charts++;
        out.push({ kind: 'missing', ...box, label: 'Chart or diagram (not converted)' });
      }
    }
    return out;
  }

  function readLine(spPr, style) {
    const ln = kid(spPr, 'a:ln');
    if (kid(ln, 'a:noFill')) return null;
    const ref = kid(style, 'a:lnRef');
    const color = kid(ln, 'a:solidFill') ? drawingColor(kid(ln, 'a:solidFill'), theme) : ref && ref.attrs.idx !== '0' ? drawingColor(ref, theme) : undefined;
    if (!color) return null;
    return { color, width: ln?.attrs.w ? emu(ln.attrs.w) : 0.75, dash: !!kid(ln, 'a:prstDash') && kid(ln, 'a:prstDash').attrs.val !== 'solid' };
  }

  const cssLength = (v) => { const m = /^(-?[\d.]+)(pt|in|cm|mm|px)?$/.exec(String(v || '').trim()); return m ? Number(m[1]) * ({ pt: 1, in: 72, cm: 28.3465, mm: 2.83465, px: 0.75 }[m[2]] ?? 1) : 0; };
  /** Older files draw pictures, lines and watermarks with VML. */
  function readVml(node, scope) {
    const out = [];
    for (const s of [...all(node, 'v:shape'), ...all(node, 'v:rect'), ...all(node, 'v:line')]) {
      const css = Object.fromEntries((s.attrs.style || '').split(';').map((p) => p.split(':').map((x) => x.trim())).filter((p) => p.length === 2));
      const w = cssLength(css.width);
      const h = cssLength(css.height);
      const floating = css.position === 'absolute';
      const at = (part) => {
        if (!floating) return { t: 'object', w: part.w, h: part.h, parts: [part] };
        const rel = (k) => ({ page: 'page', margin: 'margin', 'left-margin-area': 'leftMargin' })[css[k]] || (k.endsWith('horizontal-relative') ? 'column' : 'paragraph');
        const align = (k) => (['left', 'center', 'right', 'top', 'bottom'].includes(css[k]) ? css[k] : undefined);
        return { t: 'float', w: part.w, h: part.h, parts: [part], behind: Number(css['z-index'] || 0) < 0, wrap: all(s, 'w10:wrap').some((x) => x.attrs.type === 'square' || x.attrs.type === 'tight') ? 'square' : 'none', dist: { top: 0, bottom: 0, left: 9, right: 9 }, hPos: { from: rel('mso-position-horizontal-relative'), align: align('mso-position-horizontal'), offset: cssLength(css['margin-left']) }, vPos: { from: rel('mso-position-vertical-relative'), align: align('mso-position-vertical'), offset: cssLength(css['margin-top']) } };
      };
      const image = kid(s, 'v:imagedata');
      const path = kid(s, 'v:textpath');
      if (image && w && h) {
        const rel = scope.rels[image.attrs['r:id'] || image.attrs['o:relid']];
        if (rel && !rel.external) out.push(at({ kind: 'image', x: 0, y: 0, w, h, path: rel.target, crop: null, rotate: 0, line: null }));
      } else if (path?.attrs.string && w && h) {
        out.push(at({ kind: 'watermark', x: 0, y: 0, w, h, text: path.attrs.string, rotate: Number(css.rotation || 0), color: /^#[0-9a-f]{6}/i.test(s.attrs.fillcolor || '') ? s.attrs.fillcolor.slice(0, 7) : '#C0C0C0' }));
      } else if (['t', 'true'].includes(s.attrs['o:hr'])) {
        out.push({ t: 'rule', h: h || 1.5, color: /^#[0-9a-f]{6}/i.test(s.attrs.fillcolor || '') ? s.attrs.fillcolor.slice(0, 7) : '#A0A0A0' });
      } else if (kid(s, 'v:textbox') && w && h) {
        const content = kid(kid(s, 'v:textbox'), 'w:txbxContent');
        if (content) out.push(at({ kind: 'shape', shape: 'rect', x: 0, y: 0, w, h, fill: undefined, line: s.attrs.stroked === 'f' ? null : { color: '#000000', width: 0.75 }, rotate: 0, blocks: readBlocks(content, { ...scope, table: undefined }), inset: { left: 7.2, top: 3.6, right: 7.2, bottom: 3.6 }, anchor: 't' }));
      }
    }
    return out;
  }

  /** An equation written on one line: fractions as a/b, powers and indices as Unicode where possible. */
  function mathText(n) {
    const part = (x, name) => mathText(kid(x, name) || { kids: [] });
    const group = (s) => (/^[\p{L}\p{N}.]*$/u.test(s) ? s : `(${s})`);
    return (n.kids || [])
      .map((k) => {
        if (typeof k !== 'object') return '';
        switch (k.name) {
          case 'm:t': return textOf(k);
          case 'm:f': return `${group(part(k, 'm:num'))}/${group(part(k, 'm:den'))}`;
          case 'm:sSup': return part(k, 'm:e') + raise(part(k, 'm:sup'));
          case 'm:sSub': return part(k, 'm:e') + lower(part(k, 'm:sub'));
          case 'm:sSubSup': return part(k, 'm:e') + lower(part(k, 'm:sub')) + raise(part(k, 'm:sup'));
          case 'm:rad': return `${raise(part(k, 'm:deg'))}√${group(part(k, 'm:e'))}`;
          case 'm:d': return `(${kids(k, 'm:e').map(mathText).join(', ')})`;
          case 'm:nary': return `${kid(kid(k, 'm:naryPr'), 'm:chr')?.attrs['m:val'] || '∫'}${lower(part(k, 'm:sub'))}${raise(part(k, 'm:sup'))} ${part(k, 'm:e')}`;
          default: return k.name.endsWith('Pr') ? '' : mathText(k);
        }
      })
      .join('');
  }
  const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', n: 'ⁿ' };
  const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋' };
  const raise = (s) => (!s ? '' : [...s].every((c) => SUP[c]) ? [...s].map((c) => SUP[c]).join('') : `^${s.length > 1 ? `(${s})` : s}`);
  const lower = (s) => (!s ? '' : [...s].every((c) => SUB[c]) ? [...s].map((c) => SUB[c]).join('') : `_${s.length > 1 ? `(${s})` : s}`);

  // ---------------------------------------------------------------- tables
  const tableSides = [...BOX, ['insideH', 'insideH'], ['insideV', 'insideV']];
  const readMargins = (node) => (node ? defined({ top: twip(kid(node, 'w:top')?.attrs['w:w']), left: twip((kid(node, 'w:left') || kid(node, 'w:start'))?.attrs['w:w']), bottom: twip(kid(node, 'w:bottom')?.attrs['w:w']), right: twip((kid(node, 'w:right') || kid(node, 'w:end'))?.attrs['w:w']) }) : {});
  const readWidth = (node) => {
    if (!node) return null;
    const v = node.attrs['w:w'];
    const type = node.attrs['w:type'] || 'dxa';
    if (type === 'pct' || /%$/.test(v)) return { pct: /%$/.test(v) ? parseFloat(v) / 100 : Number(v) / 5000 };
    return type === 'dxa' && Number(v) > 0 ? { pt: Number(v) / 20 } : null;
  };

  function readTable(tbl, scope) {
    const tblPr = kid(tbl, 'w:tblPr');
    const styleId = kid(tblPr, 'w:tblStyle')?.attrs[W] || defaultStyle.table;
    const layers = chain(styleId);
    let borders = {};
    let margins = { top: 0, left: 5.4, bottom: 0, right: 5.4 };
    let indent;
    let jc;
    let bandRows = 1;
    const conditions = new Map(); // "firstRow" → [tblStylePr nodes, oldest first]
    const whole = { run: {}, para: {}, shd: undefined };
    for (const s of layers) {
      const sp = kid(s.node, 'w:tblPr');
      borders = { ...borders, ...readBorders(kid(sp, 'w:tblBorders'), tableSides) };
      margins = { ...margins, ...readMargins(kid(sp, 'w:tblCellMar')) };
      indent = twip(kid(sp, 'w:tblInd')?.attrs['w:w']) ?? indent;
      jc = kid(sp, 'w:jc')?.attrs[W] ?? jc;
      bandRows = Number(kid(sp, 'w:tblStyleRowBandSize')?.attrs[W] || bandRows);
      whole.run = mergeRun(whole.run, readRun(kid(s.node, 'w:rPr'), theme));
      whole.para = mergePara(whole.para, readPara(kid(s.node, 'w:pPr'), theme));
      whole.shd = readShade(kid(kid(s.node, 'w:tcPr'), 'w:shd'), theme) ?? whole.shd;
      for (const c of kids(s.node, 'w:tblStylePr')) {
        const type = c.attrs['w:type'];
        conditions.set(type, [...(conditions.get(type) || []), c]);
      }
    }
    borders = { ...borders, ...readBorders(kid(tblPr, 'w:tblBorders'), tableSides) };
    margins = { ...margins, ...readMargins(kid(tblPr, 'w:tblCellMar')) };
    indent = twip(kid(tblPr, 'w:tblInd')?.attrs['w:w']) ?? indent ?? 0;
    jc = kid(tblPr, 'w:jc')?.attrs[W] ?? jc;
    const floating = kid(tblPr, 'w:tblpPr');
    if (floating && !jc) jc = floating.attrs['w:tblpXSpec'];
    const look = kid(tblPr, 'w:tblLook')?.attrs || {};
    const bits = parseInt(look[W] || '0', 16);
    const flag = (name, bit) => (look[`w:${name}`] !== undefined ? ['1', 'true'].includes(look[`w:${name}`]) : !!(bits & bit));
    const has = { firstRow: flag('firstRow', 0x20), lastRow: flag('lastRow', 0x40), firstCol: flag('firstColumn', 0x80), lastCol: flag('lastColumn', 0x100), hBand: !flag('noHBand', 0x200), vBand: !flag('noVBand', 0x400) };

    const collect = (node, name, out = []) => {
      for (const k of kids(node)) {
        if (k.name === name) out.push(k);
        else if (['w:sdt', 'w:sdtContent', 'w:customXml', 'w:ins'].includes(k.name)) collect(k, name, out);
      }
      return out;
    };
    const grid = kids(kid(tbl, 'w:tblGrid'), 'w:gridCol').map((g) => twip(g.attrs['w:w']) || 0);
    const trs = collect(tbl, 'w:tr');
    const rows = trs.map((tr, r) => {
      const trPr = kid(tr, 'w:trPr');
      const skip = Number(kid(trPr, 'w:gridBefore')?.attrs[W] || 0);
      const tcs = collect(tr, 'w:tc');
      const columns = tcs.reduce((n, tc) => n + Number(kid(kid(tc, 'w:tcPr'), 'w:gridSpan')?.attrs[W] || 1), skip);
      let col = skip;
      const cells = tcs.map((tc) => {
        const tcPr = kid(tc, 'w:tcPr');
        const span = Number(kid(tcPr, 'w:gridSpan')?.attrs[W] || 1);
        const applies = [];
        const dataRow = r - (has.firstRow ? 1 : 0);
        const dataCol = col - (has.firstCol ? 1 : 0);
        if (has.vBand && dataCol >= 0) applies.push(dataCol % 2 ? 'band2Vert' : 'band1Vert');
        if (has.hBand && dataRow >= 0) applies.push(Math.floor(dataRow / bandRows) % 2 ? 'band2Horz' : 'band1Horz');
        if (has.lastCol && col + span >= columns) applies.push('lastCol');
        if (has.firstCol && col === 0) applies.push('firstCol');
        if (has.lastRow && r === trs.length - 1) applies.push('lastRow');
        if (has.firstRow && r === 0) applies.push('firstRow');
        let run = whole.run; let para = whole.para; let shd = whole.shd; let own = {}; let vAlign;
        for (const type of applies) {
          for (const c of conditions.get(type) || []) {
            run = mergeRun(run, readRun(kid(c, 'w:rPr'), theme));
            para = mergePara(para, readPara(kid(c, 'w:pPr'), theme));
            const cp = kid(c, 'w:tcPr');
            shd = readShade(kid(cp, 'w:shd'), theme) ?? shd;
            own = { ...own, ...readBorders(kid(cp, 'w:tcBorders'), tableSides) };
            vAlign = kid(cp, 'w:vAlign')?.attrs[W] ?? vAlign;
          }
        }
        // a style's "inside" borders apply between cells; keep only the ones this cell actually has
        const inner = own;
        own = defined({ top: inner.top, bottom: inner.bottom, left: inner.left, right: inner.right });
        if (inner.insideV !== undefined) { if (col > 0) own.left ??= inner.insideV; if (col + span < columns) own.right ??= inner.insideV; }
        own = { ...own, ...readBorders(kid(tcPr, 'w:tcBorders'), tableSides) };
        const merge = kid(tcPr, 'w:vMerge');
        const shade = kid(tcPr, 'w:shd');
        const cell = {
          col, span, vMerge: merge ? (merge.attrs[W] === 'restart' ? 'start' : 'continue') : null,
          shd: shade ? readShade(shade, theme) : shd,
          borders: own,
          margins: { ...margins, ...readMargins(kid(tcPr, 'w:tcMar')) },
          vAlign: kid(tcPr, 'w:vAlign')?.attrs[W] ?? vAlign ?? 'top',
          width: readWidth(kid(tcPr, 'w:tcW')),
          turned: ['btLr', 'tbRl'].includes(kid(tcPr, 'w:textDirection')?.attrs[W]) ? kid(tcPr, 'w:textDirection').attrs[W] : null,
          blocks: readBlocks(tc, { ...scope, table: { run, para } }),
        };
        col += span;
        return cell;
      });
      const height = kid(trPr, 'w:trHeight');
      return { cells, height: height ? twip(height.attrs[W]) || 0 : 0, exact: height?.attrs['w:hRule'] === 'exact', header: !!on(kid(trPr, 'w:tblHeader')), cantSplit: !!on(kid(trPr, 'w:cantSplit')) };
    });
    return { type: 'tbl', grid, rows, borders, margins, indent, jc: { start: 'left', end: 'right' }[jc] || jc || 'left', width: readWidth(kid(tblPr, 'w:tblW')), fixed: kid(tblPr, 'w:tblLayout')?.attrs['w:type'] === 'fixed', bidi: !!on(kid(tblPr, 'w:bidiVisual')) };
  }

  // ---------------------------------------------------------------- blocks and sections
  function readBlocks(node, scope) {
    const out = [];
    for (const n of kids(node)) {
      if (n.name === 'w:p') {
        const p = readParagraph(n, scope);
        out.push(p);
        const sect = kid(kid(n, 'w:pPr'), 'w:sectPr');
        if (sect) out.push({ type: 'section', node: sect });
      } else if (n.name === 'w:tbl') out.push(readTable(n, scope));
      else if (n.name === 'w:sdt') out.push(...readBlocks(kid(n, 'w:sdtContent') || { kids: [] }, scope));
      else if (n.name === 'w:ins' || n.name === 'w:customXml' || n.name === 'w:moveTo') out.push(...readBlocks(n, scope));
      else if (n.name === 'mc:AlternateContent') out.push(...readBlocks(chooseAlternate(n), scope));
      else if (n.name === 'm:oMathPara') out.push(readParagraph({ kids: [n] }, scope));
    }
    return out;
  }

  // headers and footers are read once per part
  const parts = new Map();
  async function readPart(path) {
    if (!path) return null;
    if (!parts.has(path)) {
      const node = await xml(path);
      parts.set(path, node ? readBlocks(node, { rels: await relsOf(path) }) : null);
    }
    return parts.get(path);
  }

  async function readSection(node, previous) {
    const size = kid(node, 'w:pgSz')?.attrs || {};
    const m = kid(node, 'w:pgMar')?.attrs || {};
    const cols = kid(node, 'w:cols');
    const num = kid(node, 'w:pgNumType')?.attrs || {};
    const section = {
      width: twip(size['w:w']) || 612, height: twip(size['w:h']) || 792,
      margin: { top: twip(m['w:top']) ?? 72, right: twip(m['w:right']) ?? 72, bottom: twip(m['w:bottom']) ?? 72, left: (twip(m['w:left']) ?? 72) + (twip(m['w:gutter']) || 0), header: twip(m['w:header']) ?? 36, footer: twip(m['w:footer']) ?? 36 },
      start: kid(node, 'w:type')?.attrs[W] || 'nextPage',
      titlePage: !!on(kid(node, 'w:titlePg')),
      cols: { count: Math.max(1, Number(cols?.attrs['w:num'] || 1)), space: twip(cols?.attrs['w:space']) ?? 36, line: ['1', 'true'].includes(cols?.attrs['w:sep']), list: cols && cols.attrs['w:equalWidth'] === '0' ? kids(cols, 'w:col').map((c) => ({ w: twip(c.attrs['w:w']), space: twip(c.attrs['w:space']) || 0 })) : null },
      pageStart: num['w:start'] === undefined ? null : Number(num['w:start']),
      pageFormat: num['w:fmt'] || 'decimal',
      vAlign: kid(node, 'w:vAlign')?.attrs[W] || 'top',
      border: readBorders(kid(node, 'w:pgBorders'), BOX),
      headers: { ...previous?.headers }, footers: { ...previous?.footers },
      blocks: [],
    };
    for (const k of kids(node)) {
      const into = k.name === 'w:headerReference' ? section.headers : k.name === 'w:footerReference' ? section.footers : null;
      if (into) into[k.attrs['w:type'] || 'default'] = await readPart(rels[k.attrs['r:id']]?.target);
    }
    return section;
  }

  const flat = readBlocks(body, { rels });
  const sections = [];
  let pending = [];
  for (const b of flat) {
    if (b.type !== 'section') { pending.push(b); continue; }
    // a paragraph that only holds a section break takes no room of its own
    const holder = pending[pending.length - 1];
    if (pending.length > 1 && holder.type === 'p' && !holder.items.length && !holder.list) pending.pop();
    const s = await readSection(b.node, sections[sections.length - 1]);
    s.blocks = pending;
    pending = [];
    sections.push(s);
  }
  const last = await readSection(kid(body, 'w:sectPr') || { kids: [] }, sections[sections.length - 1]);
  last.blocks = pending;
  sections.push(last);

  const notes = { foot: new Map(), end: new Map() };
  for (const [key, node, name, type] of [['foot', footXml, 'w:footnote', 'footnotes'], ['end', endXml, 'w:endnote', 'endnotes']]) {
    const noteRels = node ? await relsOf(partOf(type)) : {};
    for (const n of kids(node, name)) {
      if (n.attrs['w:type'] && n.attrs['w:type'] !== 'normal') continue;
      notes[key].set(n.attrs['w:id'], readBlocks(n, { rels: noteRels }));
    }
  }

  let title = '';
  const core = Object.values(packageRels).find((r) => r.type === 'core-properties')?.target;
  const coreXml = await xml(core);
  if (coreXml) title = textOf(kids(coreXml).find((k) => /title$/.test(k.name)) || { kids: [] }).trim();

  return { sections, notes, settings, fonts, found, title, media: (path) => zip.bytes(path) };
}
