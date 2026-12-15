#!/usr/bin/env node
/**
 * Draws the pictures shown when a link to the site is shared (1200 × 630), and the site's icons.
 *
 *   npm run share-images              only the ones that are missing
 *   npm run share-images -- --all     all of them, after a design change
 *   npm run share-images -- pdf-tools word-counter
 *
 * Needs Playwright with Chromium (`npm install --no-save playwright && npx playwright install chromium`).
 * The results are committed in src/assets/img/, so the normal build and the pipeline don't need it.
 */
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../site.config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const IMG = path.join(SRC, 'assets/img');
const args = process.argv.slice(2);
const all = args.includes('--all');
const only = args.filter((a) => !a.startsWith('--'));

const json = async (...p) => JSON.parse(await readFile(path.join(SRC, ...p), 'utf8'));
const folders = async (dir) => (await readdir(path.join(SRC, dir), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ---------------------------------------------------------------- what to draw
const cards = [];
const tools = []; // for the rows of icons on the home and category cards
for (const slug of await folders('tools')) {
  const meta = await json('tools', slug, 'meta.json');
  const icon = await readFile(path.join(SRC, 'tools', slug, 'icon.svg'), 'utf8');
  cards.push({ file: slug, title: meta.name, text: meta.summary, icons: [icon] });
  if (meta.status !== 'draft') tools.push({ category: meta.category, order: meta.order ?? 999, icon });
}
tools.sort((a, b) => a.order - b.order);
for (const slug of await folders('focused')) {
  const meta = await json('focused', slug, 'meta.json');
  cards.push({ file: slug, title: meta.name, text: meta.summary, icons: [await readFile(path.join(SRC, 'tools', meta.tool, 'icon.svg'), 'utf8')] });
}
for (const [key, page] of Object.entries(config.categoryPages)) {
  cards.push({ file: page.slug, title: page.name, text: page.lede, icons: tools.filter((t) => t.category === key).slice(0, 7).map((t) => t.icon) });
}
const mixed = Object.keys(config.categoryPages).map((key) => tools.find((t) => t.category === key)?.icon).filter(Boolean);
cards.push({ file: 'home', title: 'Small web tools that do one job well', text: 'PDF and Word converters, photo tools, QR codes, calculators and more.', icons: mixed });

if (config.maker.name && config.maker.email) cards.push({ file: 'custom-tools', title: 'Custom tools for your company', text: `Built by ${config.maker.name}, the maker of Pegboard.`, icons: mixed.slice(1, 6) });

const wanted = cards.filter((c) => (only.length ? only.includes(c.file) : all || !existsSync(path.join(IMG, 'share', `${c.file}.png`))));

// ---------------------------------------------------------------- drawing
const font = (await readFile(path.join(SRC, 'assets/fonts/archivo-variable-latin.woff2'))).toString('base64');
const mark = (size, { plain = false } = {}) => `<svg width="${size}" height="${size}" viewBox="${plain ? '1 1 30 30' : '0 0 32 32'}"><rect x="1" y="1" width="30" height="30" rx="${plain ? 0 : 7}" fill="#FFC83D" ${plain ? '' : 'stroke="#D9A20F"'}/><circle cx="9" cy="9" r="2.4" fill="#241B00"/><circle cx="23" cy="9" r="2.4" fill="#241B00"/><circle cx="9" cy="23" r="2.4" fill="#241B00"/><path d="M23 13v5.5a3.5 3.5 0 0 1-7 0" fill="none" stroke="#241B00" stroke-width="2.6" stroke-linecap="round"/></svg>`;

const base = `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Archivo; src: url(data:font/woff2;base64,${font}) format('woff2'); font-weight: 100 900; font-stretch: 62% 125%; }
* { box-sizing: border-box; margin: 0; }
body { font-family: Archivo; color: #17212b; background: transparent; }
</style>`;

function card({ title, text, icons }) {
  const size = title.length > 30 ? 74 : title.length > 20 ? 86 : 100;
  return `${base}<style>
  .card { position: relative; width: 1200px; height: 630px; background: #e7ebee radial-gradient(circle at 20px 20px, #c3ccd3 4.5px, transparent 5px) 0 0 / 40px 40px; padding: 60px; }
  .panel { height: 100%; background: #fff; border: 2px solid #17212b; border-radius: 26px; padding: 46px 60px 40px; display: flex; flex-direction: column; }
  .icons { display: flex; gap: 18px; margin-bottom: 26px; }
  .icon { width: 104px; height: 104px; border-radius: 22px; background: #ffc83d; border: 2px solid #d9a20f; padding: 19px; }
  .icon svg { width: 100%; height: 100%; fill: none; stroke: #241b00; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; display: block; }
  h1 { font-size: ${size}px; line-height: 1.02; font-weight: 800; font-stretch: 112%; letter-spacing: -0.03em; text-wrap: balance; }
  p { font-size: 34px; line-height: 1.3; color: #4a5866; margin-top: 20px; max-width: 900px; text-wrap: pretty; }
  .foot { margin-top: auto; display: flex; align-items: center; gap: 16px; font-size: 30px; font-weight: 750; font-stretch: 112%; }
  .foot span { margin-left: auto; font-weight: 600; font-stretch: 100%; color: #4a5866; font-size: 27px; }
  </style><div class="card"><div class="panel"><div class="icons">${icons.map((icon) => `<div class="icon">${icon}</div>`).join('')}</div><h1>${esc(title)}</h1><p>${esc(text)}</p><div class="foot">${mark(48)}pegboard.page<span>Free, in your browser</span></div></div></div>`;
}

/** An .ico file holding one PNG. */
function ico(png, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); // icon
  head.writeUInt16LE(1, 4); // one picture
  head[6] = size;
  head[7] = size;
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
await mkdir(path.join(IMG, 'share'), { recursive: true });

const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const c of wanted) {
  await page.setContent(card(c));
  await page.evaluate(() => document.fonts.ready);
  // long names: shrink the title until everything fits
  const spill = await page.evaluate(() => {
    const title = document.querySelector('h1');
    const text = document.querySelector('p');
    const box = (el) => el.getBoundingClientRect();
    // 22 px of air above the footer, and the footer's bottom edge on the panel's padding (630 - 60 - 2 - 40)
    const over = () => Math.ceil(Math.max(box(text).bottom + 22 - box(document.querySelector('.foot')).top, box(document.querySelector('.foot')).bottom - 528));
    for (let size = parseInt(getComputedStyle(title).fontSize, 10); over() > 0 && size > 52; size -= 2) title.style.fontSize = `${size}px`;
    return over();
  });
  if (spill > 0) console.warn(`⚠ ${c.file}: the text is ${spill}px too tall for the card`);
  await page.screenshot({ path: path.join(IMG, 'share', `${c.file}.png`) });
}

async function icon(size, options) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`${base}<style>svg { display: block; }</style>${mark(size, options)}`);
  return page.screenshot({ omitBackground: true });
}
if (!only.length) {
  await writeFile(path.join(IMG, 'icon-512.png'), await icon(512));
  await writeFile(path.join(IMG, 'apple-touch-icon.png'), await icon(180, { plain: true })); // iOS rounds the corners itself
  await writeFile(path.join(IMG, 'favicon.ico'), ico(await icon(48), 48));
}
await browser.close();
console.log(`✔ Drew ${wanted.length} share pictures${only.length ? '' : ' and the icons'}.`);
