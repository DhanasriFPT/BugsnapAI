// PostgreSQL cannot store the NUL character (U+0000) in text or JSONB columns:
// inserting one fails with error 22021 / 22P05. NUL is invisible and never
// meaningful in a bug report, so it is removed from every string as JSON is
// parsed (request bodies and AI responses), before validation runs.
const NUL = /\u0000/g;

/** JSON.parse reviver that removes NUL characters from every string value. */
export function stripNulReviver(_key, value) {
  return typeof value === 'string' && value.includes('\u0000') ? value.replace(NUL, '') : value;
}
