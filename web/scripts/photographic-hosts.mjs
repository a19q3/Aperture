/** Local preview hosts, one stable browser profile per instrument. */
import { chromium } from 'playwright';
import path from 'node:path';
import { homedir } from 'node:os';
const port = Number(process.argv[2] || 8787);
const base = 'http://localhost:' + port;
const profiles =
  process.env.APERTURE_PROFILES ?? path.join(homedir(), '.local/share/aperture/photographic-hosts', String(port));
const contexts = [];
async function stop() {
  await Promise.all(contexts.map((c) => c.close()));
}
try {
  for (const [adapter, name] of [
    ['moon', 'Tycho lunar telescope'],
    ['diatom', 'Arachnoidiscus microscope'],
  ]) {
    const ctx = await chromium.launchPersistentContext(path.join(profiles, adapter), {
      headless: true,
      args: [
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    });
    contexts.push(ctx);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    page.on('pageerror', (err) => console.error(err.message));
    await page.goto(base + '/agent/?adapter=' + adapter + '&autostart=1');
    await page.locator('[data-testid="agent-status"][data-phase="online"]').waitFor({ timeout: 30000 });
    const input = page.getByLabel('Name', { exact: true });
    if ((await input.inputValue()) !== name) {
      await input.fill(name);
      await page.getByLabel('Place', { exact: true }).fill('Aperture studio');
      await page.getByRole('button', { name: 'Save listing' }).click();
    }
    console.log(name + ' online at ' + base);
  }
  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
    for (const ctx of contexts) ctx.once('close', resolve);
  });
} finally {
  await stop();
}
