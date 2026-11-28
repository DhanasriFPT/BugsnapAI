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
// GET /__requests returns the requests received (for redaction/prompt tests).
import http from 'node:http';

const PORT = Number(process.env.FAKE_GEMINI_PORT) || 5199;
const requests = []; // last 200 requests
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

async function handleGenerate(req, res, body) {
  const promptText = (body.contents || []).flatMap((c) => c.parts || []).map((p) => p.text || '').join('\n');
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
