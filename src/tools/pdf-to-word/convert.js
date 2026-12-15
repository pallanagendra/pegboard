// PDF to Word from start to finish: read each page, work out its structure, fetch the pictures, write the .docx.
import { readPage } from './extract.js';
import { analyze } from './analyze.js';
import { writeDocx } from './docx-write.js';

/**
 * env = { lib: pdf.js, picture(page, spec) → { bytes, ext } | null, tick?(done, total) }
 * `pages` are 0-based page numbers. Returns { bytes, stats, notes }.
 */
export async function convertPdf(pdf, env, { pages, pictures = true, title = '' } = {}) {
  const wanted = pages || Array.from({ length: pdf.numPages }, (_, i) => i);
  const read = [];
  const open = [];
  for (const [n, i] of wanted.entries()) {
    const page = await pdf.getPage(i + 1);
    open.push(page);
    read.push(await readPage(page, env.lib));
    await env.tick?.(n + 1, wanted.length);
  }
  const doc = analyze(read, { pictures });

  let missing = 0;
  for (const [n, p] of doc.pages.entries()) {
    const take = async (spec) => {
      try { return await env.picture(open[n], spec); } catch { missing++; return null; }
    };
    if (p.scan) { p.image = await take({ x: 0, y: 0, w: p.width, h: p.height, whole: true }); continue; }
    for (const f of p.floats) f.image = await take(f);
    for (const z of p.zones) for (const c of z.cols) for (const b of withCells(c.blocks)) if (b.type === 'pictures') for (const q of b.items) q.image = await take(q);
    open[n].cleanup();
  }
  const bytes = await writeDocx(doc, { title });
  return { bytes, ...describe(doc, wanted, missing) };
}

export function describe(doc, wanted, missing = 0) {
  const blocks = doc.pages.flatMap((p) => p.zones.flatMap((z) => z.cols.flatMap((c) => withCells(c.blocks))));
  const scans = doc.pages.map((p, i) => (p.scan ? wanted[i] + 1 : 0)).filter(Boolean);
  const stats = {
    pages: doc.pages.length,
    tables: blocks.filter((b) => b.type === 'table' && !b.panel).length,
    pictures: blocks.reduce((n, b) => n + (b.type === 'pictures' ? b.items.filter((q) => q.image).length : 0), 0) + doc.pages.reduce((n, p) => n + (p.floats || []).filter((f) => f.image).length, 0),
    headings: blocks.filter((b) => b.heading).length,
    words: blocks.reduce((n, b) => n + wordsIn(b), 0),
    scans: scans.length,
  };
  const notes = [];
  if (scans.length === doc.pages.length) notes.push('This PDF is a scan: its pages are photos with no text in them. They’re in the Word file as pictures, so the text can’t be edited.');
  else if (scans.length) notes.push(`Page${scans.length > 1 ? 's' : ''} ${scans.slice(0, 12).join(', ')}${scans.length > 12 ? '…' : ''} ${scans.length > 1 ? 'are scans, so they’re' : 'is a scan, so it’s'} in the Word file as pictures and can’t be edited.`);
  if (doc.pages.some((p) => p.ocr)) notes.push('This is a scan that already had its text recognised. The Word file has that text, not the photo of the page, so check it for misread words.');
  if (missing) notes.push(`${missing === 1 ? 'One picture' : `${missing} pictures`} couldn’t be copied.`);
  return { stats, notes };
}

const wordsIn = (b) => (b.type === 'p' ? (b.runs.map((r) => r.s || ' ').join('').match(/\S+/g) || []).length : 0);
/** Blocks together with those inside their table cells. */
const withCells = (blocks) => blocks.flatMap((b) => (b.type === 'table' ? [b, ...b.cells.flatMap((c) => c.blocks)] : [b]));
