// AI analysis when GEMINI_API_KEY / GEMINI_MODEL are not set.
import { test, expect } from '@playwright/test';
import { startBackend } from './helpers.js';
import { buildCapture } from '../helpers/captureData.js';

test('AI-18: without GEMINI_API_KEY and GEMINI_MODEL, analysis explains how to configure it', async () => {
  // Empty values override anything in backend/.env (dotenv never overwrites set variables).
  const server = await startBackend({ port: 5105, env: { GEMINI_API_KEY: '', GEMINI_MODEL: '' } });
  try {
    const health = await (await fetch(`${server.url}/api/health`)).json();
    expect(health.ai).toEqual({ configured: false, model: null });

    const created = await (
      await fetch(`${server.url}/api/captures`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildCapture({ title: 'Not configured check' })),
      })
    ).json();
    const response = await fetch(`${server.url}/api/captures/${created.id}/analyze`, { method: 'POST' });

    expect(response.status).toBe(503);
    expect((await response.json()).error).toEqual({
      code: 'AI_NOT_CONFIGURED',
      message: 'AI analysis is not configured. Set GEMINI_API_KEY and GEMINI_MODEL in backend/.env, then restart the backend.',
    });
    await fetch(`${server.url}/api/captures/${created.id}`, { method: 'DELETE' });
  } finally {
    await server.stop();
  }
});

test('AI-19: the API key is never exposed by the API', async () => {
  const key = 'secret-gemini-key-should-never-leak-9876';
  const server = await startBackend({ port: 5106, env: { GEMINI_API_KEY: key, GEMINI_MODEL: 'some-model' } });
  try {
    const health = await (await fetch(`${server.url}/api/health`)).text();
    expect(health).not.toContain(key);
    expect(JSON.parse(health).ai).toEqual({ configured: true, model: 'some-model' });
    expect(server.output()).not.toContain(key);
  } finally {
    await server.stop();
  }
});
