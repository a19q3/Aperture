/**
 * Boot a machine in a real browser and check that it goes online.
 *
 *   node agent/scripts/smoke.mjs --base http://127.0.0.1:8790 --adapter telescope
 *   node agent/scripts/smoke.mjs --adapter phone --shot demo-evidence/agent-phone.png
 *
 * The fake camera flags let the phone adapter run headless; a real phone needs
 * none of them, only HTTPS (see `pnpm tls`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const base = arg('base', 'http://127.0.0.1:8790').replace(/\/$/, '');
const adapter = arg('adapter', 'telescope');
const shot = arg('shot', '');
const expectSimulation = adapter !== 'phone';

const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await browser.newPage({ viewport: { width: 960, height: 1180 } });
const problems = [];
page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') problems.push(`console: ${message.text()}`);
});

let ok = true;
const check = (label, condition, detail) => {
  if (!condition) ok = false;
  console.log(`${condition ? '✓' : '✗'} ${label} — ${detail}`);
};

try {
  await page.goto(`${base}/agent/?adapter=${adapter}&autostart=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="agent-status"][data-phase="online"]', { timeout: 30_000 });
  check('the host console goes online', true, `${adapter} adapter`);

  const deviceId = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.readout div')];
    const row = rows.find((entry) => entry.querySelector('dt')?.textContent === 'Device');
    return row?.querySelector('dd')?.textContent?.trim() ?? null;
  });
  check('the console knows its device id', Boolean(deviceId), String(deviceId));

  const listed = await (await fetch(`${base}/api/devices`)).json();
  const device = listed.devices.find((entry) => entry.id === deviceId);
  check('the marketplace lists the machine', Boolean(device), `${listed.devices.length} device(s) listed`);
  if (device) {
    check('it is available', device.status === 'available', `status ${device.status}`);
    check(
      'simulation is labelled honestly',
      device.manifest.simulation === expectSimulation,
      `simulation=${device.manifest.simulation} for ${device.manifest.kind} “${device.manifest.name}”`,
    );
    console.log(`  controls: ${device.manifest.controls.map((c) => c.id).join(', ') || '(none measured)'}`);
    console.log(`  media:    ${device.manifest.media.width}×${device.manifest.media.height} @ ${device.manifest.media.fps} fps`);

    // A preview frame should arrive within a couple of seconds.
    let previewBytes = 0;
    for (let attempt = 0; attempt < 10 && previewBytes === 0; attempt += 1) {
      await page.waitForTimeout(600);
      const response = await fetch(`${base}/api/devices/${device.id}/preview.jpg`);
      if (response.ok) previewBytes = (await response.arrayBuffer()).byteLength;
    }
    check('a preview frame reaches the marketplace', previewBytes > 0, `${previewBytes} bytes`);
  }

  if (shot) {
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    await page.screenshot({ path: shot, fullPage: true });
    console.log(`  screenshot → ${shot}`);
  }
  check('no page errors', problems.length === 0, problems.slice(0, 3).join(' | ') || 'clean');
} catch (error) {
  ok = false;
  console.log(`✗ ${error.message}`);
  if (problems.length) console.log(`  ${problems.slice(0, 3).join(' | ')}`);
} finally {
  await browser.close();
}

process.exit(ok ? 0 : 1);
