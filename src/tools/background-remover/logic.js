// Background remover helpers that don't touch the browser, so they can be unit tested in Node.

export const MODEL_ID = 'isnet-general-use-1';
export const MODEL_MB = 45; // download size shown on the page (manifest: 46.8 MB)

/** The saved image keeps the photo's size, unless a side is longer than this (memory on phones). */
export const MAX_OUTPUT_SIDE = 6000;

/**
 * RGBA pixels of the photo squeezed to size × size → the model's input: three planes of size × size
 * floats, each value divided by the photo's brightest value, minus the channel mean (as IS-Net was trained).
 */
export function toTensor(rgba, size, mean = [0.485, 0.456, 0.406], std = [1, 1, 1]) {
  const n = size * size;
  if (rgba.length < n * 4) throw new Error('Not enough pixels for the model input.');
  let max = 0;
  for (let i = 0; i < n * 4; i += 4) {
    if (rgba[i] > max) max = rgba[i];
    if (rgba[i + 1] > max) max = rgba[i + 1];
    if (rgba[i + 2] > max) max = rgba[i + 2];
  }
  const s = 1 / Math.max(max, 1e-6);
  const out = new Float32Array(3 * n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    out[p] = (rgba[i] * s - mean[0]) / std[0];
    out[n + p] = (rgba[i + 1] * s - mean[1]) / std[1];
    out[2 * n + p] = (rgba[i + 2] * s - mean[2]) / std[2];
  }
  return out;
}

/** The model's raw output → opacity 0–255 per pixel, stretched so its lowest value is 0 and its highest 255. */
export function toMask(pred) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < pred.length; i++) {
    const v = pred[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const out = new Uint8ClampedArray(pred.length);
  const range = max - min;
  if (!(range > 1e-6)) return out; // nothing found: all background
  const k = 255 / range;
  for (let i = 0; i < pred.length; i++) out[i] = Math.round((pred[i] - min) * k);
  return out;
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Opacity curve for the edge setting, as a 256-entry lookup table.
 * "soft" keeps the model's soft edges (hair, fur, glass); "crisp" drops faint haze and firms up the outline.
 */
export function edgeCurve(mode = 'soft') {
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = mode === 'crisp' ? Math.round(255 * smoothstep(0.3, 0.7, v / 255)) : v;
  return lut;
}

/** The smallest box holding every pixel at least `threshold` opaque, in mask pixels; null if there is none. */
export function subjectBox(mask, width, height, threshold = 24) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] >= threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/**
 * Turn a subject box found in the size × size mask into a crop of the full image,
 * with `pad` (a share of the longer side) of space around it, kept inside the image.
 */
export function cropBox(box, maskWidth, maskHeight, width, height, pad = 0.03) {
  if (!box) return { x: 0, y: 0, width, height };
  const sx = width / maskWidth;
  const sy = height / maskHeight;
  const margin = Math.round(Math.max(width, height) * pad);
  const x0 = Math.max(0, Math.floor(box.x * sx) - margin);
  const y0 = Math.max(0, Math.floor(box.y * sy) - margin);
  const x1 = Math.min(width, Math.ceil((box.x + box.width) * sx) + margin);
  const y1 = Math.min(height, Math.ceil((box.y + box.height) * sy) + margin);
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
}

/** The size the result is saved at: the photo's own size, or scaled down so no side passes `max`. */
export function outputSize(width, height, max = MAX_OUTPUT_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/** Fit a width × height image inside a box, never enlarging it. */
export function fitInside(width, height, maxWidth, maxHeight) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The colour behind the subject: null keeps it transparent. JPG can't be transparent, so it gets white. */
export function backgroundFill(choice, color, type) {
  if (choice === 'white') return '#ffffff';
  if (choice === 'color') return /^#[0-9a-f]{6}$/i.test(color || '') ? color : '#ffffff';
  return type === 'image/jpeg' ? '#ffffff' : null;
}

/** "IMG_1234.HEIC" → "IMG_1234-no-background.png" */
export function resultName(name, ext = 'png') {
  const base = String(name || 'photo').replace(/\.[^./\\]+$/, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'photo';
  return `${base}-no-background.${ext}`;
}

/** Share of the mask that is subject (0–1), to warn when nothing clear was found. */
export function coverage(mask, threshold = 128) {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] >= threshold) n++;
  return mask.length ? n / mask.length : 0;
}
