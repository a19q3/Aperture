# Aperture — The Internet of Machines

[Interaction and user-wallet release](docs/07-interaction-wallet-release.md) · [Verification reports](demo-evidence/interaction-wallet)


**The world is closer than you think.**

Aperture is a marketplace for renting and remotely operating real physical
machines: telescopes, robots, observation cameras, microscopes, instruments.
You pay for seconds of control, the machine obeys you, and you keep what you
see. Every lease is paid in native CKB over the
[Fiber Network](https://fiber.world), through payment nodes we host ourselves —
no public LSP. Browser wallets use a user-controlled node; Guest mode uses clearly labelled platform demo funds.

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

The field edition passed all 48 browser checks on desktop Devnet, tablet Devnet and phone Testnet.
The [evidence directory](demo-evidence/design-release/) includes the reports, receipts and responsive screenshots.

A second, protocol-level verification plays both ends of the wire with Node
WebSockets and exercises the parts a browser cannot reach on demand — refusal
before payment, a second renter refused, a dead machine, expiry, the boundary
of the meter, and what a renter token may and may not do:
`demo-evidence/lease-lifecycle.json`.

A third, fault injection, breaks the payment plane on purpose: an RPC that
times out, a reply that is lost, a block that settles late, a refund that never
started, a refund whose reply was lost and is found again by its marker,
duplicate requests, and a restart in the middle of settlement. 42 of 42 checks:
`demo-evidence/fault-injection.json`.

## Run it

Requirements: Node 22+ (developed on 26), pnpm 10, and for the phone path a
browser with a camera. Nothing else is needed for the offline profile.

```bash
pnpm install
pnpm build                       # web and agent bundles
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

APERTURE_NETWORK=devnet PORT=8790 pnpm start
```

Then open two things:

- the marketplace: <http://127.0.0.1:8790/>
- a machine: <http://127.0.0.1:8790/agent/?adapter=telescope&autostart=1>
  (also `adapter=rover`, `adapter=microscope`, `adapter=phone`)

`PORT` defaults to 8787. The evidence in this repository was produced on 8790
because 8787 was already in use on the build machine.

On start the server mints a renter token, writes it to
`server/data/renter-token.txt` (mode 0600) and prints a link that carries it —
`open http://localhost:8790/?token=…`. The marketplace adopts the token from
that query string and keeps it in `localStorage`. Without one the key is locked
and every lease endpoint answers 401, over HTTP and over the WebSocket.
`APERTURE_PRINT_TOKENS=0` keeps the token out of the log.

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
APERTURE_NETWORK=testnet pnpm start
```

**Status on the build machine.** The three nodes are funded (100,000 / 300,000 /
200,000 CKB), peered, and both channels are open on chain. Every payment in
`demo-evidence/testnet/` is a real Fiber payment in native CKB on testnet.

What is verified on testnet:

- `demo-evidence/testnet-bootstrap.log` — both channels opened on chain, then a
  hold invoice locked and settled (routing fee 0.001 CKB) and a second one
  cancelled with the funds returned to the renter.
- `demo-evidence/testnet/lease-lifecycle.log` and `.json` — 23 of 23 protocol
  checks, including the two fail-safes, expiry, the whole-second meter rule, and
  the renter-token, ownership and spend-cap assertions, and the ledger scoped to
  its reader — anonymous refused, a second renter's ledger empty, admin and
  device-key scopes.
- `demo-evidence/testnet/e2e.log`, `.json` and the frames — 37 of 37 browser
  checks: the travelling payment photographed in flight, WebRTC 480×270, a
  measured first light, a plate in the public field notes, renewal, settlement
  with a pro-rata refund, the host's kill switch, the key locked without a
  renter token and live with one, the host page reading this renter's own
  ledger, the index opening in a dark room on one live machine and saying what
  the world is doing, the window stepping to the next machine through the
  aperture, the room dimming while the key is held, sound off until it is
  turned on, the host console's aperture, and no page errors
  on either side.

`demo-evidence/testnet-profile.log` is the earlier probe from before the nodes
were funded: the server starts on the profile, reports the three real addresses
with no channels, answers a quote with `503 the payment plane is not ready` and
keeps the ledger at zero. No price, route or payment is invented while a node
is empty, and bootstrap refuses to open channels until one holds on-chain CKB,
naming what each node needs.

The first three testnet browser runs are kept as `demo-evidence/testnet/e2e-attempt1…3.log`.
They exposed a real concurrency defect: `createLease` checked exclusivity before
two Fiber RPC calls, so two requests in flight at once could both reserve the
same machine, and the second overwrote the first's reservation — which silently
broke that lease's heartbeat bookkeeping, control routing and signalling, so the
server's fail-safe refunded it three seconds later. The reservation is now
re-read and written inside one transaction, a lease releases only the
reservation it still owns, and the client ignores an invoice from a press that
has already ended.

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

**Payment is escrow.** A lease is a promise between strangers, so the host node
publishes a Fiber *hold invoice*: it contains a payment hash and no preimage,
so the host cannot settle it alone. The renter's node pays; the funds lock in an
HTLC. Only when the machine has delivered does the server reveal the preimage
and settle. If the machine fails, the host presses the kill switch, or the link
drops, the invoice is cancelled and the money returns — unused seconds are
refunded pro rata over a second payment in the other direction. The meter
counts whole seconds and never rounds up: a lease released inside its first
second is free, and a block the renter never reached is cancelled rather than
refunded, because it was never charged.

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

## Verified, and not verified

Verified on this machine, with the scripts in the repository:

- The browser demonstration, 37 of 37 checks, real Fiber payments on devnet and
  again on CKB testnet (`demo-evidence/e2e.json`, `demo-evidence/testnet/e2e.json`).
- The protocol-level lifecycle, 23 of 23 checks on both profiles: the two
  fail-safes, expiry, the whole-second meter rule, and what a renter token may
  and may not do (`demo-evidence/lease-lifecycle.json`,
  `demo-evidence/testnet/lease-lifecycle.json`).
- Fault injection, 42 of 42 checks (`demo-evidence/fault-injection.json`).
- The agent booting a simulated telescope and a camera in a real browser, with
  capability detection reported honestly.

Not verified:

- **A physical phone.** Phone checks used an Android 16 emulator running Chrome
  and the browser test cameras in Chromium and WebKit. Hardware camera controls,
  iOS power management and real network transitions still need physical devices.
- **The internet.** Everything ran on one machine, so there is no NAT
  traversal in the evidence. Set `APERTURE_ICE_SERVERS` to a STUN/TURN array
  for a deployment across networks.
- **Many renters with their own wallets.** Renters are identified by a token and
  capped, but the wallet behind them is still the server's own node: the demo
  has one renter identity, not accounts. The custodial model and what it assumes
  are written down in
  [`docs/05-fiber-payments.md`](docs/05-fiber-payments.md#8-the-custodial-model-and-what-it-assumes).
- **A refund that a stalled node cannot turn into two.** FNN offers no
  idempotency key for a keysend, so a refund is identified by a marker in the
  payment's custom records and a lost reply is recovered from the node's payment
  list. The remaining gap — a node that accepts a refund and then stalls longer
  than the payment timeout plus ten seconds — is documented in
  [`docs/05-fiber-payments.md`](docs/05-fiber-payments.md#9-security-notes).

## Configuration

`PORT`, `APERTURE_NETWORK` (`testnet` | `devnet`), `APERTURE_DATA_DIR`,
`APERTURE_ICE_SERVERS`, `APERTURE_AUTO_RENEW_LEAD_SECONDS`,
`APERTURE_BIND_HOST`, `APERTURE_TLS_CERT`, `APERTURE_TLS_KEY`,
`APERTURE_SPEND_CAP_SHANNONS`, `APERTURE_ADMIN_TOKEN`,
`APERTURE_PRINT_TOKENS`, `APERTURE_PAYMENT_OP_TIMEOUT_MS`, and the fail-safe
windows — all listed in
[`docs/04-architecture.md`](docs/04-architecture.md#7-configuration).
