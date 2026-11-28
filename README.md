# Pegboard

Small web tools that do one job well: 27 of them, live at https://tools.nexwavesolutions.net. Every tool runs in the browser — nothing typed or opened on the site is uploaded.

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
| Background remover *(draft)* | Images and PDF | `/tools/background-remover/` |
| HEIC to JPG | Images and PDF | `/tools/heic-to-jpg/` |
| JSON formatter | Web & developer | `/tools/json-formatter/` |
| Merge PDF | Images and PDF | `/tools/merge-pdf/` |
| Image resizer | Images and PDF | `/tools/image-resizer/` |
| Days between dates | Calculators | `/tools/days-between-dates/` |
| Audio to text *(draft)* | Text | `/tools/audio-to-text/` |
| Image compressor | Images and PDF | `/tools/image-compressor/` |
| Base64 encoder and decoder | Web & developer | `/tools/base64-encoder-decoder/` |
| Image converter | Images and PDF | `/tools/image-converter/` |
| Case converter | Text | `/tools/case-converter/` |
| URL encoder and decoder | Web & developer | `/tools/url-encoder-decoder/` |
| Passport photo maker | Images and PDF | `/tools/passport-photo-maker/` |
| iFrame embed code generator | Web & developer | `/tools/iframe-generator/` |

**New here?** Follow [docs/SETUP-GUIDE.md](docs/SETUP-GUIDE.md) to put this on GitHub, connect the pipeline and go live. Ideas for what to build next are in [docs/TOOL-IDEAS.md](docs/TOOL-IDEAS.md).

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
site.config.mjs          site name, URLs per environment, categories
src/layout.html          shared header and footer
src/pages/               home, about, 404
src/tools/<slug>/
  meta.json              name, SEO title and description, FAQ, related tools, draft flag
  body.html              the tool's form and output
  logic.js               pure functions (unit tested)
  tool.js                wires logic.js to the page
  icon.svg
src/assets/              css, shared js, fonts, vendored libraries
src/assets/models/       on-device AI models, split into parts (made by scripts/models/prepare.py)
scripts/build.mjs        builds dist/ for an environment (SITE_ENV=dev|staging|production)
scripts/check.mjs        fails the build on missing titles, broken links, oversized pages
scripts/smoke.mjs        after deploy: checks every live page serves this exact commit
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

## On-device AI

The background remover and audio to text run AI models in the visitor's browser with ONNX Runtime Web, so photos and recordings are never uploaded. `src/assets/js/ai-runtime.js` loads the runtime in a worker, downloads a model's parts from this site, checks its SHA-256 and keeps it in Cache Storage. Recent Chrome and Edge use the graphics card (WebGPU); everything else uses WebAssembly. Tools with `"isolate": true` in `meta.json` get cross-origin isolation headers, which let the runtime use every processor core.

Models are prepared once with `python3 scripts/models/prepare.py` and committed (about 160 MB). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for their sources and licenses.

## The pipeline

Hosting is one Cloudflare Pages project, `pegboard`. Dev and staging are its preview branches (`dev.pegboard.pages.dev`, `staging.pegboard.pages.dev`); production is its `main` branch (`pegboard.pages.dev`, plus your custom subdomain via a CNAME record at your DNS provider).

```
feature/* ──PR──▶ develop ──▶ CI ──▶ dev
                     └──PR──▶ main ──▶ CI ──▶ staging ──approve──▶ production
```

- `ci.yml` — build, page/link checks and unit tests on every pull request
- `deploy.yml` — on push to `develop` or `main`, runs CI then deploys; production waits for approval
- `deploy-env.yml` — reusable: build for one environment, `wrangler pages deploy` to Cloudflare Pages, smoke test
- `redeploy.yml` — manual deploy of any branch or tag to any environment (also how you roll back)

## Security headers

Every response carries a strict Content-Security-Policy (no third-party scripts, styles or fonts), `nosniff`, a referrer policy and a permissions policy, generated into `dist/_headers` by the build. Libraries are vendored in `src/assets/vendor/` — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
