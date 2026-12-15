// Shared page logic for the document converters: add files, convert them one after another, show how each one
// went, and download one or all. The tool supplies `convert`.
import { formatBytes, uniqueNames } from './image-core.js';
import { bindFileDrop, esc, tick } from './file-drop.js';
import { createZip } from './zip.js';
import { downloadBlob, toast } from './ui.js';
import { track, reportError } from './usage.js';

const MAX_FILES = 20;
const DOC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

/**
 * config = {
 *   root,
 *   accepts(file) → true | 'why not',
 *   convert(item, progress) → { blob, name, meta, notes, label } — throw an error with `expected: true` for problems
 *     with the file itself, or `needsPassword: true` (and a message) to ask for item.password,
 *   onChange(item | null): the selected file, or what's known about it, changed,
 *   zipName,
 * }
 */
export function createDocBatch({ root, accepts, convert, onChange, zipName }) {
  const $ = (sel) => root.querySelector(sel);
  const list = $('[data-files]');
  const empty = $('[data-empty]');
  const bar = $('[data-bar]');
  const all = $('[data-download-all]');
  let items = [];
  let selected = null;
  let nextId = 1;
  let running = false;

  function add(files) {
    const reasons = new Set();
    const good = files.filter((f) => { const ok = accepts(f); if (ok !== true) reasons.add(ok); return ok === true; });
    const room = MAX_FILES - items.length;
    if (good.length > room) toast(`Up to ${MAX_FILES} files at a time.`, { error: true });
    else if (reasons.size) toast([...reasons][0], { error: true });
    for (const file of good.slice(0, Math.max(0, room))) {
      const item = { id: nextId++, file, name: file.name, size: file.size, status: 'waiting', progress: '', result: null, error: '', password: '' };
      items.push(item);
      list.append(buildRow(item));
      if (!selected) selected = item.id;
    }
    refresh();
    run();
  }

  async function run() {
    if (running) return;
    running = true;
    for (let item; (item = items.find((i) => i.status === 'waiting')); ) {
      item.status = 'working';
      item.progress = 'Opening…';
      update(item);
      await tick();
      const version = (item.version = (item.version || 0) + 1);
      try {
        const result = await convert(item, async (text) => { item.progress = text; update(item); await tick(); });
        if (!items.includes(item) || item.version !== version || item.status !== 'working') continue;
        item.result = result;
        item.status = 'done';
        item.error = '';
        track('use', result.label);
      } catch (err) {
        if (!items.includes(item)) continue;
        if (err?.needsPassword) { item.status = 'password'; item.error = err.message; } else {
          if (!err?.expected) reportError(err?.cause || err);
          item.status = 'error';
          item.error = err?.expected ? err.message : `This file couldn’t be converted: ${err?.message || 'unknown error'}`;
        }
      }
      update(item);
      refresh();
    }
    running = false;
    refresh();
  }

  // ------------------------------------------------------------ rows
  function buildRow(item) {
    const li = document.createElement('li');
    li.className = 'file doc-file';
    li.innerHTML = `
      <button type="button" class="file__select"><span class="doc-file__icon">${DOC}</span><span class="file__text"><span class="file__name">${esc(item.name)}</span><span class="file__meta"></span><span class="file__note"></span></span></button>
      <span class="file__actions"><button type="button" class="button button--small" data-action="download" hidden>Download</button><button type="button" class="icon-button" data-action="remove">${CROSS}</button></span>
      <form class="inline-fields doc-file__password" hidden><div class="field"><label class="visually-hidden">Password for ${esc(item.name)}</label><input class="input input--small" type="password" placeholder="Password" autocomplete="off"></div><button type="submit" class="button button--small">Open</button></form>`;
    li.querySelector('.file__select').setAttribute('aria-label', `Show ${item.name}`);
    li.querySelector('[data-action="remove"]').setAttribute('aria-label', `Remove ${item.name}`);
    const field = li.querySelector('input');
    field.id = `doc-password-${item.id}`;
    li.querySelector('label').htmlFor = field.id;
    li.querySelector('.file__select').addEventListener('click', () => { selected = item.id; refresh(); });
    li.querySelector('[data-action="download"]').addEventListener('click', () => download(item));
    li.querySelector('[data-action="remove"]').addEventListener('click', () => {
      items = items.filter((i) => i !== item);
      li.remove();
      if (selected === item.id) selected = items[0]?.id ?? null;
      refresh();
    });
    li.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!field.value) return;
      item.password = field.value;
      item.status = 'waiting';
      update(item);
      run();
    });
    item.row = li;
    update(item);
    return li;
  }

  function update(item) {
    const li = item.row;
    const note = li.querySelector('.file__note');
    note.className = 'file__note';
    li.classList.toggle('is-error', item.status === 'error');
    li.querySelector('.file__meta').textContent = item.status === 'done' ? `${item.result.meta} · ${formatBytes(item.result.blob.size)}` : formatBytes(item.size);
    note.textContent = { waiting: 'Waiting…', working: item.progress, done: 'Ready', password: item.error, error: item.error }[item.status];
    if (item.status === 'done') note.classList.add('file__note--good');
    if (item.status === 'error') note.classList.add('file__note--error');
    li.querySelector('[data-action="download"]').hidden = item.status !== 'done';
    const form = li.querySelector('form');
    const asks = item.status === 'password';
    if (asks && form.hidden) { form.hidden = false; form.querySelector('input').value = ''; form.querySelector('input').focus(); } else form.hidden = !asks;
    if (item.id === selected) onChange(item);
  }

  function refresh() {
    empty.hidden = items.length > 0;
    list.hidden = !items.length;
    const done = items.filter((i) => i.status === 'done');
    bar.hidden = items.length < 2;
    all.disabled = running || !done.length;
    all.textContent = done.length ? `Download all (${done.length}) as ZIP` : 'Download all as ZIP';
    $('[data-summary]').textContent = running ? `Converting ${items.filter((i) => !['waiting', 'working'].includes(i.status)).length + 1} of ${items.length}…` : `${done.length} of ${items.length} converted`;
    for (const i of items) i.row.classList.toggle('is-selected', items.length > 1 && i.id === selected);
    onChange(items.find((i) => i.id === selected) || null);
  }

  function download(item) {
    if (item?.result) downloadBlob(item.result.blob, item.result.name);
  }
  all.addEventListener('click', async () => {
    const done = items.filter((i) => i.status === 'done');
    const names = uniqueNames(done.map((i) => i.result.name));
    const entries = await Promise.all(done.map(async (i, n) => ({ name: names[n], data: new Uint8Array(await i.result.blob.arrayBuffer()), date: new Date() })));
    downloadBlob(new Blob([createZip(entries)], { type: 'application/zip' }), zipName);
  });
  $('[data-clear]').addEventListener('click', () => {
    items.forEach((i) => i.row.remove());
    items = [];
    selected = null;
    refresh();
  });

  bindFileDrop({ dropzone: $('[data-dropzone]'), input: $('[data-file-input]'), onFiles: add });
  refresh();
  return {
    add,
    download,
    /** Convert everything again, after an option changed. */
    again() {
      for (const i of items) if (i.status === 'done' || i.status === 'error') { i.status = 'waiting'; update(i); }
      run();
    },
  };
}

/** Fill a list with notes about a result, or hide it. */
export function showNotes(el, notes) {
  el.hidden = !notes?.length;
  el.replaceChildren(...(notes || []).map((n) => { const li = document.createElement('li'); li.textContent = n; return li; }));
}
