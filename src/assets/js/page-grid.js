// A grid of page thumbnails you can click to pick pages. Pictures are drawn as they scroll into view.
import { renderPage } from './pdf-engine.js';

const THUMB_WIDTH = 220; // sharp on high-density screens at the ~110px they're shown

/**
 * config = { el: the <ol>, onPick: (index, { range }) => void }
 * Returns { setPages, setDoc, mark, clear }.
 */
export function createPageGrid({ el, onPick }) {
  let doc = null;
  let generation = 0;
  let queue = [];
  let drawing = false;
  let last = null;

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const i = Number(entry.target.dataset.index);
        if (entry.isIntersecting) {
          if (!entry.target.dataset.drawn && !queue.includes(i)) queue.push(i);
        } else queue = queue.filter((n) => n !== i); // scrolled past before its turn
      }
      draw();
    },
    { rootMargin: '300px' },
  );

  async function draw() {
    if (drawing || !doc) return;
    drawing = true;
    const gen = generation;
    while (queue.length && gen === generation) {
      const i = queue.shift();
      const li = el.children[i];
      if (!li || li.dataset.drawn) continue;
      li.dataset.drawn = '1';
      observer.unobserve(li);
      try {
        const { canvas } = await renderPage(doc, i + 1, { width: THUMB_WIDTH });
        if (gen !== generation) break;
        canvas.setAttribute('aria-hidden', 'true');
        li.querySelector('.page-thumb__sheet').replaceChildren(canvas);
      } catch { /* a page that can't be drawn keeps its blank sheet */ }
    }
    drawing = false;
    if (queue.length) draw();
  }

  el.addEventListener('click', (e) => {
    const li = e.target.closest('[data-index]');
    if (!li || !onPick) return;
    const index = Number(li.dataset.index);
    const range = e.shiftKey && last !== null && last !== index ? [last, index] : null;
    last = index;
    onPick(index, { range });
  });

  function clear() {
    generation++;
    queue = [];
    doc = null;
    last = null;
    observer.disconnect();
    el.querySelectorAll('canvas').forEach((c) => { c.width = c.height = 0; });
    el.replaceChildren();
    el.hidden = true;
  }

  return {
    clear,
    /** Lay out `total` blank sheets. */
    setPages(total) {
      clear();
      el.hidden = false;
      el.innerHTML = Array.from({ length: total }, (_, i) => `<li class="page-thumb" data-index="${i}"><button type="button" aria-pressed="false" aria-label="Page ${i + 1}"><span class="page-thumb__sheet"></span><span class="page-thumb__num">${i + 1}</span><span class="page-thumb__tag" hidden></span></button></li>`).join('');
    },
    /** Start drawing the thumbnails from an open pdf.js document. */
    setDoc(pdf) {
      doc = pdf;
      for (const li of el.children) observer.observe(li);
    },
    /** marks[i] is falsy (left out), true (picked) or a short label such as "File 2". */
    mark(marks) {
      [...el.children].forEach((li, i) => {
        const on = !!marks[i];
        li.classList.toggle('is-on', on);
        li.firstElementChild.setAttribute('aria-pressed', String(on));
        const tag = li.querySelector('.page-thumb__tag');
        const label = typeof marks[i] === 'string' ? marks[i] : '';
        tag.hidden = !label;
        tag.textContent = label;
        // alternate the tag color between neighbouring files
        li.classList.toggle('is-alt', !!label && Number(label.replace(/\D/g, '')) % 2 === 0);
      });
    },
  };
}
