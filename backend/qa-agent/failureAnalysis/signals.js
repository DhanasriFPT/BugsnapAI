// Facts BugSnap works out itself from a failed result, before (and independent of) any AI:
// what kind of error it was, what the browser recorded, and how the same test case did before.
// Each signal says which classification it points to; the AI must weigh them, and they are shown
// to people as they are.
import crypto from 'node:crypto';

const has = (text, ...needles) => needles.some((needle) => text.includes(needle));

/**
 * @param {object} result   execution result (errorMessage, status, failedStep, consoleErrors, failedRequests)
 * @param {object[]} history earlier/later results of the same test case version
 * @param {object|null} planStep the plan step that failed, if known
 * @returns {Array<{ code: string, text: string, suggests: string }>}
 */
export function computeSignals(result, history, planStep) {
  const signals = [];
  const error = result.errorMessage || '';
  const add = (code, text, suggests) => signals.push({ code, text, suggests });

  if (result.status === 'timed_out') add('test-timeout', 'The test exceeded its time limit.', 'environment');
  if (result.status === 'error') add('runner-error', 'Playwright could not run this test.', 'environment');
  if (has(error, 'net::ERR_', 'ECONNREFUSED', 'Navigation timeout', 'page.goto: Timeout')) {
    add('navigation-failed', 'The page could not be opened (network error or navigation timeout).', 'environment');
  }
  if (has(error, 'strict mode violation')) {
    add('ambiguous-element', 'Several elements matched the step’s target: the step needs a more precise name.', 'test_issue');
  } else if (has(error, 'element(s) not found', 'waiting for getBy', 'waiting for locator')) {
    add('element-not-found', 'The element the step looks for was not on the page: the page changed, or the step’s name is wrong.', 'product_defect');
  }
  if (has(error, 'toContainText', 'toHaveText') && has(error, 'Received')) {
    add('text-mismatch', 'The element was found but its text differs from what the test expects.', 'product_defect');
  }
  if (has(error, 'toHaveURL')) add('wrong-page', 'The browser ended on a different page than expected.', 'product_defect');
  if (/status\b[\s\S]*Expected: \d{3}/.test(error)) {
    add('api-status', 'An API call returned a different HTTP status than expected.', 'product_defect');
  }
  if (planStep?.caseStep === 0) {
    add('setup-step', 'A setup step (creating the data the test needs) failed, not a step of the test case itself.', 'test_data');
  }

  const pageErrors = (result.consoleErrors || []).filter((item) => item.type === 'pageerror').length;
  const consoleErrors = (result.consoleErrors || []).length - pageErrors;
  if (pageErrors > 0) add('page-errors', `The page threw ${pageErrors} uncaught JavaScript error(s).`, 'product_defect');
  if (consoleErrors > 0) add('console-errors', `The browser console logged ${consoleErrors} error(s).`, 'product_defect');
  const serverErrors = (result.failedRequests || []).filter((item) => item.status >= 500).length;
  const networkFailures = (result.failedRequests || []).filter((item) => item.status === 0).length;
  if (serverErrors > 0) add('server-errors', `${serverErrors} request(s) of the page failed with a server error (5xx).`, 'product_defect');
  if (networkFailures > 0) add('network-failures', `${networkFailures} request(s) of the page failed to complete.`, 'environment');

  const passed = history.filter((item) => item.status === 'passed');
  const failedSameStep = history.filter((item) => item.status !== 'passed' && item.failedStep === result.failedStep);
  if (passed.length > 0) {
    add(
      'passed-elsewhere',
      `The same version of this test case passed in ${passed.map((item) => item.runKey).join(', ')}: possibly flaky, or a change in the application between runs.`,
      'flaky'
    );
  }
  if (failedSameStep.length > 0) {
    add('repeated-failure', `It failed at the same step in ${failedSameStep.map((item) => item.runKey).join(', ')} too: a consistent failure.`, 'product_defect');
  }
  if (history.length === 0) add('first-run', 'This is the first run of this test case version: no history to compare with.', 'unknown');
  return signals;
}

/**
 * Same test case + failed step + error (numbers and quoted values removed) = the same failure.
 * Used to link a failure to a bug already created for it instead of creating a duplicate.
 */
export function failureSignature(result) {
  const firstLine = (result.errorMessage || '').split('\n').find((line) => line.trim()) || result.status;
  const normalized = firstLine
    .toLowerCase()
    .replace(/"[^"]*"|'[^']*'/g, '""')
    .replace(/\d+/g, '#')
    .trim();
  return crypto.createHash('sha256').update(`${result.testCaseId}|${result.failedStepTitle}|${normalized}`).digest('hex').slice(0, 32);
}
