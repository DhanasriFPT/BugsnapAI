// Builds the health status from real runtime values (no hardcoded data).
import config from '../config/env.js';
import { checkDatabase } from '../db/pool.js';
import { isGeminiConfigured } from '../ai/geminiClient.js';
import { isJiraConfigured } from '../jira/oauth.js';
import { isFlowPilotConfigured } from '../flowpilot/client.js';

export async function getHealthStatus() {
  const database = await checkDatabase();
  return {
    // "degraded": the API is running, but the database is not reachable.
    status: database.status === 'connected' ? 'ok' : 'degraded',
    service: 'bugsnap-ai-backend',
    environment: config.nodeEnv,
    // The reason stays in the server log; clients only see connected/unavailable.
    database: { status: database.status, ...(database.latencyMs !== undefined && { latencyMs: database.latencyMs }) },
    // Whether AI analysis can run (the API key itself is never shown).
    ai: { configured: isGeminiConfigured(), model: config.gemini.model || null },
    // Whether Jira can be connected (no IDs, secrets or tokens).
    jira: { configured: isJiraConfigured() },
    // Whether FlowPilot settings are present (never the account or password).
    flowpilot: { configured: isFlowPilotConfigured() },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  };
}
