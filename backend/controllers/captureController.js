import * as captureService from '../services/captureService.js';

const screenshotUrl = (id) => `/api/captures/${id}/screenshot`;

// Full capture, plus the screenshot URL (an API detail).
function toResponse(record) {
  return {
    ...record,
    screenshot: { ...record.screenshot, url: screenshotUrl(record.id) },
  };
}

// GET /api/captures
export async function listCaptures(req, res) {
  const summaries = await captureService.listCaptures();
  res.json({ captures: summaries.map((summary) => ({ ...summary, screenshotUrl: screenshotUrl(summary.id) })) });
}

// POST /api/captures
export async function createCapture(req, res) {
  const record = await captureService.createCapture(req.body);
  res.status(201).location(`/api/captures/${record.id}`).json(toResponse(record));
}

// GET /api/captures/:id
export async function getCapture(req, res) {
  const record = await captureService.getCapture(req.params.id);
  res.json(toResponse(record));
}

// PUT /api/captures/:id — updates the editable fields that are sent.
export async function updateCapture(req, res) {
  const record = await captureService.updateCapture(req.params.id, req.body);
  res.json(toResponse(record));
}

// DELETE /api/captures/:id
export async function deleteCapture(req, res) {
  await captureService.deleteCapture(req.params.id);
  res.status(204).end();
}

// GET /api/captures/:id/screenshot
export async function getCaptureScreenshot(req, res) {
  const { directory, fileName, mimeType } = await captureService.getScreenshotFile(req.params.id);
  res.set({
    'Content-Type': mimeType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600',
  });
  // `root` limits sendFile to the screenshots folder. (Passing a full path would
  // also make sendFile reject folders that start with a dot, like .test-storage.)
  res.sendFile(fileName, { root: directory });
}
