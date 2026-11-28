// Converts the plain-text Jira description the QA engineer edits into
// Atlassian Document Format (ADF), which Jira Cloud REST API v3 requires.
//
// Supported, line-based markup (everything else is plain text):
//   ## Heading        → heading (1-6 "#")
//   1. item / 1) item → numbered list
//   - item / * item   → bullet list
//   blank line        → new paragraph; single line breaks inside a paragraph are kept
//
// Text is never interpreted as HTML or wiki markup, so nothing in it can inject formatting.
// Pure function, unit-tested in tests/unit/jira.spec.js.

const HEADING = /^(#{1,6})\s+(.*)$/;
const ORDERED = /^\d{1,3}[.)]\s+(.*)$/;
const BULLET = /^[-*]\s+(.*)$/;

// ADF rejects empty text nodes and most control characters.
const cleanText = (text) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+$/, '');

const textNodes = (text) => (cleanText(text) ? [{ type: 'text', text: cleanText(text) }] : []);

function paragraph(lines) {
  const content = [];
  lines.forEach((line, index) => {
    if (index > 0) content.push({ type: 'hardBreak' });
    content.push(...textNodes(line));
  });
  return { type: 'paragraph', content };
}

const listItem = (text) => ({ type: 'listItem', content: [{ type: 'paragraph', content: textNodes(text) }] });

/**
 * @param {string} text
 * @returns {{ type: 'doc', version: 1, content: object[] }}
 */
export function textToAdf(text) {
  const blocks = [];
  let paragraphLines = [];
  let list = null; // { type: 'orderedList' | 'bulletList', items: string[] }

  const flushParagraph = () => {
    if (paragraphLines.some((line) => cleanText(line))) blocks.push(paragraph(paragraphLines));
    paragraphLines = [];
  };
  const flushList = () => {
    if (list) {
      const items = list.items.filter((item) => cleanText(item));
      if (items.length) blocks.push({ type: list.type, content: items.map(listItem) });
    }
    list = null;
  };

  for (const rawLine of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    let match;

    if (trimmed === '') {
      flushParagraph();
      flushList();
    } else if ((match = HEADING.exec(trimmed))) {
      flushParagraph();
      flushList();
      if (cleanText(match[2])) blocks.push({ type: 'heading', attrs: { level: match[1].length }, content: textNodes(match[2]) });
    } else if ((match = ORDERED.exec(trimmed)) || (match = BULLET.exec(trimmed))) {
      const type = ORDERED.test(trimmed) ? 'orderedList' : 'bulletList';
      flushParagraph();
      if (list && list.type !== type) flushList();
      if (!list) list = { type, items: [] };
      list.items.push(match[1]);
    } else {
      flushList();
      paragraphLines.push(line);
    }
  }
  flushParagraph();
  flushList();

  return { type: 'doc', version: 1, content: blocks };
}
