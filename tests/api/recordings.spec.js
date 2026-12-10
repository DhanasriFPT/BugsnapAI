// Instant Replay recordings API: POST/GET/DELETE /api/captures/:id/recording and the video stream.
// Uses a real Chrome MediaRecorder WebM (VP8, 1280x720) from tests/fixtures/recordings.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { buildCapture, UUID_PATTERN } from '../helpers/captureData.js';
import { TEST_STORAGE_DIR } from '../../playwright.config.js';

const SAMPLE = fs.readFileSync(path.resolve('tests/fixtures/recordings/sample.webm'));
const RECORDINGS_DIR = path.join(TEST_STORAGE_DIR, 'uploads', 'recordings');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const webmHeaders = (extra = {}) => ({
  'Content-Type': 'video/webm',
  'X-Recording-Duration-Ms': '4000',
  ...extra,
});

async function createCapture(request) {
  const response = await request.post('/api/captures', { data: buildCapture({ title: 'Recording test bug' }) });
  expect(response.status()).toBe(201);
  return (await response.json()).id;
}

async function upload(request, captureId, { data = SAMPLE, headers = webmHeaders() } = {}) {
  return request.post(`/api/captures/${captureId}/recording`, { data, headers });
}

function filesOnDisk() {
  return fs.existsSync(RECORDINGS_DIR) ? fs.readdirSync(RECORDINGS_DIR) : [];
}

// Serial: some tests count the files in the recordings folder, and only this file creates recordings.
test.describe.configure({ mode: 'serial' });

test.describe('Recordings API', () => {
  test('REC-API-01: uploading a WebM attaches it to the capture', async ({ request }) => {
    const captureId = await createCapture(request);
    const startedAt = '2026-12-10T10:00:00.000Z';
    const endedAt = '2026-12-10T10:00:04.000Z';
    const response = await upload(request, captureId, {
      headers: webmHeaders({ 'X-Recording-Started-At': startedAt, 'X-Recording-Ended-At': endedAt }),
    });

    expect(response.status()).toBe(201);
    expect(response.headers()['location']).toBe(`/api/captures/${captureId}/recording`);
    const body = await response.json();
    expect(body).toMatchObject({
      captureId,
      mimeType: 'video/webm',
      sizeBytes: SAMPLE.length,
      durationMs: 4000,
      width: 1280,
      height: 720,
      codec: 'V_VP8',
      recordedFrom: startedAt,
      recordedUntil: endedAt,
      processingStatus: 'ready',
      url: `/api/captures/${captureId}/recording/video`,
      downloadUrl: `/api/captures/${captureId}/recording/video?download=1`,
    });
    expect(body.id).toMatch(UUID_PATTERN);
    expect(body.fileName).toBeUndefined(); // the name on disk is never exposed
    expect(filesOnDisk()).toContain(`${body.id}.webm`);
  });

  test('REC-API-02: GET capture and GET recording return the metadata', async ({ request }) => {
    const captureId = await createCapture(request);
    const before = await (await request.get(`/api/captures/${captureId}`)).json();
    expect(before.recording).toBeNull();

    const uploaded = await (await upload(request, captureId)).json();
    const capture = await (await request.get(`/api/captures/${captureId}`)).json();
    expect(capture.recording).toMatchObject({ id: uploaded.id, durationMs: 4000, url: uploaded.url });

    const recording = await request.get(`/api/captures/${captureId}/recording`);
    expect(recording.status()).toBe(200);
    expect((await recording.json()).id).toBe(uploaded.id);
  });

  test('REC-API-03: the video streams with Range support and downloads as an attachment', async ({ request }) => {
    const captureId = await createCapture(request);
    await upload(request, captureId);

    const full = await request.get(`/api/captures/${captureId}/recording/video`);
    expect(full.status()).toBe(200);
    expect(full.headers()['content-type']).toContain('video/webm');
    expect(full.headers()['accept-ranges']).toBe('bytes');
    expect(Buffer.compare(await full.body(), SAMPLE)).toBe(0);

    const partial = await request.get(`/api/captures/${captureId}/recording/video`, { headers: { Range: 'bytes=0-99' } });
    expect(partial.status()).toBe(206);
    expect(partial.headers()['content-range']).toBe(`bytes 0-99/${SAMPLE.length}`);
    expect((await partial.body()).length).toBe(100);

    const download = await request.get(`/api/captures/${captureId}/recording/video?download=1`);
    expect(download.status()).toBe(200);
    expect(download.headers()['content-disposition']).toContain(`bugsnap-recording-${captureId}.webm`);
  });

  test('REC-API-04: a non-WebM content type is rejected with 415', async ({ request }) => {
    const captureId = await createCapture(request);
    const response = await upload(request, captureId, { headers: { 'Content-Type': 'video/mp4', 'X-Recording-Duration-Ms': '4000' } });
    expect(response.status()).toBe(415);
    expect((await response.json()).error.code).toBe('RECORDING_TYPE_NOT_SUPPORTED');
  });

  test('REC-API-05: an empty body is rejected with 400', async ({ request }) => {
    const captureId = await createCapture(request);
    const response = await upload(request, captureId, { data: Buffer.alloc(0) });
    expect(response.status()).toBe(400);
    expect((await response.json()).error.code).toBe('RECORDING_EMPTY');
  });

  test('REC-API-06: corrupt and truncated videos are rejected with 422 and nothing is stored', async ({ request }) => {
    const captureId = await createCapture(request);
    const before = filesOnDisk().length;
    for (const data of [Buffer.from('this is not a video at all'), SAMPLE.subarray(0, 200), Buffer.alloc(4096, 7)]) {
      const response = await upload(request, captureId, { data });
      expect(response.status()).toBe(422);
      expect((await response.json()).error.code).toBe('RECORDING_INVALID');
    }
    expect(filesOnDisk().length).toBe(before);
    expect((await request.get(`/api/captures/${captureId}/recording`)).status()).toBe(404);
  });

  test('REC-API-07: a recording over the size limit is rejected with 413', async ({ request }) => {
    const captureId = await createCapture(request);
    const tooLarge = Buffer.alloc(51 * 1024 * 1024); // default MAX_RECORDING_MB is 50
    const response = await upload(request, captureId, { data: tooLarge });
    expect(response.status()).toBe(413);
    const body = await response.json();
    expect(body.error.code).toBe('RECORDING_TOO_LARGE');
    expect(body.error.message).toContain('50 MB');
  });

  test('REC-API-08: a second upload for the same capture is rejected with 409', async ({ request }) => {
    const captureId = await createCapture(request);
    expect((await upload(request, captureId)).status()).toBe(201);
    const response = await upload(request, captureId);
    expect(response.status()).toBe(409);
    expect((await response.json()).error.code).toBe('RECORDING_EXISTS');
  });

  test('REC-API-09: unknown captures, missing recordings and bad IDs', async ({ request }) => {
    expect((await upload(request, UNKNOWN_ID)).status()).toBe(404);
    expect((await upload(request, 'not-a-uuid')).status()).toBe(400);
    expect((await request.get(`/api/captures/${UNKNOWN_ID}/recording`)).status()).toBe(404);

    const captureId = await createCapture(request);
    const missing = await request.get(`/api/captures/${captureId}/recording`);
    expect(missing.status()).toBe(404);
    expect((await missing.json()).error.message).toContain('has no screen recording');
    expect((await request.get(`/api/captures/${captureId}/recording/video`)).status()).toBe(404);
    expect((await request.delete(`/api/captures/${captureId}/recording`)).status()).toBe(404);
  });

  test('REC-API-10: metadata headers are validated', async ({ request }) => {
    const captureId = await createCapture(request);
    const response = await upload(request, captureId, {
      headers: webmHeaders({
        'X-Recording-Duration-Ms': 'abc',
        'X-Recording-Started-At': 'yesterday-ish',
        'X-Recording-Width': '-5',
      }),
    });
    expect(response.status()).toBe(400);
    const fields = (await response.json()).error.details.map((detail) => detail.field);
    expect(fields).toEqual(expect.arrayContaining(['durationMs', 'recordedFrom', 'width']));
    expect((await request.get(`/api/captures/${captureId}/recording`)).status()).toBe(404);
  });

  test('REC-API-11: deleting the recording removes its row and file', async ({ request }) => {
    const captureId = await createCapture(request);
    const { id } = await (await upload(request, captureId)).json();
    expect(filesOnDisk()).toContain(`${id}.webm`);

    expect((await request.delete(`/api/captures/${captureId}/recording`)).status()).toBe(204);
    expect(filesOnDisk()).not.toContain(`${id}.webm`);
    expect((await request.get(`/api/captures/${captureId}/recording`)).status()).toBe(404);
    // The bug itself is kept, and a new recording can be attached afterwards.
    expect((await request.get(`/api/captures/${captureId}`)).status()).toBe(200);
    expect((await upload(request, captureId)).status()).toBe(201);
  });

  test('REC-API-12: deleting the capture also deletes its recording', async ({ request }) => {
    const captureId = await createCapture(request);
    const { id } = await (await upload(request, captureId)).json();

    expect((await request.delete(`/api/captures/${captureId}`)).status()).toBe(204);
    expect(filesOnDisk()).not.toContain(`${id}.webm`);
    expect((await request.get(`/api/captures/${captureId}/recording`)).status()).toBe(404);
  });
});
