// Counts which tools get used, and catches errors, without sending anything a person typed or opened.
//
//   track('use', 'png')   the tool did its job (a label like the format is optional)
//   track('download', …)  and track('copy') are called for you by ui.js
//   reportError(err)      something failed that shouldn't have
//
// Each kind of event is sent at most once per page view, so the numbers read as "visits where this
// happened". "use", "download" and "copy" only count after a real click, tap or keystroke, so a page
// that fills itself in on load doesn't count as used. Reports go to /api/usage on this site (see
// functions/api/usage.js); local builds, automated browsers and visitors with Do Not Track or Global
// Privacy Control switched on send nothing. Importing this file has no side effects: site.js starts it.
import { EVENTS, LIMITS, cleanDetail, extOf, scrubText, scrubStack, scrubSource } from './usage-core.js';

const ENDPOINT = '/api/usage';
const SEND_AFTER_MS = 1500;

const state = {
  started: false,
  enabled: false,
  acted: false,
  env: '',
  version: '',
  tool: 'site',
  sent: new Set(),
  events: [],
  errors: [],
  errorKeys: new Set(),
  timer: 0,
};

function optedOut() {
  const n = typeof navigator === 'undefined' ? {} : navigator;
  return n.globalPrivacyControl === true || n.doNotTrack === '1' || window.doNotTrack === '1' || n.webdriver === true;
}

/** Record that the tool on this page did something. Safe to call often: repeats are dropped. */
export function track(event, detail = '') {
  if (!state.enabled || !EVENTS.includes(event)) return;
  if (event !== 'open' && !state.acted) return; // nothing counts until the person has done something
  const label = cleanDetail(detail);
  for (const d of label ? ['', label] : ['']) {
    const key = `${event}:${d}`;
    if (state.sent.has(key)) continue;
    state.sent.add(key);
    state.events.push([event, d]);
  }
  schedule(SEND_AFTER_MS);
}

/** A download of a file with this name happened. */
export function trackDownload(filename) {
  track('download', extOf(filename));
}

/**
 * Report something that went wrong. `kind`: "tool" (caught by a tool), "worker" (a background worker
 * crashed), "uncaught" or "rejection" (nothing caught it). Only the message, with anything personal
 * removed, and where in this site's code it happened are sent.
 */
export function reportError(error, { kind = 'tool', source = '' } = {}) {
  if (!state.enabled) return;
  const message = scrubText(error?.message ?? (typeof error === 'string' ? error : ''), LIMITS.message);
  if (!message) return;
  const key = `${kind}:${message}`;
  if (state.errorKeys.has(key) || state.errorKeys.size >= LIMITS.errors) return;
  state.errorKeys.add(key);
  state.errors.push({ kind, message: `${error?.name && error.name !== 'Error' ? `${error.name}: ` : ''}${message}`.slice(0, LIMITS.message), source, stack: scrubStack(error?.stack) });
  schedule(300);
}

function schedule(ms) {
  clearTimeout(state.timer);
  state.timer = setTimeout(flush, ms);
}

function flush() {
  clearTimeout(state.timer);
  if (!state.events.length && !state.errors.length) return;
  const body = JSON.stringify({
    v: 1,
    env: state.env,
    version: state.version,
    tool: state.tool,
    events: state.events.splice(0, LIMITS.events),
    errors: state.errors.splice(0, LIMITS.errors),
  });
  if (state.events.length || state.errors.length) schedule(50);
  try {
    if (navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'text/plain' }))) return;
  } catch { /* fall through */ }
  fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
}

const ownFile = (url) => typeof url === 'string' && url.startsWith(location.origin);

/** Called once by site.js on every page. */
export function startUsage() {
  if (state.started || typeof document === 'undefined') return;
  state.started = true;
  const root = document.documentElement;
  state.env = root.dataset.env || '';
  state.version = root.dataset.version || '';
  state.tool = document.querySelector('[data-tool]')?.dataset.tool || 'site';
  state.enabled = ['production', 'staging', 'dev'].includes(state.env) && !optedOut();
  if (!state.enabled) return;

  // a real click, tap, key press, paste or dropped file means the person is using the page
  const acted = (e) => { if (e.isTrusted) state.acted = true; };
  for (const type of ['pointerdown', 'keydown', 'input', 'change', 'drop', 'paste']) {
    document.addEventListener(type, acted, { capture: true, passive: true });
  }

  window.addEventListener('error', (e) => {
    // ignore failed images and scripts (no ErrorEvent), browser extensions and other sites' scripts
    if (!(e instanceof ErrorEvent) || !ownFile(e.filename)) return;
    reportError(e.error || { message: e.message }, { kind: 'uncaught', source: scrubSource(e.filename, e.lineno, e.colno) });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason;
    if (reason?.name === 'AbortError') return; // a cancelled file picker or fetch isn't a fault
    const stack = String(reason?.stack || '');
    if (stack && !stack.includes(location.origin)) return; // not from this site's code
    reportError(reason instanceof Error ? reason : { message: String(reason?.message ?? reason ?? '') }, { kind: 'rejection' });
  });

  // send what's waiting when the page is hidden or closed, which is the last reliable moment on phones
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);

  if (state.tool !== 'site') track('open');
}
