// Client-only retry tests against mocked HTTP. Run with the Vite dev server.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const index = process.argv.indexOf('--base');
const base = index < 0 ? 'http://localhost:5173' : process.argv[index + 1];
(async () => {
  const b = await chromium.launch();
  for (const mode of ['failed', 'lost', 'lost-reload', 'lost-no-storage']) {
    const context = await b.newContext();
    const p = await context.newPage();
    let attempt = 0;
    const keys = [];
    const byKey = new Map();
    let lease = {
      id: 'lease_retry_fixture',
      deviceId: 'fixture',
      renterId: 'guest',
      state: 'active',
      wallet: { mode: 'guest' },
      purchasedSeconds: 60,
      payments: [
        {
          paymentHash: 'initial',
          invoiceAddress: 'initial',
          blockSeconds: 60,
          amountShannons: '60000000',
          status: 'settled',
        },
      ],
    };
    await p.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      let body = {};
      let status = 200;
      if (url.pathname.endsWith('/renewal')) body = { payment: byKey.get(url.searchParams.get('key')) ?? null };
      else if (url.pathname.endsWith('/renew')) {
        const key = req.headers()['idempotency-key'];
        keys.push(key);
        attempt++;
        if (byKey.has(key)) {
          const payment = byKey.get(key);
          body = { lease, invoiceAddress: payment.invoiceAddress };
        } else if (attempt === 1 && mode === 'failed') {
          const payment = {
            paymentHash: 'terminal-failure',
            invoiceAddress: 'failed-invoice',
            blockSeconds: 60,
            amountShannons: '60000000',
            status: 'cancelled',
          };
          lease = { ...lease, payments: [...lease.payments, payment] };
          byKey.set(key, payment);
          status = 402;
          body = { error: 'The first route failed.' };
        } else {
          const payment = {
            paymentHash: 'paid-' + attempt,
            invoiceAddress: 'invoice-' + attempt,
            blockSeconds: 60,
            amountShannons: '60000000',
            status: 'escrowed',
          };
          lease = { ...lease, purchasedSeconds: lease.purchasedSeconds + 60, payments: [...lease.payments, payment] };
          byKey.set(key, payment);
          if (attempt === 1 && mode.startsWith('lost')) return route.abort('failed');
          body = { lease, invoiceAddress: payment.invoiceAddress };
        }
      } else if (url.pathname.startsWith('/api/leases/')) body = { lease };
      else if (url.pathname === '/api/devices') body = { devices: [] };
      else if (url.pathname === '/api/network') body = { nodes: [], channels: [], ready: true, profile: 'devnet' };
      else body = {};
      await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await p.goto(base);
    if (mode === 'lost-no-storage')
      await p.evaluate(() =>
        Object.defineProperty(window, 'sessionStorage', {
          get: () => {
            throw new Error('Storage blocked');
          },
        }),
      );
    const first = await p.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      try {
        await api.renewLease('lease_retry_fixture', 60);
        return false;
      } catch {
        return true;
      }
    });
    if (mode === 'lost-reload') await p.reload();
    const second = await p.evaluate(async () => {
      const { api } = await import('/src/lib/api.ts');
      return api.renewLease('lease_retry_fixture', 60);
    });
    assert(first);
    assert.equal(second.lease.purchasedSeconds, 120);
    assert.equal(keys.length, 2);
    if (mode === 'failed') {
      assert.notEqual(keys[0], keys[1]);
      assert(keys[1].endsWith('terminal-failure'));
    } else assert.equal(keys[0], keys[1]);
    console.log('PASS', mode, 'explicit retry / unknown replay extends exactly once');
    await context.close();
  }
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
