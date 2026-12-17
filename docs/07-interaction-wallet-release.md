# Interaction and user-wallet release

This is a local Devnet / CKB Testnet release. The photographic direction remains the observatory: real scientific photography, credited field films and a labelled telescope simulation. The new work covers continuous interaction and a separate user-owned browser wallet.

The addresses below belong to an earlier workstation preview. For the current entry points and setup follow the [release guide](08-review.md).

- [Devnet guest demonstration](http://localhost:8790/): Wallet → Continue as guest uses the platform’s demo funds.
- [CKB Testnet](http://localhost:8794/): create/unlock a passkey wallet, connect a CKB funding wallet, fund its private-relay channel and reserve time. Guest mode remains available here.

Both servers and telescope previews run as user services. Existing data directories, native nodes, keys and established channels are retained.

## Motion

The entrance uses GSAP ScrollTrigger with a 160ms scrub, fractional blending between 61 photographic frames and direction-aware loading. Decoding, resizing and bitmap preparation run in a dedicated Worker. Only a bounded neighbourhood stays decoded; evicted bitmaps are closed, and navigation terminates the worker. Reduced motion uses the poster and native scrolling without a decoder.

The sequence has 1024px, 1440px and 2304px sources. Memory-constrained devices use a smaller decoded surface. The original scientific photographs and Full HD films remain available at their credited source sizes. The entrance is 162svh on desktop and 155svh on phones.

Shared selection indicators keep targets fixed. Editorial photographs retain the prior exposure until the replacement decodes. Copy exits for 100ms and arrives over 180ms. Dialog entrance/exit is 280/160ms; the room iris closes, navigates and opens in about 500ms. Buttons, focus and instrument acknowledgements follow the same quiet language. Requested controls show an immediate pending state; machine acknowledgement clears it. Financial figures change to the exact authoritative value, with only opacity feedback.

Lenis 1.3.30 was evaluated with the same wheel input and 4× CPU throttling. The final native case settled in 104ms after input; Lenis took 722ms. Both had a measured p95/max frame interval of 33.335ms in this run. Native scrolling is retained. These are Chromium measurements on this workstation, not physical-device or universal performance guarantees.

The earlier main-thread image path produced a 281ms animation callback. Preparing transferable bitmaps in the Worker reduced the traced maximum animation callback to about 1.1ms; the largest main-thread function callback was 3.2ms in the comparable trace.

## Wallet and payment boundary

The browser runs Fiber JS **0.10.1**. Fiber Pay SDK/React **0.3.3** are used with an explicit 0.10.1 configuration adapter and the application’s private relay. The published SDK peer range still declares 0.9.x; this adapter is qualified by the browser/node tests below. It is not a claim that every older SDK example is compatible.

Own-wallet mode is enabled for Testnet. The stock WASM runtime cannot reconstruct this repository’s custom Devnet genesis, so Devnet keeps the existing guest demonstration.

A purpose-bound, expiring signed invoice proves the renter’s Fiber node identity. The login invoice is never paid. The resulting session and each lease retain the network and canonical node key. Device payment and refund routing derive from that saved identity. This authenticates the wallet owner; a received routed payment alone does not prove an onion sender’s identity.

CCC/JoyID signing runs in a separate same-origin top-level window. Its popup policy allows external wallets to retain the opener they need. The main application remains cross-origin isolated for WASM. Only the negotiated unsigned transaction and its signature cross the bridge; the bridge checks the funding amount, relay, return script and unchanged raw transaction. Cancellation abandons only an unsigned proposal. A lost result after submission remains an unknown outcome.

The standard minimum channel contribution is **500 Testnet CKB**: 100 CKB is reserved and 400 CKB becomes spendable. Longer shutdown scripts require a larger reserve. Chain fees are additional. Cooperative closure uses the return script fixed when funding, and returns remaining funds to that original CKB wallet.

Session budgets are locally approved and bound to the lease identity. Pending principal and fee limits reserve spending capacity before asynchronous work. Renewals retain the original operation across lost replies, use a stable block key across tabs and check the expected purchased time. A conclusively failed attempt permits an explicit new attempt; an unknown attempt keeps its original key.

Refunds use an exact-amount invoice signed by the original renter. Multi-part refunds are rejected. The host persists uncertainty before dispatch and retries the same payment hash. An unused expired invoice can be replaced only when the first dispatch is conclusively rejected before creating a payment session. Legacy guest keysend attempts with an unknown outcome remain pending until the original node record resolves; absence or an internal RPC error does not authorize another refund.

Private RPC credentials, funding keys and passkey-derived keys are not sent to the application API. The CKB proxy has a fixed upstream and a finite method allowlist. Guest token retrieval requires an exact loopback origin and rejects forwarded requests.

## Verification

- **63/63** payment fault tests: reservations, concurrent/replayed renewals, lost replies, unrelated/internal RPC errors, full refund-history pagination, expired invoices, late invoices after ending, and restart recovery.
- **16/16** real-node signed-identity/transport checks against the deployed Testnet API: concurrent replay, wrong purpose/amount/network/origin/signature, MPP, expiry, native text/batch RPC, and Guest origin boundaries.
- **4/4** browser client retry cases: explicit recovery from terminal failure, lost success response, reload after a lost response, and unavailable session storage. These use mocked HTTP to isolate client behaviour.
- **53/53** complete desktop and **53/53** complete phone journeys, with real self-hosted Fiber payments, WebRTC, control acknowledgements, capture, renewal, refund, host stop and receipt arithmetic.
- Two independent 500 Testnet CKB channel lifecycles used an actual passkey browser node and a separate CCC test funding signer. Both reached channel readiness, first light, capture, renewal, unused-time refund and cooperative closure to the negotiated funding script. These used platform-owned Testnet coins. The remaining fixture funds were returned to the original funding account and that return transaction was confirmed.
- Native touch forward/reverse scrolling, horizontal focus comparison and vertical page scrolling passed. Desktop/phone normal and reduced-motion captures are recorded without pausing timers. Independent tab and entrance reviews returned `ship` for their recorded normal/reduced desktop and phone paths. Independent visual review confirmed fixed 320px navigation and 14.95:1 selected-duration contrast, including hover.

Actual human JoyID/passkey hardware approval was not performed. CCC provider selection and the popup-isolation bridge were exercised; the funding transaction lifecycle used the controlled CCC signer above. Physical-device Safari/Firefox and mainnet user funds are not qualified by this release.

Machine-readable results are in [demo-evidence/interaction-wallet](../demo-evidence/interaction-wallet). Full local recordings and independent review evidence are retained under `/tmp/aperture-next-review`.

Reproduction with the local nodes and an online telescope simulation:

```sh
pnpm typecheck
pnpm build
pnpm exec tsx server/scripts/fault-injection.ts --out /tmp/aperture-faults.json
pnpm exec tsx server/scripts/wallet-identity.ts --base http://localhost:8794
node web/scripts/drive.mjs --base http://localhost:8790 --token-file server/data/renter-token.txt --width 1440 --height 1000 --out /tmp/aperture-desktop
node web/scripts/hero-check.mjs --base http://localhost:8794 --out /tmp/aperture-hero
node web/scripts/motion-check.mjs --base http://localhost:8794 --out /tmp/aperture-motion
# In another terminal: pnpm --filter @aperture/web dev
node web/scripts/renewal-retry.mjs --base http://localhost:5173
```

Identity checks require the repository’s local Testnet and Devnet RPC nodes; they create signed login invoices and send no payments. Full browser journeys use real demonstration funds. Financial fault injection only resets its dedicated `.fault-injection` fixture directory.

Primary references: [Fiber Pay](https://www.fiber.world/docs/build/community-sdk/fiber-pay), [WASM node](https://www.fiber.world/docs/build/sdk/wasm-node), [CCC wallet connections](https://docs.ckbccc.com/en/docs/guides/connect-wallets), [FNN 0.10.1 reserve calculation](https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/fiber/channel.rs#L6628), [Lenis](https://github.com/darkroomengineering/lenis), [Motion layout](https://motion.dev/docs/react-layout-animations).
