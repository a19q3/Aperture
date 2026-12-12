# Aperture optical edition

Explore opens on D-Kuru’s macro photograph of seven Canon iris blades. Native scroll position dissolves into a second shot of a moving Hasselblad iris and selects one of 61 frames in either direction. High-density displays receive the 2304 × 1440 sequence. The opening reveals the ESO VISTA observation of Orion. Visitors can jump directly to the free focus study or directory. Reduced-motion mode shows the photograph and the same links.

The A/B pair holds pointing, exposure and filter constant. The simulator measured star widths of 8.44″ at 92 µm and 2.27″ at 50 µm. The comparison position follows the visitor to the reservation sheet, where a separate action shows the host preview. The same frame edge and instrument caption accompany the operating view and saved plate. The clock begins at the device grant. The first-light indication waits for a decoded WebRTC frame. A saved plate and its receipt can be reopened together after a reload.

[Local browser captures](../demo-evidence/design-release/optical-journey.webp) · [Original film and sample credits](../web/public/media/credits.html) · [Recorded focus settings](../web/public/media/optics/focus.json)

The desktop and phone Devnet driver checks reverse scrolling to an identical rendered frame, stationary category controls, keyboard comparison, handoff to the host preview, focus acknowledgement, image capture, receipt confirmation and plate recovery after a reload. The public archive and host kill switch are also exercised. A separate session on the local preview port verified booking and receipt recovery against its running Orion host.

## Field directory and editorial films

Each field pairs a sourced photograph with its instrument catalogue. The large images are 3000 pixels wide for Paranal, microscopy and robotics, and 1920 pixels wide for the deep-sea octopus. The category controls keep their position while the field changes. The matching list appears below the photograph. The URL restores the selection after sharing or returning from a device. Empty fields offer the recorded telescope session. The four-shot field film and the Devnet walkthrough are encoded from native 1920 × 1080 footage. Low-density phones can load a 1280 × 720 edition of the field film.

## Design decisions

| Product surface | Decision | Original work studied |
| --- | --- | --- |
| Explore | A selection changes the observation and the data beside it. The editorial image has a source credit. The adjacent instrument preview, status and rate come from the device API. | [Watched, Palm Jumeirah](https://www.watched.earth/?q=25.1124,55.139&n=Palm%20Jumeirah) |
| Photography and navigation | One image fills the field. Instrument Sans carries the field name and product headings. A thin copper underline follows the selected subject. The four subjects can be visited in any order. | [Antinomy’s Vast work](https://www.antinomy.studio/project/vast), [Studio Gruhl’s Outreach](https://www.studiogruhl.com/projects/outreach) |
| Instrument details | The host’s full frame, available controls and rate precede the rental decision. On small screens a dock keeps the quoted total and current action together. Anonymous visitors can enter their token or watch a rental. | [1X NEO](https://www.1x.tech/neo) |
| Cockpit | The image stays in place while the operator scrolls the control rail. Saved frames can be inspected with their capture-time instrument settings. On a phone the remaining time, cost and end action stay within reach. | [Rerun’s viewer anatomy](https://rerun.io/docs/viewer/ui/overview) |
| Motion and film | Scrolling drives the optical entrance in both directions. Selecting a field keeps the camera frame and controls stationary. The edited film uses four credited scientific scenes. Video downloads start when the visitor opens a player. Reduced motion keeps the editorial still intact. | [Lusion’s Oryzo](https://lusion.co/projects/oryzo_ai/) |

Instrument Serif is reserved for captions in the observation archive. IBM Plex Mono is used for measured values, prices and timestamps. The receipt replaces the live stage when the lease ends. Its final total adds renter routing fees and subtracts confirmed refunds. Outstanding payments retain their pending state.

## Earlier field edition evidence

The comparison shows the previous homepage at left and this release at right. Each surface strip shows desktop, tablet and phone views in that order.

| Surface | Actual browser captures |
| --- | --- |
| Explore | [Before and after](../demo-evidence/design-release/home-comparison.webp) · [Three sizes](../demo-evidence/design-release/home.webp) · [Four phone fields](../demo-evidence/design-release/fields-phone.webp) |
| Instrument and work | [Reservation](../demo-evidence/design-release/device.webp) · [Cockpit during capture](../demo-evidence/design-release/cockpit.webp) · [Confirmed receipt](../demo-evidence/design-release/receipt.webp) |
| Archive and host | [Field notes](../demo-evidence/design-release/archive.webp) · [Workshop](../demo-evidence/design-release/host.webp) · [Agent setup](../demo-evidence/design-release/agent.webp) |

The browser walkthrough follows a Devnet rental from reservation to capture and refund. It includes a second lease stopped by the host. The two media inputs are a telescope simulator using the ESO Orion plate and a recorded camera fixture passed through Chromium’s camera API. Production hardware and public internet camera connectivity require separate field tests. [Walkthrough](../web/public/media/recorded-demo.mp4) · [Media provenance](../web/public/media/credits.html)

| Verification | Result |
| --- | --- |
| Chromium journeys on 1440px Devnet, 820px Devnet and 390px Testnet | 48 of 48 checks passed per run. Includes real Fiber invoices, WebRTC controls, receipt arithmetic, host stop and chapter seeking. [Browser reports](../demo-evidence/design-release/browser-results.json) |
| Lease lifecycle | 23 of 23 on each network. [Protocol reports](../demo-evidence/design-release/protocol-results.json) |
| Fault injection | 42 of 42 against the scripted payment plane and local faulting RPC fixture, including lost replies and recovery after restart. [Protocol reports](../demo-evidence/design-release/protocol-results.json) |
| Preview | Four fresh Chromium contexts from 320px to 1440px. Measured the document width, first-load video requests, chapter seek and guest access focus. Timings are local lab samples. [Preview measurements](../demo-evidence/design-release/preview-checks.json) |

Two independent reviewers exercised the running build. Their findings led to keyboard navigation for fields and durations, a single visible access action for guests, an offline camera link, a stable backing for white text over bright photographs, a clickable image card at 320px, and reliable focus return after film and plate dialogs. Across twelve desktop, tablet and phone scenes, the lowest sampled contrast at the tested title, description and credit text was 7.84 to 1.
