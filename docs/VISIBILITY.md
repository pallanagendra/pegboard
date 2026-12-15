# Getting found: search and AI assistants

Written 15 December 2026. Part 1 is what the site does by itself since release 0.9.0. Part 2 is what only you can do, most useful first.

## Where things stood on 15 December 2026

- **Google** listed 29 pages: the home page, About and 27 of the 34 tools. The five PDF tools had gone live that day; Background remover and Audio to text weren't listed yet. Being listed isn't the problem. Ranking above bigger, older sites is.
- **Bing** wasn't checked, because it asked for a human check. Nothing told Bing about new pages before 0.9.0.
- **Mentions:** two web searches found no other site that links to or writes about Pegboard. This is the biggest gap.

## Part 1: what the site does now

| What | Why it helps |
|---|---|
| A page for each type of tool: `/pdf-tools/`, `/image-tools/`, `/calculators/`, `/generators/`, `/text-tools/`, `/developer-tools/`, `/everyday-tools/` | Answers "which tool do I need?" and gives broad searches such as "free pdf tools" a page to land on |
| Nine focused pages: HEIC to PDF, PDF to PNG, WebP to PNG, compress to 100 KB, Wi-Fi QR code, and photos for a US passport, US visa, India passport and Schengen visa | A new site wins specific searches first. Each has its own settings and explanation |
| "At a glance" on every tool page: what it opens and saves, limits, price, privacy, date | Assistants quote short, plain facts. These were missing |
| "Check it yourself" on the About page | Backs up "nothing is uploaded" with a test anyone can do |
| A picture for every shared link, and proper icons | Links look good in chats, on social media and in results |
| IndexNow after every production release | Bing and its partners hear about new and changed pages within minutes |
| Real dates in the sitemap (they used to say "today" for every page on every release) | Search engines ignore dates that are always new |
| Breadcrumbs and publisher details in the structured data | Helps search engines understand the site |
| A check after each release that AI search crawlers aren't blocked | Cloudflare can turn them away without you noticing |

## Part 2: what only you can do

### 1. Google Search Console (15 minutes, once)

1. Go to [Search Console](https://search.google.com/search-console), add `pegboard.page` as a **Domain** property, and let Cloudflare add the verification record.
2. **Sitemaps** → add `https://pegboard.page/sitemap.xml`.
3. **Settings → Search generative AI**: it should say *Include my site's links and content*. That's the default, and it's needed for AI Overviews and AI Mode.
4. **URL inspection** → paste an address → **Request indexing**. There's a daily limit, so start with `/pdf-tools/`, `/image-tools/`, the five PDF tools and the focused pages.

### 2. Bing Webmaster Tools (5 minutes, once)

[Bing Webmaster Tools](https://www.bing.com/webmasters) → **Import from Google Search Console**. Its **AI Performance** report shows which of your pages Copilot cites, and for which questions.

### 3. Cloudflare: let AI search in (2 minutes, once)

**Security → Settings**, filter by **Bot traffic**, open **AI Crawler and Agent access policies**. Set **Search** and **Agents** to *Allow (do not block)*. That lets ChatGPT, Claude and Perplexity read and link to the site. New domains start on Allow, so you're probably confirming, not changing.

**Training** is your choice. Blocking it keeps your pages out of model training, but Cloudflare counts crawlers that do both search and training as training, so a block can also cost you search visibility.

### 4. Get mentioned (the biggest lever, and it takes weeks)

When people ask an assistant to recommend something, it mostly repeats what other sites say. In one [study of AI answers](https://paradigmmedianetworks.com/ai-search-citation-study-2026/), 48% of answers to "recommend me…" questions cited a "best of" list, and only about 3% of citations were a brand's own home page. (It's by a marketing agency, and mostly uses 2025 data, so treat it as a rough guide.)

| Where | What to do |
|---|---|
| **GitHub** | On the repository page, click the cog next to **About**: add a description, `https://pegboard.page`, and topics such as `pdf-converter`, `privacy`, `browser-tools`, `heic` |
| **AlternativeTo** | Add Pegboard, and list it as an alternative to Smallpdf, iLovePDF and CloudConvert |
| **Product Hunt** | One launch. Lead with PDF to Word, since most converters upload the file |
| **Show HN (Hacker News)** | Post once, in your own words. Its rules ban AI-written posts and comments, so use the facts below, not a draft |
| **Reddit** | Answer real questions, for example about opening HEIC photos on Windows, and say it's your site. Read each community's rules on self-promotion first |
| **NexWave blog, dev.to** | "How I made PDF to Word work without a server." Technical write-ups get linked for years |
| **"Best PDF tools without upload" articles** | Email the author with one line on what's different. Many are written by rival tools, so look for independent ones |

Don't buy links, reviews or mentions. Google says seeking fake mentions doesn't help, and its spam systems block them.

**Facts you can use anywhere (all true on 15 December 2026)**

- 34 free tools, with no account and no ads.
- Files are processed in the browser. Convert a file, switch off your Wi-Fi, convert it again: it still works.
- PDF to Word rebuilds headings, lists, tables and columns as an editable document.
- Word to PDF uses fonts with the same letter widths as Calibri, Cambria, Arial, Times New Roman and Courier New, so lines break where they do in Word.
- Background removal and transcription run AI models on the visitor's own device.
- Built without a framework. The only third-party script is Cloudflare's page counter.

**Listing text for AlternativeTo or Product Hunt**

> Pegboard is a set of 34 free web tools that work inside your browser. Convert PDF to Word and back, merge and split PDFs, turn iPhone HEIC photos into JPG, compress images to an exact size, make QR codes that never expire, and more. Your files aren't uploaded: the page does the work on your own device. No account and no ads.

### 5. Check once a month (15 minutes)

1. **Search Console → Performance:** sort by impressions. Searches where you rank 8th to 20th are the pages to improve next.
2. **Search Console's generative AI report** and **Bing's AI Performance:** which pages get cited.
3. **`/stats/`:** which tools people actually use.
4. **Ask the assistants.** Put the same five questions to ChatGPT, Gemini, Claude, Perplexity and Copilot, and write down whether Pegboard comes up and who does:
   - What's a free PDF to Word converter that doesn't upload my file?
   - How do I turn iPhone HEIC photos into one PDF?
   - How do I get a photo under 100 KB for an online form?
   - How do I crop a photo to 630 × 810 for Passport Seva?
   - How do I make a Wi-Fi QR code that doesn't expire?

Expect slow progress. A site this new usually needs months before broad searches move. Specific ones come first.

## What not to do

- **Hundreds of near-identical pages** ("compress to 90 KB", "to 91 KB"). Google treats those as spam. Add a focused page only when it does something different, and write its explanation from scratch.
- **`llms.txt`.** Google says Search doesn't use it.
- **Writing "for AI".** Google says it isn't needed. Plain pages with facts in them work for both.

## Good pages to add next

Let Search Console choose: add a page when people already find you for something you only half answer. Likely ones are a contact-card (vCard) QR code, a UK passport photo, and Compress PDF, which is a new tool.

---

Sources: [Google: optimizing for generative AI features](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) (updated 2 December 2026), [Google: Search generative AI control](https://support.google.com/webmasters/answer/16908024?hl=en), [Google: spam policies](https://developers.google.com/search/docs/essentials/spam-policies), [OpenAI crawlers](https://developers.openai.com/api/docs/bots), [Anthropic crawlers](https://support.claude.com/en/articles/8896518), [Perplexity crawlers](https://docs.perplexity.ai/docs/resources/perplexity-crawlers.md), [Cloudflare: AI Crawler and Agent access policies](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/), [IndexNow](https://www.indexnow.org/documentation), [Microsoft: GEO in 2026](https://about.ads.microsoft.com/en/blog/post/december-2026/geo-in-2026-whats-changed-what-still-works), [Hacker News guidelines](https://news.ycombinator.com/newsguidelines.html).
