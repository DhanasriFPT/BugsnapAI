import * as flowpilotService from '../services/flowpilotService.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');

// GET /api/flowpilot/status — signs in (if needed) and checks account, permissions and project.
export async function getStatus(req, res) {
  noStore(res);
  res.json(await flowpilotService.getStatus());
}

// GET /api/captures/:id/flowpilot[?optional=true] — 204 instead of 404 when there is no report yet.
export async function getCaptureFlowPilot(req, res) {
  noStore(res);
  try {
    res.json(await flowpilotService.getCaptureFlowPilot(req.params.id));
  } catch (error) {
    if (req.query.optional === 'true' && error.code === 'REPORT_NOT_FOUND') return res.status(204).end();
    throw error;
  }
}

// POST /api/captures/:id/flowpilot — creates the Bug work item (body must say "confirm": true).
export async function submitBug(req, res) {
  noStore(res);
  res.status(201).json(await flowpilotService.submitBug(req.params.id, req.body));
}
