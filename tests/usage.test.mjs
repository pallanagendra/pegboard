// Tests for usage counting: what a page may send, what gets stored, and what the stats page reads.
// The storage tests run against a real SQLite database (node:sqlite), the engine behind Cloudflare D1.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readReport, scrubText, scrubStack, scrubSource, parseAgent, cleanDetail, cleanCountry, extOf, LIMITS } from '../src/assets/js/usage-core.js';
import { recordReport, readStats } from '../server/usage-store.js';
import { onRequestPost } from '../functions/api/usage.js';
import { onRequestGet } from '../functions/api/stats.js';

const sqlite = await import('node:sqlite').catch(() => null);
const needsSqlite = { skip: sqlite ? false : 'node:sqlite is not available in this Node version' };

/** A small stand-in for Cloudflare D1's API on top of node:sqlite. */
function fakeD1() {
  const db = new sqlite.DatabaseSync(':memory:');
  const statement = (sql) => {
    let args = [];
    // like D1, the SQL is only compiled when it runs (a batch can create a table and then index it)
    const s = {
      bind: (...a) => { args = a; return s; },
      run: async () => ({ success: true, meta: { changes: db.prepare(sql).run(...args).changes } }),
      all: async () => ({ success: true, results: db.prepare(sql).all(...args) }),
      first: async () => db.prepare(sql).get(...args) ?? null,
    };
    return s;
  };
  return {
    raw: db,
    prepare: statement,
    async batch(list) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

const TOOLS = new Set(['qr-code-generator', 'merge-pdf', 'heic-to-jpg']);
const isTool = (s) => TOOLS.has(s);
const report = (extra = {}) => ({ v: 1, env: 'production', version: '0.7.0', tool: 'qr-code-generator', events: [['open', '']], ...extra });
const where = (extra = {}) => ({ day: '2026-12-06', now: '2026-12-06T20:00:00.000Z', device: 'mobile', country: 'IN', browser: 'Chrome 131', os: 'Android', ...extra });

// ---------------------------------------------------------------- what a page may send
test('usage: reports must name a real tool and environment', () => {
  assert.equal(readReport('not json', isTool), null);
  assert.equal(readReport(report({ v: 2 }), isTool), null);
  assert.equal(readReport(report({ env: 'local' }), isTool), null);
  assert.equal(readReport(report({ tool: 'made-up-tool' }), isTool), null);
  assert.equal(readReport(report({ tool: '../etc' }), isTool), null);
  assert.equal(readReport(report({ events: [] }), isTool), null); // nothing to store
  assert.deepEqual(readReport(JSON.stringify(report()), isTool), { env: 'production', version: '0.7.0', tool: 'qr-code-generator', events: [{ event: 'open', detail: '' }], errors: [] });
});

test('usage: events are checked, labels cleaned and repeats dropped', () => {
  const r = readReport(report({
    events: [['open', 'ignored'], ['use', ''], ['use', 'WiFi'], ['use', 'wifi'], ['download', 'png'], ['hack', 'x'], ['use', 'my secret text here!'], 'junk', ['copy']],
  }), isTool);
  assert.deepEqual(r.events, [
    { event: 'open', detail: '' },
    { event: 'use', detail: '' },
    { event: 'use', detail: 'wifi' },
    { event: 'download', detail: 'png' },
    { event: 'use', detail: 'other' },
    { event: 'copy', detail: '' },
  ]);
  assert.equal(readReport(report({ events: Array.from({ length: 50 }, (_, i) => ['use', `d${i}`]) }), isTool).events.length, LIMITS.events);
  assert.equal(readReport(report({ version: '<script>' }), isTool).version, '0.0.0');
});

test('usage: site-wide reports carry errors only', () => {
  const r = readReport(report({ tool: 'site', events: [['open', '']], errors: [{ kind: 'uncaught', message: 'x is not a function' }] }), isTool);
  assert.deepEqual(r.events, []);
  assert.equal(r.errors.length, 1);
  assert.equal(readReport(report({ tool: 'site' }), isTool), null);
});

test('usage: labels and small helpers', () => {
  assert.equal(cleanDetail(''), '');
  assert.equal(cleanDetail(undefined), '');
  assert.equal(cleanDetail('CODE128'), 'code128');
  assert.equal(cleanDetail('us-passport'), 'us-passport');
  assert.equal(cleanDetail('60s'), '60s');
  assert.equal(cleanDetail('has space'), 'other');
  assert.equal(cleanDetail('x'.repeat(30)), 'other');
  assert.equal(extOf('Photo 1.JPG'), 'jpg');
  assert.equal(extOf('archive.tar.gz'), 'gz');
  assert.equal(extOf('README'), '');
  assert.equal(cleanCountry('in'), 'IN');
  assert.equal(cleanCountry('T1'), 'XX'); // Tor
  assert.equal(cleanCountry(undefined), 'XX');
});

// ---------------------------------------------------------------- nothing personal leaves the page
test('usage: error messages lose quoted text, files, addresses and long numbers', () => {
  assert.equal(scrubText(`Unexpected token 'a', "abc secret" is not valid JSON`), `Unexpected token '…', "…" is not valid JSON`);
  assert.equal(scrubText('Could not open IMG_2034.HEIC'), 'Could not open [file]');
  assert.equal(scrubText('Failed to fetch https://example.com/private?q=1'), 'Failed to fetch [url]');
  assert.equal(scrubText('Write to jane.doe@example.com failed'), 'Write to [email] failed');
  assert.equal(scrubText('Card 4111111111111111 declined'), 'Card # declined');
  assert.equal(scrubText('This PDF is password-protected.'), 'This PDF is password-protected.');
  assert.equal(scrubText('The AI model didn’t download completely.'), 'The AI model didn’t download completely.');
  assert.equal(scrubText('x'.repeat(500)).length, LIMITS.message);
});

test('usage: stack traces keep only this site’s file paths', () => {
  const stack = [
    'TypeError: Cannot read properties of null',
    '    at decode (https://pegboard.page/assets/js/heic.js:39:20)',
    '    at https://dev.pegboard.pages.dev/tools/heic-to-jpg/tool.js?v=2:12:3',
    '    at chrome-extension://abcdef/content.js:1:1',
    'decode@https://pegboard.page/assets/js/heic.js:39:20',
  ].join('\n');
  const out = scrubStack(stack);
  assert.match(out, /at decode \(\/assets\/js\/heic\.js:39:20\)/);
  assert.match(out, /at \/tools\/heic-to-jpg\/tool\.js:12:3/);
  assert.match(out, /at \[url\]/);
  assert.doesNotMatch(out, /pegboard\.page|pages\.dev|abcdef/);
  assert.equal(scrubSource('https://pegboard.page/tools/merge-pdf/tool.js', 42, 7), '/tools/merge-pdf/tool.js:42:7');
  assert.equal(scrubSource('', 1, 1), '');
});

test('usage: browsers are described coarsely, and bots are spotted', () => {
  assert.deepEqual(parseAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), { bot: false, device: 'mobile', browser: 'Safari 18', os: 'iOS' });
  assert.deepEqual(parseAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'), { bot: false, device: 'mobile', browser: 'Chrome 131', os: 'Android' });
  assert.equal(parseAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0').browser, 'Edge 131');
  assert.equal(parseAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0').os, 'macOS');
  assert.equal(parseAgent('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36').browser, 'Samsung Internet 26');
  for (const ua of ['', 'node', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36', 'curl/8.5.0']) {
    assert.equal(parseAgent(ua).bot, true, ua);
  }
});

// ---------------------------------------------------------------- storage
test('usage store: counts add up per day, and visits record device and country', needsSqlite, async () => {
  const db = fakeD1();
  const r = (events, w) => recordReport(db, readReport(report({ events }), isTool), where(w));
  await r([['open', ''], ['use', ''], ['use', 'url']]);
  await r([['open', ''], ['use', ''], ['use', 'wifi'], ['download', ''], ['download', 'png']], { device: 'desktop', country: 'US' });
  await r([['open', '']], { day: '2026-12-05' });

  const stats = await readStats(db, { env: 'production', from: '2026-12-01', to: '2026-12-06' });
  const qr = stats.tools.find((t) => t.tool === 'qr-code-generator');
  assert.equal(qr.open, 3);
  assert.equal(qr.use, 2);
  assert.equal(qr.download, 1);
  assert.deepEqual(qr.details.use, { url: 1, wifi: 1 });
  assert.deepEqual(qr.details.download, { png: 1 });
  assert.deepEqual(stats.daily.map((d) => [d.day, d.open, d.use]), [['2026-12-05', 1, 0], ['2026-12-06', 2, 2]]);
  assert.deepEqual(stats.devices, { desktop: 1, mobile: 2 });
  assert.deepEqual(stats.countries, [{ country: 'IN', n: 2 }, { country: 'US', n: 1 }]);

  // a different environment and a day outside the range are kept apart
  const staging = await readStats(db, { env: 'staging', from: '2026-12-01', to: '2026-12-06' });
  assert.deepEqual(staging.tools, []);
  const oneDay = await readStats(db, { env: 'production', from: '2026-12-06', to: '2026-12-06' });
  assert.equal(oneDay.tools[0].open, 2);
});

test('usage store: a tool can only collect so many different labels in a day', needsSqlite, async () => {
  const db = fakeD1();
  for (let i = 0; i < LIMITS.detailsPerTool + 10; i++) {
    await recordReport(db, readReport(report({ events: [['use', `label-${i}`]] }), isTool), where());
  }
  const stats = await readStats(db, { env: 'production', from: '2026-12-06', to: '2026-12-06' });
  const labels = stats.tools[0].details.use;
  assert.equal(Object.keys(labels).length, LIMITS.detailsPerTool + 1); // the allowed ones plus "other"
  assert.equal(labels.other, 10);
});

test('usage store: the same error is counted on one row, new ones are capped per day', needsSqlite, async () => {
  const db = fakeD1();
  const err = (message, w) => recordReport(db, readReport(report({ events: [], errors: [{ kind: 'tool', message, source: '/assets/js/heic.js:39:20', stack: 'Error: x\n at /assets/js/heic.js:39:20' }] }), isTool), where(w));
  await err('The photo inside this HEIC file couldn’t be decoded.');
  await err('The photo inside this HEIC file couldn’t be decoded.', { now: '2026-12-06T21:00:00.000Z', browser: 'Chrome 132' });
  await err('The photo inside this HEIC file couldn’t be decoded.', { browser: 'Safari 18', os: 'iOS' }); // another browser: its own row
  let stats = await readStats(db, { env: 'production', from: '2026-12-06', to: '2026-12-06' });
  assert.equal(stats.errors.length, 2);
  const chrome = stats.errors.find((e) => e.browser.startsWith('Chrome'));
  assert.equal(chrome.count, 2);
  assert.equal(chrome.browser, 'Chrome 132');
  assert.equal(chrome.first_seen, '2026-12-06T20:00:00.000Z');
  assert.equal(chrome.last_seen, '2026-12-06T21:00:00.000Z');
  assert.equal(chrome.source, '/assets/js/heic.js:39:20');

  for (let i = 0; i < LIMITS.newErrorsPerDay + 20; i++) await err(`Problem number ${i}`);
  const stored = db.raw.prepare('SELECT COUNT(*) AS n FROM errors').get().n;
  assert.equal(stored, LIMITS.newErrorsPerDay);
  stats = await readStats(db, { env: 'production', from: '2026-12-06', to: '2026-12-06' });
  assert.equal(stats.errors.length, 100); // the page shows the newest 100
});

// ---------------------------------------------------------------- the two endpoints
function context({ body, headers = {}, env = {}, method = 'POST', url = 'https://pegboard.page/api/usage' } = {}) {
  const pending = [];
  return {
    pending,
    ctx: {
      request: new Request(url, { method, body, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'Sec-Fetch-Site': 'same-origin', ...headers } }),
      env: {
        ASSETS: { fetch: async () => new Response(JSON.stringify({ tools: [...TOOLS] })) },
        ...env,
      },
      waitUntil: (p) => pending.push(p),
    },
  };
}

test('POST /api/usage stores same-site reports and ignores everything else', needsSqlite, async () => {
  const db = fakeD1();
  const send = async (opts) => {
    const { ctx, pending } = context({ env: { USAGE_DB: db }, ...opts });
    const res = await onRequestPost(ctx);
    await Promise.all(pending);
    assert.equal(res.status, 204);
  };
  await send({ body: JSON.stringify(report({ events: [['open', ''], ['use', 'url']] })) });
  await send({ body: JSON.stringify(report()), headers: { 'Sec-Fetch-Site': 'cross-site' } });
  await send({ body: JSON.stringify(report()), headers: { Origin: 'https://evil.example' } });
  await send({ body: JSON.stringify(report()), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
  await send({ body: JSON.stringify(report({ tool: 'not-a-tool' })) });
  await send({ body: 'x'.repeat(LIMITS.body + 1) });

  const stats = await readStats(db, { env: 'production', from: '2000-01-01', to: '2100-01-01' });
  assert.equal(stats.tools.length, 1);
  assert.equal(stats.tools[0].open, 1);
  assert.deepEqual(stats.tools[0].details.use, { url: 1 });
  assert.deepEqual(stats.devices, { mobile: 1 });
  assert.deepEqual(stats.countries, [{ country: 'XX', n: 1 }]);
});

test('POST /api/usage without a database accepts reports and stores nothing', async () => {
  const { ctx, pending } = context({ body: JSON.stringify(report()) });
  const res = await onRequestPost(ctx);
  assert.equal(res.status, 204);
  assert.equal(pending.length, 0);
});

test('GET /api/stats needs the key', needsSqlite, async () => {
  const db = fakeD1();
  const get = (env, auth) => onRequestGet(context({ method: 'GET', url: 'https://pegboard.page/api/stats?days=7&env=production', headers: auth ? { Authorization: auth } : {}, env }).ctx);

  let res = await get({ USAGE_DB: db });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'not-configured');
  res = await get({ USAGE_DB: db, STATS_KEY: 'correct horse' }, 'Bearer wrong');
  assert.equal(res.status, 401);
  res = await get({ USAGE_DB: db, STATS_KEY: 'correct horse' });
  assert.equal(res.status, 401);
  res = await get({ STATS_KEY: 'correct horse' }, 'Bearer correct horse');
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'no-database');
  res = await get({ USAGE_DB: db, STATS_KEY: 'correct horse' }, 'Bearer correct horse');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const data = await res.json();
  assert.equal(data.days, 7);
  assert.equal(data.env, 'production');
  assert.deepEqual(data.tools, []);
});
