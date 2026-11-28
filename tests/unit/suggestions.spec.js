// Suggested starting text for the capture form, built only from the captured evidence.
import { test, expect } from '@playwright/test';
import { buildSuggestions, LIMITS } from '../../chrome-extension/capture/suggestions.js';

const PAGE = { url: 'https://shop.example.com/checkout', title: 'Checkout' };
const ENV = { browserName: 'Google Chrome', browserVersion: '157.0.1', os: 'Windows', osVersion: '11' };
const errors = (...messages) => ({ status: 'collected', droppedCount: 0, items: messages.map((message) => ({ message })) });
const base = { page: PAGE, capturedAtText: 'Nov 19, 2026, 3:54:14 PM', environment: ENV, includeErrors: true };

test.describe('buildSuggestions', () => {
  test('U-S01: with JavaScript errors, all four fields are suggested from the evidence', () => {
    const s = buildSuggestions({ ...base, jsErrors: errors('TypeError: x is undefined\n    at pay (app.js:1:2)', 'ReferenceError: y') });
    expect(s.title).toBe('TypeError: x is undefined on Checkout');
    expect(s.description).toBe(
      [
        'Reported on "Checkout" (https://shop.example.com/checkout).',
        'Captured Nov 19, 2026, 3:54:14 PM in Google Chrome 157.0.1 on Windows 11.',
        '',
        '2 JavaScript errors were recorded on the page:',
        '- TypeError: x is undefined',
        '- ReferenceError: y',
        '',
        'Steps to reproduce:',
        '1. Open https://shop.example.com/checkout',
      ].join('\n')
    );
    expect(s.expectedResult).toBe('The page works without JavaScript errors.');
    expect(s.actualResult).toBe('The page reported 2 JavaScript errors, starting with: TypeError: x is undefined');
  });

  test('U-S02: without errors, expected and actual result are NOT invented', () => {
    const s = buildSuggestions({ ...base, jsErrors: errors() });
    expect(s.title).toBe('Problem on Checkout');
    expect(s.description).toContain('No JavaScript errors were recorded on the page.');
    expect(s.expectedResult).toBe('');
    expect(s.actualResult).toBe('');
  });

  test('U-S03: unticked or unavailable errors are left out entirely', () => {
    for (const input of [
      { ...base, includeErrors: false, jsErrors: errors('TypeError: secret detail') },
      { ...base, jsErrors: { status: 'unavailable', items: [] } },
    ]) {
      const s = buildSuggestions(input);
      expect(JSON.stringify(s)).not.toContain('TypeError');
      expect(s.description).not.toContain('JavaScript error');
      expect(s.actualResult).toBe('');
    }
  });

  test('U-S04: missing title, browser and OS are left out, not guessed', () => {
    const s = buildSuggestions({ ...base, page: { url: 'https://shop.example.com/cart', title: '' }, environment: null, jsErrors: errors() });
    expect(s.title).toBe('Problem on shop.example.com/cart');
    expect(s.description).toContain('Reported on https://shop.example.com/cart.');
    expect(s.description).toContain('Captured Nov 19, 2026, 3:54:14 PM.');
    const unknown = buildSuggestions({ ...base, environment: { browserName: 'Unknown browser', os: 'Unknown' }, jsErrors: errors() });
    expect(unknown.description).toContain('Captured Nov 19, 2026, 3:54:14 PM.');
  });

  test('U-S05: suggestions respect the form limits', () => {
    const many = Array.from({ length: 12 }, (_, i) => `Error ${i} ${'x'.repeat(400)}`);
    const s = buildSuggestions({ ...base, page: { ...PAGE, title: 'T'.repeat(300) }, jsErrors: errors(...many) });
    expect(s.title.length).toBeLessThanOrEqual(LIMITS.title);
    expect(s.description.length).toBeLessThanOrEqual(LIMITS.description);
    expect(s.description).toContain('…and 7 more');
    expect(s.actualResult.length).toBeLessThanOrEqual(LIMITS.result);
  });
});
