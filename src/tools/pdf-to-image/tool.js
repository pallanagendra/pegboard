import { parsePages, formatPages, pageImageName } from '../../assets/js/pdf-core.js';
import { formatBytes, OUTPUT_TYPES } from '../../assets/js/image-core.js';
import { encode, canEncode } from '../../assets/js/image-engine.js';
import { openPdf, closePdf, renderPage, loadPdfJs } from '../../assets/js/pdf-engine.js';
import { createPageGrid } from '../../assets/js/page-grid.js';
import { bindFileDrop, isPdf, tick, showMessage } from '../../assets/js/file-drop.js';
import { createZip } from '../../assets/js/zip.js';
import { readForm, persistForm, downloadBlob, toast } from '../../assets/js/ui.js';
import { track, reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const status = $('[data-status]');
const total = $('[data-total]');
const go = $('[data-go]');
const again = $('[data-again]');
const passwordForm = $('[data-password-form]');

let file = null; // { name, size, pdf, pages, first: { width, height } }
let waiting = null; // a file that needs its password
let busy = false;
let lastResult = null;
let opening = 0;

const say = (text, kind) => showMessage(status, text, kind);
persistForm(form, 'pdf-to-image');
form.elements.pages.value = ''; // page numbers belong to one file

canEncode('image/webp').then((ok) => {
  if (ok) return;
  form.querySelector('#pi-webp').remove();
  form.querySelector('label[for="pi-webp"]').remove();
  if (!form.elements.type.value) form.elements.type.value = 'image/jpeg';
});

const selection = () => parsePages(form.elements.pages.value, file.pages);

const grid = createPageGrid({
  el: $('[data-grid]'),
  onPick(index, { range }) {
    if (!file || busy) return;
    const current = selection();
    const picked = new Set(current.error ? [] : current.pages);
    if (range) {
      const [a, b] = [Math.min(...range), Math.max(...range)];
      for (let i = a; i <= b; i++) picked.add(i);
    } else if (picked.has(index)) picked.delete(index);
    else picked.add(index);
    setPicked([...picked]);
  },
});

let none = false; // an empty box means "all", so remember when someone cleared every page
function setPicked(pages) {
  none = !pages.length;
  form.elements.pages.value = pages.length === file.pages ? '' : formatPages(pages.sort((a, b) => a - b));
  update();
}

// ------------------------------------------------------------------ opening
async function open(f, password) {
  const turn = ++opening;
  if (!password) reset();
  say(`Opening ${f.name}…`);
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const pdf = await openPdf(bytes, { password });
    if (turn !== opening) return closePdf(pdf);
    const page = (await pdf.getPage(1)).getViewport({ scale: 1 });
    waiting = null;
    passwordForm.hidden = true;
    $('[data-password]').value = '';
    file = { name: f.name || 'document.pdf', size: f.size, pdf, pages: pdf.numPages, first: { width: page.width, height: page.height } };
  } catch (err) {
    if (turn !== opening) return undefined;
    if (err.code === 'password' || err.code === 'wrong-password') {
      waiting = f;
      passwordForm.hidden = false;
      $('[data-password-label]').textContent = err.code === 'password' ? `${f.name} needs a password` : err.message;
      $('[data-password]').select();
      $('[data-password]').focus();
      return say('');
    }
    reportError(err.cause || err);
    return say(err.message, 'error');
  }
  const current = $('[data-current]');
  current.hidden = false;
  current.textContent = `${file.name} · ${file.pages} page${file.pages === 1 ? '' : 's'} · ${formatBytes(file.size)}`;
  $('[data-dropzone-title]').textContent = 'Choose a different PDF';
  $('[data-dropzone]').classList.add('dropzone--slim');
  $('[data-empty]').hidden = true;
  say('');
  grid.setPages(file.pages);
  grid.setDoc(file.pdf);
  update();
  return undefined;
}

function reset() {
  closePdf(file?.pdf);
  file = null;
  waiting = null;
  none = false;
  passwordForm.hidden = true;
  form.elements.pages.value = '';
  grid.clear();
  $('[data-current]').hidden = true;
  update();
}

passwordForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const password = $('[data-password]').value;
  if (waiting && password) open(waiting, password);
});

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
function update() {
  $('[data-pick-actions]').hidden = !file;
  lastResult = null;
  again.hidden = true;
  if (!busy) say('');
  if (!file) {
    total.textContent = 'Add a PDF to begin.';
    go.disabled = true;
    return;
  }
  const r = none ? { error: 'Pick at least one page.' } : selection();
  const field = form.elements.pages;
  if (r.error && !none) field.setAttribute('aria-invalid', 'true');
  else field.removeAttribute('aria-invalid');
  const marks = new Array(file.pages).fill(false);
  if (r.error) total.textContent = r.error;
  else {
    r.pages.forEach((p) => { marks[p] = true; });
    const n = new Set(r.pages).size;
    const scale = Number(form.elements.dpi.value) / 72;
    const size = `${Math.round(file.first.width * scale)} × ${Math.round(file.first.height * scale)} pixels`;
    total.textContent = n === 1 ? `1 picture, about ${size}` : `${n} pictures, about ${size} each`;
  }
  grid.mark(marks);
  go.disabled = busy || !!r.error;
  go.textContent = !r.error && new Set(r.pages).size === 1 ? 'Save picture' : 'Save pictures';
}

form.addEventListener('input', (e) => {
  if (e.target.name === 'pages') none = false;
  update();
});
form.addEventListener('change', update);
root.querySelectorAll('[data-select]').forEach((btn) =>
  btn.addEventListener('click', () => {
    if (file && !busy) setPicked(btn.dataset.select === 'all' ? Array.from({ length: file.pages }, (_, i) => i) : []);
  }),
);

// ------------------------------------------------------------------ converting
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy || !file || none) return;
  const r = selection();
  if (r.error) return;
  const pages = [...new Set(r.pages)];
  const o = readForm(form);
  const { ext } = OUTPUT_TYPES[o.type];
  busy = true;
  go.disabled = true;
  again.hidden = true;
  let done = null;
  let failed = '';
  const shrunk = [];
  try {
    const files = [];
    for (const [n, p] of pages.entries()) {
      say(pages.length > 1 ? `Drawing page ${p + 1} (${n + 1} of ${pages.length})…` : 'Drawing the page…');
      await tick();
      const { canvas, limited } = await renderPage(file.pdf, p + 1, { scale: Number(o.dpi) / 72 });
      if (limited) shrunk.push(p + 1);
      const blob = await encode(canvas, o.type, 0.92);
      canvas.width = canvas.height = 0;
      files.push({ name: pageImageName(file.name, p + 1, file.pages, ext), blob });
    }
    let blob = files[0].blob;
    let name = files[0].name;
    if (files.length > 1) {
      say('Packing the pictures…');
      await tick();
      const entries = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.blob.arrayBuffer()), date: new Date() })));
      blob = new Blob([createZip(entries)], { type: 'application/zip' });
      name = `${file.name.replace(/\.pdf$/i, '')}-${ext}.zip`;
    }
    downloadBlob(blob, name);
    track('use', `${ext}-${o.dpi}`);
    const note = shrunk.length ? ` Page${shrunk.length > 1 ? 's' : ''} ${formatPages(shrunk.map((p) => p - 1))} had to be made smaller than you asked, because this browser can’t create a picture that large.` : '';
    done = { blob, name, text: `Done: ${name}, ${files.length} picture${files.length > 1 ? 's' : ''}, ${formatBytes(blob.size)}. Check your downloads.${note}` };
  } catch (err) {
    reportError(err);
    failed = `That didn’t work: ${err?.message || 'unknown error'}${o.dpi === '300' ? ' Try 150 DPI, or fewer pages.' : ''}`;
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

$('[data-sample]').addEventListener('click', async () => {
  const bytes = await (await fetch(new URL('../../assets/samples/sample-newsletter.pdf', import.meta.url))).blob();
  open(new File([bytes], 'sample-newsletter.pdf', { type: 'application/pdf' }));
});

// start fetching the reader once someone shows interest, so opening feels quick
$('[data-dropzone]').addEventListener('pointerenter', () => loadPdfJs().catch(() => {}), { once: true });
update();
