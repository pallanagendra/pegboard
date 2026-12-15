// The converter's browser-free parts, gathered for the tests.
export { convertDocx, DocumentError } from './convert.js';
export { readDocx, formatNumber, fromSymbolFont } from './docx-read.js';
export { matchFont, createFontBook } from './fonts.js';
export { collectText, layoutAll } from './layout.js';
export { subsetTrueType } from './ttf-subset.js';
