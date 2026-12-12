/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

// In another terminal run npm run build:showcase, then
// npx vite preview examples --host 127.0.0.1 --port 4217 --strictPort.
// Run npm run bench:browser with optional BASE_URL, CHROME_PATH, SCREEN_DIR,
// NO_WEBGL=1 (exercise automatic fallback), or SIZES=2000,10000 (short run).
// JSON lines report real frame intervals separately from CPU submission time.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const { BASE_URL = 'http://127.0.0.1:4217/', CHROME_PATH, SCREEN_DIR, NO_WEBGL, SIZES } = process.env;
const presets = [2000, 10000, 50000, 100000];
const sizes = SIZES === undefined ? presets : SIZES.split(',').map(Number);
assert(sizes.every(n => presets.includes(n)), 'SIZES must be a comma-separated subset of ' + presets);

function chromePath() {
  if (CHROME_PATH) return CHROME_PATH;
  const locations = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean).map(root => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
       '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium',
       '/usr/bin/chromium-browser', '/snap/bin/chromium'];
  const path = [...locations, chromium.executablePath()].find(file => existsSync(file));
  assert(path, 'Set CHROME_PATH to an installed Chrome or Chromium executable.');
  return path;
}

if (SCREEN_DIR) await mkdir(SCREEN_DIR, { recursive: true });
const desktop = { width: 1440, height: 900 };
const browser = await chromium.launch({
  executablePath: chromePath(),
  args: NO_WEBGL === '1' ? ['--disable-webgl', '--disable-webgl2'] : [],
});

try {
  const page = await browser.newPage({ viewport: desktop, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const checkErrors = () => assert.deepEqual(errors, [], 'Browser errors\n' + errors.join('\n'));
  const capture = async name => {
    if (SCREEN_DIR) await page.screenshot({ path: join(SCREEN_DIR, name + '.png') });
  };
  const samples = page.locator('#sample');
  const backends = page.locator('#backend');
  const canvas = page.locator('.drawing canvas[role=img]');
  const fit = page.locator('[title="Fit graph"]');
  const run = page.locator('#run-pan');

  // Wait on a submitted frame for this scene. Choosing a large sample starts a
  // worker, so the controls can change well before its first draw.
  async function frame(count, backend) {
    await page.waitForFunction(([count, backend]) => {
      const m = document.querySelector('#metrics')?.dataset;
      return m && +m.count === count && +m.visible > 0 && +m.scale > 0 &&
        ['canvas2d', 'webgl2'].includes(m.backend) && (!backend || m.backend === backend) &&
        +m.buildMs >= 0 && +m.readyMs >= 0;
    }, [count, backend], { timeout: 90000 });
    await canvas.waitFor();
    checkErrors();
    return page.locator('#metrics').evaluate(({ dataset: m }) => ({
      blocks: +m.count, backend: m.backend, buildMs: +m.buildMs, readyMs: +m.readyMs,
      visible: +m.visible, scale: +m.scale,
    }));
  }

  async function resize(viewport) {
    await page.setViewportSize(viewport);
    await page.waitForFunction(width => {
      const el = document.querySelector('.drawing canvas[role=img]');
      return el && innerWidth === width && el.clientWidth > 0 && el.clientWidth <= width &&
        el.width === el.clientWidth * devicePixelRatio && el.height === el.clientHeight * devicePixelRatio;
    }, viewport.width);
    checkErrors();
  }

  async function pan(view, metrics) {
    await capture(metrics.blocks + '-' + view);
    await run.click();
    // At start the showcase removes the preceding result and disables the
    // button. Observe that transition to avoid reusing the entry result at Fit.
    await page.locator('#pan-result').waitFor({ state: 'detached' });
    const result = page.locator('#pan-result[data-p95][data-fps][data-draw-ms]');
    await result.waitFor({ timeout: 240000 });
    const stats = await result.evaluate(({ dataset: d }) => ({
      fps: +d.fps, frameP95Ms: +d.p95, drawP95Ms: +d.drawMs,
    }));
    assert(Object.values(stats).every(Number.isFinite) && stats.fps > 0 &&
      stats.frameP95Ms > 0 && stats.drawP95Ms >= 0, 'Invalid pan measurements');
    assert.equal(await page.locator('#metrics').getAttribute('data-backend'), metrics.backend);
    checkErrors();
    console.log(JSON.stringify({ ...metrics, view, ...stats }));
  }

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await samples.selectOption('0');
  await backends.selectOption('auto');
  const initial = await frame(8);
  if (NO_WEBGL === '1') assert.equal(initial.backend, 'canvas2d');
  // WebGL2 can also run on a software rasterizer. Report that separately
  // without publishing hardware identifiers or driver details.
  const software = await page.evaluate(() => {
    const gl = document.querySelector('.drawing canvas[aria-hidden=true]')?.getContext('webgl2');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    return info ? /swiftshader|llvmpipe|softpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
  });
  console.log(JSON.stringify({ chrome: browser.version(), viewport: desktop, backend: initial.backend, software }));
  await capture('desktop');
  if (initial.backend === 'webgl2') {
    // Exercise a live context loss and restore, including the fallback frame.
    const layer = await page.locator('.drawing canvas[aria-hidden=true]').elementHandle();
    const loss = await layer.evaluateHandle(el => el.getContext('webgl2').getExtension('WEBGL_lose_context'));
    if (await loss.evaluate(ext => !!ext)) {
      await loss.evaluate(ext => ext.loseContext());
      await frame(8, 'canvas2d');
      await loss.evaluate(ext => ext.restoreContext());
      await frame(8, 'webgl2');
    }
    await loss.dispose();
    await layer.dispose();
  }
  const block = page.locator('select#block');
  const before = await block.inputValue();
  await block.selectOption({ index: 1 });
  assert.notEqual(await block.inputValue(), before);
  await page.locator('[aria-label="Zoom in"]').click();
  await page.waitForFunction(z => +document.querySelector('#metrics').dataset.scale > z, initial.scale);
  await fit.click();
  await page.waitForFunction(z => +document.querySelector('#metrics').dataset.scale === z, initial.scale);
  await resize({ width: 390, height: 844 });
  await capture('mobile');
  await resize(desktop);
  await backends.selectOption('canvas2d');
  await frame(8, 'canvas2d');
  await backends.selectOption('svg');
  await page.locator('.drawing svg').first().waitFor();
  await canvas.waitFor({ state: 'detached' });
  await samples.selectOption('1');
  await backends.selectOption('auto');
  await frame(4, initial.backend);
  await samples.selectOption('3');
  await frame(319, initial.backend);

  for (const count of sizes) {
    await samples.selectOption(String(count));
    const detail = await frame(count, initial.backend);
    assert(detail.visible < count, 'Expected a readable detail view');
    await pan('detail', detail);
    await fit.click();
    await page.waitForFunction(count => +document.querySelector('#metrics').dataset.visible === count, count);
    const overview = await frame(count, initial.backend);
    assert(overview.scale < detail.scale, 'Fit should zoom out');
    await pan('fit', overview);

    const jump = page.locator('input#block[type=number]');
    const target = String(count - 1);
    await jump.fill(target);
    await jump.press('Enter');
    await page.waitForFunction(z => +document.querySelector('#metrics').dataset.scale > z, overview.scale);
    assert.equal(await jump.inputValue(), target);
    checkErrors();
  }
} finally {
  await browser.close();
}
