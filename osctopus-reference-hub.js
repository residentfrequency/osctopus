#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// OSCtopus Reference Hub — signal router for collaborative live art
// ─────────────────────────────────────────────────────────────────────────────
//
// A minimal, zero-dependency Node.js server that:
//   1. Receives OSC messages over UDP (from VCV Rack, Max/MSP, Pd, etc.)
//   2. Receives signals over HTTP POST (from browsers, scripts, anything)
//   3. Broadcasts all signals to connected WebSocket clients in real time
//   4. Serves a status page showing all active signals
//
// This is reference code — a working starting point, not a finished product.
// Extracted from a live performance system (vector-bench) and stripped of
// anything specific to that project's art or shaders.
//
// Usage:
//   node osctopus-reference-hub.js [osc-port] [http-port]
//   default: OSC on UDP 9000, HTTP+WebSocket on 8765
//
// Zero npm dependencies — Node.js built-ins only.
// ─────────────────────────────────────────────────────────────────────────────

const dgram = require('dgram');
const http = require('http');
const { WebSocketServer } = require('ws');

const OSC_PORT = parseInt(process.argv[2]) || 9000;
const HTTP_PORT = parseInt(process.argv[3]) || 8765;
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

// ── Signal Store ─────────────────────────────────────────────────────────────
//
// All signals land here, regardless of transport (OSC, HTTP, WebSocket).
// Keyed by address string. The hub doesn't interpret values — it just routes.
//
// Design note: this is intentionally a flat key-value store. For multi-performer
// use, namespace the keys: "tom/trumpet-amp", "evan/synth-bass". The hub
// doesn't enforce namespacing — that's a convention.

const signals = {};        // { "tom/trumpet-amp": 0.73, "evan/lfo": 0.5, ... }
const wsClients = new Set();
let msgCount = 0;

// ── OSC Parser ───────────────────────────────────────────────────────────────
//
// Parses standard OSC 1.0 messages and bundles (RFC-style, big-endian).
// Supports float (f), int (i), and string (s) argument types.
// This is the minimum viable OSC parser — it handles everything that
// VCV Rack's cvOSCcv, Max/MSP, Pure Data, and SuperCollider send.

function parseOSCString(buf, offset) {
  const end = buf.indexOf(0, offset);
  if (end === -1) return [null, offset];
  const str = buf.toString('ascii', offset, end);
  const padded = Math.ceil((end + 1) / 4) * 4;  // OSC strings are 4-byte aligned
  return [str, padded];
}

function parseOSCMessage(buf, offset, limit) {
  const [address, afterAddr] = parseOSCString(buf, offset);
  if (!address) return null;
  const [typeTag, afterTag] = parseOSCString(buf, afterAddr);
  if (!typeTag || typeTag[0] !== ',') return null;

  const args = [];
  let pos = afterTag;
  for (let i = 1; i < typeTag.length && pos < limit; i++) {
    switch (typeTag[i]) {
      case 'f': args.push(buf.readFloatBE(pos)); pos += 4; break;
      case 'i': args.push(buf.readInt32BE(pos)); pos += 4; break;
      case 's': { const [s, np] = parseOSCString(buf, pos); args.push(s); pos = np; break; }
    }
  }
  return { address, args };
}

function parseOSCBundle(buf, offset) {
  let pos = offset + 16;  // skip "#bundle\0" (8 bytes) + timetag (8 bytes)
  const messages = [];
  while (pos < buf.length) {
    if (pos + 4 > buf.length) break;
    const size = buf.readInt32BE(pos);
    pos += 4;
    if (pos + size > buf.length) break;
    if (buf.toString('ascii', pos, pos + 7) === '#bundle') {
      messages.push(...parseOSCBundle(buf, pos));
    } else {
      const msg = parseOSCMessage(buf, pos, pos + size);
      if (msg) messages.push(msg);
    }
    pos += size;
  }
  return messages;
}

function parseOSC(buf) {
  if (buf.length >= 8 && buf.toString('ascii', 0, 7) === '#bundle') {
    return parseOSCBundle(buf, 0);
  }
  const msg = parseOSCMessage(buf, 0, buf.length);
  return msg ? [msg] : [];
}

function broadcast(data) {
  const payload = JSON.stringify(data);
  for (const client of wsClients) {
    try {
      if (client.readyState === 1) {
        if (!client._firstOutboundLogged) {
          client._firstOutboundLogged = true;
          console.log('WS first outbound payload', payload);
        }
        client.send(payload);
      }
    } catch(e) { /* closed */ }
  }
}

// ── Status Page ──────────────────────────────────────────────────────────────
//
// A self-contained HTML page that shows all active signals in real time.
// This is the universal debugging tool: if your signal shows up here,
// you're connected. Open it at http://[hub-ip]:8765/

const STATUS_PAGE = `<!DOCTYPE html>
<html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hub — Signals</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { background: #111; color: #ccc; font-family: monospace; padding: 20px; }
  h1 { color: #6cf; font-size: 18px; margin-bottom: 12px; }
  .info { color: #555; font-size: 11px; margin-bottom: 16px; }
  .signal { display: flex; align-items: center; margin: 6px 0; gap: 10px; }
  .name { color: #6cf; width: 200px; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
  .bar-bg { flex: 1; height: 16px; background: #222; border-radius: 3px; overflow: hidden; }
  .bar-fill { height: 100%; background: #4a4; border-radius: 3px; transition: width 100ms; }
  .val { width: 80px; text-align: right; font-size: 12px; color: #6f6; }
  #conn { font-size: 11px; padding: 3px 8px; border-radius: 3px; display: inline-block; margin-bottom: 12px; }
  #conn.ok { background: #1a2e1a; color: #6f6; }
  #conn.fail { background: #2e1a1a; color: #f66; }
  .empty { color: #555; font-style: italic; margin-top: 20px; }
  .send-section { margin-top: 24px; border-top: 1px solid #333; padding-top: 16px; }
  .send-section h2 { font-size: 14px; color: #888; margin-bottom: 8px; }
  .send-row { display: flex; gap: 8px; margin-bottom: 8px; }
  .send-row input { background: #222; color: #ccc; border: 1px solid #555; padding: 4px 8px;
    border-radius: 3px; font-family: monospace; font-size: 12px; }
  .send-row input[name=name] { width: 180px; }
  .send-row input[name=value] { width: 100px; }
  .send-row button { background: #335; color: #aaf; border: 1px solid #557; padding: 4px 12px;
    border-radius: 3px; font-family: monospace; cursor: pointer; }
</style>
</head><body>
<h1>Signal Hub</h1>
<div id="conn" class="fail">connecting...</div>
<div class="info">Signals from all sources appear here in real time.</div>
<div id="signals"><div class="empty">No signals yet. Send some OSC, MIDI, or use the form below.</div></div>

<div class="send-section">
  <h2>Manual signal (for testing)</h2>
  <div class="send-row">
    <input name="name" placeholder="signal name" value="test/my-signal">
    <input name="value" type="number" placeholder="value" value="0.5" step="0.01">
    <button onclick="sendManual()">Send</button>
  </div>
  <div class="send-row">
    <input name="slider-name" placeholder="signal name" value="test/slider">
    <input name="slider" type="range" min="0" max="1" step="0.01" value="0.5"
           oninput="sendSlider(this.value)" style="flex:1">
  </div>
</div>

<script>
let ws, signals = {};
const WS_URL = 'ws://' + location.host;

function stamp(msg) {
  console.log(new Date().toISOString(), msg);
}

function connect() {
  stamp('connect()');
  ws = new WebSocket(WS_URL);
  ws.onopen = () => {
    stamp('WS open');
    document.getElementById('conn').className = 'ok';
    document.getElementById('conn').textContent = 'connected to ' + location.host;
  };
  ws.onerror = (e) => {
    stamp('WS error ' + (e && e.type ? e.type : 'unknown'));
  };
  ws.onclose = (e) => {
    stamp('WS close code=' + e.code + ' reason=' + e.reason + ' wasClean=' + e.wasClean);
    document.getElementById('conn').className = 'fail';
    document.getElementById('conn').textContent = 'disconnected — retrying...';
    setTimeout(connect, 1000);
  };
  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      if (msg.type === 'signals') {
        signals = msg.signals;
        render();
      }
    } catch(e) {}
  };
}

function render() {
  const el = document.getElementById('signals');
  const keys = Object.keys(signals).sort();
  if (keys.length === 0) {
    el.innerHTML = '<div class="empty">No signals yet.</div>';
    return;
  }
  el.innerHTML = keys.map(k => {
    const v = signals[k];
    const pct = Math.min(100, Math.max(0, Math.abs(v) * 100));
    return '<div class="signal">' +
      '<span class="name">' + k + '</span>' +
      '<div class="bar-bg"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
      '<span class="val">' + (typeof v === 'number' ? v.toFixed(3) : v) + '</span>' +
      '</div>';
  }).join('');
}

function sendManual() {
  const name = document.querySelector('input[name=name]').value;
  const value = parseFloat(document.querySelector('input[name=value]').value);
  if (ws && ws.readyState === 1 && name) {
    ws.send(JSON.stringify({ type: 'signal', name, value }));
  }
}

function sendSlider(val) {
  const name = document.querySelector('input[name=slider-name]').value;
  if (ws && ws.readyState === 1 && name) {
    ws.send(JSON.stringify({ type: 'signal', name, value: parseFloat(val) }));
  }
}

connect();
</script>
</body></html>`;

// ── HTTP Server ──────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  console.log('HTTP request', req.method, req.url, req.headers.upgrade || '')

  // CORS — allow any origin (needed for browser-based bridges)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  // ── POST /send — HTTP signal relay ────────────────────────────────────
  // Accepts JSON: { name: "my-signal", value: 0.73 }
  //           or: [{ name: "a", value: 0.1 }, { name: "b", value: 0.2 }]
  //           or: [{ address: "/ch/1", args: [0.73] }]  (OSC-style, for compat)
  if (req.method === 'POST' && req.url === '/send') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const batch = Array.isArray(data) ? data : [data];
        for (const m of batch) {
          if (m.name && typeof m.value === 'number') {
            signals[m.name] = m.value;
          } else if (m.address && m.args && typeof m.args[0] === 'number') {
            signals[m.address] = m.args[0];  // OSC-style compat
          }
        }
        broadcast({ type: 'signals', signals, t: Date.now() / 1000 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      } catch(e) {
        res.writeHead(400); res.end('{"error":"invalid JSON"}');
      }
    });
    return;
  }

  // ── GET /signals — JSON snapshot of all signals ────────────────────────
  // For polling clients or discovery
  if (req.url === '/signals') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ signals, clients: wsClients.size, oscMessages: msgCount }));
    return;
  }

  // ── GET / — status page ───────────────────────────────────────────────
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(STATUS_PAGE);
    return;
  }

  res.writeHead(404); res.end('Not found');
});

// WebSocket upgrade
server.on('upgrade', (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (ws) => {
    wsClients.add(ws);
    ws.on('close', () => {
      wsClients.delete(ws);
    });
    ws.on('error', (err) => {
      wsClients.delete(ws);
    });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'signal' && msg.name && typeof msg.value === 'number') {
          signals[msg.name] = msg.value;
          broadcast({ type: 'signals', signals, t: Date.now() / 1000 });
        }
      } catch(e) { /* ignore malformed */ }
    });
    ws.send(JSON.stringify({ type: 'signals', signals, t: Date.now() / 1000 }));
  });
});

// ── UDP OSC listener ─────────────────────────────────────────────────────────

const udp = dgram.createSocket('udp4');

udp.on('message', (buf, rinfo) => {
  console.log('UDP packet from', rinfo.address + ':' + rinfo.port, 'len=', buf.length);
  const messages = parseOSC(buf);
  let changed = false;
  for (const msg of messages) {
    if (msg.args.length > 0 && typeof msg.args[0] === 'number') {
      signals[msg.address] = msg.args[0];
      changed = true;
    }
    msgCount++;
  }
  if (changed) {
    broadcast({ type: 'signals', signals, t: Date.now() / 1000 });
  }
  console.log('OSC messages', messages);
});

udp.on('error', (err) => console.error('UDP error:', err.message));

// ── Start ────────────────────────────────────────────────────────────────────

udp.bind(OSC_PORT, () => {
  console.log(`  OSC listening on UDP port ${OSC_PORT}`);
});

server.listen(HTTP_PORT, '0.0.0.0', () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════╗');
  console.log('  ║         Signal Hub Running            ║');
  console.log('  ╚══════════════════════════════════════╝');
  console.log('');
  console.log(`  Status page:  http://localhost:${HTTP_PORT}/`);
  console.log(`  OSC input:    UDP port ${OSC_PORT}`);
  console.log(`  HTTP input:   POST http://localhost:${HTTP_PORT}/send`);
  console.log(`  WebSocket:    ws://localhost:${HTTP_PORT}/`);
  console.log(`  Signal list:  http://localhost:${HTTP_PORT}/signals`);
  console.log('');
  console.log('  Waiting for signals...');
  console.log('');
});
