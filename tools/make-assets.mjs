// One-off asset build (not deployed). Sources live in ref/ (gitignored).
//   ref/base-night.png (1024x1536) -> assets/base-night.webp  512x768, quality 0.9 (Chromium canvas encoder)
//   ref/girl.png       (1024x1536) -> assets/girl.webp        crop 374x1280+326+124, lossless (ImageMagick)
// Run: node tools/make-assets.mjs
import { readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REF = path.join(ROOT, 'ref'), OUT = path.join(ROOT, 'assets');

async function findPlaywright() {
  try { return await import('playwright'); } catch {}
  const npx = path.join(homedir(), '.npm', '_npx');
  for (const d of existsSync(npx) ? await readdir(npx) : []) {
    const p = path.join(npx, d, 'node_modules', 'playwright', 'index.mjs');
    if (existsSync(p)) { const pw = await import(pathToFileURL(p).href); if (existsSync(pw.chromium.executablePath())) return pw; }
  }
  throw new Error('Playwright not found');
}

const pw = await findPlaywright();
const browser = await pw.chromium.launch();
const page = await browser.newPage();
const b64 = (await readFile(path.join(REF, 'base-night.png'))).toString('base64');
const webp = await page.evaluate(async (src) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + src; await img.decode();
  const c = document.createElement('canvas'); c.width = 512; c.height = 768;
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, 512, 768);
  return c.toDataURL('image/webp', 0.9).split(',')[1];
}, b64);
await browser.close();
await writeFile(path.join(OUT, 'base-night.webp'), Buffer.from(webp, 'base64'));

// The girl is keyed by thresholds, so it stays lossless; only the crop is stored (origin 326,124 in the original).
execFileSync('magick', [path.join(REF, 'girl.png'), '-crop', '374x1280+326+124', '+repage', '-define', 'webp:lossless=true', path.join(OUT, 'girl.webp')]);

for (const f of ['base-night.webp', 'girl.webp']) console.log(f, (await stat(path.join(OUT, f))).size, 'bytes');
