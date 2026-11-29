// On-device AI for the tools that need it (background remover, audio to text). Runs inside a worker.
//
// ONNX Runtime Web is vendored in ../vendor/onnxruntime-web-1.31.1/ and the models live in ../models/,
// so nothing is fetched from another site. Models are split into parts under 20 MiB (the host serves
// files up to 25 MiB), put back together here, checked against the SHA-256 in their manifest and kept
// in this browser's Cache Storage, so the download happens once.

const VENDOR = new URL('../vendor/onnxruntime-web-1.31.1/', import.meta.url);
const MODELS = new URL('../models/', import.meta.url);
const CACHE = 'pegboard-models-v1';

/** How many threads ONNX Runtime may use. Threads need a cross-origin isolated page (SharedArrayBuffer). */
export function threadCount(cores = self.navigator?.hardwareConcurrency || 4, isolated = !!self.crossOriginIsolated) {
  if (!isolated || typeof SharedArrayBuffer === 'undefined') return 1;
  return Math.max(1, Math.min(8, cores - 1));
}

/**
 * Can this browser run the WebGPU build? It needs WebGPU with a real graphics card (a software
 * "fallback" adapter is slower than the processor) and JavaScript Promise Integration
 * (Chrome and Edge 137 and later). Everything else uses the plain WebAssembly build.
 */
export async function gpuAvailable({ allowFallbackAdapter = false } = {}) {
  if (typeof WebAssembly.Suspending !== 'function' || !self.navigator?.gpu) return false;
  try {
    const adapter = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    return allowFallbackAdapter || !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter);
  } catch {
    return false;
  }
}

let runtime = null;

/** Load ONNX Runtime once per worker. Returns { ort, gpu, threads }. */
export function loadRuntime({ preferGpu = true, allowFallbackAdapter = false } = {}) {
  runtime ||= (async () => {
    const gpu = preferGpu && (await gpuAvailable({ allowFallbackAdapter }));
    const ort = await import(new URL(gpu ? 'ort.jspi.min.mjs' : 'ort.wasm.min.mjs', VENDOR).href);
    ort.env.wasm.wasmPaths = VENDOR.href;
    ort.env.wasm.numThreads = threadCount();
    ort.env.wasm.proxy = false; // already off the main thread
    ort.env.logLevel = 'error';
    return { ort, gpu, threads: ort.env.wasm.numThreads };
  })().catch((err) => {
    runtime = null;
    throw err;
  });
  return runtime;
}

const manifests = new Map();

/** A model's manifest.json: its files, their sizes and checksums, and settings for the tool. */
export function loadManifest(id) {
  if (!manifests.has(id)) {
    manifests.set(
      id,
      fetch(new URL(`${id}/manifest.json`, MODELS)).then((r) => {
        if (!r.ok) throw new Error('The AI model’s file list didn’t download. Check your connection and try again.');
        return r.json();
      }),
    );
    manifests.get(id).catch(() => manifests.delete(id));
  }
  return manifests.get(id);
}

/** A model file from this site: its parts, or a saved copy. */
export function modelUrl(id, name) {
  return new URL(`${id}/${name}`, MODELS);
}

async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function openCache() {
  try {
    return await caches.open(CACHE);
  } catch {
    return null; // private windows in some browsers have no Cache Storage
  }
}

/** Has this file been downloaded before? */
export async function isCached(id, key) {
  const manifest = await loadManifest(id);
  const cache = await openCache();
  const file = manifest.files[key];
  return !!(cache && (await cache.match(cacheKey(id, key, file))));
}

function cacheKey(id, key, file) {
  return new Request(modelUrl(id, `${key}.onnx?sha256=${file.sha256}`));
}

/**
 * Get one model file (e.g. "encoder") as bytes. `onProgress(loaded, total, fromCache)` is called as it downloads.
 * A saved copy is used when there is one; a damaged copy is thrown away and downloaded again.
 */
export async function loadModelFile(id, key, onProgress = () => {}) {
  const manifest = await loadManifest(id);
  const file = manifest.files[key];
  if (!file) throw new Error(`The model ${id} has no ${key} file.`);
  const cache = await openCache();
  const req = cacheKey(id, key, file);

  if (cache) {
    const hit = await cache.match(req).catch(() => null);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      if (bytes.byteLength === file.size) {
        onProgress(file.size, file.size, true);
        return bytes;
      }
      await cache.delete(req);
    }
  }

  const bytes = new Uint8Array(file.size);
  const partSize = manifest.partSize;
  const loaded = new Array(file.parts.length).fill(0);
  const report = () => onProgress(loaded.reduce((a, b) => a + b, 0), file.size, false);
  await Promise.all(
    file.parts.map(async (name, i) => {
      const res = await fetch(modelUrl(id, name));
      if (!res.ok || !res.body) throw new Error('The AI model didn’t download completely. Check your connection and try again.');
      const reader = res.body.getReader();
      let offset = i * partSize;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > bytes.byteLength) throw new Error('The AI model download was damaged. Try again.');
        bytes.set(value, offset);
        offset += value.byteLength;
        loaded[i] += value.byteLength;
        report();
      }
    }),
  );
  if ((await sha256(bytes)) !== file.sha256) throw new Error('The AI model download was damaged. Reload the page and try again.');
  if (cache) {
    await cache
      .put(req, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(file.size) } }))
      .catch(() => {}); // storage full: it still works, it just downloads again next time
  }
  return bytes;
}

/**
 * Start an ONNX Runtime session. Weights stored as int8 + scales are turned back into float32 while
 * loading (disable_quant_qdq), so the model runs at full precision. Falls back to WebAssembly if the
 * graphics card refuses the model.
 */
export async function createSession(rt, bytes, { gpu = rt.gpu } = {}) {
  const options = (useGpu) => ({
    executionProviders: useGpu ? ['webgpu', 'wasm'] : ['wasm'],
    graphOptimizationLevel: 'all',
    extra: { session: { disable_quant_qdq: '1' } },
  });
  if (gpu) {
    try {
      return { session: await rt.ort.InferenceSession.create(bytes, options(true)), gpu: true };
    } catch {
      /* fall back to the processor */
    }
  }
  return { session: await rt.ort.InferenceSession.create(bytes, options(false)), gpu: false };
}

/** Plain text for an error, so the page can show it. */
export function errorText(err) {
  const msg = err?.message || String(err);
  if (/memory|allocation|Out of bounds|RangeError/i.test(msg)) return 'This device ran out of memory. Close other tabs or try a smaller file.';
  return msg;
}
