// Runs Whisper off the main thread: downloads (or reopens) the model, then transcribes the samples
// it is sent, posting each new line as soon as it's ready.
import { loadRuntime, loadManifest, loadModelFile, createSession, modelUrl, errorText } from '../../assets/js/ai-runtime.js';
import { parseTokens, N_FRAMES, MODELS } from './logic.js';
import { transcribe } from './whisper.js';

let loaded = null; // { id, model }

async function load(id) {
  if (loaded?.id === id) return loaded.model;
  if (!MODELS[id]) throw new Error('Unknown model.');
  loaded = null;
  const manifest = await loadManifest(id);
  // The decoder runs hundreds of small steps, which suit the processor; WebAssembly works everywhere.
  const rt = await loadRuntime({ preferGpu: false });
  const total = manifest.files.encoder.size + manifest.files.decoder.size;
  const got = { encoder: 0, decoder: 0 };
  const progress = (key) => (n, _t, fromCache) => {
    got[key] = n;
    self.postMessage({ type: 'progress', loaded: got.encoder + got.decoder, total, cached: fromCache });
  };
  const [encBytes, decBytes, tokensText] = await Promise.all([
    loadModelFile(id, 'encoder', progress('encoder')),
    loadModelFile(id, 'decoder', progress('decoder')),
    fetch(modelUrl(id, manifest.tokens)).then((r) => {
      if (!r.ok) throw new Error('The AI model’s word list didn’t download. Check your connection and try again.');
      return r.text();
    }),
  ]);
  self.postMessage({ type: 'starting' });
  const enc = (await createSession(rt, encBytes, { gpu: false })).session;
  const dec = (await createSession(rt, decBytes, { gpu: false })).session;
  const { ort } = rt;
  const meta = manifest.whisper;
  const L = meta.n_text_layer;
  const C = meta.n_text_ctx;
  const S = meta.n_text_state;
  const zeros = () => new ort.Tensor('float32', new Float32Array(L * C * S), [L, 1, C, S]);
  const int64 = (values, dims) => new ort.Tensor('int64', BigInt64Array.from(values, (v) => BigInt(v)), dims);
  const model = {
    meta,
    tokens: parseTokens(tokensText),
    threads: rt.threads,
    async encode(mel) {
      const out = await enc.run({ mel: new ort.Tensor('float32', mel, [1, meta.n_mels, N_FRAMES]) });
      return { k: out.n_layer_cross_k, v: out.n_layer_cross_v };
    },
    async decode(tokens, cache, cross, offset) {
      const c = cache || { k: zeros(), v: zeros() };
      const out = await dec.run({
        tokens: int64(tokens, [1, tokens.length]),
        in_n_layer_self_k_cache: c.k,
        in_n_layer_self_v_cache: c.v,
        n_layer_cross_k: cross.k,
        n_layer_cross_v: cross.v,
        offset: int64([offset], [1]),
      });
      return { logits: out.logits.data, cache: { k: out.out_n_layer_self_k_cache, v: out.out_n_layer_self_v_cache } };
    },
  };
  loaded = { id, model };
  return model;
}

self.onmessage = async (e) => {
  const { type } = e.data;
  if (type !== 'start') return;
  try {
    const model = await load(e.data.model);
    self.postMessage({ type: 'ready', threads: model.threads });
    const started = performance.now();
    const res = await transcribe(
      e.data.samples,
      model,
      { language: e.data.language, task: e.data.task },
      {
        onLanguage: (lang) => self.postMessage({ type: 'language', ...lang }),
        onSegments: (segments, done) => self.postMessage({ type: 'segments', segments, done }),
      },
    );
    self.postMessage({ type: 'done', language: res.language, seconds: (performance.now() - started) / 1000 });
  } catch (err) {
    self.postMessage({ type: 'error', error: errorText(err) });
  }
};
