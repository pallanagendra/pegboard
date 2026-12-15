import { convertDocx, DocumentError } from './convert.js';
import { isRtl } from './fonts.js';
import { pdfName, readJpeg, stripJpeg } from '../../assets/js/pdf-core.js';
import { createDocBatch, showNotes } from '../../assets/js/doc-batch.js';
import { createViewer } from '../../assets/js/pdf-viewer.js';
import { loadPdfJs } from '../../assets/js/pdf-engine.js';
import { reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const FONTS = new URL('../../assets/fonts/documents-1/', import.meta.url);

// ------------------------------------------------------------------ what the converter needs from the browser
const fontFiles = new Map();
function loadFont(file) {
  if (!fontFiles.has(file)) {
    fontFiles.set(
      file,
      fetch(new URL(file, FONTS))
        .then((r) => { if (!r.ok) throw new Error(); return r.arrayBuffer(); })
        .then((b) => new Uint8Array(b))
        .catch(() => {
          fontFiles.delete(file);
          throw Object.assign(new Error('The fonts didn’t download. Check your connection and try again.'), { expected: true });
        }),
    );
  }
  return fontFiles.get(file);
}

const toPng = (canvas) => new Promise((resolve, reject) => canvas.toBlob(async (b) => (b ? resolve(new Uint8Array(await b.arrayBuffer())) : reject(new Error('This browser couldn’t create a picture.'))), 'image/png'));

/** A picture from the document in a form PDFs can hold, or null when browsers can't open it (EMF, WMF, TIFF). */
async function image(path, bytes) {
  if (readJpeg(bytes)) return { jpg: stripJpeg(bytes) };
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes.length < 3_000_000) return { png: bytes };
  const type = /\.svg$/i.test(path) ? 'image/svg+xml' : '';
  try {
    const bitmap = await createImageBitmap(new Blob([bytes], type ? { type } : {}));
    const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    return { png: await toPng(canvas) };
  } catch {
    return null;
  }
}

// Scripts whose letters join (Arabic, Hindi…), Chinese, Japanese, Korean and emoji are drawn with the device's own fonts
const brush = document.createElement('canvas').getContext('2d');
const GENERIC = { serif: 'serif', caladea: 'serif', mono: 'monospace' };
const cssFont = ({ family, b, i }, px) => `${i ? 'italic ' : ''}${b ? '700 ' : ''}${px}px ${GENERIC[family] || 'sans-serif'}`;
function measureText(text, style) {
  brush.font = cssFont(style, 100);
  return brush.measureText(text).width / 100;
}
async function scriptText(op) {
  const SCALE = 4; // 288 dots per inch
  const size = op.size * SCALE;
  const style = { family: /times|serif|cambria|georgia|song|ming|mincho/i.test(op.font) ? 'serif' : 'sans', b: op.b, i: op.i };
  const pad = size * 0.15;
  brush.font = cssFont(style, size);
  const width = brush.measureText(op.s).width;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width + pad * 2);
  canvas.height = Math.ceil(size * 1.7);
  const ctx = canvas.getContext('2d');
  ctx.font = cssFont(style, size);
  ctx.fillStyle = op.color;
  ctx.direction = isRtl(op.s) ? 'rtl' : 'ltr';
  ctx.textAlign = isRtl(op.s) ? 'right' : 'left';
  ctx.fillText(op.s, isRtl(op.s) ? width + pad : pad, size * 1.2);
  return { png: await toPng(canvas), w: canvas.width / SCALE, h: canvas.height / SCALE, asc: (size * 1.2) / SCALE, pad: pad / SCALE };
}

// ------------------------------------------------------------------ the page
const viewer = createViewer($('[data-viewer]'));
const button = $('[data-download]');
let shown = null;
let current = null;

const batch = createDocBatch({
  root,
  zipName: 'documents-pdf.zip',
  accepts: (f) => (/\.docx$|\.docm$|\.dotx$/i.test(f.name) ? true : /\.(doc|rtf|odt|pages)$/i.test(f.name) ? 'Save it as .docx first, then add it here.' : 'That isn’t a Word document.'),
  async convert(item, progress) {
    if (!window.PDFLib || !window.fontkit) throw new Error('the PDF tools didn’t load. Refresh the page and try again');
    const env = {
      PDFLib: window.PDFLib, fontkit: window.fontkit, loadFont, image, measureText, scriptText,
      tick: (n, total) => (n ? (n % 10 === 0 || n === total ? progress(`Writing page ${n} of ${total}…`) : undefined) : progress('Laying out the pages…')),
    };
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const base = item.name.replace(/\.[^.]+$/, '');
    let r;
    try {
      r = await convertDocx(bytes, env, { title: base });
    } catch (err) {
      if (err instanceof DocumentError) {
        err.expected = true; // the message already says what's wrong with the file
        if (err.cause) reportError(err.cause);
      }
      throw err;
    }
    return { blob: new Blob([r.bytes], { type: 'application/pdf' }), bytes: r.bytes, name: pdfName(base, 'document'), meta: `${r.pages} page${r.pages === 1 ? '' : 's'}`, notes: r.notes, label: 'docx' };
  },
  onChange(item) {
    current = item;
    const total = $('[data-total]');
    const done = item?.status === 'done';
    button.disabled = !done;
    total.textContent = !item ? 'Add a document to begin.' : done ? `${item.result.name}, ${item.result.meta}` : item.status === 'error' ? item.error : item.progress || 'Waiting…';
    showNotes($('[data-notes]'), done ? item.result.notes : []);
    if (!done) { if (shown) viewer.clear(); shown = null; return; }
    if (shown === item.result) return;
    shown = item.result;
    viewer.show(item.result.bytes).catch(reportError);
  },
});

button.addEventListener('click', () => batch.download(current));
$('[data-sample]').addEventListener('click', async () => {
  const blob = await (await fetch(new URL('../../assets/samples/sample-newsletter.docx', import.meta.url))).blob();
  batch.add([new File([blob], 'sample-newsletter.docx')]);
});
$('[data-dropzone]').addEventListener('pointerenter', () => loadPdfJs().catch(() => {}), { once: true });
