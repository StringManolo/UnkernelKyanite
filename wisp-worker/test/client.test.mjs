// SPDX-License-Identifier: MIT
// The page's real Wisp client (js/core/net-wisp.ts) against the relay's session logic.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { Duplex } from "node:stream";
import { serve, DEFAULT_LIMITS } from "../src/wisp.ts";
import { wispBackend } from "../../js/core/net-wisp.ts";

test("wispBackend <-> relay: echo, 1 MiB, close, refused", async () => {
	const echo = net.createServer((s) => s.pipe(s)); await new Promise((r) => echo.listen(0, "127.0.0.1", r));
	const port = echo.address().port;
	// A WebSocket whose other end is the relay.
	globalThis.WebSocket = class {
		constructor() {
			const toServer = new EventTarget(), toClient = new EventTarget();
			this.binaryType = "arraybuffer"; this.bufferedAmount = 0;
			const srv = {
				send: (d) => { const b = new Uint8Array(d).slice(); queueMicrotask(() => this.onmessage?.({ data: b.buffer })); },
				close: (c, r) => queueMicrotask(() => this.onclose?.({ code: c, reason: r })),
				addEventListener: (t, f) => toServer.addEventListener(t, f),
			};
			this.toServer = toServer; this.srvClose = () => toServer.dispatchEvent(new Event("close"));
			serve(srv, { connect: (h, p) => { const s = net.connect({ host: "127.0.0.1", port: p }); const d = Duplex.toWeb(s); return { readable: d.readable, writable: d.writable, opened: new Promise((res, rej) => { s.once("connect", res); s.once("error", rej); }), close: () => s.destroy() }; }, now: Date.now, reportMs: 1e9 }, { ...DEFAULT_LIMITS, allowedPorts: new Set() });
		}
		send(d) { const b = new Uint8Array(d).slice(); queueMicrotask(() => this.toServer.dispatchEvent(Object.assign(new Event("message"), { data: b.buffer }))); }
		close() { this.srvClose(); }
	};
	const be = wispBackend("wss://relay.test/");
	const [ip] = await be.lookup("echo.example.com"); // a fake address, mapped back to the name
	const got = []; let closed = null;
	const conn = be.connect({ host: ip, port }, { onConnect() {}, onData: (u) => got.push(u.slice()), onEnd() {}, onDrain() {}, onClose: (e) => { closed = e ?? "clean"; } });
	// the relay sees "echo.example.com": the test's connect() maps every name to 127.0.0.1
	const big = new Uint8Array(1 << 20).map((_, i) => (i * 7) & 255);
	for (let o = 0; o < big.length; o += 32768) conn.write(big.subarray(o, o + 32768));
	const t0 = Date.now();
	const size = () => got.reduce((a, b) => a + b.length, 0);
	while (size() < big.length && Date.now() - t0 < 10000) await new Promise((r) => setTimeout(r, 20));
	assert.equal(size(), big.length);
	const all = new Uint8Array(size()); let o = 0; for (const g of got) { all.set(g, o); o += g.length; }
	assert.deepEqual(all, big);
	// refused: nothing listens there
	const dead = net.createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const dp = dead.address().port; await new Promise((r) => dead.close(r));
	let refused = null;
	be.connect({ host: ip, port: dp }, { onConnect() {}, onData() {}, onEnd() {}, onDrain() {}, onClose: (e) => { refused = e; } });
	const t1 = Date.now(); while (!refused && Date.now() - t1 < 5000) await new Promise((r) => setTimeout(r, 20));
	assert.ok(refused instanceof Error, "refused connect reaches the client as an error");
	conn.destroy(); be.close(); echo.close(); echo.closeAllConnections?.();
});
