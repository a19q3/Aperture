# Aperture — architecture

Three programs, one protocol.

```
┌──────────────────────────┐        WebSocket /ws/agent         ┌───────────────────────────┐
│  agent (browser)         │◀──────────────────────────────────▶│                           │
│  phone camera / sim      │   control · signalling · capture   │        server             │
│  WebRTC media ───────────┼────────────────────────────────────┤  registry · leases        │
└──────────────────────────┘        (P2P, renter ↔ agent)       │  payments · realtime hub  │
                                                                  │  captures · ledger        │
┌──────────────────────────┐        WebSocket /ws/renter        │                           │
│  web app (browser)       │◀──────────────────────────────────▶│                           │
│  explore · cockpit       │   lease state · control · signal   └─────────────┬─────────────┘
└──────────────────────────┘                                                 │ JSON-RPC
                                                                              ▼
                                                        ┌───────────────────────────────────┐
                                                        │  Fiber Network Nodes (self-hosted)│
                                                        │  renter ──▶ relay ──▶ host        │
                                                        │  hold invoices · HTLC escrow      │
                                                        └───────────────────────────────────┘
```

Shared types live in `shared/src/protocol.ts` and are imported by all three
programs. Nothing else is shared.

## 1. Why the transport is split

| Traffic | Transport | Why |
|---|---|---|
| Live video | **WebRTC** (P2P, agent → renter) | Lowest latency, adaptive bitrate, no server in the media path. |
| Control + telemetry | **WebSocket** through the server | Every command must be authorised against the lease: who holds it, has it expired, is the device still alive. A P2P data channel cannot enforce that. |
| Signalling | WebSocket | SDP and ICE candidates are relayed by the server; media never touches it. |
| Captures | WebSocket → HTTP | A capture is a full-resolution frame from the device, stored server-side and served as a file. |
| Previews | WebSocket (agent → server), HTTP (server → browser) | A 1 fps low-resolution frame is enough for the Explore page and costs nothing to fan out. |

Control latency is measured end to end: the renter stamps each command with
`clientTs`, the agent echoes it back in its telemetry, and the cockpit shows the
true round trip ("41 ms").

## 2. The lease state machine

```
             POST /api/leases
                    │
                    ▼
              ┌───────────┐   hold invoice issued on the host node
              │ invoiced  │
              └─────┬─────┘
                    │  renter node pays → HTLC locked
                    ▼
              ┌───────────┐   invoice status = Received
              │ escrowed  │   payment status = Inflight
              └─────┬─────┘
                    │  agent acks grant + WebRTC stream up
                    ▼
              ┌───────────┐
              │  active   │◀──── renew (another escrowed block extends expiry)
              └──┬──┬──┬──┘
   normal end ───┘  │  └─── device failure / host kill / dead-man's switch
        │           │              │
        ▼           ▼              ▼
   ┌─────────┐ ┌─────────┐  ┌──────────┐
   │settling │ │ expired │  │refunding │
   └────┬────┘ └────┬────┘  └────┬─────┘
        ▼           ▼            ▼
   ┌─────────┐ ┌─────────┐  ┌──────────┐
   │settled  │ │settled* │  │refunded  │   * an expired block still settles if
   └─────────┘ └─────────┘  └──────────┘     the machine was delivering
```

Rules:

- **Exclusivity.** A device has at most one lease. `POST /api/leases` fails with
  409 when the device is leased or offline. The check and the reservation are
  one transaction: the payment plane is asked for readiness and a route quote
  before the lease exists, so the machine is re-read inside the transaction and
  refused there if another renter has taken it. A lease that ends releases the
  machine only while the reservation is still its own, so a late cleanup can
  never take the reservation of the lease that replaced it.
- **Payment-confirmed activation.** Control is granted only after the host node
  reports invoice status `Received`. Nothing else can activate a lease.
- **Metered time.** Each escrowed block buys `blockSeconds` of control. The
  lease expiry is the sum of blocks. Consumed seconds are tracked from the
  moment control is granted.
- **Renewal.** `POST /api/leases/:id/renew` creates and pays another hold
  invoice; the lease stays `active` throughout, so the cockpit never drops.
  With `autoRenew` the server renews when less than 15 s remain, as long as the
  renter's budget allows.
- **Expiry.** At `expiresAt` the server revokes control, tells the agent to
  return to a safe state, and settles the block that was being consumed.
- **Fail-safe.** Any of these ends the lease and cancels the invoice, so the
  renter is not charged:
  - the agent's heartbeat stops for more than 3 s,
  - the agent reports an error or fails to acknowledge a grant,
  - the host presses the kill switch,
  - the WebRTC stream never comes up within 10 s of the grant.
- **Pro-rata refund.** When a renter releases early, the server sends a
  keysend from the host node back to the renter node for the unused seconds.
  A refund the host node has not confirmed is never shown as sent: the row stays
  `unresolved`, the lease stays open, and the reconciler asks again. Only a node
  that holds no payment for the attempt — after the payment timeout plus ten
  seconds, so a call that may still be landing cannot be replaced — marks the
  attempt failed and lets a fresh one start.
- **Whole seconds, never rounded up.** The meter counts whole seconds of
  delivered control. A lease released inside its first second settles nothing
  and its escrow is cancelled; a block the renter never reached is cancelled
  rather than refunded, because it was never charged.
- **No clean end while money is open.** A payment row is `unresolved` when the
  answer did not come. While any row is `unresolved` the lease sets
  `moneyPending`, reports `owedShannons`, and does not enter `settled`,
  `refunded` or `failed` — the API and the receipt say the money is still being
  confirmed instead of claiming a result. The machine is released immediately
  even so, so a stuck payment never holds hardware hostage.
- **The reconciler.** Every 5 s the server asks the nodes about every lease
  whose money is still open, with exponential back-off per attempt (capped at a
  minute). It also runs on boot: a lease that was mid-settlement when the
  process died is converged rather than restarted, and a lease that was live is
  unwound rather than resumed.

## 3. Payments

All payments are Fiber hold invoices, created on the **host** node and paid by
the **renter** node, routed through the **relay** node. See
`docs/05-fiber-payments.md` for the exact RPC calls.

| Step | Who | RPC |
|---|---|---|
| Quote | renter node | `build_router` (hops + per-hop amounts), `send_payment` with `dry_run` (fee) |
| Invoice | host node | `new_invoice` with `payment_hash` + `hash_algorithm: sha256` |
| Pay | renter node | `send_payment` with the invoice, `timeout` = block + 120 s |
| Confirm escrow | host node | `get_invoice` → `Received` |
| Settle | host node | `settle_invoice` with the preimage we generated |
| Refund | host node | `cancel_invoice` → HTLC unwinds |
| Pro-rata refund | host node | `send_payment` keysend to the renter pubkey, carrying a marker |

Two rules the payment layer exists to enforce:

- **An answer that never came is not an answer.** Every operation that moves
  money reports one of three things: it worked, it definitely did not, or *we
  do not know yet*. The third is `unresolved` and is never treated as a result.
  Each call is bounded by `APERTURE_PAYMENT_OP_TIMEOUT_MS` (30 s by default),
  and a timeout never decides the outcome.
- **The nodes are the source of truth.** After any failure or timeout the
  outcome is re-read from `get_invoice` on the host and `get_payment` on the
  renter, so a lost reply cannot turn a settled payment into a refund or a
  cancelled one into a charge. FNN reports a settled hold invoice as `Paid`.

**Refunds are idempotent by marker, not by hash.** A keysend cannot be pinned to
a hash of our choosing: FNN answers `send_payment` with `"keysend payment
should not have payment_hash"`, and a `payment_preimage` is accepted but
ignored — the node still chooses its own preimage. Each attempt therefore
carries a marker, `sha256("aperture-refund:" + leaseId + ":" + attempt)`, in the
payment's custom records under key `0x4150` — a u16, which is all FNN accepts. When a reply is lost, the host
node's `list_payments` is searched for that marker and the node's own hash is
adopted; the marker is also the refund row's key, so a restart finds the same
attempt again. See `docs/05-fiber-payments.md` §3.7.

The preimage never leaves the server. It is generated with `newPreimagePair()`
in `server/src/fiber/payments.ts` and stored with the lease payment.

## 4. Device adapters

An adapter is the only thing that knows how a machine works. The agent runtime
(registration, leases, WebRTC, control routing, captures, dead-man's switch) is
shared; adapters differ only in how they produce frames and what controls they
expose.

```ts
export interface DeviceAdapter {
  readonly kind: DeviceKind;
  /** Capabilities, controls and telemetry this machine exposes. */
  manifest(): DeviceManifest;
  /** Begin producing media. The stream is published over WebRTC. */
  start(): Promise<MediaStream>;
  stop(): Promise<void>;
  /** Apply one control command. Returns the telemetry that changed. */
  apply(command: ControlCommand): Promise<TelemetryValues | void>;
  /** Current instrument state. */
  telemetry(): TelemetryValues;
  /** Full-resolution still. */
  capture(): Promise<Blob>;
  /** Low-resolution frame for the Explore page. */
  preview(): Promise<Blob>;
  /** Return the machine to a safe state: torch off, motors stopped, parked. */
  safeState(): Promise<void>;
}
```

Shipped adapters:

| Adapter | Real? | Controls |
|---|---|---|
| `PhoneCameraAdapter` | **real device** | zoom, torch, focus mode, exposure compensation, white balance, resolution, facing, capture |
| `TelescopeSimAdapter` | simulation | slew (RA/Dec), focus, exposure time, filter, tracking, capture |
| `RoverSimAdapter` | simulation | drive (x/y), speed, headlights, sample, capture |
| `MicroscopeSimAdapter` | simulation | stage (x/y), magnification, focus, illumination, capture |

Simulated adapters must set `manifest().simulation = true` and burn the word
SIMULATION into the frames they render.

## 5. Server modules

```
server/src/
  index.ts            HTTP + WebSocket bootstrap, static hosting of the web build
  config.ts           ports, paths, network profile, ICE servers
  db.ts               node:sqlite schema and tiny query helpers
  devices/registry.ts register/update/list devices, previews, availability
  leases/manager.ts   the state machine above, timers, fail-safes, renewals
  payments/service.ts lease-scoped escrow operations and route previews
  realtime/hub.ts     agent + renter sockets, signalling relay, control enforcement
  captures/store.ts   plates on disk + metadata rows
  ledger.ts           host earnings, renter spend, routing fees
  http/routes.ts      REST API
  fiber/*             FNN RPC client, CKB address codec, node registry, escrow helpers
```

### REST API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | liveness, ICE servers, the agent URLs reachable on this LAN |
| GET | `/api/network` | nodes, channels, readiness (`NetworkStatus`) |
| GET | `/api/devices` | index for Explore |
| GET | `/api/devices/:id` | device + field log + stats |
| GET | `/api/devices/:id/preview.jpg` | latest preview frame |
| POST | `/api/devices/register` | agent registration (device key) |
| PATCH | `/api/devices/:id` | host updates manifest or pricing (device key) |
| GET | `/api/quote?deviceId&seconds` | price + route + fee before committing |
| POST | `/api/leases` | create lease + hold invoice (`CreateLeaseResponse`) |
| POST | `/api/leases/:id/pay` | renter wallet pays; resolves when escrow locks |
| POST | `/api/leases/:id/abort` | renter lets go before paying |
| GET | `/api/leases/:id` | lease state |
| PATCH | `/api/leases/:id` | renter turns auto-renew on or off, with a budget |
| POST | `/api/leases/:id/renew` | buy another block |
| POST | `/api/leases/:id/release` | renter ends the lease |
| POST | `/api/leases/:id/kill` | host kill switch |
| POST | `/api/leases/:id/capture` | ask the device for a still |
| GET | `/api/captures` | field notes across devices |
| GET | `/api/captures/:id/image.jpg` | the plate |
| GET | `/api/ledger` | earnings and spend, scoped to the caller |
| GET | `/api/me` | the caller's renter identity, spend cap and committed spend |
| POST | `/api/admin/tokens` | mint a renter token (admin token) |
| GET | `/api/admin/tokens` | list renter tokens, without their secrets |
| DELETE | `/api/admin/tokens/:id` | revoke a token; its leases stop auto-renewing |

**Authentication.** Every lease endpoint requires `Authorization: Bearer <renter
token>`. The renter's identity comes from the token, never from the request
body, and a lease that belongs to another renter answers 403. Tokens are stored
as SHA-256 only. On first start the server mints a demo token, writes it to
`<dataDir>/renter-token.txt` (mode 0600) and prints a link that carries it;
`APERTURE_PRINT_TOKENS=0` keeps it out of the log. The admin token comes from
`APERTURE_ADMIN_TOKEN` or is generated into `<dataDir>/admin-token.txt`, and is
sent as `x-admin-token`.

**The ledger is scoped to its reader.** `GET /api/ledger` needs a caller and says
which scope it answered in `scope`: the admin token sees the whole marketplace
(`host`), a renter token sees only that renter's leases (`renter`), and a device
key sees only that machine's (`device`). An anonymous call answers 401, because
the figures name leases, amounts and payment hashes. The device index, quotes,
the field log (`/api/captures` and the plate images), the live preview frame,
`/api/network` and `/api/health` stay public on purpose — they are the
marketplace's shop window.

**Idempotency.** `POST /api/leases`, `/pay`, `/abort`, `/release` and
`/renew` accept an `Idempotency-Key` header; a repeat of the same key returns
the first result instead of paying, renewing or releasing twice.

**Spending limits.** Each renter has a cap on what the shared demo wallet may
spend for them (`APERTURE_SPEND_CAP_SHANNONS`, 2000 CKB by default). A block
that would exceed it is refused with 402 before an invoice is issued, and
`/api/me` shows the cap and what is committed against it.

Errors are `{ error: string, detail?: string }` with meaningful status codes:
401 without a valid token, 403 for another renter's lease, 409 when a device is
leased, 402 when a payment cannot be made or the cap is exhausted, 503 when the
payment plane is not ready.

### WebSocket

Two endpoints, both on the same server:

- `ws://host/ws/agent?deviceKey=…` — messages `AgentToServer` / `ServerToAgent`
- `ws://host/ws/renter?leaseId=…&token=…` — messages `RenterToServer` /
  `ServerToRenter`; the token may also be sent as an `Authorization` header

The renter socket is authenticated exactly like the REST API: a handshake
without a valid token closes with 4001, and a token that does not own the lease
closes with 4003. The hub relays signalling only between the two ends of the
same lease, and drops any control command that does not belong to an active
lease.

## 6. Storage

`node:sqlite` (no native dependency) with six tables: `devices`, `leases`,
`payments`, `captures`, `renter_tokens`, `idempotency_keys`. Captures are JPEG
files under `server/data/captures/` with a row of metadata each.

`payments` carries what the state machine needs to resume: `intent`
(`settle` / `cancel` / `refund`), `granted`, `attempts`, `last_attempt_at` and
the escrow `preimage`; `leases` carries `end_policy`. `renter_tokens` stores the
SHA-256 of each token with its renter and spend cap — never the token itself. An
existing database is upgraded in place by `migrate()` (`PRAGMA table_info` plus
`ALTER TABLE ADD COLUMN`), so a checkout that already holds data keeps it.

The database is disposable: the demo can be reset with `pnpm reset`.

## 7. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | HTTP + WebSocket port |
| `APERTURE_NETWORK` | `testnet` | `testnet` or `devnet` payment profile |
| `APERTURE_DATA_DIR` | `server/data` | database and captures |
| `APERTURE_ICE_SERVERS` | *(empty)* | JSON array of STUN/TURN servers |
| `APERTURE_AUTO_RENEW_LEAD_SECONDS` | `15` | renew when this much time is left |
| `APERTURE_BIND_HOST` | `0.0.0.0` | interface to bind |
| `APERTURE_TLS_CERT`, `APERTURE_TLS_KEY` | *(none)* | PEM or path; serves HTTPS so a phone may use its camera |
| `APERTURE_HEARTBEAT_TIMEOUT_MS` | `3000` | machine silence before the lease is ended |
| `APERTURE_GRANT_ACK_TIMEOUT_MS` | `5000` | the machine must accept a grant within this |
| `APERTURE_STREAM_UP_TIMEOUT_MS` | `10000` | the machine must send an image within this |
| `APERTURE_PAY_WINDOW_MS` | `180000` | how long an unpaid invoice reserves the machine |
| `APERTURE_CAPTURE_TIMEOUT_MS` | `20000` | how long a capture may take |
| `APERTURE_RENTER_ID`, `APERTURE_RENTER_NAME` | `demo-renter`, `Demo renter` | identity of the server-operated renter wallet |
| `APERTURE_PAYMENT_OP_TIMEOUT_MS` | `30000` | outer bound on one payment operation; a timeout never decides the outcome |
| `APERTURE_SPEND_CAP_SHANNONS` | `200000000000` | what the shared wallet may spend per renter (2000 CKB) |
| `APERTURE_ADMIN_TOKEN` | *(generated)* | admin token for minting and revoking renter tokens |
| `APERTURE_PRINT_TOKENS` | `1` | set to `0` to keep the demo token out of the log |
| `APERTURE_RENTER_RPC_URL`, `APERTURE_HOST_RPC_URL`, `APERTURE_RELAY_RPC_URL` | *(local ports)* | point a role at a node that is not on this machine |
