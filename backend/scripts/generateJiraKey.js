// npm run jira:key — prints a new random key for JIRA_TOKEN_ENCRYPTION_KEY.
// The key encrypts the stored Jira tokens. Keep it secret, and keep it stable:
// changing it makes the stored tokens unreadable (you then simply reconnect Jira).
import { generateEncryptionKey } from '../jira/tokenCrypto.js';

console.log('Add this line to backend/.env (keep it secret, never commit it):\n');
console.log(`JIRA_TOKEN_ENCRYPTION_KEY=${generateEncryptionKey()}`);
