/** Runs against a disposable local Devnet with both photographic hosts online. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = new URL(process.argv[2]).origin;
const out = process.argv[3] || '/tmp/aperture-pairs';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
assert.equal((await (await fetch(base + '/api/network')).json()).profile, 'devnet');
const browser = await chromium.launch();
const errors = [];
let current;
const btn = (p, name) => p.getByRole('button', { name, exact: true });
async function open(path, phone = false) {
  const p = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: phone,
    hasTouch: phone,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  p.setDefaultTimeout(14000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('response', (res) => {
    if (res.status() >= 400) console.log(res.status(), new URL(res.url()).pathname);
  });
  current = p;
  await p.goto(base + path);
  return p;
}
async function shot(p, step) {
  current = p;
  await p.waitForTimeout(440);
  await p.screenshot({ path: out + '/' + step + '.jpg', quality: 93 });
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), step + ' overflow');
  console.log('✓ ' + step);
}
async function signIn(p) {
  await btn(p, 'Continue as guest').waitFor();
  await shot(p, p.viewportSize().width + '-wallet');
  await btn(p, 'Continue as guest').click();
  await p.locator('dialog').waitFor({ state: 'hidden' });
}
async function rent(p, side) {
  current = p;
  await p.locator('.disc canvas[data-ready=true]').first().waitFor();
  await p.getByTestId('sound-toggle').click();
  assert.equal(await p.getByTestId('sound-toggle').getAttribute('aria-pressed'), 'true');
  await p.evaluate(() => document.fonts.ready);
  await shot(p, side + '-home');
  const slider = p.locator('.split-scale input').first();
  await slider.press('ArrowLeft');
  assert.equal(await slider.inputValue(), '49');
  const choice = p.locator('.subject--' + side);
  if (side === 'moon') await choice.click();
  else await choice.tap();
  const focus = p.getByRole('slider', { name: 'Trial focus' });
  await focus.waitFor();
  await p.waitForTimeout(550);
  await focus.press('ArrowRight');
  await shot(p, side + '-trial');
  await p.getByRole('link', { name: 'Reserve time' }).click();
  if (side === 'moon') {
    await btn(p, 'Connect wallet').click();
    await signIn(p);
  }
  const take = p.getByTestId('take-control');
  await take.waitFor();
  await shot(p, side + '-quote');
  await take.scrollIntoViewIfNeeded();
  await take.hover();
  await p.mouse.down();
  try {
    await p.waitForURL(/\/cockpit\//, { timeout: 35000 });
  } finally {
    await p.mouse.up();
  }
  await p.locator('.finder-options').waitFor();
  await p.waitForTimeout(1000);
  await shot(p, side + '-cockpit');
  await btn(p, 'Apply 50.5 µm').click();
  await p.getByText('At planned focus', { exact: true }).waitFor();
  await btn(p, 'Grid').click();
  await p.getByTestId('capture').click();
  await btn(p, 'Review latest plate').waitFor();
  const buttons = await p.locator('.finder-tools button').evaluateAll((nodes) => nodes.map((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height, name: node.getAttribute('aria-label') || node.innerText };
  }));
  assert(buttons.length >= 5);
  for (const [i, a] of buttons.entries()) {
    assert(a.width >= 44 && a.height >= 44, 'Small target: ' + JSON.stringify(a));
    for (const b of buttons.slice(i + 1)) {
      assert(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y,
        'Overlapping targets: ' + a.name + ' and ' + b.name);
    }
  }
  await btn(p, 'Reference').click();
  await p.waitForTimeout(700);
  await shot(p, side + '-reference');
  await btn(p, 'Controls').click();
  await shot(p, side + '-controls');
  const panel = p.getByRole('dialog', { name: 'Instrument controls' });
  assert(await panel.locator('.tools-close').evaluate((el) => el === document.activeElement));
  await p.keyboard.press('Shift+Tab');
  assert(await panel.evaluate((el) => el.contains(document.activeElement)));
  await p.keyboard.press('Tab');
  assert(await panel.locator('.tools-close').evaluate((el) => el === document.activeElement));
  await p.keyboard.press('Escape');
  await p.locator('.tools-close').waitFor({ state: 'hidden' });
  await p.waitForSelector('button[aria-controls="instrument-tools"]:focus');
  await btn(p, 'Review latest plate').click();
  await p.locator('.viewer img').first().waitFor();
  assert.deepEqual(
    await p
      .locator('.viewer img')
      .first()
      .evaluate(async (img) => {
        await img.decode();
        return [img.naturalWidth,img.naturalHeight];
      }),
    [1920,1080],
  );
  await p.keyboard.press('Escape');
  await p.locator('.viewer').waitFor({ state: 'hidden' });
  await p.getByTestId('end-field').click();
  await p.locator('.invite-line a').waitFor({ timeout: 30000 });
  await shot(p, side + '-end');
  assert.equal(await p.getByTestId('parked').count(), 0, 'One receipt, without an empty stage');
  await p.locator('.invite-line a').click();
  await p.getByLabel('Your public credit').fill(side === 'moon' ? 'Aya' : 'Mika');
  assert.equal(await p.locator('.plate-picker button').count(), 1);
  await shot(p, side + '-byline');
}
try {
  const a = await open('/');
  await rent(a, 'moon');
  await btn(a, 'Create invitation').click();
  await btn(a, 'Copy invitation link').click();
  const invite = new URL(await a.evaluate(() => navigator.clipboard.readText()));
  assert.equal(invite.href, a.url());
  assert(!invite.search && !invite.hash);
  await shot(a, 'invite');
  const b = await open(invite.pathname, true);
  await btn(b, 'Connect to select a plate').click();
  await signIn(b);
  await b.getByText('No other saved plates yet.').waitFor();
  await b.getByRole('link', { name: 'Rent an instrument' }).click();
  await b.getByRole('link', { name: 'Aperture home' }).click();
  await rent(b, 'diatom');
  await btn(b, 'Approve & send my half').click();
  await btn(b, 'Withdraw my half').waitFor();
  await shot(b, 'reply');
  const visitor = await open(invite.pathname);
  await visitor.locator('.pair-credit').first().waitFor();
  assert.equal(await visitor.locator('.pair-credit').count(), 1);
  await btn(a, 'Approve & publish pair').click();
  await btn(a, 'Share pair').waitFor();
  await shot(a, 'published');
  await visitor.locator('.pair-credit').nth(1).waitFor();
  const reveal = visitor.getByRole('slider', { name: /Reveal either/ });
  await reveal.press('ArrowRight');
  assert.equal(await reveal.inputValue(), '51');
  await visitor.locator('.pair-credit').last().click();
  await visitor.locator('.pair-proof dl').waitFor();
  await shot(visitor, 'original');
  await btn(b, 'Unpublish pair').click();
  await btn(b, 'Confirm').click();
  await b.waitForURL(/captures/);
  await visitor.getByText(/invitation is no longer available/).waitFor();
  await shot(b, 'archive');
  assert.deepEqual(errors, []);
  console.log('✓ Both authors approved. Withdrawing the pair kept the originals.');
} catch (error) {
  if (current) {
    await current.screenshot({ path: out + '/failed.jpg' });
    console.error((await current.locator('body').innerText()).slice(0, 600), errors);
  }
  throw error;
} finally {
  await browser.close();
}
