# Aperture · Everyone gets a turn

[Try the public preview](https://a19q3.github.io/Aperture/) · [Watch the two-minute film](https://a19q3.github.io/Aperture/#film) · [See the CKB Testnet rental](https://a19q3.github.io/Aperture/#testnet) · [Reproduce the release](docs/08-review.md)

**Arthur ([@a19q3](https://github.com/a19q3)) · Solo project · Fiber Network Product Hackathon, December 2026**

In a club livestream, a viewer can ask the host to focus on a crater. Aperture gives that viewer a turn at the controls. Try the focus, reserve a short session, take a photograph and leave early. Fiber holds the cost of a block of time and returns unused time through a separate payment when needed.

**Try it in a desktop browser.** Drag the divider, choose **Moon** or **Diatom**, adjust **Trial focus**, then select **Reserve time**. Change the duration to see an example quote. The hosted trial ends before payment. Choose **Watch Testnet rental** for an actual 120-second reservation that ended after 14 billable seconds. No account or deposit is required.

**What ran.** The public build uses recorded photographs and simulated optics. The connected application uses real self-hosted Fiber nodes, WebRTC, control acknowledgements, capture, metering and refunds. Both films use platform test funds. The longer Devnet film also shows two automated participants combining their photographs. The CKB Testnet replay shows a separate session with a real return payment. Guest funds are accessible only on the local machine. The separate Testnet browser-wallet path is described in the [wallet notes](docs/07-interaction-wallet-release.md).

## The observing studio

**The Other Half** opens with two photographs in a single circle. Drag horizontally to compare the Moon with a diatom, then select a subject or scroll into a free focus trial. Follow that setting into a reservation. Apply the setting once the instrument grants control. The first stream frame, the paid clock, the selected focus and the instrument’s actual reading are distinct states.

The photographic instruments use recorded sources and simulated optics. Their WebRTC streams and captures are 1920 × 1080 at the source. [Image credits and adaptations](web/public/media/credits.html) document the orbital mosaic and the diatom’s false colour. The Orion study and reversible iris sequence remain available below the directory.

After a session, **Invite a friend** opens a two-author photograph. A partner can add a saved frame for free or rent another instrument. The second author submits a credited frame and the first author reviews it before publication. Either author can take down a published pair. The original captures remain in public Field notes. Invitations contain a pair ID and convey no wallet or device rights. Guests use a browser-local author ID. Clearing that browser's site data loses access to its guest editing rights. A localhost link works in another profile on that computer. Sharing with someone elsewhere requires a reachable installation.

### Photographic preview

With the server running and the web and agent builds available, run `node web/scripts/photographic-hosts.mjs 8787` to bring up both simulators. Replace 8787 with your local port. Each host uses a persistent Chromium profile under `~/.local/share/aperture/photographic-hosts/<port>`. Set `APERTURE_PROFILES` to isolate test profiles.

Run `node web/scripts/field-check.mjs http://localhost:8787` for the free visual and Web Audio checks. On a disposable local Devnet with both photographic hosts available, `node web/scripts/other-half.mjs http://localhost:8787` rents both instruments with guest funds, checks full-resolution capture, publication and withdrawal, and leaves the two source photographs in the test archive.

The browser walkthrough uses real Fiber payments and WebRTC with a telescope simulator
and a recorded camera input. [Release screenshots and design review](docs/06-design-release.md)

## What the demonstration proves

`pnpm demo` runs the host and renter in separate Chromium contexts. The agent also supports
a permissioned phone camera through `getUserMedia`. The regression driver uses a generated
camera by default and accepts a recorded Y4M input with `--camera-file`.

| Frame | What happens | What it shows |
|---|---|---|
| Host | A simulated telescope and a camera go online from the agent page; the host renames the camera, places it, prices it at 0.02 CKB/s | The host side is a real form, not a fixture |
| Index | Compare Orion focus settings, choose an editorial field, or inspect a matching instrument and price | A shot can start from a recorded study and continue in a paid session |
| The key | The renter presses "Take control" and lets go before the payment leaves | The invoice is cancelled and nothing is charged |
| Take control | Press and hold: the invoice is issued, the payment travels renter → relay → host, the funds lock, the aperture closes over the page and the room dims until only the key is lit | Escrow, and a choreographed hand-over |
| First light | The cockpit opens on a live image against black; the first-light line reports a measured round trip | WebRTC media and a control channel |
| The work | The renter moves Focus; the machine answers and the round trip is shown | Control is acknowledged by the machine, not faked |
| The record | A plate is captured with the instrument state that produced it | Captures are kept and attributable |
| Renewal | A second block is bought without dropping the machine | Metered leases extend |
| The handover | Letting go settles the time used and returns the rest | Pro-rata settlement and refund |
| Kill switch | The host ends a second lease; the renter is told what happened to the money | The host's fail-safe, and an honest receipt |
| Field notes | Compare two plates and reopen the comparison from a link | The frames and the instrument settings that produced them |

### December 17 verification

|Environment|Result|Scope|
|---|---|---|
|Fresh Devnet|59/59 browser checks, 23/23 protocol checks|New chain, three nodes, bidirectional channels, WebRTC, renewal, early release and recovery|
|CKB Testnet|59/59 browser checks|Fresh application database with existing funded nodes, including a capture and confirmed return payment|
|Payment fault injection|63/63 checks|Simulated timeouts, ambiguous outcomes, retries and recovery|
|Public preview|1440, 390 and 320 CSS pixels|Free trial, quote, both videos, keyboard dismissal, direct links and responsive layout|

[Detailed checks](demo-evidence/review-20261217.json) · [Technical review](docs/08-review.md)

## Run it

For a clean automated run from a Git checkout on Linux with user namespaces, run `pnpm devnet:verify`. The [review guide](docs/08-review.md) lists the tested versions and two ways to run a fresh Devnet. On Linux x86-64 use Node 26, pnpm 10, Bash, curl, tar and sha256sum. The native installer verifies the CKB, ckb-cli and Fiber binaries. Install Chromium for automated tests and the photographic simulators.

```bash
pnpm install --frozen-lockfile
pnpm fiber:install
pnpm --filter @aperture/web exec playwright install chromium
pnpm typecheck
pnpm build
```

### The offline profile (devnet)

A local CKB dev chain with the Fiber scripts in genesis, three Fiber nodes and
two channels. This is the profile the evidence was produced on.

```bash
pnpm devnet:chain start           # local CKB node + block producer
pnpm devnet:nodes                 # renter, relay and host Fiber nodes
pnpm devnet:fund                  # fund the three nodes from the genesis account
pnpm devnet:bootstrap             # connect, open both channels, prove a payment and a refund
APERTURE_NETWORK=devnet pnpm fiber:status   # exits 0 only when a lease payment and a refund can be routed

APERTURE_NETWORK=devnet APERTURE_BIND_HOST=127.0.0.1 APERTURE_PRINT_TOKENS=0 PORT=8790 pnpm start
```

In a second terminal start the lunar and diatom simulators with `node web/scripts/photographic-hosts.mjs 8790`. Open [the studio](http://localhost:8790/), choose **Moon**, then **Reserve time → Connect wallet → Continue as guest**. Hold to reserve. The server stores local session state in `server/data/` by default. Keep that directory private.

An optional [Orion simulator](http://localhost:8790/agent/?adapter=telescope&autostart=1) runs in a separate browser tab. Guest sessions need a loopback origin. Different network profiles need separate application data directories.

`GET /api/ledger` is scoped the same way — no caller, no ledger. A renter token
sees only that renter's leases, a device key only its own machine, and the admin
token the whole marketplace.

To replay the demonstration against a running server:

```bash
APERTURE_NETWORK=devnet PORT=8790 pnpm demo
```

### CKB testnet

The same three nodes, the same channels, a public chain.

```bash
pnpm fiber:start                  # FNN v0.10.1 on CKB testnet
pnpm fiber:addresses              # the three addresses to fund
pnpm fiber:fund -- --watch        # claim from the Nervos faucet, retrying
pnpm fiber:bootstrap              # channels + a proved escrowed payment and refund
pnpm fiber:status
APERTURE_NETWORK=testnet APERTURE_DATA_DIR="$PWD/server/data/testnet" APERTURE_BIND_HOST=127.0.0.1 APERTURE_PRINT_TOKENS=0 PORT=8899 pnpm start
```

Use `node web/scripts/photographic-hosts.mjs 8899` in a second terminal. Open [the local Testnet app](http://localhost:8899/) on the same computer. For existing funded nodes with disconnected peers, use `APERTURE_NETWORK=testnet pnpm fiber:reconnect`, then `APERTURE_NETWORK=testnet pnpm fiber:status`. Reconnection probes both directions without initiating payment or opening channels. Never fund these services with mainnet assets.

Older [Testnet reports](demo-evidence/testnet/) include earlier attempts. See [the December 17 checks](docs/08-review.md) for the scope and results of this release.

### Turn an iPhone or Android phone into a camera

Open **Host** on the desktop and scan the same QR with either phone. The phone
opens in Safari or Chrome. **Open camera** requests video only. Check the
private viewfinder, name, price and permitted controls. **Go online** publishes
an idle preview and makes the camera rentable. Photos taken in a session can
appear in Field notes. Use **Take offline** to stop.

On a deployment with a trusted HTTPS origin, use `/host` directly. Forward
`/agent/`, the API and the agent WebSocket on the same origin. No app install
or separate QR for each operating system is needed.

For a local Devnet test, start the Devnet dependencies described above, then run

```bash
pnpm build
pnpm phone
```

Open [Host](http://localhost:8818/host) on the computer. The renter interface
stays on loopback. A separate HTTPS listener serves the phone on the LAN on
port 8787. Both devices need a network that allows connections between them.
Set `APERTURE_PHONE_HOST` to a private IPv4 address when multiple interfaces
are available. Set `PORT` and `APERTURE_PHONE_PORT` to change the two ports.

For a managed test device, **First visit · Local setup** offers the public test
certificate and its fingerprint. Use your own desktop to verify the certificate.
Stop at any unexpected warning. Remove the test trust after testing.
See [Apple’s certificate guide](https://support.apple.com/en-us/102390) and
[Google’s certificate guide](https://support.google.com/pixelphone/answer/2844832).
The test issuer key is discarded when the single-address certificate is created.
The server key stays on the desktop. You can also supply an existing certificate
and key covering the LAN address with `APERTURE_PHONE_CERT` and `APERTURE_PHONE_KEY`.

A code expires after ten minutes without a phone update. **New code** retires
the old link. Pairing reports progress only and grants no camera or payment
rights. Keep the phone in the foreground. A screen wake lock is requested
where available. Leaving the tab, locking the screen or losing video frames
stops sharing. Reopen the camera and confirm to resume. A short interruption
can reconnect an idle listing. A dropped active session ends through the lease
manager. The phone gives up on reconnecting after 45 seconds.

For a disposable local Devnet, `pnpm check:phone` uses Playwright and
`zbarimg` to read the rendered QR. Add `--webkit` for WebKit, `--failures`
for connection and camera faults, `--rent` for a Devnet lease, or
`--interrupt` to background the camera mid-session. These checks use browser
test media. Override the desktop origin with `PHONE_TEST_BASE`.

## How it works

**Payment and delivery.** A Fiber hold invoice locks the booking. The server holds the preimage and measures delivery, so the operator remains a trusted party. The rental clock starts on the agent’s grant acknowledgement. Billing counts whole seconds. An unreached block can be cancelled. When a partly used block settles, a separate payment returns unused time. Refunds require outbound liquidity and can stay pending. The receipt separates rent, confirmed returns and renter routing fees.

**The lease is exclusive and enforced by the server.** A device can be leased
once. Control commands travel over a WebSocket and are dropped unless they
belong to an active lease. The fail-safes are timers, not hopes: no grant
acknowledgement in 5 s, no image in 10 s, no heartbeat in 3 s, and each one ends
the lease and returns the money.

**Video is peer to peer, control is not.** The machine offers a WebRTC stream
and the renter answers; the server relays signalling only between the two ends
of the same lease. Control and telemetry go through the server, because that is
where the lease is enforced.

**The aperture is the lease.** One eight-blade iris is the brand mark, the
"Take control" control, the hand-over between the paper room and the darkroom,
and the lease timer: it opens when the payment locks, closes as the time runs
out, re-opens on renewal. Around it sits a ring of sixty ticks and one vermilion
second hand: on the index it keeps real time, in the cockpit it counts the
seconds you have bought. Taking control is a press and a hold — the invoice is
issued on the press, the payment leaves after 0.7 s of holding, and letting go
before the funds lock cancels the invoice; while the key is held the room dims
in three steps until only the key is still lit.

**Machines are adapters.** An adapter publishes a manifest — media, controls,
telemetry, pricing — and implements `start`, `applyControl`, `capture` and
`stop`. The phone camera measures its capabilities on the device; the telescope,
rover and microscope are simulations, labelled as such in the index, on the
device page and burned into every frame they send.

## Repository map

```
shared/     wire protocol and formatting shared by all three ends
server/     leases, payments, devices, realtime hub, captures, HTTP + WebSocket
agent/      the host console that runs next to a machine (browser, phone)
web/        the marketplace: index, specimen, cockpit, field notes, host
fiber/      node configs, ops scripts, the devnet chain spec
scripts/    reset, TLS for the phone path
docs/       product, storyboard, art direction, architecture, Fiber payments
demo-evidence/  what the two verification scripts wrote
```

## Design documents

- [`docs/01-product.md`](docs/01-product.md) — the 11-star experience, what is
  built now, and how it earns.
- [`docs/02-storyboard.md`](docs/02-storyboard.md) — every frame of both
  journeys, including the one where it goes wrong.
- [`docs/03-art-direction.md`](docs/03-art-direction.md) — two rooms and a
  dimmer, the palette, the type, the aperture and its dial, the voice.
- [`docs/04-architecture.md`](docs/04-architecture.md) — the lease state
  machine, the REST and WebSocket contracts, storage, configuration.
- [`docs/05-fiber-payments.md`](docs/05-fiber-payments.md) — the payment plane,
  hold invoices, channels, refunds, and the RPC calls used.

## Verification and limits

See [the release report](docs/08-review.md) and [sanitized checks](demo-evidence/review-20261217.json). The connected demo uses one host payment node. Direct payouts to independent device owners, real-world cross-network camera reliability, human JoyID approval and mainnet operations remain unverified. The public trial makes no payment requests. Advertising a physical telescope or mainnet service would exceed the scope of this demo.

## Configuration

`PORT`, `APERTURE_NETWORK` (`testnet` | `devnet`), `APERTURE_DATA_DIR`,
`APERTURE_ICE_SERVERS`, `APERTURE_AUTO_RENEW_LEAD_SECONDS`,
`APERTURE_BIND_HOST`, `APERTURE_TLS_CERT`, `APERTURE_TLS_KEY`,
`APERTURE_SPEND_CAP_SHANNONS`, `APERTURE_ADMIN_TOKEN`,
`APERTURE_PRINT_TOKENS`, `APERTURE_PAYMENT_OP_TIMEOUT_MS`, and the fail-safe
windows — all listed in
[`docs/04-architecture.md`](docs/04-architecture.md#7-configuration).
