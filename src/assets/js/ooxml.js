// Reading Office files (.docx): a ZIP reader and a small XML parser. No third-party code; runs in browsers and Node.

const MAX_UNPACKED = 600 * 1024 * 1024; // stop before a broken or hostile file fills the memory

/**
 * Open a ZIP from its bytes. Returns { names, has(name), bytes(name), text(name) }.
 * Entries are unpacked when asked for, with the browser's own decompressor.
 */
export function openZip(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This file isn’t a Word document, or it’s damaged.');
  const entries = new Map();
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let n = 0; n < count && at + 46 <= data.length; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, '/');
    entries.set(name, {
      method: view.getUint16(at + 10, true),
      packed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      at: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  let unpacked = 0;
  const bytes = async (name) => {
    const e = entries.get(name);
    if (!e) return null;
    unpacked += e.size;
    if (unpacked > MAX_UNPACKED) throw new Error('This document is too large to open in a browser.');
    const start = e.at + 30 + view.getUint16(e.at + 26, true) + view.getUint16(e.at + 28, true);
    const raw = data.subarray(start, start + e.packed);
    if (e.method === 0) return raw;
    if (e.method !== 8) throw new Error('This document is packed in a way this tool can’t read.');
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser is too old to open Word documents. Update it and try again.');
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    bytes,
    async text(name) {
      const b = await bytes(name);
      if (!b) return null;
      if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
      return new TextDecoder().decode(b);
    },
  };
}

// The prefixes used in this code. Files may use others, so names are translated by namespace address.
const PREFIXES = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
  'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram': 'dgm',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) =>
  s.includes('&')
    ? s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
        if (e[0] !== '#') return ENTITIES[e] ?? all;
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
    : s;

/** Parse XML into nested { name, attrs, kids } nodes; text is a plain string among `kids`. */
export function parseXml(text) {
  const root = { name: '', attrs: {}, kids: [] };
  const stack = [root];
  const spaces = [{}]; // prefix → our prefix, per open element
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    const top = stack[stack.length - 1];
    if (lt > i && stack.length > 1) top.kids.push(decode(text.slice(i, lt)));
    if (text.startsWith('<!--', lt)) { i = text.indexOf('-->', lt) + 3; if (i < 3) break; continue; }
    if (text.startsWith('<![CDATA[', lt)) {
      const close = text.indexOf(']]>', lt);
      if (close < 0) break;
      top.kids.push(text.slice(lt + 9, close));
      i = close + 3;
      continue;
    }
    if (text[lt + 1] === '?' || text[lt + 1] === '!') { i = text.indexOf('>', lt) + 1; if (!i) break; continue; }
    if (text[lt + 1] === '/') {
      i = text.indexOf('>', lt) + 1;
      if (stack.length > 1) { stack.pop(); spaces.pop(); }
      if (!i) break;
      continue;
    }
    // a tag; ">" may appear inside quoted values
    let gt = lt + 1;
    for (let quote = ''; gt < text.length; gt++) {
      const c = text[gt];
      if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    const closed = text[gt - 1] === '/';
    const body = text.slice(lt + 1, closed ? gt - 1 : gt);
    const nameEnd = body.search(/[\s]/);
    const raw = nameEnd < 0 ? body : body.slice(0, nameEnd);
    let map = spaces[spaces.length - 1];
    const pairs = [];
    if (nameEnd >= 0) {
      for (const m of body.slice(nameEnd).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const value = decode(m[2] ?? m[3]);
        if (m[1].startsWith('xmlns')) {
          const prefix = m[1].slice(6);
          const ours = PREFIXES[value];
          if (map[prefix] !== (ours ?? prefix)) map = { ...map, [prefix]: ours ?? prefix };
        } else pairs.push([m[1], value]);
      }
    }
    const rename = (n, isAttr) => {
      const c = n.indexOf(':');
      if (c < 0) return isAttr || !map[''] ? n : `${map['']}:${n}`;
      const p = map[n.slice(0, c)];
      return p ? `${p}:${n.slice(c + 1)}` : n;
    };
    const node = { name: rename(raw), attrs: {}, kids: [] };
    for (const [k, v] of pairs) node.attrs[rename(k, true)] = v;
    top.kids.push(node);
    if (!closed) { stack.push(node); spaces.push(map); }
    i = gt + 1;
  }
  return root.kids.find((k) => typeof k === 'object') || root;
}

// ------------------------------------------------------------------ finding things in the tree
export const kid = (node, name) => node?.kids.find((k) => k.name === name) || null;
export const kids = (node, name) => (node ? node.kids.filter((k) => (name ? k.name === name : typeof k === 'object')) : []);
export const textOf = (node) => (typeof node === 'string' ? node : node.kids.map(textOf).join(''));
/** Every descendant with this name, in document order. */
export function all(node, name, out = []) {
  for (const k of node?.kids || []) {
    if (typeof k !== 'object') continue;
    if (k.name === name) out.push(k);
    all(k, name, out);
  }
  return out;
}

/** What kind of file is this really? 'docx' | 'old' (.doc or password-protected) | 'rtf' | 'other' */
export function sniffDocument(bytes) {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return 'docx';
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    // "EncryptedPackage" in UTF-16: a .docx saved with a password is wrapped in the old container
    const needle = [...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]);
    outer: for (let i = 0; i < bytes.length - needle.length; i += 2) {
      for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
      return 'locked';
    }
    return 'old';
  }
  if (bytes[0] === 0x7b && bytes[1] === 0x5c && bytes[2] === 0x72 && bytes[3] === 0x74) return 'rtf';
  return 'other';
}
