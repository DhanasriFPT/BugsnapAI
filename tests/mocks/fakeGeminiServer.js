// A FAKE Gemini API for deterministic tests (no real AI, no API key, no cost).
//
// The backend uses the real @google/genai SDK pointed at this server
// (GEMINI_BASE_URL=http://localhost:5199), so the SDK's request building,
// error handling, retries and timeouts are all exercised for real.
//
// Behaviour is chosen by a tag in the capture title, e.g. "Checkout [mock:rate-limit]":
//   (none)        valid report built from the evidence
//   slow          valid report after 1.5 s (loading indicator / duplicate requests)
//   invalid-json  text that is not JSON
//   bad-schema    JSON with a wrong severity and missing fields
//   ungrounded    valid report that also claims facts from evidence that was not sent
//   rate-limit    HTTP 429 RESOURCE_EXHAUSTED with RetryInfo 30s
//   unavailable   HTTP 503 UNAVAILABLE (every attempt)
//   flaky         HTTP 503 on the first attempt, then success (tests the SDK retry)
//   timeout       answers after 10 s (longer than the backend's test timeout)
//   blocked       HTTP 200 but the prompt was blocked for safety
//   auth          HTTP 403 PERMISSION_DENIED
//   invalid-key   HTTP 400 INVALID_ARGUMENT, reason API_KEY_INVALID (what real Gemini sends for a wrong key)
//   model         HTTP 404 NOT_FOUND
//
// QA Agent test design prompts (FEATURE_JSON) choose behaviour by a tag in the FEATURE name:
//   (none)        analysis + scenarios + one case per acceptance criterion (+ a negative case)
//   slow          the same after 1.5 s
//   invalid-json / bad-schema / rate-limit / unavailable  as above
//   untraceable   cases reference AC-99 and INVENTED-REF (must be removed and flagged)
//   duplicates    two cases with the same title, and one repeating an existing case
// Regeneration prompts (TEST_CASES_JSON) return every case rewritten, keeping its caseKey.
//
// Requirement inference prompts (COMMIT_CHANGE_JSON, fully automatic commit mode) choose behaviour by a
// tag in the COMMIT SUBJECT:
//   (none)            two criteria: the Dashboard heading is shown (passes when automated), and a
//                     check tagged [mock:fail-run] [mock:analysis-product-defect] (fails, and its
//                     failure analysis says product defect, so the agent creates a bug)
//   no-behaviour      no criteria, with a reason (nothing a user could observe)
//   invalid-inference text that is not JSON
//
// GET /__requests returns the requests received (for redaction/prompt tests).
// POST /__rate-limits [{ match, retryDelay }] queues quota refusals: the next request whose prompt
// contains `match` gets HTTP 429 RESOURCE_EXHAUSTED with that RetryInfo delay (each entry is used once,
// in order). Matching on text unique to one test keeps parallel tests from being refused by mistake.
import http from 'node:http';

const PORT = Number(process.env.FAKE_GEMINI_PORT) || 5199;
const requests = []; // last 200 requests
const rateLimits = []; // queued quota refusals: { match, retryDelay }
const attemptsByTitle = new Map(); // for "flaky"

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function sendGoogleError(res, status, googleStatus, message, details) {
  send(res, status, { error: { code: status, message, status: googleStatus, ...(details && { details }) } });
}

function sendText(res, text) {
  send(res, 200, {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 304, totalTokenCount: 1116 },
    modelVersion: 'fake-gemini-001',
  });
}

// Pulls the evidence JSON out of the prompt, like a model would read it.
function readEvidence(promptText) {
  const match = /<<<EVIDENCE_JSON\n([\s\S]*?)\nEVIDENCE_JSON>>>/.exec(promptText);
  return match ? JSON.parse(match[1]) : null;
}

function buildReport(evidence, { ungrounded = false } = {}) {
  const bug = evidence.bugReportFromTester;
  const errors = evidence.javascriptErrors.items;
  const facts = [
    { fact: `The tester reported: ${bug.description.slice(0, 200)}`, source: 'description' },
    { fact: `The bug was captured on ${evidence.page.url}`, source: 'page' },
    ...errors.slice(0, 3).map((e) => ({ fact: `JavaScript error: ${e.message.slice(0, 200)}`, source: 'javascript_errors' })),
  ];
  if (ungrounded) {
    facts.push({ fact: 'The screenshot shows a red error banner.', source: 'screenshot' });
    if (errors.length === 0) facts.push({ fact: 'A TypeError was thrown.', source: 'javascript_errors' });
  }
  return {
    title: `Draft: ${bug.title.replace(/\s*\[mock:[a-z-]+\]/, '')}`.slice(0, 150),
    summary: errors.length
      ? `The page ${evidence.page.url} shows a problem and ${errors.length} JavaScript error(s) were recorded.`
      : `The tester reports a problem on ${evidence.page.url}. No JavaScript errors were recorded.`,
    evidenceSufficiency: errors.length ? 'sufficient' : 'limited',
    observedEvidence: facts,
    possibleCauses: errors.length
      ? [{ hypothesis: 'The page script may be reading data that has not loaded yet.', confidence: 'medium', basedOn: 'The recorded JavaScript error.' }]
      : [],
    reproductionSteps: [`Open ${evidence.page.url}`, 'Repeat the action described by the tester.'],
    expectedResult: bug.expectedResult || 'Not provided in the evidence.',
    actualResult: bug.actualResult || 'Not provided in the evidence.',
    severitySuggestion: errors.length ? 'high' : 'medium',
    severityReason: errors.length ? 'A JavaScript error stops the feature from working.' : 'A feature is affected; impact is unclear.',
    missingInformation: bug.expectedResult ? [] : ['The expected result'],
  };
}

// ---------- QA Agent test design ----------

function readBlock(promptText, name) {
  const match = new RegExp(`<<<${name}\\n([\\s\\S]*?)\\n${name}>>>`).exec(promptText);
  return match ? JSON.parse(match[1]) : null;
}

const cleanName = (name) => name.replace(/\s*\[mock:[a-z-]+\]/, '');

function fakeCase(feature, { scenarioRef, title, refs, type = 'ui', destructive = false, manual = false, tags = [] }) {
  return {
    ...(scenarioRef && { scenarioRef }),
    module: cleanName(feature.name).split(/\s+/)[0] || 'Feature',
    title,
    description: `Checks: ${title}`,
    preconditions: ['The application is running', 'The tester is on the home page'],
    testData: [{ name: 'email', value: 'user@example.test' }],
    steps: [`Open the ${cleanName(feature.name)} page`, `Perform: ${title}`, 'Observe the result'],
    expectedResult: `${title} behaves as the requirement states.`,
    priority: tags.includes('smoke') ? 'high' : 'medium',
    severity: 'medium',
    testType: type,
    tags,
    automationFeasibility: manual ? 'manual_required' : 'automatable',
    manualReason: manual ? 'Needs a real email inbox.' : '',
    requirementRefs: refs,
    destructive,
  };
}

function buildTestDesign(context, scenario) {
  const { feature, existingTestCases } = context;
  const criteria = feature.acceptanceCriteria.length
    ? feature.acceptanceCriteria
    : [{ id: feature.requirements ? 'REQUIREMENTS' : 'DESCRIPTION', text: feature.requirements || feature.description }];
  const existingTitles = new Set(existingTestCases.map((c) => c.title.toLowerCase()));
  const scenarios = [];
  const testCases = [];
  criteria.forEach((criterion, i) => {
    const ref = `S-${i + 1}`;
    const refs = scenario === 'untraceable' ? ['AC-99', 'INVENTED-REF'] : [criterion.id];
    scenarios.push({ ref, type: 'functional', title: `Covers ${criterion.id}`, traceTo: refs, requiresReview: false, reviewReason: '' });
    const title = `Verify ${criterion.id}: ${criterion.text}`.slice(0, 200);
    if (!existingTitles.has(title.toLowerCase())) testCases.push(fakeCase(feature, { scenarioRef: ref, title, refs, tags: i === 0 ? ['smoke'] : [] }));
  });
  const negRef = `S-${criteria.length + 1}`;
  scenarios.push({ ref: negRef, type: 'negative', title: 'Invalid input is rejected', traceTo: [criteria[0].id], requiresReview: true, reviewReason: 'The requirements do not say which error message to show.' });
  const negTitle = `Reject invalid input for ${cleanName(feature.name)}`.slice(0, 200);
  if (!existingTitles.has(negTitle.toLowerCase())) {
    testCases.push(fakeCase(feature, { scenarioRef: negRef, title: negTitle, refs: [criteria[0].id], type: 'api', manual: true }));
  }
  if (testCases.length === 0) {
    testCases.push(fakeCase(feature, { scenarioRef: 'S-1', title: `Extra check ${existingTestCases.length + 1} for ${cleanName(feature.name)}`, refs: [criteria[0].id] }));
  }
  if (scenario === 'duplicates') {
    testCases.push({ ...testCases[0], description: 'Same check again.' });
    if (existingTestCases[0]) testCases.push(fakeCase(feature, { scenarioRef: 'S-1', title: existingTestCases[0].title, refs: [criteria[0].id] }));
  }
  return {
    analysis: {
      summary: `${cleanName(feature.name)}: ${criteria.length} acceptance criteria to verify.`,
      businessRules: criteria.map((c) => c.text).slice(0, 15),
      validationRules: ['Required fields must be filled in.'],
      apiBehaviour: context.codeImpact.relatedApis.slice(0, 3).map((api) => `${api} responds as before.`),
      uiBehaviour: ['Errors are shown next to the field.'],
      openQuestions: ['Which error message is shown for invalid input?'],
      suggestedEdgeCases: ['Very long input values.'],
    },
    scenarios,
    testCases,
  };
}

async function handleTestDesign(req, res, promptText, record) {
  const context = readBlock(promptText, 'FEATURE_JSON');
  const cases = readBlock(promptText, 'TEST_CASES_JSON');
  const scenario = /\[mock:([a-z-]+)\]/.exec(context.feature.name)?.[1] || 'success';
  record(scenario, context.feature.name);
  switch (scenario) {
    case 'invalid-json':
      return sendText(res, 'Here are your test cases: [{"title": ');
    case 'bad-schema':
      return sendText(res, JSON.stringify({ analysis: { summary: 'x' }, scenarios: [], testCases: [{ title: 'x', priority: 'urgent' }] }));
    case 'rate-limit':
      return sendGoogleError(res, 429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.', [
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' },
      ]);
    case 'unavailable':
      return sendGoogleError(res, 503, 'UNAVAILABLE', 'The model is overloaded. Please try again later.');
    case 'slow':
      await sleep(1500);
      break;
    default:
  }
  if (cases) {
    const testCases = cases.map((c) => ({
      caseKey: c.caseKey,
      ...fakeCase(context.feature, {
        title: `${c.title.replace(/^Rewritten: /, '')}`.replace(/^/, 'Rewritten: ').slice(0, 200),
        refs: c.requirementRefs?.length ? c.requirementRefs : ['DESCRIPTION'],
      }),
      description: context.instructions ? `Rewritten following: ${context.instructions}`.slice(0, 2000) : 'Rewritten.',
    }));
    return sendText(res, JSON.stringify({ testCases }));
  }
  return sendText(res, JSON.stringify(buildTestDesign(context, scenario)));
}

// ---------- QA Agent automation (step plans) ----------
// Tags in the TEST CASE title choose the plan:
//   (none)      open "/", check the "Dashboard" heading (only if the page snapshot sent shows it),
//               call GET /api/health and check its body. API test cases: only the API steps.
//   fail-run    also expects a heading that does not exist (a real failure when run)
//   no-plan     automatable: false
//   bad-plan    a plan that leaves the application (must be rejected by BugSnap)
//   mutating    creates a feature through POST /api/qa-agent/features (needs approval to run)

const planStep = (o) => ({ caseStep: 1, description: 'Step', action: '', targetBy: '', targetRole: '', targetName: '', value: '', key: '', path: '', method: '', body: '', expectedStatus: 0, ...o });

function buildPlan(testCase, snapshots) {
  const tag = /\[mock:([a-z-]+)\]/.exec(testCase.title)?.[1] || '';
  if (tag === 'no-plan') return { caseKey: testCase.caseKey, automatable: false, reason: 'Needs a real email inbox.', steps: [] };
  if (tag === 'bad-plan') {
    return {
      caseKey: testCase.caseKey,
      automatable: true,
      reason: '',
      steps: [planStep({ action: 'goto', path: 'https://attacker.example/steal' }), planStep({ action: 'expectUrl', path: '/' })],
    };
  }
  const api = [
    planStep({ caseStep: 2, description: 'Call the health API', action: 'apiRequest', method: 'GET', path: '/api/health', expectedStatus: 200 }),
    planStep({ caseStep: 3, description: 'The API reports ok', action: 'expectResponseText', value: '"status":"ok"' }),
  ];
  let steps = [];
  if (testCase.testType !== 'api') {
    const home = snapshots.find((page) => page.path === '/');
    if (!home?.snapshot?.includes('heading "Dashboard"')) {
      return { caseKey: testCase.caseKey, automatable: false, reason: 'The page snapshot of "/" was not provided.', steps: [] };
    }
    steps.push(
      planStep({ description: 'Open the dashboard', action: 'goto', path: '/' }),
      planStep({ description: 'The dashboard heading is shown', action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'Dashboard' })
    );
  }
  steps.push(...api);
  if (tag === 'fail-run') {
    steps.push(planStep({ caseStep: 3, description: 'A heading that does not exist', action: 'expectVisible', targetBy: 'role', targetRole: 'heading', targetName: 'This heading does not exist' }));
  }
  if (tag === 'mutating') {
    steps.unshift(
      planStep({ caseStep: 0, description: 'Create a feature', action: 'apiRequest', method: 'POST', path: '/api/qa-agent/features', body: '{"name":"Created by automation"}', expectedStatus: 201 })
    );
  }
  return { caseKey: testCase.caseKey, automatable: true, reason: '', steps };
}

async function handleGenerate(req, res, body) {
  const promptText = (body.contents || []).flatMap((c) => c.parts || []).map((p) => p.text || '').join('\n');
  const limit = rateLimits.findIndex((r) => promptText.includes(r.match));
  if (limit >= 0) {
    const [{ match, retryDelay }] = rateLimits.splice(limit, 1);
    requests.unshift({ receivedAt: new Date().toISOString(), path: req.url, apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']), scenario: 'queued-rate-limit', title: match, body });
    return sendGoogleError(res, 429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.', [
      { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
    ]);
  }
  if (promptText.includes('<<<AUTOMATION_JSON')) {
    const context = readBlock(promptText, 'AUTOMATION_JSON');
    const title = context.testCases.map((c) => c.title).join(' | ');
    requests.unshift({ receivedAt: new Date().toISOString(), path: req.url, apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']), scenario: 'automation', title, body });
    requests.length = Math.min(requests.length, 200);
    if (title.includes('[mock:invalid-plan-json]')) return sendText(res, '{"testCases": [');
    return sendText(res, JSON.stringify({ testCases: context.testCases.map((c) => buildPlan(c, context.pageSnapshots)) }));
  }
  if (promptText.includes('<<<FAILURE_JSON')) {
    // Failure analysis: deterministic, from BugSnap's own signals. Tags in the test case title:
    // [mock:invalid-analysis] broken JSON · [mock:analysis-test-issue] classify as a test issue ·
    // [mock:analysis-product-defect] classify as a product defect ·
    // [mock:ungrounded-analysis] add a fact citing console output that was not provided.
    const context = readBlock(promptText, 'FAILURE_JSON');
    const title = context.testCase.title;
    requests.unshift({ receivedAt: new Date().toISOString(), path: req.url, apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']), scenario: 'failure-analysis', title, body });
    requests.length = Math.min(requests.length, 200);
    if (title.includes('[mock:invalid-analysis]')) return sendText(res, '{"classification": ');
    const suggested = context.signals.map((s) => s.suggests).find((s) => s !== 'unknown') || 'unknown';
    const classification = title.includes('[mock:analysis-test-issue]')
      ? 'test_issue'
      : title.includes('[mock:analysis-product-defect]')
        ? 'product_defect'
        : suggested;
    const evidence = [
      { fact: `The test failed at ${context.result.failedStep || 'an unknown step'}.`, source: 'failed_step' },
      { fact: context.result.error.split('\n')[0] || 'No error message.', source: 'error' },
      { fact: `Expected: ${context.testCase.expectedResult}`, source: 'test_case' },
    ];
    if (title.includes('[mock:ungrounded-analysis]')) evidence.push({ fact: 'The console shows a TypeError.', source: 'console' });
    return sendText(
      res,
      JSON.stringify({
        classification,
        confidence: 'medium',
        summary: `Mock analysis: ${context.testCase.caseKey} failed; the signals point to ${classification.replace('_', ' ')}.`,
        evidence,
        causes: [{ hypothesis: 'The expected element or text is not on the page.', basedOn: 'The error message.' }],
        recommendation: classification === 'test_issue' ? 'Fix the failing step of the automation.' : 'Report the defect to the developers.',
      })
    );
  }
  if (promptText.includes('<<<COMMIT_CHANGE_JSON')) {
    const context = readBlock(promptText, 'COMMIT_CHANGE_JSON');
    const subject = context.commit.subject || '';
    const scenario = /\[mock:([a-z-]+)\]/.exec(subject)?.[1] || 'success';
    requests.unshift({ receivedAt: new Date().toISOString(), path: req.url, apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']), scenario: `inference-${scenario}`, title: subject, body });
    requests.length = Math.min(requests.length, 200);
    if (scenario === 'invalid-inference') return sendText(res, '{"summary": ');
    const none = scenario === 'no-behaviour';
    return sendText(
      res,
      JSON.stringify({
        summary: `Mock inference: ${context.changedFiles.length} changed file(s), ${context.diff.length} diff(s) read.`,
        requirements: none ? '' : 'The dashboard keeps showing its main heading after this change.',
        acceptanceCriteria: none
          ? []
          : ['The dashboard shows the Dashboard heading', 'The dashboard shows a heading that does not exist [mock:fail-run] [mock:analysis-product-defect]'],
        testingScope: none ? '' : 'The dashboard home page.',
        openQuestions: none ? [] : ['Which other pages does the change affect?'],
        noBehaviourReason: none ? 'Only internal refactoring: nothing a user or API client could observe.' : '',
        confidence: 'medium',
      })
    );
  }
  if (promptText.includes('<<<FEATURE_JSON')) {
    return handleTestDesign(req, res, promptText, (scenario, title) => {
      requests.unshift({ receivedAt: new Date().toISOString(), path: req.url, apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']), scenario, title, body });
      requests.length = Math.min(requests.length, 200);
    });
  }
  const evidence = readEvidence(promptText);
  const title = evidence?.bugReportFromTester?.title || '';
  const scenario = /\[mock:([a-z-]+)\]/.exec(title)?.[1] || 'success';

  requests.unshift({
    receivedAt: new Date().toISOString(),
    path: req.url,
    apiKeyHeaderPresent: Boolean(req.headers['x-goog-api-key']),
    scenario,
    title,
    body,
  });
  requests.length = Math.min(requests.length, 200);

  switch (scenario) {
    case 'slow':
      await sleep(1500);
      return sendText(res, JSON.stringify(buildReport(evidence)));
    case 'invalid-json':
      return sendText(res, 'Sure! Here is your bug report: {"title": "Checkout broken", ');
    case 'bad-schema':
      return sendText(res, JSON.stringify({ title: 'Checkout broken', summary: 'x', severitySuggestion: 'urgent' }));
    case 'ungrounded':
      return sendText(res, JSON.stringify(buildReport(evidence, { ungrounded: true })));
    case 'rate-limit':
      return sendGoogleError(res, 429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota.', [
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' },
      ]);
    case 'unavailable':
      return sendGoogleError(res, 503, 'UNAVAILABLE', 'The model is overloaded. Please try again later.');
    case 'flaky': {
      const attempt = (attemptsByTitle.get(title) || 0) + 1;
      attemptsByTitle.set(title, attempt);
      if (attempt === 1) return sendGoogleError(res, 503, 'UNAVAILABLE', 'Temporarily unavailable.');
      return sendText(res, JSON.stringify(buildReport(evidence)));
    }
    case 'timeout':
      await sleep(10_000);
      return sendText(res, JSON.stringify(buildReport(evidence)));
    case 'blocked':
      return send(res, 200, { promptFeedback: { blockReason: 'SAFETY' }, modelVersion: 'fake-gemini-001' });
    case 'auth':
      return sendGoogleError(res, 403, 'PERMISSION_DENIED', 'API key not valid.');
    case 'invalid-key':
      return sendGoogleError(res, 400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [
        { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' },
      ]);
    case 'model':
      return sendGoogleError(res, 404, 'NOT_FOUND', 'models/fake is not found for API version v1beta.');
    default:
      return sendText(res, JSON.stringify(buildReport(evidence)));
  }
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', async () => {
    try {
      if (req.method === 'GET' && req.url === '/') return send(res, 200, { fakeGemini: true });
      if (req.method === 'GET' && req.url === '/__requests') return send(res, 200, requests);
      if (req.method === 'POST' && req.url === '/__rate-limits') {
        const entries = JSON.parse(raw || '[]');
        for (const { match, retryDelay = '30s' } of entries) if (typeof match === 'string' && match) rateLimits.push({ match, retryDelay });
        return send(res, 200, { queued: rateLimits.length });
      }
      if (req.method === 'POST' && /^\/v1beta\/models\/[^/]+:generateContent$/.test(req.url)) {
        return await handleGenerate(req, res, JSON.parse(raw || '{}'));
      }
      return sendGoogleError(res, 404, 'NOT_FOUND', `Fake Gemini has no route ${req.method} ${req.url}`);
    } catch (error) {
      if (!res.headersSent) sendGoogleError(res, 500, 'INTERNAL', `Fake Gemini error: ${error.message}`);
    }
  });
});

server.listen(PORT, () => console.log(`[fake-gemini] listening on http://localhost:${PORT}`));
