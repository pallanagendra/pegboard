#!/usr/bin/env node
/**
 * Tells Bing and the other IndexNow search engines which pages are new or changed.
 * Bing's index is also one of the places AI assistants such as Copilot look things up.
 * Google doesn't take part: it finds changes through the sitemap.
 *
 * The deploy job runs this twice for production:
 *   node scripts/indexnow.mjs remember <site>   before deploying: keep the live sitemap
 *   node scripts/indexnow.mjs submit <site>     afterwards: send the pages whose date changed
 *
 * A problem here never fails a release. It prints a warning, and the next release tries again.
 */
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../site.config.mjs';

const ENDPOINT = process.env.INDEXNOW_ENDPOINT || 'https://api.indexnow.org/indexnow'; // the setting is for tests
const KEPT = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'sitemap-before.xml');

/** "<url><loc>…</loc><lastmod>…</lastmod>" → Map of address to date ('' when there is none). */
export function readSitemap(xml) {
  const pages = new Map();
  for (const [, entry] of String(xml).matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(entry)?.[1].replace(/&amp;/g, '&');
    if (loc) pages.set(loc, /<lastmod>([^<]+)<\/lastmod>/.exec(entry)?.[1] ?? '');
  }
  return pages;
}

/** Addresses that are new, gone, or have a different date. */
export function changedPages(before, after) {
  const changed = [...after].filter(([url, date]) => !before.has(url) || before.get(url) !== date).map(([url]) => url);
  const gone = [...before.keys()].filter((url) => !after.has(url));
  return [...changed, ...gone];
}

/** The request body IndexNow expects: https://www.indexnow.org/documentation */
export function payload(site, key, urls) {
  const { host, origin } = new URL(site);
  return { host, key, keyLocation: `${origin}/${key}.txt`, urlList: urls.filter((u) => new URL(u).host === host) };
}

const warn = (message) => console.log(`::warning::IndexNow: ${message}`);

async function main([command, site]) {
  if (!['remember', 'submit'].includes(command) || !site) {
    console.error('Usage: node scripts/indexnow.mjs remember|submit https://example.com');
    process.exit(1);
  }
  const base = site.replace(/\/+$/, '');

  if (command === 'remember') {
    const res = await fetch(`${base}/sitemap.xml`).catch((err) => ({ ok: false, status: err.message }));
    await writeFile(KEPT, res.ok ? await res.text() : '');
    console.log(res.ok ? '✔ Kept a copy of the live sitemap.' : `No live sitemap yet (${res.status}); every page will count as new.`);
    return;
  }

  const key = config.indexNowKey;
  const served = await fetch(`${base}/${key}.txt`).then((r) => (r.ok ? r.text() : `HTTP ${r.status}`)).catch((err) => err.message);
  if (served.trim() !== key) return warn(`the key file isn't readable at ${base}/${key}.txt (${served.slice(0, 80)}). Nothing was sent.`);

  const before = readSitemap(await readFile(KEPT, 'utf8').catch(() => ''));
  const after = readSitemap(await fetch(`${base}/sitemap.xml`).then((r) => r.text()));
  const body = payload(base, key, changedPages(before, after));
  if (!body.urlList.length) return console.log('✔ No pages changed, so there is nothing to send.');

  const res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  // 200: accepted; 202: accepted, and the key will be checked later
  if (res.status !== 200 && res.status !== 202) return warn(`the search engines answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  console.log(`✔ Sent ${body.urlList.length} new or changed pages to Bing and the other IndexNow search engines (${res.status}).`);
  body.urlList.forEach((u) => console.log(`  ${u}`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv.slice(2)).catch((err) => warn(err.message));
}
