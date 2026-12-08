import { readForm, persistForm, downloadBlob, copyText, toast } from '../../assets/js/ui.js';
import { formatBytes } from '../../assets/js/image-core.js';
import {
  MODELS, DEFAULT_MODEL, LANGUAGES, SAMPLE_RATE, mixToMono, isSilent, cleanSegments, toText, toSrt, toVtt,
  transcriptName, isMediaFile, formatClock,
} from './logic.js';
import { track, reportError } from '../../assets/js/usage.js';

const root = document.querySelector('[data-tool]');
const $ = (sel) => root.querySelector(sel);
const form = $('[data-form]');
const input = $('[data-file-input]');
const dropzone = $('[data-dropzone]');
const fileInfo = $('[data-file-info]');
const startBtn = $('[data-start]');
const stopBtn = $('[data-stop]');
const empty = $('[data-empty]');
const progress = $('[data-progress]');
const progressLabel = $('[data-progress-label]');
const progressBar = $('[data-progress-bar]');
const list = $('[data-transcript]');
const output = $('[data-output]');
const timesBox = $('[data-times]');
const note = $('[data-note]');
const summary = $('[data-summary]');
const modelHelp = $('[data-model-help]');

// ------------------------------------------------------------ options
$('[data-models]').innerHTML = Object.entries(MODELS)
  .map(([id, m], i) => `<input type="radio" name="model" id="at-m${i}" value="${id}"${id === DEFAULT_MODEL ? ' checked' : ''}><label for="at-m${i}">${m.label} (${m.mb} MB)</label>`)
  .join('');
$('[data-languages]').innerHTML = `<option value="auto">Detect automatically</option>${Object.entries(LANGUAGES)
  .sort((a, b) => a[1].localeCompare(b[1]))
  .map(([code, name]) => `<option value="${code}">${name}</option>`)
  .join('')}`;
persistForm(form, 'audio-to-text');

function syncOptions() {
  const o = readForm(form);
  modelHelp.textContent = MODELS[o.model]?.note || '';
}
form.addEventListener('input', syncOptions);
form.addEventListener('change', syncOptions);
syncOptions();

// ------------------------------------------------------------ reading the audio
let audio = null; // { name, samples, duration }
let segments = [];
let language = null;
let running = false;
let worker = null;
let started = 0;
let wakeLock = null;

const MAX_FILE = 2 * 1024 * 1024 * 1024;

/** Decode any audio or video file the browser can play into 16 kHz mono samples. */
async function decodeAudio(file) {
  const bytes = await file.arrayBuffer();
  let buffer;
  try {
    // decoding into a 16 kHz context resamples at the same time
    buffer = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(bytes.slice(0));
  } catch {
    // some browsers won't decode into 16 kHz: decode at the usual rate, then resample by rendering
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    let native;
    try {
      native = await ctx.decodeAudioData(bytes);
    } finally {
      ctx.close?.();
    }
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(native.duration * SAMPLE_RATE)), SAMPLE_RATE);
    const src = off.createBufferSource();
    src.buffer = native;
    src.connect(off.destination);
    src.start();
    buffer = await off.startRendering();
  }
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const mono = mixToMono(channels);
  return mono === channels[0] ? mono.slice() : mono; // a copy we can hand to the worker
}

async function open(file) {
  if (!file) return;
  if (!isMediaFile(file.name, file.type)) return toast('That file isn’t audio or video.', { error: true });
  if (file.size > MAX_FILE) return toast('That file is over 2 GB. Save just the audio, or a shorter part, and try again.', { error: true });
  stop();
  setBusy(true);
  empty.hidden = true;
  showProgress(`Reading the audio from ${file.name}…`);
  try {
    const samples = await decodeAudio(file);
    if (!samples.length) throw new Error('This file has no sound to transcribe.');
    if (isSilent(samples)) throw new Error('This recording is silent, so there’s nothing to transcribe.');
    audio = { name: file.name || 'recording', samples, duration: samples.length / SAMPLE_RATE };
    fileInfo.hidden = false;
    fileInfo.textContent = `${file.name} · ${formatClock(audio.duration)} long · ${formatBytes(file.size)}`;
    start();
  } catch (err) {
    progress.hidden = true;
    if (!segments.length) empty.hidden = false;
    if (!/silent|no sound/i.test(err?.message || '')) reportError(err);
    const msg = /decode|EncodingError|Unable/i.test(`${err.name} ${err.message}`)
      ? 'This browser can’t read the sound in this file. Try an MP3, M4A or WAV, or a recent Chrome or Edge.'
      : err.message || 'This file couldn’t be opened.';
    toast(msg, { error: true });
  } finally {
    setBusy(false);
  }
}

// ------------------------------------------------------------ transcribing
function start() {
  if (!audio || running) return;
  const o = readForm(form);
  segments = [];
  language = o.language && o.language !== 'auto' ? o.language : null;
  list.innerHTML = '';
  output.hidden = true;
  empty.hidden = true;
  summary.textContent = '';
  running = true;
  setBusy(false);
  started = performance.now();
  const model = MODELS[o.model] ? o.model : DEFAULT_MODEL;
  audio.model = model;
  showProgress(`Getting the AI model ready (${MODELS[model].mb} MB, downloaded once)…`, 0);
  keepAwake(true);

  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => onMessage(e.data);
  worker.onerror = (e) => {
    e.preventDefault?.();
    reportError({ message: e.message || 'The transcription worker didn’t start.' }, { kind: 'worker' });
    fail('The AI model couldn’t start in this browser. Try an up-to-date Chrome, Edge, Firefox or Safari.');
  };
  // send a copy, so the recording stays here for another run with other settings
  const samples = audio.samples.slice();
  worker.postMessage({ type: 'start', model, samples, language: o.language || 'auto', task: o.translate ? 'translate' : 'transcribe' }, [samples.buffer]);
}

function onMessage(msg) {
  if (msg.type === 'progress') {
    if (msg.cached) return showProgress('Loading the AI model saved on this device…');
    const pct = msg.total ? Math.round((msg.loaded / msg.total) * 100) : 0;
    return showProgress(`Downloading the AI model: ${formatBytes(msg.loaded)} of ${formatBytes(msg.total)} (once only)`, pct);
  }
  if (msg.type === 'starting') return showProgress('Starting the AI model…');
  if (msg.type === 'ready') {
    started = performance.now();
    return showProgress('Listening…', 0);
  }
  if (msg.type === 'language') {
    language = msg.code;
    return updateSummary();
  }
  if (msg.type === 'segments') {
    segments.push(...msg.segments);
    renderNew(msg.segments);
    const pct = Math.round(msg.done * 100);
    const elapsed = (performance.now() - started) / 1000;
    const left = msg.done > 0.02 ? Math.max(0, (elapsed / msg.done) * (1 - msg.done)) : null;
    showProgress(`Transcribing: ${pct}% of ${formatClock(audio.duration)}${left !== null && msg.done < 1 ? `, about ${remaining(left)} left` : ''}`, pct);
    output.hidden = !segments.length;
    return;
  }
  if (msg.type === 'done') {
    finish();
    track('use', audio?.model);
    const speed = audio.duration / Math.max(0.1, msg.seconds);
    note.textContent = segments.length
      ? `Finished in ${remaining(msg.seconds)}, ${speed >= 1 ? `${speed.toFixed(1)}× faster than real time` : 'slower than real time'}. Nothing left this device.`
      : 'No speech was found in this recording.';
    output.hidden = false;
    return;
  }
  if (msg.type === 'error') {
    reportError({ message: msg.error }, { kind: 'worker' });
    fail(msg.error);
  }
}

function remaining(seconds) {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function updateSummary() {
  const parts = [];
  if (language) parts.push(LANGUAGES[language] || language);
  if (audio) parts.push(formatClock(audio.duration));
  summary.textContent = parts.join(' · ');
}

function renderNew(newSegments) {
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  for (const s of cleanSegments(newSegments, audio?.duration)) {
    const li = document.createElement('li');
    const time = document.createElement('span');
    time.className = 'transcript__time';
    time.textContent = formatClock(s.start);
    const text = document.createElement('span');
    text.className = 'transcript__text';
    text.textContent = s.text;
    li.append(time, text);
    list.append(li);
  }
  if (atBottom) list.scrollTop = list.scrollHeight;
  updateSummary();
}

function finish() {
  running = false;
  progress.hidden = true;
  worker?.terminate();
  worker = null;
  keepAwake(false);
  setBusy(false);
}

function fail(message) {
  finish();
  if (!segments.length) empty.hidden = false;
  toast(message, { error: true });
}

function stop() {
  if (!running) return;
  finish();
  note.textContent = segments.length ? 'Stopped. The lines so far are ready to copy or download.' : '';
  output.hidden = !segments.length;
  if (!segments.length) empty.hidden = false;
}

function setBusy(reading) {
  startBtn.disabled = reading || running || !audio;
  startBtn.textContent = segments.length && !running ? 'Transcribe again' : 'Transcribe';
  stopBtn.hidden = !running;
  $('[data-sample]').disabled = reading || running;
}

function showProgress(label, value = null) {
  progress.hidden = false;
  progressLabel.textContent = label;
  if (value === null) progressBar.removeAttribute('value');
  else progressBar.value = value;
}

async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    /* not allowed here; it just means the screen may sleep */
  }
}

// leaving the page would throw away a long transcription
window.addEventListener('beforeunload', (e) => {
  if (!running) return;
  e.preventDefault();
  e.returnValue = '';
});

startBtn.addEventListener('click', start);
stopBtn.addEventListener('click', stop);

// ------------------------------------------------------------ results
const final = () => cleanSegments(segments, audio?.duration);

timesBox.addEventListener('change', () => list.classList.toggle('transcript--plain', !timesBox.checked));

$('[data-copy]').addEventListener('click', () => {
  const text = toText(final(), { timestamps: timesBox.checked });
  if (text) copyText(text, 'Transcript copied');
});

root.querySelectorAll('[data-save]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const segs = final();
    if (!segs.length) return toast('There’s nothing to save yet.', { error: true });
    const kind = btn.dataset.save;
    const body = kind === 'srt' ? toSrt(segs) : kind === 'vtt' ? toVtt(segs) : `${toText(segs, { timestamps: timesBox.checked })}\n`;
    const type = kind === 'vtt' ? 'text/vtt' : kind === 'srt' ? 'application/x-subrip' : 'text/plain';
    downloadBlob(new Blob([body], { type: `${type};charset=utf-8` }), transcriptName(audio?.name, kind));
  });
});

// ------------------------------------------------------------ choosing and dropping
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

$('[data-sample]').addEventListener('click', async () => {
  try {
    const res = await fetch(new URL('../../assets/samples/sample-speech.mp3', import.meta.url));
    if (!res.ok) throw new Error('The sample recording didn’t download.');
    open(new File([await res.blob()], 'sample-speech.mp3', { type: 'audio/mpeg' }));
  } catch (err) {
    toast(err.message, { error: true });
  }
});
