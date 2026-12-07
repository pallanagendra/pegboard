import { decode, render, encode, canEncode } from '../../assets/js/image-engine.js';
import { isImage, formatBytes, OUTPUT_TYPES } from '../../assets/js/image-core.js';
import { readForm, persistForm, bindColorPairs, downloadBlob, toast } from '../../assets/js/ui.js';
import { MODEL_MB, edgeCurve, subjectBox, cropBox, outputSize, fitInside, backgroundFill, resultName, coverage } from './logic.js';
import { track, reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const input = $('[data-file-input]');
const dropzone = $('[data-dropzone]');
const empty = $('[data-empty]');
const progress = $('[data-progress]');
const progressLabel = $('[data-progress-label]');
const progressBar = $('[data-progress-bar]');
const result = $('[data-result]');
const preview = $('[data-preview]');
const caption = $('[data-caption]');
const compareBtn = $('[data-compare]');
const downloadBtn = $('[data-download]');
const note = $('[data-note]');
const sourceInfo = $('[data-source-info]');
const colorField = $('[data-color-field]');
const edgeHelp = $('[data-edge-help]');
const typeHelp = $('[data-type-help]');

const EDGE_HELP = {
  soft: 'Keeps fine detail such as hair, fur and see-through edges.',
  crisp: 'Removes faint haze around the subject and firms up the outline. Best for products and logos.',
};
const TYPE_HELP = {
  'image/png': 'Keeps the transparency. The best choice for logos, stickers and editing.',
  'image/jpeg': 'Smaller files, but no transparency: a transparent background becomes white.',
  'image/webp': 'Small files that keep the transparency. Works in all modern browsers and apps.',
};

bindColorPairs(form);
persistForm(form, 'background-remover');

// ------------------------------------------------------------ the model, in a worker
let worker = null;
let nextId = 1;
const jobs = new Map();
let engine = null; // { gpu, threads } once the model is ready

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const msg = e.data;
    if (msg.type === 'progress') return showDownload(msg.loaded, msg.total, msg.cached);
    if (msg.type === 'starting') return showProgress('Starting the AI model…');
    const job = jobs.get(msg.id);
    if (!job) return;
    jobs.delete(msg.id);
    if (msg.type === 'error') job.reject(new Error(msg.error));
    else job.resolve(msg);
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    reportError({ message: e.message || 'The AI worker didn’t start.' }, { kind: 'worker' });
    for (const job of jobs.values()) job.reject(new Error('The AI model couldn’t start in this browser. Try an up-to-date Chrome, Edge, Firefox or Safari.'));
    jobs.clear();
    worker?.terminate();
    worker = null;
    engine = null;
  };
  return worker;
}

function ask(message, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    jobs.set(id, { resolve, reject });
    getWorker().postMessage({ id, ...message }, transfer);
  });
}

async function ensureModel() {
  if (engine) return engine;
  showProgress(`Getting the AI model ready (${MODEL_MB} MB, downloaded once)…`, 0);
  const res = await ask({ type: 'load' });
  engine = { gpu: res.gpu, threads: res.threads, size: res.size || 1024 };
  return engine;
}

function showProgress(label, value = null) {
  progress.hidden = false;
  progressLabel.textContent = label;
  if (value === null) progressBar.removeAttribute('value');
  else progressBar.value = value;
}

function showDownload(loaded, total, cached) {
  if (cached) return showProgress('Loading the AI model saved on this device…');
  const pct = total ? Math.round((loaded / total) * 100) : 0;
  showProgress(`Downloading the AI model: ${formatBytes(loaded)} of ${formatBytes(total)} (once only)`, pct);
}

// ------------------------------------------------------------ state
let decoded = null; // the photo
let fileName = 'photo';
let mask = null; // Uint8ClampedArray, size × size, 0–255
let maskSize = 1024;
let cutout = null; // full-size canvas: the photo with the background made transparent
let cutoutEdge = null; // which edge setting `cutout` was made with
let showingOriginal = false;
let opening = 0;

const options = () => readForm(form);

// ------------------------------------------------------------ opening a photo
async function open(file) {
  if (!file) return;
  if (!isImage(file.name, file.type)) return toast('That file isn’t a photo.', { error: true });
  const gen = ++opening;
  setBusy(true);
  empty.hidden = true;
  result.hidden = true;
  showProgress('Opening the photo…');
  try {
    const next = await decode(file);
    if (gen !== opening) return next.close?.();
    decoded?.close?.();
    decoded = next;
    fileName = file.name || 'photo';
    sourceInfo.textContent = `Original ${decoded.width} × ${decoded.height} px`;
    const { size } = await ensureModel();
    if (gen !== opening) return;
    showProgress('Removing the background…');
    maskSize = size;
    const square = render(decoded, { width: size, height: size, sx: 0, sy: 0, sw: decoded.width, sh: decoded.height, dx: 0, dy: 0, dw: size, dh: size });
    const pixels = square.getContext('2d').getImageData(0, 0, size, size).data;
    square.width = square.height = 0;
    const started = performance.now();
    const res = await ask({ type: 'run', pixels }, [pixels.buffer]);
    if (gen !== opening) return;
    mask = res.mask;
    cutout = null;
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const where = engine.gpu ? 'your graphics card' : `your processor${engine.threads > 1 ? ` (${engine.threads} threads)` : ''}`;
    note.textContent = coverage(mask) < 0.005
      ? 'The AI didn’t find a clear subject in this photo. Photos with one main subject in focus work best.'
      : `Done in ${seconds} s on ${where}. Nothing left this device.`;
    progress.hidden = true;
    result.hidden = false;
    showingOriginal = false;
    compareBtn.setAttribute('aria-pressed', 'false');
    compareBtn.textContent = 'Show original';
    update();
    track('use', engine?.gpu ? 'webgpu' : 'wasm');
  } catch (err) {
    if (gen !== opening) return;
    reportError(err);
    progress.hidden = true;
    if (!decoded || !mask) empty.hidden = false;
    else result.hidden = false;
    toast(err.message || 'This photo couldn’t be processed.', { error: true });
  } finally {
    if (gen === opening) setBusy(false);
  }
}

function setBusy(busy) {
  $('[data-sample]').disabled = busy;
  downloadBtn.disabled = busy || !mask;
  $('[data-another]').disabled = busy;
}

// ------------------------------------------------------------ making the result
/** The full-size photo with its background made transparent, for the chosen edge setting. */
function getCutout() {
  const edge = options().edge;
  if (cutout && cutoutEdge === edge) return cutout;
  const lut = edgeCurve(edge);
  const m = document.createElement('canvas');
  m.width = maskSize;
  m.height = maskSize;
  const mctx = m.getContext('2d');
  const img = mctx.createImageData(maskSize, maskSize);
  for (let i = 0, j = 3; i < mask.length; i++, j += 4) img.data[j] = lut[mask[i]];
  mctx.putImageData(img, 0, 0);

  const out = outputSize(decoded.width, decoded.height);
  if (cutout) cutout.width = cutout.height = 0;
  cutout = render(decoded, { width: out.width, height: out.height, sx: 0, sy: 0, sw: decoded.width, sh: decoded.height, dx: 0, dy: 0, dw: out.width, dh: out.height });
  const ctx = cutout.getContext('2d');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(m, 0, 0, maskSize, maskSize, 0, 0, out.width, out.height);
  ctx.globalCompositeOperation = 'source-over';
  m.width = m.height = 0;
  cutoutEdge = edge;
  return cutout;
}

/** The part of the cutout to keep: all of it, or a box around the subject. */
function cropArea(c) {
  if (!options().crop) return { x: 0, y: 0, width: c.width, height: c.height };
  const threshold = options().edge === 'crisp' ? 80 : 24;
  return cropBox(subjectBox(mask, maskSize, maskSize, threshold), maskSize, maskSize, c.width, c.height);
}

/** Draw the result (cropped, on its background) into a canvas of the given size. */
function compose(target, width, height) {
  const o = options();
  const c = getCutout();
  const area = cropArea(c);
  target.width = width;
  target.height = height;
  const ctx = target.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const fill = backgroundFill(o.bg, o.color, o.type);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, area.x, area.y, area.width, area.height, 0, 0, width, height);
  return area;
}

function update() {
  const o = options();
  colorField.hidden = o.bg !== 'color';
  edgeHelp.textContent = EDGE_HELP[o.edge] || '';
  typeHelp.textContent = TYPE_HELP[o.type] || '';
  downloadBtn.textContent = `Download ${OUTPUT_TYPES[o.type]?.label || 'PNG'}`;
  if (!decoded || !mask) return;
  const box = Math.min(1400, Math.round((preview.parentElement.clientWidth || 600) * Math.min(window.devicePixelRatio || 1, 2)));
  if (showingOriginal) {
    const size = fitInside(decoded.width, decoded.height, box, box);
    preview.width = size.width;
    preview.height = size.height;
    const ctx = preview.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
    caption.textContent = 'The original photo';
  } else {
    const c = getCutout();
    const area = cropArea(c);
    const size = fitInside(area.width, area.height, box, box);
    compose(preview, size.width, size.height);
    const fill = backgroundFill(o.bg, o.color, o.type);
    const on = !fill ? 'transparent background' : fill === '#ffffff' ? 'white background' : `${fill} background`;
    caption.textContent = `Saves at ${area.width} × ${area.height} px, ${on}${o.crop ? ', cropped to the subject' : ''}`;
  }
  downloadBtn.disabled = false;
}

form.addEventListener('input', update);
form.addEventListener('change', update);
window.addEventListener('resize', () => { if (mask) update(); });

compareBtn.addEventListener('click', () => {
  showingOriginal = !showingOriginal;
  compareBtn.setAttribute('aria-pressed', String(showingOriginal));
  compareBtn.textContent = showingOriginal ? 'Show result' : 'Show original';
  update();
});

downloadBtn.addEventListener('click', async () => {
  if (!mask) return;
  const o = options();
  downloadBtn.disabled = true;
  try {
    const c = getCutout();
    const area = cropArea(c);
    const out = document.createElement('canvas');
    compose(out, area.width, area.height);
    const blob = await encode(out, o.type, 0.92);
    out.width = out.height = 0;
    downloadBlob(blob, resultName(fileName, OUTPUT_TYPES[o.type].ext));
    toast(`Saved ${formatBytes(blob.size)}`);
  } catch (err) {
    reportError(err);
    toast(err.message || 'The image couldn’t be saved.', { error: true });
  } finally {
    downloadBtn.disabled = false;
  }
});

$('[data-another]').addEventListener('click', () => input.click());

canEncode('image/webp').then((ok) => {
  if (ok) return;
  const radio = form.querySelector('#br-webp');
  radio.disabled = true;
  form.querySelector('label[for="br-webp"]').title = 'This browser can’t save WebP images';
  if (radio.checked) form.querySelector('#br-png').checked = true;
  update();
});

// ------------------------------------------------------------ choosing, dropping, pasting
input.addEventListener('change', () => {
  open(input.files[0]);
  input.value = '';
});

let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  dropzone.classList.add('is-over');
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropzone.classList.remove('is-over');
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropzone.classList.remove('is-over');
  open(e.dataTransfer.files[0]);
});
document.addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  open(file);
});

$('[data-sample]').addEventListener('click', async () => {
  try {
    const res = await fetch(new URL('../../assets/samples/sample-coffee.jpg', import.meta.url));
    if (!res.ok) throw new Error('The sample photo didn’t download.');
    open(new File([await res.blob()], 'sample-coffee.jpg', { type: 'image/jpeg' }));
  } catch (err) {
    toast(err.message, { error: true });
  }
});

update();
