// A small PDF preview: one page at a time with Previous and Next.
import { openPdf, closePdf, renderPage } from './pdf-engine.js';

/** `el` holds [data-view-page] (a box for the page), [data-view-prev], [data-view-next] and [data-view-count]. */
export function createViewer(el) {
  const $ = (sel) => el.querySelector(sel);
  const box = $('[data-view-page]');
  const prev = $('[data-view-prev]');
  const next = $('[data-view-next]');
  const count = $('[data-view-count]');
  let doc = null;
  let number = 1;
  let turn = 0;

  async function draw() {
    const mine = ++turn;
    const total = doc.numPages;
    count.textContent = `Page ${number} of ${total}`;
    prev.disabled = number <= 1;
    next.disabled = number >= total;
    const width = Math.min(1600, Math.max(320, box.clientWidth || 480) * Math.min(2, window.devicePixelRatio || 1));
    const { canvas } = await renderPage(doc, number, { width });
    if (mine !== turn) return;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Preview of page ${number}`);
    box.replaceChildren(canvas);
  }
  const go = (by) => {
    if (!doc) return;
    number = Math.min(doc.numPages, Math.max(1, number + by));
    draw().catch(() => {});
  };
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));

  function clear() {
    turn++;
    closePdf(doc);
    doc = null;
    box.replaceChildren();
    el.hidden = true;
  }
  return {
    clear,
    async show(bytes) {
      const mine = ++turn;
      const opened = await openPdf(bytes);
      if (mine !== turn) { closePdf(opened); return; }
      closePdf(doc);
      doc = opened;
      number = 1;
      el.hidden = false;
      await draw();
    },
  };
}
