// GET /api/stats?days=30&env=production — the numbers behind the private /stats/ page.
// Needs the STATS_KEY secret set on the Pages project, sent as "Authorization: Bearer <key>".
import { ENVS, dayOf } from '../../src/assets/js/usage-core.js';
import { readStats } from '../../server/usage-store.js';

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Compare the key in constant time by comparing hashes of the same length.
async function keyMatches(given, expected) {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function onRequestGet({ request, env }) {
  if (!env.STATS_KEY) return json(503, { error: 'not-configured', message: 'Set the STATS_KEY secret on the Pages project to use this page.' });
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!given || !(await keyMatches(given, env.STATS_KEY))) return json(401, { error: 'wrong-key', message: 'That key isn’t right.' });
  if (!env.USAGE_DB) return json(503, { error: 'no-database', message: 'No database is connected. Bind a D1 database as USAGE_DB on the Pages project.' });

  const url = new URL(request.url);
  const days = Math.min(Math.max(Number.parseInt(url.searchParams.get('days'), 10) || 30, 1), 366);
  const target = ENVS.includes(url.searchParams.get('env')) ? url.searchParams.get('env') : 'production';
  const to = dayOf();
  const from = dayOf(Date.now() - (days - 1) * 86400000);
  try {
    return json(200, { days, generatedAt: new Date().toISOString(), ...(await readStats(env.USAGE_DB, { env: target, from, to })) });
  } catch (err) {
    console.error('stats: query failed', err);
    return json(500, { error: 'query-failed', message: 'The database didn’t answer. Try again in a minute.' });
  }
}

export function onRequest() {
  return json(405, { error: 'method', message: 'Use GET.' });
}
