// Removes secrets and personal data from text BEFORE it is sent to an AI service.
//
// Every match is replaced by a label such as "[REDACTED_TOKEN]", so the AI still
// knows that "something was here" without seeing the value. Counts per type are
// returned so the report can say what was removed.
//
// Pure functions (no I/O), unit-tested in tests/unit/ai.spec.js.

// Names that usually hold secrets, in URLs (?token=…), key=value text and JSON.
const SECRET_NAMES = [
  'password', 'passwd', 'pwd', 'pass', 'passcode', 'secret', 'client_secret',
  'token', 'access_token', 'refresh_token', 'id_token', 'auth', 'authorization',
  'api_key', 'apikey', 'api-key', 'key', 'access_key', 'private_key',
  'session', 'sessionid', 'session_id', 'sid', 'jsessionid', 'phpsessid',
  'otp', 'pin', 'cvv', 'cvc', 'ssn', 'signature', 'sig', 'code', 'credential', 'credentials', 'jwt', 'cookie',
];
const SECRET_NAME_PATTERN = SECRET_NAMES.map((name) => name.replace(/[-_]/g, '[-_]?')).join('|');
// Generic rules must not re-redact a value an earlier rule already replaced,
// or swallow the "Bearer" in "Authorization: Bearer [REDACTED_TOKEN]".
const NOT_ALREADY_HANDLED = '(?!\\[REDACTED)(?!(?:Bearer|Basic|Token)\\b)';

// Order matters: specific formats first, generic "name=value" last.
const RULES = [
  {
    type: 'private_key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED_PRIVATE_KEY]',
  },
  {
    type: 'token',
    // JSON Web Tokens: three base64url parts, the first starting with "eyJ".
    pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g,
    replace: () => '[REDACTED_TOKEN]',
  },
  {
    type: 'token',
    pattern: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9\-._~+/]{8,}=*/gi,
    replace: (match, scheme) => `${scheme} [REDACTED_TOKEN]`,
  },
  {
    type: 'api_key',
    // Well-known key formats: Google, AWS, GitHub, Slack, Stripe, OpenAI/Anthropic-style.
    // Lengths are deliberately a little loose: missing a key is worse than an extra redaction.
    pattern: /\b(AIza[0-9A-Za-z_-]{30,40}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk_(live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,})\b/g,
    replace: () => '[REDACTED_API_KEY]',
  },
  {
    type: 'url_credentials',
    // https://user:password@host
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi,
    replace: (match, scheme) => `${scheme}[REDACTED_CREDENTIALS]@`,
  },
  {
    type: 'secret_value',
    // URL query / form values: ?token=abc&x=1  →  ?token=[REDACTED]&x=1
    pattern: new RegExp(`([?&;#](?:${SECRET_NAME_PATTERN}))=${NOT_ALREADY_HANDLED}([^&#\\s"'<>]+)`, 'gi'),
    replace: (match, name) => `${name}=[REDACTED]`,
  },
  {
    type: 'secret_value',
    // JSON / text: "password": "hunter2", password=hunter2, api_key: abc
    pattern: new RegExp(
      `(["']?\\b(?:${SECRET_NAME_PATTERN})\\b["']?\\s*[:=]\\s*)(["']?)${NOT_ALREADY_HANDLED}([^\\s"',;&}]{3,})\\2`,
      'gi'
    ),
    replace: (match, prefix, quote) => `${prefix}${quote}[REDACTED]${quote}`,
  },
  {
    type: 'email',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replace: () => '[REDACTED_EMAIL]',
  },
  {
    type: 'card_number',
    // 13-19 digits, optionally separated by spaces or dashes. Only redacted when it
    // also looks like a real card (known prefix + length) AND passes the Luhn check,
    // so timestamps and order numbers are kept.
    pattern: /\b\d(?:[ -]?\d){12,18}\b/g,
    replace: (match) => (looksLikeCard(match.replace(/\D/g, '')) ? '[REDACTED_CARD]' : match),
  },
];

// Visa (4…, 13/16/19 digits), Mastercard (51-55, 2221-2720; 16), Amex (34/37; 15),
// Discover (6011, 65; 16).
const CARD_PREFIX_AND_LENGTH =
  /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720)\d{12}|3[47]\d{13}|6(?:011|5\d\d)\d{12})$/;

function looksLikeCard(digits) {
  return CARD_PREFIX_AND_LENGTH.test(digits) && passesLuhn(digits);
}

// The Luhn checksum separates real card numbers from other long numbers (IDs, timestamps).
function passesLuhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * @param {string} text
 * @returns {{ text: string, counts: Record<string, number> }}
 */
export function redactText(text) {
  const counts = {};
  if (typeof text !== 'string' || text === '') return { text: text ?? '', counts };

  let result = text;
  for (const rule of RULES) {
    result = result.replace(rule.pattern, (...args) => {
      const replacement = rule.replace(...args);
      if (replacement !== args[0]) counts[rule.type] = (counts[rule.type] || 0) + 1;
      return replacement;
    });
  }
  return { text: result, counts };
}

/** Adds the counts of `more` into `total` (mutates and returns `total`). */
export function addCounts(total, more) {
  for (const [type, count] of Object.entries(more)) total[type] = (total[type] || 0) + count;
  return total;
}

/**
 * Redacts every string inside an object or array (keys are kept).
 * @returns {{ value: any, counts: Record<string, number> }}
 */
export function redactDeep(value) {
  const counts = {};
  const walk = (item) => {
    if (typeof item === 'string') {
      const result = redactText(item);
      addCounts(counts, result.counts);
      return result.text;
    }
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]));
    }
    return item;
  };
  return { value: walk(value), counts };
}
