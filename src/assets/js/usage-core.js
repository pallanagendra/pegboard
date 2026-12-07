// Usage counting: the rules shared by the page (usage.js), the server (functions/api/usage.js) and the tests.
// Pure functions only, so the same file runs in the browser, in Cloudflare and in Node.
//
// What is counted, and nothing more: which tool, what kind of action (opened, used, downloaded, copied),
// a short fixed label such as the file format, the day, and for "opened" the device type and country
// Cloudflare already knows. Never anything typed or opened in a tool, no cookies, no IDs, no IP address.

export const EVENTS = ['open', 'use', 'download', 'copy'];
export const ENVS = ['production', 'staging', 'dev'];
export const ERROR_KINDS = ['uncaught', 'rejection', 'tool', 'worker'];

export const LIMITS = {
  body: 8 * 1024, // bytes in one report
  events: 24, // events in one report
  errors: 5, // errors in one report, and per page view
  message: 300,
  source: 160,
  stack: 1200,
  stackFrames: 8,
  detailsPerTool: 25, // distinct labels per tool, event and day; extra ones are counted as "other"
  newErrorsPerDay: 200, // distinct new errors stored per day
};

// A label is a short fixed word chosen in code: a format ("png"), a mode ("decode"), a model ("whisper-base").
const DETAIL = /^[a-z0-9][a-z0-9.-]{0,23}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

/** A label as stored: lowercase, short, or "other" when it doesn't look like one of ours. */
export function cleanDetail(detail) {
  if (detail === undefined || detail === null || detail === '') return '';
  const d = String(detail).trim().toLowerCase();
  return DETAIL.test(d) ? d : 'other';
}

/** The extension of a file name, as a label ("photo.JPG" → "jpg"). */
export function extOf(filename) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(String(filename || ''));
  return m ? m[1].toLowerCase() : '';
}

/**
 * Take anything personal out of an error message before it leaves the page (and again on the server):
 * quoted text, file names, web addresses, email addresses and long numbers. Error messages from the
 * browser can quote what was typed, e.g. `Unexpected token 'a', "abc" is not valid JSON`.
 */
export function scrubText(text, max = LIMITS.message) {
  let s = String(text ?? '');
  s = s
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|`[^`\n]*`/g, '"…"')
    .replace(/(^|[\s(=:,])'[^'\n]*'(?=$|[\s),.:;])/g, "$1'…'")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[email]')
    .replace(/\b(blob:)?(https?|file|data|chrome-extension|moz-extension|safari-web-extension):\S*/gi, (m) => keepOwnPath(m))
    .replace(/[^\s"'/\\()]{1,80}\.(heic|heif|jpe?g|png|webp|avif|gif|bmp|tiff?|svg|pdf|mp3|mp4|m4a|wav|ogg|oga|opus|webm|mov|mkv|flac|aac|txt|json|csv|docx?|xlsx?)\b/gi, '[file]')
    .replace(/\d{6,}/g, '#')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// Addresses of this site's own scripts are kept (as a path), anything else becomes [url].
function keepOwnPath(url) {
  const m = /^(?:blob:)?https?:\/\/[^/\s]+(\/(?:assets|tools)\/[\w./-]+\.m?js)(?::\d+(?::\d+)?)?/i.exec(url);
  if (!m) return /^blob:/i.test(url) ? 'blob:' : '[url]';
  return url.slice(url.indexOf(m[1])).replace(/[?#][^:]*/, '');
}

/** The first few lines of a stack trace, with this site's addresses shortened to paths. */
export function scrubStack(stack) {
  if (!stack) return '';
  const lines = String(stack)
    .split('\n')
    .map((l) => scrubText(l.trim(), 200))
    .filter(Boolean)
    .slice(0, LIMITS.stackFrames + 1);
  const s = lines.join('\n');
  return s.length > LIMITS.stack ? s.slice(0, LIMITS.stack) : s;
}

/** Where an error happened ("/tools/merge-pdf/tool.js:42:7"), or '' if it isn't one of this site's files. */
export function scrubSource(filename, line, column) {
  const m = /^(?:blob:)?https?:\/\/[^/]+(\/[\w./-]+)/.exec(String(filename || ''));
  if (!m) return '';
  const where = line ? `:${Number(line) || 0}${column ? `:${Number(column) || 0}` : ''}` : '';
  return `${m[1]}${where}`.slice(0, LIMITS.source);
}

/** Coarse facts about the visitor's browser from its User-Agent header. Nothing that singles a person out. */
export function parseAgent(ua) {
  const s = String(ua || '');
  const bot = !s || s === 'node' || /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|monitor|curl|wget|python|node-fetch|undici|axios|go-http|java\//i.test(s);
  const mobile = /Mobi|Android|iPhone|iPod|iPad/i.test(s);
  const first = (pairs) => {
    for (const [re, name] of pairs) {
      const m = re.exec(s);
      if (m) return `${name} ${m[1]}`;
    }
    return 'Other';
  };
  const browser = first([
    [/Edg(?:e|A|iOS)?\/(\d+)/, 'Edge'],
    [/SamsungBrowser\/(\d+)/, 'Samsung Internet'],
    [/(?:OPR|Opera)\/(\d+)/, 'Opera'],
    [/(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
    [/(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
    [/Version\/(\d+)[\d.]*.*Safari/, 'Safari'],
  ]);
  const os =
    (/iPhone|iPad|iPod/.test(s) && 'iOS') ||
    (/Android/.test(s) && 'Android') ||
    (/CrOS/.test(s) && 'ChromeOS') ||
    (/Windows/.test(s) && 'Windows') ||
    (/Mac OS X|Macintosh/.test(s) && 'macOS') ||
    (/Linux/.test(s) && 'Linux') ||
    'Other';
  return { bot, device: mobile ? 'mobile' : 'desktop', browser, os };
}

/** A two-letter country code from Cloudflare, or "XX" when unknown. */
export function cleanCountry(code) {
  const c = String(code || '').toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== 'T1' ? c : 'XX';
}

/** The UTC day of a date, "2026-12-06". */
export function dayOf(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

/**
 * Check one report from a page. Returns { env, version, tool, events, errors } with only valid,
 * cleaned values, or null if the report as a whole isn't acceptable.
 * `isTool(slug)` says whether a slug is one of this deployment's tools.
 */
export function readReport(raw, isTool) {
  let body;
  try {
    body = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object' || body.v !== 1) return null;
  if (!ENVS.includes(body.env)) return null;
  const tool = String(body.tool || '');
  const isPage = tool === 'site';
  if (!isPage && !(SLUG.test(tool) && isTool(tool))) return null;
  const version = VERSION.test(String(body.version || '')) ? String(body.version) : '0.0.0';

  const events = [];
  const seen = new Set();
  for (const e of Array.isArray(body.events) ? body.events.slice(0, LIMITS.events) : []) {
    if (!Array.isArray(e) || isPage) continue; // events belong to a tool page
    const [event, rawDetail] = e;
    if (!EVENTS.includes(event)) continue;
    const detail = event === 'open' ? '' : cleanDetail(rawDetail);
    const key = `${event}\u0000${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ event, detail });
  }

  const errors = [];
  for (const e of Array.isArray(body.errors) ? body.errors.slice(0, LIMITS.errors) : []) {
    if (!e || typeof e !== 'object') continue;
    const message = scrubText(e.message, LIMITS.message);
    if (!message) continue;
    errors.push({
      kind: ERROR_KINDS.includes(e.kind) ? e.kind : 'tool',
      message,
      source: scrubText(e.source, LIMITS.source),
      stack: scrubStack(e.stack),
    });
  }

  if (!events.length && !errors.length) return null;
  return { env: body.env, version, tool, events, errors };
}

/** A stable ID for an error, so repeats are counted on one row. */
export async function errorId(parts) {
  const bytes = new TextEncoder().encode(parts.join('\u0000'));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
