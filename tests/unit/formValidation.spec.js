import { test, expect } from '@playwright/test';
import { validateBugForm, FIELD_LIMITS } from '../../chrome-extension/capture/formValidation.js';

const valid = {
  title: 'Checkout error',
  description: 'The page shows an error banner.',
  expectedResult: '',
  actualResult: '',
};

test.describe('validateBugForm', () => {
  test('accepts a form with title and description', () => {
    expect(validateBugForm(valid)).toEqual({});
  });

  test('requires a title', () => {
    expect(validateBugForm({ ...valid, title: '' })).toEqual({ title: 'Bug title is required.' });
  });

  test('requires a description (whitespace does not count)', () => {
    expect(validateBugForm({ ...valid, description: '   \n ' })).toEqual({
      description: 'Bug description is required.',
    });
  });

  test('reports every problem at once', () => {
    expect(Object.keys(validateBugForm({ title: '', description: '', expectedResult: '', actualResult: '' }))).toEqual([
      'title',
      'description',
    ]);
  });

  test('enforces maximum lengths', () => {
    const errors = validateBugForm({
      title: 'x'.repeat(FIELD_LIMITS.title + 1),
      description: 'ok',
      expectedResult: 'x'.repeat(FIELD_LIMITS.expectedResult + 1),
      actualResult: '',
    });
    expect(errors).toEqual({
      title: 'Bug title must be 150 characters or fewer.',
      expectedResult: 'Expected result must be 2000 characters or fewer.',
    });
  });
});
