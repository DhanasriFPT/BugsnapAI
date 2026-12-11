// Reads what a commit message says the change should do.
//
// A commit message body may contain an "Acceptance:" section (also "Acceptance criteria:" or "AC:")
// listing the expected behaviour, one item per line:
//
//   feat: export bugs as CSV
//
//   Adds an export button to the Bugs page.
//
//   Acceptance:
//   - The Bugs page has an "Export CSV" button
//   - The file has one row per bug with its ID, title and status
//
// Those items become the acceptance criteria of the commit's QA feature, and the rest of the body
// (without git trailers such as Co-Authored-By) becomes its description. Nothing is inferred from code:
// a commit without such a section gets no criteria, and test cases are not generated for it.
// Pure function: no git, no database.

const HEADER = /^\s*(?:acceptance(?:\s+criteria)?|ac)\s*:\s*(.*)$/i;
// "- item", "* item", "1. item", "2) item", "- [ ] item", "[x] item"
const ITEM = /^\s*(?:(?:[-*•+]|\d+[.)])\s+(?:\[[ xX]?\]\s+)?|\[[ xX]?\]\s+)(.*)$/;
// "Key: value" lines at the end of a message (Co-Authored-By, Signed-off-by, Refs...).
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*:\s+\S/;
// Another "Something:" heading ends the acceptance section.
const OTHER_HEADING = /^\s*[A-Z][A-Za-z ]{1,40}:\s*$/;

export const MAX_CRITERIA = 50;
export const MAX_CRITERION_LENGTH = 1000;
export const MAX_DESCRIPTION_LENGTH = 10_000;

function withoutTrailers(lines) {
  const out = [...lines];
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  // Trailers form the last paragraph: remove it only when every line in it is a trailer.
  let start = out.length;
  while (start > 0 && out[start - 1].trim() !== '') start -= 1;
  const last = out.slice(start);
  if (last.length && last.every((line) => TRAILER.test(line.trim()) && !HEADER.test(line))) out.splice(start);
  return out;
}

/**
 * @param {string} body - the commit message without its subject line
 * @returns {{ description: string, criteria: string[], truncated: boolean }}
 */
export function parseCommitMessage(body) {
  const lines = withoutTrailers(String(body || '').replace(/\r\n?/g, '\n').split('\n'));
  const criteria = [];
  const rest = [];
  let inSection = false;
  let blankRun = 0;

  for (const line of lines) {
    const header = !inSection && line.match(HEADER);
    if (header) {
      inSection = true;
      blankRun = 0;
      if (header[1].trim()) criteria.push(header[1].trim()); // "Acceptance: one item on the same line"
      continue;
    }
    if (inSection) {
      const item = line.match(ITEM);
      if (item) {
        blankRun = 0;
        if (item[1].trim()) criteria.push(item[1].trim());
        continue;
      }
      if (line.trim() === '') {
        blankRun += 1;
        continue;
      }
      // An indented line continues the previous item.
      if (/^\s+\S/.test(line) && criteria.length && blankRun === 0) {
        criteria[criteria.length - 1] += ` ${line.trim()}`;
        continue;
      }
      // Plain text right under the heading is an item too ("Acceptance:\nUsers can export").
      if (!OTHER_HEADING.test(line) && blankRun === 0 && !criteria.length) {
        criteria.push(line.trim());
        continue;
      }
      inSection = false; // anything else ends the section
    }
    rest.push(line);
  }

  const unique = [...new Set(criteria.map((text) => text.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  const truncated = unique.length > MAX_CRITERIA || unique.some((text) => text.length > MAX_CRITERION_LENGTH);
  const description = rest.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return {
    description: description.slice(0, MAX_DESCRIPTION_LENGTH),
    criteria: unique.slice(0, MAX_CRITERIA).map((text) => text.slice(0, MAX_CRITERION_LENGTH)),
    truncated: truncated || description.length > MAX_DESCRIPTION_LENGTH,
  };
}
