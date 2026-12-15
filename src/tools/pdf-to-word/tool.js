import { convertPdf } from './convert.js';
import { openPdf, closePdf, loadPdfJs, renderPage } from '../../assets/js/pdf-engine.js';
import { encode } from '../../assets/js/image-engine.js';
import { createDocBatch, showNotes } from '../../assets/js/doc-batch.js';
import { isPdf } from '../../assets/js/file-drop.js';
import { readForm, persistForm } from '../../assets/js/ui.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const button = $('[data-download]');
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
persistForm(form, 'pdf-to-word');

// ------------------------------------------------------------------ pictures
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

/** JPG for photos, PNG for drawings and anything see-through. */
async function pack(canvas, { alpha = false, drawing = false } = {}) {
  const png = await encode(canvas, 'image/png');
  if (alpha || drawing) return { bytes: await bytesOf(png), ext: 'png' };
  const jpg = await encode(canvas, 'image/jpeg', 0.88);
  return jpg.size < png.size * 0.8 ? { bytes: await bytesOf(jpg), ext: 'jpg' } : { bytes: await bytesOf(png), ext: 'png' };
}

/** The picture itself as stored in the PDF, or null if pdf.js doesn't have it ready. */
async function storedPicture(page, spec) {
  const store = spec.objId.startsWith('g_') ? page.commonObjs : page.objs;
  const img = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 4000);
    try { store.get(spec.objId, (v) => { clearTimeout(timer); resolve(v); }); } catch { clearTimeout(timer); resolve(null); }
  });
  if (!img) return null;
  const most = Math.max(64, (Math.max(spec.w, spec.h) / 72) * 250); // 250 dots per inch is plenty for paper
  const scale = Math.min(1, most / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  if (!img.bitmap) return null; // raw pixel data: copying it from the drawn page is simpler
  ctx.drawImage(img.bitmap, 0, 0, canvas.width, canvas.height);
  // a small sample says whether any of it is see-through
  const probe = document.createElement('canvas');
  probe.width = probe.height = 32;
  const p = probe.getContext('2d');
  p.drawImage(canvas, 0, 0, 32, 32);
  const alpha = p.getImageData(0, 0, 32, 32).data.some((v, i) => i % 4 === 3 && v < 250);
  return pack(canvas, { alpha });
}

function pictureSource(pdf) {
  let drawn = null; // the last page drawn, as several pictures often come from one page
  return async (page, spec) => {
    if (spec.objId) {
      const own = await storedPicture(page, spec);
      if (own) return own;
    }
    const scale = spec.whole ? 2 : 3;
    if (drawn?.page !== page.pageNumber || drawn.scale !== scale) drawn = { page: page.pageNumber, scale, ...(await renderPage(pdf, page.pageNumber, { scale })) , wanted: scale };
    const k = drawn.canvas.width / page.getViewport({ scale: 1 }).width;
    const x = Math.max(0, Math.floor(spec.x * k));
    const y = Math.max(0, Math.floor(spec.y * k));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.min(drawn.canvas.width - x, Math.ceil(spec.w * k)));
    canvas.height = Math.max(1, Math.min(drawn.canvas.height - y, Math.ceil(spec.h * k)));
    canvas.getContext('2d').drawImage(drawn.canvas, -x, -y);
    return pack(canvas, { drawing: !!spec.drawn });
  };
}

// ------------------------------------------------------------------ the page
let current = null;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const batch = createDocBatch({
  root,
  zipName: 'word-files.zip',
  accepts: (f) => isPdf(f) || 'That isn’t a PDF.',
  async convert(item, progress) {
    const lib = await loadPdfJs();
    let pdf;
    try {
      pdf = await openPdf(new Uint8Array(await item.file.arrayBuffer()), { password: item.password || undefined, fontNames: true });
    } catch (err) {
      if (err.code === 'password' || err.code === 'wrong-password') throw Object.assign(err, { needsPassword: true });
      if (err.code === 'damaged') err.expected = true;
      throw err;
    }
    try {
      const base = item.name.replace(/\.pdf$/i, '') || 'document';
      const r = await convertPdf(pdf, { lib, picture: pictureSource(pdf), tick: (n, total) => progress(`Reading page ${n} of ${total}…`) }, { pictures: readForm(form).pictures, title: base });
      return { blob: new Blob([r.bytes], { type: DOCX }), name: `${base}.docx`, meta: plural(r.stats.pages, 'page'), stats: r.stats, notes: r.notes, label: r.stats.scans === r.stats.pages ? 'scan' : 'pdf' };
    } finally {
      closePdf(pdf);
    }
  },
  onChange(item) {
    current = item;
    const done = item?.status === 'done';
    button.disabled = !done;
    $('[data-total]').textContent = !item ? 'Add a PDF to begin.' : done ? item.result.name : item.status === 'working' ? item.progress : item.status === 'waiting' ? 'Waiting…' : item.error;
    const stats = $('[data-stats]');
    stats.hidden = !done;
    if (done) {
      const s = item.result.stats;
      stats.innerHTML = [['Pages', s.pages], ['Words', s.words], ['Headings', s.headings], ['Tables', s.tables], ['Pictures', s.pictures]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v.toLocaleString()}</dd></div>`).join('');
    }
    showNotes($('[data-notes]'), done ? item.result.notes : []);
  },
});

form.addEventListener('change', () => batch.again());
form.addEventListener('submit', (e) => e.preventDefault());
button.addEventListener('click', () => batch.download(current));
$('[data-sample]').addEventListener('click', async () => {
  const blob = await (await fetch(new URL('../../assets/samples/sample-newsletter.pdf', import.meta.url))).blob();
  batch.add([new File([blob], 'sample-newsletter.pdf', { type: 'application/pdf' })]);
});
$('[data-dropzone]').addEventListener('pointerenter', () => loadPdfJs().catch(() => {}), { once: true });
