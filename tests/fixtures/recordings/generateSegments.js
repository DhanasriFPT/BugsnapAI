// Regenerates segment-1/2/3.webm: three consecutive recordings made by Chromium's own
// MediaRecorder (VP8, the same muxer tab capture uses), rotated the way Instant Replay's
// rolling buffer rotates them (start the next recorder, then stop the previous one).
// Usage: node tests/fixtures/recordings/generateSegments.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const DIR = path.dirname(fileURLToPath(import.meta.url));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<canvas id="c" width="640" height="360"></canvas>');
const segments = await page.evaluate(async () => {
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  let frame = 0;
  const draw = setInterval(() => {
    frame += 1;
    ctx.fillStyle = `hsl(${(frame * 5) % 360} 70% 45%)`;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#fff';
    ctx.font = '48px sans-serif';
    ctx.fillText(`frame ${frame}`, 40, 200);
  }, 33);
  const stream = canvas.captureStream(15);
  const record = () => {
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 500_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    recorder.start(1000);
    return () =>
      new Promise((resolve) => {
        recorder.onstop = async () => resolve(Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())));
        recorder.stop();
      });
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = [];
  let stop = record();
  for (let i = 0; i < 3; i += 1) {
    await wait(2000);
    const next = i < 2 ? record() : null;
    results.push(await stop());
    stop = next;
  }
  clearInterval(draw);
  return results;
});
await browser.close();
segments.forEach((bytes, index) => {
  fs.writeFileSync(path.join(DIR, `segment-${index + 1}.webm`), Buffer.from(bytes));
  console.log(`segment-${index + 1}.webm: ${bytes.length} bytes`);
});
