# osctopus

Minimal OSC hub prototype for collaborative live signal routing.

This repo is a runnable hackathon-sized version of the project described in the field report:

- [Field report](./osctopus-field-report.md)

## What it does

- Receives OSC over UDP
- Receives manual JSON signals over HTTP `POST`
- Broadcasts live state to browser clients over WebSocket
- Serves a simple browser UI that shows active signals

## Requirements

- Node.js 18+ recommended
- VCV Rack, Max/MSP, Pure Data, or any OSC source for live input

## Install

```bash
npm install
```

## Run

```bash
npm start
```

By default the app listens on:

- OSC: UDP `9000`
- HTTP + WebSocket: `8765`

## Open the UI

Visit:

```text
http://localhost:8765/
```

If you are connecting from another machine on the same network, replace `localhost` with the hub machine's IP address.

## Send OSC from VCV Rack

1. Add `cvOSCcv` to your rack.
2. Set the output port to `9000`.
3. Connect a changing CV source, such as an LFO, to the `Val` input.
4. Enable the module.
5. Open the hub UI and watch the signal list update.

## Manual test

The status page includes a simple form for sending test signals back to the hub over WebSocket.

## Notes

- `osctopus-reference-hub.js` is the main entry point.
- `osctopus-midi-bridge.html` is an AI-generated artifact from the original brief; it is not wired into the server automatically.
- This repo is intentionally small and prototype-oriented. It is meant to run first, then be extended.
