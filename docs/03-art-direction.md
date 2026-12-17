# Aperture — art direction

This document records the original design. The current local release and its browser evidence are described in the [field edition review](06-design-release.md).

Aperture should feel like a **scientific instrument made by a company that also
makes cameras**: precise, quiet, confident. Not a SaaS dashboard, not a crypto
app, not a gadget store.

References and what we take from each:

| Reference | What we take |
|---|---|
| [Apple](https://www.apple.com/) | Restraint. One idea per screen. Product as hero. |
| [Airbnb](https://www.airbnb.com/) | Emotional discovery; both sides of the marketplace matter. |
| [Leica](https://www.leica-camera.com/) | Optical precision, engraved numerals, understatement. |
| [Linear](https://linear.app/) | Typographic discipline, hairline structure, interaction craft. |
| [NASA Eyes](https://eyes.nasa.gov/) | Instruments as instruments; data you can steer. |
| [Are.na](https://www.are.na/) | Editorial composition, index-like browsing, no chrome. |
| [Bang & Olufsen](https://www.bang-olufsen.com/) | Industrial materials, warm neutrals, tactile controls. |
| [Porsche](https://www.porsche.com/) | Sensual precision: stance and proportion before ornament; a mark that is also an instrument. |
| [Interstellar](https://en.wikipedia.org/wiki/Interstellar_(film)) | Cinematic sublimity: a huge object in a black field, and type small enough to make it larger. |

## 1. Two rooms, and one dimmer

The product has exactly two lighting conditions, and moving between them *is*
the emotional beat of the product.

- **Daylight (paper).** The index's catalogue, field notes, Host. Warm archival
  paper, ink-black type, hairline rules. Reading, browsing, deciding.
- **Darkroom (black).** The cockpit. Near-black, so the live image is the only
  light source. Operating, watching, capturing.

Two places borrow the darkroom without leaving a daylight page, because a machine
seen in daylight is a photograph and a machine seen in the dark is a window:

- **The index opens in it.** The whole first screen is a dark room with one
  machine in it, and the paper catalogue sits underneath. The cut from black to
  paper is the page's one hard edge, and it is deliberate.
- **The specimen page puts the machine in a dark stage**, beside the paper where
  the decision is made.

And one moment takes the daylight away. **Lights out:** pressing and holding the
key dims the whole page in three steps — 35%, then 80%, then 94% — and only
the key stays lit, because the key is the one thing the renter is holding.
Letting go brings the room straight back.

When a lease activates, the page irises from paper to darkroom. When it ends,
it irises back.

## 2. Palette

| Token | Value | Use |
|---|---|---|
| `--paper` | `#F3F1EC` | Daylight background |
| `--paper-2` | `#EAE7E0` | Recessed panels, table headers |
| `--ink` | `#0C0C0E` | Primary type, rules at full strength |
| `--ink-2` | `#5B5B62` | Secondary type |
| `--ink-3` | `#8E8E96` | Labels, captions, disabled |
| `--rule` | `rgba(12,12,14,0.14)` | Hairlines |
| `--signal` | `#E5431A` | Live, active lease, the aperture, warnings |
| `--darkroom` | `#08080A` | Cockpit background |
| `--darkroom-2` | `#131316` | Cockpit panels |
| `--darkroom-ink` | `#EDEBE6` | Cockpit type |
| `--darkroom-rule` | `rgba(237,235,230,0.14)` | Cockpit hairlines |

One accent colour. Vermilion means *something is live and yours*. Nothing else
is coloured. No gradients, no glassmorphism, no glow, no drop shadows.

## 3. Type

Swiss International Typography, softened by an editorial serif used sparingly.

| Role | Family | Notes |
|---|---|---|
| Display, UI, body | **Instrument Sans** (400/500/600) | Tight, optical, slightly condensed. Set display sizes at `-0.02em` to `-0.035em`. |
| Data, readouts, labels | **IBM Plex Mono** (400/500) | Tabular figures. Every number that changes while you watch is mono. |
| Editorial accent | **Instrument Serif Italic** | Captions on plates, field-log notes, pull quotes. Never for UI. |

Scale (px): 11 · 13 · 15 · 18 · 24 · 32 · 48 · 72 · 112. Labels are 11px
uppercase with `0.08em` tracking in `--ink-3`. Headlines are flush left, ragged
right, never centred, never more than 14 words.

## 4. Grid and structure

- 12 columns, 24px gutters, 1440px max, 32px page margin (20px on mobile).
- Structure is shown with 1px hairlines and whitespace, never with boxes,
  cards, shadows or rounded rectangles (radius 0, or 2px on inputs).
- Index pages are **tables of instruments**, not grids of cards: a row per
  device with number, name, place, kind, price, latency and status.
- Numerals carry the hierarchy. A price is `0.02` in 32px mono with `CKB/s` in
  11px label type beside it.
- One idea per screen. If a screen needs a sidebar, it needs two screens.
- The index is the one page that opens on a window, so its first screen is a
  triptych: the argument in three columns on the left, the lens in six in the
  middle, the machine’s record in three on the right. Its headline is the 48px
  step of the scale rather than the 112px poster the other pages keep — beside a
  lens that large, a small sentence is the bigger gesture. At 1440×900 the whole
  ring, hand included, is on the first screen. A window below the fold is not a
  window.

## 5. The aperture

The mark and the lease timer are the same object: an eight-blade iris.

- Closed: a ring. Idle, available, not yours.
- Opening: blades rotate out with a spring (`cubic-bezier(.2,.8,.2,1)`, 420ms)
  when payment locks. This is the "first light" moment.
- Open: the live image is visible *through* the aperture as it opens.
- Closing: as purchased time runs out, the blades close proportionally. Renewal
  re-opens them. Expiry closes them fully.

The aperture appears in exactly six places, and in every one of them it is a
window onto a machine rather than an ornament:

1. The brand mark in the header.
2. The "Take control" control, where holding it makes the aperture the timer.
3. The cockpit's lease meter — the lease itself, closing as the time runs out.
4. The cockpit's stage, at first light: shut over the image, then opening onto
   it. It is drawn larger than the stage so that its circle covers the corners
   as well; a stage only half covered would show the image early.
5. The index's window, where one machine's frame is seen through the housing
   ring. Stepping to the next machine closes the blades over the frame that is
   showing and opens them on the next one.
6. The host console's machine state — closed while nobody is operating the
   machine, open while there is time, closing over the last ten seconds.

Around two of those apertures sits a **dial**: sixty marks hung from a hairline
rail, and one vermilion hand. On the index the hand walks the seconds, because
the price is a rate per second and the ring is the price list; in the cockpit’s
meter the same object keeps only the hand and walks it as the lease is consumed.
It is engraved around the aperture rather than drawn over it, so the image is
never touched.

Never decorative: an aperture is drawn only where a machine is being looked
through, or waited for.

## 6. Motion

- Durations: 180ms (state), 320ms (layout), 420ms (aperture).
- Easing: `cubic-bezier(.2,.8,.2,1)` for entrances, `cubic-bezier(.4,0,.2,1)`
  for exits. No bounce, no overshoot on text.
- Nothing animates for decoration. Motion explains: payment travelling, control
  acknowledged, time running out.
- A payment does not glide: the mark runs to the next node, rests there while
  that node forwards it, then runs again. A refund walks the same path back.
- First light is the aperture opening: the blades are shut over the stage and
  open onto the live image, once, when the machine grants control. The frame
  changes behind shut blades, never in front of open ones.
- The index’s window changes subject the same way — close, swap, open — so a
  frame is never seen changing.
- The room assembles rather than appears: the index’s opening rises in four
  voices sixty milliseconds apart, and the machine’s record rises again with each
  new subject.
- Lights out is a transition, not an animation: three fixed levels, one
  transition each, so nothing is restarted on every frame of the hold.
- First light is the slowest thing in the product — the blades take 700 ms to
  part — so the image arrives rather than appears.
- One motion repeats: money whose outcome is not yet known breathes (420ms in,
  420ms out) until the nodes confirm it, so an unconfirmed figure can never be
  mistaken for a settled one.
- `prefers-reduced-motion`: the aperture becomes a cross-fade, the payment
  changes the nodes instead of travelling, the index’s window cuts instead of
  closing, first light does not play at all, nothing breathes, and the dial’s hand
  still tells the second but arrives there without travelling.

## 7. Imagery

- The only images are what the machines see. No stock photography, no
  illustrations, no icons beyond a handful of 1.5px-stroke glyphs.
- Plates (captures) are shown uncropped on paper with a 1px frame, a plate
  number in mono, a serif caption, and the instrument state that produced them.
- Simulated devices burn the word **SIMULATION** into their frames, in mono, in
  the lower-left corner of the image itself.

## 8. Voice

Short, exact, unhurried. Sentences, not labels.

- "You are operating a camera in Shanghai. 41 ms."
- "Payment held. The machine starts when the funds lock."
- "The machine did not answer. Nothing was charged."

Never: "Oops", "Whoops", "Something went wrong", "Powered by blockchain",
"Web3", "wallet", "mint", "token". The network is plumbing; the machine is the
story.

## 9. Sound

The black header carries one sound preference across the marketplace and host console. Sound defaults to on. A brief stereo chord plays when the front door opens, or on the first permitted gesture. A saved mute preference silences both the opening and interaction cues. Each cue reinforces a visible change and all controls work in silence.

- Dragging the divider moves a short mechanical sound across the stereo field. The centre has a distinct detent. The focus ring uses the same spacing and a distinct mark at 50 µm.
- Pressing, releasing early and locking funds have separate cues. The payment animation has no success tone of its own. A live view sounds only on the first decoded frame.
- Sending a command makes a soft click. A higher, short response follows the last acknowledged setting after the dial settles. A two-part shutter follows a saved plate.
- Purchased time runs quietly. One double pulse marks ten seconds left. Renewal resets that warning. Closing a session has a descending sound.
- An invitation and a reply each play one interval. Publication resolves both into a chord.

The renderer uses a single Web Audio context per active page. Muting or hiding the tab fades and closes the output. Saved preferences become audible again after a user gesture. Short cooldowns limit intense drags. Media playback has its own controls.
