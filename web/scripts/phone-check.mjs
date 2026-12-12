/** Exercise the built phone experience on an isolated Devnet instance (pnpm phone).
 * Requires Playwright Chromium and zbarimg. Add --webkit to exercise WebKit
 * with its native mock camera, or --rent to include a paid Devnet session.
 */
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { chromium, webkit, devices } from 'playwright';

const base = process.env.PHONE_TEST_BASE || 'http://127.0.0.1:8818';
const useWebKit = process.argv.includes('--webkit');
const interrupt = process.argv.includes('--interrupt');
const rent = process.argv.includes('--rent') || interrupt;
const failures = process.argv.includes('--failures');
const json = async (path) => {
  const res = await fetch(base + path);
  assert.ok(res.ok, path);
  return res.json();
};
assert.equal((await json('/api/health')).network, 'devnet', 'Use a disposable local Devnet for phone checks.');
const browser = await chromium.launch({
  args: ['--no-proxy-server', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const mobile = useWebKit ? await webkit.launch({ executablePath: process.env.WEBKIT_PATH || undefined }) : browser;
const host = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const options = {
  ...devices[useWebKit ? 'iPhone 13' : 'Pixel 7'],
  ignoreHTTPSErrors: true,
  deviceScaleFactor: 1,
  locale: useWebKit ? 'zh-CN' : 'en-US',
};
const phone = await mobile.newPage(options);
const errors = [];
for (const page of [phone, host]) {
  page.setDefaultTimeout(13000);
  page.on('pageerror', (e) => errors.push(e.message));
}
const expectStep = (step) => host.locator('.lens-link[data-step="' + step + '"]').waitFor();
const stage = (name) => phone.locator('[data-stage="' + name + '"]').waitFor();
const action = () => phone.locator('.phone-primary').click();
const decode = async () => {
  const png = await host.getByTestId('phone-qr').screenshot();
  return new URL(
    execFileSync('zbarimg', ['--quiet', '--raw', '-'], {
      input: png,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim(),
  );
};
const poll = async (test, timeout = 9500) => {
  const end = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + test);
    await host.waitForTimeout(200);
  }
};
const list = async () => (await json('/api/devices')).devices;
const log = (s) => console.log('✓', s);
try {
  await host.goto(base + '/host');
  const first = await decode();
  assert.equal(first.protocol, 'https:');
  assert.equal(first.pathname + first.search, '/agent/?adapter=phone');
  assert.match(first.hash, /^#pair=[\w-]{22}$/);
  const oldImage = await host.getByTestId('phone-qr').getAttribute('src');
  await host.getByRole('button', { name: 'New code' }).click();
  await poll(async () => (await fetch(base + '/api/phones/' + first.hash.slice(6))).status === 410);
  await host.waitForFunction((old) => {
    const image = document.querySelector('.lens-code');
    return image?.complete && image.src !== old;
  }, oldImage);
  const url = await decode();
  assert.notEqual(url.href, first.href);
  const pair = () => json('/api/phones/' + url.hash.slice(6));
  log('Decode the rendered QR, replace it, and retire the old link');
  const before = await list();
  if (failures) {
    // A half-open connection accepts writes but stops delivering replies.
    // Use browser timers for an actual watchdog test, without advancing the server clock.
    await phone.addInitScript(() => {
      const WebSocketClass = window.WebSocket;
      window.WebSocket = class extends WebSocketClass {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', (e) => {
            if (window.dropAck && JSON.parse(e.data).type === 'agent.heartbeat.ack') e.stopImmediatePropagation();
          });
        }
      };
      window.locks = 0;
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: async () => {
            window.locks++;
            const lock = new EventTarget();
            lock.released = false;
            lock.release = async () => {
              if (!lock.released) {
                lock.released = true;
                window.locks--;
                lock.dispatchEvent(new Event('release'));
              }
            };
            window.screenTest = lock;
            return lock;
          },
        },
      });
    });
  }
  await phone.goto(url.href);
  await expectStep('opened');
  const second = await mobile.newPage(options);
  await second.goto(url.href);
  await second.locator('.handset:not(:has(.phone-primary))').waitFor();
  await second.close();
  log('One phone per link');
  if (!useWebKit) {
    await phone.evaluate(() => {
      const api = navigator.mediaDevices;
      const original = api.getUserMedia.bind(api);
      api.getUserMedia = async () => {
        api.getUserMedia = original;
        throw new DOMException('denied', 'NotAllowedError');
      };
    });
    await action();
    await stage('failed');
    await expectStep('denied');
    log('Permission denial is recoverable');
  }
  if (useWebKit) await phone.context().grantPermissions(['camera']);
  await action();
  await stage('private');
  await phone.waitForFunction(() => document.querySelector('.phone-glass')?.dataset.show === 'true');
  await expectStep('preview');
  assert.equal((await pair()).device, null);
  assert.equal((await list()).length, before.length);
  assert.equal(await phone.locator('video').evaluate((v) => v.srcObject.getAudioTracks().length), 0);
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  log('First frame, microphone off, no registration or public preview');
  await phone.locator('summary').click();
  await phone.locator('input[inputmode=decimal]').fill('0.03');
  await phone.locator('summary').click();
  await action();
  await stage('shared');
  await expectStep('available');
  const id = (await pair()).device.id;
  const device = async () => (await json('/api/devices/' + id)).device;
  await poll(async () => Boolean((await pair()).device?.preview));
  assert.equal((await device()).pricing.pricePerSecondShannons, '3000000');
  await host.waitForFunction(() => document.querySelector('img.lens-view')?.naturalWidth > 0);
  log('Actual idle preview, chosen price, server-confirmed availability');
  if (!useWebKit) {
    await phone.context().setOffline(true);
    await phone.locator('[data-stage=shared][data-live=false]').waitFor();
    await poll(async () => (await device()).status === 'offline');
    await phone.context().setOffline(false);
    await phone.locator('[data-stage=shared][data-live=true]').waitFor();
    await poll(async () => (await pair()).device?.id === id);
    log('Network loss removes availability and reconnects the same listing');
  }
  if (rent) {
    await host.locator('.lens-action').click();
    await host.getByRole('button', { name: 'Connect wallet', exact: true }).click();
    await host.getByRole('button', { name: 'Continue as guest' }).click();
    await host.locator('dialog').waitFor({ state: 'hidden' });
    const take = host.getByTestId('take-control');
    await take.hover();
    await host.mouse.down();
    try {
      await host.waitForURL(/\/cockpit\//, { timeout: 35000 });
    } finally {
      await host.mouse.up();
    }
    await host.waitForFunction(() => document.querySelector('[data-testid=live-video]')?.videoWidth > 0);
    await phone.getByTestId('agent-kill').waitFor();
    await poll(async () => (await pair()).step === 'leased');
    assert.equal((await device()).previewUpdatedAt, null);
    await host.getByTestId('capture').click();
    await poll(async () => (await json('/api/devices/' + id)).fieldLog.length > 0);
    if (interrupt) await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    else await phone.getByTestId('agent-kill').click();
    await host.getByTestId('receipt-paid').waitFor({ timeout: 35000 });
    await poll(async () => !(await device()).currentLeaseId);
    log('Devnet lease, WebRTC video, photo, ' + (interrupt ? 'interrupted host' : 'host stop') + ' and receipt');
    await host.goto(base + '/host');
    if (interrupt) {
      await expectStep('paused');
      assert.equal((await device()).status, 'offline');
      await action();
      await stage('private');
      await action();
    }
    await expectStep('available');
  }
  if (failures) {
    assert.equal(await phone.evaluate(() => window.locks), 1);
    await phone.evaluate(() => window.screenTest.release());
    await phone.locator('.phone-eyebrow').click();
    assert.equal(await phone.evaluate(() => window.locks), 1);
    await phone.evaluate(() => (window.dropAck = true));
    await phone.locator('[data-stage=shared][data-live=false]').waitFor();
    await phone.evaluate(() => (window.dropAck = false));
    await phone.locator('[data-stage=shared][data-live=true]').waitFor();
    log('Released screen lock reacquired, half-open socket replaced after missed acknowledgments');
    await phone.locator('video').evaluate((v) => (v.srcObject.getVideoTracks()[0].enabled = false));
    await stage('paused');
    await expectStep('paused');
    assert.equal(await phone.evaluate(() => window.locks), 0);
    await action();
    await stage('private');
    await action();
    await expectStep('available');
    log('Frozen media pauses sharing and releases screen lock');
  }
  await phone.locator('video').evaluate((v) => v.srcObject.getVideoTracks()[0].stop());
  await stage('paused');
  await expectStep('paused');
  assert.equal((await device()).status, 'offline');
  assert.equal((await device()).previewUpdatedAt, null);
  assert.equal((await fetch(base + '/api/devices/' + id + '/preview.jpg')).status, 404);
  log('Dead camera withdraws the listing and clears the frame');
  await action();
  await stage('private');
  await phone.locator('summary').click();
  await phone.locator('fieldset input').last().uncheck();
  await phone.locator('summary').click();
  await action();
  await expectStep('available');
  assert.equal((await device()).manifest.capture.supported, false);
  await phone.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await stage('paused');
  await expectStep('paused');
  assert.equal(await phone.locator('video').evaluate((v) => v.srcObject), null);
  assert.equal((await device()).status, 'offline');
  log('Saved preferences, capture opt-out, background teardown');
  await action();
  await stage('private');
  await action();
  await expectStep('available');
  await action();
  await stage('done');
  await expectStep('offline');
  assert.equal((await device()).status, 'offline');
  assert.deepEqual(errors, []);
  log('Manual stop, no page errors');
  if (failures) {
    await action();
    await stage('private');
    await action();
    await expectStep('available');
    await phone.context().setOffline(true);
    await expectStep('lost');
    await phone.locator('[data-stage=paused]').waitFor({ timeout: 52000 });
    await phone.context().setOffline(false);
    await expectStep('paused');
    assert.equal(await phone.evaluate(() => window.locks), 0);
    assert.equal((await device()).status, 'offline');
    log('Long outage is bounded, stays private after recovery');
  }
} catch (e) {
  for (const p of [host, phone]) console.error((await p.locator('body').innerText()).slice(0, 550));
  throw e;
} finally {
  if (mobile !== browser) await mobile.close();
  await browser.close();
}
