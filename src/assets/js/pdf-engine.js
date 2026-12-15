// Opens PDFs and draws their pages with pdf.js (Apache 2.0, the PDF reader in Firefox), in a background worker.
// The library (about 1.8 MB, less when compressed) downloads the first time a tool needs it.

const VENDOR = new URL('../vendor/pdfjs-6.5.438/', import.meta.url);

let loading = null;
export function loadPdfJs() {
  loading ||= import(new URL('pdf.min.mjs', VENDOR).href)
    .then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', VENDOR).href;
      return lib;
    })
    .catch(() => {
      loading = null; // let the next try download it again
      throw new Error('The PDF reader didn’t download. Check your connection and try again.');
    });
  return loading;
}

// One background worker for the whole page. Left to itself, pdf.js starts one per PDF and downloads its
// script again each time, so a second file would fail once the connection is gone.
let worker = null;
function sharedWorker(lib) {
  if (!worker || worker.destroyed) worker = new lib.PDFWorker({ verbosity: 0 });
  return worker;
}

/** `code` is 'password' (it needs one), 'wrong-password', 'damaged' or 'reader' (pdf.js itself didn't start). */
export class PdfOpenError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.code = code;
    this.cause = cause;
  }
}

/**
 * Open a PDF from its bytes. Returns pdf.js's document; call `closePdf(doc)` when done with it.
 * `fontNames` keeps each font's real name and style, for tools that read the text.
 */
export async function openPdf(bytes, { password, fontNames = false } = {}) {
  const lib = await loadPdfJs();
  const task = lib.getDocument({
    data: bytes.slice(), // pdf.js hands its copy to the worker, so keep the caller's
    password,
    worker: sharedWorker(lib),
    cMapUrl: new URL('cmaps/', VENDOR).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('standard_fonts/', VENDOR).href,
    wasmUrl: new URL('wasm/', VENDOR).href,
    iccUrl: new URL('iccs/', VENDOR).href,
    isEvalSupported: false,
    fontExtraProperties: fontNames,
    verbosity: 0,
  });
  try {
    return await task.promise;
  } catch (err) {
    task.destroy();
    if (err?.name === 'PasswordException') {
      if (err.code === lib.PasswordResponses.INCORRECT_PASSWORD) throw new PdfOpenError('wrong-password', 'That password didn’t open the file. Try again.', err);
      throw new PdfOpenError('password', 'This PDF needs a password to open.', err);
    }
    if (err?.name !== 'InvalidPDFException' && /worker|import|fetch/i.test(String(err?.message))) {
      worker?.destroy(); // the reader is broken, not the file: start a fresh one next time
      worker = null;
      throw new PdfOpenError('reader', 'The PDF reader didn’t start. Check your connection and try again.', err);
    }
    throw new PdfOpenError('damaged', 'This file couldn’t be read as a PDF. It may be damaged or not really a PDF.', err);
  }
}

export function closePdf(doc) {
  return doc?.loadingTask?.destroy().catch(() => {});
}

// iPhones and iPads refuse to draw on canvases above about 16.7 million pixels; other browsers allow far more.
const IOS = typeof navigator !== 'undefined' && (/iP(hone|ad|od)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
export const MAX_CANVAS_PIXELS = IOS ? 16_000_000 : 100_000_000;
const MAX_CANVAS_SIDE = 16384;

/** The scale to draw a page at, held back so the canvas stays within what the browser allows. */
export function safeScale(width, height, scale) {
  return Math.min(scale, Math.sqrt(MAX_CANVAS_PIXELS / (width * height)), MAX_CANVAS_SIDE / Math.max(width, height));
}

/**
 * Draw page `number` (1-based) on a new canvas. Give `scale` (1 = 72 dots per inch) or `width` in pixels.
 * Returns { canvas, scale, limited } where `limited` means it had to be drawn smaller than asked.
 */
export async function renderPage(doc, number, { scale = 1, width = 0, background = '#ffffff' } = {}) {
  const page = await doc.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const wanted = width ? width / base.width : scale;
  const used = safeScale(base.width, base.height, wanted);
  const viewport = page.getViewport({ scale: used });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This page is too large for this browser to draw. Try a lower resolution.');
  try {
    await page.render({ canvas, canvasContext: ctx, viewport, background }).promise;
  } finally {
    page.cleanup();
  }
  return { canvas, scale: used, limited: used < wanted * 0.999 };
}
