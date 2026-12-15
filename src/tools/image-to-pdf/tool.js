import { pdfName, placeImage, move, sortByName, readJpeg, stripJpeg } from '../../assets/js/pdf-core.js';
import { decode, render, encode, sampleImage } from '../../assets/js/image-engine.js';
import { planResize, formatBytes, isImage, detectType, uniqueNames } from '../../assets/js/image-core.js';
import { bindFileDrop, tick, esc, showMessage } from '../../assets/js/file-drop.js';
import { createZip } from '../../assets/js/zip.js';
import { readForm, persistForm, toast, downloadBlob } from '../../assets/js/ui.js';
import { track, reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const list = $('[data-list]');
const go = $('[data-go]');
const status = $('[data-status]');
const again = $('[data-again]');
const PDFLib = window.PDFLib;

// longest side in pixels: 6000 keeps phone photos whole, 2000 is about 180 DPI on a full page
const QUALITY = { full: { side: 6000, jpeg: 0.93 }, small: { side: 2000, jpeg: 0.75 } };

let items = [];
let nextId = 1;
let busy = false;
let lastResult = null;

persistForm(form, 'image-to-pdf');
const say = (text, kind) => showMessage(status, text, kind);

// ------------------------------------------------------------------ adding pictures
async function addFiles(files) {
  if (!PDFLib) return say('The PDF tools didn’t load. Refresh the page and try again.', 'error');
  const usable = files.filter((f) => isImage(f.name, f.type));
  const skipped = files.length - usable.length;
  if (skipped) toast(`Skipped ${skipped} file${skipped > 1 ? 's that aren’t pictures' : ' that isn’t a picture'}.`, { error: true });
  const added = usable.map((file) => ({ id: nextId++, file, name: file.name || 'picture.png', size: file.size, state: 'reading' }));
  items.push(...added);
  draw();
  for (const item of added) {
    await look(item);
    draw();
  }
  return undefined;
}

/** Open a picture once for its size and thumbnail. The full picture is read again when the PDF is made. */
async function look(item) {
  let decoded;
  try {
    decoded = await decode(item.file);
    item.width = decoded.width;
    item.height = decoded.height;
    const canvas = render(decoded, planResize(decoded, { mode: 'fit', width: 400, height: 400, noEnlarge: true }), { background: '#ffffff' });
    item.thumb = URL.createObjectURL(await encode(canvas, 'image/jpeg', 0.8));
    canvas.width = canvas.height = 0;
    item.state = 'ready';
  } catch (err) {
    reportError(err);
    item.state = 'error';
    item.error = err?.message || 'This picture couldn’t be opened.';
  } finally {
    decoded?.close?.();
  }
}

bindFileDrop({ dropzone: $('[data-dropzone]'), input: $('[data-file-input]'), onFiles: addFiles });
document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  addFiles(files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${items.length + i + 1}.png`, { type: f.type }))));
});

// ------------------------------------------------------------------ the list
const UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

function draw() {
  list.innerHTML = items
    .map((item, i) => {
      const name = esc(item.name);
      const meta = item.state === 'reading' ? 'Opening…' : item.width ? `${item.width} × ${item.height} · ${formatBytes(item.size)}` : formatBytes(item.size);
      return `<li class="pdf-row${item.state === 'error' ? ' is-broken' : ''}" data-id="${item.id}">
        <span class="pdf-row__num">${i + 1}</span>
        <span class="pdf-row__icon">${item.thumb ? `<img src="${item.thumb}" alt="">` : ''}</span>
        <span class="pdf-row__text"><span class="pdf-row__name" title="${name}">${name}</span><span class="pdf-row__meta">${meta}</span>${item.error ? `<span class="pdf-row__error">${esc(item.error)}</span>` : ''}</span>
        <span class="pdf-row__actions">
          <button type="button" class="icon-button" data-move="-1" aria-label="Move ${name} up"${i === 0 ? ' disabled' : ''}>${UP}</button>
          <button type="button" class="icon-button" data-move="1" aria-label="Move ${name} down"${i === items.length - 1 ? ' disabled' : ''}>${DOWN}</button>
          <button type="button" class="icon-button" data-remove aria-label="Remove ${name}">${CROSS}</button>
        </span>
      </li>`;
    })
    .join('');
  $('[data-empty]').hidden = items.length > 0;
  $('[data-list-actions]').hidden = items.length < 2;
  changed();
}

/** Options or pictures changed: refresh the preview and the button. */
function changed() {
  const o = readForm(form);
  const ready = items.filter((i) => i.state === 'ready');
  const reading = items.some((i) => i.state === 'reading');
  const separate = o.separate && ready.length > 1;
  root.querySelectorAll('[data-paper-only]').forEach((el) => { el.hidden = o.size === 'image'; });
  $('[data-separate]').hidden = ready.length < 2;
  $('[data-name-field]').hidden = separate;
  const n = ready.length;
  $('[data-total]').textContent = !items.length ? 'Add pictures to begin.' : `${n} ${n === 1 ? 'picture' : 'pictures'}, ${separate ? `${n} PDFs` : n === 1 ? '1 page' : `one PDF with ${n} pages`}${reading ? ' (still opening…)' : ''}`;
  go.disabled = busy || reading || !n;
  go.textContent = separate ? `Make ${n} PDFs` : 'Make PDF';
  lastResult = null;
  again.hidden = true;
  if (!busy) say('');

  const preview = $('[data-preview]');
  preview.hidden = !n;
  if (!n) return;
  const at = placeImage(ready[0].width, ready[0].height, o.size, { margin: Number(o.margin), orientation: o.orientation });
  const sheet = $('[data-sheet]');
  const img = $('[data-sheet-img]');
  sheet.style.aspectRatio = `${at.pageWidth} / ${at.pageHeight}`;
  sheet.classList.toggle('is-wide', at.pageWidth > at.pageHeight);
  if (img.getAttribute('src') !== ready[0].thumb) img.src = ready[0].thumb;
  img.style.left = `${(at.x / at.pageWidth) * 100}%`;
  img.style.top = `${((at.pageHeight - at.y - at.height) / at.pageHeight) * 100}%`;
  img.style.width = `${(at.width / at.pageWidth) * 100}%`;
  img.style.height = `${(at.height / at.pageHeight) * 100}%`;
}

list.addEventListener('click', (e) => {
  const row = e.target.closest('[data-id]');
  if (!row || busy) return;
  const index = items.findIndex((i) => i.id === Number(row.dataset.id));
  const item = items[index];
  const mv = e.target.closest('[data-move]');
  if (mv) {
    items = move(items, index, Number(mv.dataset.move));
    draw();
    const moved = list.querySelector(`[data-id="${item.id}"]`); // keep keyboard focus on the row that moved
    (moved.querySelector(`[data-move="${mv.dataset.move}"]:not([disabled])`) || moved.querySelector('[data-move]:not([disabled])') || moved.querySelector('[data-remove]'))?.focus();
  } else if (e.target.closest('[data-remove]')) {
    if (item.thumb) URL.revokeObjectURL(item.thumb);
    items.splice(index, 1);
    draw();
  }
});
$('[data-sort]').addEventListener('click', () => { items = sortByName(items); draw(); });
$('[data-reverse]').addEventListener('click', () => { items = items.slice().reverse(); draw(); });
$('[data-clear]').addEventListener('click', () => {
  if (busy) return;
  items.forEach((i) => i.thumb && URL.revokeObjectURL(i.thumb));
  items = [];
  draw();
});
form.addEventListener('input', changed);
form.addEventListener('change', changed);

// ------------------------------------------------------------------ making the PDF
/** The picture's bytes as the PDF stores them: { jpg | png, width, height }. */
async function prepare(item, quality) {
  const { side, jpeg } = QUALITY[quality];
  const type = detectType(item.name, item.file.type);
  if (quality === 'full' && type === 'image/jpeg') {
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const info = readJpeg(bytes);
    // an upright RGB or gray JPG can go in as it is, without its camera and location details
    if (info && info.orientation === 1 && (info.components === 1 || info.components === 3)) return { jpg: stripJpeg(bytes), width: info.width, height: info.height };
  }
  const decoded = await decode(item.file);
  try {
    const plan = planResize(decoded, { mode: 'fit', width: side, height: side, noEnlarge: true });
    // PNG keeps transparency and sharp text from screenshots; photos are stored as JPG
    const png = quality === 'full' && /png|gif|svg|bmp|webp/.test(type);
    const canvas = render(decoded, plan, { background: png ? null : '#ffffff' });
    const blob = await encode(canvas, png ? 'image/png' : 'image/jpeg', jpeg);
    canvas.width = canvas.height = 0;
    return { [png ? 'png' : 'jpg']: new Uint8Array(await blob.arrayBuffer()), width: plan.width, height: plan.height };
  } finally {
    decoded.close?.();
  }
}

async function newDoc(title) {
  const doc = await PDFLib.PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator('Pegboard Image to PDF');
  doc.setProducer('Pegboard (pdf-lib)');
  return doc;
}

async function addPage(doc, item, o) {
  const pic = await prepare(item, o.quality);
  const img = pic.png ? await doc.embedPng(pic.png) : await doc.embedJpg(pic.jpg);
  const at = placeImage(pic.width, pic.height, o.size, { margin: Number(o.margin), orientation: o.orientation });
  doc.addPage([at.pageWidth, at.pageHeight]).drawImage(img, { x: at.x, y: at.y, width: at.width, height: at.height });
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const ready = items.filter((i) => i.state === 'ready');
  if (busy || !ready.length) return;
  const o = readForm(form);
  const separate = o.separate && ready.length > 1;
  busy = true;
  go.disabled = true;
  again.hidden = true;
  let done = null;
  let failed = '';
  let current = null;
  try {
    let blob;
    let name;
    const doc = separate ? null : await newDoc(pdfName(o.filename, 'pictures').replace(/\.pdf$/i, ''));
    const files = [];
    for (const [n, item] of ready.entries()) {
      current = item;
      say(`Adding ${n + 1} of ${ready.length}: ${item.name}…`);
      await tick();
      if (separate) {
        const base = item.name.replace(/\.[^.]+$/, '');
        const one = await newDoc(base);
        await addPage(one, item, o);
        files.push({ name: pdfName(base, 'picture'), data: await one.save() });
      } else await addPage(doc, item, o);
    }
    current = null;
    say('Saving…');
    await tick();
    if (separate) {
      const names = uniqueNames(files.map((f) => f.name));
      blob = new Blob([createZip(files.map((f, i) => ({ ...f, name: names[i], date: new Date() })))], { type: 'application/zip' });
      name = 'pictures-pdf.zip';
    } else {
      blob = new Blob([await doc.save()], { type: 'application/pdf' });
      name = pdfName(o.filename, 'pictures');
    }
    downloadBlob(blob, name);
    track('use', separate ? 'separate' : 'one-pdf');
    done = { blob, name, text: `Done: ${name}, ${separate ? `${files.length} PDFs` : `${ready.length} page${ready.length === 1 ? '' : 's'}`}, ${formatBytes(blob.size)}. Check your downloads.` };
  } catch (err) {
    reportError(err);
    failed = `${current ? `${current.name} couldn’t be added` : 'The PDF couldn’t be made'}: ${err?.message || 'unknown error'}${current ? ' Remove it and try again.' : ''}`;
  }
  busy = false;
  changed();
  if (done) {
    lastResult = done;
    again.hidden = false;
    say(done.text, 'ok');
  } else say(failed, 'error');
});

again.addEventListener('click', () => {
  if (lastResult) downloadBlob(lastResult.blob, lastResult.name);
});

$('[data-sample]').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  const photo = await (await fetch(new URL('../../assets/samples/sample-coffee.jpg', import.meta.url))).blob();
  await addFiles([new File([photo], 'sample-coffee.jpg', { type: 'image/jpeg' }), await sampleImage({ quality: 0.9 })]);
  btn.disabled = false;
});

draw();
