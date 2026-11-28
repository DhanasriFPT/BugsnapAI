// Builds a one-page test summary (test-summary/index.html) from Playwright's JSON
// results (test-summary/results.json, written by every `npm test` run).
//
//   npm test              → runs the tests and writes results.json
//   npm run test:summary  → writes test-summary/index.html and prints the totals
//
// Tests are grouped by the Milestone 8 testing areas, plus Jira (Milestone 9). No dependencies;
// every name and error message is HTML-escaped.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'test-summary');
const RESULTS = path.join(OUT_DIR, 'results.json');

const AREAS = [
  '1. Chrome extension',
  '2. Bug capture',
  '3. Dashboard',
  '4. Backend and database',
  '5. Gemini AI',
  '6. Reports',
  '7. End-to-end workflow',
  '8. Jira integration (hidden, kept)',
  '9. FlowPilot integration',
];

// Which testing area a test belongs to (by file, and by test ID for shared files).
function areaOf(file, title) {
  const name = path.basename(file);
  if (/(^|[\\/])flowpilot[\\/]/.test(file) || name === 'flowpilot.spec.js') return AREAS[8]; // tests/flowpilot + unit/flowpilot.spec.js
  if (/(^|[\\/])jira[\\/]/.test(file) || name === 'jira.spec.js') return AREAS[7]; // tests/jira + unit/jira.spec.js
  if (name === 'workflow.spec.js') return AREAS[6];
  if (['extension.spec.js', 'manifest.spec.js', 'urlUtils.spec.js', 'real-sites.spec.js'].includes(name)) return AREAS[0];
  if (['capture.spec.js', 'formValidation.spec.js', 'environment.spec.js', 'page-info.spec.js', 'pageMetadata.spec.js', 'suggestions.spec.js'].includes(name)) return AREAS[1];
  if (['analysis.spec.js', 'ai.spec.js', 'ai-config.spec.js'].includes(name)) return AREAS[4];
  if (name === 'reports.spec.js') return AREAS[5];
  if (name === 'dashboard.spec.js') {
    if (/^S6-/.test(title)) return AREAS[4];
    if (/^S[78]-/.test(title)) return AREAS[5];
    return AREAS[2];
  }
  if (['frontend.spec.js', 'visual.spec.js', 'navigation.spec.js'].includes(name)) return AREAS[2];
  if (name === 'boundaries.spec.js') return /^R-/.test(title) ? AREAS[5] : AREAS[3];
  return AREAS[3]; // health, captures, db/*
}

// Playwright's per-test outcome → our label.
const OUTCOME = { expected: 'passed', unexpected: 'failed', skipped: 'skipped', flaky: 'flaky' };

function collectTests(suite, describePath, tests) {
  const title = suite.title && !suite.title.endsWith('.js') ? [...describePath, suite.title] : describePath;
  for (const spec of suite.specs || []) {
    for (const test of spec.tests || []) {
      const results = test.results || [];
      const last = results[results.length - 1];
      tests.push({
        file: spec.file || suite.file || '',
        describe: title.join(' › '),
        title: spec.title,
        project: test.projectName,
        outcome: OUTCOME[test.status] || test.status,
        durationMs: results.reduce((sum, r) => sum + (r.duration || 0), 0),
        retries: Math.max(0, results.length - 1),
        error: last?.error?.message || last?.errors?.[0]?.message || '',
      });
    }
  }
  for (const child of suite.suites || []) collectTests(child, title, tests);
}

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
// Error messages contain terminal colour codes.
const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');
const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
const pct = (part, total) => (total ? Math.round((part / total) * 1000) / 10 : 0);

function count(tests) {
  const c = { total: tests.length, passed: 0, failed: 0, skipped: 0, flaky: 0 };
  for (const t of tests) c[t.outcome] = (c[t.outcome] || 0) + 1;
  return c;
}

function donut(c) {
  const r = 52;
  const circumference = 2 * Math.PI * r;
  const executed = c.total || 1;
  let offset = 0;
  const arcs = [
    ['passed', c.passed],
    ['flaky', c.flaky],
    ['failed', c.failed],
    ['skipped', c.skipped],
  ]
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => {
      const length = (n / executed) * circumference;
      const arc = `<circle class="arc arc-${kind}" r="${r}" cx="70" cy="70" stroke-dasharray="${length} ${circumference - length}" stroke-dashoffset="${-offset}"/>`;
      offset += length;
      return arc;
    })
    .join('');
  return `<svg viewBox="0 0 140 140" class="donut" role="img" aria-label="${c.passed} of ${c.total} tests passed">
    <circle class="arc-track" r="${r}" cx="70" cy="70"/>${arcs}
    <text x="70" y="68" class="donut-value">${pct(c.passed + c.flaky, c.total)}%</text>
    <text x="70" y="88" class="donut-label">passed</text></svg>`;
}

function render({ tests, stats, generatedAt }) {
  const c = count(tests);
  const executed = tests.filter((t) => t.outcome !== 'skipped');
  const avg = executed.length ? executed.reduce((s, t) => s + t.durationMs, 0) / executed.length : 0;
  const byArea = AREAS.map((area) => ({ area, tests: tests.filter((t) => t.area === area) }));
  const projects = [...new Set(tests.map((t) => t.project))];
  const failed = tests.filter((t) => t.outcome === 'failed' || t.outcome === 'flaky');
  const verdict = c.failed > 0 ? ['bad', `${c.failed} failed`] : ['good', 'All executed tests passed'];

  const card = (label, value, note = '', tone = '') =>
    `<div class="card"><p class="card-label">${label}</p><p class="card-value ${tone}">${value}</p>${note ? `<p class="card-note">${note}</p>` : ''}</div>`;

  const bar = (cc) => `<div class="bar" aria-hidden="true">
      <span class="seg seg-passed" style="flex:${cc.passed}"></span><span class="seg seg-flaky" style="flex:${cc.flaky}"></span>
      <span class="seg seg-failed" style="flex:${cc.failed}"></span><span class="seg seg-skipped" style="flex:${cc.skipped}"></span></div>`;

  const areaRows = byArea
    .map(({ area, tests: at }) => {
      const ac = count(at);
      return `<tr><th scope="row">${escapeHtml(area)}</th><td>${ac.total}</td><td class="good">${ac.passed}</td>
        <td class="${ac.failed ? 'bad' : ''}">${ac.failed}</td><td class="muted">${ac.skipped}</td><td class="bar-cell">${bar(ac)}</td></tr>`;
    })
    .join('');

  const projectCards = projects
    .map((project) => {
      const pc = count(tests.filter((t) => t.project === project));
      return `<div class="suite ${pc.failed ? 'suite-bad' : ''}"><div class="suite-head"><p class="suite-name">${escapeHtml(project)}</p>
        <span class="chip">${pc.total} tests</span></div>
        <p class="suite-counts"><span class="good">✓ ${pc.passed}</span> <span class="${pc.failed ? 'bad' : 'muted'}">✗ ${pc.failed}</span>
        <span class="muted">○ ${pc.skipped}</span></p></div>`;
    })
    .join('');

  const failedList = failed.length
    ? failed
        .map(
          (t) => `<li><p><strong>${escapeHtml(t.title)}</strong> <span class="chip">${escapeHtml(t.project)}</span>
          <span class="chip chip-${t.outcome}">${t.outcome}</span></p><p class="muted">${escapeHtml(t.file)}</p>
          <pre>${escapeHtml(stripAnsi(t.error).slice(0, 1500))}</pre></li>`
        )
        .join('')
    : '<li class="muted">None.</li>';

  const details = byArea
    .map(
      ({ area, tests: at }) => `<details><summary>${escapeHtml(area)} <span class="muted">(${at.length})</span></summary>
      <table class="tests"><thead><tr><th>Test</th><th>Project</th><th>Result</th><th>Time</th></tr></thead><tbody>
      ${at
        .map(
          (t) => `<tr><td>${escapeHtml(t.title)}<br><span class="muted small">${escapeHtml([t.file, t.describe].filter(Boolean).join(' · '))}</span></td>
          <td>${escapeHtml(t.project)}</td><td><span class="chip chip-${t.outcome}">${t.outcome}</span></td><td>${seconds(t.durationMs)}</td></tr>`
        )
        .join('')}</tbody></table></details>`
    )
    .join('');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>BugSnap AI Test Summary</title>
<style>
:root{--bg:#f4f5f7;--surface:#fff;--text:#172b4d;--muted:#5e6c84;--border:#dfe1e6;--primary:#0c66e4;--good:#1f845a;--bad:#c9372c;--warn:#a54800;--skip:#8590a2;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#1d2125;--surface:#22272b;--text:#dee4ea;--muted:#9fadbc;--border:#38414a;--primary:#579dff;--good:#4bce97;--bad:#f87168;--warn:#fea362;--skip:#738496;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1200px;margin:0 auto;padding:24px 16px 48px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px}
h1{margin:0;font-size:24px;color:var(--primary)}h2{margin:0 0 12px;font-size:17px}
.meta{margin:0;color:var(--muted);font-size:13px;text-align:right}
.verdict{display:inline-block;margin-top:6px;padding:3px 12px;border-radius:999px;font-weight:700;font-size:13px}
.verdict.good{background:color-mix(in srgb,var(--good) 15%,transparent);color:var(--good)}.verdict.bad{background:color-mix(in srgb,var(--bad) 15%,transparent);color:var(--bad)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:16px}
.card,.panel{background:var(--surface);border:1px solid var(--border);border-radius:12px}
.card{padding:14px 16px;text-align:center}.card-label{margin:0;color:var(--muted);font-size:13px}
.card-value{margin:4px 0 0;font-size:28px;font-weight:700;font-variant-numeric:tabular-nums}.card-note{margin:0;color:var(--muted);font-size:12px}
.good{color:var(--good)}.bad{color:var(--bad)}.warn{color:var(--warn)}.muted{color:var(--muted)}.small{font-size:12px}
.grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:16px;margin-bottom:16px}
.panel{padding:18px 20px;min-width:0}
.donut{display:block;width:180px;margin:8px auto}.arc,.arc-track{fill:none;stroke-width:16;transform:rotate(-90deg);transform-origin:70px 70px}
.arc-track{stroke:var(--border)}.arc-passed{stroke:var(--good)}.arc-failed{stroke:var(--bad)}.arc-flaky{stroke:var(--warn)}.arc-skipped{stroke:var(--skip)}
.donut-value{font-size:24px;font-weight:700;text-anchor:middle;fill:var(--text)}.donut-label{font-size:12px;text-anchor:middle;fill:var(--muted)}
.legend{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;margin:0;padding:0;list-style:none;font-size:13px}
.legend span{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px}
.suites{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.suite{border:1px solid var(--border);border-left:4px solid var(--good);border-radius:8px;padding:10px 12px}.suite-bad{border-left-color:var(--bad)}
.suite-head{display:flex;justify-content:space-between;gap:8px;align-items:center}.suite-name{margin:0;font-weight:700}.suite-counts{margin:6px 0 0;font-size:13px}
.chip{display:inline-block;padding:1px 8px;border-radius:999px;background:var(--bg);color:var(--muted);font-size:12px;white-space:nowrap}
.chip-passed{color:var(--good)}.chip-failed{color:var(--bad)}.chip-flaky{color:var(--warn)}
.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:8px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}thead th{color:var(--muted);font-weight:600;font-size:13px}
td{font-variant-numeric:tabular-nums}.bar-cell{width:30%;min-width:120px}
.bar{display:flex;height:10px;border-radius:999px;overflow:hidden;background:var(--border)}
.seg-passed{background:var(--good)}.seg-failed{background:var(--bad)}.seg-flaky{background:var(--warn)}.seg-skipped{background:var(--skip)}
.failures{margin:0;padding:0;list-style:none}.failures li{padding:10px 0;border-bottom:1px solid var(--border)}.failures p{margin:0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:8px;border-radius:6px;font-size:12px}
details{border-top:1px solid var(--border);padding:8px 0}summary{cursor:pointer;font-weight:600;padding:4px 0}
.tests td:first-child{overflow-wrap:anywhere}
@media (max-width:760px){.grid{grid-template-columns:1fr}.meta{text-align:left}}
</style></head>
<body><main>
<header><div><h1>BugSnap AI · Test Summary</h1><span class="verdict ${verdict[0]}">${verdict[1]}</span></div>
<p class="meta">Run started ${escapeHtml(stats.startTime ? new Date(stats.startTime).toLocaleString() : 'unknown')}<br>
Run duration ${seconds(stats.duration || 0)} · Page generated ${escapeHtml(generatedAt.toLocaleString())}</p></header>

<section class="cards" aria-label="Totals">
${card('Total tests', c.total)}
${card('Passed', c.passed, `${pct(c.passed, c.total)}%`, 'good')}
${card('Failed', c.failed, `${pct(c.failed, c.total)}%`, c.failed ? 'bad' : '')}
${card('Flaky', c.flaky, 'passed on retry', c.flaky ? 'warn' : '')}
${card('Skipped', c.skipped, `${pct(c.skipped, c.total)}%`, 'muted')}
${card('Avg. test time', seconds(avg))}
${card('Run duration', seconds(stats.duration || 0))}
</section>

<div class="grid">
<section class="panel" aria-labelledby="dist"><h2 id="dist">Test distribution</h2>${donut(c)}
<ul class="legend"><li><span style="background:var(--good)"></span>Passed ${c.passed}</li><li><span style="background:var(--bad)"></span>Failed ${c.failed}</li>
<li><span style="background:var(--warn)"></span>Flaky ${c.flaky}</li><li><span style="background:var(--skip)"></span>Skipped ${c.skipped}</li></ul></section>
<section class="panel" aria-labelledby="proj"><h2 id="proj">Test projects</h2><div class="suites">${projectCards}</div></section>
</div>

<section class="panel" aria-labelledby="areas" style="margin-bottom:16px"><h2 id="areas">Testing areas</h2>
<div class="table-wrap"><table><thead><tr><th>Area</th><th>Tests</th><th>Passed</th><th>Failed</th><th>Skipped</th><th>Result</th></tr></thead>
<tbody>${areaRows}</tbody></table></div></section>

<section class="panel" aria-labelledby="fails" style="margin-bottom:16px"><h2 id="fails">Failed and flaky tests</h2><ul class="failures">${failedList}</ul></section>

<section class="panel" aria-labelledby="all"><h2 id="all">All tests</h2>${details}</section>
</main></body></html>`;
}

if (!fs.existsSync(RESULTS)) {
  console.error(`No results found at ${path.relative(ROOT, RESULTS)}. Run "npm test" first.`);
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(RESULTS, 'utf8'));
const tests = [];
for (const suite of data.suites || []) collectTests(suite, [], tests);
for (const t of tests) t.area = areaOf(t.file, t.title);

fs.writeFileSync(path.join(OUT_DIR, 'index.html'), render({ tests, stats: data.stats || {}, generatedAt: new Date() }));
const c = count(tests);
console.log(`Tests: ${c.total} · passed ${c.passed} · failed ${c.failed} · flaky ${c.flaky} · skipped ${c.skipped}`);
for (const area of AREAS) {
  const ac = count(tests.filter((t) => t.area === area));
  console.log(`  ${area.padEnd(26)} ${String(ac.total).padStart(3)} tests · ${ac.passed} passed · ${ac.failed} failed · ${ac.skipped} skipped`);
}
console.log(`Summary page: ${path.relative(ROOT, path.join(OUT_DIR, 'index.html'))}`);
process.exit(c.failed > 0 ? 1 : 0);
