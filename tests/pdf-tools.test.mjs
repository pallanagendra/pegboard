import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { formatPages, planSplit, partName, pageImageName, placeImage, readJpeg, stripJpeg } from '../src/assets/js/pdf-core.js';
import { openZip, parseXml, kid, kids, all, textOf, sniffDocument } from '../src/assets/js/ooxml.js';
import { createZip, deflateEntries } from '../src/assets/js/zip.js';
import { convertDocx, readDocx, formatNumber, fromSymbolFont, matchFont, subsetTrueType } from '../src/tools/word-to-pdf/logic.js';
import { analyze, buildLines, buildParagraphs, findPlainTables, findRuledTables, readFontName, writeDocx, colorPng, convertPdf } from '../src/tools/pdf-to-word/logic.js';

const src = (p) => new URL(`../src/${p}`, import.meta.url);
const bytesOf = async (p) => new Uint8Array(await readFile(src(p)));

// the vendored libraries are browser scripts: run them the way a page would
async function browserLib(file) {
  const module = { exports: {} };
  new Function('module', 'exports', 'self', await readFile(src(`assets/vendor/${file}`), 'utf8'))(module, module.exports, globalThis);
  return module.exports;
}
const PDFLib = await browserLib('pdf-lib-1.17.1.min.js');
const fontkitModule = await browserLib('fontkit-1.1.1.min.js');
const fontkit = fontkitModule.default || fontkitModule;
const env = {
  PDFLib, fontkit,
  loadFont: (f) => bytesOf(`assets/fonts/documents-1/${f}`),
  image: async (_, b) => (b[0] === 0xff ? { jpg: b } : b[0] === 0x89 ? { png: b } : null),
};

// ------------------------------------------------------------------ split and image tools
test('split: plans for every mode', () => {
  assert.deepEqual(planSplit('single', 3).parts, [[0], [1], [2]]);
  assert.deepEqual(planSplit('every', 5, { every: 2 }).parts, [[0, 1], [2, 3], [4]]);
  assert.deepEqual(planSplit('ranges', 8, { pages: '1-3, 5, 7-' }).parts, [[0, 1, 2], [4], [6, 7]]);
  assert.deepEqual(planSplit('pick', 8, { pages: '1-3, 5' }).parts, [[0, 1, 2, 4]]);
  assert.match(planSplit('every', 5, { every: 0 }).error, /how many pages/);
  assert.match(planSplit('pick', 5, { pages: ' ' }).error, /at least one page/);
  assert.match(planSplit('ranges', 5, { pages: '1-9' }).error, /no page 9/);
});

test('split: page lists and file names', () => {
  assert.equal(formatPages([0, 1, 2, 4]), '1-3, 5');
  assert.equal(formatPages([4, 3, 2, 7]), '5-3, 8');
  assert.equal(formatPages([]), '');
  assert.equal(partName('Report.pdf', [0, 1, 2], 12), 'Report-pages-1-3.pdf');
  assert.equal(partName('Report.pdf', [3], 12), 'Report-page-04.pdf');
  assert.ok(partName('r.pdf', Array.from({ length: 60 }, (_, i) => i * 2), 200).length < 60);
  assert.equal(pageImageName('Report.pdf', 3, 120, 'jpg'), 'Report-page-003.jpg');
  assert.equal(pageImageName('Report.pdf', 1, 1, 'png'), 'Report.png');
});

test('image to pdf: margins and page direction', () => {
  const none = placeImage(4000, 3000, 'letter', { margin: 0 });
  assert.deepEqual([none.pageWidth, none.pageHeight], [792, 612]);
  assert.ok(none.height <= 612 && Math.abs(none.width - 792) < 25);
  assert.deepEqual([placeImage(4000, 3000, 'a4', { orientation: 'portrait' }).pageWidth, placeImage(300, 400, 'a4', { orientation: 'landscape' }).pageWidth], [595.28, 841.89]);
});

test('image to pdf: JPG location and camera details are left out, the picture is untouched', async () => {
  const photo = await bytesOf('assets/samples/sample-coffee.jpg');
  const plain = readJpeg(photo);
  assert.deepEqual([plain.width, plain.height, plain.orientation], [600, 400, 1]);
  // add an EXIF block that says "turned a quarter" (orientation 6), as a phone would
  const tiff = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const tagged = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, ...photo.subarray(2)]);
  assert.equal(readJpeg(tagged).orientation, 6);
  const clean = stripJpeg(tagged);
  assert.equal(readJpeg(clean).orientation, 1);
  assert.ok(!Buffer.from(clean).includes('Exif'));
  assert.deepEqual(clean.subarray(-5000), photo.subarray(-5000));
  assert.equal(readJpeg(new Uint8Array([1, 2, 3])), null);
});

// ------------------------------------------------------------------ Office files
test('zip: what goes in comes out, compressed or not', async () => {
  const text = 'hello '.repeat(500);
  const entries = [{ name: 'a/b.xml', data: new TextEncoder().encode(text) }, { name: 'tiny.txt', data: new TextEncoder().encode('x') }];
  const packed = createZip(await deflateEntries(entries));
  assert.ok(packed.length < 1000, 'repeated text shrinks');
  for (const zip of [openZip(packed), openZip(createZip(entries))]) {
    assert.equal(await zip.text('a/b.xml'), text);
    assert.equal(await zip.text('tiny.txt'), 'x');
    assert.equal(await zip.text('missing'), null);
  }
  assert.throws(() => openZip(new Uint8Array(100)), /isn’t a Word document/);
});

test('xml: names by namespace, entities, CDATA and quoted ">"', () => {
  const root = parseXml('<?xml version="1.0"?><!-- c --><x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:p x:val="a &gt; b" note="1>0">A &amp; B &#x2022;<x:br/><![CDATA[<raw>]]></x:p></x:document>');
  assert.equal(root.name, 'w:document');
  const p = kid(root, 'w:p');
  assert.equal(p.attrs['w:val'], 'a > b');
  assert.equal(p.attrs.note, '1>0');
  assert.equal(textOf(p), 'A & B •<raw>');
  assert.equal(kids(p, 'w:br').length, 1);
});

test('word: recognises the wrong kinds of file and says what to do', async () => {
  const old = new Uint8Array(600);
  old.set([0xd0, 0xcf, 0x11, 0xe0]);
  assert.equal(sniffDocument(old), 'old');
  await assert.rejects(convertDocx(old, env), /older \.doc format/);
  const locked = old.slice();
  locked.set([...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]), 200);
  await assert.rejects(convertDocx(locked, env), /password-protected/);
  await assert.rejects(convertDocx(new TextEncoder().encode('{\\rtf1 hi}'), env), /Rich Text/);
  await assert.rejects(convertDocx(new TextEncoder().encode('hello'), env), /isn’t a Word document/);
  await assert.rejects(convertDocx(createZip([{ name: 'x.txt', data: new Uint8Array(3) }]), env), /couldn’t be read/);
});

// ------------------------------------------------------------------ Word to PDF
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function makeDocx(body, { styles = '', numbering = '', footer = '' } = {}) {
  const e = (name, s) => ({ name, data: new TextEncoder().encode(s) });
  const rels = [['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'numbering.xml'], ['rId3', 'footer', 'footer1.xml']];
  return createZip([
    e('_rels/.rels', `<Relationships xmlns="r"><Relationship Id="a" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    e('word/_rels/document.xml.rels', `<Relationships xmlns="r">${rels.map(([id, t, f]) => `<Relationship Id="${id}" Type="${REL}/${t}" Target="${f}"/>`).join('')}</Relationships>`),
    e('word/styles.xml', `<w:styles ${W}>${styles}</w:styles>`), e('word/numbering.xml', `<w:numbering ${W}>${numbering}</w:numbering>`), e('word/footer1.xml', `<w:ftr ${W}>${footer}</w:ftr>`),
    e('word/document.xml', `<w:document ${W}><w:body>${body}<w:sectPr>${footer ? '<w:footerReference w:type="default" r:id="rId3"/>' : ''}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
  ]);
}
const para = (text, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

test('word: number formats and symbol fonts', () => {
  assert.deepEqual([4, 9, 14, 1994].map((n) => formatNumber(n, 'lowerRoman')), ['iv', 'ix', 'xiv', 'mcmxciv']);
  assert.deepEqual([1, 26, 27, 53].map((n) => formatNumber(n, 'upperLetter')), ['A', 'Z', 'AA', 'AAA']);
  assert.deepEqual([1, 2, 3, 11, 22].map((n) => formatNumber(n, 'ordinal')), ['1st', '2nd', '3rd', '11th', '22nd']);
  assert.equal(fromSymbolFont('', 'Symbol'), '•');
  assert.equal(fromSymbolFont('', 'Wingdings'), '✓');
  assert.equal(fromSymbolFont('text', 'Arial'), 'text');
});

test('word: fonts with the same widths are used without a warning, others are named', () => {
  assert.deepEqual([matchFont('Calibri'), matchFont('Arial'), matchFont('Cambria')].map((m) => [m.family, m.exact]), [['carlito', true], ['sans', true], ['caladea', true]]);
  assert.equal(matchFont('Aptos').exact, false);
  assert.equal(matchFont('Consolas').family, 'mono');
  assert.equal(matchFont('Some Font', { family: 'roman' }).family, 'serif');
  assert.equal(matchFont('Arial Narrow').exact, false);
});

test('word: a trimmed font keeps its letters, accents included', async () => {
  for (const file of ['Carlito-Regular.ttf', 'LiberationSerif-Bold.ttf']) {
    const full = await env.loadFont(file);
    const font = fontkit.create(full);
    const letters = [...'Calibri éñ•'].map((c) => c.codePointAt(0));
    const small = subsetTrueType(full, letters, (c) => font.glyphForCodePoint(c).id);
    assert.ok(small.length < full.length / 4, `${file} is much smaller`);
    const cut = fontkit.create(small);
    for (const c of letters) {
      assert.equal(cut.glyphForCodePoint(c).id, font.glyphForCodePoint(c).id);
      if (c !== 32) assert.ok(cut.glyphForCodePoint(c).path.commands.length > 3, `${String.fromCodePoint(c)} has an outline in ${file}`);
    }
    assert.ok(!cut.hasGlyphForCodePoint('Z'.codePointAt(0)));
  }
});

test('word: lists count, restart and nest', async () => {
  const level = (i, fmt, text) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`;
  const numbering = `<w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%1.%2)')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="5"/></w:lvlOverride></w:num>`;
  const item = (num, lvl) => para('x', `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${num}"/></w:numPr>`);
  const doc = await readDocx(makeDocx(item(1, 0) + item(1, 0) + item(1, 1) + item(1, 1) + item(1, 0) + item(1, 1) + item(2, 0), { numbering }));
  assert.deepEqual(doc.sections[0].blocks.map((b) => b.list.label), ['1.', '2.', '2.a)', '2.b)', '3.', '3.a)', '5.']);
});

test('word: styles build on each other, and direct formatting wins', async () => {
  const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="N"><w:name w:val="Normal"/><w:rPr><w:color w:val="112233"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="H"><w:name w:val="heading 1"/><w:basedOn w:val="N"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>';
  const doc = await readDocx(makeDocx(`<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr><w:r><w:t>One</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:sz w:val="20"/></w:rPr><w:t>Two</w:t></w:r></w:p><w:p><w:r><w:t>Three</w:t></w:r></w:p>`, { styles }));
  const [a, b] = doc.sections[0].blocks;
  assert.equal(a.heading, 1);
  assert.deepEqual([a.items[0].run.size, a.items[0].run.b, a.items[0].run.color], [16, true, '#112233']);
  assert.deepEqual([a.items[1].run.size, a.items[1].run.b], [10, false]);
  assert.equal(b.items[0].run.size, 11);
});

test('word: pages break where they should', async () => {
  const pages = async (body, extra) => (await convertDocx(makeDocx(body, extra), env)).pages;
  const br = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  assert.equal(await pages(para('One')), 1);
  assert.equal(await pages(para('One') + br + para('Two')), 2);
  assert.equal(await pages(para('One') + br), 1, 'a page break at the very end adds no blank page');
  assert.equal(await pages(para('One') + para('Two', '<w:pageBreakBefore/>')), 2);
  assert.equal(await pages(para('Line').repeat(200)), 4);
  const row = (n, header) => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${para(`Row ${n}`)}</w:tc></w:tr>`;
  const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${row('head', true)}${Array.from({ length: 80 }, (_, i) => row(i)).join('')}</w:tbl>`;
  assert.equal(await pages(table), 2);
});

test('word: the sample converts to a valid PDF with bookmarks, and big documents are quick', async () => {
  const r = await convertDocx(await bytesOf('assets/samples/sample-newsletter.docx'), env);
  assert.equal(r.pages, 2);
  assert.deepEqual(r.notes, []);
  const pdf = await PDFLib.PDFDocument.load(r.bytes);
  assert.equal(pdf.getPageCount(), 2);
  assert.equal(pdf.getTitle(), 'Corner Cafe News');
  assert.ok(pdf.catalog.has(PDFLib.PDFName.of('Outlines')));
  assert.ok(r.bytes.length < 250_000);
  const started = Date.now();
  const long = await convertDocx(makeDocx(para('The same sentence again and again, to fill the page. '.repeat(12)).repeat(900)), env);
  assert.ok(long.pages > 80);
  assert.ok(Date.now() - started < 15_000);
});

test('word: people are told what could not be kept', async () => {
  const font = (name, text) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="${name}" w:hAnsi="${name}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const r = await convertDocx(makeDocx(`${font('Papyrus', 'Hello')}${font('Calibri', 'مرحبا')}<w:p><w:ins><w:r><w:t>new</w:t></w:r></w:ins><w:del><w:r><w:delText>old</w:delText></w:r></w:del></w:p>`), env);
  assert.match(r.notes.join(' '), /Papyrus became Liberation Sans/);
  assert.match(r.notes.join(' '), /Tracked changes/);
  assert.match(r.notes.join(' '), /drawn as pictures/);
});

// ------------------------------------------------------------------ PDF to Word
const FONT = { name: 'Arial', bold: false, italic: false, height: 1.15, key: 'Arial' };
const t = (s, x, y, extra = {}) => ({ s, x, y, w: s.length * 5, size: 10, font: FONT, color: '#000000', angle: 0, rtl: false, ...extra });
const blank = (texts, extra = {}) => ({ width: 612, height: 792, texts, rules: [], boxes: [], pictures: [], art: [], links: [], hidden: false, ...extra });
const textOfBlock = (b) => b.runs.map((r) => (r.tab ? '\t' : r.br ? '\n' : r.s)).join('');

test('pdf: font names as Word knows them', () => {
  assert.deepEqual(readFontName('BCDEEE+Calibri-BoldItalic'), { name: 'Calibri', bold: true, italic: true });
  assert.equal(readFontName('ArialMT').name, 'Arial');
  assert.equal(readFontName('Arial-BoldMT').bold, true);
  assert.equal(readFontName('TimesNewRomanPS-ItalicMT').name, 'Times New Roman');
  assert.equal(readFontName('ABCDEF+Carlito').name, 'Calibri');
  assert.equal(readFontName('XYZABC+CMBX12').bold, true);
  assert.equal(readFontName('CIDFont+F1', { serif: true }).name, 'Times New Roman');
  assert.equal(readFontName('OpenSans-Regular').name, 'Open Sans');
});

test('pdf: lines join into paragraphs, and split words are mended', () => {
  const full = 'x'.repeat(80); // reaches the right edge
  const lines = buildLines([t(full, 72, 100), t(`${full.slice(0, 68)} represen-`, 72, 112), t('tation ends here.', 72, 124), t('A new paragraph.', 72, 148)]);
  const ps = buildParagraphs(lines, { x0: 72, x1: 472 });
  assert.equal(ps.length, 2);
  assert.match(textOfBlock(ps[0]), /represen­tation ends here\.$/);
  assert.equal(textOfBlock(ps[1]), 'A new paragraph.');
});

test('pdf: a short line ends its paragraph', () => {
  const lines = buildLines([t('Sample Customer', 72, 100), t('12 High Street', 72, 112), t('Springfield', 72, 124)]);
  assert.equal(buildParagraphs(lines, { x0: 72, x1: 472 }).length, 3);
});

test('pdf: bullets, numbers and contents lines', () => {
  const lines = buildLines([t('•', 72, 100, { w: 4 }), t('First point', 90, 100), t('1.', 72, 120), t('Open the file', 90, 120), t('2.', 72, 140), t('Save it', 90, 140), t('Chapter one ............................... 12', 72, 160)]);
  const ps = buildParagraphs(lines, { x0: 72, x1: 300 });
  assert.deepEqual(ps.map((p) => p.list?.label || null), ['•', '1.', '2.', null]);
  assert.equal(textOfBlock(ps[0]), 'First point');
  assert.equal(textOfBlock(ps[3]), 'Chapter one\t12');
  assert.equal(ps[3].tabs.at(-1).leader, 'dot');
});

test('pdf: raised numbers stay in their line', () => {
  const [line, ...others] = buildLines([t('E = mc', 72, 100), t('2', 102, 96, { size: 6, w: 4 }), t(' and more', 108, 100)]);
  assert.equal(others.length, 0);
  assert.equal(line.segs[0].runs[1].style.va, 'superscript');
});

test('pdf: tables with and without lines', () => {
  const rows = [['Name', 'Qty'], ['Apples', '12'], ['Pears', '7'], ['Plums', '140']];
  const plain = findPlainTables(buildLines(rows.flatMap(([a, b], i) => [t(a, 72, 100 + i * 14), t(b, 300, 100 + i * 14)])));
  assert.equal(plain.tables.length, 1);
  assert.equal(plain.tables[0].cells.length, 8);
  const h = (y, x0, x1) => ({ x0, x1, y0: y, y1: y, w: 1, color: '#000000' });
  const v = (x, y0, y1) => ({ x0: x, x1: x, y0, y1, w: 1, color: '#000000' });
  // two columns, two rows, the top row merged
  const { tables } = findRuledTables(blank([]), [h(100, 72, 272), h(120, 72, 272), h(140, 72, 272), v(72, 100, 140), v(172, 120, 140), v(272, 100, 140)]);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].cells.map((c) => [c.r, c.c, c.cs, c.rs]), [[0, 0, 2, 1], [1, 0, 1, 1], [1, 1, 1, 1]]);
});

test('pdf: two columns are read one after the other', () => {
  const texts = [t('A title across the whole page that is quite long indeed, so it crosses', 72, 80)];
  for (let i = 0; i < 10; i++) texts.push(t(`Left column line number ${i} with words`, 72, 120 + i * 12), t(`Right column line number ${i} with words`, 330, 120 + i * 12));
  const { pages } = analyze([blank(texts)]);
  const zone = pages[0].zones.find((z) => z.cols.length === 2);
  assert.ok(zone, 'found the columns');
  assert.match(textOfBlock(zone.cols[0].blocks[0]), /^Left column line number 0/);
  assert.match(textOfBlock(zone.cols[1].blocks[0]), /^Right column line number 0/);
});

test('pdf: repeated page ends become a footer with a live page number', async () => {
  const page = (n) => blank([t(`Heading ${n}`, 72, 100, { size: 18 }), ...Array.from({ length: 20 }, (_, i) => t(`Body text ${'word '.repeat(12)}${i}${n}`, 72, 140 + i * 14)), t(`Annual report, page ${n} of 3`, 250, 760)]);
  const doc = analyze([page(1), page(2), page(3)]);
  assert.equal(doc.running.footer.lines.length, 1);
  assert.ok(doc.pages.every((p) => !JSON.stringify(p.zones).includes('Annual report')));
  const zip = openZip(await writeDocx(doc));
  const footer = await zip.text('word/footer1.xml');
  assert.match(footer, / PAGE /);
  assert.match(footer, / NUMPAGES /);
  const body = parseXml(await zip.text('word/document.xml'));
  assert.equal(all(body, 'w:pStyle').filter((s) => s.attrs['w:val'] === 'Heading1').length, 3);
});

test('pdf: scans are kept as pictures, and the one-pixel color PNG is valid', async () => {
  const scan = blank([], { pictures: [{ x: 0, y: 0, w: 612, h: 792, objId: 'img' }] });
  const doc = analyze([scan]);
  assert.ok(doc.pages[0].scan);
  const pdf = await PDFLib.PDFDocument.create();
  const img = await pdf.embedPng(colorPng('#1F4FD1'));
  assert.deepEqual([img.width, img.height], [1, 1]);
});

const modern = Number(process.versions.node.split('.')[0]) >= 22; // what pdf.js needs outside a browser
test('pdf: the sample PDF becomes a Word file that converts back', { skip: !modern }, async () => {
  const lib = await import(src('assets/vendor/pdfjs-6.5.438/pdf.min.mjs').href);
  lib.GlobalWorkerOptions.workerSrc = src('assets/vendor/pdfjs-6.5.438/pdf.worker.min.mjs').href;
  const task = lib.getDocument({ data: await bytesOf('assets/samples/sample-newsletter.pdf'), fontExtraProperties: true, verbosity: 0 });
  const pdf = await task.promise;
  const photo = await bytesOf('assets/samples/sample-coffee.jpg');
  const r = await convertPdf(pdf, { lib, picture: async () => ({ bytes: photo, ext: 'jpg' }) });
  await task.destroy();
  assert.deepEqual([r.stats.pages, r.stats.tables, r.stats.pictures, r.stats.scans], [2, 1, 1, 0]);
  const doc = await readDocx(r.bytes);
  const blocks = doc.sections.flatMap((s) => s.blocks);
  const text = (b) => (b.type === 'p' ? b.items.map((i) => i.s || '').join('') : '');
  assert.ok(blocks.some((b) => b.heading === 1 && text(b) === 'Corner Cafe News'));
  assert.deepEqual(blocks.filter((b) => b.list?.bullet).length, 3);
  assert.deepEqual(blocks.filter((b) => b.list && !b.list.bullet).map((b) => b.list.label), ['1.', '2.', '3.', '4.']);
  const table = blocks.find((b) => b.type === 'tbl');
  assert.deepEqual(table.rows.map((row) => row.cells.map((c) => text(c.blocks[0]))[0]), ['Day', 'Monday to Friday', 'Saturday', 'Sunday']);
  assert.equal(table.rows[0].cells[0].shd, '#FFC83D');
  const back = await convertDocx(r.bytes, env);
  assert.equal(back.pages, 2);
});
