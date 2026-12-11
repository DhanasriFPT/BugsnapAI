import * as reproductionService from '../services/reproductionService.js';

// GET /api/captures/:id/reproductions
export async function listReproductions(req, res) {
  res.json({ attempts: await reproductionService.listAttempts(req.params.id) });
}

// POST /api/captures/:id/reproductions
export async function createReproduction(req, res) {
  res.status(201).json(await reproductionService.recordAttempt(req.params.id, req.body));
}

// PUT /api/captures/:id/reproductions/:attemptId — changes only the fields sent (e.g. in_progress → success).
export async function updateReproduction(req, res) {
  res.json(await reproductionService.updateAttempt(req.params.id, req.params.attemptId, req.body));
}

// DELETE /api/captures/:id/reproductions/:attemptId — removes a mistaken entry.
export async function deleteReproduction(req, res) {
  await reproductionService.deleteAttempt(req.params.id, req.params.attemptId);
  res.status(204).end();
}
