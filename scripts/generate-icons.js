// Generates the PNG icons Chrome needs (16, 32, 48, 128 px) from icons/icon.svg.
// Chrome toolbar icons must be PNG, so we rasterise the SVG with Playwright's Chromium.
// Run with: npm run icons
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ICONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../chrome-extension/icons'
);
const SIZES = [16, 32, 48, 128];

const svg = fs.readFileSync(path.join(ICONS_DIR, 'icon.svg'), 'utf8');
const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const browser = await chromium.launch();
try {
  for (const size of SIZES) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}</style>` +
        `<img src="${svgDataUrl}" width="${size}" height="${size}" style="display:block">`
    );
    const outputFile = path.join(ICONS_DIR, `icon${size}.png`);
    await page.screenshot({ path: outputFile, omitBackground: true });
    await page.close();
    console.log(`Created ${path.relative(process.cwd(), outputFile)}`);
  }
} finally {
  await browser.close();
}
