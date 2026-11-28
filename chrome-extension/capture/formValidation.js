// Client-side validation for the capture form. Pure functions (no chrome.* APIs),
// so they are unit-tested in Node. The backend validates again; these limits match it.
export const FIELD_LIMITS = Object.freeze({
  title: 150,
  description: 5000,
  expectedResult: 2000,
  actualResult: 2000,
});

const LABELS = {
  title: 'Bug title',
  description: 'Bug description',
  expectedResult: 'Expected result',
  actualResult: 'Actual result',
};

const REQUIRED_FIELDS = ['title', 'description'];

/**
 * @param {{ title: string, description: string, expectedResult: string, actualResult: string }} values
 * @returns {Record<string, string>} field name → error message (empty object when valid)
 */
export function validateBugForm(values) {
  const errors = {};

  for (const [field, max] of Object.entries(FIELD_LIMITS)) {
    const value = (values[field] ?? '').trim();
    if (REQUIRED_FIELDS.includes(field) && value === '') {
      errors[field] = `${LABELS[field]} is required.`;
    } else if (value.length > max) {
      errors[field] = `${LABELS[field]} must be ${max} characters or fewer.`;
    }
  }

  return errors;
}
