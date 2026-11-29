// Unit tests for the on-device AI tools: background remover and audio to text. Run with: npm test
// The models themselves aren't loaded here; these cover everything around them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import * as bg from '../src/tools/background-remover/logic.js';
import * as at from '../src/tools/audio-to-text/logic.js';
import { transcribe } from '../src/tools/audio-to-text/whisper.js';
import { threadCount } from '../src/assets/js/ai-runtime.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

// ------------------------------------------------------------ shared runtime

test('ai: threads only when the page is cross-origin isolated', () => {
  assert.equal(threadCount(8, false), 1);
  assert.equal(threadCount(8, true), 7);
  assert.equal(threadCount(2, true), 1);
  assert.equal(threadCount(32, true), 8);
});

test('ai: model manifests list parts that fit the host and add up', async () => {
  for (const id of [bg.MODEL_ID, ...Object.keys(at.MODELS)]) {
    const m = JSON.parse(await readFile(new URL(`../src/assets/models/${id}/manifest.json`, import.meta.url), 'utf8'));
    assert.equal(m.id, id);
    assert.ok(m.partSize <= 25 * 1024 * 1024, 'parts must stay under the 25 MiB file limit');
    for (const [key, file] of Object.entries(m.files)) {
      assert.match(file.sha256, /^[0-9a-f]{64}$/, `${id} ${key} checksum`);
      assert.equal(file.parts.length, Math.ceil(file.size / m.partSize), `${id} ${key} part count`);
    }
    if (m.whisper) {
      assert.equal(m.whisper.timestamp_begin, m.whisper.no_timestamps + 1);
      assert.equal(Object.keys(m.whisper.languages).length, 99);
      for (const code of Object.keys(m.whisper.languages)) assert.ok(at.LANGUAGES[code], `language name for ${code}`);
    }
  }
});

// ------------------------------------------------------------ background remover

test('background: the model input is planar RGB, scaled by the brightest value, minus the mean', () => {
  // 2 × 2 pixels; the brightest channel value is 200
  const rgba = new Uint8ClampedArray([200, 100, 0, 255, 0, 0, 0, 255, 100, 100, 100, 255, 50, 150, 200, 0]);
  const t = bg.toTensor(rgba, 2, [0.5, 0.25, 0], [1, 1, 1]);
  assert.equal(t.length, 12);
  close(t[0], 1 - 0.5, 1e-6, 'R of pixel 0');
  close(t[4], 0.5 - 0.25, 1e-6, 'G of pixel 0');
  close(t[8], 0, 1e-6, 'B of pixel 0');
  close(t[11], 1 - 0, 1e-6, 'B of pixel 3');
  assert.throws(() => bg.toTensor(new Uint8ClampedArray(4), 2));
});

test('background: masks are stretched to 0–255, and a flat output means no subject', () => {
  assert.deepEqual([...bg.toMask(Float32Array.from([0.2, 0.6, 1.0]))], [0, 128, 255]);
  assert.deepEqual([...bg.toMask(Float32Array.from([0.5, 0.5]))], [0, 0]);
  assert.equal(bg.coverage(Uint8ClampedArray.from([0, 255, 200, 10])), 0.5);
});

test('background: soft edges keep the mask, crisp edges drop haze', () => {
  const soft = bg.edgeCurve('soft');
  const crisp = bg.edgeCurve('crisp');
  assert.equal(soft[77], 77);
  assert.equal(crisp[0], 0);
  assert.equal(crisp[70], 0); // under 30%: gone
  assert.equal(crisp[200], 255); // over 70%: solid
  for (let v = 1; v < 256; v++) assert.ok(crisp[v] >= crisp[v - 1], 'crisp curve never goes down');
});

test('background: crop to the subject, with a margin, inside the image', () => {
  const mask = new Uint8ClampedArray(10 * 10);
  assert.equal(bg.subjectBox(mask, 10, 10), null);
  mask[3 * 10 + 4] = 255;
  mask[6 * 10 + 7] = 30;
  mask[8 * 10 + 1] = 10; // below the threshold
  assert.deepEqual(bg.subjectBox(mask, 10, 10), { x: 4, y: 3, width: 4, height: 4 });
  // mask is 10 × 10, image 1000 × 500: x scales by 100, y by 50; margin 3% of 1000 = 30
  assert.deepEqual(bg.cropBox({ x: 4, y: 3, width: 4, height: 4 }, 10, 10, 1000, 500), { x: 370, y: 120, width: 460, height: 260 });
  assert.deepEqual(bg.cropBox({ x: 0, y: 0, width: 10, height: 10 }, 10, 10, 1000, 500), { x: 0, y: 0, width: 1000, height: 500 });
  assert.deepEqual(bg.cropBox(null, 10, 10, 80, 60), { x: 0, y: 0, width: 80, height: 60 });
});

test('background: output size, preview fit, background and file name', () => {
  assert.deepEqual(bg.outputSize(4000, 3000), { width: 4000, height: 3000, scale: 1 });
  assert.deepEqual(bg.outputSize(12000, 6000), { width: 6000, height: 3000, scale: 0.5 });
  assert.deepEqual(bg.fitInside(1200, 600, 600, 600), { width: 600, height: 300 });
  assert.deepEqual(bg.fitInside(100, 50, 600, 600), { width: 100, height: 50 });
  assert.equal(bg.backgroundFill('transparent', '#123456', 'image/png'), null);
  assert.equal(bg.backgroundFill('transparent', '#123456', 'image/jpeg'), '#ffffff');
  assert.equal(bg.backgroundFill('white', '', 'image/png'), '#ffffff');
  assert.equal(bg.backgroundFill('color', '#123456', 'image/webp'), '#123456');
  assert.equal(bg.backgroundFill('color', 'red', 'image/png'), '#ffffff');
  assert.equal(bg.resultName('IMG_1234.HEIC', 'png'), 'IMG_1234-no-background.png');
  assert.equal(bg.resultName('a/b:c.jpg', 'jpg'), 'a-b-c-no-background.jpg');
  assert.equal(bg.resultName('', 'webp'), 'photo-no-background.webp');
});

// ------------------------------------------------------------ audio to text: spectrogram

test('audio: Hann window and the Slaney mel scale', () => {
  const w = at.hannWindow(400);
  assert.equal(w[0], 0);
  close(w[200], 1, 1e-12);
  close(at.hzToMel(1000), 15, 1e-9);
  close(at.melToHz(15), 1000, 1e-9);
  for (const hz of [0, 300, 999, 1000, 4321, 8000]) close(at.melToHz(at.hzToMel(hz)), hz, 1e-6);
});

test('audio: mel filters match librosa.filters.mel(sr=16000, n_fft=400, n_mels=80)', () => {
  const f = at.melFilters(80, 400, 16000);
  const w = (m, k) => f.weights[m * f.bins + k];
  let sum = 0;
  for (const v of f.weights) sum += v;
  close(sum, 1.9990241527557373, 1e-5, 'sum of all weights');
  close(w(0, 1), 0.02486259490251541, 1e-7);
  close(w(10, 11), 0.004954374860972166, 1e-7);
  close(w(40, 43), 0.014735566452145576, 1e-7);
  close(w(60, 93), 0.006591092795133591, 1e-7);
  close(w(79, 192), 0.0031647118739783764, 1e-7);
  assert.equal(w(0, 2), 0);
  assert.deepEqual([f.start[60], f.end[60]], [90, 97]);
  assert.deepEqual([f.start[79], f.end[79]], [186, 200]);
});

test('audio: the FFT matches a direct DFT for Whisper’s 400 points and other sizes', () => {
  for (const n of [400, 8, 12, 30, 7]) {
    const fft = at.createFFT(n);
    const x = Float64Array.from({ length: n }, (_, i) => Math.sin(i * 1.3) + 0.5 * Math.cos(i * 0.7));
    const re = Float64Array.from(x);
    const im = new Float64Array(n);
    fft(re, im);
    for (const k of [0, 1, 2, Math.floor(n / 3), n - 1]) {
      let r = 0;
      let i = 0;
      for (let t = 0; t < n; t++) {
        r += x[t] * Math.cos((2 * Math.PI * k * t) / n);
        i -= x[t] * Math.sin((2 * Math.PI * k * t) / n);
      }
      close(re[k], r, 1e-9, `n=${n} k=${k} re`);
      close(im[k], i, 1e-9, `n=${n} k=${k} im`);
    }
  }
});

test('audio: log-mel spectrogram matches Whisper’s (NumPy reference, 440 + 1200 Hz tone)', () => {
  const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 16000) + 0.2 * Math.sin((2 * Math.PI * 1200 * i) / 16000));
  const mel = at.logMelSpectrogram(samples, 0);
  assert.equal(mel.length, 80 * 3000);
  const v = (m, t) => mel[m * 3000 + t];
  close(v(0, 0), 1.0121177646578734, 2e-4);
  close(v(12, 10), 1.2935234144608538, 2e-4);
  close(v(30, 50), 1.1783875875442362, 2e-4);
  close(v(30, 99), 1.178029617269298, 2e-4);
  close(v(60, 40), -0.5617962322341687, 2e-4);
  close(v(79, 2999), -0.5617962322341687, 2e-4); // the silent padding sits at the floor
  let sum = 0;
  for (const x of mel) sum += x;
  close(sum / mel.length, -0.5547820738622756, 1e-4, 'mean');
});

test('audio: channels, silence and frame counts', () => {
  assert.deepEqual([...at.mixToMono([Float32Array.from([1, 0]), Float32Array.from([0, 1])])], [0.5, 0.5]);
  const one = Float32Array.from([0.1]);
  assert.equal(at.mixToMono([one]), one);
  assert.equal(at.isSilent(new Float32Array(100)), true);
  assert.equal(at.isSilent(Float32Array.from([0, 0.2])), false);
  assert.equal(at.contentFrames(16000), 100);
  assert.equal(at.contentFrames(16001), 101);
});

// ------------------------------------------------------------ audio to text: tokens and decoding rules

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

test('audio: token table decodes bytes, including characters split across tokens', () => {
  const euro = Buffer.from('€', 'utf8'); // 3 bytes
  const text = [`${b64('Hello')} 0`, `${b64(' world')} 1`, `${euro.subarray(0, 2).toString('base64')} 2`, `${euro.subarray(2).toString('base64')} 3`, '= 4', ''].join('\n');
  const table = at.parseTokens(text);
  assert.equal(at.decodeTokens([0, 1], table), 'Hello world');
  assert.equal(at.decodeTokens([0, 2, 3], table), 'Hello€');
  assert.equal(at.decodeTokens([0, 4, 99, 1], table), 'Hello world'); // placeholders and special ids add nothing
});

const RULES = { eot: 10, blank: 1, tsBegin: 13, suppress: Int32Array.from([5]), maxInitialTs: 3 };
const fresh = (fill = 0) => new Float32Array(20).fill(fill);
const allowed = (logits) => [...logits].map((v, i) => (v > -Infinity ? i : -1)).filter((i) => i >= 0);

test('audio: timestamp rules at the start of a window', () => {
  const l = fresh();
  at.applyTimestampRules(l, [], RULES);
  assert.deepEqual(allowed(l), [13, 14, 15, 16]); // only a first timestamp, within maxInitialTs
});

test('audio: timestamp rules keep timestamps in pairs and moving forward', () => {
  let l = fresh();
  l[2] = 5; // text is clearly more likely than any timestamp
  at.applyTimestampRules(l, [13, 2], RULES);
  assert.equal(l[5], -Infinity, 'suppressed token');
  assert.equal(l[13], -Infinity, 'no going back to the first timestamp');
  assert.ok(l[14] > -Infinity && l[2] > -Infinity && l[10] > -Infinity);

  l = fresh();
  l[10] = 5; // the end is likely
  at.applyTimestampRules(l, [13, 2, 15], RULES); // a segment just closed: no words, only the end or a timestamp
  assert.deepEqual(allowed(l), [10, 11, 12, 15, 16, 17, 18, 19]); // (11 and 12 stand in for control tokens)

  l = fresh();
  at.applyTimestampRules(l, [13, 2, 15, 15], RULES); // a pair: words must follow
  assert.deepEqual(allowed(l), [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12]);
});

test('audio: a timestamp wins when timestamps together beat every word', () => {
  const l = fresh();
  l[2] = 1; // best word, but 7 timestamps at 0 add up to more
  at.applyTimestampRules(l, [13, 2], RULES);
  assert.ok(allowed(l).every((i) => i >= 13));
});

test('audio: sampling with temperature 0 is greedy; otherwise it follows the probabilities', () => {
  const l = Float32Array.from([0, 3, 1, -Infinity]);
  assert.equal(at.sampleToken(l, 0), 1);
  assert.equal(at.argmax(l), 1);
  assert.equal(at.sampleToken(l, 1, () => 0), 0);
  assert.equal(at.sampleToken(l, 1, () => 0.9999), 2);
  close(at.logSumExp(Float32Array.from([0, 0])), Math.log(2), 1e-9);
});

test('audio: tokens become timed segments, and the next window starts after the last full one', () => {
  const opts = { tsBegin: 100, eot: 50, timeOffset: 30, windowFrames: 3000 };
  // <0.00> a b <2.00><2.00> c <4.00> : ends on a single timestamp, so the whole window is done
  let r = at.segmentsFromTokens([100, 1, 2, 200, 200, 3, 300, 50], opts);
  assert.deepEqual(r.segments.map((s) => [s.start, s.end, s.tokens]), [[30, 32, [1, 2]], [32, 34, [3]]]);
  assert.equal(r.seekFrames, 3000);
  // <0.00> a <1.00><1.00> b … cut off: resume at 1.00 s (100 frames) and decode "b" again
  r = at.segmentsFromTokens([100, 1, 150, 150, 2], opts);
  assert.deepEqual(r.segments.map((s) => [s.start, s.end, s.tokens]), [[30, 31, [1]]]);
  assert.equal(r.seekFrames, 100);
  // no pair at all: one segment for the window, ending at the last timestamp
  r = at.segmentsFromTokens([100, 1, 2, 250], { ...opts, windowFrames: 1200 });
  assert.deepEqual(r.segments.map((s) => [s.start, s.end, s.tokens]), [[30, 33, [1, 2]]]);
  assert.equal(r.seekFrames, 1200);
});

test('audio: a word repeated at a 30-second seam is dropped once', () => {
  assert.equal(at.trimRepeatedStart('to connect her parent forever with the', 'the race and descent'), 'race and descent');
  assert.equal(at.trimRepeatedStart('Hello, World.', 'world is big'), 'is big');
  assert.equal(at.trimRepeatedStart('one two three', 'two three four'), 'four');
  assert.equal(at.trimRepeatedStart('nothing shared', 'here at all'), 'here at all');
  assert.equal(at.trimRepeatedStart('', 'first line'), 'first line');
  assert.equal(at.trimRepeatedStart('ends with the', 'the'), '');
});

test('audio: repeated text compresses well; normal speech does not', async () => {
  assert.ok((await at.compressionRatio('thank you '.repeat(40))) > 2.4);
  assert.ok((await at.compressionRatio('God, as a direct consequence of the sin which man thus punished, had given her a lovely child.')) < 2.4);
  assert.equal(await at.compressionRatio(''), 1);
});

// ------------------------------------------------------------ audio to text: output

test('audio: times for subtitles and for the list', () => {
  assert.equal(at.formatTimestamp(3725.5), '01:02:05,500');
  assert.equal(at.formatTimestamp(0.0004, '.'), '00:00:00.000');
  assert.equal(at.formatTimestamp(59.9996), '00:01:00,000');
  assert.equal(at.formatClock(75), '1:15');
  assert.equal(at.formatClock(3725), '1:02:05');
  assert.equal(at.formatClock(-3), '0:00');
});

test('audio: TXT, SRT and VTT', () => {
  const segs = at.cleanSegments([{ start: 0, end: 2.5, text: ' Hello there. ' }, { start: 2.5, end: 2.5, text: 'Short' }, { start: 3, end: 4, text: '   ' }, { start: 61, end: 70, text: 'Past the end' }], 65);
  assert.deepEqual(segs, [{ start: 0, end: 2.5, text: 'Hello there.' }, { start: 2.5, end: 2.7, text: 'Short' }, { start: 61, end: 65, text: 'Past the end' }]);
  assert.equal(at.toText(segs), 'Hello there.\nShort\nPast the end');
  assert.equal(at.toText(segs.slice(0, 1), { timestamps: true }), '[0:00] Hello there.');
  assert.equal(at.toSrt(segs.slice(0, 2)), '1\n00:00:00,000 --> 00:00:02,500\nHello there.\n\n2\n00:00:02,500 --> 00:00:02,700\nShort\n');
  assert.equal(at.toVtt(segs.slice(0, 1)), 'WEBVTT\n\n00:00:00.000 --> 00:00:02.500\nHello there.\n');
});

test('audio: file names and file types', () => {
  assert.equal(at.transcriptName('Interview.final.m4a', 'srt'), 'Interview.final.srt');
  assert.equal(at.transcriptName('', 'txt'), 'transcript.txt');
  assert.equal(at.isMediaFile('memo.m4a', ''), true);
  assert.equal(at.isMediaFile('clip', 'video/quicktime'), true);
  assert.equal(at.isMediaFile('notes.pdf', 'application/pdf'), false);
});

// ------------------------------------------------------------ audio to text: the whole loop, with a stand-in model

test('audio: transcribe() runs windows, detects the language and returns timed text', async () => {
  // vocabulary: text 0–9, then special tokens, then 1501 timestamps
  const meta = {
    n_mels: 80, n_vocab: 19 + 1501, n_text_ctx: 448, eot: 10, sot: 11, translate: 13, transcribe: 14, sot_lm: 15, sot_prev: 16,
    no_speech: 17, no_timestamps: 18, timestamp_begin: 19, blank_id: 1, multilingual: true, languages: { en: 12 }, non_speech_tokens: [9],
  };
  const tokens = at.parseTokens(`${b64('Hi')} 2\n${b64(' there')} 3`);
  const next = new Map([[14, 19], [19, 2], [2, 3], [3, 29], [29, 10]]); // <0.00> Hi there <0.20> end
  const seen = [];
  const row = (prefer) => {
    const r = new Float32Array(meta.n_vocab);
    r[prefer] = 12;
    return r;
  };
  const model = {
    meta,
    tokens,
    encode: async (mel) => {
      assert.equal(mel.length, 80 * 3000);
      return {};
    },
    decode: async (toks, cache, cross, offset) => {
      seen.push([...toks]);
      if (toks.length === 1 && toks[0] === meta.sot) return { logits: row(12), cache: {} }; // language: English
      const rows = toks.map((t) => row(next.get(t) ?? 10));
      const logits = new Float32Array(rows.length * meta.n_vocab);
      rows.forEach((r, i) => logits.set(r, i * meta.n_vocab));
      return { logits, cache: { offset } };
    },
  };
  const langs = [];
  const progress = [];
  const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.1 * Math.sin(i / 5));
  const res = await transcribe(samples, model, {}, { onLanguage: (l) => langs.push(l.code), onSegments: (s, done) => progress.push(done) });
  assert.deepEqual(langs, ['en']);
  assert.deepEqual(seen[1], [11, 12, 14], 'prompt: start, English, transcribe');
  assert.deepEqual(res.segments, [{ start: 0, end: 0.2, text: 'Hi there' }]);
  assert.equal(res.language, 'en');
  assert.deepEqual(progress, [1]);
});
