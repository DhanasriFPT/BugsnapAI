// HTTP handlers for the AI QA Agent's CI/CD pipelines (/api/qa-agent/ci/*). Logic: services/qaCiService.js.
import * as qaCiService from '../services/qaCiService.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');

// POST /api/qa-agent/ci/pipelines — 202 with the new pipeline; 200 with { duplicate: true } when already received.
export async function startPipeline(req, res) {
  noStore(res);
  const { pipeline, duplicate } = await qaCiService.startPipeline(req.body);
  res.status(duplicate ? 200 : 202).location(`/api/qa-agent/ci/pipelines/${pipeline.id}`).json({ ...pipeline, duplicate });
}

export async function listPipelines(req, res) {
  noStore(res);
  res.json(await qaCiService.listPipelines(req.query));
}

export async function getPipeline(req, res) {
  noStore(res);
  res.json(await qaCiService.getPipeline(req.params.id));
}

export async function cancelPipeline(req, res) {
  noStore(res);
  res.json(await qaCiService.cancelPipeline(req.params.id));
}

export async function recordPublication(req, res) {
  noStore(res);
  res.json(await qaCiService.recordPublication(req.params.id, req.body));
}

export async function getPipelineReport(req, res) {
  noStore(res);
  res.json((await qaCiService.exportPipelineReport(req.params.id, 'json')).report);
}

export async function exportPipelineReport(req, res) {
  const { body, type, fileName } = await qaCiService.exportPipelineReport(req.params.id, req.params.format);
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${fileName}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // An HTML report opened from the API must not run anything.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.send(body);
}

export async function getBundle(req, res) {
  noStore(res);
  res.json(await qaCiService.exportBundle(req.params.id));
}

export async function importBundle(req, res) {
  noStore(res);
  const { pipeline, imported } = await qaCiService.importBundle(req.body);
  res.status(imported ? 201 : 200).json({ ...pipeline, imported });
}

export async function getDashboard(req, res) {
  noStore(res);
  res.json(await qaCiService.getCiDashboard());
}

export async function getSettings(req, res) {
  noStore(res);
  res.json(qaCiService.describeSettings());
}

// GET /api/qa-agent/ci/catalog — downloads qa/catalog.json (approved tests to commit).
export async function exportCatalog(req, res) {
  const { catalog, excluded } = await qaCiService.exportCatalog();
  res.set({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': 'attachment; filename="catalog.json"',
    'Cache-Control': 'no-store',
    'X-Catalog-Excluded': String(excluded.length),
  });
  res.send(`${JSON.stringify(catalog, null, 2)}\n`);
}

export async function previewCatalog(req, res) {
  noStore(res);
  const { catalog, excluded } = await qaCiService.exportCatalog();
  res.json({ features: catalog.features.length, testCases: catalog.testCases.length, automated: catalog.testCases.filter((c) => c.automation).length, excluded });
}

export async function importCatalog(req, res) {
  noStore(res);
  res.status(201).json(await qaCiService.importCatalog(req.body));
}

export async function syncFromGithub(req, res) {
  noStore(res);
  res.json(await qaCiService.syncFromGithub());
}
