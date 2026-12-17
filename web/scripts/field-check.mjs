/** Free interactions only. Pass a local preview origin and an evidence directory. */
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const base = new URL(process.argv[2]).origin;
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const out = process.argv[3] ?? '/tmp/aperture-fields';
const gated = process.argv.includes('--gated');
const browser = await chromium.launch({
  args: ['--autoplay-policy=' + (gated ? 'document-user-activation-required' : 'no-user-gesture-required')],
});
const errors = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(5500);
await page.addInitScript(() => {
  // Observe samples leaving the application, without changing the audible path.
  const connect = AudioNode.prototype.connect;
  window.levels = [];
  window.contexts = [];
  AudioNode.prototype.connect = function (output, ...args) {
    if (output instanceof AudioDestinationNode) {
      const ctx = this.context;
      window.contexts.push(ctx);
      const meter = ctx.createScriptProcessor(512, 2, 2);
      meter.onaudioprocess = (e) => {
        let peak = 0;
        for (const n of [0, 1])
          for (const x of e.inputBuffer.getChannelData(n)) peak = Math.max(peak, Math.abs(x));
        if (peak > 0.001) window.levels.push(peak);
      };
      connect.call(this, meter);
      connect.call(meter, output);
    }
    return connect.call(this, output, ...args);
  };
});
async function shot(name) {
  await page.screenshot({ path: out + '/' + name + '.jpg', quality: 94 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert(wide <= 0, name + ' overflow by ' + wide);
}
const wait = (ms) => page.waitForTimeout(ms);
async function load(suffix = '') {
  await page.goto(base + suffix);
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator(suffix === '/#trial' ? '.trial-field canvas[data-ready=true]' : '.disc canvas[data-ready=true]')
    .first()
    .waitFor();
  await wait(300);
}
const toggle = page.getByTestId('sound-toggle');
const slider = page.getByRole('slider', { name: 'Reveal Moon or Diatom' });
const focus = page.getByRole('slider', { name: 'Trial focus' });
const meter = () => page.evaluate(() => window.levels.splice(0));
const heard = async (name) => {
  await wait(270);
  const peak = Math.max(0, ...(await meter()));
  console.log(name, peak.toFixed(4));
  assert(peak > 0.002 && peak < 0.7, name);
};
try {
  await load();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => localStorage.getItem('aperture.sound')), null);
  if (gated) {
    assert.equal(await page.evaluate(() => window.contexts[0].state), 'suspended');
    assert.deepEqual(await meter(), []);
    await page.keyboard.press('Tab');
  }
  await heard(gated ? 'Opening on the first gesture' : 'Opening without a click');
  for (const [width, height] of [
    [320, 640],
    [360, 740],
    [390, 844],
    [568, 320],
    [768, 1024],
    [1024, 768],
    [1280, 720],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await wait(300);
    await shot('home-' + width);
    assert(await toggle.isVisible());
    assert(
      await page.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        return (
          box('.site-header').top === 0 &&
          box('.subject--moon').right < box('.subject--diatom').left &&
          box('.disc-axis').width >= 130 &&
          box('.site-header__brand').right < box('.header-actions').left &&
          [...document.querySelectorAll('.header-actions button')].every((button) => {
            const rect = button.getBoundingClientRect();
            return !rect.width || (rect.width >= 44 && rect.height >= 44);
          })
        );
      }),
      'overlap or small header target at ' + width,
    );
  }
  assert.equal(await page.evaluate(() => window.contexts.length), 1);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await heard('Enable');
  await wait(200);
  await meter();
  const rect = await page.locator('.half-stage .disc').boundingBox();
  await page.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height / 2);
  const lens = page.locator('.cover .loupe[data-open]');
  await lens.waitFor();
  assert(
    await lens
      .locator('canvas')
      .evaluate(
        (canvas) =>
          canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] === 255,
      ),
  );
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await lens.waitFor({ state: 'hidden' });
  await page.mouse.move(rect.x + rect.width * 0.24, rect.y + rect.height / 2, { steps: 16 });
  await page.mouse.up();
  const split = await slider.inputValue();
  assert(Number(split) < 31);
  await heard('Drag');
  await page.mouse.wheel(0, 330);
  await wait(350);
  await shot('halfway');
  await page.mouse.wheel(0, -330);
  await wait(450);
  assert.equal(await slider.inputValue(), split);
  await page.locator('.subject--moon').click();
  await focus.waitFor();
  await wait(420);
  await heard('Enter');
  await focus.press('ArrowRight');
  await heard('Adjust');
  await focus.press('ArrowLeft');
  await heard('Centre');
  await toggle.click();
  await wait(100);
  await meter();
  await focus.press('ArrowRight');
  await wait(250);
  assert.equal((await meter()).length, 0);
  assert.equal(await page.evaluate(() => window.contexts.at(-1).state), 'closed');
  await page.getByRole('button', { name: 'Both views' }).click();
  await wait(1100);
  assert.equal(await slider.inputValue(), split);
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await load('/#trial');
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await focus.waitFor();
  assert.equal(await focus.inputValue(), '50.5');
  await page.getByRole('button', { name: 'Both views' }).click();
  await slider.waitFor();
  await page.locator('.subject--diatom').press('Enter');
  await focus.waitFor();
  assert.equal(await page.locator('.trial h2').textContent(), 'Diatom');
  assert.equal(await page.evaluate(() => window.contexts.length), 0);
  assert.deepEqual(await meter(), []);
  await toggle.click();
  await wait(250);
  await page.reload();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.contexts.length), 1);
  await wait(2900);
  await meter();
  await page.locator('.trial-switch').getByText('Moon').click();
  await heard('Restored preference');
  await wait(400);
  await meter();
  await page.getByRole('button', { name: 'Open wallet' }).click();
  await page.locator('.wallet-sheet').waitFor();
  await heard('Wallet opened');
  await wait(350);
  await meter();
  await page.keyboard.press('Escape');
  await page.locator('.wallet-sheet').waitFor({ state: 'hidden' });
  await heard('Wallet closed');
  await page.getByRole('link', { name: 'Field notes', exact: true }).first().click();
  await page.waitForURL('**/captures');
  await heard('Field notes opened');
  await toggle.click();
  await page.goto(base + '/#index');
  await page.getByRole('group', { name: 'Directory layout' }).waitFor();
  const labels = () => page.locator('.index a.table__link').evaluateAll((nodes) => nodes.map((n) => n.href));
  const gallery = page.getByRole('button', { name: 'Gallery view' });
  const list = page.getByRole('button', { name: 'List view' });
  assert.equal(await gallery.getAttribute('aria-pressed'), 'true');
  const entries = await labels();
  await list.click();
  assert.deepEqual(await labels(), entries);
  await page.reload();
  await list.waitFor();
  assert.equal(await list.getAttribute('aria-pressed'), 'true');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.contexts.length), 0);
  await gallery.click();
  assert.deepEqual(await labels(), entries);
  assert.deepEqual(errors, []);
  console.log('✓ Layout, gestures, audio, reload, keyboard and reduced motion');
} finally {
  await browser.close();
}
