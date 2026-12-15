// Unit tests for what search engines and AI assistants read: page settings, focused pages and IndexNow.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

import config from '../site.config.mjs';
import { readSitemap, changedPages, payload } from '../scripts/indexnow.mjs';
import { DOCS } from '../src/tools/passport-photo-maker/logic.js';

const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const folders = (p) => readdirSync(new URL(`../src/${p}`, import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
// drafts are still being written, so they're held to this only once they're ready
const tools = new Map(folders('tools').map((slug) => [slug, JSON.parse(read(`tools/${slug}/meta.json`))]).filter(([, m]) => m.status !== 'draft'));
const focused = new Map(folders('focused').map((slug) => [slug, JSON.parse(read(`focused/${slug}/meta.json`))]));
const shared = (name) => existsSync(new URL(`../src/assets/img/share/${name}.png`, import.meta.url));

test('search: every category has a page with its own text, and every tool has a category', () => {
  assert.deepEqual(Object.keys(config.categoryPages).sort(), Object.keys(config.categories).sort());
  for (const [key, page] of Object.entries(config.categoryPages)) {
    for (const field of ['slug', 'name', 'title', 'description', 'lede']) assert.ok(page[field], `${key}: ${field}`);
    assert.ok(read(`categories/${key}.html`).length > 600, `${key}: too little text`);
    const missing = [...tools].filter(([slug, m]) => m.category === key && !read(`categories/${key}.html`).includes(`/${slug}/`)).map(([slug]) => slug);
    assert.deepEqual(missing, [], `${key}: the page should say when to use every tool in it`);
  }
});

test('search: titles and descriptions fit in results, and none are used twice', () => {
  const pages = [...tools, ...focused, ...Object.entries(config.categoryPages)];
  const seen = new Set();
  for (const [slug, m] of pages) {
    assert.ok(m.title.length <= 65, `${slug}: title is ${m.title.length} characters`);
    assert.ok(m.description.length >= 70 && m.description.length <= 160, `${slug}: description is ${m.description.length} characters`);
    for (const text of [m.title, m.description]) {
      assert.ok(!seen.has(text), `${slug}: "${text}" is used on another page`);
      seen.add(text);
    }
  }
});

test('search: every page has a picture for shared links', () => {
  const names = ['home', ...tools.keys(), ...focused.keys(), ...Object.values(config.categoryPages).map((p) => p.slug), ...(config.maker.email ? ['custom-tools'] : [])];
  assert.deepEqual(names.filter((n) => !shared(n)), [], 'run: npm run share-images');
});

test('search: focused pages set real options of their tool, and differ from its main page', () => {
  for (const [slug, m] of focused) {
    const tool = tools.get(m.tool);
    assert.ok(tool, `${slug}: no tool ${m.tool}`);
    const body = read(`tools/${m.tool}/body.html`);
    assert.ok(Object.keys(m.preset).length, `${slug}: a focused page needs something preset`);
    for (const [name, value] of Object.entries(m.preset)) {
      const control = body.split('<').find((tag) => new RegExp(`^(input|select)[^>]*name="${name}"`).test(tag));
      assert.ok(control, `${slug}: ${m.tool} has no option called "${name}"`);
      if (name === 'doc') assert.ok(DOCS[value], `${slug}: unknown document ${value}`);
      else if (typeof value === 'string') assert.ok(body.includes(`value="${value}"`), `${slug}: "${name}" can't be "${value}"`);
    }
    assert.ok(read(`focused/${slug}/content.html`).length > 700, `${slug}: needs its own explanation`);
    const repeated = m.faq.filter((f) => tool.faq.some((t) => t.q === f.q && t.a === f.a));
    assert.deepEqual(repeated, [], `${slug}: repeats an answer from ${m.tool}`);
  }
});

test('search: passport pages quote the sizes the tool really uses', () => {
  const page = (slug) => `${read(`focused/${slug}/content.html`)} ${JSON.stringify(focused.get(slug))}`;
  const us = DOCS['us-passport'];
  assert.equal(us.print.label, '2 × 2 in');
  assert.ok(page('us-passport-photo').includes('2 × 2 inches') && us.head.min === 0.5 && us.head.max === 1.375 / 2);
  const visa = DOCS['us-visa'];
  assert.ok(page('us-visa-photo').includes(`${visa.file.minWidth} × ${visa.file.minWidth} pixels`) && visa.file.maxBytes === 240 * 1024);
  assert.ok(page('us-visa-photo').includes(`${visa.head.min * 100}% to ${visa.head.max * 100}%`));
  const india = DOCS['in-passport'];
  assert.ok(page('india-passport-photo').includes(`${india.file.minWidth} × ${(india.file.minWidth * 9) / 7} pixels`) && india.file.maxBytes === 250 * 1024);
  assert.ok(page('india-passport-photo').includes(`${india.head.min * 100}% to ${india.head.max * 100}%`));
  const schengen = DOCS['schengen-visa'];
  assert.ok(page('schengen-visa-photo').includes(`${Math.round(schengen.head.min * 45)} to ${Math.round(schengen.head.max * 45)} mm`));
});

test('maker: the contact details work together, and nothing points at a code page by accident', () => {
  const { name, url, email } = config.maker;
  assert.ok(!email || name, 'an address needs a name to go with it');
  if (email) assert.match(email, /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/);
  if (url) assert.match(url, /^https:\/\//);
  for (const key of config.noHireLine) assert.ok(config.categories[key], `unknown category ${key}`);
  const page = read('pages/custom-tools.html');
  assert.ok(page.includes('mailto:{{makerEmail}}') && page.includes('email_off'), 'the address must stay readable when Cloudflare hides addresses');
  assert.ok(page.includes('not a list of past projects'), 'examples must not read as client work');
  if (!config.codeUrl) for (const p of ['pages/about.html', 'pages/index.html', 'pages/custom-tools.html', 'layout.html']) assert.ok(!/code page|github\.com\/pallanagendra/i.test(read(p)), `${p} mentions the code page`);
});

test('indexnow: the key is valid, and only new, changed and removed pages are sent', () => {
  assert.match(config.indexNowKey, /^[a-zA-Z0-9-]{8,128}$/);
  const xml = (rows) => `<urlset>${rows.map(([u, d]) => `<url><loc>https://example.com/${u}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}<priority>0.8</priority></url>`).join('')}</urlset>`;
  const before = readSitemap(xml([['same', '2026-12-01'], ['edited', '2026-12-01'], ['gone', '2026-12-01'], ['undated', '']]));
  const after = readSitemap(xml([['same', '2026-12-01'], ['edited', '2026-12-15'], ['new', '2026-12-15'], ['undated', '']]));
  assert.deepEqual(changedPages(before, after).map((u) => u.split('/').pop()), ['edited', 'new', 'gone']);
  assert.equal(changedPages(readSitemap(''), after).length, 4, 'everything is new the first time');
  assert.deepEqual(readSitemap('<html>not a sitemap</html>').size, 0);
  assert.deepEqual(payload('https://example.com', 'abc12345', ['https://example.com/new', 'https://other.example/x']), {
    host: 'example.com', key: 'abc12345', keyLocation: 'https://example.com/abc12345.txt', urlList: ['https://example.com/new'],
  });
});
