// Turns low-level PostgreSQL errors into safe API errors.
//
// Security: PostgreSQL error "details" can contain row values (e.g. "Failing row
// contains (...)"), which may include bug evidence. We therefore only ever log
// the error code and main message, and never send database details to clients.
import { AppError } from '../utils/errors.js';

// Network errors and PostgreSQL codes meaning "can't use the database right now".
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH',
  '08000', '08001', '08003', '08004', '08006', // connection exceptions
  '53300', // too many connections
  '57P01', '57P02', '57P03', // server shutting down / starting up
]);
const AUTH_CODES = new Set(['28P01', '28000']); // wrong password / user not allowed
const MISSING_DATABASE = '3D000';
const UNDEFINED_TABLE = '42P01';
const UNIQUE_VIOLATION = '23505';
// 22021 / 22P05: text containing a NUL character (or other bytes PostgreSQL cannot store).
const CHECK_OR_NOT_NULL = new Set(['23514', '23502', '22001', '22P02', '22021', '22P05']);

/** @returns {'unavailable' | 'auth' | 'missing-database' | 'not-migrated' | 'unique' | 'invalid-data' | 'other'} */
export function classifyDbError(error) {
  const code = error?.code;
  if (UNAVAILABLE_CODES.has(code)) return 'unavailable';
  if (AUTH_CODES.has(code)) return 'auth';
  if (code === MISSING_DATABASE) return 'missing-database';
  if (code === UNDEFINED_TABLE) return 'not-migrated';
  if (code === UNIQUE_VIOLATION) return 'unique';
  if (CHECK_OR_NOT_NULL.has(code)) return 'invalid-data';
  // node-postgres timeouts and dropped connections have no code.
  if (/timeout|Connection terminated|connect ECONN/i.test(error?.message || '')) return 'unavailable';
  return 'other';
}

/** Short, log-safe description: code + message only (no row data, no password). */
export function describeDbError(error) {
  return `${error?.code || 'NO_CODE'}: ${error?.message || 'Unknown database error'}`;
}

const UNAVAILABLE_MESSAGE = 'The database is unavailable. Please try again later.';

/** Converts a database error into an AppError the API can safely return. */
export function toAppError(error, { uniqueMessage = 'This record already exists.' } = {}) {
  const kind = classifyDbError(error);
  const logMessage = `Database error (${kind}): ${describeDbError(error)}`;

  switch (kind) {
    case 'unavailable':
    case 'auth':
    case 'missing-database':
      // Same message for all three, so clients learn nothing about the setup.
      return new AppError(503, UNAVAILABLE_MESSAGE, undefined, { logMessage });
    case 'not-migrated':
      return new AppError(503, 'The database is not set up yet. Run "npm run db:migrate" in the backend.', undefined, { logMessage });
    case 'unique':
      return new AppError(409, uniqueMessage, undefined, { logMessage });
    case 'invalid-data':
      return new AppError(400, 'Some data was rejected by the database.', undefined, { logMessage });
    default:
      return new AppError(500, 'Internal server error.', undefined, { logMessage });
  }
}
