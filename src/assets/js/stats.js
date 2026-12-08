// The private usage page (/stats/): asks for the stats key, loads /api/stats and draws the numbers.
// Everything is built with DOM methods and textContent, so nothing from the database is ever parsed as HTML.

const root = document.querySelector('[data-usage]');
const $ = (sel) => root.querySelector(sel);
const KEY_STORE = 'stats-key';
const SVG_NS = 'http://www.w3.org/2000/svg';

const keyForm = $('[data-key-form]');
const keyError = $('[data-key-error]');
const body = $('[data-body]');
const content = $('[data-content]');
const loadError = $('[data-load-error]');
const updated = $('[data-updated]');
const envSelect = $('[data-env-select]');
const tip = $('[data-tip]');

const names = Object.fromEntries(JSON.parse(document.getElementById('usage-tools').textContent).map((t) => [t.slug, t.name]));
const toolName = (slug) => names[slug] || (slug === 'site' ? 'Whole site' : slug);
const nf = new Intl.NumberFormat();
const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');
const regions = (() => {
  try { return new Intl.DisplayNames(undefined, { type: 'region' }); } catch { return null; }
})();
const countryName = (code) => (code === 'XX' ? 'Unknown' : regions?.of(code) || code);

let key = '';
let days = 30;
let last = null;
let loading = 0;

function storage(fn) {
  try { return fn(localStorage); } catch { return null; }
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : String(c));
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ------------------------------------------------------------------ key
function askForKey(message = '') {
  body.hidden = true;
  keyForm.hidden = false;
  keyError.textContent = message;
  keyError.hidden = !message;
  keyForm.key.focus();
}

keyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  key = keyForm.key.value.trim();
  if (!key) return;
  storage((s) => s.setItem(KEY_STORE, key));
  load();
});

$('[data-forget]').addEventListener('click', () => {
  storage((s) => s.removeItem(KEY_STORE));
  key = '';
  keyForm.key.value = '';
  last = null;
  askForKey();
});

// ------------------------------------------------------------------ loading
async function load() {
  const ticket = ++loading;
  content.classList.add('is-loading');
  loadError.hidden = true;
  let res;
  try {
    res = await fetch(`/api/stats?days=${days}&env=${encodeURIComponent(envSelect.value)}`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: 'no-store',
    });
  } catch {
    res = null;
  }
  if (ticket !== loading) return;
  content.classList.remove('is-loading');
  const data = res ? await res.json().catch(() => null) : null;

  if (res?.status === 401) {
    storage((s) => s.removeItem(KEY_STORE));
    return askForKey(data?.message || 'That key isn’t right.');
  }
  if (!res || !res.ok || !data || data.error) {
    const why = !res
      ? 'Couldn’t reach /api/stats. It runs on Cloudflare Pages, not on the local preview server (use `wrangler pages dev` to try it locally).'
      : data?.message || `The server answered ${res.status}.`;
    keyForm.hidden = true;
    body.hidden = false;
    content.hidden = !last; // keep the last numbers on screen if there are any
    loadError.textContent = why;
    loadError.hidden = false;
    return;
  }

  keyForm.hidden = true;
  body.hidden = false;
  content.hidden = false;
  last = data;
  draw(data);
  updated.textContent = `Updated ${new Date(data.generatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

for (const chip of root.querySelectorAll('[data-days]')) {
  chip.addEventListener('click', () => {
    days = Number(chip.dataset.days);
    for (const c of root.querySelectorAll('[data-days]')) c.setAttribute('aria-pressed', String(c === chip));
    load();
  });
}
envSelect.addEventListener('change', load);
$('[data-refresh]').addEventListener('click', load);

// ------------------------------------------------------------------ drawing
function draw(data) {
  const total = (k) => data.tools.reduce((n, t) => n + (t[k] || 0), 0);
  const visits = total('open');
  const used = total('use');
  const errorCount = data.errors.reduce((n, e) => n + e.count, 0);
  $('[data-tiles]').replaceChildren(
    tile(nf.format(visits), 'Tool page visits', true),
    tile(nf.format(used), `Visits where the tool was used (${pct(used, visits)})`),
    tile(nf.format(total('download')), 'Visits with a download'),
    tile(nf.format(total('copy')), 'Visits with a copy'),
    tile(nf.format(data.errors.length), `Errors seen${errorCount > data.errors.length ? `, ${nf.format(errorCount)} times` : ''}`),
  );
  drawDaily(data);
  drawTools(data);
  drawAudience(data);
  drawErrors(data);
}

function tile(value, label, key = false) {
  return el('div', { class: `stat${key ? ' stat--key' : ''}` }, el('span', { class: 'stat__value', text: value }), el('span', { class: 'stat__label', text: label }));
}

/** Every day in the range, oldest first, with zeros where nothing was counted. */
function allDays(data) {
  const byDay = Object.fromEntries(data.daily.map((d) => [d.day, d]));
  const out = [];
  for (let t = Date.parse(`${data.from}T00:00:00Z`); t <= Date.parse(`${data.to}T00:00:00Z`); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push({ day, open: 0, use: 0, download: 0, copy: 0, ...byDay[day] });
  }
  return out;
}

const dayLabel = (day, opts = { month: 'short', day: 'numeric' }) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts });

function niceMax(v) {
  if (v <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= v) return m * mag;
  return 10 * mag;
}

function drawDaily(data) {
  const box = $('[data-daily]');
  const series = allDays(data);
  const max = Math.max(0, ...series.map((d) => d.use));
  $('[data-daily-note]').textContent = `UTC days, ${dayLabel(data.from)} to ${dayLabel(data.to)}`;

  const width = Math.max(280, box.clientWidth || 600);
  const height = 220;
  const pad = { top: 22, right: 8, bottom: 26, left: 40 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const top = niceMax(max);
  const slot = plotW / series.length;
  const barW = Math.max(2, Math.min(24, slot - 2)); // 2px surface gap between neighbours
  const y = (v) => pad.top + plotH - (v / top) * plotH;

  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'usage-chart__svg', role: 'img', tabindex: '0',
    'aria-label': `Column chart: visits where a tool was used each day, highest ${nf.format(max)}. Use the left and right arrow keys to read each day, or open the table below.` });

  // gridlines and y ticks
  for (let i = 0; i <= 4; i++) {
    const v = (top / 4) * i;
    const gy = Math.round(y(v)) + 0.5;
    chart.append(svg('line', { x1: pad.left, x2: width - pad.right, y1: gy, y2: gy, class: i ? 'usage-chart__grid' : 'usage-chart__base' }));
    const t = svg('text', { x: pad.left - 8, y: gy + 4, 'text-anchor': 'end', class: 'usage-chart__tick' });
    t.textContent = nf.format(v);
    chart.append(t);
  }

  // x labels: first, middle and last day
  const marks = [...new Set([0, Math.floor((series.length - 1) / 2), series.length - 1])];
  for (const i of marks) {
    const t = svg('text', { x: pad.left + slot * i + slot / 2, y: height - 6, 'text-anchor': i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle', class: 'usage-chart__tick' });
    if (i === 0) t.setAttribute('x', pad.left);
    if (i === series.length - 1) t.setAttribute('x', width - pad.right);
    t.textContent = dayLabel(series[i].day);
    chart.append(t);
  }

  const bars = [];
  const peak = series.findIndex((d) => d.use === max && max > 0);
  series.forEach((d, i) => {
    const x = pad.left + slot * i + (slot - barW) / 2;
    const h = (d.use / top) * plotH;
    if (h > 0) {
      const r = Math.min(barW >= 8 ? 4 : 1, h, barW / 2);
      const yTop = pad.top + plotH - h;
      const base = pad.top + plotH;
      bars[i] = svg('path', {
        class: 'usage-chart__bar',
        d: `M${x},${base} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${base} Z`,
      });
      chart.append(bars[i]);
    }
    if (i === peak) {
      const t = svg('text', { x: x + barW / 2, y: Math.max(12, y(d.use) - 6), 'text-anchor': 'middle', class: 'usage-chart__value' });
      t.textContent = nf.format(d.use);
      chart.append(t);
    }
  });

  // hover and keyboard: the whole column slot is the target
  let current = -1;
  const cursor = svg('rect', { class: 'usage-chart__cursor', y: pad.top, height: plotH, width: slot, visibility: 'hidden' });
  chart.prepend(cursor);
  const show = (i, anchor) => {
    current = i;
    const d = series[i];
    cursor.setAttribute('x', pad.left + slot * i);
    cursor.setAttribute('visibility', 'visible');
    bars.forEach((b, j) => b?.classList.toggle('is-active', j === i));
    tip.replaceChildren(
      el('span', {}, el('strong', { class: 'usage-tip__value', text: nf.format(d.use) }), ' used'),
      el('span', { class: 'usage-tip__day', text: dayLabel(d.day, { weekday: 'short', month: 'short', day: 'numeric' }) }),
      el('span', { class: 'usage-tip__more', text: `${nf.format(d.open)} visits · ${nf.format(d.download)} downloads · ${nf.format(d.copy)} copies` }),
    );
    tip.hidden = false;
    const r = chart.getBoundingClientRect();
    const scale = r.width / width;
    const px = r.left + (pad.left + slot * i + slot / 2) * scale;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(8, px - tw / 2), document.documentElement.clientWidth - tw - 8)}px`;
    tip.style.top = `${Math.max(8, (anchor ?? r.top + pad.top * scale) - tip.offsetHeight - 10)}px`;
  };
  const hide = () => {
    current = -1;
    tip.hidden = true;
    cursor.setAttribute('visibility', 'hidden');
    bars.forEach((b) => b?.classList.remove('is-active'));
  };
  chart.addEventListener('pointermove', (e) => {
    const r = chart.getBoundingClientRect();
    const xIn = ((e.clientX - r.left) / r.width) * width - pad.left;
    const i = Math.floor(xIn / slot);
    if (i < 0 || i >= series.length) return hide();
    show(i, r.top + (pad.top / height) * r.height);
  });
  chart.addEventListener('pointerleave', hide);
  chart.addEventListener('blur', hide);
  chart.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const i = e.key === 'Home' ? 0 : e.key === 'End' ? series.length - 1 : current < 0 ? series.length - 1 : current + (e.key === 'ArrowRight' ? 1 : -1);
    show(Math.min(series.length - 1, Math.max(0, i)));
  });
  box.replaceChildren(chart);

  // the same numbers as a table
  $('[data-daily-table]').replaceChildren(
    el('thead', {}, el('tr', {}, ['Day', 'Visits', 'Used', 'Downloads', 'Copies'].map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, series.slice().reverse().map((d) => el('tr', {}, el('td', { text: dayLabel(d.day, { weekday: 'short', month: 'short', day: 'numeric' }) }), [d.open, d.use, d.download, d.copy].map((n) => el('td', { text: nf.format(n) }))))),
  );
}

function detailText(details) {
  const parts = [];
  for (const [event, label] of [['use', ''], ['download', 'downloads: ']]) {
    const entries = Object.entries(details?.[event] || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
    if (entries.length) parts.push(`${label}${entries.map(([k, n]) => `${k} ${nf.format(n)}`).join(', ')}`);
  }
  return parts.join(' · ');
}

function drawTools(data) {
  const bySlug = Object.fromEntries(data.tools.map((t) => [t.tool, t]));
  const rows = Object.keys(names)
    .concat(data.tools.map((t) => t.tool).filter((s) => !names[s]))
    .map((slug) => ({ open: 0, use: 0, download: 0, copy: 0, details: {}, ...bySlug[slug], tool: slug }))
    .sort((a, b) => b.use - a.use || b.open - a.open || toolName(a.tool).localeCompare(toolName(b.tool)));
  const max = Math.max(1, ...rows.map((r) => r.use));

  $('[data-tools]').replaceChildren(
    el('thead', {}, el('tr', {}, ['Tool', 'Used', 'Visits', 'Use rate', 'Downloads', 'Copies'].map((h) => el('th', { scope: 'col', text: h })))),
    el('tbody', {}, rows.map((r) => {
      const detail = detailText(r.details);
      return el('tr', { class: r.open || r.use ? '' : 'is-quiet' },
        el('th', { scope: 'row' }, el('span', { class: 'usage-tools__name', text: toolName(r.tool) }), detail ? el('span', { class: 'usage-tools__detail', text: detail }) : null),
        el('td', { class: 'usage-tools__used' },
          el('span', { class: 'usage-tools__cell' },
            el('span', { class: 'usage-tools__track', 'aria-hidden': 'true' }, r.use ? el('span', { class: 'usage-tools__bar', style: `--w:${(r.use / max) * 100}%` }) : null),
            el('span', { class: 'usage-tools__value', text: nf.format(r.use) }))),
        el('td', { text: nf.format(r.open) }),
        el('td', { text: pct(r.use, r.open) }),
        el('td', { text: nf.format(r.download) }),
        el('td', { text: nf.format(r.copy) }));
    })),
  );
}

function drawAudience(data) {
  const phones = data.devices.mobile || 0;
  const computers = data.devices.desktop || 0;
  const all = phones + computers;
  $('[data-devices]').replaceChildren(
    tile(pct(phones, all), `Phones and tablets, ${nf.format(phones)} visits`),
    tile(pct(computers, all), `Computers, ${nf.format(computers)} visits`),
  );
  const list = $('[data-countries]');
  if (!data.countries.length) {
    list.replaceChildren(el('li', { class: 'usage-bars__empty', text: 'No visits yet.' }));
    return;
  }
  const max = Math.max(...data.countries.map((c) => c.n));
  list.replaceChildren(...data.countries.map((c) =>
    el('li', { class: 'usage-bars__row' },
      el('span', { class: 'usage-bars__label', text: countryName(c.country) }),
      el('span', { class: 'usage-bars__track' }, el('span', { class: 'usage-bars__bar', style: `--w:${(c.n / max) * 100}%` })),
      el('span', { class: 'usage-bars__value', text: nf.format(c.n) }))));
}

function drawErrors(data) {
  const box = $('[data-errors]');
  if (!data.errors.length) {
    box.replaceChildren(el('p', { class: 'message message--note mt-0', text: 'No errors in this period.' }));
    return;
  }
  const when = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  box.replaceChildren(el('ul', { class: 'usage-errors' }, data.errors.map((e) =>
    el('li', {},
      el('details', {},
        el('summary', {},
          el('span', { class: 'usage-errors__count', text: `${nf.format(e.count)}×` }),
          el('span', { class: 'usage-errors__main' },
            el('span', { class: 'usage-errors__message', text: e.message }),
            el('span', { class: 'usage-errors__meta', text: `${toolName(e.tool)} · ${e.browser} on ${e.os} · version ${e.version} · last ${when(e.last_seen)}` }))),
        el('dl', { class: 'usage-errors__facts' },
          el('dt', { text: 'Kind' }), el('dd', { text: { tool: 'Caught by the tool', worker: 'Background worker', uncaught: 'Uncaught error', rejection: 'Unhandled promise rejection' }[e.kind] || e.kind }),
          el('dt', { text: 'First seen' }), el('dd', { text: when(e.first_seen) }),
          e.source ? [el('dt', { text: 'Where' }), el('dd', {}, el('code', { text: e.source }))] : null),
        e.stack ? el('pre', { class: 'usage-errors__stack', text: e.stack }) : null)))));
}

let resizeTimer;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (last && !body.hidden) drawDaily(last); }, 120);
}).observe($('[data-daily]'));

// ------------------------------------------------------------------ start
key = storage((s) => s.getItem(KEY_STORE)) || '';
if (key) load();
else askForKey();
