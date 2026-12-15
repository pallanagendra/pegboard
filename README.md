# Pegboard

Small web tools that do one job well: 34 of them, live at https://pegboard.page. Every tool runs in the browser — nothing typed or opened on the site is uploaded.

| Tool (most searched first) | Category | Path |
|---|---|---|
| Flip a coin | Everyday | `/tools/flip-a-coin/` |
| Random number generator | Everyday | `/tools/random-number-generator/` |
| Word and character counter | Text | `/tools/word-counter/` |
| Stopwatch and timer | Everyday | `/tools/stopwatch/` |
| Spin the wheel | Everyday | `/tools/spin-the-wheel/` |
| QR code generator | Generators | `/tools/qr-code-generator/` |
| Percentage calculator | Calculators | `/tools/percentage-calculator/` |
| Loan calculator | Calculators | `/tools/loan-calculator/` |
| Age calculator | Calculators | `/tools/age-calculator/` |
| Typing speed test | Everyday | `/tools/typing-test/` |
| Dice roller | Everyday | `/tools/dice-roller/` |
| Time calculator | Calculators | `/tools/time-calculator/` |
| Barcode generator | Generators | `/tools/barcode-generator/` |
| Password generator | Generators | `/tools/password-generator/` |
| Color picker | Web & developer | `/tools/color-picker/` |
| Background remover | Images | `/tools/background-remover/` |
| Image to PDF | PDF | `/tools/image-to-pdf/` |
| PDF to Word | PDF | `/tools/pdf-to-word/` |
| Word to PDF | PDF | `/tools/word-to-pdf/` |
| PDF to image | PDF | `/tools/pdf-to-image/` |
| HEIC to JPG | Images | `/tools/heic-to-jpg/` |
| JSON formatter | Web & developer | `/tools/json-formatter/` |
| Merge PDF | PDF | `/tools/merge-pdf/` |
| Split PDF | PDF | `/tools/split-pdf/` |
| Image resizer | Images | `/tools/image-resizer/` |
| Days between dates | Calculators | `/tools/days-between-dates/` |
| Audio to text | Text | `/tools/audio-to-text/` |
| Image compressor | Images | `/tools/image-compressor/` |
| Base64 encoder and decoder | Web & developer | `/tools/base64-encoder-decoder/` |
| Image converter | Images | `/tools/image-converter/` |
| Case converter | Text | `/tools/case-converter/` |
| URL encoder and decoder | Web & developer | `/tools/url-encoder-decoder/` |
| Passport photo maker | Images | `/tools/passport-photo-maker/` |
| iFrame embed code generator | Web & developer | `/tools/iframe-generator/` |

**New here?** Follow [docs/SETUP-GUIDE.md](docs/SETUP-GUIDE.md) to put this on GitHub, connect the pipeline and go live. Ideas for what to build next are in [docs/TOOL-IDEAS.md](docs/TOOL-IDEAS.md), and how to get the site found by search engines and AI assistants is in [docs/VISIBILITY.md](docs/VISIBILITY.md).

## Run it locally

Needs Node.js 20 or newer. No `npm install` — there are no dependencies.

```bash
npm run dev       # build and serve at http://localhost:8080
npm run verify    # build, check every page and link, run unit tests (what CI runs)
npm run new-tool -- "Case converter" text   # scaffold a new tool as a draft
```

## How it's built

Plain HTML, CSS and JavaScript, assembled by one small build script — no framework to keep up to date.

```
site.config.mjs          site name, URLs per environment, categories and their page titles, IndexNow key
src/layout.html          shared header and footer
src/pages/               home, about, 404, stats (private usage page)
src/tools/<slug>/
  meta.json              name, SEO title and description, FAQ, related tools, draft flag
  body.html              the tool's form and output
  logic.js               pure functions (unit tested)
  tool.js                wires logic.js to the page
  icon.svg
src/focused/<slug>/      a tool set up for one job, such as HEIC to PDF: meta.json + content.html
src/categories/<key>.html  the text on each category page
src/assets/              css, shared js, fonts, vendored libraries, share pictures (img/share/)
src/assets/models/       on-device AI models, split into parts (made by scripts/models/prepare.py)
functions/api/           Cloudflare Pages Functions: usage.js (counts in), stats.js (numbers out)
server/usage-store.js    the usage database: tables, counting, reading
scripts/build.mjs        builds dist/ for an environment (SITE_ENV=dev|staging|production)
scripts/check.mjs        fails the build on missing titles, broken links, oversized pages
scripts/smoke.mjs        after deploy: checks every live page serves this exact commit
scripts/share-images.mjs  draws the pictures for shared links and the icons (needs Playwright; results are committed)
scripts/indexnow.mjs     after a production deploy: tells Bing and others which pages changed
scripts/pages-project.mjs  creates the Cloudflare Pages project on the first deploy
tests/                   node --test unit tests
.github/workflows/       CI, deploy pipeline, manual redeploy/rollback
```

What changes per environment:

| | local / dev / staging | production |
|---|---|---|
| Striped "not the live site" banner | yes | no |
| Search engines | blocked (`noindex`, `robots.txt`, `X-Robots-Tag`) | allowed, `sitemap.xml` generated |
| Draft tools (`"status": "draft"`) | shown with a badge | left out |
| Canonical URLs | — | from `SITE_URL` |

## Search engines and AI assistants

- **Category pages** (`/pdf-tools/` and six more): titles in `site.config.mjs`, text in `src/categories/`.
- **Focused pages** (`src/focused/`): a tool with options already chosen (`preset`, by the form control's name) and its own title, explanation and questions. They run the tool's own `tool.js`, are listed on the tool's page and its category page, and count as that tool in `/stats/`. Add one only when it does something the main page doesn't: near-copies are treated as spam.
- **At a glance:** `facts` in a tool's `meta.json`, as `[label, text]` pairs. Price, privacy and the date are added by the build.
- **Dates** come from each page's last Git commit, so the sitemap only shows a new date when a page changed. The deploy job fetches the history for this.
- **Share pictures:** after adding a tool or page, run `npm run share-images` and commit the result. A test fails if one is missing.
- **Who makes it:** `maker` in `site.config.mjs` puts a name on the About page, in the footer and in the structured data. With an `email` there, the site also gets `/custom-tools/` (`src/pages/custom-tools.html`), where companies can ask for a tool of their own, and a line pointing to it on tool pages. Everyday tools (`noHireLine`) and tools with `"hire": false` don’t show the line. `maker.url` and `codeUrl` are empty on purpose: fill them in when NexWave’s site and the code should be linked.

## Usage counts and errors

Besides Cloudflare Web Analytics page views, each tool reports what people actually do with it, so you can see which tools are worth improving and which ones break.

- **What's counted:** per tool and per day, the number of visits where the tool was opened, used, a result downloaded or copied, with a short fixed label such as the QR type (`wifi`), output format (`png`) or AI model. Opens also record phone or computer and country. Never anything typed or opened, file names, IP addresses or anything that ties visits together.
- **Errors:** anything a tool catches (a HEIC that won't decode, an AI model that won't load) and anything uncaught in the site's own scripts. Messages are scrubbed in the browser and again on the server: quoted text, file names, web addresses, email addresses and long numbers are removed. Repeats of the same error in the same version and browser go on one row with a count.
- **How:** `src/assets/js/usage.js` sends at most one small report per page view (batched, on a short timer or when the page is hidden) to `POST /api/usage`. The Pages Function checks it against `usage-core.js` rules and this deployment's tool list, then adds to daily totals in a Cloudflare D1 database. Only `/api/*` runs a function (`dist/_routes.json`); every other request stays a free static file.
- **Off switches:** local builds, automated browsers and visitors with Global Privacy Control or Do Not Track send nothing. Use, download and copy only count after a real click, tap or key press.
- **Viewing:** `/stats/` (not linked, not indexed) asks for the stats key, then shows the last 7, 30 or 90 days for production, staging or dev.

In a tool, call `track('use', label)` from `src/assets/js/usage.js` where the tool has done its job, and `reportError(err)` in a `catch` that means something broke (not for bad input the person can fix). Downloads and copies through `ui.js` are counted for you.

### One-time setup in Cloudflare

Create a D1 database, bind it to the Pages project as `USAGE_DB`, add a `STATS_KEY` secret and redeploy: step by step in [docs/SETUP-GUIDE.md, step 10](docs/SETUP-GUIDE.md#10-turn-on-usage-counts). Until then the site works as before and reports are dropped.

To try it locally with a real function and database: `npm run build`, then `npx wrangler pages dev dist --d1 USAGE_DB --binding STATS_KEY=test`.

## On-device AI

The background remover and audio to text run AI models in the visitor's browser with ONNX Runtime Web, so photos and recordings are never uploaded. `src/assets/js/ai-runtime.js` loads the runtime in a worker, downloads a model's parts from this site, checks its SHA-256 and keeps it in Cache Storage. Recent Chrome and Edge use the graphics card (WebGPU); everything else uses WebAssembly. Tools with `"isolate": true` in `meta.json` get cross-origin isolation headers, which let the runtime use every processor core.

Models are prepared once with `python3 scripts/models/prepare.py` and committed (about 160 MB). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for their sources and licenses.

## PDF and Word

All of it runs in the visitor's browser. Shared code is in `src/assets/js/`: `pdf-core.js` (page ranges, names, sizes), `pdf-engine.js` (pdf.js: opening, passwords, drawing pages), `page-grid.js` (thumbnails), `pdf-viewer.js` (preview), `doc-batch.js` (the file list of the two Word converters) and `ooxml.js` (reads the ZIP and XML inside a `.docx`).

- **Word to PDF** (`src/tools/word-to-pdf/`): `docx-read.js` works out every style, list number, table and field; `layout.js` breaks lines and pages; `pdf-write.js` writes real text with embedded fonts, links and bookmarks. The fonts in `src/assets/fonts/documents-1/` have the same letter widths as Calibri, Cambria, Arial, Times New Roman and Courier New, so lines break where they do in Word. `ttf-subset.js` cuts each font down to the letters used, because pdf-lib's own subsetting loses letters in Carlito.
- **PDF to Word** (`src/tools/pdf-to-word/`): `extract.js` reads text, lines, boxes and pictures with their positions; `analyze.js` finds paragraphs, headings, lists, tables, columns, headers and footers; `docx-write.js` writes the Word file. Scans have no text to find and stay pictures: there's no OCR yet.
- **Not converted:** charts, SmartArt, WordArt and EMF/WMF pictures in Word files (people are told when that happens), and `.doc` files. Equations become one line of text. Arabic, Hebrew, Indic scripts, Chinese, Japanese, Korean and emoji are drawn as pictures in the PDF, because the fonts would be too large to ship.

To check a change to either converter, run the tests, then compare a few real documents side by side with LibreOffice (`soffice --headless --convert-to pdf file.docx`).

## The pipeline

Hosting is one Cloudflare Pages project, `pegboard`. Cloudflare gave it the address `pegboard-bhk.pages.dev`. Dev and staging are its preview branches (`dev.pegboard-bhk.pages.dev`, `staging.pegboard-bhk.pages.dev`); production is its `main` branch, served at `pegboard.page`.

```
feature/* ──PR──▶ develop ──▶ CI ──▶ dev
                     └──PR──▶ main ──▶ CI ──▶ staging ──approve──▶ production
```

- `ci.yml` — build, page/link checks and unit tests on every pull request
- `deploy.yml` — on push to `develop` or `main`, runs CI then deploys; production waits for approval if the `production` environment has required reviewers
- `deploy-env.yml` — reusable: build for one environment, `wrangler pages deploy` to Cloudflare Pages, smoke test
- `redeploy.yml` — manual deploy of any branch or tag to any environment (also how you roll back)

## Security headers

Every response carries a strict Content-Security-Policy (no third-party scripts, styles or fonts, apart from Cloudflare’s page counter), `nosniff`, a referrer policy and a permissions policy, generated into `dist/_headers` by the build. Libraries are vendored in `src/assets/vendor/` — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
