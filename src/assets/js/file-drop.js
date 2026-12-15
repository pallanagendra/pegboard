// The "choose files or drop them here" box: file picker, drag and drop anywhere on the page.

export function bindFileDrop({ dropzone, input, onFiles }) {
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = ''; // allow choosing the same file again
    if (files.length) onFiles(files);
  });
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    dropzone.classList.add('is-over');
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) dropzone.classList.remove('is-over');
  });
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    dropzone.classList.remove('is-over');
    const files = [...e.dataTransfer.files];
    if (files.length) onFiles(files);
  });
}

export const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Show text in a `.message` box, or hide it. kind: note | error | ok */
export function showMessage(el, text, kind = 'note') {
  el.hidden = !text;
  el.className = `message message--${kind} mt-0`;
  el.textContent = text || '';
}
