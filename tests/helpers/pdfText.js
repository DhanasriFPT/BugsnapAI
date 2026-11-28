// Extracts the text of a PDF (Buffer) with pdf.js, so tests can check what an
// exported PDF actually says, not only that it is a PDF.
import { getDocument, OPS, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * @returns {Promise<{ text: string, flatText: string, pages: number, imageCount: number }>}
 *   flatText has all whitespace collapsed, for phrases that wrap across lines.
 */
export async function readPdf(buffer) {
  const pdf = await getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    verbosity: VerbosityLevel.ERRORS, // text extraction doesn't need the font files
  }).promise;
  const pages = [];
  let imageCount = 0;
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => item.str + (item.hasEOL ? '\n' : '')).join(''));
    const ops = await page.getOperatorList();
    imageCount += ops.fnArray.filter((fn) => fn === OPS.paintImageXObject).length;
  }
  await pdf.cleanup();
  const text = pages.join('\n');
  return { text, flatText: text.replace(/\s+/g, ' '), pages: pages.length, imageCount };
}
