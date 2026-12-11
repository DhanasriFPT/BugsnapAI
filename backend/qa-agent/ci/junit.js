// CI/CD: JUnit XML of a pipeline's results, for GitHub and other CI tools that read JUnit.
//
// Mapping (nothing unexecuted is reported as passed):
//   passed                → <testcase>
//   failed / timed_out    → <testcase><failure>
//   error (could not run) → <testcase><error type="infrastructure">
//   skipped               → <testcase><skipped>
//   not run (left out)    → <testcase><skipped message="Not run: …">
// One <testsuite> per feature. Pure.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
// XML 1.0 forbids most control characters, even escaped.
const clean = (value) => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
export const escapeXml = (value) => clean(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
const seconds = (ms) => (Math.max(0, Number(ms) || 0) / 1000).toFixed(3);

/**
 * @param {{ name: string, timestamp: string, results: Array<{ caseKey: string, title: string, featureKey?: string,
 *           featureName?: string, status: string, durationMs?: number, errorMessage?: string, failedStepTitle?: string }>,
 *           notRun?: Array<{ caseKey: string, title: string, featureKey?: string, reason: string }> }} input
 */
export function renderJunit({ name, timestamp, results = [], notRun = [] }) {
  const suites = new Map();
  const suiteOf = (featureKey, featureName) => {
    const key = featureKey || 'UNASSIGNED';
    if (!suites.has(key)) suites.set(key, { name: featureName ? `${key} ${featureName}` : key, cases: [], tests: 0, failures: 0, errors: 0, skipped: 0, time: 0 });
    return suites.get(key);
  };
  for (const r of results) {
    const suite = suiteOf(r.featureKey, r.featureName);
    suite.tests += 1;
    suite.time += Number(r.durationMs) || 0;
    const open = `    <testcase classname="${escapeXml(suite.name)}" name="${escapeXml(`${r.caseKey}: ${r.title}`)}" time="${seconds(r.durationMs)}"`;
    const message = escapeXml((r.errorMessage || '').split('\n')[0].slice(0, 500));
    const detail = escapeXml([r.failedStepTitle ? `Failed step: ${r.failedStepTitle}` : '', r.errorMessage || ''].filter(Boolean).join('\n').slice(0, 8000));
    if (r.status === 'passed') suite.cases.push(`${open}/>`);
    else if (r.status === 'failed' || r.status === 'timed_out') {
      suite.failures += 1;
      suite.cases.push(`${open}>\n      <failure message="${message}" type="${r.status === 'timed_out' ? 'timeout' : 'assertion'}">${detail}</failure>\n    </testcase>`);
    } else if (r.status === 'skipped') {
      suite.skipped += 1;
      suite.cases.push(`${open}>\n      <skipped message="Skipped by Playwright"/>\n    </testcase>`);
    } else {
      suite.errors += 1;
      suite.cases.push(`${open}>\n      <error message="${message || 'Playwright could not run this test'}" type="infrastructure">${detail}</error>\n    </testcase>`);
    }
  }
  for (const c of notRun) {
    const suite = suiteOf(c.featureKey, null);
    suite.tests += 1;
    suite.skipped += 1;
    suite.cases.push(
      `    <testcase classname="${escapeXml(suite.name)}" name="${escapeXml(`${c.caseKey}: ${c.title}`)}" time="0.000">\n      <skipped message="${escapeXml(`Not run: ${c.reason}`.slice(0, 500))}"/>\n    </testcase>`
    );
  }
  const all = [...suites.values()];
  const sum = (field) => all.reduce((total, suite) => total + suite[field], 0);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${escapeXml(name)}" tests="${sum('tests')}" failures="${sum('failures')}" errors="${sum('errors')}" skipped="${sum('skipped')}" time="${seconds(sum('time'))}" timestamp="${escapeXml(timestamp)}">`,
  ];
  for (const suite of all) {
    lines.push(
      `  <testsuite name="${escapeXml(suite.name)}" tests="${suite.tests}" failures="${suite.failures}" errors="${suite.errors}" skipped="${suite.skipped}" time="${seconds(suite.time)}" timestamp="${escapeXml(timestamp)}">`,
      ...suite.cases,
      '  </testsuite>'
    );
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
}
