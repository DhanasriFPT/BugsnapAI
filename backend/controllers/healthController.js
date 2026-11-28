// Controllers handle the HTTP request/response. Business logic lives in services.
import { getHealthStatus } from '../services/healthService.js';

// Always 200 while the API process runs; the body says whether the database is reachable.
export async function getHealth(req, res) {
  res.status(200).json(await getHealthStatus());
}
