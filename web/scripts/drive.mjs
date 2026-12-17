/**
 * The end-to-end demonstration, in two real browser contexts on one machine.
 *
 *   node web/scripts/drive.mjs --base http://127.0.0.1:8790
 *
 * A host opens the agent twice (a simulated telescope and a camera with a fake
 * device behind it), lists them, and a renter browses the index, takes control
 * with a press and a hold, operates the machine over a live WebRTC image,
 * captures a plate, renews, lets go — and then loses a second lease to the
 * host's kill switch. Every payment is a real Fiber hold invoice on the
 * self-hosted nodes; nothing here is mocked.
 *
 * Screenshots and a JSON report are written to demo-evidence/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const base = arg('base', `http://127.0.0.1:${process.env.PORT ?? 8787}`).replace(/\/$/, '');
const outDir = arg('out', 'demo-evidence');
fs.mkdirSync(outDir, { recursive: true });

// The server leases only to a renter token, and writes the demo renter's token
// into its data directory at boot.
const readSecret = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
};
const token = arg(
  'token',
  process.env.APERTURE_RENTER_TOKEN ?? readSecret(arg('token-file', process.env.APERTURE_TOKEN_FILE ?? 'server/data/renter-token.txt')),
);
if (!token) throw new Error('a renter token is required: pass --token or --token-file');
const withToken = (route) => `${base}${route}${route.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;

const results = [];
const facts = {};
let recordedPage;
let recordingStarted;
const check = (label, ok, detail = '') => {
  results.push({ label, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` — ${detail}` : ''}`);
};

const api = async (route) => {
  const response = await fetch(`${base}${route}`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`${route} → ${response.status}`);
  return response.json();
};

const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    ...(arg('camera-file', '') ? ['--use-file-for-fake-video-capture=' + path.resolve(arg('camera-file', ''))] : []),
    '--autoplay-policy=no-user-gesture-required',
    // Two browsers on one machine without an mDNS responder: Chromium hides
    // local addresses behind `.local` names that nothing here can resolve.
    // Real deployments get server-reflexive candidates from the ICE servers in
    // the server's configuration instead.
    '--disable-features=WebRtcHideLocalIpsWithMdns',
  ],
});

const problems = { host: [], renter: [] };
/** Every request that came back with an error status, and what it said. */
const refusals = [];
const refusalReads = [];
/** Every call a page made to the lease endpoints, in order, with its status. */
const leaseCalls = [];
/** Lease requests that have been sent and not yet answered. */
const leaseInFlight = new Set();

/**
 * Wait until the lease endpoints have been quiet for a moment. A press that
 * lets go answers its invoice a little later, and that answer can start the
 * cancellation — so quiet has to hold across the gap, not merely be observed
 * once. Pressing again inside that gap races the older invoice, and one of the
 * two requests is then refused: correct, but not what the step is testing.
 */
const leaseQuiet = async (page, timeout = 15_000) => {
  const deadline = Date.now() + timeout;
  let quietSince = Date.now();
  for (;;) {
    if (leaseInFlight.size > 0) quietSince = Date.now();
    if (Date.now() - quietSince > 400) return;
    if (Date.now() > deadline) return;
    await page.waitForTimeout(50);
  }
};
const watch = (page, bucket) => {
  page.on('pageerror', (error) => problems[bucket].push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems[bucket].push(`console: ${message.text()}`);
  });
  // The console line only says "409". The endpoint and its reason say which
  // fact the server refused on, which is the difference between a flaky run and
  // a real defect.
  // Requests as well as responses: a call that was sent and never answered is
  // the one that leaves a machine reserved with nobody looking at it.
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/leases')) return;
    leaseInFlight.add(request);
    leaseCalls.push({ bucket, at: Date.now(), method: request.method(), path: url.pathname, status: 'sent' });
  });
  page.on('requestfinished', (request) => {
    leaseInFlight.delete(request);
  });
  page.on('requestfailed', (request) => {
    leaseInFlight.delete(request);
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/leases')) return;
    leaseCalls.push({
      bucket,
      at: Date.now(),
      method: request.method(),
      path: url.pathname,
      status: 'failed',
      error: request.failure()?.errorText ?? null,
    });
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/leases')) {
      const entry = {
        bucket,
        at: Date.now(),
        method: response.request().method(),
        path: url.pathname,
        status: response.status(),
        body: null,
      };
      leaseCalls.push(entry);
      if (response.request().method() === 'POST' && url.pathname === '/api/leases') {
        refusalReads.push(
          response
            .text()
            .then((text) => {
              entry.body = text.slice(0, 300);
            })
            .catch(() => {}),
        );
      }
    }
    if (response.status() < 400) return;
    const entry = {
      bucket,
      status: response.status(),
      method: response.request().method(),
      path: new URL(response.url()).pathname,
      body: null,
    };
    refusals.push(entry);
    refusalReads.push(
      response
        .text()
        .then((text) => {
          entry.body = text.slice(0, 500);
        })
        .catch(() => {}),
    );
  });
};

const shot = async (page, name, options = {}) => {
  // A room change is an aperture closing over the page. Never photograph one by
  // accident, and never let a half-covered receipt stand as evidence.
  await page.waitForSelector('.iris', { state: 'detached', timeout: 5_000 }).catch(() => {});
  // The index's window is the same object, and the same rule applies to it: a
  // frame caught mid-swap would stand as evidence of a window nobody sees.
  await page
    .waitForSelector('.discovery__window[data-covered="true"]', { state: 'detached', timeout: 5_000 })
    .catch(() => {});
  // First light is 700 ms of blades parting over the stage, and a frame caught
  // inside that would show an image nobody sees.
  await page.waitForSelector('.stage__reveal', { state: 'detached', timeout: 5_000 }).catch(() => {});
  // The index reveals its sections on scroll, so a full-page frame has to be
  // reached the way a visitor reaches it: down the page, then back to the top.
  // Without this everything below the fold is still at opacity 0 and the
  // evidence would show a page nobody sees.
  if (options.fullPage) {
    await page
      .evaluate(async () => {
        const step = Math.max(320, Math.round(window.innerHeight * 0.8));
        for (let y = 0; y <= document.documentElement.scrollHeight; y += step) {
          window.scrollTo(0, y);
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        window.scrollTo(0, 0);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      })
      .catch(() => {});
  }
  // A page that is still assembling is not evidence of what a visitor sees, and
  // motion.ts says so on <html>: the attribute is 'running' while a choreography
  // is in flight.
  await page
    .waitForFunction(() => document.documentElement.dataset.motion !== 'running', null, { timeout: 10_000 })
    .catch(() => {});
  // Entrance motion is part of the composition, so wait for it to finish. Only
  // finite animations are waited for: the breathing of unconfirmed money is
  // infinite, and that is the one thing a frame is supposed to catch.
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (animation) =>
              animation.playState !== 'running' || animation.effect?.getComputedTiming().iterations === Infinity,
          ),
      null,
      { timeout: 5_000 },
    )
    .catch(() => {});
  // A loaded image is not yet a painted one: with lazy loading and async
  // decoding a plate can report its natural size and still be blank for a
  // frame or two. Evidence waits for the decode, not for the download.
  await page
    .evaluate(
      () =>
        Promise.all(
          [...document.images].map((img) =>
            img.complete && img.naturalWidth > 0
              ? Promise.race([
                  img.decode().catch(() => {}),
                  new Promise((resolve) => {
                    setTimeout(resolve, 3_000);
                  }),
                ])
              : null,
          ),
        ),
    )
    .catch(() => {});
  if (page === recordedPage) {
    facts.recording[name] = (Date.now() - recordingStarted) / 1000;
  }
  const file = path.join(outDir, `e2e-${name}.png`);
  await page.screenshot({ path: file, fullPage: Boolean(options.fullPage) });
  return file;
};

const waitForVideo = (page, timeout = 45_000) =>
  page.waitForFunction(
    () => {
      const video = document.querySelector('[data-testid="live-video"]');
      return Boolean(video && video.videoWidth > 0 && video.readyState >= 2);
    },
    null,
    { timeout },
  );

/** Press and hold "Take control" until the payment locks and the cockpit opens. */
async function holdToControl(page, { duringHold } = {}) {
  const button = page.getByTestId('take-control');
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (!box) throw new Error('the Take control button has no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    if (duringHold) await duringHold();
    await page.waitForURL(/\/cockpit\/lease_/, { timeout: 90_000 });
  } finally {
    await page.mouse.up();
  }
  return new URL(page.url()).pathname.split('/cockpit/')[1] ?? '';
}

let exitCode = 1;
try {
  /* ── The host side ─────────────────────────────────────────────────────── */

  const hostTelescope = await browser.newPage({ viewport: { width: 960, height: 1180 } });
  watch(hostTelescope, 'host');
  await hostTelescope.goto(`${base}/agent/?adapter=telescope&autostart=1`, { waitUntil: 'domcontentloaded' });
  await hostTelescope.waitForSelector('[data-testid="agent-status"][data-phase="online"]', { timeout: 40_000 });
  check('a simulated telescope goes online from the agent page', true, 'adapter=telescope');
  await hostTelescope.getByLabel('Name').fill('Orion field telescope');
  await hostTelescope.getByLabel('Place').fill('Local observatory');
  await hostTelescope.getByRole('button', {name:'Save listing'}).click();
  const hostAperture = await hostTelescope.locator('[data-testid="agent-status"] .aperture').count();
  check('the host console shows the machine’s aperture', hostAperture === 1, `${hostAperture} aperture in the status`);

  const hostPhone = await browser.newPage({ viewport: { width: 960, height: 1180 } });
  watch(hostPhone, 'host');
  await hostPhone.goto(`${base}/agent/?adapter=phone&autostart=1`, { waitUntil: 'domcontentloaded' });
  await hostPhone.waitForSelector('[data-testid="agent-status"][data-phase="online"]', { timeout: 40_000 });
  check('a camera goes online from the agent page', true, 'adapter=phone');

  // Frame H2 — set the price. The listing is edited through the real form.
  await hostPhone.getByLabel('Name').fill('Recorded demo camera');
  await hostPhone.getByLabel('Place').fill('Shanghai');
  await hostPhone.getByLabel('Price per second (CKB)').fill('0.02');
  await hostPhone.getByLabel('Notes for renters').fill('Recorded fixture played through a browser camera for the end-to-end demonstration.');
  await hostPhone.getByRole('button', { name: 'Save listing' }).click();
  await hostPhone.waitForTimeout(1200);

  let devices = (await api('/api/devices')).devices;
  const telescope = devices.find((device) => device.manifest.kind === 'telescope' && device.status === 'available');
  const camera = devices.find((device) => device.manifest.kind === 'camera' && device.status === 'available' && device.manifest.name === 'Recorded demo camera');
  check('the index lists both machines', Boolean(telescope && camera), `${devices.length} listed`);
  check('the telescope is labelled a simulation', telescope?.manifest.simulation === true, telescope?.manifest.name);
  check('the browser test camera is identified as a simulated input', camera?.manifest.simulation === true && camera.manifest.media.width > 0, `${camera?.manifest.name} · ${camera?.manifest.place.label}`);
  check('the host set the camera price', camera?.pricing.pricePerSecondShannons === '2000000', `${camera?.pricing.pricePerSecondShannons} shannons/s`);
  facts.devices = devices.map((device) => ({
    id: device.id,
    name: device.manifest.name,
    kind: device.manifest.kind,
    simulation: device.manifest.simulation,
    status: device.status,
    pricePerSecondShannons: device.pricing.pricePerSecondShannons,
  }));

  /* ── The renter: Frame 1, the index ────────────────────────────────────── */

  const recordDir = arg('record-dir', '');
  const width = Number(arg('width', '1440'));
  const height = Number(arg('height', width < 600 ? '844' : '900'));
  const renter = await browser.newPage({
    viewport: { width, height },
    ...(recordDir ? { recordVideo: { dir: recordDir, size: { width, height } } } : {}),
  });
  if (recordDir) {
    recordedPage = renter;
    recordingStarted = Date.now();
    facts.recording = {};
  }
  watch(renter, 'renter');
  // The link carries the renter token the server printed at boot; the app keeps
  // it and takes it out of the address bar.
  await renter.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
  await renter.waitForSelector(`[data-testid="row-${telescope.id}"]`, { timeout: 20_000 });
  await renter.waitForFunction(
    () => [...document.querySelectorAll('.preview__img')].every((img) => img.naturalWidth > 0),
    null,
    { timeout: 20_000 },
  );
  check('the index shows a live frame from every machine', true, `${devices.length} previews decoded`);

  const opticalStage = renter.locator('.optical-stage');
  await renter.getByRole('link', { name: 'Open the iris' }).click();
  await renter.waitForFunction(() => document.querySelector('.optical-stage canvas')?.style.opacity === '1').catch(async error => { throw new Error(error.message + ' entrance: ' + await renter.locator('.optical-stage').evaluate(e => JSON.stringify({data:e.dataset,scroll:scrollY,hidden:document.hidden,canvas:e.querySelector('canvas')?.style.opacity}))); });
  async function opticalFrame(fraction) {
    await renter.locator('.optical-track').evaluate((rail, t) => {
      window.scrollTo({top: rail.offsetTop + (rail.offsetHeight - rail.firstElementChild.clientHeight) * t, behavior:'instant'});
    }, fraction);
    await renter.waitForFunction((target) => {
      const { progress, frameReady, scrub } = document.querySelector('.optical-stage').dataset;
      return Math.abs(Number(progress) - target) < .004 && frameReady === 'true' && scrub === 'settled';
    }, fraction).catch(async error => {
      throw new Error('Hero frame at ' + fraction + ': ' + await opticalStage.evaluate(e => JSON.stringify(e.dataset)) + ' ' + error.message);
    });
    await renter.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return opticalStage.locator('canvas').evaluate(canvas => canvas.toDataURL('image/jpeg', .12));
  }
  const irisMiddle = await opticalFrame(.45);
  const irisOpen = await opticalFrame(.8);
  const irisBack = await opticalFrame(.45);
  check('native scrolling opens the iris and reverses to the same photographed frame', irisMiddle !== irisOpen && irisMiddle === irisBack);
  await renter.getByRole('button', {name: /Show frame A/}).click();
  const focusCompare = renter.getByRole('slider', {name:'Compare recorded focus frames'});
  await focusCompare.focus(); await renter.keyboard.press('Home');
  check('both recorded focus endpoints are keyboard accessible', await focusCompare.inputValue() === '0');
  await renter.getByRole('button', {name: /Show frame A/}).click();
  await renter.locator('.study-side .ink-action').click();
  await renter.getByRole('button', {name: /See current host preview/}).waitFor();
  const plannedReservation = renter.url();
  check('the registered study follows the visitor into the real instrument listing', await renter.locator('.focus-frame').count() === 1);
  await renter.getByRole('link', {name:'Focus study', exact: true}).click();
  const cover = renter.locator('.edition__photo');
  await cover.evaluate(img => img.decode());
  await renter.getByRole('button', { name: 'Play field film' , exact: false }).click();
  await renter.waitForFunction(() => document.querySelector('dialog video')?.currentTime > 0);
  check('the editorial field film plays separately from device feeds', await renter.getByRole('dialog', {name: 'Editorial film'}).isVisible());
  await renter.keyboard.press('Escape');
  await renter.getByRole('dialog', {name: 'Editorial film'}).waitFor({state:'hidden'});
  const opener = renter.getByRole('button', { name: /Play field film/ });
  check('closing the film returns keyboard focus', await opener.evaluate(el => el === document.activeElement));
  const fieldNavigation = renter.getByRole('tablist', { name: 'Choose a field of exploration' });
  await fieldNavigation.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const fieldGeometry = () => fieldNavigation.evaluate(async el => {
    await new Promise(requestAnimationFrame);
    return [scrollY, ...Array.from(el.children).flatMap(tab => {
      const { x, y, width } = tab.getBoundingClientRect();
      return [x, y, width];
    })];
  });
  const initialFieldGeometry = await fieldGeometry();
  await fieldNavigation.getByRole('tab', { name: 'Deep ocean' }).click();
  await renter.locator('.field-instrument__link').filter({ hasText: camera.manifest.name }).waitFor();
  check('the selected field offers the matching available instrument',
    (await renter.locator('.field-instrument__link').getAttribute('href')) === '/devices/' + camera.id);
  await fieldNavigation.getByRole('tab', { name: 'Microscopy' }).click();
  await cover.evaluate(img => img.decode());
  check('field changes keep all four tabs and the viewport stationary',
    JSON.stringify(await fieldGeometry()) === JSON.stringify(initialFieldGeometry));
  await renter.getByRole('button', { name: 'Watch telescope demo' }).waitFor();
  check('fields without instruments offer a recorded session', await renter.locator('.field-instrument__empty').isVisible());
  await renter.getByRole('button', { name: 'Watch telescope demo' }).click();
  await renter.waitForFunction(() => document.querySelector('dialog video')?.currentTime > 0);
  const chapter = renter.getByRole('button', {name:'Receipt',exact:true});
  await chapter.click();
  check('the recorded walkthrough plays and seeks to a chapter', await renter.locator('dialog video').evaluate(v => v.currentTime > 5));
  await renter.keyboard.press('Escape');
  await fieldNavigation.getByRole('tab', { name: 'Night sky' }).click();
  const instrumentFilters = renter.getByRole('navigation', { name: 'Filter by kind' });
  const allInstruments = instrumentFilters.getByRole('button', { name: /^All(?: \d+)?$/ });
  await allInstruments.click();
  await renter.getByTestId('row-' + camera.id).waitFor();
  const world = await renter.getByTestId('world-state').innerText();
  check('the directory reports actual availability', world.startsWith(devices.filter(d => d.status === 'available').length + ' available'), world);
  await instrumentFilters.getByRole('button', { name: /^Telescopes(?: \d+)?$/ }).click();
  await renter.getByTestId('row-' + camera.id).waitFor({state: 'detached'});
  check('category selection exposes the matching machine', await renter.getByTestId('row-' + telescope.id).isVisible()
    && !(await renter.getByTestId('row-' + camera.id).count()));
  await allInstruments.click();
  await renter.getByTestId('row-' + camera.id).waitFor();

  const soundPressed = await renter.getByTestId('sound-toggle').getAttribute('aria-pressed');
  check('a new visitor has sound enabled by default', soundPressed === 'true', `aria-pressed=${soundPressed}`);
  const readTopbar = () => renter.locator('.site-header').evaluate(header =>
    [header, ...header.querySelectorAll('a, button')].map(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height, getComputedStyle(element).backgroundColor];
    }),
  );
  await renter.evaluate(() => document.fonts.ready);
  const exploreTopbar = await readTopbar();
  // Playwright centres whatever it clicks, so stepping the window has left the
  // page scrolled past the header. The first frame of the evidence is the
  // composition as a visitor meets it, from the top, and whole: at 1440×900 the
  // window itself sits below the fold, and a frame that cuts the circle in half
  // would show a window nobody sees.
  await renter.evaluate(() => window.scrollTo(0, 0));
  await shot(renter, '01-index', { fullPage: true });

  /* ── Frame 2, the specimen ─────────────────────────────────────────────── */

  await renter.locator(`[data-testid="row-${telescope.id}"] a`).click();
  await renter.waitForURL(/\/devices\//);
  await renter.waitForFunction(() => {
    const img = document.querySelector('[data-testid="device-preview"]');
    return Boolean(img && img.naturalWidth > 0);
  });
  check('the specimen page opens on the machine’s own frame', true, renter.url());
  await renter.goto(plannedReservation);
  await renter.getByText('Planned focus · 92 µm', { exact: true }).waitFor();
  const chosen = renter.getByRole('radio', {checked: true});
  const firstDuration = await chosen.innerText();
  await chosen.focus();
  await renter.keyboard.press('ArrowRight');
  check('arrow keys select a new rental duration', (await chosen.innerText()) !== firstDuration);
  await renter.keyboard.press('ArrowLeft');
  await renter.waitForFunction(() => !document.querySelector('[data-testid="take-control"]')?.disabled);
  await shot(renter, '02-specimen');

  /* ── Frame 3, the key: letting go early costs nothing ──────────────────── */

  const spentBefore = (await api('/api/ledger')).renterSpentShannons;
  {
    const button = renter.getByTestId('take-control');
    await button.scrollIntoViewIfNeeded();
    const box = await button.boundingBox();
    await renter.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await renter.mouse.down();
    await renter.waitForTimeout(350);
    await renter.mouse.up();
    await renter.getByTestId('released-note').waitFor({ timeout: 10_000 });
    const note = (await renter.getByTestId('released-note').textContent()) ?? '';
    const spentAfter = (await api('/api/ledger')).renterSpentShannons;
    check('letting go before the payment leaves cancels the invoice', /nothing was charged/i.test(note), note);
    check('and the renter has spent nothing', spentBefore === spentAfter, `${spentBefore} → ${spentAfter} shannons`);
    await shot(renter, '03-let-go');
  }

  // The invoice from the let-go may still be on its way to the server, and its
  // answer may still be cancelling it. Pressing the key inside that window
  // races it, and the machine can only be reserved once.
  await leaseQuiet(renter);

  /* ── Frame 3 → 4: hold, pay, first light ───────────────────────────────── */

  await renter.getByRole('radio', { name: '1 min' }).click();
  let leaseId = '';
  // On a local payment network the funds lock in a fraction of a second, so the
  // travelling frame is taken from a screencast of the page while the real
  // payment is in flight: nothing is slowed down and nothing is faked. The page
  // itself stamps every phase of the hold, so the frames can be split into
  // "travelling" and "the iris closing over the room" — and nothing depends on
  // the driver polling a page that is busy being photographed.
  await renter.evaluate(() => {
    const button = document.querySelector('[data-testid="take-control"]');
    window.__holdPhases = [];
    if (!button) return;
    const stamp = () => {
      const phase = button.getAttribute('data-phase');
      const log = window.__holdPhases;
      if (phase && log[log.length - 1]?.phase !== phase) {
        log.push({ phase, at: performance.timeOrigin + performance.now() });
      }
    };
    new MutationObserver(stamp).observe(button, { attributes: true, attributeFilter: ['data-phase'] });
    stamp();
  });
  const cast = await renter.context().newCDPSession(renter);
  const castFrames = [];
  cast.on('Page.screencastFrame', (frame) => {
    castFrames.push({ ts: frame.metadata.timestamp, data: frame.data });
    void cast.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
  });
  await renter.bringToFront();
  await cast.send('Page.startScreencast', { format: 'png', everyNthFrame: 2 });
  try {
    leaseId = await holdToControl(renter);
  } catch (error) {
    check('holding takes control', false, error.message);
    await shot(renter, '04-paying-failed');
    throw error;
  } finally {
    await cast.send('Page.stopScreencast').catch(() => {});
    await cast.detach().catch(() => {});
  }
  const cockpitAt = Date.now() / 1000;
  {
    const phases = await renter.evaluate(() => window.__holdPhases ?? []);
    const started = phases.find((entry) => entry.phase === 'paying');
    const locked = phases.find((entry) => entry.phase === 'locked');
    const payingAt = started ? started.at / 1000 : cockpitAt;
    const lockedAt = locked ? locked.at / 1000 : cockpitAt;
    const nearest = (frames, target) =>
      frames.reduce(
        (closest, frame) => (Math.abs(frame.ts - target) < Math.abs(closest.ts - target) ? frame : closest),
        frames[0],
      );
    const travelling = castFrames.filter((frame) => frame.ts >= payingAt && frame.ts <= lockedAt);
    const iris = castFrames.filter((frame) => frame.ts > lockedAt && frame.ts <= cockpitAt);
    const paying = nearest(travelling, payingAt + (lockedAt - payingAt) * 0.55);
    const closing = nearest(iris, lockedAt + (cockpitAt - lockedAt) * 0.5);
    if (paying) fs.writeFileSync(path.join(outDir, 'e2e-04-paying.png'), Buffer.from(paying.data, 'base64'));
    if (closing) fs.writeFileSync(path.join(outDir, 'e2e-04b-iris.png'), Buffer.from(closing.data, 'base64'));
    const travelMs = Math.round((lockedAt - payingAt) * 1000);
    facts.payment = {
      frames: castFrames.length,
      travellingFrames: travelling.length,
      travelMs,
      photographed: Boolean(paying),
      irisPhotographed: Boolean(closing),
      phases,
    };
    check(
      'the travelling payment is photographed while it is in flight',
      Boolean(started) && Boolean(locked) && travelling.length > 0,
      `${travelMs} ms in flight · ${travelling.length} frame(s) · ${phases.map((entry) => entry.phase).join(' → ')}`,
    );
  }
  check('holding the key opens the cockpit', leaseId.startsWith('lease_'), leaseId);
  check('the black topbar stays fixed from explore to cockpit',
    exploreTopbar[0][1] === 0 && exploreTopbar[0][4] === 'rgb(0, 0, 0)' &&
    JSON.stringify(await readTopbar()) === JSON.stringify(exploreTopbar));
  facts.leaseId = leaseId;

  await renter.waitForSelector('[data-testid="cockpit"]', { timeout: 10_000 }).catch(() => undefined);
  await waitForVideo(renter);
  await renter.getByRole('button', { name: 'Apply focus', exact: true }).click();
  await renter.getByText('Instrument at planned focus').waitFor();
  check('the instrument acknowledges the focus carried from the study',
    await renter.locator('input[aria-label="Focus"]').inputValue() === '92');
  const video = await renter.evaluate(() => {
    const element = document.querySelector('[data-testid="live-video"]');
    return { width: element.videoWidth, height: element.videoHeight };
  });
  check('the live image arrives over WebRTC', video.width > 0, `${video.width}×${video.height}`);
  facts.video = video;

  await renter.getByTestId('first-light').waitFor({ timeout: 6000 }).catch(() => undefined);
  if (!(await renter.getByTestId('first-light').isVisible().catch(() => false))) {
    // Watch the stage for a few seconds: what matters is whether the media
    // state flips after the image has already arrived.
    const observed = await renter.evaluate(
      () =>
        new Promise((resolve) => {
          const stage = document.querySelector('.stage');
          const log = [];
          const record = () =>
            log.push(
              `${stage?.getAttribute('data-video') ?? '?'} | ${document.querySelector('[data-testid="lease-state"]')?.textContent ?? '?'} | ${document.querySelector('[data-testid="cockpit-fault"]')?.textContent ?? ''}`,
            );
          record();
          const timer = setInterval(record, 400);
          setTimeout(() => {
            clearInterval(timer);
            resolve(log);
          }, 6000);
        }),
    );
    console.log(`  stage over time: ${JSON.stringify([...new Set(observed)])}`);
    await shot(renter, '05-first-light-missing');
  }
  const firstLight = (await renter.getByTestId('first-light').textContent()) ?? '';
  check('the first-light line is measured, not asserted', /You are operating a simulated telescope.*\d+ ms\./.test(firstLight), firstLight);
  facts.firstLight = firstLight;
  await shot(renter, '05-first-light');

  /* ── Frame 5, the work: a control, acknowledged by the machine ──────────── */

  const live = await api(`/api/leases/${leaseId}`);
  const rangeSpec = live.lease ? (await api(`/api/devices/${telescope.id}`)).device.manifest.controls.find((c) => c.type === 'range') : null;
  if (rangeSpec) {
    const input = renter.locator(`.control input[aria-label="${rangeSpec.label}"]`).first();
    await input.scrollIntoViewIfNeeded();
    await input.focus();
    const before = await input.inputValue();
    for (let i = 0; i < 4; i += 1) await renter.keyboard.press('ArrowRight');
    // The inner locator is queried relative to the control, so it must not
    // repeat the `.control` ancestor.
    const ack = renter
      .locator('.control')
      .filter({ has: renter.locator(`input[aria-label="${rangeSpec.label}"]`) })
      .locator('.control__ack').filter({hasText:'Answered in'});
    await ack.waitFor({ timeout: 15_000 });
    const ackText = (await ack.textContent()) ?? '';
    const after = await input.inputValue();
    check(`moving ${rangeSpec.label} is answered by the machine`, /Answered in \d+ ms/.test(ackText), `${before} → ${after} · ${ackText}`);
    facts.control = { id: rangeSpec.id, before, after, ack: ackText };
  } else {
    check('the machine exposes a range control', false, 'none found');
  }

  /* ── Frame 6, the record: a plate ──────────────────────────────────────── */

  await renter.getByLabel('Caption').fill('first light, simulated');
  await renter.getByTestId('capture').click();
  await renter.waitForSelector('[data-testid="capture-strip"] img', { timeout: 25_000 });
  await renter.waitForFunction(() => {
    const img = document.querySelector('[data-testid="capture-strip"] img');
    return Boolean(img && img.naturalWidth > 0);
  });
  check('a plate is captured and stored', true, 'the strip shows the frame');
  const stageBox = await renter.locator('.stage').boundingBox();
  check('capturing a plate keeps the instrument image in view', stageBox && stageBox.y >= 0 && stageBox.y + stageBox.height <= height);
  await renter.getByRole('button', { name: 'Grid', exact: true }).click();
  await renter.getByRole('button', { name: 'Reference', exact: true }).click();
  check('the viewfinder can overlay its grid and a saved reference on live video',
    await renter.locator('.stage-grid').isVisible() && await renter.locator('.stage-reference img').isVisible());
  await renter.getByRole('button', { name: 'Reference', exact: true }).click();
  await renter.getByRole('button', { name: 'Grid', exact: true }).click();
  await renter.getByRole('slider', { name: 'Focus', exact: true }).press('End');
  await renter.waitForFunction(() => parseFloat(document.querySelector('.focus-reading strong')?.textContent ?? '') > 10);
  await renter.getByLabel('Caption').fill('second exposure, simulated');
  await renter.getByTestId('capture').click();
  await renter.locator('[data-testid="capture-strip"] img').nth(1).waitFor();
  await shot(renter, '06-capture');

  /* ── Frame 5: renewal ──────────────────────────────────────────────────── */

  await renter.getByTestId('renew').click();
  await renter.waitForFunction(() => document.querySelector('.meter__facts')?.textContent?.includes('2 min'), null, {
    timeout: 30_000,
  });
  const renewed = await api(`/api/leases/${leaseId}`);
  check('renewal buys a second block without dropping the machine', renewed.lease.purchasedSeconds === 120 && renewed.lease.state === 'active', `${renewed.lease.purchasedSeconds} s purchased · ${renewed.lease.state}`);
  await shot(renter, '07-renewed');

  /* ── Frame 7, the handover ─────────────────────────────────────────────── */

  await renter.getByTestId('release').click();
  await renter.getByTestId('receipt').waitFor({ timeout: 30_000 });
  // The receipt appears while the Fiber calls are still in flight; wait for the
  // figure rather than reading a transient "settling…".
  await renter.waitForFunction(
    () => document.querySelector('[data-testid="receipt-settled"]')?.textContent?.includes('CKB'),
    null,
    { timeout: 30_000 },
  );
  const settled = (await renter.getByTestId('receipt-settled').textContent()) ?? '';
  const returned = (await renter.getByTestId('receipt-returned').textContent()) ?? '';
  const ended = await api(`/api/leases/${leaseId}`);
  check('letting go settles only the time used', ended.lease.state === 'settled' && /[1-9]/.test(settled), `${ended.lease.state} · settled ${settled.trim()}`);
  check('and returns the unused seconds', /[1-9]/.test(returned), `returned ${returned.trim()}`);
  const net = ended.lease.payments.reduce((sum, payment) => {
    if (payment.status !== 'settled') return sum;
    const amount = BigInt(payment.amountShannons);
    return payment.blockSeconds ? sum + amount + BigInt(payment.feeShannons ?? '0') : sum - amount;
  }, 0n);
  const displayed = await renter.getByTestId('receipt-paid').innerText();
  check('the receipt total matches settled blocks plus renter fees less confirmed refunds',
    displayed.includes((Number(net) / 1e8).toFixed(4)), displayed);
  facts.receipt = { settled: settled.trim(), returned: returned.trim(), consumedSeconds: ended.lease.consumedSeconds };
  const receiptFigure = await renter.getByTestId('receipt-paid').boundingBox();
  check('the end-of-session total is visible without scrolling', receiptFigure && receiptFigure.y >= 0 && receiptFigure.y + receiptFigure.height <= height);
  await shot(renter, '08-receipt');

  await renter.reload();
  await renter.waitForFunction(() => document.querySelector('.session-plate img')?.naturalWidth > 0);
  check('the latest plate and its receipt survive reloading the ended session',
    await renter.getByTestId('receipt').isVisible() && await renter.locator('.session-plate .plate__caption').textContent() === 'second exposure, simulated');

  const ledger = await api('/api/ledger');
  check('the ledger has the host paid and the plate counted', BigInt(ledger.hostEarnedShannons) > 0n && ledger.captures >= 1, `${ledger.hostEarnedShannons} shannons · ${ledger.captures} plate(s)`);
  facts.ledger = {
    hostEarnedShannons: ledger.hostEarnedShannons,
    renterSpentShannons: ledger.renterSpentShannons,
    routingFeesShannons: ledger.routingFeesShannons,
    leases: ledger.leases,
    seconds: ledger.seconds,
    captures: ledger.captures,
  };

  /* ── Frame H4, the kill switch ─────────────────────────────────────────── */

  await renter.getByTestId('receipt-done').click();
  await renter.waitForURL(`${base}/#index`, { timeout: 15_000 });
  await renter.waitForSelector(`[data-testid="row-${camera.id}"]`, { timeout: 20_000 });
  await renter.locator(`[data-testid="row-${camera.id}"] a`).click();
  await renter.waitForURL(/\/devices\//);
  await renter.getByRole('radio', { name: '1 min' }).click();
  const secondLease = await holdToControl(renter);
  await waitForVideo(renter);
  check('the camera lease is live before the host intervenes', secondLease.startsWith('lease_'), secondLease);

  await hostPhone.getByTestId('agent-kill').click();
  await renter.getByTestId('receipt').waitFor({ timeout: 30_000 });
  const killedAtOnce = await api(`/api/leases/${secondLease}`);
  check(
    'the host’s kill switch ends the lease at once',
    ['refunded', 'refunding'].includes(killedAtOnce.lease.state),
    killedAtOnce.lease.state,
  );
  // While the nodes are still deciding, the receipt says so rather than picking
  // an answer. What the renter is told about the money is only final once they
  // have, so read the headline then — not the honest half-way sentence.
  await renter
    .waitForSelector('[data-testid="receipt-pending-note"]', { state: 'detached', timeout: 60_000 })
    .catch(() => undefined);
  const killed = await api(`/api/leases/${secondLease}`);
  const headline = (await renter.locator('.receipt__headline').textContent()) ?? '';
  check('the renter is told what happened to the money', /host ended the lease/i.test(headline), headline);
  check('nothing was settled for the killed lease', killed.lease.settledShannons === '0', `${killed.lease.settledShannons} shannons`);
  facts.killSwitch = { leaseId: secondLease, state: killed.lease.state, headline };
  await shot(renter, '09-kill-switch');
  await shot(hostPhone, '10-host-console');

  /* ── The rest of the daylight room ─────────────────────────────────────── */

  await renter.goto(`${base}/captures`, { waitUntil: 'domcontentloaded' });
  await renter.waitForSelector('.plate__img', { timeout: 15_000 });
  await renter.waitForFunction(() => [...document.querySelectorAll('.plate__img')].every((img) => img.naturalWidth > 0));
  check('the plate is in the public field notes', true, `${await renter.locator('.plate').count()} plate(s)`);
  await shot(renter, '11-field-notes');
  for (const caption of ['first light, simulated', 'second exposure, simulated']) {
    await renter.getByRole('button', { name: new RegExp('Select Plate .*' + caption + ' for comparison') }).click();
  }
  await renter.getByRole('button', { name: 'Compare frames', exact: true }).click();
  const comparison = renter.getByRole('dialog', { name: 'Compare observations' });
  await comparison.getByRole('slider', { name: 'Compare saved frames' }).waitFor();
  const comparisonLink = renter.url();
  await renter.reload();
  await comparison.getByRole('slider', { name: 'Compare saved frames' }).waitFor();
  await comparison.getByRole('button', { name: 'Side by side' }).click();
  check('two paid-session observations can be compared at a reusable link',
    new URL(comparisonLink).searchParams.has('compare') && await comparison.locator('.comparison__pair img').count() === 2);
  check('the observations preserve both measured focus settings',
    await comparison.locator('tr[data-changed]').getByRole('rowheader', { name: 'Focus', exact: true }).count() === 1);
  await renter.keyboard.press('Escape');
  await comparison.waitFor({ state: 'hidden' });

  await renter.goto(`${base}/host`, { waitUntil: 'domcontentloaded' });
  await renter.waitForSelector('[data-testid="host-earned"]', { timeout: 15_000 });
  await renter.getByTestId('open-agent').waitFor();
  check('the host page shows the earnings and a way in', true, await renter.getByTestId('open-agent').getAttribute('href'));
  const hostLedger = await api('/api/ledger');
  check('the ledger the host page reads is this renter’s own', hostLedger.scope === 'renter', `scope ${hostLedger.scope}`);
  await shot(renter, '12-host', { fullPage: true });

  if (recordDir) {
    const videoFile = renter.video();
    await renter.close();
    await videoFile.saveAs(path.join(recordDir, 'walkthrough.webm'));
  }

  /* ── A phone-sized look at the two rooms ───────────────────────────────── */

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  watch(phone, 'renter');
  await phone.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector(`[data-testid="row-${telescope.id}"]`, { timeout: 20_000 });
  await shot(phone, '13-mobile-index');

  // The phone index is a table that folds, not a desktop table squeezed: no
  // sideways scrolling, and no two cells on top of each other.
  const phoneLayout = await phone.evaluate(() => {
    const problems = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth + 1) {
      problems.push(`the page scrolls sideways (${root.scrollWidth} > ${window.innerWidth})`);
    }
    for (const row of document.querySelectorAll('.index .table__row')) {
      const cells = [...row.querySelectorAll('.table__cell')].filter((cell) => {
        const style = getComputedStyle(cell);
        return style.display !== 'none' && style.position !== 'absolute' && cell.getBoundingClientRect().width > 1;
      });
      for (let i = 0; i < cells.length; i += 1) {
        for (let j = i + 1; j < cells.length; j += 1) {
          const a = cells[i].getBoundingClientRect();
          const b = cells[j].getBoundingClientRect();
          const overlap =
            a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
          if (overlap) problems.push(`cells ${i} and ${j} overlap in a row`);
        }
      }
    }
    return problems;
  });
  check(
    'the phone index folds instead of overflowing',
    phoneLayout.length === 0,
    phoneLayout.slice(0, 3).join(' | ') || 'no overlap, no sideways scroll',
  );
  await phone.goto(`${base}/devices/${telescope.id}`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('[data-testid="take-control"]', { timeout: 20_000 });
  await shot(phone, '14-mobile-specimen');

  /* ── The key is locked without a renter token ──────────────────────────── */

  {
    const anon = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(anon, 'renter');
    await anon.goto(`${base}/devices/${telescope.id}`, { waitUntil: 'domcontentloaded' });
    await anon.getByText('Guest access token', {exact:true}).click();
    await anon.waitForSelector('[data-testid="renter-token"]', { timeout: 20_000 });
    const locked = await anon.getByTestId('take-control').isDisabled();
    check('without a renter token the key is locked', locked, 'the page asks for a token and the press does nothing');
    await anon.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
    await anon.goto(`${base}/devices/${telescope.id}`, { waitUntil: 'domcontentloaded' });
    await anon.waitForSelector('[data-testid="take-control"]', { timeout: 20_000 });
    await anon.waitForFunction(() => !document.querySelector('[data-testid="renter-token"]'), null, { timeout: 10_000 });
    const unlocked = !(await anon.getByTestId('take-control').isDisabled());
    check('a token in the link unlocks it', unlocked, 'the token field is gone and the press is live');
    await anon.close();
  }

  /* ── Walking away in the middle of the entrance ─────────────────────── */

  {
    const interrupted = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(interrupted, 'renter');
    await interrupted.goto(withToken('/'), { waitUntil: 'commit' });
    const openIris = interrupted.getByRole('link', { name: 'Open the iris' });
    await openIris.waitFor();
    check('the secondary Orion sequence is deferred until requested',
      await interrupted.locator('.optical-stage').count() === 0);
    await openIris.click();
    const routeStage = interrupted.locator('.optical-stage');
    await routeStage.evaluate(stage => {
      const rail = stage.parentElement;
      window.scrollTo(0, rail.offsetTop + (rail.offsetHeight - stage.clientHeight) * 0.4);
    });
    await interrupted.waitForFunction(() => {
      const stage = document.querySelector('.optical-stage');
      return stage?.dataset.frameReady === 'true' && Math.abs(Number(stage.dataset.progress) - 0.4) < 0.004;
    });
    const previousStage = await routeStage.elementHandle();
    await interrupted.getByRole('link', { name: 'Field notes', exact: true }).evaluate(link => link.click());
    await interrupted.waitForURL(/\/captures/, { timeout: 15_000 });
    await interrupted.waitForFunction(stage =>
      !stage.isConnected && stage.querySelector('canvas').style.opacity === '0', previousStage);
    check('an entrance that is walked away from leaves nothing running', await previousStage.evaluate(async stage => {
      const changes = [];
      const observer = new MutationObserver(records => changes.push(...records));
      observer.observe(stage, { attributes: true, subtree: true });
      window.dispatchEvent(new Event('scroll'));
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      observer.disconnect();
      return !stage.isConnected && !document.querySelector('.optical-stage') && changes.length === 0;
    }));
    await interrupted.close();
  }

  /* ── The first paint is already the dark room ─────────────────────── */

  {
    const slow = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watch(slow, 'renter');
    await slow.route(
      (url) => url.pathname === '/api/devices',
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 5100));
        await route.continue();
      },
    );
    await slow.goto(withToken('/'), { waitUntil: 'commit' });
    await slow.waitForSelector('.edition');
    check('editorial opens before the network responds without claiming availability',
      await slow.locator('.edition__photo').isVisible() && !(await slow.getByTestId('world-state').count()));
    await slow.getByTestId('row-' + telescope.id).waitFor({timeout: 12000});
    check('a directory response slower than its polling interval still renders', await slow.getByTestId('world-state').isVisible());
    await slow.close();
  }

  check('no page errors on the renter side', problems.renter.length === 0, problems.renter.slice(0, 3).join(' | ') || 'clean');
  check('no page errors on the host side', problems.host.length === 0, problems.host.slice(0, 3).join(' | ') || 'clean');

  exitCode = results.every((entry) => entry.ok) ? 0 : 1;
} catch (error) {
  check('the run completed', false, error instanceof Error ? error.message : String(error));
  if (problems.renter.length) console.log(`  renter: ${problems.renter.slice(0, 4).join(' | ')}`);
  if (problems.host.length) console.log(`  host: ${problems.host.slice(0, 4).join(' | ')}`);
  for (const refusal of refusals) {
    console.log(`  refused: ${refusal.status} ${refusal.method} ${refusal.path} — ${refusal.body ?? '(no body)'}`);
  }
  for (const call of leaseCalls) {
    console.log(`  lease call: ${call.at} ${call.method} ${call.path} → ${call.status}${call.error ? ` (${call.error})` : ''}${call.body ? ` ${call.body}` : ''}`);
  }
} finally {
  await Promise.allSettled(refusalReads);
  await browser.close();
  fs.writeFileSync(
    path.join(outDir, 'e2e.json'),
    `${JSON.stringify({ base, finishedAt: new Date().toISOString(), passed: results.every((entry) => entry.ok), results, facts, problems, refusals, leaseCalls }, null, 2)}\n`,
  );
  console.log(`\n${results.filter((entry) => entry.ok).length}/${results.length} checks passed → ${path.join(outDir, 'e2e.json')}`);
}

process.exit(exitCode);
