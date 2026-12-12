# Aperture — The Internet of Machines

[Interaction and user-wallet release](docs/07-interaction-wallet-release.md) · [Verification reports](demo-evidence/interaction-wallet)


**The world is closer than you think.**

Aperture is a marketplace for renting and remotely operating real physical
machines: telescopes, robots, observation cameras, microscopes, instruments.
You pay for seconds of control, the machine obeys you, and you keep what you
see. Every lease is paid in native CKB over the
[Fiber Network](https://fiber.world), through payment nodes we host ourselves —
no public LSP. Browser wallets use a user-controlled node; Guest mode uses clearly labelled platform demo funds.

The observing studio opens on an interactive viewfinder. Compare two recorded Orion settings, carry the chosen focus into a lease, and apply it after the simulator grants control. The reversible iris film is available from the opening screen. Use a saved plate as a reference over the live view, or compare two saved observations and their instrument readings in Field notes.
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

### A real phone as the first rentable camera

A browser only exposes the camera in a secure context, so serve HTTPS:

```bash
pnpm tls                          # self-signed certificate for this machine's LAN addresses
pnpm start:tls
```

Open `https://<this-machine-on-your-network>:8787/agent/` on the phone and
accept the certificate. The agent asks the camera what it can actually do and
publishes only those controls — on the build machine's fake camera that was
focus distance, resolution and capture; zoom, torch, exposure compensation,
white balance and lens switching were reported as unavailable rather than
invented.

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

- **A physical phone.** The camera path was exercised with Chromium's fake
  media device, which reports a different capability set from a real phone.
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
