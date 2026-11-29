// Whisper's transcription loop: 30 seconds at a time, timestamps on, greedy decoding with
// Whisper's usual fallbacks. The model itself is passed in (`encode` and `decode`), so this file
// runs the same in the browser's worker and in Node tests.
import {
  N_FRAMES, HOP, SAMPLE_RATE, logMelSpectrogram, melFilters, hannWindow, createFFT, contentFrames,
  applyTimestampRules, suppressedTokens, logSumExp, argmax, sampleToken, segmentsFromTokens, decodeTokens, compressionRatio, trimRepeatedStart,
} from './logic.js';

const TEMPERATURES = [0, 0.2, 0.4, 0.6, 0.8, 1];
const MAX_TOKENS = 224; // per 30-second window, as in Whisper
const NO_SPEECH = 0.6;
const LOGPROB_FLOOR = -1;
const COMPRESSION_CEILING = 2.4;

/** Probability of one token from raw logits. */
function probability(logits, id) {
  return Math.exp(logits[id] - logSumExp(logits));
}

/** The most likely language for this window: { code, probability }. */
export async function detectLanguage(model, cross) {
  const { meta } = model;
  const out = await model.decode([meta.sot], null, cross, 0);
  const row = out.logits.subarray(0, meta.n_vocab);
  const codes = Object.keys(meta.languages);
  const ids = codes.map((c) => meta.languages[c]);
  const picked = Float32Array.from(ids, (id) => row[id]);
  const best = argmax(picked);
  const p = Math.exp(picked[best] - logSumExp(picked));
  out.release?.();
  return { code: codes[best], probability: p };
}

/** Decode one window at one temperature. */
async function decodeWindow(model, cross, prompt, temperature, rules, random) {
  const { meta } = model;
  const V = meta.n_vocab;
  let out = await model.decode(prompt, null, cross, 0);
  const sotIndex = prompt.indexOf(meta.sot);
  const noSpeechProb = probability(out.logits.subarray(sotIndex * V, (sotIndex + 1) * V), meta.no_speech);
  let logits = Float32Array.from(out.logits.subarray((prompt.length - 1) * V, prompt.length * V));
  let cache = out.cache;
  let offset = prompt.length;
  const sampled = [];
  let sumLogprob = 0;
  for (let i = 0; i < MAX_TOKENS && offset < meta.n_text_ctx - 1; i++) {
    applyTimestampRules(logits, sampled, rules);
    const token = sampleToken(logits, temperature, random);
    sumLogprob += logits[token] - logSumExp(logits);
    if (token === meta.eot) break;
    sampled.push(token);
    out = await model.decode([token], cache, cross, offset);
    cache = out.cache;
    logits = Float32Array.from(out.logits.subarray(0, V));
    offset++;
  }
  out.release?.();
  return { tokens: sampled, avgLogprob: sumLogprob / (sampled.length + 1), noSpeechProb, temperature };
}

/**
 * Transcribe 16 kHz mono samples.
 *   model: { meta, tokens, encode(mel) → cross, decode(tokens, cache, cross, offset) → { logits, cache } }
 *   options: { language: 'auto' | code, task: 'transcribe' | 'translate' }
 *   onLanguage({ code, probability }), onSegments(segments, doneFraction)
 * Returns { language, segments: [{ start, end, text }] }.
 */
export async function transcribe(samples, model, { language = 'auto', task = 'transcribe', random = Math.random } = {}, { onLanguage = () => {}, onSegments = () => {}, shouldStop = () => false } = {}) {
  const { meta, tokens: table } = model;
  const helpers = { filters: melFilters(meta.n_mels), window: hannWindow(), fft: createFFT(400) };
  const rules = { eot: meta.eot, blank: meta.blank_id, tsBegin: meta.timestamp_begin, suppress: suppressedTokens(meta) };
  const total = contentFrames(samples.length);
  const all = [];
  let lang = language === 'auto' ? null : language;
  let seek = 0;
  // Each window is decoded on its own. (Feeding the previous window's text back in, as Whisper's
  // transcribe() can, sometimes makes it copy that text instead of listening, so a word repeated
  // at a 30-second seam is trimmed afterwards instead.)
  let lastText = '';

  while (seek < total) {
    if (shouldStop()) break;
    const windowFrames = Math.min(N_FRAMES, total - seek);
    const timeOffset = (seek * HOP) / SAMPLE_RATE;
    const mel = logMelSpectrogram(samples, seek * HOP, helpers);
    const cross = await model.encode(mel);
    try {
      if (!lang) {
        const found = meta.multilingual ? await detectLanguage(model, cross) : { code: 'en', probability: 1 };
        lang = found.code;
        onLanguage(found);
      }
      const prompt = [meta.sot];
      if (meta.multilingual) prompt.push(meta.languages[lang] ?? meta.languages.en, task === 'translate' ? meta.translate : meta.transcribe);

      let result = null;
      for (const t of TEMPERATURES) {
        result = await decodeWindow(model, cross, prompt, t, rules, random);
        const text = decodeTokens(result.tokens.filter((id) => id < meta.eot), table);
        const ratio = await compressionRatio(text);
        let retry = ratio > COMPRESSION_CEILING || result.avgLogprob < LOGPROB_FLOOR;
        if (result.noSpeechProb > NO_SPEECH) retry = false; // silence: nothing better to find
        if (!retry) break;
      }

      if (result.noSpeechProb > NO_SPEECH && result.avgLogprob < LOGPROB_FLOOR) {
        seek += windowFrames; // nobody is talking in this window
        onSegments([], Math.min(1, seek / total));
        continue;
      }
      const { segments, seekFrames } = segmentsFromTokens(result.tokens, { tsBegin: meta.timestamp_begin, eot: meta.eot, timeOffset, windowFrames });
      const fresh = segments.map((s) => ({ start: s.start, end: s.end, text: decodeTokens(s.tokens, table).trim() }));
      if (fresh.length) fresh[0].text = trimRepeatedStart(lastText, fresh[0].text);
      const kept = fresh.filter((s) => s.text);
      if (kept.length) lastText = kept[kept.length - 1].text;
      all.push(...kept);
      seek += seekFrames;
      onSegments(kept, Math.min(1, seek / total));
    } finally {
      cross.release?.();
    }
  }
  return { language: lang, segments: all };
}
