# Tool ideas and growth roadmap

Every tool here runs entirely in the browser. That keeps hosting free and keeps the promise that nothing is uploaded — a real selling point for files, passwords and private text, where many of the big sites send your data to their servers.

Effort: **S** = an evening, **M** = a weekend.

## Build status (December 2026)

34 tools on pegboard.page, the main address since November 2026 (tools.nexwavesolutions.net still serves the same site). Since release 0.3.0 the home page lists them by US monthly searches (most searched first), and the categories are ordered by their combined demand: Everyday, Calculators, Generators, Text, PDF, Images, Web & developer (PDF and Images were one category until 0.9.0). To place a new tool, set `order` in its `meta.json` between its neighbours by demand (the numbers go up in tens).

| Release | Tools |
|---|---|
| 0.1.0 | Word counter, QR code generator, barcode generator, iFrame embed code generator, URL encoder and decoder |
| 0.2.0 | Image resizer, compressor and converter; percentage, loan, age and time calculators, days between dates; flip a coin, random numbers, dice, stopwatch and timer, spin the wheel, typing test; password generator, case converter, JSON formatter, Base64, color picker |
| 0.3.0 | HEIC to JPG (and HEIC support in every image tool), Merge PDF (photos become pages too) |
| 0.4.0 | Passport photo maker (US, India, UK, Australia, Schengen visa); an all-tools menu on every page with search and recently used tools |
| 0.5.0 | Background remover, audio and video to text (both run AI on the visitor's device) |
| 0.6.0 | Passport photo maker: 4-copy 4 × 6 sheet, optional touch-ups (off by default, flagged when used); disclaimers on the tool, in the footer and on the About page |
| 0.6.1 | Passport photo maker: print sheets for India too (3.5 × 4.5 cm), so every document has both sheets |
| 0.6.2 | Cloudflare Web Analytics allowed by the Content-Security-Policy (it was blocked); About page says what it counts |
| 0.7.0 | Usage counts per tool (opened, used, downloaded, copied, with the option picked) and error reports, stored as daily totals in Cloudflare D1; private `/stats/` page; About page says exactly what's sent |
| 0.8.0 | Image to PDF, PDF to Word, Word to PDF, PDF to image, Split PDF |
| 0.9.0 | Getting found: seven category pages, nine focused pages, facts on every tool, share pictures, IndexNow, real sitemap dates. See [VISIBILITY.md](VISIBILITY.md) |
| 0.9.1 | Made by NexWave Solutions: `/custom-tools/` page for companies, a line pointing to it on work-related tools, and a contact address |

Still to build: margin calculator, salary to hourly, meta description checker, and the PDF follow-ups below.

## PDF tools (December 2026)

With Merge PDF that makes six, all running on the visitor's device. The two Word converters took the most work; how they work and what they can't do is in the README under *PDF and Word*.

**Demand.** US numbers for these five keywords couldn't be found when they were built. For **India**, Semrush shows these monthly searches in November 2026: jpg to pdf 7,480,000, word to pdf 3,350,000, image to pdf 2,240,000. Ahrefs shows pdf to word at 4,000,000. The order on the home page follows that ranking, next to HEIC to JPG. Look up the US numbers in Google Keyword Planner and adjust `order` if they differ. Very large sites hold these keywords, so aim for specific searches first: "pdf to word no upload", "split pdf into single pages", "heic to pdf", "pdf to png 300 dpi".

Next, in this order:

1. **Compress PDF** (M): 2,240,000 searches a month in India (Semrush). Shrinks the pictures inside a PDF; reuses the code that's here.
2. **Focused pages** (S): HEIC to PDF and PDF to PNG are done (0.9.0). Let Search Console show which to add next.
3. **Rotate and reorder PDF pages** (S): the page grid from Split PDF plus drag and drop.
4. **OCR for scans** (M to L): Tesseract in the browser, so PDF to Word can handle scanned pages.

## On-device AI tools (planned November 2026)

AI that runs in the visitor's browser keeps the "nothing is uploaded" promise and costs nothing to host. The runtime and models are served from this site (`src/assets/js/ai-runtime.js`, `src/assets/models/`), so the strict Content-Security-Policy stays as it is.

Live since 0.5.0:

- **Background remover** — IS-Net (45 MB). WebGPU in recent Chrome and Edge, WebAssembly elsewhere (roughly 5 to 20 seconds a photo on the processor).
- **Audio and video to text** — Whisper tiny (40 MB) or base (75 MB), 99 languages, TXT, SRT and VTT. Runs on the processor.

Later, in this order:

1. **AI text cleaner** (S) — paste AI chat answers into Word or Google Docs cleanly: Markdown to rich text, hidden characters removed, dashes and quotes tidied. Reuses the word counter and case converter.
2. **Redact before you paste into AI** (S–M) — mask emails, phone numbers and names before pasting text into a chatbot. Pattern matching first, a small name-finding model later.
3. **Token counter and AI cost calculator** (S) — best as an extra bar on the word counter; keep the prices in one file with a "checked on" date.
4. **"Was this made with AI?" Content Credentials checker** (S–M) — reads C2PA provenance with the `c2pa-web` library. Say plainly that a missing record proves nothing.

Don't build: AI-text detectors (unreliable) or AI-watermark removers.

## Search demand (researched November 2026)

Monthly searches in the **US** from Google Ads data (via seodata.dev, mid-2026), unless marked *Ahrefs*. Worldwide demand is several times higher.

**How to read these numbers.** A big number shows what people want, not the traffic you'll get. The broad terms are held by large, established sites. A new site wins first on specific variations — "compress jpeg to 100kb", "resize image to 1080x1080", "percentage increase calculator", "age in months" — so build the main tool first, then add focused pages for the variations people search. Google Ads "competition" is about advertisers, not ranking difficulty; *KD* (Ahrefs keyword difficulty, 0–100) is shown where known.

### Tools you already have

| Keyword | Searches/month |
|---|---|
| word counter | 1,220,000 |
| qr code generator | 776,000 *(Ahrefs, KD 90)* |
| barcode generator | 301,000 |
| url decoder | 27,100 |
| iframe generator | 1,600 |

### Images and PDF

The strongest fit for Pegboard: high demand, and "your files never leave your device" sets it apart.

| Tool | Searches/month | Effort | Notes |
|---|---|---|---|
| HEIC to JPG | 222,000 *(Ahrefs, KD 31)* | M | iPhone photos. Needs a HEIC decoder library (about 1 MB). |
| Merge PDF | 135,000 | M | `pdf-lib` in the browser. Later: split, reorder, rotate pages. |
| Image resizer | 110,000 | S | Canvas. Presets for Instagram, passport photos, email. |
| Image compressor | 60,500 (+ "compress image" 22,200) | S | Canvas `toBlob` quality slider, target size, batch. |
| PNG to JPG (and JPG/WebP/PNG either way) | 60,500 | S | Same engine as the resizer; one page per conversion pair. |
| Passport photo maker | about 5,400 each for "passport photo maker", "tool", "generator" and "creator" *(third-party estimate, unverified)* | M | Crop and resize only: the State Department rejects edited or AI-altered photos, so no background removal. Formats: US passport, US visa/DV lottery, India, UK (printed), Australia, Schengen visa. Canada is left out because it only accepts photos from a commercial photographer. Check a country's official rules before adding it; later, one focused page per country. |

### Calculators *(new category)*

Very high demand, simple code, one shared layout. The business calculators suit NexWave's consulting audience.

| Tool | Searches/month | Effort |
|---|---|---|
| Percentage calculator | 673,000 | S |
| Loan calculator | 616,000 *(Ahrefs)* | S |
| Age calculator | 550,000 | S |
| Time calculator (add hours and minutes) | 335,000 *(Ahrefs)* | S |
| Days between dates | 110,000 | S |
| Margin calculator | 55,000 *(Ahrefs)* | S |
| Salary to hourly | 42,000 *(Ahrefs)* | S |

### Everyday and random *(new category)*

Enormous demand and repeat visitors. For several of these Google shows its own widget at the top of the results, so fewer clicks reach websites — but they still send real traffic (calculator.net gets about 307,000 US visits a month from "dice roller", per Ahrefs).

| Tool | Searches/month | Effort |
|---|---|---|
| Flip a coin | 1,830,000 | S |
| Random number generator | 1,500,000 | S |
| Stopwatch (and countdown timer) | 1,220,000 | S |
| Spin the wheel / random name picker | 823,000 | M |
| Typing test | 550,000 | M |
| Dice roller | 392,000 *(Ahrefs)* | S |

### Text and developer

| Tool | Searches/month | Effort | Notes |
|---|---|---|---|
| Password generator | 300,000 *(Ahrefs, KD 82)* | S | Hard to rank for the broad term; "generated on your device" is the trust story. |
| Color picker (and HEX/RGB converter) | 246,000 | S | Add the contrast checker (7,000, *Ahrefs*) on the same page. |
| JSON formatter and validator | 135,000 | S | Advertisers pay about $11 a click for this keyword, a sign of a valuable audience. |
| Base64 encode/decode | 74,000 | S | Sibling of the URL decoder. |
| Case converter | 27,100 | S | Pairs with the word counter. |
| Meta description generator/checker | 1,600 *(Ahrefs, KD 12)* | S | Small but easy; builds on the word counter's limit bars. |

## Recommended build order

1. **Files: image resizer, image compressor, image converter.** One shared engine, the biggest demand that matches the privacy promise. Then HEIC to JPG and Merge PDF.
2. **Calculators: percentage, age, days between dates, time, margin, salary to hourly.** Quick to build, one layout, huge demand.
3. **Text and developer: password generator, JSON formatter, Base64, case converter, color picker.** Quick wins that reuse existing layouts.
4. **Everyday: coin flip, random number and dice, stopwatch and timer, spin the wheel, typing test.** Fun and sticky, but Google's own widgets compete for the clicks.

Ship them in small batches and give each a few weeks in Search Console before judging it.

## Upgrades to the tools you have

Often worth more than a new tool, because the page already ranks.

- **QR codes:** logo in the middle (automatically switch to error correction H), batch from a CSV into a ZIP, printable Wi-Fi card for guests, focused pages for Wi-Fi, vCard and menu QR codes.
- **Barcodes:** batch from a list, printable label sheets, a focused "EAN-13 check digit calculator" page.
- **Word counter:** readability score, the case converter as a toolbar, "find long sentences".
- **iFrame generator:** presets for Google Maps, Google Forms and Calendly; focused pages for YouTube and Vimeo embeds.
- **URL decoder:** edit query parameters and rebuild the URL; strip tracking parameters in one click; a focused "UTM decoder" page.

## Income (December 2026)

In this order:

1. **Client work for NexWave Solutions** (0.9.1): the `/custom-tools/` page. Emails from it have the subject "Custom tool (from Pegboard)", so count those.
2. **Bulk label maker** (M): a spreadsheet in, sheets of barcodes or QR codes out. Launch it free, and charge for large batches if `/stats/` shows people using it. BulkBarcode charges $13 to $28 a month for this. The paid part needs a private repository.
3. **Affiliate links where they fit,** such as a password manager on the password generator, clearly labelled.
4. **Ads last.** EthicalAds needs 50,000 pageviews a month and pays about $2.50 per 1,000. Google ads would need a consent banner in Europe, put ads near download buttons, and Cloudflare may block AI assistants on pages that carry ads.

The passport photo tool stays free: charging would mean refunds when a photo is refused.

## Growth playbook

Google says its AI Overviews and AI Mode use the same ranking systems as normal results, so the same work covers both Google and AI assistants. The step-by-step version, with the facts and listing text to use, is in [VISIBILITY.md](VISIBILITY.md).

1. **Search Console and Bing Webmaster Tools.** Verify `pegboard.page` as a Domain property, submit the sitemap, request indexing for each new page. In Bing Webmaster Tools, use *Import from Google Search Console*. Bing's index feeds Microsoft Copilot and other AI search tools.
2. **Genuine mentions.** Show HN, Product Hunt, AlternativeTo, relevant Reddit communities (follow their rules), a "how I built this" post on dev.to, and a short post per tool on the NexWave WordPress blog. Avoid paid or fake mentions.
3. **Focused pages for specific searches** (nine since 0.9.0), each with real explanation — a few good ones beat many thin ones.
4. **Share images** (`og:image`, 1200×630) so links look good in chats and social posts, and **IndexNow** pings so Bing and others pick up new pages within minutes (both done in 0.9.0).
5. **Measure without cookies** (done in 0.6.2). Cloudflare Web Analytics is on; the policy allows `https://static.cloudflareinsights.com` to `script-src` and `https://cloudflareinsights.com` to `connect-src` in the Content-Security-Policy in `scripts/build.mjs`. Since 0.7.0 the site also counts what people do in each tool and logs errors (see the README's *Usage counts and errors*); use `/stats/` to see which tools get used, not just visited, before deciding what to build next.
6. **Make it installable** (web app manifest + service worker) so the tools work offline and live on a phone's home screen.
7. **Ship something every week or two.** Each tool is a new page that can rank and a reason to come back.

Skip: `llms.txt` (Google says Search ignores it, and most such files are never read) and FAQ rich results (Google removed them for all sites in 2026; FAQ sections still help readers).

## Adding a tool (checklist)

1. `npm run new-tool -- "Tool name" category` — creates the folder as a **draft**.
2. Put pure logic in `logic.js` and test it in `tests/` (look at `tests/tools.test.mjs`).
3. Write `meta.json` like a search result: `title` around 60 characters with the main keyword first, `description` under 155, three or four real FAQ questions.
4. Add `related` links both ways, to and from existing tools, a line about it in `src/categories/`, and its share picture (`npm run share-images`).
5. Open a PR to `develop`, check it on dev and on a phone, then remove `"status": "draft"` and release.

Sources: [seodata.dev keyword data](https://www.seodata.dev/), [Ahrefs: The free tools SEO strategy](https://ahrefs.com/blog/the-free-tools-seo-strategy/), [Ahrefs Top: calculator.net](https://ahrefstop.com/websites/calculator.net), [Google: Optimizing for generative AI features](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).
