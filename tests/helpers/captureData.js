// Test data for creating captures through the real API.

// A real 1×1 PNG image.
export const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
export const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A valid POST /api/captures body. Override any field. */
export function buildCapture(overrides = {}) {
  return {
    title: 'Checkout error',
    description: 'The checkout page shows an error.',
    expectedResult: 'Order total is shown.',
    actualResult: 'Error banner is shown.',
    page: { url: 'https://shop.example.com/checkout', title: 'Checkout' },
    capturedAt: new Date().toISOString(),
    screenshot: PNG_DATA_URL,
    environment: {
      browserName: 'Google Chrome',
      browserVersion: '157.0.8103.51',
      os: 'Windows',
      osVersion: '11',
      language: 'en-US',
      timezone: 'Asia/Calcutta',
      viewport: { width: 1366, height: 633 },
      screen: { width: 1920, height: 1080 },
      devicePixelRatio: 1,
    },
    jsErrors: {
      included: true,
      status: 'collected',
      droppedCount: 0,
      items: [
        {
          type: 'error',
          message: 'TypeError: x is undefined',
          source: 'https://shop.example.com/app.js',
          line: 10,
          column: 5,
          stack: 'TypeError: x is undefined\n    at pay (app.js:10:5)',
          timestamp: new Date().toISOString(),
        },
      ],
    },
    ...overrides,
  };
}
