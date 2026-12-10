// AI QA Agent, phase 4: BugSnap's own failure signals, failure signatures (duplicate bugs) and the
// checks on the AI's failure analysis (structure and grounding).
import { test, expect } from '@playwright/test';
import { computeSignals, failureSignature } from '../../backend/qa-agent/failureAnalysis/signals.js';
import { validateAnalysis } from '../../backend/qa-agent/failureAnalysis/analysis.js';
import { AiOutputError } from '../../backend/ai/reportSchema.js';

const NEWLINE = String.fromCharCode(10);
const result = (o = {}) => ({
  status: 'failed',
  errorMessage: '',
  failedStep: 2,
  failedStepTitle: 'Heading shown',
  consoleErrors: [],
  failedRequests: [],
  testCaseId: 'case-1',
  ...o,
});
const codes = (signals) => signals.map((s) => s.code);
const answer = (o = {}) =>
  JSON.stringify({
    classification: 'product_defect',
    confidence: 'high',
    summary: 'The heading is missing.',
    evidence: [{ fact: 'Step 2 failed.', source: 'failed_step' }],
    causes: [{ hypothesis: 'The heading was renamed.', basedOn: 'The error.' }],
    recommendation: 'Report it.',
    ...o,
  });
const available = new Set(['failed_step', 'error', 'test_case', 'signals']);

test.describe('QA Agent failure analysis', () => {
  test('QF-U01: signals come from the error, the browser evidence and the history', () => {
    const missing = computeSignals(result({ errorMessage: `Error: element(s) not found${NEWLINE}waiting for getByRole('heading')` }), [], null);
    expect(codes(missing)).toEqual(['element-not-found', 'first-run']);
    expect(missing[0].suggests).toBe('product_defect');

    const ambiguous = computeSignals(result({ errorMessage: 'strict mode violation: getByText resolved to 2 elements' }), [], null);
    expect(codes(ambiguous)).toContain('ambiguous-element');
    expect(codes(ambiguous)).not.toContain('element-not-found');

    const noisy = computeSignals(
      result({
        status: 'timed_out',
        consoleErrors: [{ type: 'pageerror', message: 'TypeError' }, { type: 'console', message: 'x' }],
        failedRequests: [{ method: 'GET', url: 'http://localhost/api/a', status: 500 }, { method: 'GET', url: 'http://localhost/b', status: 0 }],
      }),
      [{ status: 'passed', runKey: 'RUN-001' }, { status: 'failed', failedStep: 2, runKey: 'RUN-002' }],
      { caseStep: 0 }
    );
    expect(codes(noisy)).toEqual(['test-timeout', 'setup-step', 'page-errors', 'console-errors', 'server-errors', 'network-failures', 'passed-elsewhere', 'repeated-failure']);
    expect(noisy.find((s) => s.code === 'passed-elsewhere').text).toContain('RUN-001');
  });

  test('QF-U02: the failure signature ignores changing numbers and values but not the step', () => {
    const a = failureSignature(result({ errorMessage: 'Timed out 5000ms waiting for "Save 12"' }));
    const b = failureSignature(result({ errorMessage: 'Timed out 7000ms waiting for "Save 99"' }));
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(failureSignature(result({ errorMessage: 'Timed out 5000ms waiting for "Save 12"', failedStepTitle: 'Other step' }))).not.toBe(a);
    expect(failureSignature(result({ errorMessage: 'Timed out', testCaseId: 'case-2' }))).not.toBe(failureSignature(result({ errorMessage: 'Timed out' })));
  });

  test('QF-U03: a valid analysis passes; facts citing evidence that was not provided are removed', () => {
    const ok = validateAnalysis(answer(), { available, signals: [{ suggests: 'product_defect' }] });
    expect(ok).toMatchObject({ classification: 'product_defect', confidence: 'high', removed: [] });

    const ungrounded = validateAnalysis(
      answer({ evidence: [{ fact: 'Step 2 failed.', source: 'failed_step' }, { fact: 'The console shows a TypeError.', source: 'console' }, { fact: 'Red banner.', source: 'screenshot' }] }),
      { available, signals: [] }
    );
    expect(ungrounded.evidence).toEqual([{ fact: 'Step 2 failed.', source: 'failed_step' }]);
    expect(ungrounded.removed).toHaveLength(2);
  });

  test('QF-U04: confidence drops to low when nothing supports the classification', () => {
    const contradicts = validateAnalysis(answer({ classification: 'flaky' }), { available, signals: [{ suggests: 'product_defect' }, { suggests: 'unknown' }] });
    expect(contradicts.confidence).toBe('low');
    const onlyUnknown = validateAnalysis(answer({ classification: 'flaky' }), { available, signals: [{ suggests: 'unknown' }] });
    expect(onlyUnknown.confidence).toBe('high');
    const noEvidence = validateAnalysis(answer({ evidence: [{ fact: 'x', source: 'network' }] }), { available, signals: [] });
    expect(noEvidence.confidence).toBe('low');
  });

  test('QF-U05: wrong structure is rejected', () => {
    const fails = (text) => expect(() => validateAnalysis(text, { available, signals: [] })).toThrow(AiOutputError);
    fails('{"classification": ');
    fails('[]');
    fails(answer({ classification: 'bug' }));
    fails(answer({ confidence: 'very' }));
    fails(answer({ summary: '' }));
    fails(answer({ evidence: 'none' }));
    fails(answer({ evidence: [{ fact: 'x', source: 'rumour' }] }));
    fails(answer({ recommendation: 'x'.repeat(801) }));
  });
});
