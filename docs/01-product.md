# Aperture — The Internet of Machines

**The world is closer than you think.**

Aperture is a marketplace for renting and remotely operating real physical
machines: telescopes, robots, observation cameras, microscopes, instruments.
You pay for seconds of control, the machine obeys you, and you keep what you
see. Airbnb for machines; a remote-control layer for the physical world.

This document is the product strategy: the experience we are designing towards,
what we deliberately build first, and how it makes money.

---

## 1. The problem, stated as a human need

Humanity's best instruments are idle most of the time, and most people have no
access to them at all. A 0.5 m telescope in the Atacama is booked by a handful
of professional astronomers. A university rover sits in a lab. A microscope
costs a month's salary. Meanwhile a curious person in a flat has a screen, a
keyboard, and an appetite for seeing something real.

The internet gave us access to information and to people. It never gave us
access to *matter*. Aperture does.

The blocker has never been the machines. It is **permission**: who is allowed
to move this thing, for how long, and who pays for what it does. That is a
payment-and-enforcement problem, and it is exactly what a payment-channel
network solves: instant, metered, programmable settlement between strangers.

## 2. The 11-star experience

Brian Chesky's method: imagine the experience so extraordinary it is almost
impossible, then walk backwards to what can be built now. Each rung is a
plausible product; the top is the dream.

| ★ | The experience |
|---|---|
| 1 | A directory of machines you can rent by the hour. |
| 2 | You see a live preview and book a slot. |
| 3 | You pay and immediately get video plus a few controls. |
| 4 | You pay **per second** while you use it, with a visible meter, and you can stop at any moment. |
| 5 | The machine feels like it is in your hands: sub-100 ms control, tactile acknowledgement, and you can keep what you capture. |
| 6 | **Escrow.** Your payment is held on the network until the machine actually delivers. If the machine fails, you are not charged. |
| 7 | **The moment of taking control is choreographed.** The aperture opens, the machine wakes, you learn where it is and how far away. The first input you make is answered. |
| 8 | **The machine has a memory.** Every capture by every operator joins a public field log for that device. The device earns a reputation for uptime, latency and optical quality. |
| 9 | **Machines cooperate.** Your telescope exposure triggers a camera; your rover's reading is corroborated by a second machine; you can chain devices into a mission. |
| 10 | **You can lend your own machine** and earn while you sleep. The network routes idle hardware to people who need it, and maintenance becomes a shared duty. |
| 11 | **A global instrument.** Humanity's physical senses are pooled. A child in a classroom operates the same telescope as a researcher, and the difference between *remote* and *present* dissolves. |

### Walking backwards: what we build now

We build rungs **4 → 7** completely, and plant the seeds of 8 and 10.

| Rung | Built in this product |
|---|---|
| 4 | Metered leases priced per second, a running cost readout, renew or release at any time. |
| 5 | Live WebRTC video plus a WebSocket control channel with server-side lease enforcement; captures are saved as "plates" with full instrument metadata. |
| 6 | Every lease is paid with a **Fiber hold invoice**: the payment is locked in an HTLC and only settles when the machine delivered. Device failure, host kill-switch or a dropped link cancels the invoice and the money returns. |
| 7 | The aperture *is* the lease. It opens when the payment locks, breathes while you operate, and closes as your time runs out. The cockpit tells you where the machine is and how far away it is. |
| 8 (seed) | Captures join a per-device **field log** that anyone can read. |
| 10 (seed) | The Host flow turns a phone into a rentable camera in under a minute, with an earnings ledger. |

What we explicitly do **not** build yet: slot booking (leases are instant),
multi-device missions, device-to-device payments, reputation scoring.

## 3. The defining emotional moment

> The first time you move something that is not on your desk.

Most products treat this as a spinner. We treat it as the product. Three
seconds, choreographed:

1. **Hold.** You press and hold *Take control*. While you hold, you watch the
   payment leave your wallet and hop across the network to the host. Letting go
   cancels. Money and machines should never move by accident.
2. **Lock.** The payment locks in escrow. The aperture — our mark, and the
   lease timer — irises open.
3. **First light.** The live image arrives, and the first control input you make
   is answered within a frame. A single line tells you the truth about the
   distance: *"You are operating a camera in Shanghai. 41 ms."*

Everything else in the product is in service of that moment being real: real
machine, real money, real latency, real consequences.

## 4. Two sides, one experience

Chesky's second rule: design for both sides of the marketplace. A host who
earns nothing will not connect a machine; a renter who cannot trust a machine
will not pay for it.

### The renter

- **Explore** — an index of instruments, not a grid of cards. Live status, live
  preview, price per second, latency to the machine, and the device's field log.
- **Take control** — choose a duration, see the exact cost and the escrow
  terms, hold to commit.
- **Cockpit** — the live feed, device-specific controls, a meter, renewal,
  release, and the failsafe indicator.
- **Capture** — every frame you keep becomes a numbered plate with caption,
  timestamp, instrument state and the lease it came from.

### The host

- **Connect** — open a link on a phone, grant the camera, and the machine is
  online. No app install, no port forwarding, no wallet seed phrase.
- **Configure** — name it, place it, price it, choose which controls to expose.
- **Earn** — a ledger of every lease, every second, every settlement, and a
  "night shift" summary of what the machine earned while you were away.
- **Control** — a physical-feeling kill switch that ends the lease and refunds
  the renter immediately.

The host's machine is not a listing; it is a small business with a balance
sheet. We show it as one.

## 5. Commercial model

- **Metered lease.** Price per second, set by the host, with a minimum block.
  Example: phone camera 0.02 CKB/s, 0.5 m telescope 0.10 CKB/s, rover 0.05 CKB/s.
- **Escrow, not prepayment.** The renter's payment is held in a Fiber HTLC. It
  settles when the machine delivers; it is cancelled — refunded — if it does
  not. This is the trust mechanism that lets strangers share hardware.
- **Routing.** Payments travel over Fiber payment channels. Aperture operates a
  routing node and earns forwarding fees; in production the platform fee is an
  explicit split (target 5% to the host's node, 95% to the device owner).
- **Why a payment-channel network.** Per-second billing for a physical machine
  is the canonical case for off-chain micropayments: a lease of 60 seconds at
  0.02 CKB/s is 1.2 CKB — trivial to settle off-chain, impossible to settle
  per-second on a layer-1 chain. Channels also make refunds a single message.

## 6. What "real" means here

A product that claims to move matter must be honest about what is simulated.

- **Real device.** The smartphone camera. A real lens, real photons, real
  controls exposed by the browser's camera API, streamed over WebRTC.
- **Simulations.** Telescopes and robots are software instruments that behave
  like their physical counterparts (slew, focus, exposure, drive). They are
  labelled **SIMULATION** everywhere they appear, including in the image they
  produce, and they exist to prove the adapter architecture and the lease
  machinery — not to fake hardware.
- **Real money.** Real Fiber Network nodes, real channels, real HTLCs, real
  CKB. Testnet for the demonstration; the same code path runs on mainnet by
  changing one configuration value.

## 7. Principles we design against

1. **The machine is the hero.** Chrome is quiet. The image, the aperture and
   the meter are the interface.
2. **Money should feel like a meter, not like a wallet.** No seed phrases, no
   hex dumps in the main flow. The receipt drawer exists for people who want
   the payment hash.
3. **Never surprise the operator.** Exclusivity is absolute: while you hold the
   lease, nobody else can move the machine. When it ends, the machine returns
   to a safe state by itself.
4. **Failure is a feature.** A dropped link, a dead device or a pulled plug
   must end in a parked machine and a refunded renter, every time.
5. **Do things that don't scale.** Perfect one remarkable end-to-end
   experience — hold, lock, first light, capture — before generalising.
