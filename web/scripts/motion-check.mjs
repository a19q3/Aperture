// Records real unpaused interaction. Uses an online telescope simulation for the listing flow.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
const option = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? fallback : (process.argv[i + 1] ?? fallback);
};
const base = option('base', 'http://localhost:8794');
const lenisModule = option('lenis-module', '');
const root = option('out', 'demo-evidence/interaction-wallet/motion');
fs.mkdirSync(root, { recursive: true });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const browser = await chromium.launch({ args: ['--disable-background-timer-throttling'] });
  const results = [];
  for (const [name, width, height, reduced, mobile] of [
    ['desktop', 1440, 900, false, false],
    ['phone', 390, 844, false, true],
    ['desktop-reduced', 1440, 900, true, false],
    ['phone-reduced', 390, 844, true, true],
  ]) {
    const folder = path.join(root, name);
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
    const frames = [];
    let intentAt = 0;
    let capture = false;
    const cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', async (event) => {
      await cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
      if (capture) {
        const file = 'frame-' + String(frames.length).padStart(3, '0') + '.jpg';
        fs.writeFileSync(path.join(folder, file), Buffer.from(event.data, 'base64'));
        frames.push({ file, elapsedMs: Math.round(event.metadata.timestamp * 1000 - intentAt) });
      }
    });
    await page.goto(base);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(folder, 'home.png') });
    const rail = page.locator('.optical-track');
    if (!reduced) {
      for (const progress of [0.15, 0.35, 0.7, 0.95, 0.62, 0.38, 0.75, 0.2, 0.9]) {
        await rail.evaluate(
          (r, t) =>
            window.scrollTo({
              top: r.offsetTop + (r.offsetHeight - r.firstElementChild.clientHeight) * t,
              behavior: 'instant',
            }),
          progress,
        );
        await page.waitForTimeout(90);
      }
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(folder, 'hero-open.png') });
    }
    await page.locator('#fields').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    // Warm the destination photos before the measured transition. Cold decode was checked separately.
    await page.evaluate(async () => {
      await Promise.all(
        ['field-0', 'field-1', 'field-2', 'field-3'].map((name) => {
          const i = new Image();
          i.src = '/media/' + name + '.webp';
          return i.decode().catch(() => {});
        }),
      );
    });
    await page.locator('#tab-telescope').click();
    await page.waitForTimeout(350);
    const before = await page.locator('#tab-robot').boundingBox();
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 });
    await page.locator('#tab-robot').evaluate((e) =>
      e.addEventListener(
        'pointerdown',
        () => {
          window.__motionClickAt = Date.now();
        },
        { once: true },
      ),
    );
    intentAt = Date.now();
    capture = true;
    await page.waitForTimeout(50);
    await page.locator('#tab-robot')[mobile ? 'tap' : 'click']();
    await page.waitForTimeout(700);
    capture = false;
    await cdp.send('Page.stopScreencast');
    const clickAt = await page.evaluate(() => window.__motionClickAt);
    frames.forEach((f) => {
      f.elapsedMs = Math.round(f.elapsedMs + intentAt - clickAt);
    });
    const after = await page.locator('#tab-robot').boundingBox();
    await page.screenshot({ path: path.join(folder, 'fields.png') });
    for (const name of [
      '#tab-camera',
      '#tab-microscope',
      '#tab-robot',
      '#tab-telescope',
      '#tab-robot',
      '#tab-camera',
      '#tab-telescope',
    ]) {
      await page.locator(name).click();
      await page.waitForTimeout(70);
    }
    await page.waitForTimeout(300);
    await page.locator('.edition__play').hover();
    await page.mouse.down();
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(350);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    const filmFocus = await page.locator('.edition__play').evaluate((e) => e === document.activeElement);
    await page.getByRole('button', { name: 'Open wallet' }).click();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(folder, 'wallet.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.locator('.study-side .ink-action').click();
    await page.getByRole('radio', { name: '30 s', exact: true }).click();
    await page.getByRole('radio').nth(2).click();
    await page.getByRole('radio').nth(1).click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(folder, 'device.png') });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    const score = {
      name,
      reduced,
      width,
      height,
      tabTargetDelta: Math.max(
        Math.abs(before.x - after.x),
        Math.abs(before.y - after.y),
        Math.abs(before.width - after.width),
        Math.abs(before.height - after.height),
      ),
      filmFocus,
      overflow,
      errors,
      frames,
    };
    fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify(score, null, 2));
    results.push({ ...score, frames: frames.length });
    await context.close();
    console.log(JSON.stringify(results.at(-1)));
  }
  // Same wheel input, with and without a second smoothing layer. Native touch is retained in both.
  for (const smooth of lenisModule ? [false, true] : [false]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { get: () => 4 }));
    await page.goto(base);
    await page.waitForTimeout(600);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    if (smooth) {
      await page.route('**/lenis-evaluation.mjs', (r) =>
        r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(lenisModule, 'utf8') }),
      );
      await page.addScriptTag({
        type: 'module',
        content: "import Lenis from '/lenis-evaluation.mjs'; window.__lenis=new Lenis({autoRaf:true,lerp:.1});",
      });
      await page.waitForFunction(() => window.__lenis);
    }
    await page.evaluate(() => {
      window.__timing = [];
      window.__measure = true;
      let prior = performance.now();
      const tick = (now) => {
        if (!window.__measure) return;
        window.__timing.push(now - prior);
        prior = now;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel(0, 24);
      await delay(16);
    }
    const ended = Date.now();
    await page.waitForFunction(() => {
      const s = document.querySelector('.optical-stage');
      return (
        s?.dataset.scrub === 'settled' &&
        (!window.__lenis || Math.abs(window.__lenis.targetScroll - window.__lenis.animatedScroll) < 1)
      );
    });
    const settlingMs = Date.now() - ended;
    const samples = await page.evaluate(() => {
      window.__measure = false;
      return window.__timing.filter((x) => x > 1).sort((a, b) => a - b);
    });
    const p95 = samples[Math.floor(samples.length * 0.95)];
    const max = Math.max(...samples);
    results.push({
      name: smooth ? 'lenis-cpu4' : 'native-cpu4',
      settlingMs,
      p95FrameMs: p95,
      maxFrameMs: max,
      frames: samples.length,
    });
    await context.close();
  }
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(results, null, 2));
  console.log('MOTION COMPLETE', JSON.stringify(results.slice(-2)));
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
