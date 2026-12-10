import config from '../config/env.js';
import { AppError } from '../utils/errors.js';

// 404 handler: runs when no route matched the request.
export function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      message: `Route not found: ${req.method} ${req.originalUrl}`,
    },
  });
}

// Global error handler: Express recognises it by its 4 arguments.
// Any error thrown in a route (or passed to next(err)) ends up here.
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  // Malformed JSON body sent by the client.
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: { message: 'Invalid JSON in request body.' },
    });
  }

  // Body larger than the JSON size limit.
  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      error: {
        message: req.originalUrl.includes('/recording')
          ? `The screen recording is too large. Recordings must be smaller than ${config.maxRecordingMb} MB.`
          : `Request is too large. Screenshots must be smaller than ${config.maxScreenshotMb} MB.`,
        ...(req.originalUrl.includes('/recording') && { code: 'RECORDING_TOO_LARGE' }),
      },
    });
  }

  const isAppError = err instanceof AppError;
  const statusCode = err.statusCode || err.status || 500;
  const isServerError = statusCode >= 500;

  // Log server problems. AppErrors carry a safe log message (no evidence, no secrets);
  // anything unexpected is logged in full because it is a bug in our code.
  if (isServerError) {
    if (isAppError) console.error(`[BugSnap AI] ${err.logMessage || err.message}`);
    else console.error('[BugSnap AI] Unhandled error:', err);
  }

  const error = {
    // AppError messages are written to be shown to users. Unknown 5xx errors are hidden.
    message: isAppError || !isServerError ? err.message : 'Internal server error.',
  };
  if (isAppError && err.code) {
    error.code = err.code;
  }
  if (Array.isArray(err.details)) {
    // Details are field messages we wrote ourselves; also useful for 4xx/422 hints.
    error.details = err.details;
  }
  if (isAppError && err.retryAfterSeconds) {
    res.set('Retry-After', String(err.retryAfterSeconds));
  }

  return res.status(statusCode).json({ error });
}
