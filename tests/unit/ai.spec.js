// Pure AI helper logic: redaction, evidence checks and AI output validation.
import { test, expect } from '@playwright/test';
import { redactText, redactDeep } from '../../backend/ai/redact.js';
import { assessEvidence, buildEvidence } from '../../backend/ai/evidence.js';
import { validateAiReport, AiOutputError } from '../../backend/ai/reportSchema.js';

test.describe('redactText', () => {
  const cases = [
    ['password=hunter2', 'password=[REDACTED]', { secret_value: 1 }],
    ['{"apiKey": "abc123def"}', '{"apiKey": "[REDACTED]"}', { secret_value: 1 }],
    ['https://x.com/a?session_id=777&page=2', 'https://x.com/a?session_id=[REDACTED]&page=2', { secret_value: 1 }],
    ['Authorization: Bearer abcdefghijklmnop', 'Authorization: Bearer [REDACTED_TOKEN]', { token: 1 }],
    ['key AKIAABCDEFGHIJKLMNOP here', 'key [REDACTED_API_KEY] here', { api_key: 1 }],
    // A Google key inside an error message (no "key=" in front of it).
    ['Invalid AIzaSyA1234567890abcdefghijklmnopqrstu used', 'Invalid [REDACTED_API_KEY] used', { api_key: 1 }],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', '[REDACTED_API_KEY]', { api_key: 1 }],
    ['mail me: a.b@c.org', 'mail me: [REDACTED_EMAIL]', { email: 1 }],
    ['card 5555-5555-5555-4444', 'card [REDACTED_CARD]', { card_number: 1 }],
    ['postgres://admin:pw@db/x', 'postgres://[REDACTED_CREDENTIALS]@db/x', { url_credentials: 1 }],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----', '[REDACTED_PRIVATE_KEY]', { private_key: 1 }],
  ];
  for (const [input, expected, counts] of cases) {
    test(`redacts ${JSON.stringify(input).slice(0, 40)}`, () => {
      expect(redactText(input)).toEqual({ text: expected, counts });
    });
  }

  test('leaves ordinary bug evidence alone', () => {
    const ordinary = [
      "TypeError: Cannot read properties of undefined (reading 'items')",
      'Order 1234567890123 placed at 1794995013182', // long numbers that are not cards (Luhn fails)
      'Captured at 1794995939745', // a millisecond timestamp that DOES pass Luhn, but is not a card
      'https://shop.example.com/checkout?step=2&item=42',
      'Capture 9db3ef35-c89a-4b1d-8631-966dde3600ff',
      'The key feature is broken', // "key" without a value
    ];
    for (const text of ordinary) expect(redactText(text)).toEqual({ text, counts: {} });
  });

  test('redactDeep handles nested objects and arrays', () => {
    const { value, counts } = redactDeep({ a: ['x@y.io', { b: 'token=abc123' }], n: 5 });
    expect(value).toEqual({ a: ['[REDACTED_EMAIL]', { b: 'token=[REDACTED]' }], n: 5 });
    expect(counts).toEqual({ email: 1, secret_value: 1 });
  });
});

test.describe('assessEvidence', () => {
  const base = { description: 'Short.', expectedResult: '', actualResult: '', jsErrors: { included: false, items: [] } };

  test('rejects a capture with almost no evidence', () => {
    expect(assessEvidence(base).sufficient).toBe(false);
  });

  test('accepts JS errors, results or a detailed description', () => {
    expect(assessEvidence({ ...base, jsErrors: { included: true, items: [{}] } }).sufficient).toBe(true);
    expect(assessEvidence({ ...base, actualResult: 'Blank page' }).sufficient).toBe(true);
    expect(assessEvidence({ ...base, description: 'Clicking Pay shows an error banner and nothing happens.' }).sufficient).toBe(true);
  });

  test('buildEvidence lists only the sources that exist and hides the screenshot by default', () => {
    const { evidence, sources } = buildEvidence(
      { ...base, title: 't', page: { url: 'https://a.b/', title: '' }, environment: {}, capturedAt: '2026-01-01T00:00:00Z' },
      { includeScreenshot: false }
    );
    expect(sources).toEqual(['description', 'page']);
    expect(evidence.screenshot).toBe('not shared with the AI');
  });
});

test.describe('validateAiReport', () => {
  const valid = {
    title: 'Checkout fails',
    summary: 'The checkout shows an error.',
    evidenceSufficiency: 'sufficient',
    observedEvidence: [{ fact: 'An error banner is shown.', source: 'description' }],
    possibleCauses: [{ hypothesis: 'The cart may be empty.', confidence: 'low', basedOn: 'The error text.' }],
    reproductionSteps: ['Open checkout'],
    expectedResult: 'Total shown',
    actualResult: 'Error shown',
    severitySuggestion: 'high',
    severityReason: 'Checkout is blocked.',
    missingInformation: [],
  };
  const sources = ['description', 'page'];

  test('accepts a valid report', () => {
    expect(validateAiReport(JSON.stringify(valid), { sources })).toEqual({ report: valid, removedFacts: 0 });
  });

  test('rejects text that is not JSON', () => {
    expect(() => validateAiReport('Here you go: {', { sources })).toThrow(AiOutputError);
  });

  test('rejects wrong values and missing fields, naming the fields', () => {
    const broken = { ...valid, severitySuggestion: 'urgent', possibleCauses: [{ hypothesis: 'x', confidence: 'certain', basedOn: 'y' }] };
    delete broken.summary;
    const error = (() => {
      try {
        validateAiReport(JSON.stringify(broken), { sources });
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(AiOutputError);
    expect(error.problems).toEqual(
      expect.arrayContaining([
        'summary must be text',
        'possibleCauses[0].confidence must be one of low, medium, high',
        'severitySuggestion must be one of low, medium, high, critical',
      ])
    );
  });

  test('rejects overly long or too many items', () => {
    expect(() => validateAiReport(JSON.stringify({ ...valid, title: 'x'.repeat(151) }), { sources })).toThrow(/title is longer/);
    expect(() =>
      validateAiReport(JSON.stringify({ ...valid, reproductionSteps: Array(16).fill('step') }), { sources })
    ).toThrow(/reproductionSteps has more than 15/);
  });

  test('removes facts from evidence that was not sent', () => {
    const withUngrounded = {
      ...valid,
      observedEvidence: [...valid.observedEvidence, { fact: 'The screenshot shows a spinner.', source: 'screenshot' }],
    };
    const { report, removedFacts } = validateAiReport(JSON.stringify(withUngrounded), { sources });
    expect(report.observedEvidence).toEqual(valid.observedEvidence);
    expect(removedFacts).toBe(1);
  });
});
