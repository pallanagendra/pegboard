// Site-wide settings. Change the name/tagline here and every page updates on the next build.
export default {
  name: 'Pegboard',
  tagline: 'Small web tools that do one job well.',
  description:
    'Free browser tools: PDF to Word, Word to PDF, merge and split PDF, JPG to PDF, HEIC to JPG, QR codes, calculators and more. Nothing is uploaded.',

  // Public URL per environment, used for canonical links and the sitemap.
  // Leave these empty: set the SITE_URL variable on each GitHub Environment instead
  // (Settings → Environments → <env> → Variables), so changing it needs no code change.
  urls: {
    production: '',
    staging: '',
    dev: '',
    local: 'http://localhost:8080',
  },

  // Shown in the footer.
  owner: 'Pegboard',

  // IndexNow: tells Bing and the other engines that share it about new and changed pages after each
  // production release (scripts/indexnow.mjs). The key isn't a secret: the site serves it as /<key>.txt.
  indexNowKey: '32380f3ce0bd358bb44a58b4ea626839',

  // Who makes the site. The name is shown on the About page, in the footer and in the structured data.
  // With an email address there's also a /custom-tools/ page for companies that want a tool of their own, and
  // a line pointing to it on tool pages. `url` links the name to the company's website: it's empty until the
  // contact page there works.
  maker: { name: 'NexWave Solutions', url: '', email: 'support@nexwavesolutions.net' },
  // Categories without that line, because few people use them for work. A tool can opt out too: "hire": false.
  noHireLine: ['everyday'],
  // Where the code is. Not shown anywhere while it's empty.
  codeUrl: '',

  // Tool categories, in display order (most searched first). Each tool's meta.json picks one of these keys.
  categories: {
    everyday: 'Everyday',
    calculators: 'Calculators',
    generators: 'Generators',
    text: 'Text',
    pdf: 'PDF',
    images: 'Images',
    web: 'Web & developer',
  },

  // One page per category: its address, what search results show, and its heading.
  // The text below the tools is in src/categories/<key>.html.
  categoryPages: {
    everyday: {
      slug: 'everyday-tools',
      name: 'Everyday tools',
      title: 'Free Everyday Tools: Coin Flip, Dice, Stopwatch, Spin the Wheel',
      description: 'Flip a coin, roll dice, pick a random number or name, time something or test your typing. Free, no app and no sign-up.',
      lede: 'Quick answers and fair draws: a coin, dice, a wheel, random numbers, a timer and a typing test.',
    },
    calculators: {
      slug: 'calculators',
      name: 'Calculators',
      title: 'Free Online Calculators: Percentage, Loan, Age, Time, Dates',
      description: 'Percentage, loan, age, time and date calculators that show how the answer was worked out. Free, instant, and nothing you type is sent anywhere.',
      lede: 'Percentages, loans, ages, hours and dates, with the working shown.',
    },
    generators: {
      slug: 'generators',
      name: 'Generators',
      title: 'Free QR Code, Barcode and Password Generators, No Sign-up',
      description: 'Make QR codes that never expire, retail and warehouse barcodes, and strong passwords. Made on your device, free to use, no account.',
      lede: 'QR codes, barcodes and passwords, made on your own device.',
    },
    text: {
      slug: 'text-tools',
      name: 'Text tools',
      title: 'Free Text Tools: Word Counter, Case Converter, Audio to Text',
      description: 'Count words and characters, change the case of text, and turn recordings into text. Free, and your writing and recordings stay on your device.',
      lede: 'Count it, change its case, or turn a recording into it.',
    },
    pdf: {
      slug: 'pdf-tools',
      name: 'PDF tools',
      title: 'Free PDF Tools with No Upload: Convert, Merge and Split',
      description: 'Convert PDF to Word and Word to PDF, merge and split PDFs, and turn pictures into PDFs and back. Free, with files that never leave your device.',
      lede: 'Convert, merge and split PDFs in your browser. The files never leave your device.',
    },
    images: {
      slug: 'image-tools',
      name: 'Image tools',
      title: 'Free Image Tools with No Upload: Convert, Resize, Compress',
      description: 'Convert HEIC, PNG and WebP, resize and compress photos, remove a background or size a passport photo. Free, and your pictures are never uploaded.',
      lede: 'Convert, resize, compress and crop photos without uploading them.',
    },
    web: {
      slug: 'developer-tools',
      name: 'Web and developer tools',
      title: 'Free Developer Tools: JSON, Base64, URL Decoder, Colors',
      description: 'Format and validate JSON, decode URLs and Base64, pick colors and check contrast, and write iframe embed code. Nothing you paste is sent anywhere.',
      lede: 'JSON, Base64, URLs, colors and embed code, without pasting private data into someone’s server.',
    },
  },
};
