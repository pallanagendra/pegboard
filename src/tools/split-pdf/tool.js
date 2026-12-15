import { planSplit, partName, formatPages, parsePages } from '../../assets/js/pdf-core.js';
import { formatBytes } from '../../assets/js/image-core.js';
import { openPdf, closePdf } from '../../assets/js/pdf-engine.js';
import { createPageGrid } from '../../assets/js/page-grid.js';
import { bindFileDrop, isPdf, tick, showMessage } from '../../assets/js/file-drop.js';
import { createZip } from '../../assets/js/zip.js';
import { readForm, downloadBlob, toast } from '../../assets/js/ui.js';
import { track, reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const status = $('[data-status]');
const total = $('[data-total]');
const go = $('[data-go]');
const again = $('[data-again]');
const PDFLib = window.PDFLib;

let file = null; // { name, size, bytes, pages }
let view = null; // the same PDF open in pdf.js, for the thumbnails
let picked = new Set();
let busy = false;
let lastResult = null;
let opening = 0;

const say = (text, kind) => showMessage(status, text, kind);

const grid = createPageGrid({
  el: $('[data-grid]'),
  onPick(index, { range }) {
    if (!file || busy) return;
    if (form.elements.mode.value !== 'pick') {
      form.elements.mode.value = 'pick';
      modeChanged();
    }
    if (range) {
      const [a, b] = [Math.min(...range), Math.max(...range)];
      for (let i = a; i <= b; i++) picked.add(i);
    } else if (picked.has(index)) picked.delete(index);
    else picked.add(index);
    writePicked();
  },
});

// ------------------------------------------------------------------ opening a file
async function open(f) {
  if (!PDFLib) return say('The PDF tools didn’t load. Refresh the page and try again.', 'error');
  const turn = ++opening;
  reset();
  say(`Opening ${f.name}…`);
  let bytes;
  let pages;
  try {
    bytes = new Uint8Array(await f.arrayBuffer());
    const doc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
    pages = doc.getPageCount();
  } catch (err) {
    if (turn !== opening) return undefined;
    const locked = /encrypt/i.test(err?.message || '');
    if (!locked) reportError(err);
    return say(locked
      ? 'This PDF is password-protected. Open it, print it to a new PDF (or remove the password), then split that copy.'
      : 'This file couldn’t be read as a PDF. It may be damaged or not really a PDF.', 'error');
  }
  if (turn !== opening) return undefined;
  if (!pages) return say('This PDF has no pages.', 'error');
  file = { name: f.name || 'document.pdf', size: f.size, bytes, pages };
  const current = $('[data-current]');
  current.hidden = false;
  current.textContent = `${file.name} · ${pages} page${pages === 1 ? '' : 's'} · ${formatBytes(f.size)}`;
  $('[data-dropzone-title]').textContent = 'Choose a different PDF';
  $('[data-dropzone]').classList.add('dropzone--slim');
  $('[data-empty]').hidden = true;
  say('');
  grid.setPages(pages);
  update();
  try {
    const pdf = await openPdf(bytes);
    if (turn !== opening) return closePdf(pdf);
    view = pdf;
    grid.setDoc(pdf);
  } catch (err) {
    reportError(err); // splitting still works; the pages just have no pictures
  }
  return undefined;
}

function reset() {
  closePdf(view);
  view = null;
  file = null;
  picked = new Set();
  form.elements.pick.value = '';
  lastResult = null;
  again.hidden = true;
  grid.clear();
  $('[data-current]').hidden = true;
  update();
}

bindFileDrop({
  dropzone: $('[data-dropzone]'),
  input: $('[data-file-input]'),
  onFiles(files) {
    if (busy) return;
    const pdf = files.find(isPdf);
    if (!pdf) toast('That isn’t a PDF.', { error: true });
    else {
      if (files.length > 1) toast('One PDF at a time, so only the first was opened.', { error: true });
      open(pdf);
    }
  },
});

// ------------------------------------------------------------------ choices
function writePicked() {
  form.elements.pick.value = formatPages([...picked].sort((a, b) => a - b));
  update();
}

function modeChanged() {
  const mode = form.elements.mode.value;
  root.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== mode; });
  update();
}

function currentPlan() {
  const o = readForm(form);
  return planSplit(o.mode, file.pages, { pages: o.mode === 'ranges' ? o.ranges : o.pick, every: o.every });
}

function update() {
  const mode = form.elements.mode.value;
  $('[data-pick-actions]').hidden = !file || mode !== 'pick';
  lastResult = null;
  again.hidden = true;
  if (!file) {
    total.textContent = 'Add a PDF to begin.';
    go.disabled = true;
    return;
  }
  const plan = currentPlan();
  for (const name of ['pick', 'ranges', 'every']) form.elements[name].removeAttribute('aria-invalid');
  const field = form.elements[mode];
  if (plan.error && field && String(field.value).trim()) field.setAttribute('aria-invalid', 'true');
  const marks = new Array(file.pages).fill(false);
  if (!plan.error) {
    plan.parts.forEach((pages, i) => pages.forEach((p) => { marks[p] = plan.parts.length > 1 ? `File ${i + 1}` : true; }));
    const n = plan.parts.length;
    const kept = plan.parts[0].length;
    total.textContent = n === 1 ? `1 file with ${kept} of ${file.pages} page${file.pages === 1 ? '' : 's'}` : `${n} files, downloaded together as a ZIP`;
  } else total.textContent = plan.error;
  grid.mark(marks);
  go.disabled = busy || !!plan.error;
  go.textContent = !plan.error && plan.parts.length === 1 ? 'Save as a new PDF' : 'Split and download';
  if (!busy) say('');
}

form.addEventListener('change', (e) => {
  if (e.target.name === 'mode') modeChanged();
});
form.addEventListener('input', (e) => {
  if (e.target.name === 'mode' || !file) return;
  if (e.target.name === 'pick') {
    const r = e.target.value.trim() ? parsePages(e.target.value, file.pages) : { pages: [] };
    if (!r.error) picked = new Set(r.pages);
  }
  update();
});
root.querySelectorAll('[data-select]').forEach((btn) =>
  btn.addEventListener('click', () => {
    if (!file || busy) return;
    picked = new Set(btn.dataset.select === 'all' ? Array.from({ length: file.pages }, (_, i) => i) : []);
    writePicked();
  }),
);

// ------------------------------------------------------------------ splitting
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy || !file) return;
  const plan = currentPlan();
  if (plan.error) return;
  const mode = form.elements.mode.value;
  busy = true;
  go.disabled = true;
  again.hidden = true;
  let done = null;
  let failed = '';
  try {
    const { PDFDocument } = PDFLib;
    const src = await PDFDocument.load(file.bytes, { updateMetadata: false });
    const files = [];
    for (const [i, pages] of plan.parts.entries()) {
      if (plan.parts.length > 1) say(`Making file ${i + 1} of ${plan.parts.length}…`);
      await tick();
      const out = await PDFDocument.create();
      (await out.copyPages(src, pages)).forEach((p) => out.addPage(p));
      const name = partName(file.name, pages, file.pages);
      out.setTitle(name.replace(/\.pdf$/i, ''));
      out.setCreator('Pegboard Split PDF');
      out.setProducer('Pegboard (pdf-lib)');
      files.push({ name, data: await out.save(), date: new Date() });
    }
    let blob;
    let name;
    if (files.length === 1) {
      blob = new Blob([files[0].data], { type: 'application/pdf' });
      name = files[0].name;
    } else {
      // the same range typed twice would give two files the same name
      const seen = new Map();
      for (const f of files) {
        const n = (seen.get(f.name) || 0) + 1;
        seen.set(f.name, n);
        if (n > 1) f.name = f.name.replace(/\.pdf$/, ` (${n}).pdf`);
      }
      blob = new Blob([createZip(files)], { type: 'application/zip' });
      name = `${file.name.replace(/\.pdf$/i, '')}-split.zip`;
    }
    downloadBlob(blob, name);
    track('use', mode);
    done = { blob, name, text: `Done: ${name}, ${files.length === 1 ? `${plan.parts[0].length} page${plan.parts[0].length === 1 ? '' : 's'}` : `${files.length} PDFs`}, ${formatBytes(blob.size)}. Check your downloads.` };
  } catch (err) {
    reportError(err);
    failed = `The split didn’t work: ${err?.message || 'unknown error'}.`;
  }
  busy = false;
  update();
  if (done) {
    lastResult = done;
    again.hidden = false;
    say(done.text, 'ok');
  } else say(failed, 'error');
});

again.addEventListener('click', () => {
  if (lastResult) downloadBlob(lastResult.blob, lastResult.name);
});

// ------------------------------------------------------------------ sample
$('[data-sample]').addEventListener('click', async () => {
  if (!PDFLib) return;
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const body = await doc.embedFont(StandardFonts.Helvetica);
  const chapters = [['Cover', 1, [1, 0.78, 0.24]], ['Budget', 2, [0.75, 0.86, 1]], ['Schedule', 2, [0.8, 0.93, 0.83]], ['Contacts', 1, [0.95, 0.85, 0.9]]];
  let n = 0;
  for (const [title, count, color] of chapters) {
    for (let i = 0; i < count; i++) {
      const page = doc.addPage([612, 792]);
      page.drawRectangle({ x: 0, y: 632, width: 612, height: 160, color: rgb(...color) });
      page.drawText(title, { x: 54, y: 690, size: 46, font: bold, color: rgb(0.09, 0.13, 0.17) });
      page.drawText(`Page ${++n} of 6`, { x: 54, y: 560, size: 26, font: body, color: rgb(0.29, 0.35, 0.4) });
      for (let k = 0; k < 9; k++) page.drawRectangle({ x: 54, y: 500 - k * 34, width: k % 3 === 2 ? 320 : 500, height: 12, color: rgb(0.88, 0.9, 0.92) });
    }
  }
  open(new File([await doc.save()], 'sample-plan.pdf', { type: 'application/pdf' }));
});

modeChanged();
