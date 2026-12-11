// Builds and configures the Express application (without starting it).
// Keeping this separate from server.js makes the app easy to test later.
import express from 'express';
import cors from 'cors';
import config from './config/env.js';
import { stripNulReviver } from './utils/json.js';
import apiRoutes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';

const app = express();

// Don't advertise the server framework ("X-Powered-By: Express") to attackers.
app.disable('x-powered-by');

function isAllowedOrigin(origin) {
  // Requests without an Origin header (curl, Playwright API tests) are allowed.
  if (!origin) return true;
  if (config.corsOrigins.includes(origin)) return true;
  return config.allowExtensionOrigins && origin.startsWith('chrome-extension://');
}

app.use(
  cors({
    origin(origin, callback) {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      const error = new Error(`Origin ${origin} is not allowed by CORS.`);
      error.statusCode = 403;
      return callback(error);
    },
    // Browsers hide non-standard response headers from other origins unless listed here.
    exposedHeaders: ['Retry-After', 'Location', 'Content-Disposition'],
  })
);

// Captures include a base64 screenshot (about 4/3 the size of the image),
// so they get a larger body limit than every other route.
const captureBodyLimitMb = Math.ceil(config.maxScreenshotMb * 1.4) + 1;
app.use('/api/captures', express.json({ limit: `${captureBodyLimitMb}mb`, reviver: stripNulReviver }));
// CI/CD: an approved-test catalog and a pipeline bundle can be larger than other requests.
app.use(['/api/qa-agent/ci/catalog/import', '/api/qa-agent/ci/import'], express.json({ limit: '20mb', reviver: stripNulReviver }));
app.use(express.json({ limit: '1mb', reviver: stripNulReviver }));

app.use('/api', apiRoutes);

// These must be registered after all routes.
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
