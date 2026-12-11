#!/usr/bin/env node
// Detailed reports for GitHub Actions workflow runs (.github/workflows/qa-agent.yml).
//
//   node scripts/ci-report.js tests --results test-summary/results.json [--pdf <file>] [--summary]
//     The project's own Playwright test suite (unit, API, database, extension end to end, dashboard...):
//     every test with its result, failures with their error, flaky tests, totals per area.
//   node scripts/ci-report.js qa-agent --report qa-agent-results/report.json [--summary]
//     The QA Agent pipeline in full: build, change impact, every test result, failure analysis,
//     bugs (defect reports), quality gate rules, risks and recommendations.
//
// --summary appends the Markdown to the run's job summary ($GITHUB_STEP_SUMMARY; printed when it is not
// set). --pdf writes the same content as a PDF, printed by Playwright's Chromium (no new dependency).
// Every value from test names, errors and commits is escaped: nothing in them can change the page.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GitHub refuses a job summary over 1 MiB; stay well below it.
export const SUMMARY_LIMIT = 900 * 1024;

// ---------- helpers ----------

const ICON = { passed: '✅', failed: '❌', flaky: '⚠️', skipped: '⏭️', interrupted: '⛔', timedOut: '⏱️' };
const stripAnsi = (s) => String(s ?? '').replace(/\u001b\[[0-9;]*m/g, '');
/** Text for a Markdown table cell: one line, no pipes or HTML. */
export const cell = (s, max = 300) => {
  const text = stripAnsi(s).replace(/\s+/g, ' ').trim();
  return escapeHtml(text.length > max ? `${text.slice(0, max - 1)}…` : text).replace(/\|/g, '\\|');
};
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** A code block that a backtick fence inside the text cannot end early. */
const codeBlock = (s, maxLines = 15) => {
  const lines = stripAnsi(s).split('\n').slice(0, maxLines).join('\n').replace(/```/g, "'''");
  return ['```', lines, '```'];
};
const seconds = (ms) => `${((ms || 0) / 1000).toFixed(1)} s`;
const pct = (v) => (v === null || v === undefined ? 'N/A' : `${v}%`);

/** Cuts the Markdown at a line boundary below the job summary limit, saying so. */
export function fitSummary(markdown, limit = SUMMARY_LIMIT) {
  if (Buffer.byteLength(markdown) <= limit) return markdown;
  const note = '\n\n_The rest of this report did not fit in the job summary: see the PDF report of this run._\n';
  let cut = markdown.slice(0, limit - note.length - 1024);
  cut = cut.slice(0, cut.lastIndexOf('\n'));
  // Close an open <details> so the page stays readable.
  const open = (cut.match(/<details>/g) || []).length - (cut.match(/<\/details>/g) || []).length;
  return `${cut}${open > 0 ? '\n\n</details>'.repeat(open) : ''}${note}`;
}

// ---------- Playwright test suite ----------

const AREA_BY_DIR = {
  unit: 'Unit tests',
  api: 'Backend API',
  db: 'Database',
  e2e: 'Browser end to end (extension and dashboard)',
  jira: 'Jira integration',
  flowpilot: 'FlowPilot integration',
  ci: 'CI/CD pipeline',
};
export const areaOfFile = (file) => AREA_BY_DIR[String(file).replace(/\\/g, '/').replace(/^tests\//, '').split('/')[0]] || 'Other';

/**
 * Flattens Playwright's JSON report into one row per test (and project).
 * @returns {{ rows: object[], stats: object }}
 */
export function readPlaywrightResults(data) {
  const rows = [];
  const walk = (suite, file, titles) => {
    const f = suite.file || file;
    const path_ = suite.title && suite.title !== f ? [...titles, suite.title] : titles;
    for (const spec of suite.specs || []) {
      for (const t of spec.tests || []) {
        const results = t.results || [];
        const last = results[results.length - 1] || {};
        const status =
          t.status === 'expected' ? 'passed' : t.status === 'flaky' ? 'flaky' : t.status === 'skipped' ? 'skipped' : last.status === 'interrupted' ? 'interrupted' : 'failed';
        const error = results.map((r) => r.error?.message).filter(Boolean).pop() || '';
        rows.push({
          file: `tests/${String(f).replace(/\\/g, '/').replace(/^tests\//, '')}`,
          area: areaOfFile(f),
          project: t.projectName || '',
          suite: path_.filter((x) => !/\.(spec|test)\.[cm]?[jt]s$/.test(x)).join(' › '),
          title: spec.title,
          status,
          durationMs: results.reduce((sum, r) => sum + (r.duration || 0), 0),
          attempts: results.length,
          error: stripAnsi(error),
          skipReason: (t.annotations || []).filter((a) => a.type === 'skip').map((a) => a.description).filter(Boolean).join('; '),
        });
      }
    }
    for (const child of suite.suites || []) walk(child, f, path_);
  };
  for (const s of data.suites || []) walk(s, s.file, []);
  return { rows, stats: data.stats || {} };
}

export function countRows(rows) {
  const c = { total: rows.length, passed: 0, failed: 0, flaky: 0, skipped: 0, interrupted: 0 };
  for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
  return c;
}

const groupBy = (items, key) => {
  const map = new Map();
  for (const item of items) {
    const k = typeof key === 'function' ? key(item) : item[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(item);
  }
  return map;
};

export function testsMarkdown({ rows, stats }, { title = 'BugSnap AI test suite', pdfName = null } = {}) {
  const c = countRows(rows);
  const verdict = c.failed || c.interrupted ? 'FAILED' : c.total === 0 ? 'NO TESTS' : 'PASSED';
  const lines = [
    `## ${verdict === 'PASSED' ? '✅' : '❌'} ${title}: **${verdict}**`,
    '',
    `Run started ${stats.startTime ? new Date(stats.startTime).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'not recorded'} · ${((stats.duration || 0) / 60000).toFixed(1)} min · Playwright with real Chromium, backend and PostgreSQL`,
    '',
    '| Total | ✅ Passed | ❌ Failed | ⚠️ Flaky (passed on retry) | ⏭️ Skipped | ⛔ Interrupted |',
    '|---|---|---|---|---|---|',
    `| ${c.total} | ${c.passed} | ${c.failed} | ${c.flaky} | ${c.skipped} | ${c.interrupted} |`,
    '',
    '### Results by area',
    '',
    '| Area | Tests | Passed | Failed | Flaky | Skipped |',
    '|---|---|---|---|---|---|',
  ];
  for (const [area, list] of groupBy(rows, 'area')) {
    const a = countRows(list);
    lines.push(`| ${cell(area)} | ${a.total} | ${a.passed} | ${a.failed + a.interrupted} | ${a.flaky} | ${a.skipped} |`);
  }
  lines.push('');

  const failed = rows.filter((r) => r.status === 'failed' || r.status === 'interrupted');
  if (failed.length) {
    lines.push(`### ❌ Failed tests (${failed.length})`, '');
    for (const r of failed) {
      lines.push(`**${cell(r.title, 200)}** — \`${cell(r.file, 120)}\` (${cell(r.project, 40)}, ${r.attempts} attempt${r.attempts === 1 ? '' : 's'})`, '', ...codeBlock(r.error || 'No error message was recorded.'), '');
    }
  }
  const flaky = rows.filter((r) => r.status === 'flaky');
  if (flaky.length) {
    lines.push(`### ⚠️ Flaky tests: failed first, passed on retry (${flaky.length})`, '');
    for (const r of flaky) lines.push(`- ${cell(r.title, 200)} — \`${cell(r.file, 120)}\`: ${cell(r.error.split('\n')[0], 200)}`);
    lines.push('');
  }

  lines.push('### Every test', '');
  for (const [file, list] of groupBy(rows, 'file')) {
    const a = countRows(list);
    const mark = a.failed || a.interrupted ? '❌' : a.flaky ? '⚠️' : '✅';
    lines.push(
      '<details>',
      `<summary>${mark} ${escapeHtml(file)} — ${a.passed + a.flaky}/${a.total} passed${a.failed ? `, ${a.failed} failed` : ''}${a.skipped ? `, ${a.skipped} skipped` : ''}</summary>`,
      '',
      '| Result | Test | Project | Time |',
      '|---|---|---|---|'
    );
    for (const r of list) {
      const name = r.suite ? `${r.suite} › ${r.title}` : r.title;
      lines.push(`| ${ICON[r.status] || ''} ${r.status} | ${cell(name, 250)}${r.skipReason ? ` _(${cell(r.skipReason, 120)})_` : ''} | ${cell(r.project, 40)} | ${seconds(r.durationMs)} |`);
    }
    lines.push('', '</details>', '');
  }
  if (pdfName) lines.push(`📄 **PDF report:** artifact **${pdfName}** of this run (a single PDF file, not a zip).`, '');
  lines.push('_Interactive report with traces and screenshots: artifact **playwright-report** (open `index.html`)._', '');
  return lines.join('\n');
}

/** The same content as HTML, for the PDF. */
export function testsHtml({ rows, stats }, { title = 'BugSnap AI test suite' } = {}) {
  const c = countRows(rows);
  const verdict = c.failed || c.interrupted ? 'FAILED' : 'PASSED';
  const areaRows = [...groupBy(rows, 'area')]
    .map(([area, list]) => {
      const a = countRows(list);
      return `<tr><td>${escapeHtml(area)}</td><td>${a.total}</td><td class="passed">${a.passed + a.flaky}</td><td class="failed">${a.failed + a.interrupted}</td><td class="flaky">${a.flaky}</td><td class="skipped">${a.skipped}</td></tr>`;
    })
    .join('');
  const files = [...groupBy(rows, 'file')]
    .map(
      ([file, list]) => `<h2>${escapeHtml(file)} <span class="muted">(${escapeHtml(list[0].area)})</span></h2><table><tr><th style="width:64%">Test</th><th>Result</th><th>Project</th><th>Time</th></tr>${list
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.suite ? `${r.suite} › ${r.title}` : r.title)}${r.status === 'failed' || r.status === 'interrupted' || r.status === 'flaky' ? `<pre>${escapeHtml(r.error.split('\n').slice(0, 8).join('\n'))}</pre>` : ''}</td><td class="${r.status}">${r.status.toUpperCase()}${r.attempts > 1 ? ` (${r.attempts} attempts)` : ''}</td><td>${escapeHtml(r.project)}</td><td>${seconds(r.durationMs)}</td></tr>`
        )
        .join('')}</table>`
    )
    .join('');
  return page(
    title,
    `<h1>${escapeHtml(title)}: test report</h1>
<div class="muted">Run started ${escapeHtml(stats.startTime ? new Date(stats.startTime).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'not recorded')} · ${((stats.duration || 0) / 60000).toFixed(1)} min · Playwright with real Chromium, backend and PostgreSQL</div>
<p>Result: <span class="verdict ${verdict === 'PASSED' ? 'ok' : 'bad'}">${verdict}</span></p>
<div class="cards"><div class="card"><b>${c.total}</b>tests</div><div class="card"><b class="passed">${c.passed}</b>passed</div><div class="card"><b class="failed">${c.failed + c.interrupted}</b>failed</div><div class="card"><b class="flaky">${c.flaky}</b>flaky (passed on retry)</div><div class="card"><b class="skipped">${c.skipped}</b>skipped</div></div>
<h2>Results by area</h2><table><tr><th>Area</th><th>Tests</th><th>Passed</th><th>Failed</th><th>Flaky</th><th>Skipped</th></tr>${areaRows}</table>
${files}`
  );
}

// ---------- QA Agent pipeline ----------

const STATUS_ICON = { PASSED: '✅', FAILED: '❌', SKIPPED: '⏭️', BLOCKED: '⛔', NOT_RUN: '➖', passed: '✅', failed: '❌', blocked: '⛔', skipped: '⏭️', warning: '⚠️' };

export function qaAgentMarkdown(report) {
  const s = report?.sections;
  if (!s) return `## QA Agent pipeline: detailed report\n\n_No report was produced: ${cell(report?.pipeline?.errorMessage || 'the pipeline did not complete')}._\n`;
  const b = s.build;
  const e = s.execution;
  const ci = s.changeImpact;
  const lines = [
    `## 📋 QA Agent pipeline ${cell(report.pipeline?.pipelineKey || '')}: detailed report`,
    '',
    '### Build',
    '',
    '| Branch | Commit | Message | Author | Trigger | Mode | Environment |',
    '|---|---|---|---|---|---|---|',
    `| \`${cell(b.branch, 80)}\`${b.targetBranch ? ` → \`${cell(b.targetBranch, 80)}\`` : ''} | \`${cell(String(b.commitSha).slice(0, 7))}\` | ${cell(b.commitMessage, 120)} | ${cell(b.commitAuthor, 60)} | ${cell(b.trigger)} | ${cell(b.mode)} | ${cell(b.environment, 80)} |`,
    '',
    '### Change impact',
    '',
    `**${cell(ci.classification.primaryLabel)}** (${cell(ci.classification.confidence)} confidence) · risk **${cell(ci.risk?.level || 'unknown')}** · ${ci.changedFiles.total} changed file(s): ${ci.changedFiles.added.length} added, ${ci.changedFiles.modified.length} modified, ${ci.changedFiles.deleted.length} deleted, ${ci.changedFiles.renamed.length} renamed.`,
    '',
    `- **Features:** ${ci.modifiedFeatures.map((f) => `${cell(f.featureKey)} ${cell(f.name, 80)}`).join(', ') || 'none mapped'}${ci.uncertainFeatures.length ? ` · uncertain: ${ci.uncertainFeatures.map((f) => cell(f.featureKey)).join(', ')}` : ''}`,
    `- **Modules:** ${ci.impactedModules.map((m) => cell(m, 60)).join(', ') || 'none'}`,
    `- **APIs:** ${ci.impactedApis.map((a) => `\`${cell(a, 80)}\``).join(', ') || 'none'}`,
    `- **Pages:** ${ci.impactedPages.map((p) => `\`${cell(p, 80)}\``).join(', ') || 'none'}`,
    ...(ci.risk?.reasons?.length ? [`- **Risk reasons:** ${ci.risk.reasons.map((r) => cell(r, 150)).join('; ')}`] : []),
    '',
  ];
  const files = [...ci.changedFiles.added.map((f) => ['added', f]), ...ci.changedFiles.modified.map((f) => ['modified', f]), ...ci.changedFiles.deleted.map((f) => ['deleted', f]), ...ci.changedFiles.renamed.map((f) => ['renamed', f])];
  if (files.length) {
    lines.push('<details>', `<summary>Changed files (${files.length})</summary>`, '', ...files.map(([kind, f]) => `- ${kind}: \`${cell(typeof f === 'string' ? f : f.path || JSON.stringify(f), 200)}\``), '', '</details>', '');
  }

  const t = s.testCases;
  lines.push(
    '### Test cases',
    '',
    '| In scope | Automated | Manual | Newly generated (AI) | Approved by the agent | Waiting for approval |',
    '|---|---|---|---|---|---|',
    `| ${t.total} | ${t.automated} | ${t.manual} | ${t.newlyGenerated} | ${t.agentApproved} | ${t.pendingApproval} |`,
    ''
  );
  if (t.generation) lines.push(`AI generation: ${cell(t.generation.status)}: ${cell(t.generation.message, 300)}`, '');

  lines.push(
    '### Test execution',
    '',
    '| Total | ✅ Passed | ❌ Failed | ⏭️ Skipped | ⛔ Blocked | ➖ Not run | Pass % | Coverage |',
    '|---|---|---|---|---|---|---|---|',
    `| ${e.total} | ${e.passed} | ${e.failed} | ${e.skipped} | ${e.blocked} | ${e.notRun} | ${pct(e.passPercentage)} | ${pct(e.executionCoverage)} |`,
    ''
  );
  if (s.results.length) {
    lines.push('| Result | Test case | Title | Feature | Actual result | Time | Bug |', '|---|---|---|---|---|---|---|');
    for (const r of s.results) {
      lines.push(`| ${STATUS_ICON[r.status] || ''} ${r.status} | \`${cell(r.caseKey)}\` | ${cell(r.title, 150)} | ${cell(r.featureKey || '')} | ${cell(r.actual, 200)} | ${seconds(r.durationMs)} | ${cell(r.defect || '')} |`);
    }
    lines.push('');
  }

  if (s.failures.length) {
    lines.push(`### Failure analysis (${s.failures.length})`, '');
    for (const f of s.failures) {
      lines.push(
        `**\`${cell(f.caseKey)}\` ${cell(f.title, 150)}** — classified **${cell(f.classification)}**${f.confidence ? ` (${cell(f.confidence)} confidence)` : ''}${f.source ? `, by ${cell(f.source)}` : ''}`,
        '',
        ...(f.failedStep ? [`- Failed step: ${cell(f.failedStep, 200)}`] : []),
        `- Error: ${cell(f.error, 300)}`,
        `- Likely cause: ${cell(f.hypothesis, 400)}`,
        ...(f.recommendation ? [`- Recommendation: ${cell(f.recommendation, 300)}`] : []),
        ...(f.evidence.length ? [`- Evidence: ${f.evidence.map((x) => cell(x)).join(', ')}`] : []),
        ''
      );
    }
  }

  const d = s.defects;
  lines.push(`### Bugs (defect reports): ${d.total}`, '');
  if (d.total) {
    lines.push(
      `${d.drafts} draft · ${d.confirmed} created · ${d.duplicates} duplicate of an existing bug · ${d.critical} critical · ${d.high} high. Policy: ${cell(d.policy)}.`,
      '',
      '| Bug | Severity | State | Feature | Expected | Actual |',
      '|---|---|---|---|---|---|'
    );
    for (const x of d.items) {
      const state = x.autoCreate ? 'created by the agent when the dashboard imports this run' : x.state;
      lines.push(`| ${cell(x.title, 150)} | ${cell(x.severity)} | ${cell(state, 80)}${x.relatedBug ? ` (bug ${cell(x.relatedBug, 40)})` : ''} | ${cell(x.feature || '')} | ${cell(x.expected, 150)} | ${cell(x.actual, 200)} |`);
    }
    lines.push('');
  } else {
    lines.push('No bug: no failure was classified as a product defect.', '');
  }

  const g = s.gate;
  lines.push(`### Quality gate: ${STATUS_ICON[g.status] || ''} **${cell(g.status)}**`, '');
  if (g.rules?.length) {
    lines.push('| Rule | Result | Expected | Actual | Reason |', '|---|---|---|---|---|');
    for (const r of g.rules) lines.push(`| ${cell(r.name)} | ${STATUS_ICON[r.status] || ''} ${cell(r.status)} | ${cell(r.expected)} | ${cell(r.actual)} | ${cell(r.reason, 200)} |`);
    lines.push('');
  }
  if (g.requiredActions?.length) lines.push('**Required actions:**', ...g.requiredActions.map((a) => `- ${cell(typeof a === 'string' ? a : a.text || JSON.stringify(a), 300)}`), '');

  const a = s.assessment;
  lines.push('### Release readiness', '', `**${cell(a.recommendation, 300)}**`, '', `- What changed: ${cell(a.whatChanged, 300)}`, `- What was tested: ${cell(a.whatWasTested, 300)}`, `- Not tested: ${cell(a.notTested, 300)}`);
  if (a.risks?.length) lines.push('- Risks:', ...a.risks.map((r) => `  - ${cell(r, 300)}`));
  lines.push('');
  if (s.recommendations?.length) lines.push('### Recommendations', '', ...s.recommendations.map((r) => `- **${cell(r.area)}:** ${cell(r.text, 400)}${r.source && r.source !== 'rules' ? ` _(${cell(r.source)})_` : ''}`), '');
  return lines.join('\n');
}

// ---------- PDF ----------

function page(title, body) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{font-family:'Segoe UI',Arial,sans-serif;color:#1f2933;margin:0;font-size:10.5px}
h1{font-size:19px;margin:0 0 4px} h2{font-size:13px;margin:16px 0 6px;border-bottom:1px solid #d9e2ec;padding-bottom:3px}
.muted{color:#52606d;font-weight:normal}
.cards{display:flex;gap:8px;margin:8px 0}.card{border:1px solid #d9e2ec;border-radius:6px;padding:6px 12px;min-width:80px}.card b{display:block;font-size:17px}
.verdict{font-weight:700;padding:2px 10px;border-radius:4px;color:#fff}.verdict.ok{background:#2e7d32}.verdict.bad{background:#c62828}
table{width:100%;border-collapse:collapse;page-break-inside:auto}tr{page-break-inside:avoid}
th,td{border-bottom:1px solid #e4e7eb;padding:3px 6px;text-align:left;vertical-align:top}th{background:#f5f7fa;font-weight:600}
.passed{color:#2e7d32;font-weight:600}.failed,.interrupted{color:#c62828;font-weight:600}.flaky{color:#b26a00;font-weight:600}.skipped{color:#7b8794;font-weight:600}
pre{white-space:pre-wrap;margin:2px 0 0;color:#c62828;font-size:9.5px}
</style></head><body>${body}</body></html>`;
}

export async function writePdf(html, file) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage();
    await tab.setContent(html, { waitUntil: 'load' });
    await fs.promises.mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await tab.pdf({
      path: file,
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#7b8794">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
    });
  } finally {
    await browser.close();
  }
}

// ---------- command line ----------

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (key === 'summary') options.summary = true;
    else options[key] = rest[(i += 1)];
  }
  return options;
}

async function publish(markdown, summary) {
  const text = fitSummary(markdown);
  if (summary && process.env.GITHUB_STEP_SUMMARY) await fs.promises.appendFile(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  else console.log(text);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === 'tests') {
    const file = options.results || 'test-summary/results.json';
    if (!fs.existsSync(file)) {
      await publish(`## ❌ BugSnap AI test suite\n\n_No results: ${cell(file)} was not written (the test run did not start or crashed)._\n`, options.summary);
      process.exitCode = 1;
      return;
    }
    const parsed = readPlaywrightResults(JSON.parse(fs.readFileSync(file, 'utf8')));
    const pdfName = options.pdf ? path.basename(options.pdf) : null;
    await publish(testsMarkdown(parsed, { pdfName }), options.summary);
    if (options.pdf) {
      await writePdf(testsHtml(parsed), options.pdf);
      console.error(`[ci-report] PDF written: ${options.pdf}`);
    }
    const c = countRows(parsed.rows);
    console.error(`[ci-report] ${c.total} tests: ${c.passed} passed, ${c.failed} failed, ${c.flaky} flaky, ${c.skipped} skipped.`);
  } else if (options.command === 'qa-agent') {
    const file = options.report || 'qa-agent-results/report.json';
    const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    await publish(qaAgentMarkdown(report), options.summary);
  } else {
    throw new Error('Usage: node scripts/ci-report.js tests --results <json> [--pdf <file>] [--summary] | qa-agent --report <json> [--summary]');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[ci-report] ${error.message}`);
    process.exitCode = 1;
  });
}
