#!/usr/bin/env node
/**
 * Zero-dependency static site builder.
 *
 *   src/layout.html          shared page shell (header, footer)
 *   src/pages/*.html         home, about, 404
 *   src/tools/<slug>/        one folder per tool: meta.json, body.html, tool.js (+ optional logic.js)
 *   src/focused/<slug>/      a tool set up for one job ("HEIC to PDF"): meta.json + content.html
 *   src/categories/<key>.html   the text on each category page; titles are in site.config.mjs
 *   src/assets/              css, js, fonts, images, vendored libraries (copied as-is)
 *
 * Environment variables:
 *   SITE_ENV       local | dev | staging | production   (default: local)
 *   SITE_URL       public base URL for canonical links and sitemap (optional; falls back to site.config.mjs)
 *   PREVIEW_LINKS  "1" to link to .../index.html, for hosts that don't serve folder indexes
 *   OUT_DIR        output folder (default: dist)
 */
import { readFile, writeFile, mkdir, readdir, rm, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../site.config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const OUT = path.resolve(ROOT, process.env.OUT_DIR || 'dist');

const ENVIRONMENTS = ['local', 'dev', 'staging', 'production'];
const env = process.env.SITE_ENV || 'local';
if (!ENVIRONMENTS.includes(env)) {
  fail(`SITE_ENV must be one of ${ENVIRONMENTS.join(', ')} — got "${env}"`);
}
const isProd = env === 'production';
const previewLinks = process.env.PREVIEW_LINKS === '1';
const siteUrl = (process.env.SITE_URL || config.urls[env] || '').replace(/\/+$/, '');
const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
const buildSha = process.env.GITHUB_SHA || process.env.BUILD_SHA || 'local';
const buildTime = new Date().toISOString();

// ---------------------------------------------------------------- helpers

function fail(message) {
  console.error(`\n✖ Build failed: ${message}\n`);
  process.exit(1);
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Relative prefix from an output file back to the site root, e.g. "../../". */
function rootFor(outFile) {
  if (outFile === '404.html' && !previewLinks) return '/'; // served at any depth
  const depth = outFile.split('/').length - 1;
  return depth === 0 ? './' : '../'.repeat(depth);
}

/** Link to a site path ("" = home, "tools/x/" = a tool). */
function link(root, target) {
  const t = target && !target.endsWith('/') && !target.includes('.') ? `${target}/` : target;
  if (previewLinks && (t === '' || t.endsWith('/'))) return `${root}${t}index.html`;
  return `${root}${t}` || './';
}

function absoluteUrl(target) {
  return siteUrl ? `${siteUrl}/${target}` : '';
}

function render(template, vars, file) {
  return template
    .replace(/\{\{asset:([^}]+)\}\}/g, (_, p) => `${vars.root}assets/${p}`)
    .replace(/\{\{(\w+)\}\}/g, (match, key) => {
      if (!(key in vars)) fail(`Unknown placeholder {{${key}}} in ${file}`);
      return vars[key];
    });
}

function jsonLd(data) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">${json}</script>`;
}

// When files last changed, from Git ("2026-12-15T20:28:00.000Z"), or '' when that isn't known.
// CI checks out only the latest commit, where every file looks new, so dates are left out there.
// The deploy job fetches the history, and its dates go into the sitemap and onto the pages.
function git(...args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}
const hasHistory = git('rev-parse', '--is-shallow-repository') === 'false';
function lastChanged(...paths) {
  const when = hasHistory ? git('log', '-1', '--format=%cI', '--', ...paths) : '';
  return when ? new Date(when).toISOString() : '';
}
const longDate = (iso) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

async function readText(p) {
  return readFile(p, 'utf8');
}

async function writeOut(rel, content) {
  const dest = path.join(OUT, rel);
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, content);
}

// ---------------------------------------------------------------- load tools

async function loadTools() {
  const dir = path.join(SRC, 'tools');
  const slugs = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const tools = [];
  for (const slug of slugs) {
    const folder = path.join(dir, slug);
    const metaPath = path.join(folder, 'meta.json');
    if (!existsSync(metaPath)) fail(`src/tools/${slug} has no meta.json`);
    let meta;
    try {
      meta = JSON.parse(await readText(metaPath));
    } catch (e) {
      fail(`src/tools/${slug}/meta.json is not valid JSON: ${e.message}`);
    }
    for (const field of ['name', 'title', 'description', 'summary', 'category']) {
      if (!meta[field]) fail(`src/tools/${slug}/meta.json is missing "${field}"`);
    }
    if (!config.categories[meta.category]) {
      fail(`src/tools/${slug}: category "${meta.category}" is not listed in site.config.mjs`);
    }
    if (meta.description.length > 160) {
      console.warn(`⚠ ${slug}: description is ${meta.description.length} chars; search engines show about 155.`);
    }
    for (const file of ['body.html', 'tool.js', 'icon.svg']) {
      if (!existsSync(path.join(folder, file))) fail(`src/tools/${slug} is missing ${file}`);
    }
    const draft = meta.status === 'draft';
    if (draft && isProd) {
      console.log(`  skipped draft tool: ${slug}`);
      continue;
    }
    tools.push({
      slug,
      draft,
      order: meta.order ?? 999,
      ...meta,
      icon: (await readText(path.join(folder, 'icon.svg'))).trim(),
      body: await readText(path.join(folder, 'body.html')),
      folder,
    });
  }
  tools.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  return tools;
}

/**
 * Focused pages: a tool with some options already chosen and its own explanation, for one specific job.
 * Each one must do something its tool's main page doesn't: search engines treat near-copies as spam.
 */
async function loadFocused(tools) {
  const dir = path.join(SRC, 'focused');
  const pages = [];
  if (!existsSync(dir)) return pages;
  for (const slug of (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    const where = `src/focused/${slug}`;
    const meta = JSON.parse(await readText(path.join(dir, slug, 'meta.json')));
    for (const field of ['tool', 'name', 'title', 'description', 'summary', 'preset', 'howTo', 'faq']) {
      if (!meta[field]) fail(`${where}/meta.json is missing "${field}"`);
    }
    if (existsSync(path.join(SRC, 'tools', slug))) fail(`${where}: there is already a tool with that address`);
    const tool = tools.find((t) => t.slug === meta.tool);
    if (!tool) {
      if (existsSync(path.join(SRC, 'tools', meta.tool))) continue; // its tool is a draft, left out of this build
      fail(`${where}: there is no tool called "${meta.tool}"`);
    }
    let body = tool.body;
    for (const [from, to] of meta.swap || []) {
      if (body.split(from).length !== 2) fail(`${where}: "${from}" should appear once in ${meta.tool}/body.html`);
      body = body.replace(from, () => to);
    }
    pages.push({
      ...meta,
      slug,
      base: tool,
      category: tool.category,
      vendor: tool.vendor,
      isolate: tool.isolate,
      hire: tool.hire,
      draft: tool.draft,
      order: tool.order,
      icon: tool.icon,
      facts: [...(meta.facts || tool.facts || [])],
      related: meta.related || [tool.slug, ...(tool.related || [])],
      body,
      content: await readText(path.join(dir, slug, 'content.html')),
      folder: path.join(dir, slug),
    });
  }
  pages.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  return pages;
}

// ---------------------------------------------------------------- page parts

function envBanner() {
  if (isProd) return '';
  const labels = { local: 'Local build', dev: 'Development', staging: 'Staging' };
  const short = buildSha.slice(0, 7);
  const build = buildSha === 'local' ? '' : ` Build ${esc(short)}.`;
  return `<div class="env-banner env-banner--${env}" role="note"><div class="wrap"><strong>${labels[env]}</strong> — not the live site.${build}</div></div>`;
}

function tagCard(tool, root, { headingLevel = 'h3' } = {}) {
  const keywords = [tool.name, tool.summary, ...(tool.keywords || [])].join(' ').toLowerCase();
  return `<li class="tag-item" data-category="${esc(tool.category)}" data-search="${esc(keywords)}">
  <a class="tag" href="${link(root, `tools/${tool.slug}/`)}">
    <span class="tag__icon" aria-hidden="true">${tool.icon}</span>
    <${headingLevel} class="tag__name">${esc(tool.name)}</${headingLevel}>
    <span class="tag__summary">${esc(tool.summary)}</span>
    <span class="tag__cat">${esc(config.categories[tool.category])}${tool.draft ? ' <span class="badge">Draft</span>' : ''}</span>
  </a>
</li>`;
}

function footerToolLists(tools, root) {
  return Object.entries(config.categories)
    .map(([key, label]) => {
      const inCat = tools.filter((t) => t.category === key);
      if (!inCat.length) return '';
      const items = inCat.map((t) => `<li><a href="${link(root, `tools/${t.slug}/`)}">${esc(t.name)}</a></li>`).join('');
      const heading = `<a href="${link(root, `${config.categoryPages[key].slug}/`)}">${esc(label)}</a>`;
      return `        <div class="site-footer__col"><p class="site-footer__heading">${heading}</p><ul>${items}</ul></div>`;
    })
    .join('\n');
}

/** The slide-out menu on every page: all tools, grouped by category. site.js adds search and "Recently used". */
function toolMenu(tools, root) {
  return Object.entries(config.categories)
    .map(([key, label]) => {
      const inCat = tools.filter((t) => t.category === key);
      if (!inCat.length) return '';
      const items = inCat
        .map((t) => {
          const search = [t.name, ...(t.keywords || [])].join(' ').toLowerCase();
          return `<li data-search="${esc(search)}"><a class="menu__link" href="${link(root, `tools/${t.slug}/`)}" data-slug="${esc(t.slug)}"><span class="menu__icon" aria-hidden="true">${t.icon}</span><span>${esc(t.name)}${t.draft ? ' <span class="badge">Draft</span>' : ''}</span></a></li>`;
        })
        .join('');
      return `      <section class="menu__group" data-menu-group><h3 class="menu__heading">${esc(label)}</h3><ul class="menu__list">${items}</ul></section>`;
    })
    .join('\n');
}

/** Who makes the site, for the About page. Empty until site.config.mjs names someone. */
function makerHtml(root) {
  const { maker, codeUrl } = config;
  const by = maker.name ? `${esc(config.name)} is made by ${maker.url ? `<a href="${esc(maker.url)}">${esc(maker.name)}</a>` : esc(maker.name)}.` : '';
  const hire = hasHirePage ? `It also <a href="${link(root, 'custom-tools/')}">builds custom tools for companies</a>.` : '';
  const code = codeUrl ? `Anyone can read its <a href="${esc(codeUrl)}">source code on GitHub</a>, report a problem or suggest a tool there.` : '';
  return by || code ? `<h2 id="maker">Who makes it</h2>\n      <p>${[by, hire, code].filter(Boolean).join(' ')}</p>` : '';
}

/** The page where companies can ask for a tool of their own exists once there's an address to write to. */
const hasHirePage = Boolean(config.maker.name && config.maker.email);

/** One line under a tool, pointing companies to that page. */
function hireHtml(tool, root) {
  if (!hasHirePage || tool.hire === false || config.noHireLine.includes(tool.category)) return '';
  return `<aside class="wrap hire" aria-label="Custom tools"><p><strong>Need a tool like this for your company?</strong> ${esc(config.maker.name)} makes ${esc(config.name)}, and builds custom ones too.</p><a class="button" href="${link(root, 'custom-tools/')}">See what’s possible</a></aside>`;
}

/** "Suggest a tool" on the About page: needs somewhere to send the suggestion. */
function suggestHtml() {
  const { email } = config.maker;
  if (!email) return '';
  // email_off: keep Cloudflare from hiding the address behind a script
  return `<h2 id="suggest">Suggest a tool or report a problem</h2>
      <p>Missing something you use every week, or found something that doesn’t work? Write to <!--email_off--><a href="mailto:${esc(email)}?subject=Pegboard">${esc(email)}</a><!--/email_off-->.</p>`;
}

function baseVars(outFile, tools) {
  const root = rootFor(outFile);
  return {
    root,
    home: link(root, ''),
    aboutHref: link(root, 'about/'),
    makerName: esc(config.maker.name),
    makerEmail: esc(config.maker.email),
    madeBy: config.maker.name ? ` Made by ${esc(config.maker.name)}.` : '',
    hireLink: hasHirePage ? `<a href="${link(root, 'custom-tools/')}">Custom tools for companies</a>` : '',
    siteName: esc(config.name),
    tagline: esc(config.tagline),
    owner: esc(config.owner),
    year: String(new Date().getFullYear()),
    version: esc(pkg.version),
    buildSha: esc(buildSha),
    buildShaShort: esc(buildSha.slice(0, 7)),
    buildTime: esc(buildTime),
    envBanner: envBanner(),
    siteEnv: env,
    robotsMeta: isProd ? '' : '<meta name="robots" content="noindex, nofollow">',
    footerToolLists: footerToolLists(tools, root),
    toolMenu: toolMenu(tools, root),
    scripts: '',
    jsonLd: '',
    ogImage: '',
    bodyClass: '',
  };
}

/** `image`: the page's share picture in src/assets/img/share/ (made by scripts/share-images.mjs), without ".png". */
function seoVars(target, image = 'home') {
  const url = absoluteUrl(target);
  const file = `assets/img/share/${image}.png`;
  if (!existsSync(path.join(SRC, file))) console.warn(`⚠ no share picture for "${image}": run npm run share-images`);
  return {
    canonicalTag: isProd && url ? `<link rel="canonical" href="${esc(url)}">` : '',
    ogUrl: url ? `<meta property="og:url" content="${esc(url)}">` : '',
    ogImage: siteUrl && existsSync(path.join(SRC, file))
      ? [
          `<meta property="og:image" content="${esc(absoluteUrl(file))}">`,
          '<meta property="og:image:width" content="1200">',
          '<meta property="og:image:height" content="630">',
          '<meta name="twitter:card" content="summary_large_image">',
        ].join('\n  ')
      : '',
  };
}

// ---------------------------------------------------------------- structured data (schema.org)

const APP_CATEGORY = { pdf: 'BusinessApplication', images: 'MultimediaApplication', web: 'DeveloperApplication' };

function organization() {
  return {
    '@type': 'Organization',
    name: config.name,
    ...(siteUrl ? { url: `${siteUrl}/`, logo: absoluteUrl('assets/img/icon-512.png') } : {}),
    ...(config.codeUrl ? { sameAs: [config.codeUrl] } : {}),
    ...(config.maker.name ? { parentOrganization: { '@type': 'Organization', name: config.maker.name, ...(config.maker.url ? { url: config.maker.url } : {}) } } : {}),
  };
}

/** The same trail as the breadcrumb on the page: [[name, target], …]. Needs the public address. */
function breadcrumbLd(trail) {
  if (!siteUrl) return [];
  return [{
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map(([name, target], i) => ({ '@type': 'ListItem', position: i + 1, name, item: absoluteUrl(target) })),
  }];
}

const plain = (html) => html.replace(/<[^>]+>/g, '');

function faqLd(faq) {
  if (!faq?.length) return [];
  return [{
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: plain(f.a) } })),
  }];
}

const faqHtml = (faq) => (faq || []).map((f) => `<details class="faq"><summary>${esc(f.q)}</summary><p>${f.a}</p></details>`).join('');

/** "At a glance": what it opens and saves, its limits, the price and where files go, in one place. */
function factsHtml(tool, updated) {
  const rows = [
    ...(tool.facts || []),
    ['Price', 'Free, no account needed'],
    ['Privacy', 'Runs in your browser. What you type or open isn’t uploaded'],
    ['Works on', 'Phones, tablets and computers with a current web browser; nothing to install'],
    ...(updated ? [['Page updated', longDate(updated)]] : []),
  ];
  return `<section class="wrap facts" aria-label="At a glance"><h2>At a glance</h2><dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl></section>`;
}

// ---------------------------------------------------------------- build

async function build() {
  const started = Date.now();
  console.log(`Building ${config.name} for "${env}"${siteUrl ? ` (${siteUrl})` : ''}…`);

  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await cp(path.join(SRC, 'assets'), path.join(OUT, 'assets'), { recursive: true });
  await cp(path.join(SRC, 'assets/img/favicon.ico'), path.join(OUT, 'favicon.ico')); // where browsers and search engines look first

  const layout = await readText(path.join(SRC, 'layout.html'));
  const tools = await loadTools();
  const focused = await loadFocused(tools);
  const pages = []; // for sitemap

  // ---- tool pages, and the focused pages made from them
  for (const tool of [...tools, ...focused]) {
    const base = tool.base || tool; // the tool whose code runs on the page
    const outFile = `tools/${tool.slug}/index.html`;
    const target = `tools/${tool.slug}/`;
    const vars = { ...baseVars(outFile, tools), ...seoVars(target, tool.slug) };
    const root = vars.root;
    const where = `src/${tool.base ? 'focused' : 'tools'}/${tool.slug}`;
    const updated = lastChanged(where);
    const category = config.categoryPages[tool.category];
    const categoryTarget = `${category.slug}/`;

    const related = (tool.related || [])
      .map((slug) => [...tools, ...focused].find((t) => t.slug === slug))
      .filter(Boolean);

    const howTo = (tool.howTo || []).map((s) => `<li>${s}</li>`).join('');
    const faq = faqHtml(tool.faq);

    const toolBody = render(tool.body, { ...vars }, `src/tools/${base.slug}/body.html`);
    const about = tool.content ? render(tool.content, { ...vars }, `${where}/content.html`) : '';

    // links between a tool and the focused pages made from it
    const siblings = focused.filter((f) => f.base === base && f !== tool);
    const jobs = tool.base
      ? `<p class="jobs"><span>This is the <a href="${link(root, `tools/${base.slug}/`)}">${esc(base.name)}</a> tool, set up for one job.</span></p>`
      : siblings.length
        ? `<p class="jobs"><span>Set up for one job:</span> ${siblings.map((f) => `<a class="chip" href="${link(root, `tools/${f.slug}/`)}">${esc(f.name)}</a>`).join(' ')}</p>`
        : '';
    const presetAttrs = tool.base ? ` data-focused="${esc(tool.slug)}" data-preset="${esc(JSON.stringify(tool.preset))}"` : '';

    const content = `
    <div class="page-head">
      <div class="wrap">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="${link(root, '')}">All tools</a><span aria-hidden="true">/</span><a href="${link(root, categoryTarget)}">${esc(category.name)}</a></nav>
        <div class="page-head__row">
          <span class="page-head__icon" aria-hidden="true">${tool.icon}</span>
          <div>
            <h1 class="page-head__title">${esc(tool.h1 || tool.name)}${tool.draft ? ' <span class="badge">Draft</span>' : ''}</h1>
            <p class="page-head__lede">${esc(tool.summary)}</p>
          </div>
        </div>
      </div>
    </div>
    <div class="wrap tool" data-tool="${esc(base.slug)}"${presetAttrs}>
${toolBody}
      ${jobs}
    </div>
    ${about ? `<section class="wrap prose prose--tool">${about}</section>` : ''}
    ${howTo || faq ? `<section class="wrap guide" aria-label="Help">
      <div class="guide__grid">
        ${howTo ? `<div class="guide__col"><h2>How to use it</h2><ol class="steps">${howTo}</ol></div>` : ''}
        ${faq ? `<div class="guide__col"><h2>Questions</h2>${faq}</div>` : ''}
      </div>
    </section>` : ''}
    ${factsHtml(tool, updated)}
    ${related.length ? `<section class="wrap related"><h2>Related tools</h2><ul class="tag-grid tag-grid--compact">${related.map((t) => tagCard(t, root)).join('')}</ul></section>` : ''}
    ${hireHtml(tool, root)}`;

    const vendorScripts = (tool.vendor || [])
      .map((file) => `  <script src="${root}assets/vendor/${file}" defer></script>`)
      .join('\n');

    const ld = [
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: tool.name,
        description: tool.description,
        ...(siteUrl ? { url: absoluteUrl(target), image: absoluteUrl(`assets/img/share/${tool.slug}.png`) } : {}),
        applicationCategory: APP_CATEGORY[tool.category] || 'UtilitiesApplication',
        operatingSystem: 'Any (runs in the browser)',
        browserRequirements: 'Requires JavaScript',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        ...(updated ? { dateModified: updated } : {}),
        publisher: organization(),
      },
      ...breadcrumbLd([['All tools', ''], [category.name, categoryTarget], [tool.name, target]]),
      ...faqLd(tool.faq),
    ];

    const html = render(
      layout,
      {
        ...vars,
        pageTitle: esc(`${tool.title} | ${config.name}`),
        description: esc(tool.description),
        content,
        bodyClass: 'page-tool',
        jsonLd: ld.map(jsonLd).join('\n  '),
        scripts: `${vendorScripts}\n  <script type="module" src="${tool.base ? `../${base.slug}` : '.'}/tool.js"></script>`.trimStart(),
      },
      'src/layout.html',
    );
    await writeOut(outFile, html);

    // copy the tool's scripts (tool.js, logic.js, anything else ending in .js); focused pages have none
    for (const f of await readdir(tool.folder)) {
      if (f.endsWith('.js')) await cp(path.join(tool.folder, f), path.join(OUT, 'tools', tool.slug, f));
    }
    pages.push({ target, priority: '0.8', updated });
  }

  // ---- category pages
  for (const [key, page] of Object.entries(config.categoryPages)) {
    const inCat = tools.filter((t) => t.category === key);
    if (!inCat.length) continue;
    const outFile = `${page.slug}/index.html`;
    const target = `${page.slug}/`;
    const vars = { ...baseVars(outFile, tools), ...seoVars(target, page.slug) };
    const { root } = vars;
    const source = `src/categories/${key}.html`;
    const updated = lastChanged(source);
    const jobs = focused.filter((f) => f.category === key);
    const content = `
    <div class="page-head">
      <div class="wrap">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="${link(root, '')}">All tools</a><span aria-hidden="true">/</span><span aria-current="page">${esc(page.name)}</span></nav>
        <div class="page-head__row">
          <div>
            <h1 class="page-head__title">${esc(page.name)}</h1>
            <p class="page-head__lede">${esc(page.lede)}</p>
          </div>
        </div>
      </div>
    </div>
    <div class="category-board">
      <div class="wrap">
        <ul class="tag-grid">
${inCat.map((t) => tagCard(t, root, { headingLevel: 'h2' })).join('\n')}
        </ul>
      </div>
    </div>
    <div class="wrap prose prose--category">
      ${jobs.length ? `<h2>Set up for one job</h2>
      <ul class="job-list">${jobs.map((f) => `<li><a href="${link(root, `tools/${f.slug}/`)}">${esc(f.name)}</a>: ${esc(f.summary)}</li>`).join('')}</ul>` : ''}
${render(await readText(path.join(ROOT, source)), { ...vars }, source)}
    </div>`;
    const html = render(
      layout,
      {
        ...vars,
        pageTitle: esc(`${page.title} | ${config.name}`),
        description: esc(page.description),
        content,
        bodyClass: 'page-category',
        jsonLd: [
          {
            '@context': 'https://schema.org',
            '@type': 'CollectionPage',
            name: page.name,
            description: page.description,
            ...(siteUrl ? { url: absoluteUrl(target) } : {}),
            ...(updated ? { dateModified: updated } : {}),
            publisher: organization(),
            mainEntity: {
              '@type': 'ItemList',
              itemListElement: inCat.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: t.name, ...(siteUrl ? { url: absoluteUrl(`tools/${t.slug}/`) } : {}) })),
            },
          },
          ...breadcrumbLd([['All tools', ''], [page.name, target]]),
        ].map(jsonLd).join('\n  '),
      },
      'src/layout.html',
    );
    await writeOut(outFile, html);
    pages.push({ target, priority: '0.7', updated });
  }

  // ---- home
  {
    const outFile = 'index.html';
    const vars = { ...baseVars(outFile, tools), ...seoVars('', 'home') };
    const filters = [['all', 'All'], ...Object.entries(config.categories).filter(([k]) => tools.some((t) => t.category === k))]
      .map(([key, label], i) => `<button type="button" class="chip" data-filter="${esc(key)}" aria-pressed="${i === 0}">${esc(label)}</button>`)
      .join('');
    const pageBody = render(
      await readText(path.join(SRC, 'pages/index.html')),
      {
        ...vars,
        toolGrid: tools.map((t) => tagCard(t, vars.root, { headingLevel: 'h2' })).join('\n'),
        categoryFilters: filters,
        categoryLinks: Object.entries(config.categoryPages)
          .filter(([key]) => tools.some((t) => t.category === key))
          .map(([, page]) => `<a href="${link(vars.root, `${page.slug}/`)}">${esc(page.name)}</a>`)
          .join(''),
        toolCount: String(tools.length),
      },
      'src/pages/index.html',
    );
    const html = render(
      layout,
      {
        ...vars,
        pageTitle: esc(`${config.name}: ${config.tagline.replace(/\.$/, '')}`),
        description: esc(config.description),
        content: pageBody,
        bodyClass: 'page-home',
        jsonLd: jsonLd({
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: config.name,
          description: config.description,
          ...(siteUrl ? { url: `${siteUrl}/` } : {}),
          publisher: organization(),
        }),
        scripts: `  <script type="module" src="${vars.root}assets/js/home.js"></script>`,
      },
      'src/layout.html',
    );
    await writeOut(outFile, html);
    pages.push({ target: '', priority: '1.0', updated: lastChanged('src/pages/index.html', 'site.config.mjs') });
  }

  // ---- simple pages
  for (const [name, outFile, title, description] of [
    ['about', 'about/index.html', `About and privacy | ${config.name}`, `What ${config.name} is, how its tools work without uploading your files, how to check that yourself, and what the site counts.`],
    ...(hasHirePage ? [['custom-tools', 'custom-tools/index.html', `Custom Web Tools for Your Company, by ${config.maker.name} | ${config.name}`, `${config.maker.name}, the maker of ${config.name}, builds custom web tools for businesses: PDF data, labels, calculators and file conversion, with nothing to install.`]] : []),
    ['404', '404.html', `Page not found | ${config.name}`, 'This page does not exist.'],
  ]) {
    const vars = { ...baseVars(outFile, tools), ...seoVars(name === '404' ? '' : `${name}/`, name === 'custom-tools' ? name : 'home') };
    if (name === '404') {
      vars.canonicalTag = '';
      vars.ogUrl = '';
      vars.ogImage = '';
      vars.robotsMeta = '<meta name="robots" content="noindex">';
    }
    const body = render(
      await readText(path.join(SRC, `pages/${name}.html`)),
      { ...vars, maker: makerHtml(vars.root), suggest: suggestHtml(), toolGrid: tools.slice(0, 6).map((t) => tagCard(t, vars.root)).join('\n') },
      `src/pages/${name}.html`,
    );
    const ld = name === 'custom-tools'
      ? [{ '@context': 'https://schema.org', '@type': 'Service', name: 'Custom web tools for companies', description, provider: { '@type': 'Organization', name: config.maker.name, ...(config.maker.url ? { url: config.maker.url } : {}) }, ...(siteUrl ? { url: absoluteUrl('custom-tools/') } : {}) }, ...breadcrumbLd([['All tools', ''], ['Custom tools', 'custom-tools/']])]
      : [];
    const html = render(layout, { ...vars, pageTitle: esc(title), description: esc(description), content: body, bodyClass: name === 'custom-tools' ? 'page-category' : `page-${name}`, jsonLd: ld.map(jsonLd).join('\n  ') }, 'src/layout.html');
    await writeOut(outFile, html);
    if (name !== '404') pages.push({ target: `${name}/`, priority: name === 'about' ? '0.3' : '0.5', updated: lastChanged(`src/pages/${name}.html`) });
  }

  // ---- private usage page: never indexed, not linked or in the sitemap; the numbers need the stats key
  {
    const outFile = 'stats/index.html';
    const vars = { ...baseVars(outFile, tools), canonicalTag: '', ogUrl: '', ogImage: '' };
    vars.robotsMeta = '<meta name="robots" content="noindex, nofollow">';
    const toolsJson = JSON.stringify(tools.map((t) => ({ slug: t.slug, name: t.name }))).replace(/</g, '\\u003c');
    const body = render(await readText(path.join(SRC, 'pages/stats.html')), { ...vars, toolsJson }, 'src/pages/stats.html');
    const html = render(
      layout,
      {
        ...vars,
        pageTitle: esc(`Usage | ${config.name}`),
        description: esc(`Private usage counts and error reports for ${config.name}.`),
        content: body,
        bodyClass: 'page-stats',
        scripts: `  <script type="module" src="${vars.root}assets/js/stats.js"></script>`,
      },
      'src/layout.html',
    );
    await writeOut(outFile, html);
  }

  // ---- robots.txt, sitemap.xml, _headers
  if (isProd) {
    // production is always open to search engines and AI assistants; the sitemap needs the public address
    await writeOut('robots.txt', `User-agent: *\nAllow: /\n${siteUrl ? `\nSitemap: ${siteUrl}/sitemap.xml\n` : ''}`);
  }
  if (isProd && siteUrl) {
    const urls = pages
      .map((p) => `  <url><loc>${esc(absoluteUrl(p.target))}</loc>${p.updated ? `<lastmod>${p.updated}</lastmod>` : ''}<priority>${p.priority}</priority></url>`)
      .join('\n');
    await writeOut('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
    // proves to Bing and the other IndexNow engines that this site sent the list of changed pages
    await writeOut(`${config.indexNowKey}.txt`, config.indexNowKey);
  } else if (!isProd) {
    await writeOut('robots.txt', `# ${env} build: keep search engines out\nUser-agent: *\nDisallow: /\n`);
  }

  const csp = [
    "default-src 'self'",
    // 'wasm-unsafe-eval' lets the HEIC decoder run its WebAssembly; it does not allow eval() of JavaScript
    // Cloudflare Web Analytics: Cloudflare adds its beacon to every page and it reports page views
    "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com",
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self' https://cloudflareinsights.com",
    'frame-src https:', // the iframe generator previews other sites
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');
  // Tools that run AI models ("isolate": true in meta.json) get a cross-origin isolated page, which lets
  // ONNX Runtime use every processor core (SharedArrayBuffer). Everything they load is from this site,
  // apart from Cloudflare's analytics beacon, which loads with CORS, so require-corp blocks nothing. Workers started from such a page must send the same header, so the
  // shared scripts (the HEIC decoder's worker) and the runtime's thread workers carry it too.
  const isolateHeaders = '  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n';
  // One rule per tool: Cloudflare's splat also matches the page itself, and a second rule would make it
  // send the header twice ("require-corp, require-corp"), which browsers ignore.
  const isolated = [...tools, ...focused]
    .filter((t) => t.isolate)
    .map((t) => `/tools/${t.slug}/*\n${isolateHeaders}`)
    .join('\n');
  await writeOut(
    '_headers',
    `/*
  Content-Security-Policy: ${csp}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
${isProd ? '' : '  X-Robots-Tag: noindex, nofollow\n'}
${isProd ? '/stats/*\n  X-Robots-Tag: noindex, nofollow\n\n' : ''}/assets/vendor/*
  Cache-Control: public, max-age=31536000, immutable
  Cross-Origin-Embedder-Policy: require-corp

/assets/fonts/*
  Cache-Control: public, max-age=31536000, immutable

/assets/models/*
  Cache-Control: public, max-age=31536000, immutable

/assets/js/*
  Cross-Origin-Embedder-Policy: require-corp
${isolated ? `\n${isolated}` : ''}`,
  );

  await writeOut('_routes.json', `${JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }, null, 2)}\n`);

  await writeOut(
    'build-info.json',
    JSON.stringify({ name: config.name, version: pkg.version, env, sha: buildSha, builtAt: buildTime, tools: tools.map((t) => t.slug), pages: pages.map((p) => `/${p.target}`) }, null, 2) + '\n',
  );

  console.log(`✔ Built ${tools.length} tools, ${focused.length} focused pages + ${pages.length - tools.length - focused.length} pages into ${path.relative(ROOT, OUT) || OUT} in ${Date.now() - started} ms`);
}

await build();
