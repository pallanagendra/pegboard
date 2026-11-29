// Audio to text helpers that don't touch the browser, so they can be unit tested in Node:
// Whisper's log-mel spectrogram, its tokenizer, the timestamp rules used while decoding,
// and the TXT, SRT and VTT formats.

export const MODELS = {
  'whisper-base-1': { label: 'Accurate', mb: 75, note: 'Whisper base. Fewer mistakes, but about three times slower: roughly as long as the recording.' },
  'whisper-tiny-1': { label: 'Fast', mb: 40, note: 'Whisper tiny. About three times faster, and fine for clear speech and long recordings.' },
};
export const DEFAULT_MODEL = 'whisper-base-1';

export const SAMPLE_RATE = 16000;
export const N_FFT = 400;
export const HOP = 160;
export const N_FRAMES = 3000; // 30 seconds: the window Whisper listens to at a time
export const WINDOW_SAMPLES = N_FRAMES * HOP;
export const SECONDS_PER_TOKEN = 0.02; // timestamp tokens count in steps of 20 ms
export const FRAMES_PER_TOKEN = 2;

// Language names for the codes the multilingual models know, in English.
export const LANGUAGES = {
  af: 'Afrikaans', sq: 'Albanian', am: 'Amharic', ar: 'Arabic', hy: 'Armenian', as: 'Assamese', az: 'Azerbaijani', ba: 'Bashkir',
  eu: 'Basque', be: 'Belarusian', bn: 'Bengali', bs: 'Bosnian', br: 'Breton', bg: 'Bulgarian', my: 'Burmese', ca: 'Catalan',
  zh: 'Chinese', hr: 'Croatian', cs: 'Czech', da: 'Danish', nl: 'Dutch', en: 'English', et: 'Estonian', fo: 'Faroese',
  fi: 'Finnish', fr: 'French', gl: 'Galician', ka: 'Georgian', de: 'German', el: 'Greek', gu: 'Gujarati', ht: 'Haitian Creole',
  ha: 'Hausa', haw: 'Hawaiian', he: 'Hebrew', hi: 'Hindi', hu: 'Hungarian', is: 'Icelandic', id: 'Indonesian', it: 'Italian',
  ja: 'Japanese', jw: 'Javanese', kn: 'Kannada', kk: 'Kazakh', km: 'Khmer', ko: 'Korean', lo: 'Lao', la: 'Latin',
  lv: 'Latvian', ln: 'Lingala', lt: 'Lithuanian', lb: 'Luxembourgish', mk: 'Macedonian', mg: 'Malagasy', ms: 'Malay', ml: 'Malayalam',
  mt: 'Maltese', mi: 'Maori', mr: 'Marathi', mn: 'Mongolian', ne: 'Nepali', no: 'Norwegian', nn: 'Norwegian Nynorsk', oc: 'Occitan',
  ps: 'Pashto', fa: 'Persian', pl: 'Polish', pt: 'Portuguese', pa: 'Punjabi', ro: 'Romanian', ru: 'Russian', sa: 'Sanskrit',
  sr: 'Serbian', sn: 'Shona', sd: 'Sindhi', si: 'Sinhala', sk: 'Slovak', sl: 'Slovenian', so: 'Somali', es: 'Spanish',
  su: 'Sundanese', sw: 'Swahili', sv: 'Swedish', tl: 'Tagalog', tg: 'Tajik', ta: 'Tamil', tt: 'Tatar', te: 'Telugu',
  th: 'Thai', bo: 'Tibetan', tr: 'Turkish', tk: 'Turkmen', uk: 'Ukrainian', ur: 'Urdu', uz: 'Uzbek', vi: 'Vietnamese',
  cy: 'Welsh', yi: 'Yiddish', yo: 'Yoruba',
};

// ------------------------------------------------------------ spectrogram

/** Periodic Hann window, as torch.hann_window(n) makes it. */
export function hannWindow(n = N_FFT) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

// Slaney mel scale (librosa's default): linear below 1 kHz, logarithmic above.
const F_SP = 200 / 3;
const MIN_LOG_HZ = 1000;
const MIN_LOG_MEL = MIN_LOG_HZ / F_SP;
const LOG_STEP = Math.log(6.4) / 27;
export const hzToMel = (hz) => (hz >= MIN_LOG_HZ ? MIN_LOG_MEL + Math.log(hz / MIN_LOG_HZ) / LOG_STEP : hz / F_SP);
export const melToHz = (mel) => (mel >= MIN_LOG_MEL ? MIN_LOG_HZ * Math.exp(LOG_STEP * (mel - MIN_LOG_MEL)) : F_SP * mel);

/**
 * Mel filter bank, the same numbers as librosa.filters.mel(sr, n_fft, n_mels) with Slaney normalisation.
 * Returns { weights: Float32Array(nMels × bins), start, end } where filter m only touches bins start[m]..end[m]-1.
 */
export function melFilters(nMels = 80, nFft = N_FFT, sr = SAMPLE_RATE) {
  const bins = nFft / 2 + 1;
  const fft = Array.from({ length: bins }, (_, i) => (i * sr) / nFft);
  const lo = hzToMel(0);
  const hi = hzToMel(sr / 2);
  const mels = Array.from({ length: nMels + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (nMels + 1)));
  const weights = new Float32Array(nMels * bins);
  const start = new Int32Array(nMels);
  const end = new Int32Array(nMels);
  for (let m = 0; m < nMels; m++) {
    const enorm = 2 / (mels[m + 2] - mels[m]);
    start[m] = bins;
    for (let k = 0; k < bins; k++) {
      const lower = (fft[k] - mels[m]) / (mels[m + 1] - mels[m]);
      const upper = (mels[m + 2] - fft[k]) / (mels[m + 2] - mels[m + 1]);
      const w = Math.max(0, Math.min(lower, upper)) * enorm;
      weights[m * bins + k] = w;
      if (w > 0) {
        if (k < start[m]) start[m] = k;
        end[m] = k + 1;
      }
    }
    if (start[m] > end[m]) start[m] = end[m];
  }
  return { weights, start, end, bins };
}

function factorize(n) {
  const out = [];
  for (const p of [4, 2, 3, 5]) {
    while (n % p === 0) {
      out.push(p);
      n /= p;
    }
  }
  for (let p = 7; n > 1; p += 2) {
    while (n % p === 0) {
      out.push(p);
      n /= p;
    }
  }
  return out;
}

/**
 * A complex FFT for any size (mixed radix, decimation in time). Whisper uses 400 points,
 * which isn't a power of two. Returns fft(re, im) that transforms Float64Arrays in place.
 */
export function createFFT(n) {
  const factors = factorize(n);
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  const scratchRe = factors.map(() => new Float64Array(n));
  const scratchIm = factors.map(() => new Float64Array(n));
  const tmpRe = new Float64Array(16);
  const tmpIm = new Float64Array(16);

  // out[0..len) = DFT of in[offset + stride * j], j < len
  function rec(inRe, inIm, offset, stride, len, outRe, outIm, outOffset, depth) {
    if (len === 1) {
      outRe[outOffset] = inRe[offset];
      outIm[outOffset] = inIm[offset];
      return;
    }
    const p = factors[depth];
    const m = len / p;
    const sRe = scratchRe[depth];
    const sIm = scratchIm[depth];
    for (let r = 0; r < p; r++) rec(inRe, inIm, offset + r * stride, stride * p, m, sRe, sIm, outOffset + r * m, depth + 1);
    const step = n / len; // twiddle table step for this size
    for (let k = 0; k < m; k++) {
      for (let r = 0; r < p; r++) {
        // twiddle W_len^(r k) applied to the r-th sub-transform
        const idx = (r * k * step) % n;
        const aRe = sRe[outOffset + r * m + k];
        const aIm = sIm[outOffset + r * m + k];
        tmpRe[r] = aRe * cos[idx] - aIm * sin[idx];
        tmpIm[r] = aRe * sin[idx] + aIm * cos[idx];
      }
      for (let q = 0; q < p; q++) {
        let accRe = 0;
        let accIm = 0;
        for (let r = 0; r < p; r++) {
          const idx = (((r * q * m) % len) * step) % n; // W_len^(r q m) = W_p^(r q)
          accRe += tmpRe[r] * cos[idx] - tmpIm[r] * sin[idx];
          accIm += tmpRe[r] * sin[idx] + tmpIm[r] * cos[idx];
        }
        outRe[outOffset + k + q * m] = accRe;
        outIm[outOffset + k + q * m] = accIm;
      }
    }
  }

  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  return function fft(re, im) {
    rec(re, im, 0, 1, n, outRe, outIm, 0, 0);
    re.set(outRe);
    im.set(outIm);
  };
}

/** Sample i of the audio as torch.stft(center=True) sees it: mirrored before the start, silence after the end. */
function sampleAt(samples, i) {
  if (i < 0) i = -i;
  return i < samples.length ? samples[i] : 0;
}

/**
 * Whisper's input for the 30 seconds starting at sample `start`: an 80 × 3000 log-mel spectrogram
 * (row-major, one row per mel band), scaled the way the model was trained. Audio past the end counts as silence.
 */
export function logMelSpectrogram(samples, start = 0, { filters = melFilters(), window = hannWindow(), fft = createFFT(N_FFT), nFrames = N_FRAMES } = {}) {
  const nMels = filters.start.length;
  const bins = filters.bins;
  const out = new Float32Array(nMels * nFrames);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const power = new Float64Array(bins);
  let max = -Infinity;
  const half = N_FFT / 2;
  for (let t = 0; t < nFrames; t++) {
    const center = start + t * HOP;
    for (let k = 0; k < N_FFT; k++) {
      re[k] = sampleAt(samples, center - half + k) * window[k];
      im[k] = 0;
    }
    fft(re, im);
    for (let k = 0; k < bins; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < nMels; m++) {
      let acc = 0;
      const row = m * bins;
      for (let k = filters.start[m]; k < filters.end[m]; k++) acc += filters.weights[row + k] * power[k];
      const v = Math.log10(Math.max(acc, 1e-10));
      out[m * nFrames + t] = v;
      if (v > max) max = v;
    }
  }
  const floor = max - 8;
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], floor) + 4) / 4;
  return out;
}

/** Number of 10 ms frames that hold audio (the rest of the last window is padding). */
export function contentFrames(sampleCount) {
  return Math.ceil(sampleCount / HOP);
}

/** Mix an AudioBuffer's channels (arrays of samples) down to one. */
export function mixToMono(channels) {
  if (channels.length === 1) return channels[0];
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) for (let i = 0; i < n; i++) out[i] += ch[i];
  for (let i = 0; i < n; i++) out[i] /= channels.length;
  return out;
}

/** Is there anything louder than near-silence in the audio? */
export function isSilent(samples, threshold = 0.003) {
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > threshold) return false;
  return true;
}

// ------------------------------------------------------------ tokens

/** tokens.txt ("<base64 bytes> <id>" per line) → bytes for each token id. */
export function parseTokens(text) {
  const table = [];
  for (const line of text.split('\n')) {
    const space = line.lastIndexOf(' ');
    if (space < 0) continue;
    const id = Number(line.slice(space + 1));
    let raw = '';
    try {
      raw = atob(line.slice(0, space).trim());
    } catch {
      /* a placeholder entry (such as id 50256) decodes to nothing */
    }
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    table[id] = bytes;
  }
  return table;
}

const utf8 = new TextDecoder('utf-8');

/** Text tokens → text. Special tokens (timestamps, language, end) are skipped. */
export function decodeTokens(ids, table) {
  let size = 0;
  for (const id of ids) if (table[id]) size += table[id].length;
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const id of ids) {
    const b = table[id];
    if (!b) continue;
    bytes.set(b, at);
    at += b.length;
  }
  return utf8.decode(bytes);
}

/** Tokens the model may never write: punctuation-only noise tokens and control tokens. */
export function suppressedTokens(meta) {
  const ids = new Set(meta.non_speech_tokens);
  for (const k of ['transcribe', 'translate', 'sot', 'sot_prev', 'sot_lm', 'no_speech', 'no_timestamps']) ids.add(meta[k]);
  for (const id of Object.values(meta.languages)) ids.add(id);
  return Int32Array.from(ids);
}

/** log(sum(exp(x))) over x[from..to), safely. */
export function logSumExp(x, from = 0, to = x.length) {
  let max = -Infinity;
  for (let i = from; i < to; i++) if (x[i] > max) max = x[i];
  if (max === -Infinity) return -Infinity;
  let sum = 0;
  for (let i = from; i < to; i++) sum += Math.exp(x[i] - max);
  return max + Math.log(sum);
}

/**
 * Change the logits for the next token in place, following Whisper's own decoding rules:
 * no blank or end at the very start, no suppressed tokens, timestamps in pairs that never go
 * backwards, a first timestamp within the first second, and a timestamp whenever timestamps
 * together are more likely than any single word.
 */
export function applyTimestampRules(logits, sampled, { eot, blank, tsBegin, suppress, maxInitialTs = 50 }) {
  const NEG = -Infinity;
  const vocab = logits.length;
  if (sampled.length === 0) {
    logits[blank] = NEG;
    logits[eot] = NEG;
  }
  for (const id of suppress) if (id < vocab) logits[id] = NEG;

  const n = sampled.length;
  const last = n >= 1 && sampled[n - 1] >= tsBegin;
  const penultimate = n < 2 || sampled[n - 2] >= tsBegin;
  if (last) {
    if (penultimate) for (let i = tsBegin; i < vocab; i++) logits[i] = NEG; // a pair is complete: words next
    else for (let i = 0; i < eot; i++) logits[i] = NEG; // the closing timestamp of a pair (or the end) must follow
  }
  let lastTs = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (sampled[i] >= tsBegin) {
      lastTs = sampled[i];
      break;
    }
  }
  if (lastTs >= 0) {
    // timestamps never go back, and each segment lasts at least one step
    const floor = last && !penultimate ? lastTs : lastTs + 1;
    for (let i = tsBegin; i < Math.min(floor, vocab); i++) logits[i] = NEG;
  }
  if (n === 0) {
    for (let i = 0; i < tsBegin; i++) logits[i] = NEG;
    for (let i = tsBegin + maxInitialTs + 1; i < vocab; i++) logits[i] = NEG;
  }
  const lse = logSumExp(logits);
  const tsLogprob = logSumExp(logits, tsBegin, vocab) - lse;
  let maxText = -Infinity;
  for (let i = 0; i < tsBegin; i++) if (logits[i] > maxText) maxText = logits[i];
  if (tsLogprob > maxText - lse) for (let i = 0; i < tsBegin; i++) logits[i] = NEG;
}

/** Index of the largest value. */
export function argmax(x) {
  let best = 0;
  for (let i = 1; i < x.length; i++) if (x[i] > x[best]) best = i;
  return best;
}

/** Draw a token from softmax(logits / temperature); `random` returns a number in [0, 1). */
export function sampleToken(logits, temperature, random = Math.random) {
  if (!(temperature > 0)) return argmax(logits);
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
  let sum = 0;
  const p = new Float64Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    p[i] = logits[i] === -Infinity ? 0 : Math.exp((logits[i] - max) / temperature);
    sum += p[i];
  }
  let r = random() * sum;
  for (let i = 0; i < p.length; i++) {
    r -= p[i];
    if (r <= 0 && p[i] > 0) return i;
  }
  return argmax(logits);
}

/**
 * Split one window's tokens into timed segments, the way Whisper's own transcribe() does,
 * and work out how far to move on. Times are in seconds; `windowFrames` is how much of the
 * 30-second window holds audio.
 */
export function segmentsFromTokens(tokens, { tsBegin, eot, timeOffset = 0, windowFrames = N_FRAMES }) {
  const toks = tokens.filter((t) => t !== eot);
  const isTs = toks.map((t) => t >= tsBegin);
  const segments = [];
  const single = toks.length >= 2 && !isTs[toks.length - 2] && isTs[toks.length - 1];
  const slices = [];
  for (let i = 1; i < toks.length; i++) if (isTs[i - 1] && isTs[i]) slices.push(i);
  let seek;
  if (slices.length) {
    if (single) slices.push(toks.length);
    let from = 0;
    for (const to of slices) {
      const part = toks.slice(from, to);
      const start = timeOffset + (part[0] - tsBegin) * SECONDS_PER_TOKEN;
      const end = timeOffset + (part[part.length - 1] - tsBegin) * SECONDS_PER_TOKEN;
      segments.push({ start, end, tokens: part.filter((t) => t < eot), all: part });
      from = to;
    }
    seek = single ? windowFrames : (toks[from - 1] - tsBegin) * FRAMES_PER_TOKEN;
  } else {
    let duration = windowFrames / 100;
    const stamps = toks.filter((t) => t >= tsBegin);
    if (stamps.length && stamps[stamps.length - 1] !== tsBegin) duration = (stamps[stamps.length - 1] - tsBegin) * SECONDS_PER_TOKEN;
    segments.push({ start: timeOffset, end: timeOffset + duration, tokens: toks.filter((t) => t < eot), all: toks });
    seek = windowFrames;
  }
  if (!(seek > 0)) seek = windowFrames; // always move forward
  return { segments, seekFrames: Math.min(seek, windowFrames) };
}

/**
 * How much text compresses (zlib): Whisper's sign that it got stuck repeating itself.
 * Above 2.4 the window is decoded again with a little randomness.
 */
export async function compressionRatio(text) {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length || typeof CompressionStream === 'undefined') return 1;
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = await new Response(stream).arrayBuffer();
  return bytes.length / compressed.byteLength;
}

/**
 * Whisper listens 30 seconds at a time, and a word right at the seam can come out twice:
 * "...forever with the" then "the race and...". If `next` starts with the last 1–4 words of `prev`
 * (ignoring case and punctuation), those words are dropped from `next`.
 */
export function trimRepeatedStart(prev, next) {
  const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');
  const a = String(prev || '').split(/\s+/).filter(Boolean);
  const b = String(next || '').split(/\s+/).filter(Boolean);
  for (let k = Math.min(4, a.length, b.length); k >= 1; k--) {
    const tail = a.slice(-k).map(norm);
    const head = b.slice(0, k).map(norm);
    if (tail.every((w, i) => w && w === head[i])) return b.slice(k).join(' ');
  }
  return String(next || '');
}

// ------------------------------------------------------------ output

/** 3725.5 → "01:02:05,500" (SRT) or "01:02:05.500" (VTT). */
export function formatTimestamp(seconds, separator = ',') {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const pad = (v, n = 2) => String(v).padStart(n, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}${separator}${pad(ms % 1000, 3)}`;
}

/** 75 → "1:15", 3725 → "1:02:05": the short time shown next to each line. */
export function formatClock(seconds) {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Tidy segments for output: trimmed text, no empty lines, times in order and inside the audio. */
export function cleanSegments(segments, duration = Infinity) {
  const out = [];
  for (const seg of segments) {
    const text = String(seg.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const start = Math.min(Math.max(0, seg.start), duration);
    const end = Math.min(Math.max(seg.end, start + 0.2), duration === Infinity ? Infinity : Math.max(duration, start + 0.2));
    out.push({ start, end, text });
  }
  return out;
}

export function toText(segments, { timestamps = false } = {}) {
  return segments.map((s) => (timestamps ? `[${formatClock(s.start)}] ${s.text}` : s.text)).join('\n');
}

export function toSrt(segments) {
  return segments.map((s, i) => `${i + 1}\n${formatTimestamp(s.start)} --> ${formatTimestamp(s.end)}\n${s.text}\n`).join('\n');
}

export function toVtt(segments) {
  return `WEBVTT\n\n${segments.map((s) => `${formatTimestamp(s.start, '.')} --> ${formatTimestamp(s.end, '.')}\n${s.text}\n`).join('\n')}`;
}

/** "Interview.final.m4a" → "Interview.final.srt" */
export function transcriptName(name, ext) {
  const base = String(name || 'transcript').replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'transcript';
  return `${base}.${ext}`;
}

/** Can this file be audio or video? Type first, then the extension (some systems report no type). */
export function isMediaFile(name, type) {
  if (/^(audio|video)\//.test(type || '')) return true;
  return /\.(mp3|m4a|aac|wav|wave|ogg|oga|opus|flac|webm|weba|mp4|m4v|mov|mkv|3gp|amr|aif|aiff|caf|wma)$/i.test(name || '');
}
