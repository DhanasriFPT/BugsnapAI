// Jira problems → HTTP answers the dashboard can explain.
// Jira's own field messages (already shortened and redacted in http.js) are passed on
// as details, because they tell the user exactly which Jira field needs attention.
import { AppError } from '../utils/errors.js';
import { JiraError } from './http.js';

const JIRA_ERRORS = {
  timeout: [504, 'JIRA_TIMEOUT', 'Jira did not respond in time. Please try again.'],
  network: [502, 'JIRA_UNAVAILABLE', 'Jira cannot be reached right now. Please try again later.'],
  unavailable: [502, 'JIRA_UNAVAILABLE', 'Jira is unavailable right now. Please try again later.'],
  'invalid-response': [502, 'JIRA_INVALID_RESPONSE', 'Jira sent an answer BugSnap AI could not read. Please try again.'],
  'rate-limit': [429, 'JIRA_RATE_LIMITED', 'Jira rate limit reached. Please wait and try again.'],
  forbidden: [403, 'JIRA_PERMISSION_DENIED', 'Your Jira account does not have permission to do this in this project.'],
  'not-found': [404, 'JIRA_NOT_FOUND', 'Jira could not find this project or issue type, or your account cannot see it.'],
  'bad-request': [422, 'JIRA_REJECTED', 'Jira rejected the request. Check the fields below.'],
  'invalid-grant': [409, 'JIRA_REAUTH_REQUIRED', 'The Jira authorization expired or was revoked. Reconnect Jira in Settings.'],
  'client-rejected': [503, 'JIRA_CLIENT_REJECTED', 'Atlassian rejected the BugSnap AI app credentials. Check JIRA_CLIENT_ID and JIRA_CLIENT_SECRET.'],
  unauthorized: [409, 'JIRA_REAUTH_REQUIRED', 'The Jira authorization expired or was revoked. Reconnect Jira in Settings.'],
};

/** @param {string} [action] - what was being done, for the server log only */
export function toJiraAppError(error, action = 'Jira request') {
  if (!(error instanceof JiraError)) return error;
  const [status, code, message] = JIRA_ERRORS[error.kind] || JIRA_ERRORS.unavailable;
  return new AppError(status, message, error.jiraMessages.length ? error.jiraMessages : undefined, {
    code,
    logMessage: `${action} failed: ${error.kind} (${error.message})`,
    retryAfterSeconds: error.kind === 'rate-limit' ? error.retryAfterSeconds || 60 : undefined,
  });
}
