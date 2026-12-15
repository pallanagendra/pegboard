// Word to PDF from start to finish: read the .docx, fetch the fonts it needs, lay it out, write the PDF.
// `env` supplies what differs between the browser and the tests (fonts, picture decoding).
import { sniffDocument } from '../../assets/js/ooxml.js';
import { readDocx } from './docx-read.js';
import { createFontBook } from './fonts.js';
import { collectText, layoutAll } from './layout.js';
import { writePdf } from './pdf-write.js';

/** A problem with the file itself, to show as it is. */
export class DocumentError extends Error {}

const WRONG_KIND = {
  old: 'This is the older .doc format. Open it in Word or Google Docs, save it as .docx, then convert that copy.',
  locked: 'This document is password-protected. Remove the password in Word (File, Info, Protect Document), save it, then try again.',
  rtf: 'This is a Rich Text (.rtf) file. Open it in Word, save it as .docx, then convert that copy.',
  other: 'This isn’t a Word document (.docx).',
};

/** Returns { bytes, pages, notes } where notes are things worth checking in the result. */
export async function convertDocx(bytes, env, { title = '' } = {}) {
  const kind = sniffDocument(bytes);
  if (kind !== 'docx') throw new DocumentError(WRONG_KIND[kind]);
  let doc;
  try {
    doc = await readDocx(bytes);
  } catch (err) {
    throw Object.assign(new DocumentError('This file couldn’t be read as a Word document. It may be damaged.'), { cause: err });
  }
  const fonts = createFontBook(env, doc.fonts, doc.media);
  await fonts.prepare([{ font: 'Arial', b: false, i: false, text: 'Chart or diagram (not converted)' }, ...collectText(doc)]);
  await env.tick?.(0, 0);
  const result = layoutAll(doc, fonts);
  const { bytes: pdf, missingImages } = await writePdf(result, fonts, env, { media: doc.media, title: doc.title || title });
  return { bytes: pdf, pages: result.pages.length, notes: notesFor(doc.found, fonts, missingImages) };
}

export function notesFor(found, fonts, missingImages) {
  const notes = [];
  const swapped = [...fonts.substituted];
  if (swapped.length) {
    const names = swapped.slice(0, 3).map(([from, to]) => `${from} became ${to}`).join(', ');
    notes.push(`${swapped.length === 1 ? 'One font isn’t' : 'Some fonts aren’t'} free to include, so ${names}${swapped.length > 3 ? ` and ${swapped.length - 3} more` : ''}. Lines may break in slightly different places.`);
  }
  if (found.charts) notes.push(`${found.charts === 1 ? 'A chart or SmartArt diagram isn’t' : `${found.charts} charts or SmartArt diagrams aren’t`} converted: an empty box marks the place. In Word, save it as a picture first to keep it.`);
  if (missingImages) notes.push(`${missingImages === 1 ? 'One picture is' : `${missingImages} pictures are`} in a format browsers can’t open (often EMF or WMF) and had to be left out.`);
  if (found.equations) notes.push('Equations are written on one line, so fractions and roots look simpler than in Word.');
  if (found.trackedChanges) notes.push('Tracked changes are shown as if they were all accepted.');
  if (fonts.drawnAsPictures) notes.push('Some text (such as Arabic, Hindi, Chinese or emoji) is drawn as pictures, so it looks right but can’t be selected or searched.');
  return notes;
}
