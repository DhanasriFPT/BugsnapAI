// Error classes with an HTTP status code. Throw them anywhere in a request;
// the global error handler turns them into JSON responses.

export class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} message - Safe to show to the user.
   * @param {Array<{ field: string, message: string }>} [details]
   * @param {object} [options]
   * @param {string} [options.code] - Stable machine-readable code, e.g. "AI_TIMEOUT".
   * @param {string} [options.logMessage] - Extra server-side log text (never sent to clients).
   * @param {number} [options.retryAfterSeconds] - Sent as the Retry-After header.
   */
  constructor(statusCode, message, details, { code, logMessage, retryAfterSeconds } = {}) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    if (details) this.details = details;
    if (code) this.code = code;
    if (logMessage) this.logMessage = logMessage;
    if (retryAfterSeconds) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class ValidationError extends AppError {
  constructor(details) {
    super(400, 'Some fields are missing or invalid.', details, { code: 'VALIDATION_FAILED' });
    this.name = 'ValidationError';
  }
}

export class NotFoundError extends AppError {
  constructor(message) {
    super(404, message, undefined, { code: 'NOT_FOUND' });
    this.name = 'NotFoundError';
  }
}
