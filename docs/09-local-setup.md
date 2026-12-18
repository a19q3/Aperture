# Run Aperture locally

The [public preview](https://a19q3.github.io/Aperture/) stops at a sample quote. To take a photograph, try a refund or invite a second photographer, run the full application below. Use test funds only.

[Devnet](#devnet) · [CKB Testnet](#ckb-testnet) · [Phone camera](#phone-camera) · [Checks](#checks)

## Install

Use Linux x86-64 with Node.js 26, pnpm 10, Git, Bash, curl, tar and sha256sum. The native installer verifies the CKB, ckb-cli and Fiber binaries. Chromium runs the two photographic simulators and the browser checks.

For a disposable automated run, follow the [clean Devnet instructions](08-review.md#reproduce-in-a-clean-environment). The following steps set up a persistent installation.

```bash
pnpm install --frozen-lockfile
pnpm fiber:install
pnpm --filter @aperture/web exec playwright install chromium
pnpm typecheck
pnpm build
```

## Devnet

Start a local CKB chain, three Fiber nodes and two channels.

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

The ledger requires authentication. A renter token can see that renter’s leases, a device key can see its own device and an admin token can see the full ledger.

Run the browser walkthrough against the local server in a second terminal.

```bash
APERTURE_NETWORK=devnet PORT=8790 pnpm demo
```

## CKB Testnet

Use a separate application directory for Testnet. The bootstrap step opens channels and tests both payment directions.

```bash
pnpm fiber:start                  # FNN v0.10.1 on CKB testnet
pnpm fiber:addresses              # the three addresses to fund
pnpm fiber:fund -- --watch        # claim from the Nervos faucet, retrying
pnpm fiber:bootstrap              # channels + a proved escrowed payment and refund
pnpm fiber:status
APERTURE_NETWORK=testnet APERTURE_DATA_DIR="$PWD/server/data/testnet" APERTURE_BIND_HOST=127.0.0.1 APERTURE_PRINT_TOKENS=0 PORT=8899 pnpm start
```

Use `node web/scripts/photographic-hosts.mjs 8899` in a second terminal. Open [the local Testnet app](http://localhost:8899/) on the same computer. For existing funded nodes with disconnected peers, use `APERTURE_NETWORK=testnet pnpm fiber:reconnect`, then `APERTURE_NETWORK=testnet pnpm fiber:status`. Reconnection probes both directions without initiating payment or opening channels. Never fund these services with mainnet assets.

Older [Testnet reports](../demo-evidence/testnet/) include earlier attempts. See [the December 17 checks](08-review.md) for the scope and results of this release.

## Phone camera

Open **Host** on the desktop and scan the QR code with an iPhone or Android phone. The phone
opens in Safari or Chrome. **Open camera** requests video only. Check the
private viewfinder, name, price and permitted controls. **Go online** publishes
an idle preview and makes the camera rentable. Photos taken in a session can
appear in Field notes. Use **Take offline** to stop.

On a deployment with a trusted HTTPS origin, use `/host` directly. Forward
`/agent/`, the API and the agent WebSocket on the same origin. No app install
or separate QR for each operating system is needed.

For a local test, start the Devnet chain and nodes as described above, then run these commands.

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

## Photographs and invitations

The Moon and Diatom simulators use [recorded photographs](https://a19q3.github.io/Aperture/media/credits.html) and simulated optics. Their source streams and saved frames are 1920 × 1080. The focus trial lets you carry a setting into a reservation. Apply it after the instrument grants control. The timer starts at that grant, which can arrive before the first frame.

After a session, choose **Invite a friend**. The second author can contribute a saved frame for free or rent another instrument. The first author reviews the pair before publication. Either author can withdraw the pair. The original frames stay public in Field notes on that installation.

An invitation gives access to the pair only. Clearing site data removes a guest’s editing rights in that browser. A localhost invitation works in a second browser profile on the same machine. Remote participants need a reachable installation.

## Checks

Use the same port for the server, photographic hosts and checks. The examples below use port 8790. Each host uses a persistent Chromium profile under `~/.local/share/aperture/photographic-hosts/<port>`. Set `APERTURE_PROFILES` to isolate test profiles.

Run `node web/scripts/field-check.mjs http://localhost:8790` for the free visual and Web Audio checks. On a disposable local Devnet with both photographic hosts available, `node web/scripts/other-half.mjs http://localhost:8790` rents both instruments with guest funds, checks full-resolution capture, publication and withdrawal, and leaves the two source photographs in the test archive.

The browser walkthrough (`pnpm demo`) runs the host and renter in separate Chromium contexts. It uses a generated camera by default and accepts a recorded Y4M input with `--camera-file`. The [December 17 results](../demo-evidence/review-20261217.json) list each check, including renewal, early release, host interruption and receipt recovery. The [review guide](08-review.md) describes the two recordings and the limits of the tests.

## Further reading

- [Architecture and configuration](04-architecture.md#7-configuration)
- [Fiber payments and refunds](05-fiber-payments.md)
- [Browser wallet](07-interaction-wallet-release.md)
- [Product notes](01-product.md), [storyboard](02-storyboard.md), [art direction](03-art-direction.md) and [earlier screenshots](06-design-release.md)
