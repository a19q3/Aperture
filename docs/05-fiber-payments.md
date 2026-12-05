# Aperture — Fiber Network payments

Everything here is verified against **Fiber Network Node (FNN) v0.10.1** running
on **CKB testnet** (Pudge) and, for offline development, on a local CKB dev
chain. RPC names and parameters follow
[`crates/fiber-lib/src/rpc/README.md`](https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md).

## 1. The payment plane

Aperture runs its own payment network. There is no public LSP, no public routing
node and no custodial wallet in the path.

```
   renter node                relay node                host node
  (pays leases)            (routes, earns fees)     (receives lease fees)
  127.0.0.1:18227           127.0.0.1:18247          127.0.0.1:18237
        │                        │                        │
        └──── channel ───────────┘                        │
                                 └──── channel ───────────┘
```

- Two **public** Fiber channels: `renter ⇄ relay` and `relay ⇄ host`.
- Each channel is funded from **both** sides: the opener funds 1000 CKB, the
  acceptor auto-accepts and contributes its own balance (`open_channel_auto_accept_min_ckb_funding_amount`
  and `auto_accept_channel_ckb_funding_amount` in the node config). Both
  directions therefore have liquidity, which is what makes instant refunds
  possible.
- A lease payment is a real **two-hop** Fiber payment: `renter → relay → host`.
  The relay earns a forwarding fee.
- The renter node stands in for the customer's wallet. In production a renter
  runs their own node (or points Aperture at one); the demo self-hosts it so the
  whole flow depends on nothing external.

Ports and data directories per profile:

| Profile | Nodes | Chain | Invoice currency |
|---|---|---|---|
| `testnet` | 18227 / 18237 / 18247 (RPC) | CKB testnet via a public CKB RPC | `Fibt` |
| `devnet` | 19227 / 19237 / 19247 (RPC) | local CKB dev chain, Fiber scripts in genesis | `Fibd` |

## 2. Why hold invoices

A lease is a promise between strangers: *pay me and I will let you move my
machine*. Prepayment breaks the promise in the renter's favour; post-payment
breaks it in the host's. Fiber's **hold invoice** makes both sides safe:

1. The host node publishes an invoice containing only a **payment hash** — no
   preimage. The node therefore cannot settle it on its own.
2. The renter's node pays. The funds are locked in an HTLC that the host can
   claim only by revealing the preimage.
3. Aperture's server holds the preimage. It reveals it (`settle_invoice`) only
   once the machine has delivered.
4. If the machine fails — no heartbeat, no video, host kill switch — the server
   calls `cancel_invoice`. The HTLC unwinds and the renter's funds return. No
   refund transaction is needed.

This is the mechanism behind the product promise *"the machine starts when the
funds lock, and you are not charged if it does not."*

## 3. The lease payment flow, call by call

Amounts are `u128` shannons, hex-encoded. Peers are addressed by `pubkey`
(compressed secp256k1 hex) since FNN v0.8.

### 3.1 Quote — what the renter sees before committing

```jsonc
// renter node
{"method": "build_router", "params": [{
  "amount": "0x5f5e100",                                  // 1 CKB
  "hops_info": [{"pubkey": RELAY}, {"pubkey": HOST}]       // strong restriction
}]}
// → {"router_hops": [
//     {"target": RELAY, "amount_received": "0x5f767a0", "channel_outpoint": "0xe8e8…"},  // 1.001 CKB
//     {"target": HOST,  "amount_received": "0x5f5e100", "channel_outpoint": "0xa8e6…"}   // 1.000 CKB
//   ]}

{"method": "send_payment", "params": [{
  "target_pubkey": HOST, "amount": "0x5f5e100", "keysend": true, "dry_run": true
}]}
// → {"fee": "0x186a0", "status": "Created"}   // 0.001 CKB, nothing sent
```

The difference between the first and last hop is the routing fee, which is what
the UI shows as the network fee. `build_router` needs the full hop list;
passing only the final target returns *"no path found"*.

A hop may pin the channel it must use — useful when two nodes share several
channels and the quote has to be reproducible:

```jsonc
{"method": "build_router", "params": [{
  "amount": "0x5f5e100",
  "hops_info": [
    {"pubkey": RELAY},
    {"pubkey": HOST, "channel_outpoint": "0xa8e6…00000000"}   // tx_hash ++ u32 LE index
  ]
}]}
```

`channel_outpoint` is a **hex string** everywhere in v0.10.1 — 32 bytes of
`tx_hash` followed by a 4-byte little-endian output index — in `list_channels`,
`graph_channels`, `build_router` hops and `hop_hints` alike. (`parseOutpoint()`
in `server/src/fiber/fnn.ts` splits it.)

To make the renter pay exactly the quoted route and fee, the payment can be sent
along the hops that `build_router` returned:

```jsonc
{"method": "send_payment_with_router", "params": [{
  "invoice": "fibt1…",
  "router": [ /* router_hops from build_router, unchanged */ ]
}]}
```

Otherwise `send_payment` re-runs path-finding and may pick a different channel
or fee. Note that `get_payment` in release builds of v0.10.1 does **not** return
the `routers` field the RPC documentation lists, so the route shown to the
renter always comes from `build_router`, never from a payment record.

### 3.2 Invoice — the host node

```jsonc
// host node
{"method": "new_invoice", "params": [{
  "amount": "0x5f5e100",
  "currency": "Fibt",                    // "Fibd" on the dev chain
  "description": "aperture lease 3f9a… · 120 s",
  "payment_hash": "0x9f…",               // sha256(preimage) — preimage withheld
  "hash_algorithm": "sha256",
  "expiry": "0x12c"                      // 300 s to pay
}]}
// → {"invoice_address": "fibt1…", "invoice": {…}}
```

The preimage is 32 random bytes generated by the server
(`newPreimagePair()` in `server/src/fiber/payments.ts`). It never leaves the
server and is never logged.

### 3.3 Pay — the renter node

```jsonc
// renter node
{"method": "send_payment", "params": [{
  "invoice": "fibt1…",
  "timeout": "0x78"                      // block seconds + 120 s
}]}
// → {"payment_hash": "0x9f…", "status": "Created"}
```

### 3.4 Escrow confirmed — activation gate

```jsonc
// host node
{"method": "get_invoice", "params": [{"payment_hash": "0x9f…"}]}
// → {"status": "Received"}     // funds locked in the HTLC
```

Only `Received` unlocks the lease. The server also checks the renter's payment
is `Inflight`, not `Failed`.

### 3.5 Settle — the machine delivered

```jsonc
// host node
{"method": "settle_invoice", "params": [{
  "payment_hash": "0x9f…", "payment_preimage": "0x8b…"
}]}
// renter node
{"method": "get_payment", "params": [{"payment_hash": "0x9f…"}]}
// → {"status": "Success", "fee": "0x186a0"}
```

Observed on the running network for a 1 CKB lease block: `Success`, fee
`0.001 CKB` (the relay's 0.1% forwarding fee), two hops.

### 3.6 Refund — the machine failed

```jsonc
// host node
{"method": "cancel_invoice", "params": [{"payment_hash": "0x9f…"}]}
// → {"status": "Cancelled"}
// renter node
{"method": "get_payment", "params": [{"payment_hash": "0x9f…"}]}
// → {"status": "Failed"}     // funds are back with the renter
```

Verified: a 2 CKB hold invoice that was locked and then cancelled ends with the
renter's payment `Failed` and the channel balances unchanged.

### 3.7 Pro-rata refund — the renter let go early

```jsonc
// host node
{"method": "send_payment", "params": [{
  "target_pubkey": RENTER, "amount": "0x…", "keysend": true, "timeout": "0x3c",
  "custom_records": {"0x4150": "0x…"}        // this attempt's marker
}]}
// → {"payment_hash": "0x…", "status": "Created"}   // the node picks the hash
```

This travels `host → relay → renter` and needs outbound liquidity on the host
side, which the two-sided channel funding provides.

**Why a marker and not a hash.** A keysend cannot be pinned to a payment hash.
FNN answers `send_payment` with `"keysend payment should not have
payment_hash"`, and a `payment_preimage` is accepted but ignored — the node
still chooses its own preimage, so the hash is never ours. Each attempt
therefore carries a marker,
`sha256("aperture-refund:" + leaseId + ":" + attempt)`, in its custom records
under key `0x4150` (FNN accepts only keys in 0…65535, written as hex without
leading zeros);
`send_payment`, `get_payment` and `list_payments` all echo it. When the reply
to `send_payment` is lost, the host node's `list_payments` is searched for that
marker and the node's own hash is adopted, so the attempt is confirmed instead
of being paid a second time.

**What "not confirmed" means.** `send_payment` returns as soon as the payment is
`Created`; the lease then polls `get_payment` on the host node. Until the node
reports `Success`, the refund row stays `unresolved` and the lease stays open
with `moneyPending` — the API and the receipt say the refund is still being
confirmed rather than that it was paid. If the node reports `Failed`, or holds
no payment with that marker once the payment timeout plus ten seconds have
passed, the attempt is recorded as failed and a fresh attempt with a new marker
starts after a back-off. A refund that cannot be routed is never silently
dropped and never written off as credit.

## 4. Renewal

Renewal is not a special case: it is another hold invoice for another block,
paid while the lease stays `active`. The lease's `expiresAt` moves forward and
the cockpit never loses the stream. With auto-renew enabled the server buys the
next block when less than `APERTURE_AUTO_RENEW_LEAD_SECONDS` (default 15) remain
and the renter's budget allows.

Because settlement is per block, a lease that is cut short mid-block can be
refunded pro rata (§3.7) rather than charged in full.

## 5. Channels and liquidity

| Operation | RPC | Notes |
|---|---|---|
| Connect | `connect_peer` `{address: "/ip4/…/tcp/…"}` | Wait for the Fiber Init handshake before opening a channel, otherwise `open_channel` fails with *"feature not found"*. |
| Open | `open_channel` `{pubkey, funding_amount, public: true}` | The peer auto-accepts and contributes its own side. |
| Inspect | `list_channels` | v0.10.1 serialises state as `{"state_name": "ChannelReady"}`. |
| Close | `shutdown_channel` `{channel_id}` | Cooperative close returns funds on-chain. |

Observed channel balances after bootstrap (1000 CKB funded by the opener):

```
renter ⇄ relay   local 900 CKB   remote 400 CKB
relay  ⇄ host    local 900 CKB   remote 400 CKB
```

(The difference from 1000 is the on-chain funding cost.)

## 6. Running it

```bash
# testnet (the real thing)
pnpm fiber:start          # three FNN nodes on CKB testnet
pnpm fiber:fund -- --watch  # claim from faucet.nervos.org until each node is funded
pnpm fiber:bootstrap      # connect peers, open channels, prove escrow + refund

# devnet (offline, no faucet needed)
pnpm devnet:up            # local CKB dev chain + nodes + funding + bootstrap
```

`pnpm fiber:bootstrap` is idempotent and prints the topology, then runs a real
escrowed payment and a real cancelled payment as a smoke test.

## 7. Onboarding a node (what a host would do in production)

1. Run an FNN node and give it a CKB key (`ckb/key`, 32-byte hex, encrypted on
   first start with `FIBER_SECRET_KEY_PASSWORD`).
2. Fund its `default_funding_lock_script` address from the faucet (testnet) or a
   wallet (mainnet). Aperture shows the address and a QR code.
3. Open a channel to the Aperture relay, or let the relay open one to you.
4. Point Aperture at the node's RPC.

The node's CKB address is derived from `node_info.default_funding_lock_script`
with the full-payload bech32m encoding implemented in
`server/src/fiber/ckb-address.ts` (validated byte-for-byte against
`@ckb-ccc/core`).

## 8. The custodial model and what it assumes

Aperture is a custodial demo, and says so rather than implying otherwise:

- **The server operates the renter wallet.** `SelfHostedRenterWallet` holds the
  renter node's RPC and pays invoices on the renter's behalf. A renter is
  identified by a token, not by a wallet they control.
- **The server holds every escrow preimage.** It generates the hold-invoice
  secret, keeps it in memory and in the database, and reveals it to settle. A
  compromised server could settle a block the machine did not deliver; what
  protects the renter is the HTLC expiry and the host's fail-safes, not a secret
  the renter keeps.
- **One wallet, many renters, capped.** All renters share one node's liquidity,
  so each renter has a spend cap (`APERTURE_SPEND_CAP_SHANNONS`) checked before
  an invoice is issued and reported by `/api/me`.
- **The host is trusted to deliver.** Payment is committed before control is
  granted and captured only once the machine delivered — but "delivered" is
  measured by the server's own meter.
- **Every machine pays into one host node.** A lease invoice is issued by the
  single host node the operator runs, whichever machine is being leased, so an
  independent device owner cannot receive their own income directly: the
  operator collects it and would have to settle out of band. Per-device
  receiving addresses are what would change this.

A non-custodial deployment would need per-renter wallets (or per-device
receiving addresses), preimages that never leave the host, and a renter-side
invoice for refunds so a refund cannot be sent twice. Those are deliberately
out of scope here.

## 9. Security notes

- The Fiber RPC binds to `127.0.0.1` by default and is never exposed. Only the
  Aperture server talks to it.
- Renter tokens are stored as SHA-256 only, are required on every lease endpoint
  and on the renter WebSocket, and are checked for lease ownership. Revoking a
  token also stops that renter's automatic renewals.
- The ledger is scoped to its reader (`host`, `renter` or `device`) and refuses
  an anonymous caller, so one renter never learns about another's leases from
  it.
- The field log is public by design: `/api/captures`, the plate images and the
  live preview frame need no token, and a plate a renter paid for is visible to
  everyone. A deployment that needs private plates would have to put a
  credential on the image URL, since an `<img>` cannot send a bearer token.
- Preimages live in server memory and the lease database only. They are never
  returned by the API and never logged. A node's `list_payments` does return the
  preimages of that node's own payments; Aperture reads only status, fee and
  custom records from it.
- A lease cannot be activated by anything except an invoice in state `Received`
  on the host node.
- If the server dies mid-lease, the renter's HTLC eventually expires and the
  agent's dead-man's switch parks the machine — the failure mode is "machine
  safe, money returns", not "machine running, money gone".
- **Known limit — a refund could still be sent twice.** FNN offers no
  idempotency key for a keysend, so the marker plus the absence grace is the
  whole defence. If a node accepted a `send_payment` and then stalled for longer
  than the payment timeout plus ten seconds before creating the record, the
  attempt would be replaced and the money sent twice. The lease would show two
  refund rows rather than quietly claiming one; closing the gap needs the
  renter-side invoice described in §8.
- Testnet CKB has no value. The same code path runs on mainnet by changing
  `chain` and the CKB RPC URL; mainnet would additionally need a funded channel
  and a real per-user wallet instead of the demo's self-hosted renter node.
