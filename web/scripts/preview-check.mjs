// Exercise the published URL from fresh browser contexts. Never requests a wallet.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
const url = process.argv[2] || 'http://127.0.0.1:18995/Aperture/';
const out = process.argv[3] || '/tmp/aperture-preview';
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 400 ? 900 : 844 },
      reducedMotion: width === 320 ? 'reduce' : 'no-preference',
    });
    page.setDefaultTimeout(16000);
    const issues = [];
    page.on('pageerror', err => issues.push(err.message));
    page.on('request', req => {
      const link = new URL(req.url());
      if (link.pathname.startsWith('/api/') || link.protocol.startsWith('ws')) issues.push(link.pathname);
    });
    page.on('response', res => { if (res.status() >= 400) issues.push([res.status(), res.url()]); });
    async function shot(name) {
      await page.waitForTimeout(390);
      await page.screenshot({ path: out + '/' + width + '-' + name + '.jpg', quality: 84 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name+' overflow');
    }
    async function film(duration) {
      const video = page.locator('video');
      await video.waitFor();
      await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
      assert(Math.abs(await video.evaluate(v => v.duration) - duration) < 1);
      await video.evaluate(v => { v.muted = true; v.currentTime = v.duration - 5; return v.play(); });
      await page.waitForFunction(() => {
        const v = document.querySelector('video');
        return v.videoWidth > 0 && v.currentTime > v.duration - 4.9 && v.readyState >= 2;
      });
      await shot('video-' + duration);
      await page.keyboard.press('Escape');
      await page.locator('video').waitFor({ state: 'detached' });
    }
    await page.goto(url);
    await page.locator('.disc canvas[data-ready="true"]').first().waitFor();
    await shot('home');
    await page.locator('.subject--moon').click();
    await page.getByRole('slider', { name: 'Trial focus' }).press('ArrowRight');
    await shot('trial');
    await page.getByRole('button', { name: 'Reserve time' }).click();
    await page.getByRole('button', { name: '1 min' }).click();
    await page.getByText('1.2012 CKB', { exact:true }).waitFor();
    await shot('quote');
    await page.getByRole('link', { name: 'Watch Testnet rental' }).click();
    await film(47);
    await page.locator('.demo-play').click();
    await film(120);
    await page.locator('.demo-story').scrollIntoViewIfNeeded();
    await shot('receipt');
    await page.goto(url + '#testnet');
    await page.reload();
    await page.getByRole('dialog', { name: 'One turn on Testnet' }).waitFor();
    assert.deepEqual(issues, []);
    console.log(width, 'trial, quote, two playable films, keyboard close, receipt, direct replay passed');
    await page.close();
  }
} finally {
  await browser.close();
}
