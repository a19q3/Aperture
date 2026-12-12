/** Unpaused entrance recordings, reverse pixels, reduced motion and worker cleanup. */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const option = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? fallback : (process.argv[i + 1] ?? fallback);
};
const base = option('base', 'http://localhost:8790');
const out = option('out', 'demo-evidence/interaction-wallet/hero');
const browser = await chromium.launch();
try {
  for (const [name, width, height, reduced, mobile] of [
    ['desktop', 1440, 900, false, false],
    ['phone', 390, 844, false, true],
    ['desktop-reduced', 1440, 900, true, false],
    ['phone-reduced', 390, 844, true, true],
  ]) {
    const folder = path.join(out, name);
    fs.mkdirSync(folder, { recursive: true });
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: reduced ? 'reduce' : 'no-preference',
      recordVideo: { dir: folder, size: { width, height } },
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base);
    await page.getByRole('link', { name: 'Open the iris' }).click();
    await page.locator('.optical-stage').waitFor({ state: 'visible' });
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.optical-poster img,.focus-frame img')].every((image) => image.naturalWidth > 0),
    );
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(120);
    if (!reduced)
      await page.waitForFunction(() => document.querySelector('.optical-stage')?.dataset.frameReady === 'true');
    const workersBefore = page.workers().length;
    const frames = [];
    let start = 0;
    const cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', async (event) => {
      await cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
      const file = 'frame-' + String(frames.length).padStart(3, '0') + '.jpg';
      fs.writeFileSync(path.join(folder, file), Buffer.from(event.data, 'base64'));
      frames.push({ file, elapsedMs: Math.round(event.metadata.timestamp * 1000 - start) });
    });
    start = Date.now();
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 75, everyNthFrame: 1 });
    await page.waitForTimeout(150);
    for (const direction of [1, -1]) {
      for (let i = 0; i < 40; i++) {
        await page.mouse.wheel(0, direction * 42);
        await page.waitForTimeout(20);
      }
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(folder, direction > 0 ? 'arrival.png' : 'returned.png') });
    }
    await cdp.send('Page.stopScreencast');
    const position = await page.locator('.optical-stage').evaluate((e) => ({ ...e.dataset, scroll: scrollY }));
    let sameExposure = null;
    if (!reduced) {
      const exposure = async (fraction) => {
        await page
          .locator('.optical-track')
          .evaluate(
            (rail, t) =>
              window.scrollTo({
                top: rail.offsetTop + (rail.offsetHeight - rail.firstElementChild.clientHeight) * t,
                behavior: 'instant',
              }),
            fraction,
          );
        await page.waitForFunction((t) => {
          const stage = document.querySelector('.optical-stage');
          return (
            stage.dataset.frameReady === 'true' &&
            stage.dataset.scrub === 'settled' &&
            Math.abs(Number(stage.dataset.progress) - t) < 0.004
          );
        }, fraction);
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        return page.locator('.optical-stage canvas').evaluate((e) => e.toDataURL('image/jpeg', 0.15));
      };
      const middle = await exposure(0.45);
      await exposure(0.8);
      sameExposure = middle === (await exposure(0.45));
      if (!sameExposure) throw new Error(name + ' did not restore the same photographic exposure');
    }
    await page.locator('.study-side .ink-action').click();
    await page.waitForTimeout(200);
    const workersAfter = page.workers().length;
    const report = {
      name,
      width,
      height,
      reduced,
      interaction:
        '40 native wheel events forward through hero exit, pause, 40 reversed; unpaused CDP and normal-speed video',
      workersBefore,
      workersAfter,
      sameExposure,
      position,
      errors,
      frames,
    };
    fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify(report, null, 2));
    if (errors.length || workersAfter !== 0 || (reduced && workersBefore !== 0))
      throw new Error(name + ' failed worker or console checks');
    console.log('PASS', name, frames.length, 'painted samples; decoder stopped after navigation');
    await context.close();
  }
} finally {
  await browser.close();
}
