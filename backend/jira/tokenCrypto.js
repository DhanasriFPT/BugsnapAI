// Encrypts Jira tokens before they are stored in the database (AES-256-GCM).
//
// Stored format: "v1:<iv>:<auth tag>:<ciphertext>" (base64 parts). GCM also
// detects tampering: a changed value fails to decrypt instead of giving garbage.
// The "purpose" (e.g. "jira-access-token") is bound to the ciphertext, so an
// access token can't be swapped into the refresh-token column.
//
// Pure functions (no I/O), unit-tested in tests/unit/jira.spec.js.
import crypto from 'node:crypto';

export class TokenDecryptError extends Error {
  constructor() {
    super('A stored Jira token could not be decrypted (wrong JIRA_TOKEN_ENCRYPTION_KEY or tampered data).');
    this.name = 'TokenDecryptError';
  }
}

/**
 * @param {string} value - 32 bytes, base64 (44 chars) or hex (64 chars).
 * @returns {Buffer | null} the key, or null when missing/invalid
 */
export function parseEncryptionKey(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const text = value.trim();
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  return key.length === 32 ? key : null;
}

/** @returns {string} base64 key for JIRA_TOKEN_ENCRYPTION_KEY */
export function generateEncryptionKey() {
  return crypto.randomBytes(32).toString('base64');
}

export function encryptSecret(plaintext, key, purpose) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join(':');
}

export function decryptSecret(encoded, key, purpose) {
  try {
    const [version, iv, tag, ciphertext] = String(encoded).split(':');
    if (version !== 'v1' || !iv || !tag || ciphertext === undefined) throw new Error('bad format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(purpose, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new TokenDecryptError();
  }
}

/** SHA-256 hex digest (OAuth states are stored only as hashes). */
export const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

/** Constant-time string comparison. */
export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
