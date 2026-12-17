# Reviewing Aperture

December 17, 2026 · Arthur (a19q3) · Solo project

## Open the studio

1. Open the [public interface](https://a19q3.github.io/Aperture/) in a desktop browser. No extension or wallet is needed.
2. Drag the divider between the Moon and a diatom. Choose **Moon** and change **Trial focus**. Try the arrow keys for fine adjustments.
3. Select **Reserve time**. Switch to **1 min** and check the example total of 1.2012 test CKB. The public build has no payment API and sends no funds.
4. Select **Watch Testnet rental** to follow a separate, recorded two-minute reservation. The film shows the guest wallet, command acknowledgement, capture and final receipt. Esc closes the player. **Watch demo** opens the longer story, including the collaborative photograph.

[Two-minute Devnet walkthrough](https://a19q3.github.io/Aperture/#film) · [Testnet replay](https://a19q3.github.io/Aperture/#testnet) · [Media credits](https://a19q3.github.io/Aperture/media/credits.html) · [Source snapshot](https://github.com/a19q3/Aperture/tree/2483be50ab150ce1f0e21bc8dbe55e13673b8d60)

## Follow the money

The operator runs a renter, relay and host node. Guest funds travel through two Fiber channels. The host issues a hold invoice. Once the payment is locked, Aperture requests exclusive control. The agent acknowledges the grant and the meter starts. A control acknowledgement and the first WebRTC frame are independently observed. The server holds the preimage and measures delivery, so the host is a trusted party.

Aperture bills whole seconds. A block the renter never reached can be cancelled. A partly used block can settle in full, followed by a separate payment in the other direction. The host needs reverse liquidity. The receipt stays pending until the financial result is known. The fee for sending a refund belongs to the host.

|Film and network|Reserved|Meter|Settled block|Returned|Renter fee|Final total|
|---|---:|---:|---:|---:|---:|---:|
|December 17, CKB Testnet|120 s|14.305 s → 14 s|2.4000|2.1200|0.0024|0.2824|
|December 12, local Devnet|60 s|22.457 s → 22 s|1.2000|0.7600|0.0012|0.4412|

Amounts are in test CKB. Each row is one completed lease. The two films show different runs. In the Testnet recording, the grant arrives around 00:19, the capture around 00:27 and the receipt around 00:35. In the longer Devnet film, the guest booking starts at 00:24, the receipt appears at 01:00 and the second contributor joins at 01:27. The December 12 UI predates the latest changes to the loupe, sound and wallet labels.

The photographs come from credited recorded sources. Optics are simulated. WebRTC, control messages, the application ledger, the two payment directions and photo composition ran in the application. The participants were automated browser contexts. The two-minute film uses demonstration names, synthetic narration, subtitles and edited timing. The Testnet replay is a continuous silent browser recording with optional English captions.

## Reproduce in a clean environment

The reviewed platform is Linux x86-64, Node.js 26.13.1 and pnpm 10.26.0. Start with a normal Git checkout. Use a machine with Git, Bash, tar, curl, sha256sum, iproute2, util-linux and the runtime libraries for Playwright Chromium. Installation downloads packages and native binaries. The automated Devnet runs locally after installation.

```bash
git clone https://github.com/a19q3/Aperture.git
cd Aperture
git checkout --detach 2483be50ab150ce1f0e21bc8dbe55e13673b8d60
pnpm devnet:verify
```

The verifier archives the committed tree into a new temporary directory, checks the lockfile, installs verified binaries, compiles the application and installs the matching Chromium. It runs a new CKB chain, three FNN nodes and two channels in a private user, network and PID namespace. A dummy network interface gives Chromium a local ICE candidate. No test traffic leaves this namespace. The suite verifies browser operation, protocol behavior and the cooperative photograph with separate temporary databases. It shuts down its own nodes on exit. The printed directory contains locally generated test identities and captures. Keep it private.

If the machine disallows unprivileged namespaces or dummy network interfaces, use the [manual setup](../README.md#run-it) on a Linux machine without competing Aperture nodes. Native support on other platforms has not been tested. For manual setups use binaries for your own platform and the versions below. The installer targets Linux x86-64 and preserves files that differ from its pinned versions.

|Executable|Upstream|Verified Linux x86-64 executable SHA-256|
|---|---|---|
|ckb|[CKB 0.202.0 portable](https://github.com/nervosnetwork/ckb/releases/tag/v0.202.0)|`d85d74034231a4f68ea57e5b3fbe99e66736e08e108d7afeb32c0503d527e0b6`|
|ckb-cli|[CKB CLI 1.15.0](https://github.com/nervosnetwork/ckb-cli/releases/tag/v1.15.0), bundled in CKB|`1f359467de3f208808530f47d03c09983c911ab041a3ae31210aef6aacca00aa`|
|fnn|[Fiber 0.10.1 portable](https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1)|`07774eb9a53ca969fd96440b4a852530ad31039ed536cf5fa63d2f97d3817368`|

## Operational checks

A local channel can report ChannelReady before the rest of the route is known or while peers are disconnected. Startup waits for payment and refund dry runs before sending a smoke payment. On an existing Testnet installation use `APERTURE_NETWORK=testnet pnpm fiber:reconnect` to reconnect the expected peers and check both directions without opening a channel or transferring funds. Then confirm both routes with `APERTURE_NETWORK=testnet pnpm fiber:status`.

The Testnet walkthrough used previously funded, self-hosted nodes and a fresh application database. The clean bootstrap uses a new Devnet. The [sanitized checks](../demo-evidence/review-20261217.json) separate the two environments. The fault suite uses simulated node failures and can be run independently.

```bash
pnpm exec tsx server/scripts/fault-injection.ts --out /tmp/aperture-faults.json
node web/scripts/preview-check.mjs https://a19q3.github.io/Aperture/
```

## Public build

The showcase is an independent Vite entry using the same optical trial. To reproduce the hosted assets, use the two recordings from the [published build](https://github.com/a19q3/Aperture/tree/gh-pages). This step requires FFmpeg.

```bash
films=$(mktemp -d)
curl -fL https://a19q3.github.io/Aperture/demo.mp4 -o "$films/demo.mp4"
curl -fL https://a19q3.github.io/Aperture/testnet.mp4 -o "$films/testnet.mp4"
APERTURE_FILMS="$films" pnpm build:preview
```

Publish only `web/dist-showcase` under `/Aperture/`. The connected server uses a separate root and stays on loopback. Do not expose its guest endpoint, data directory, signing material or node RPCs through the public preview.

## Limits and the next test

A single operator receives payments. Independent device-owner settlement, mainnet operations, human JoyID authorization, physical telescope control and cross-network camera reliability remain future work. A phone-camera adapter exists. Automated mobile layouts and synthetic camera inputs do not qualify physical devices. Field notes are public within a deployment. Removing a pair leaves the original frames in the archive.

The first audience is clubs already running guided online events. [Bugscope](https://bugscope.beckman.illinois.edu/overview) demonstrates classroom access to a microscope. [iTelescope](https://support.itelescope.net/support/solutions/articles/222670-how-much-does-each-telescope-cost-to-use-) documents time and exposure billing. The question for Aperture is whether short, individually controlled turns fit a guided event. Recruit one host through an existing club calendar. Measure unassisted captures, understanding of the return payment, support time and willingness to schedule a second event. Automated tests provide no evidence of demand or revenue.
