// Paris Night self-check (not deployed). Run: node tools/check.mjs
// Serves the repo through Playwright request routing (no server process), then:
//  - screenshots ?t=0, ?t=3, ?t=8, ?t=10 and live runs into tools/shots/ (--preview also rewrites preview.png)
//  - asserts t=0 near-black, t=3 lamps lit + tower dark, t=8 tower bright
//  - reports p50/p95 frame time of the live run
import { readFile, mkdir, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'tools', 'shots');
const ORIGIN = 'http://paris.test';

async function findPlaywright() {
  try { return await import('playwright'); } catch {}
  const npx = path.join(homedir(), '.npm', '_npx');
  const dirs = existsSync(npx) ? await readdir(npx) : [];
  for (const d of dirs) {
    const p = path.join(npx, d, 'node_modules', 'playwright', 'index.mjs');
    if (!existsSync(p)) continue;
    const pw = await import(pathToFileURL(p).href);
    if (existsSync(pw.chromium.executablePath())) return pw;
  }
  throw new Error('Playwright not found: npx playwright install chromium');
}

const PREVIEW = process.argv.includes('--preview');
const TYPES = { '.html': 'text/html', '.png': 'image/png', '.webp': 'image/webp', '.js': 'text/javascript', '.md': 'text/plain' };
async function serve(page) {
  await page.route(ORIGIN + '/**', async (route) => {
    let p = decodeURIComponent(new URL(route.request().url()).pathname);
    if (p === '/__host.html') return route.fulfill({ status: 200, contentType: 'text/html', body: '<body style="margin:0;background:#000"><iframe id="f" src="/index.html" style="width:0;height:0;border:0"></iframe></body>' });
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !existsSync(file)) return route.fulfill({ status: 404, body: 'nf' });
    route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: await readFile(file) });
  });
}

// Mean / max luminance of a frame-space box (frame = 1024x1536 design space) in a screenshot.
async function measure(page, png, boxes) {
  return page.evaluate(async ({ b64, boxes }) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    // image coords -> screenshot px through the canvas rect and the scene frame (sky band above the image)
    const r = document.getElementById('v').getBoundingClientRect(), f = paris.frame, dpr = img.width / innerWidth;
    const s = r.width / 1024 * dpr, ox = r.left * dpr, oy = (r.top + f.oy / f.hd * r.height) * dpr;
    const out = {};
    for (const [k, box] of Object.entries(boxes)) {
      const [x0, y0, x1, y1] = box === 'all' ? [0, -f.oy, 1024, f.hd - f.oy] : box;
      const px = Math.round(ox + x0 * s), py = Math.round(oy + y0 * s), w = Math.max(1, Math.round((x1 - x0) * s)), h = Math.max(1, Math.round((y1 - y0) * s));
      const d = x.getImageData(px, py, w, h).data; let sum = 0, mx = 0;
      for (let i = 0; i < d.length; i += 4) { const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; sum += l; if (l > mx) mx = l; }
      out[k] = { mean: +(sum / (d.length / 4)).toFixed(4), max: +mx.toFixed(3) };
    }
    return out;
  }, { b64: png.toString('base64'), boxes });
}

// Pixels differing by more than 8/255 in any channel (determinism checks require 0).
async function diffCount(page, a, b) {
  return page.evaluate(async ([x, y]) => {
    const load = async (b64) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const [p, q] = [await load(x), await load(y)]; if (p.length !== q.length) return -1;
    let n = 0; for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) > 8 || Math.abs(p[i + 1] - q[i + 1]) > 8 || Math.abs(p[i + 2] - q[i + 2]) > 8) n++;
    return n;
  }, [a.toString('base64'), b.toString('base64')]);
}

const BOX = {
  all: 'all',
  towerUpper: [478, 430, 546, 640],
  towerMid: [450, 680, 575, 790],
  lampL1: [204, 964, 226, 988], lampL2: [285, 961, 307, 985],
  lampR1: [725, 962, 747, 986], lampR2: [817, 966, 839, 990],
};
const lampMean = (m) => (m.lampL1.mean + m.lampL2.mean + m.lampR1.mean + m.lampR2.mean) / 4;

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };
async function timing(page, label) {
  await page.evaluate(() => { paris.frameTimes.length = 0; paris.cpuTimes.length = 0; });
  await page.waitForTimeout(4000);
  const { ft, cpu } = await page.evaluate(() => ({ ft: [...paris.frameTimes], cpu: [...paris.cpuTimes] }));
  console.log(`${label}: frame interval ms p50 ${pct(ft, 0.5).toFixed(2)} p95 ${pct(ft, 0.95).toFixed(2)} (n=${ft.length}); cpu ms p50 ${pct(cpu, 0.5).toFixed(2)} p95 ${pct(cpu, 0.95).toFixed(2)}`);
  check(`${label} frame p95 < 20 ms`, ft.length > 30 && pct(ft, 0.95) < 20, `p95 ${pct(ft, 0.95).toFixed(2)} n=${ft.length}`);
}
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

const pw = await findPlaywright();
await mkdir(SHOTS, { recursive: true });
const browser = await pw.chromium.launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=default'] });
const errors = [];
async function open(query, { width = 720, height = 1080, dpr = 1, reducedMotion = 'no-preference', mobile = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion, hasTouch: mobile, isMobile: mobile });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await serve(page);
  await page.goto(`${ORIGIN}/index.html${query}`);
  await page.waitForFunction(() => window.paris && window.paris.ready, null, { timeout: 20000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // frame presented
  return { ctx, page };
}

try {
  const held = {};
  for (const t of [0, 3, 8]) {
    const { ctx, page } = await open(`?t=${t}`);
    const png = await page.screenshot({ path: path.join(SHOTS, `t${t}.png`) });
    held[t] = await measure(page, png, BOX);
    held[t].info = await page.evaluate(() => ({ renderer: paris.renderer, grid: paris.grid, time: paris.time }));
    await ctx.close();
  }
  console.log('renderer', held[0].info.renderer, 'grid', JSON.stringify(held[0].info.grid));
  check('t=0 near-black', held[0].all.mean < 0.02, `mean lum ${held[0].all.mean}`);
  check('t=0 time held', held[0].info.time === 0, `paris.time ${held[0].info.time}`);
  check('t=3 lamps lit', lampMean(held[3]) > 0.25, `lamp mean ${lampMean(held[3]).toFixed(3)}`);
  check('t=3 tower dark', held[3].towerUpper.mean < 0.06, `tower upper mean ${held[3].towerUpper.mean}`);
  check('t=8 tower bright', held[8].towerUpper.mean > 0.3 && held[8].towerMid.mean > 0.25, `upper ${held[8].towerUpper.mean} mid ${held[8].towerMid.mean}`);

  // seek determinism: same t twice -> identical pixels
  {
    const a = await open('?t=8'); const pa = await a.page.screenshot(); await a.ctx.close();
    const b = await open('?t=8'); const pb = await b.page.screenshot(); const n = await diffCount(b.page, pa, pb); await b.ctx.close();
    check('?t=8 deterministic', n === 0, `${n} pixels differ by > 8/255${pa.equals(pb) ? ' (bit-identical)' : ''}`);
  }

  // reduced motion -> fully lit still
  {
    const { ctx, page } = await open('', { reducedMotion: 'reduce' });
    const png = await page.screenshot({ path: path.join(SHOTS, 'reduced.png') });
    const m = await measure(page, png, BOX);
    check('reduced-motion lit still', m.towerUpper.mean > 0.3, `tower upper ${m.towerUpper.mean}`);
    await ctx.close();
  }

  // preview for the repo: portrait 9:16 (t=10)
  {
    const { ctx, page } = await open('?t=10', { width: 720, height: 1280, dpr: 1.5 });
    if (PREVIEW) await page.screenshot({ path: path.join(ROOT, 'preview.png') });
    await page.screenshot({ path: path.join(SHOTS, 't10-portrait-9x16.png') });
    await ctx.close();
  }

  // phones fill the whole screen (no black rows), desktop shows a centred 9:16 scene
  // full-screen phones plus Safari's real (shorter) viewports with the toolbars showing
  for (const [w, h] of [[390, 844], [430, 932], [390, 664], [430, 739], [375, 553], [412, 785], [360, 668]]) {
    const { ctx, page } = await open('?t=10', { width: w, height: h, dpr: 3, mobile: true });
    const png = await page.screenshot({ path: path.join(SHOTS, `phone-${w}x${h}-t10.png`) });
    const r = await page.evaluate(() => { const b = document.getElementById('v').getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, vw: innerWidth, vh: innerHeight, mode: paris.frame.mode }; });
    const rowsLum = await page.evaluate(async (b64) => {
      const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode();
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
      const band = (y0) => { const d = g.getImageData(0, y0, i.width, 6).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255; return s / (d.length / 4); };
      return { top: band(0), bottom: band(i.height - 6) };
    }, png.toString('base64'));
    const covers = r.l <= 0 && r.t <= 0 && r.r >= r.vw && r.b >= r.vh;
    check(`phone ${w}x${h} fills the screen`, r.mode === 'fill' && covers && rowsLum.top > 0.008 && rowsLum.bottom > 0.004,
      `rect ${r.l},${r.t} -> ${r.r.toFixed(1)},${r.b.toFixed(1)} of ${r.vw}x${r.vh}; top rows ${rowsLum.top.toFixed(3)} bottom rows ${rowsLum.bottom.toFixed(3)}`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open('?t=10', { width: 1440, height: 900 });
    await page.screenshot({ path: path.join(SHOTS, 'desktop-1440x900-t10.png') });
    const r = await page.evaluate(() => { const b = document.getElementById('v').getBoundingClientRect(); return { w: b.width, h: b.height, mode: paris.frame.mode }; });
    check('desktop shows a 9:16 scene', r.mode === 'contain916' && Math.abs(r.w / r.h - 9 / 16) < 0.01, `${r.w}x${r.h} = ${(r.w / r.h).toFixed(4)}`);
    await ctx.close();
  }

  // a scheduled shooting star appears (seeded: find it, seek to mid-flight, compare with a frame without it)
  {
    const probe = await open('?t=1', { width: 390, height: 844, dpr: 2 });
    const st = await probe.page.evaluate(() => { for (let t = 7; t < 40; t += 0.05) { const s = paris.shootingAt(t); if (s) return s; } return null; });
    await probe.ctx.close();
    if (!st) check('shooting star scheduled', false, 'none found in 7-40 s');
    else {
      const mid = st.t0 + st.dur * 0.5;
      const a = await open(`?t=${mid.toFixed(3)}`, { width: 390, height: 844, dpr: 2 });
      const info = await a.page.evaluate((t) => ({ s: paris.shootingAt(t), oy: paris.frame.oy }), mid);
      const pa = await a.page.screenshot({ path: path.join(SHOTS, 'shooting-star-mid.png') });
      const { x, y, dx, dy, len, u } = info.s, tr = len * u * (0.8 + 0.2 * u);
      const hx = x + dx * tr, hy = y + dy * tr - info.oy;   // head, image coords
      const box = { star: [hx - 45, hy - 35, hx + 45, hy + 35] };
      const ma = await measure(a.page, pa, box); await a.ctx.close();
      const b = await open(`?t=${(st.t0 + st.dur + 2).toFixed(3)}`, { width: 390, height: 844, dpr: 2 });
      const mb = await measure(b.page, await b.page.screenshot(), box); await b.ctx.close();
      check('shooting star appears in its window', ma.star.max > 0.85 && ma.star.mean > mb.star.mean * 1.5 + 0.02, `t ${mid.toFixed(2)}: head box mean ${ma.star.mean} max ${ma.star.max} vs mean ${mb.star.mean} without`);
    }
  }

  // interactions on a live phone page with touch emulation (CDP touch events drive real pointer events)
  {
    const { ctx, page } = await open('', { width: 390, height: 844, dpr: 2, mobile: true });
    const cdp = await ctx.newCDPSession(page);
    const touch = async (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const drag = async (x0, y0, x1, y1, steps = 8) => { await touch('touchStart', [[x0, y0]]); for (let i = 1; i <= steps; i++) { await touch('touchMove', [[x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps]]); await page.waitForTimeout(16); } await touch('touchEnd', []); };
    await page.waitForTimeout(7600);   // intro done, tower lit
    const scr = (x, iy) => page.evaluate(([x, iy]) => { const r = document.getElementById('v').getBoundingClientRect(), f = paris.frame; return [r.left + x / 1024 * r.width, r.top + (iy + f.oy) / f.hd * r.height]; }, [x, iy]);
    const fx = () => page.evaluate(() => paris.fx());
    let [x, y] = await scr(230, 320);
    await page.touchscreen.tap(x, y); await page.waitForTimeout(400);
    const f1 = await fx(); await page.screenshot({ path: path.join(SHOTS, 'wish-star.png') });
    check('touch tap in the sky spawns a wish star', f1.wishes >= 1, JSON.stringify(f1));
    await page.waitForTimeout(1300);
    const w0 = (await fx()).wishes;
    await drag(x, y, x + 150, y + 20);
    await page.waitForTimeout(100);
    check('a touch drag does not count as a tap', (await fx()).wishes <= w0, `wishes ${w0} -> ${(await fx()).wishes}`);
    // fast drag that comes back near its start: still not a tap (moved beyond the slop)
    await touch('touchStart', [[x, y]]); await touch('touchMove', [[x + 60, y]]); await touch('touchMove', [[x + 4, y]]); await touch('touchEnd', []);
    await page.waitForTimeout(100);
    check('a drag released near its start is not a tap', (await fx()).wishes <= w0, `wishes ${(await fx()).wishes}`);
    // two overlapping contacts: neither is a tap
    await touch('touchStart', [[x, y]]); await touch('touchStart', [[x, y], [x + 80, y + 40]]); await touch('touchEnd', [[x + 80, y + 40]]); await touch('touchEnd', []);
    await page.waitForTimeout(100);
    check('two-finger touch is not a tap', (await fx()).wishes <= w0, `wishes ${(await fx()).wishes}`);
    // swipe across the beds
    await page.waitForTimeout(3500);
    const g0 = (await fx()).gust;
    [x, y] = await scr(60, 1440); const [x2] = await scr(940, 1440);
    await drag(x, y, x2, y);
    await page.waitForTimeout(200);
    const f3 = await fx(); await page.screenshot({ path: path.join(SHOTS, 'gust.png') });
    check('a swipe raises the wind state', f3.gust > 0.5 && f3.gust > g0 + 0.4, `gust ${g0.toFixed(2)} -> ${f3.gust.toFixed(2)}`);
    // tap the tower
    [x, y] = await scr(511, 620);
    await page.touchscreen.tap(x, y); await page.waitForTimeout(1200);
    const f4 = await fx(); await page.screenshot({ path: path.join(SHOTS, 'sparkle.png') });
    check('tap on the tower starts the sparkle', f4.sparkle && f4.sparkles === 1, JSON.stringify(f4));
    await page.touchscreen.tap(x, y); await page.waitForTimeout(100);
    check('sparkle has a cooldown', (await fx()).sparkles === 1, 'second tap within cooldown ignored');
    // tilt: synthetic deviceorientation moves the parallax target
    await page.evaluate(() => { for (let i = 0; i < 10; i++) window.dispatchEvent(Object.assign(new Event('deviceorientation'), { alpha: 0, beta: 40, gamma: i < 1 ? 0 : 20 })); });
    await page.waitForTimeout(800);
    const f5 = await fx();
    check('tilt moves the parallax', Math.abs(f5.par[0]) > 0.5, `par ${f5.par.map((v) => v.toFixed(2)).join(', ')}`);
    await ctx.close();
  }
  // ?t= seeks are fixed frames: user effects are off
  {
    const { ctx, page } = await open('?t=10', { width: 390, height: 844, dpr: 1, mobile: true });
    await page.evaluate(() => { paris.tap(250, paris.frame.oy + 300); paris.tap(511, paris.frame.oy + 600); paris.swipe(100, 900); });
    await page.waitForTimeout(300);
    const f = await page.evaluate(() => paris.fx());
    check('?t= seek ignores user effects', f.wishes === 0 && !f.sparkle && f.gust === 0, JSON.stringify(f));
    await ctx.close();
  }

  // live run: intro + steady state, frame timing, resize keeps timeline
  {
    const { ctx, page } = await open('', { width: 1440, height: 900 });
    await page.waitForTimeout(9000);
    const before = await page.evaluate(() => paris.time);
    const g0 = await page.evaluate(() => paris.grid);
    await page.setViewportSize({ width: 600, height: 500 });
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => ({ t: paris.time, grid: paris.grid }));
    check('resize changes grid, keeps timeline', after.t > before && after.grid.cols !== g0.cols, `before ${before.toFixed(2)} after ${after.t.toFixed(2)} grid ${g0.cols} -> ${after.grid.cols}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await timing(page, 'desktop 1440x900');
    await page.screenshot({ path: path.join(SHOTS, 'live.png') });

    // forced WebGL context loss: page must pause, restore in place and keep its timeline
    const t1 = await page.evaluate(() => { const g = document.getElementById('v').getContext('webgl'); window.__lc = g.getExtension('WEBGL_lose_context'); window.__lc.loseContext(); return paris.time; });
    await page.waitForTimeout(400);
    const tLost = await page.evaluate(() => paris.time);
    await page.evaluate(() => window.__lc.restoreContext());
    await page.waitForTimeout(1200);
    const ar = await page.evaluate(() => ({ t: paris.time, lost: paris.contextLost, r: paris.renderer }));
    const png = await page.screenshot({ path: path.join(SHOTS, 'after-context-restore.png') });
    const m = await measure(page, png, BOX);
    check('context loss: paused while lost', Math.abs(tLost - t1) < 0.15, `t at loss ${t1.toFixed(2)}, 400 ms later ${tLost.toFixed(2)}`);
    check('context restore keeps timeline', ar.lost === 1 && ar.t > tLost && ar.t > 8 && ar.r === 'webgl', JSON.stringify(ar));
    check('context restore redraws lit tower', m.towerUpper.mean > 0.3, `tower upper ${m.towerUpper.mean}`);
    await ctx.close();
  }

  // mobile timing
  {
    const { ctx, page } = await open('', { width: 390, height: 844, dpr: 3 });
    await page.waitForTimeout(7000);
    await timing(page, 'mobile 390x844@3');
    await ctx.close();
  }

  // seek bounds: non-finite is ignored (live), long seeks are clamped and stay fast + deterministic
  {
    const { ctx, page } = await open('?t=NaN');
    await page.waitForTimeout(600);
    const t = await page.evaluate(() => paris.time);
    check('?t=NaN ignored (runs live)', t > 0.2 && t < 5, `paris.time ${t.toFixed(2)}`);
    await ctx.close();
    const a = await open('?t=1e9'); const ta = await a.page.evaluate(() => ({ t: paris.time, cpu: paris.cpuTimes[0] })); const pa = await a.page.screenshot({ path: path.join(SHOTS, 'seek-600-from-1e9.png') }); await a.ctx.close();
    const b = await open('?t=600'); const pb = await b.page.screenshot({ path: path.join(SHOTS, 'seek-600.png') }); const n = await diffCount(b.page, pa, pb); await b.ctx.close();
    check('?t=1e9 clamped to 600', ta.t === 600, `paris.time ${ta.t}`);
    check('long seek is fast', ta.cpu < 500, `first frame ${ta.cpu.toFixed(0)} ms`);
    check('long seek deterministic', n === 0, `${n} pixels differ by > 8/255${pa.equals(pb) ? ' (bit-identical)' : ''}`);
  }

  // mobile layout sanity
  {
    const { ctx, page } = await open('?t=10', { width: 390, height: 844, dpr: 3 });
    await page.screenshot({ path: path.join(SHOTS, 'mobile-t10.png') });
    await page.screenshot({ path: path.join(SHOTS, 'after-flowers.png'), clip: { x: 0, y: 844 / 2 + 390 * 1.5 / 2 - 390 * 1.5 * (1536 - 1250) / 1536, width: 390, height: 390 * 1.5 * (1536 - 1250) / 1536 } });
    const g = await page.evaluate(() => paris.grid);
    check('mobile grid ~120 cols', g.cols >= 110 && g.cols <= 160, JSON.stringify(g));
    await ctx.close();
  }
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
  // live clock keeps running past the 600 s seek limit
  {
    const { ctx, page } = await open('', { width: 720, height: 1080 });
    await page.evaluate(() => paris.skip(610));
    await page.waitForTimeout(400);
    const a = await page.screenshot({ path: path.join(SHOTS, 'live-past-600-a.png') }); const ta = await page.evaluate(() => paris.time);
    await page.waitForTimeout(2000);
    const b = await page.screenshot({ path: path.join(SHOTS, 'live-past-600-b.png') }); const tb = await page.evaluate(() => paris.time);
    const n = await diffCount(page, a, b);
    check('live clock runs past 600 s', ta > 610 && tb > ta + 1.5 && n > 0, `t ${ta.toFixed(1)} -> ${tb.toFixed(1)}, ${n} pixels changed`);
    await ctx.close();
  }

  // zero-size iframe that later grows: loop must recover, clock must not run without a layout
  {
    const ctx = await browser.newContext({ viewport: { width: 720, height: 1080 } });
    const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
    await serve(page); await page.goto(`${ORIGIN}/__host.html`);
    await page.waitForTimeout(1500);
    const fr = page.frames().find((f) => f.url().endsWith('/index.html'));
    const z = await fr.evaluate(() => ({ ready: paris.ready, t: paris.time }));
    await page.evaluate(() => { const f = document.getElementById('f'); f.style.width = '720px'; f.style.height = '1080px'; });
    await page.waitForTimeout(1500);
    const g = await fr.evaluate(() => ({ ready: paris.ready, t: paris.time, grid: paris.grid }));
    check('zero-size iframe: idle, then recovers', !z.ready && z.t === 0 && g.ready && g.t > 0.5 && g.grid && g.grid.cols > 0, `zero ${JSON.stringify(z)} grown ${JSON.stringify(g)}`);
    await page.screenshot({ path: path.join(SHOTS, 'iframe-grown.png') });
    await ctx.close();
  }
  // valid -> zero-size -> context lose/restore -> valid: clock frozen while zero-size, then recovers
  {
    const ctx = await browser.newContext({ viewport: { width: 720, height: 1080 } });
    const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
    await serve(page); await page.goto(`${ORIGIN}/__host.html`);
    const size = (w, h) => page.evaluate(([w, h]) => { const f = document.getElementById('f'); f.style.width = w + 'px'; f.style.height = h + 'px'; }, [w, h]);
    await size(720, 1080); await page.waitForTimeout(1500);
    const fr = page.frames().find((f) => f.url().endsWith('/index.html'));
    fr.page().on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    const t0 = await fr.evaluate(() => paris.time);
    await size(0, 0); await page.waitForTimeout(300);
    const tz0 = await fr.evaluate(() => paris.time);
    await fr.evaluate(() => { const g = document.getElementById('v').getContext('webgl'); window.__lc = g.getExtension('WEBGL_lose_context'); window.__lc.loseContext(); });
    await page.waitForTimeout(300);
    await fr.evaluate(() => window.__lc.restoreContext());
    await page.waitForTimeout(700);
    const tz1 = await fr.evaluate(() => paris.time);
    await size(720, 1080); await page.waitForTimeout(1500);
    const r = await fr.evaluate(() => ({ t: paris.time, lost: paris.contextLost, grid: paris.grid }));
    const png = await page.screenshot({ path: path.join(SHOTS, 'zero-size-restore.png') });
    const m = await measure(fr, png, { all: 'all' });
    check('zero-size + context restore: frozen, then recovers', t0 > 0.5 && Math.abs(tz1 - tz0) < 0.05 && r.t > tz1 + 1 && r.lost === 1 && m.all.mean > 0.01,
      `t ${t0.toFixed(2)} | zero-size ${tz0.toFixed(2)} -> ${tz1.toFixed(2)} | grown ${r.t.toFixed(2)} lost=${r.lost} mean ${m.all.mean}`);
    await ctx.close();
  }
} finally {
  await browser.close();
}
// forced Canvas2D fallback
{
  const fb = await pw.chromium.launch({ args: ['--disable-webgl'] });
  const ctx = await fb.newContext({ viewport: { width: 720, height: 1080 } });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
  await serve(page); await page.goto(`${ORIGIN}/index.html?t=10`);
  await page.waitForFunction(() => window.paris && paris.ready, null, { timeout: 20000 });
  const png = await page.screenshot({ path: path.join(SHOTS, 'fallback-t10.png') });
  const m = await measure(page, png, { all: 'all', girl: [480, 1200, 550, 1500], tower: BOX.towerUpper });
  const r = await page.evaluate(() => paris.renderer);
  check('fallback renders (canvas2d, not black, girl visible)', r === 'canvas2d' && m.all.mean > 0.04 && m.girl.mean > 0.08 && m.tower.mean > 0.15, `${r} all ${m.all.mean} girl ${m.girl.mean} tower ${m.tower.mean}`);
  await fb.close();
}
check('no page errors (incl. fallback, iframe)', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
{
  const { stat } = await import('node:fs/promises');
  const files = ['index.html', 'assets/base-night.webp', 'assets/girl.webp'];
  const sizes = await Promise.all(files.map(async (f) => (await stat(path.join(ROOT, f))).size));
  console.log('page weight', files.map((f, i) => `${f} ${(sizes[i] / 1024).toFixed(1)} KB`).join(', '), `total ${(sizes.reduce((a, b) => a + b, 0) / 1024).toFixed(1)} KB`);
}
const failed = results.filter((r) => !r.ok);
await writeFile(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));
console.log(failed.length ? `\n${failed.length} FAILED` : '\nALL PASS');
process.exit(failed.length ? 1 : 0);
