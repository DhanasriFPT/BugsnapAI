// Milestone 9 — pure Jira logic: token encryption, ADF conversion, field mapping,
// priority mapping, metadata handling and request validation. No servers needed.
import { test, expect } from '@playwright/test';
import { decryptSecret, encryptSecret, generateEncryptionKey, parseEncryptionKey, safeEqual, TokenDecryptError } from '../../backend/jira/tokenCrypto.js';
import { textToAdf } from '../../backend/jira/adf.js';
import { buildIssueFields, describeFields, suggestPriority, trackingLabelFor } from '../../backend/jira/fieldMapping.js';
import { parseRetryAfter, readJiraMessages } from '../../backend/jira/http.js';
import { safeReturnTo, validateSubmissionInput } from '../../backend/validators/jiraValidator.js';

const KEY = parseEncryptionKey(generateEncryptionKey());

test.describe('Token encryption (AES-256-GCM)', () => {
  test('U-J01: round trip; the ciphertext does not contain the token and differs each time', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.super-secret-access-token';
    const a = encryptSecret(token, KEY, 'jira-access-token');
    const b = encryptSecret(token, KEY, 'jira-access-token');

    expect(a).toMatch(/^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(a).not.toContain('super-secret');
    expect(a).not.toBe(b); // random IV
    expect(decryptSecret(a, KEY, 'jira-access-token')).toBe(token);
  });

  test('U-J02: wrong key, wrong purpose or tampering fail instead of returning garbage', () => {
    const sealed = encryptSecret('refresh-token-value', KEY, 'jira-refresh-token');
    const otherKey = parseEncryptionKey(generateEncryptionKey());
    const [v, iv, tag, data] = sealed.split(':');
    const tampered = [v, iv, tag, Buffer.from(Buffer.from(data, 'base64').map((byte, i) => (i === 0 ? byte ^ 1 : byte))).toString('base64')].join(':');

    expect(() => decryptSecret(sealed, otherKey, 'jira-refresh-token')).toThrow(TokenDecryptError);
    expect(() => decryptSecret(sealed, KEY, 'jira-access-token')).toThrow(TokenDecryptError);
    expect(() => decryptSecret(tampered, KEY, 'jira-refresh-token')).toThrow(TokenDecryptError);
    expect(() => decryptSecret('plain-token', KEY, 'jira-refresh-token')).toThrow(TokenDecryptError);
  });

  test('U-J03: only 32-byte keys are accepted (base64 or hex)', () => {
    expect(parseEncryptionKey(generateEncryptionKey())).toHaveLength(32);
    expect(parseEncryptionKey('ab'.repeat(32))).toHaveLength(32);
    for (const bad of ['', '   ', 'short', Buffer.alloc(16).toString('base64'), undefined, null]) expect(parseEncryptionKey(bad)).toBeNull();
  });

  test('U-J04: safeEqual compares exactly', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual(undefined, '')).toBe(true);
  });
});

test.describe('Description → Atlassian Document Format', () => {
  test('U-J10: headings, numbered steps, bullets and paragraphs', () => {
    const doc = textToAdf('## Steps\n1. Open the page\n2. Click Pay\n\n## Facts\n- One\n- Two\n\nLine one\nline two');

    expect(doc).toEqual({
      type: 'doc',
      version: 1,
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps' }] },
        {
          type: 'orderedList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Open the page' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Click Pay' }] }] },
          ],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Facts' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'One' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Two' }] }] },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: 'Line one' }, { type: 'hardBreak' }, { type: 'text', text: 'line two' }] },
      ],
    });
  });

  test('U-J11: empty input and markup-looking text stay safe plain text', () => {
    expect(textToAdf('')).toEqual({ type: 'doc', version: 1, content: [] });
    expect(textToAdf('\n\n  \n').content).toEqual([]);
    const doc = textToAdf('<script>alert(1)</script> {color:red}*bold*{color} \u0007bell');
    expect(doc.content).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script> {color:red}*bold*{color} bell' }] }]);
    // No empty text nodes (Jira rejects them).
    expect(JSON.stringify(textToAdf('## \n- \n1. '))).not.toContain('"text":""');
  });
});

test.describe('Priority mapping and create metadata', () => {
  const PRIORITIES = [
    { id: '1', name: 'Highest' },
    { id: '2', name: 'High' },
    { id: '3', name: 'Medium' },
  ];
  const MAP = { critical: 'Highest', high: 'High', medium: 'Medium', low: 'Low' };

  test('U-J20: severity maps to the project priority with the configured name (case-insensitive)', () => {
    expect(suggestPriority('critical', PRIORITIES, MAP)).toEqual({ priority: { id: '1', name: 'Highest' }, mappedName: 'Highest' });
    expect(suggestPriority('high', [{ id: '9', name: 'HIGH' }], MAP).priority).toEqual({ id: '9', name: 'HIGH' });
    // No match in this project → nothing is guessed.
    expect(suggestPriority('low', PRIORITIES, MAP)).toEqual({ priority: null, mappedName: 'Low' });
    expect(suggestPriority('critical', null, MAP).priority).toBeNull();
    expect(suggestPriority('critical', PRIORITIES, { critical: 'P1' }).priority).toBeNull();
  });

  const field = (fieldId, schema, extra = {}) => ({ fieldId, name: extra.name || fieldId, required: false, hasDefaultValue: false, schema, ...extra });

  test('U-J21: required fields are split into fillable and blocking; defaults and system fields are handled', () => {
    const meta = describeFields(
      [
        field('summary', { type: 'string', system: 'summary' }, { required: true }),
        field('reporter', { type: 'user', system: 'reporter' }, { required: true, hasDefaultValue: true }),
        field('priority', { type: 'priority', system: 'priority' }, { allowedValues: [{ id: '1', name: 'Highest' }] }),
        field('labels', { type: 'array', system: 'labels' }),
        field('customfield_1', { type: 'string', custom: 'x:textfield' }, { required: true, name: 'Ticket ref' }),
        field('customfield_2', { type: 'option', custom: 'x:select' }, { required: true, name: 'Team', allowedValues: [{ id: '7', value: 'Web' }] }),
        field('customfield_3', { type: 'array', custom: 'x:multiuserpicker' }, { required: true, name: 'Watchers' }),
        field('customfield_4', { type: 'string', custom: 'x:textfield' }, { name: 'Optional' }),
        field('customfield_5', { type: 'string', custom: 'x:textfield' }, { name: 'Capture' }),
      ],
      { captureIdField: 'customfield_5' }
    );

    expect(meta.priorities).toEqual([{ id: '1', name: 'Highest' }]);
    expect(meta.supports).toEqual({ description: false, labels: true, priority: true });
    expect(meta.captureIdField).toEqual({ fieldId: 'customfield_5', name: 'Capture', kind: 'string' });
    expect(meta.inputFields.map((f) => [f.fieldId, f.kind])).toEqual([
      ['customfield_1', 'string'],
      ['customfield_2', 'option'],
    ]);
    expect(meta.inputFields[1].allowedValues).toEqual([{ id: '7', name: 'Web' }]);
    expect(meta.blockingFields).toEqual([{ fieldId: 'customfield_3', name: 'Watchers' }]);
  });

  test('U-J22: issue fields are built and checked against the metadata', () => {
    const meta = describeFields([
      field('summary', { type: 'string', system: 'summary' }, { required: true }),
      field('description', { type: 'string', system: 'description' }),
      field('priority', { type: 'priority', system: 'priority' }, { allowedValues: [{ id: '1', name: 'Highest' }] }),
      field('labels', { type: 'array', system: 'labels' }),
      field('customfield_9', { type: 'number', custom: 'x:float' }, { required: true, name: 'Points' }),
    ]);
    const input = { projectKey: 'QA', issueTypeId: '10001', summary: 'S', description: '## D\ntext', priorityId: '1', labels: ['bugsnap-ai'], extraFields: { customfield_9: '5' } };

    const ok = buildIssueFields(meta, input, { captureId: 'c-1', trackingLabel: 'bugsnap-abc' });
    expect(ok.problems).toEqual([]);
    expect(ok.labelsSent).toBe(true);
    expect(ok.fields).toMatchObject({
      project: { key: 'QA' },
      issuetype: { id: '10001' },
      summary: 'S',
      priority: { id: '1' },
      labels: ['bugsnap-ai', 'bugsnap-abc'],
      customfield_9: 5,
      description: { type: 'doc', version: 1 },
    });

    const bad = buildIssueFields(meta, { ...input, priorityId: '99', extraFields: { customfield_9: 'many' } }, { captureId: 'c', trackingLabel: 't' });
    expect(bad.problems.map((p) => p.field)).toEqual(['priorityId', 'extraFields.customfield_9']);
  });

  test('U-J23: labels and description need their Jira fields', () => {
    const meta = describeFields([field('summary', { type: 'string', system: 'summary' }, { required: true })]);
    const result = buildIssueFields(meta, { projectKey: 'QA', issueTypeId: '1', summary: 'S', description: 'text', priorityId: '', labels: ['x'] }, { captureId: 'c', trackingLabel: 't' });

    expect(result.labelsSent).toBe(false);
    expect(result.problems.map((p) => p.field)).toEqual(['description', 'labels']);
  });

  test('U-J24: tracking labels are stable, short and valid Jira labels', () => {
    expect(trackingLabelFor('83efaa47-6fa6-4cbb-9d79-c15da32c629f')).toBe('bugsnap-83efaa476fa6');
  });
});

test.describe('Jira errors and request validation', () => {
  test('U-J30: Jira error messages are shortened, limited and redacted', () => {
    const messages = readJiraMessages({
      errorMessages: ['Token Bearer abcdefghijklmnop was rejected', 'x'.repeat(500)],
      errors: { summary: 'Mail ops@example.com', a: '1', b: '2', c: '3' },
    });

    expect(messages).toHaveLength(5);
    expect(messages[0]).toEqual({ field: 'jira', message: 'Token Bearer [REDACTED_TOKEN] was rejected' });
    expect(messages[1].message).toHaveLength(300);
    expect(messages[2]).toEqual({ field: 'summary', message: 'Mail [REDACTED_EMAIL]' });
    expect(readJiraMessages(null)).toEqual([]);
  });

  test('U-J31: Retry-After as seconds or a date', () => {
    expect(parseRetryAfter('17')).toBe(17);
    expect(parseRetryAfter('0')).toBe(1);
    expect(parseRetryAfter(new Date(Date.now() + 30_000).toUTCString())).toBeGreaterThanOrEqual(29);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });

  test('U-J32: submissions must be confirmed and well-formed', () => {
    const valid = { confirm: true, revision: 2, projectKey: 'QA', issueTypeId: '10001', summary: ' Title ', description: 'd', labels: ['a', 'a', 'b'] };
    expect(validateSubmissionInput(valid)).toMatchObject({ summary: 'Title', labels: ['a', 'b'], priorityId: '', attachScreenshot: false, confirmNotCreated: false });
    expect(() => validateSubmissionInput({ ...valid, confirm: false })).toThrow(/confirmed explicitly/);
    expect(() => validateSubmissionInput([])).toThrow();
    try {
      validateSubmissionInput({ ...valid, revision: -1, projectKey: 'qa', labels: 'a b' });
      throw new Error('should fail');
    } catch (error) {
      expect(error.details.map((d) => d.field)).toEqual(['revision', 'projectKey', 'labels']);
    }
  });

  test('U-J33: the OAuth return path only allows dashboard pages (no open redirect)', () => {
    expect(safeReturnTo('/settings')).toBe('/settings');
    expect(safeReturnTo('/captures/0d36b4cf-5d49-4d55-8196-26d3665d38b5/jira')).toBe('/captures/0d36b4cf-5d49-4d55-8196-26d3665d38b5/jira');
    for (const bad of ['//evil.example.com', 'https://evil.example.com', '/\\evil.example.com', '/captures/x/jira', undefined, 42]) {
      expect(safeReturnTo(bad)).toBe('/settings');
    }
  });
});
