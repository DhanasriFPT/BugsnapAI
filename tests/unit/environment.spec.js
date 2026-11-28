import { test, expect } from '@playwright/test';
import { formatOsVersion } from '../../chrome-extension/shared/environment.js';

test.describe('formatOsVersion', () => {
  test('maps Chrome\'s Windows platform versions to Windows 10/11', () => {
    expect(formatOsVersion('Windows', '19.0.0')).toBe('11'); // seen in a real Windows 11 capture
    expect(formatOsVersion('Windows', '13.0.0')).toBe('11');
    expect(formatOsVersion('Windows', '10.0.0')).toBe('10');
    expect(formatOsVersion('Windows', '1.0.0')).toBe('10');
    expect(formatOsVersion('Windows', '0.3.0')).toBe('7/8/8.1');
  });

  test('keeps other platforms as reported', () => {
    expect(formatOsVersion('macOS', '14.5.0')).toBe('14.5.0');
    expect(formatOsVersion('Linux', '6.8.0')).toBe('6.8.0');
  });

  test('returns an empty string when the version is unknown', () => {
    expect(formatOsVersion('Windows', '')).toBe('');
    expect(formatOsVersion('Windows', undefined)).toBe('');
    expect(formatOsVersion('Windows', 'abc')).toBe('');
  });
});
