// Runs the background-removal model (IS-Net) off the main thread, so the page stays responsive.
import { loadRuntime, loadManifest, loadModelFile, createSession, errorText } from '../../assets/js/ai-runtime.js';
import { MODEL_ID, toTensor, toMask } from './logic.js';

let ready = null;

function load() {
  ready ||= (async () => {
    const manifest = await loadManifest(MODEL_ID);
    const rt = await loadRuntime();
    const bytes = await loadModelFile(MODEL_ID, 'model', (loaded, total, cached) => {
      self.postMessage({ type: 'progress', loaded, total, cached });
    });
    self.postMessage({ type: 'starting' });
    const { session, gpu } = await createSession(rt, bytes);
    return { rt, session, gpu, manifest };
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    const m = await load();
    if (type === 'load') {
      self.postMessage({ id, type: 'ready', gpu: m.gpu, threads: m.rt.threads, size: m.manifest.size });
      return;
    }
    if (type === 'run') {
      const { size, input, mean, std } = m.manifest;
      const started = performance.now();
      const tensor = new m.rt.ort.Tensor('float32', toTensor(e.data.pixels, size, mean, std), [1, 3, size, size]);
      const out = await m.session.run({ [input]: tensor }, [m.session.outputNames[0]]);
      const pred = out[m.session.outputNames[0]];
      const mask = toMask(pred.data);
      tensor.dispose?.();
      pred.dispose?.();
      self.postMessage({ id, type: 'mask', mask, size, ms: Math.round(performance.now() - started) }, [mask.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, type: 'error', error: errorText(err) });
  }
};
