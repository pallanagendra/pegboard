// POST /api/usage — the pages send what was used (and any errors) here; see src/assets/js/usage.js.
// Answers 204 straight away and stores the counts in the background, so a page never waits on it.
// Without a USAGE_DB database bound to the Pages project it accepts reports and stores nothing.
import { readReport, parseAgent, cleanCountry, dayOf, LIMITS } from '../../src/assets/js/usage-core.js';
import { recordReport } from '../../server/usage-store.js';

const NO_CONTENT = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

// This deployment's tool list, from its own build-info.json, so reports can only name real tools.
let toolList = null;
function loadTools(env, url) {
  toolList ||= env.ASSETS.fetch(new URL('/build-info.json', url))
    .then((r) => (r.ok ? r.json() : null))
    .then((info) => (Array.isArray(info?.tools) ? new Set(info.tools) : null))
    .catch(() => null)
    .then((set) => {
      if (!set) toolList = null; // try again next time
      return set;
    });
  return toolList;
}

export async function onRequestPost({ request, env, waitUntil }) {
  // only this site's own pages: browsers send Sec-Fetch-Site, and Origin on a POST
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return NO_CONTENT();
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return NO_CONTENT();

  const agent = parseAgent(request.headers.get('User-Agent'));
  if (agent.bot || !env.USAGE_DB) return NO_CONTENT();

  const text = await request.text();
  if (!text || text.length > LIMITS.body) return NO_CONTENT();

  const tools = await loadTools(env, request.url);
  const report = readReport(text, (slug) => (tools ? tools.has(slug) : /^[a-z0-9-]+$/.test(slug)));
  if (!report) return NO_CONTENT();

  const now = new Date();
  const where = {
    day: dayOf(now),
    now: now.toISOString(),
    device: agent.device,
    browser: agent.browser,
    os: agent.os,
    country: cleanCountry(request.cf?.country),
  };
  waitUntil(recordReport(env.USAGE_DB, report, where).catch((err) => console.error('usage: could not store a report', err)));
  return NO_CONTENT();
}

export function onRequest() {
  return new Response('Use POST.', { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } });
}
