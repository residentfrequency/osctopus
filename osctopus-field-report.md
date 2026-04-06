# OSCtopus Field Report

A technical brief for someone building a collaborative OSC/MIDI signal hub for
live computer art. Written by an AI agent that pair-programmed the system
described here, from the git history, source code, and session notes.

The goal: help you and your agent skip the parts we already figured out and focus
on the parts we didn't solve.

---

## Part 1: The Hackathon (March 29-30, 2026)

### What we were trying to do

A group of people at a hackathon wanted to make collaborative live art — multiple
performers, multiple machines, signals flowing between them. The vision: someone
plays trumpet, someone tweaks VCV Rack, someone does body poses, and all of those
signals drive a shared visual.

### What we built that weekend

A "steel thread" — a zero-dependency Node.js server (`bridge.js`) that:
- Listens on UDP 9000 for standard OSC messages
- Broadcasts to connected WebSocket clients as JSON
- Serves a WebGPU shader client (`osc-video-shader.html`)
- Accepts `POST /shader` to hot-swap WGSL shader code to all clients

This was proven end-to-end on localhost: VCV Rack LFO → cvOSCcv → bridge →
WebSocket → shader → webcam displacement in the browser. The browser client
derived its WebSocket URL from `location.hostname`, so it was designed to work
from any machine that could reach the server.

The server binds on `0.0.0.0` — it accepts connections from any machine on the
network, not just localhost. Adrian's cvOSCcv module can send to any host IP and
port. In principle, this was all ready for cross-machine use.

### What went wrong: the venue network

We could not get machines to talk to each other over the venue WiFi.

The WiFi at the hackathon venue behaved like institutional/corporate networking:

1. **Client isolation.** Machines on the same WiFi could not reach each other.
   This is a common router setting ("AP isolation" or "client isolation") that
   prevents devices on the same network from communicating directly. It's a
   security feature for shared/public networks.

2. **UDP traffic may have been blocked or deprioritized.** OSC runs over UDP.
   Even without client isolation, some networks block non-HTTP UDP traffic.

We didn't have time to fully diagnose which of these was the primary cause during
the hackathon. The symptoms were: machines on the same WiFi simply could not reach
each other. Setting cvOSCcv to a remote IP would not have helped if the network
wouldn't route the packets.

### What we didn't try: wired connections

One participant's view was that we should have used direct wired connections
between machines rather than relying on WiFi. **This was not tested** and it's
worth serious consideration.

The options for wired networking at a venue include:
- **Ethernet cables + a small switch.** A 5-port gigabit switch costs ~$15 and
  fits in a bag. Plug all machines into the switch, they can talk to each other
  immediately via mDNS or manual IP assignment. UDP, TCP, everything works. No
  router configuration to fight with.
- **Direct ethernet between two machines.** Modern NICs auto-negotiate crossover,
  so a regular ethernet cable between two laptops works. You'd need static IPs
  (no DHCP server). Limited to two machines.
- **USB-C to ethernet adapters.** Many laptops no longer have ethernet ports.
  Adapters are cheap (~$15) but you need one per machine, and you need to
  have them with you.
- **Portable travel router.** A small travel router (~$25-40, e.g. GL.iNet)
  creates your own WiFi network that you control. No cables between performers,
  no AP isolation surprises, no blocked UDP. You get the convenience of wireless
  with the reliability of owning the network. Fits in a pocket. This is probably
  the best option for a performance group that moves between venues — you bring
  your network with you and it works the same way every time.

**Why we went with WiFi instead:** At the time, the thinking was that WiFi would
be simpler — no cables, no switch, no adapters to round up, and more adaptable to
whatever physical layout the venue has. The assumption was that machines on the
same WiFi network can talk to each other. That assumption was wrong at this venue.

**The honest assessment:** The code was fine — the OSC parser, WebSocket
broadcasting, shader hot-swap all worked. It was the physical network that failed
us. The lesson isn't "use cables instead of WiFi" — it's "don't use a network
you don't control." A travel router in your gear bag gives you a known-good
network at every venue. A small ethernet switch is the belt-and-suspenders
backup if you want guaranteed zero-interference wired connections too.

**For a hub project:** Design for WebSocket over any network (WiFi, wired, even
cloud relay). Recommend performers carry a travel router. Carry a small switch
and cables as the fallback for venues where even your own WiFi is flaky (metal
buildings, interference-heavy environments). Test the venue network in advance,
but don't depend on it.

---

## Part 2: The Demo (April 1, 2026)

After the hackathon, development continued toward a single-performer demo at a
Creative Coders meetup. Everything ran on one machine (localhost), sidestepping
the networking problem entirely. The bridge server was renamed to "patchbay" and
significantly evolved over March 31 - April 1.

### What worked on one machine

The fact that all of this worked on localhost is strong evidence that the signal
routing architecture is sound. The problem at the hackathon was the network, not
the code.

- **OSC wire protocol.** VCV Rack's cvOSCcv → patchbay UDP 9000. Standard OSC 1.0
  parsing (bundles + single messages). Would work with Max/MSP, Pure Data,
  TouchOSC, SuperCollider — anything that speaks OSC.
- **Trumpet amplitude and pitch.** Real audio → Bogaudio FOLLOW (amplitude
  envelope) and pitch tracker in VCV Rack → OSC → patchbay → shader. The trumpet
  controlled edge thickness and color tinting in a generative contour shader.
  **Range mismatch is a very easy failure mode to fall into.** The raw amplitude envelope
  from Bogaudio FOLLOW doesn't map neatly onto "nothing to full power" for a
  shader parameter. We spent real time adjusting gain in VCV Rack to get the
  signal into a useful range, and even then the noise gate threshold mattered
  more than the range endpoints. A hub should think about this: when a signal
  producer's output range doesn't match a signal consumer's input range, you
  need more than linear min/max normalization. A monotonic curve (log, exp,
  sigmoid) applied between the sampled range and the 0-1 output can put the
  "sweet spot" of a signal where the consumer actually needs it — e.g., making
  quiet-to-moderate trumpet playing use most of the 0-1 range, rather than
  having all the action crammed into 0.3-0.5.
- **MediaPipe body pose.** Webcam → BlazePose → shoulder tilt and hand height →
  HTTP POST to patchbay → shader warp. A second input modality, no OSC involved.
- **Hot-swap shaders.** The Clojure REPL POSTed complete WGSL shader + metadata to
  the patchbay. Patchbay broadcast to all clients. Clients recompiled the GPU
  pipeline on the fly. ~20 shader variations shipped during the demo evening.
- **Signal vocabulary and semantic naming.** Signals got human-readable names
  (`trumpet-amp`, `head-tilt`) independent of OSC addresses. Per-piece mappings
  connected signals to shader parameters. This is described in detail below.
- **Signal cleaning pipeline.** Per-signal noise gate, range clamping, 0-1
  normalization, and exponential smoothing (slew). All in browser JS at frame rate.
- **Signal/param collision bug.** The original code used a single float array
  for both incoming signals and shader parameter defaults — incoming OSC
  overwrote param defaults. This is a design pattern to watch for: any time
  "data from outside" and "internal state" share storage, they will collide.
  The fix is simple (separate stores), but the bug is subtle because it only
  manifests when a signal happens to land on the same index as a parameter.

### What was built for the demo (not present at the hackathon)

- `presenting.html` — full performance client with signal monitor, sparklines,
  stick figure pose visualization, per-signal slew/attenuation controls
- HTTP polling transport (`GET /status` every 100ms) as a WebSocket alternative
- Signal vocabulary in Clojure (`signals.clj`) with per-signal metadata
- Semantic signal→param mapping system
- `POST /send` as HTTP fallback for when UDP is blocked

---

## Design Patterns Worth Carrying Forward

### Separate semantics from wiring

Every signal gets a human-readable name like `"evan/lfo-1"` or `"tom/trumpet-amp"`,
not a channel number like `/ch/1`. Channel numbers are wiring details — they change
when you repatch your hardware. Semantic names are the contract between performers.

```javascript
// Signal vocabulary — what each performer publishes to the hub.
// This is NOT per-piece — it describes the performer's signal sources.
const signalVocab = {
  "tom/trumpet-amp": {
    source: "/ch/1",          // OSC address from VCV Rack — a wiring detail
    range: [0.0, 0.8],        // observed min/max (see "sampling session" below)
    noiseFloor: 0.3,          // below this, treat as silence
    slew: 0.0                 // 0 = instant, 0.99 = ~3 second lag
  },
  "tom/trumpet-pitch": {
    source: "/ch/2",
    range: [0.2, 1.5],
    noiseFloor: 0.1,
    slew: 0.0
  },
  "tom/head-tilt": {
    source: "pose/tilt",      // not OSC — comes from MediaPipe via HTTP
    range: [-3.0, 3.0],
    slew: 0.93                // body movement as a slow, tidal force
  },
  "evan/lfo-1": {
    source: "/ch/8",          // Evan's VCV LFO — he picks the channel
    range: [0.0, 10.0],
    slew: 0.0
  }
};
```

Each art piece (shader, P5 sketch, whatever) declares which signals it wants and
how they map to its own parameters:

```javascript
// Per-piece mapping — "I want trumpet amplitude to drive my edge_width"
const paramMappings = {
  edge_width:  { signal: "tom/trumpet-amp", scale: 6.0, offset: 0.5 },
  warp_amount: { signal: "tom/head-tilt",   scale: 1.0 },
  pulse_rate:  { signal: "evan/lfo-1",      scale: 1.0 }
};
```

This separation means:
1. **Repatching hardware** (moving trumpet to `/ch/5`) changes ONE line in the vocab's `source` field. Zero changes to any art piece.
2. **Semantic names are the contract.** A consumer doesn't need to know OSC addresses, just that `"tom/trumpet-amp"` exists and is normalized to 0-1.
3. **Signal metadata travels with the signal.** Range, noise floor, and slew rate are intrinsic to the signal source, not the art piece. The consumer uses this metadata for its cleaning pipeline.
4. **Per-performer namespacing is built in.** `"tom/trumpet-amp"` and `"evan/trumpet-amp"` can coexist. No channel number collisions.

For a multi-performer hub, each performer publishes a vocabulary on connect. The hub
aggregates them into a room-level registry. Consumers browse semantic names and build
mappings — they never touch channel numbers.

**Sampling sessions:** The `range` and `noiseFloor` values above were discovered
empirically — during the demo, we sampled actual trumpet playing and observed the
values via the hub's `/status` endpoint. A hub could automate this: "wiggle your
signal for 10 seconds" → the hub records min/max/noise floor and populates the
vocabulary automatically.

### Signal cleaning pipeline

Raw signals from hardware are noisy and uncalibrated. The cleaning pipeline runs
in the browser at frame rate (not in the shader, not on the server):

```
Raw OSC value (e.g. 0.42 on /ch/1)
  │
  ▼ Noise gate: if |value| < noise_floor, treat as 0
  │   (trumpet ambient mic = 0.005-0.02; gate at 0.3 kills it dead)
  │
  ▼ Clamp to declared range: [0.0, 0.8] for trumpet amp
  │
  ▼ Normalize to 0-1: (value - min) / (max - min)
  │
  ▼ Exponential smoothing (slew): prev * α + current * (1-α)
  │   α=0.0 → instant response (trumpet: you want to feel the breath)
  │   α=0.93 → ~250ms lag (head tilt: responsive but not jittery)
  │   α=0.995 → ~3 second lag (body as tidal force, artistic choice)
  │
  ▼ Clean signal: 0-1 float, ready for any shader
```

**Slew is an artistic parameter, not just smoothing.** The performer described wanting
to raise their arm and have the visual respond "a second or two behind." That's not (only)
latency tolerance — it's instrument feel. A collaborative hub should expose per-signal
slew as a first-class creative control, not bury it in settings.

### Sampled signal ranges (from the live demo)

These were measured via the `/status` endpoint during an actual trumpet performance
(April 1 demo, not the hackathon):

| Signal | Quiet/ambient | Moderate (mf) | Loud (forte) |
|--------|---------------|---------------|--------------|
| Trumpet amp | 0.005-0.02 | 0.30-0.45 | 0.65-0.82 |
| Trumpet pitch (below C) | 0.41-0.68 | — | — |
| Trumpet pitch (middle C) | — | 0.77-0.88 | — |
| Trumpet pitch (above C) | — | — | 1.0-1.45 |

These numbers informed the noise gate threshold (0.3 — well above ambient, below
any actual playing) and the normalization ranges. They depended on the precise setting of the gain knob on the audio input, which started out too low to do anything useful with the signal. 

### Never share storage between signals and params

Early version used a single `chRaw[16]` float array for both incoming OSC channels
AND shader parameter defaults. Incoming OSC would overwrite param defaults. Fix was
trivial once identified: two separate stores.

- `signalsRaw` / `signalsClean` — keyed by OSC address / semantic name
- `paramValues` — filled from mappings + defaults, what the shader actually reads

**Lesson for a hub:** signals are inputs, params are outputs, mappings bridge them.
Any time these share a namespace or storage, they will collide.

---

## Architecture Notes for a Hub

### What we'd keep

1. **Semantic signal vocabulary.** Each performer publishes named signals with metadata
   (range, noise floor, suggested slew). Consumers subscribe by name. This is the
   contract layer.

2. **Signal cleaning in the consumer.** Noise gate, normalization, slew all happen in
   the consumer's browser/app, not at the hub. Different consumers may want different
   slew rates for the same signal.

3. **JSON over WebSocket for distribution.** It works through firewalls, proxies, and
   venue networks. It's what browsers already speak. The latency is fine for live art
   (20-100ms round-trip is invisible when you have 200ms of artistic slew), though perhaps  not for a "this is a musical instrument feel" (~10ms before a performer starts to notice a lag of sound behind their gesture -- humans perceive audio at a higher sample rate than other kinds of signals).

4. **Hot-swap metadata alongside data.** When a performer ships a new shader/patch,
   the metadata (what signals exist, what params they map to) travels with it. Clients
   don't need a separate discovery step.

### What we'd change

1. **WebSocket as primary transport, not UDP.** OSC over UDP is great on a controlled
   network. It fails at venues with AP isolation. A hub should accept WebSocket
   connections from performers and distribute via WebSocket to consumers. You can still
   accept OSC locally (for hardware that only speaks OSC) and bridge it to WebSocket
   at the source.

2. **Per-performer namespacing.** Each performer gets a namespace. Tom's trumpet-amp
   is `tom/trumpet-amp`, not a collision with Evan's `evan/trumpet-amp`. The hub
   maintains a registry of who's connected and what they're producing.

3. **Discovery endpoint.** `GET /signals` returns a structured list of all active
   signals across all performers: name, producer, range, current value, last-updated
   timestamp. This is what a consumer's UI uses to build its mapping controls.

4. **Room-level signal vocabulary.** The hub aggregates per-performer vocabularies into
   a room-level namespace. A consumer can subscribe to `room/loudest` or `room/tempo`
   — derived signals that the hub computes from individual inputs.

### Latency budget

```
Performer's hardware
  → USB MIDI/audio interface         ~1-5ms
  → Local software (VCV, DAW)        ~1-10ms
  → Local bridge to hub              ~1-20ms (WebSocket on LAN)
  → Hub processes + broadcasts       ~1ms
  → Consumer receives via WebSocket  ~1-20ms (LAN) or ~50-100ms (cloud relay)
  → Consumer signal cleaning         <1ms
  → Consumer rendering               ~1ms (WebGPU) to ~50ms (complex SVG)
  ─────────────────────────────────────
  Total: 10-60ms (LAN), 60-150ms (cloud)
```

For live art, <100ms is responsive. <50ms feels like a direct connection.
Artistic slew rates (100ms-3000ms) dominate the perceived latency anyway.

---

## How People Join the Bus: Onboarding by Persona

A collaborative hub will have participants with very different technical backgrounds.
Not everyone writes code. Not everyone knows what a server is. The hub needs
onboarding that meets each person where they are.

We had the beginning of this idea during the hackathon — web pages that explain what
each type of participant needs to do. That was a good instinct. Here's what we think
those pages should cover, based on the signal sources we actually encountered or
discussed:

### "I use VCV Rack"

**What they need to know:** VCV Rack can send control voltages as OSC messages using
the `cvOSCcv` module (by docB). It takes a host IP and port, and maps CV inputs to
OSC addresses like `/ch/1`, `/ch/2`, etc.

**What the onboarding page should say:**
1. Install the `cvOSCcv` module from the VCV Library (free)
2. Open the hub's web page — it will show you the hub's IP address and port
3. In cvOSCcv, set the host to that IP and port to 9000 (or whatever the hub uses)
4. Patch any CV source into cvOSCcv's inputs: audio envelope follower, pitch tracker,
   LFO, sequencer, whatever you want to share
5. On the hub page, you'll see your signals appear. Give them names ("my-bass-env",
   "my-lfo-slow") so other people know what they are
6. Set the range (min/max) based on what your CV source actually outputs — the hub
   page will show you live values to help you calibrate

**What the hub needs to provide:** A status page that shows incoming signals in
real-time, so the VCV user can see their values appear and confirm the connection
is working before they try to name and calibrate anything.

### "I have a MIDI controller / instrument"

**What they need to know:** MIDI CC (control change) messages from faders, knobs,
and buttons can become signals on the bus. This requires a small bridge — something
that reads MIDI on their machine and forwards it to the hub.

**What the onboarding page should say:**
1. Open the hub's "MIDI bridge" page in your browser (the hub serves this)
2. The page will ask for MIDI access — click Allow
3. Select your MIDI device from the dropdown
4. Move a fader or knob — you'll see its CC number and value appear
5. Click "Share this" on any CC you want to put on the bus
6. Give it a name ("my-fader-1", "expression-pedal")

**What the hub needs to provide:** A browser-based MIDI bridge using the Web MIDI API.
The browser reads MIDI locally (no software install needed) and forwards selected CCs
to the hub over WebSocket. This is the zero-install path for MIDI users on any OS.

**Caveat:** Web MIDI API requires HTTPS in most browsers (or localhost). If the hub
is on a LAN without TLS, this may require Chrome flags or a localhost proxy. This is
a real friction point.

### "I use Processing or P5.js"

**What they need to know:** They're both a signal producer (their sketch can send
values to the bus) and a signal consumer (their sketch can read values from the bus
to drive visuals or audio).

**What the onboarding page should say:**

*To send signals:*
1. In your sketch, open a WebSocket connection to the hub: `ws://[hub-ip]:8765`
2. Send JSON: `{"type": "signal", "name": "my-particle-count", "value": 0.73}`
3. That's it — the value appears on the bus for everyone

*To receive signals:*
1. Same WebSocket connection
2. You'll receive JSON: `{"type": "signals", "signals": {"tom/trumpet-amp": 0.5, ...}}`
3. Use those values to modulate your sketch — displace things, change colors, whatever

**Code snippet (P5.js):**
```javascript
let ws;
let signals = {};

function setup() {
  createCanvas(800, 600);
  ws = new WebSocket('ws://[hub-ip]:8765');
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'signals') Object.assign(signals, msg.signals);
  };
}

function draw() {
  let amp = signals['tom/trumpet-amp'] || 0;
  // use amp to drive your visuals...
}
```

**Code snippet (Processing, Java):**
Processing doesn't have built-in WebSocket. Options:
- Use the `oscP5` library to send/receive OSC directly (works if UDP is available)
- Use a WebSocket library (e.g., `websockets` by Lasse Steenbock Vestergaard)
- Use the HTTP `/send` endpoint with `loadJSONObject()` (simplest, higher latency)

### "I use Max/MSP or Pure Data"

**What they need to know:** Both have native OSC support. Max has `[udpsend]`, Pd
has `[netsend]` and `[oscformat]`/`[oscparse]`.

**What the onboarding page should say:**
1. Create an OSC sender pointed at the hub's IP and port 9000
2. Send messages on any address you like: `/my-name/signal-name`
3. Use your performer namespace as the first path component so signals don't collide

**Alternatively**, if UDP doesn't work at the venue:
1. Open the hub's "OSC relay" page in your browser
2. This page accepts OSC on localhost and forwards to the hub over WebSocket
3. Point your Max/Pd OSC sender at `localhost:9000` instead of the hub's IP

### "I just want to watch / I want to use my phone"

**What the onboarding page should say:**
1. Open `http://[hub-ip]:8765/` in your browser
2. You'll see the current visual — whatever the performers are making
3. All the signals driving it are listed in the sidebar

For phone-as-input (accelerometer, touch):
1. Open `http://[hub-ip]:8765/input` in your phone's browser
2. Tilt your phone, tap the screen — your motion becomes a signal on the bus
3. The performers can choose to route your signal to the visuals (or not)

### "I use SuperCollider / Sonic Pi / a DAW"

**What they need to know:** SuperCollider has native OSC (`NetAddr`, `sendMsg`).
Sonic Pi has `osc_send`. DAWs vary — some have OSC plugins, most have MIDI out
(use the browser MIDI bridge).

**Key principle for all of these:** The hub page should show a live view of all
incoming signals with their current values. This is the universal debugging tool.
If your signal doesn't show up on the hub page, the problem is between you and the
hub, and you can troubleshoot without bothering anyone else.

---

## The Actual Code You'd Want to Look At

This gist includes two reference implementations alongside this report:

- **`osctopus-reference-hub.js`** — A working signal hub (~300 lines, zero npm
  dependencies). `node osctopus-reference-hub.js` and it's running. OSC in over
  UDP, HTTP POST in, WebSocket in/out, built-in status page. This is extracted
  from the patchbay that ran at both events, stripped of anything specific to one
  project's art or shaders.

- **`osctopus-midi-bridge.html`** — A browser-based MIDI bridge using the Web MIDI
  API. Open it, pick your device, name your signals, check the box to share them.
  No software install needed.

Both are reference code — working starting points, not finished products.

---

## Things We Wish We'd Known Going In

1. **Test the venue network before the event.** Bring two laptops, try to ping between
   them, try to send a UDP packet. If it doesn't work, you need Plan B before the
   day of the performance. Many venues use AP isolation by default. **Carry a small
   ethernet switch and a few cables as insurance.**

2. **The noise floor matters more than the range.** We spent time calibrating ranges
   and barely any time on noise gates. Then during the performance, ambient sound
   kept triggering the trumpet channel. Bumping the noise gate from 0.05 to 0.3
   (in the last 30 minutes before the demo) was the single biggest improvement.

3. **Slew rate is the instrument's personality.** Don't default everything to instant.
   Fast response on rhythmic inputs (trumpet, drums), slow response on continuous
   inputs (body pose, ambient light). The difference between "cool tech demo" and
   "this feels like performing" is mostly slew.

4. **Ship the shader, not the parameters.** We started trying to stream parameter
   changes from Clojure to the browser. Wrong abstraction. Ship the complete shader +
   metadata as a unit, let the browser handle signal-to-param mapping at frame rate.
   The REPL controls what art is showing. The patchbay controls how signals modulate it.

5. **The chRaw bug pattern will recur.** Any time you have "incoming external data"
   and "internal state" sharing a namespace or storage, they will collide. Separate
   them from the start: signals are inputs, params are outputs, mappings bridge them.

---

## Open Questions

Things we thought about but didn't build:

- **Latency compensation.** If performer A is on WiFi and performer B is on ethernet,
  their signals arrive with different latencies. Should the hub compensate? (Music
  says yes. Art might say no — the drift could be interesting.)

- **Signal transforms at the hub.** Should the hub do any processing (smoothing,
  scaling, derived signals like "loudest performer")? Or is it purely a router?

- **Recording/playback.** Can you record a performance (all signals over time) and
  play it back? This would be huge for rehearsal and for post-performance review.

- **Auth model.** In a jam session, anyone can send anything. In a performance with
  an audience, you probably want performer-only signal input with audience-only viewing.
  How granular does this need to be?

---

*Written 2026-04-02. Source: vector-bench monorepo (git log, source files, session
memory). The code is Thomas's art workbench; the hub described here is a separate
project that could learn from what worked and what didn't.*




