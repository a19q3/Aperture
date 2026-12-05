# Aperture — storyboard

Disney's storyboard process, applied to a marketplace. Each frame is a moment
the customer actually experiences, with the system's behaviour underneath. The
point is not to describe screens; it is to make sure every scene has a feeling,
and that the feeling is the one we intend.

Two journeys: the **renter** (seven frames) and the **host** (four frames).

---

## Renter

### Frame 1 — The Index

*Evening. A laptop. Nothing urgent.*

The page opens in the dark. Not a poster above a table: a room, with one machine
in it.

Three columns. On the left, the argument — *The world is closer than you think.*
— and, in serif italic, what the world is doing right now. In the middle, the
lens: one machine, live, seen through the aperture, as large as the screen
allows. Around it a rail of sixty marks and one vermilion hand that walks them
once a minute — time here is sold by the second, so the ring is the price list.
On the right, the machine’s record.

Underneath, a table of instruments, like the contents page of a journal.

```
01  Field Camera            Shanghai            camera      0.02 CKB/s   41 ms   ● available
02  0.5 m Ritchey–Chrétien  Cerro Paranal      telescope   0.10 CKB/s   212 ms  ● available
03  Rover Unit 07           Mojave             robot       0.05 CKB/s   98 ms   ○ leased
04  0.3 m Schmidt–Cassegrain La Palma          telescope   0.08 CKB/s   240 ms  ● available
```

Each row has a live preview that refreshes every two seconds: a dim room, a
strip of sky, a rover's-eye view of sand. Row 02 is a simulation and says so.

The machine’s record is the same data as the rows below it, at the size of a
photograph: price, latency, the age of its frame, when it was last heard from,
status, and the caption of its most recent plate quoted in the same serif as the
field log. **Previous** and **Next** walk the index; stepping closes the blades
over the frame that is showing and opens them on the next one, and the record
rises again with the new machine.

At 1440×900 the whole ring, hand included, is there on arrival — nobody scrolls
to find the first live image.

**Feeling:** awe, then curiosity. A dark room with something alive in it, and then
the calm of a catalogue. Not a store, not a dashboard — an index of things that
exist.

**System:** `GET /api/devices`, preview frames from the agents.

---

### Frame 2 — The Specimen

*They click row 01.*

The page opens onto the camera's preview, full width. Beside it: the instrument's
name, its place, its model line, its price, and one sentence about escrow —
*"Your payment is held until the machine answers."*

Underneath, the **field log**: every frame anyone has ever captured with this
camera, numbered like plates in a lab notebook, each with a caption in serif
italic and the instrument state that produced it.

**Feeling:** trust. The machine has a history, and the history is public.

**System:** `GET /api/devices/:id` (device, stats, field log).

---

### Frame 3 — The Key

*They choose 120 seconds. The price reads 2.4000 CKB.*

A single control: **Take control**. Below it, small and exact, the route the
payment will take — `renter → relay → host` — with the fee, `0.0024 CKB`.

They press and **hold**.

The room goes down. The page dims in three steps as the commitment deepens — a
third of the way at the press, most of the way when the payment leaves, almost
all of it when the funds lock — and only the key stays lit. Everything else falls
away, including the machine: the renter is holding one thing.

While they hold, a hairline travels the route: the payment leaves their wallet,
hops the relay, arrives at the host. A caption counts the hops. If they let go
early, the lights come straight back, it stops, and nothing is charged.

**Feeling:** anticipation, and the weight of a deliberate act. You do not rent a
machine by accident.

**System:** `GET /api/quote` (price, route, fee), `POST /api/leases` (hold
invoice), `POST /api/leases/:id/pay`.

---

### Frame 4 — First Light

*The payment locks.*

The page irises from paper to darkroom. The stage is a black field with no frame
around it, and then the machine’s own aperture — the same object as the meter —
is shut over it and opens, slowly: seven hundred milliseconds, the slowest thing
in the product. Through the blades the live image arrives: a room in Shanghai,
slightly overexposed, unmistakably *somewhere else*.

One line appears under the image, set in mono:

> **You are operating a camera in Shanghai. 41 ms.**

They drag the zoom slider. The image tightens immediately. They tap the torch.
A light comes on in another country.

**Feeling:** the moment the product exists for. A real machine, obeying, far
away. It should feel slightly illegal.

**System:** invoice status `Received` → lease `escrowed` → `agent.lease.grant`
→ WebRTC stream → control channel. The latency is measured, not asserted.

---

### Frame 5 — The Work

*Two minutes in. They are fiddling.*

The cockpit is dark and quiet. The image fills the frame. To one side, the
controls this particular camera actually supports — zoom, torch, focus,
exposure, white balance — no more, no less, because the adapter only advertises
what the hardware can do.

The aperture in the corner is half closed: 48 seconds left. Beside it, a mono
readout: `00:48.2 · 1.3600 CKB`. They flip **keep me in control**; a small
budget cap appears. When the time runs low, the lease renews itself and the
aperture re-opens. They never leave the cockpit.

**Feeling:** flow. The machine is an instrument, and they are playing it.

**System:** control commands over WebSocket, enforced by the server against the
lease; metered seconds; auto-renewal with a budget cap; renewal is a second
escrowed block.

---

### Frame 6 — The Record

*Something worth keeping.*

They press **Capture** and type three words: *"first light, zoomed."*

A plate is added to the camera's field log: number, image, caption in serif
italic, timestamp, and the instrument state at that instant — zoom 3.2×, torch
on, exposure −0.7. It is theirs, and it is also part of the machine's public
record.

Out in the field notes, the newest plate is the frontispiece: it takes the full
measure of the page, frame on the left and the record on the right.

**Feeling:** authorship, and membership in a small club of people who have used
this machine.

**System:** `POST /api/leases/:id/capture` → agent takes a full-resolution still
→ stored server-side → `GET /api/captures`.

---

### Frame 7 — The Handover

*Time is up, or they let go.*

The aperture closes. The image irises out. A short receipt: 96 seconds used,
1.9200 CKB settled, 0.2400 CKB returned for the unused time, and the payment
hash for anyone who wants to check.

The camera goes back to being available for the next person. Its torch is off,
its focus is automatic again — the machine parked itself.

**Feeling:** closure, and the quiet satisfaction of a fair meter. Nothing was
rounded up, nothing was hidden.

**System:** expiry or release → `agent.lease.revoke` → `safeState()` →
`settle_invoice` for the block consumed → keysend refund for unused seconds.

---

### Frame 7b — When it goes wrong

*The machine stops answering mid-lease.*

The failsafe indicator turns vermilion. A sentence, not an error code:

> **The machine stopped answering. Nothing was charged.**

The aperture closes, the lease ends, and the invoice is cancelled — the HTLC
unwinds and the money is back in the renter's wallet without anyone sending a
refund.

**Feeling:** relief. The failure mode is the product working.

**System:** heartbeat timeout (3 s) or grant failure → `cancel_invoice` →
payment `Failed` → lease `refunded`.

---

## Host

### Frame H1 — Plug in

*Someone with a phone and a spare camera.*

They open a link. No app, no account, no seed phrase. The browser asks for the
camera; they allow it. A preview appears, and a form: name, place, price per
second.

**Feeling:** this is suspiciously easy.

**System:** the agent page, `getUserMedia`, `POST /api/devices/register`.

---

### Frame H2 — Set the price

They name it **Field Camera**, place it in **Shanghai**, set **0.02 CKB/s**, and
untick the controls they do not want strangers touching. The listing appears in
the index within a second.

**Feeling:** ownership. This is now a small business with a price list.

**System:** `PATCH /api/devices/:id` (manifest and pricing).

---

### Frame H3 — The night shift

*Morning. They check their phone.*

A single number: **14.8 CKB earned overnight.** Below it, the leases: who, how
long, what they captured, and the payment hash for each. Their camera was
working while they slept.

**Feeling:** pride, and a little wonder at what strangers did with their lens.

**System:** `GET /api/ledger`, per-device stats.

---

### Frame H4 — The kill switch

*Someone is doing something they do not like.*

One deliberate control on the agent screen: **End lease now.** They press it.
The lease ends immediately, the renter is refunded, and the camera parks.

**Feeling:** sovereignty. The machine is theirs, and that is never in question.

**System:** `POST /api/leases/:id/kill` → `cancel_invoice` → refund → safe state.

---

## The through-line

Every frame answers one of three questions, in this order:

1. **Is it real?** (Frame 1–2: live preview, public field log, labelled
   simulations)
2. **Is it safe to pay for?** (Frame 3: exact price, exact route, escrow, and a
   deliberate press-and-hold)
3. **Is it mine to control?** (Frame 4–7: the aperture, the latency, the
   controls, the meter, the record, the fair handover)

Everything else in the product is in service of those three answers.
