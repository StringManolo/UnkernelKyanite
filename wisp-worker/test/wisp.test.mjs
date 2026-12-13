// SPDX-License-Identifier: MIT
// The relay's session logic against real TCP servers (node:net) and a
// loopback pair of WebSocket-likes. Run: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { Duplex } from "node:stream";
import { serve, DEFAULT_LIMITS, blockedHost } from "../src/wisp.ts";

class Side extends EventTarget {
	peer; closed = null;
	send(d) { const m = d instanceof Uint8Array ? d.slice() : new Uint8Array(d); queueMicrotask(() => this.peer.dispatchEvent(Object.assign(new Event("message"), { data: m.buffer.slice(m.byteOffset, m.byteOffset + m.byteLength) }))); }
	close(code, reason) { if (this.closed) return; this.closed = { code, reason }; queueMicrotask(() => { this.peer.closed ??= { code, reason }; this.peer.dispatchEvent(new Event("close")); }); }
}
const pair = () => { const a = new Side(), b = new Side(); a.peer = b; b.peer = a; return [a, b]; };
const pk = (t, id, payload = []) => { const b = new Uint8Array(5 + payload.length); b[0] = t; new DataView(b.buffer).setUint32(1, id, true); b.set(payload, 5); return b; };
const connectPk = (id, port, host, kind = 1) => pk(1, id, [kind, port & 255, port >> 8, ...new TextEncoder().encode(host)]);

function nodeConnect(host, port) {
	const s = net.connect({ host, port });
	const d = Duplex.toWeb(s);
	return { readable: d.readable, writable: d.writable, opened: new Promise((res, rej) => { s.once("connect", res); s.once("error", rej); }), close: () => s.destroy() };
}
const inbox = (client) => { const q = []; const w = []; client.addEventListener("message", (e) => { const m = new Uint8Array(e.data); const x = w.shift(); x ? x(m) : q.push(m); }); return () => new Promise((r) => (q.length ? r(q.shift()) : w.push(r))); };
const next = async (nx, pred, n = 50) => { for (let i = 0; i < n; i++) { const m = await Promise.race([nx(), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 3000))]); if (pred(m)) return m; } throw new Error("no match"); };
const idOf = (m) => new DataView(m.buffer, m.byteOffset).getUint32(1, true);

async function setup(over = {}, deps = {}) {
	const echo = net.createServer((s) => s.pipe(s)); await new Promise((r) => echo.listen(0, "127.0.0.1", r));
	const [client, server] = pair();
	const nx = inbox(client);
	const lim = { ...DEFAULT_LIMITS, allowedPorts: new Set(), connectTimeoutMs: 1500, ...over };
	// 127.0.0.1 is blocked by blockedHost, so the tests reach the server through a name.
	const done = serve(server, { connect: (h, p) => nodeConnect(h === "echo.test" ? "127.0.0.1" : h, p), now: () => Date.now(), reportMs: 50, ...deps }, lim);
	return { client, nx, done, port: echo.address().port, stop: () => { echo.close(); echo.closeAllConnections?.(); } };
}

test("blockedHost", () => {
	for (const h of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "localhost", "a.local", "::1", "fd00::1", "198.18.0.5", "bad host", ""]) assert.ok(blockedHost(h), h);
	for (const h of ["example.com", "93.184.216.34", "deb.debian.org", "2606:2800:220:1:248:1893:25c8:1946"]) assert.ok(!blockedHost(h), h);
});

test("handshake, echo, flow control, close", async () => {
	const t = await setup();
	const first = await t.nx();
	assert.equal(first[0], 3); assert.equal(idOf(first), 0); assert.equal(new DataView(first.buffer).getUint32(5, true), 128);
	t.client.send(connectPk(1, t.port, "echo.test"));
	t.client.send(pk(2, 1, new TextEncoder().encode("hello")));
	let data = null, credit = null;
	while (!data || credit === null) {
		const m = await next(t.nx, () => true);
		if (m[0] === 2) data = m;
		if (m[0] === 3 && idOf(m) === 1) credit = new DataView(m.buffer).getUint32(5, true);
	}
	assert.equal(new TextDecoder().decode(data.subarray(5)), "hello");
	assert.equal(credit, 128);
	t.client.send(pk(4, 1, [2]));
	t.client.close(); await t.done; t.stop();
});

test("large payload both ways", async () => {
	const t = await setup(); await t.nx();
	t.client.send(connectPk(7, t.port, "echo.test"));
	const big = new Uint8Array(300_000).map((_, i) => i % 251);
	for (let o = 0; o < big.length; o += 16384) t.client.send(pk(2, 7, big.subarray(o, o + 16384)));
	let got = 0, sum = 0;
	while (got < big.length) { const m = await next(t.nx, (x) => x[0] === 2); got += m.length - 5; for (const b of m.subarray(5)) sum = (sum + b) % 65521; }
	let exp = 0; for (const b of big) exp = (exp + b) % 65521;
	assert.equal(got, big.length); assert.equal(sum, exp);
	t.client.close(); await t.done; t.stop();
});

test("refuses: private host, port not allowed, UDP, refused connect", async () => {
	const t = await setup({ allowedPorts: new Set([80, 443]) }); await t.nx();
	t.client.send(connectPk(1, 80, "127.0.0.1"));
	assert.equal((await next(t.nx, (m) => m[0] === 4))[5], 0x48);
	t.client.send(connectPk(2, 25, "example.com"));
	assert.equal((await next(t.nx, (m) => m[0] === 4 && idOf(m) === 2))[5], 0x48);
	t.client.send(connectPk(3, 80, "example.com", 2));
	assert.equal((await next(t.nx, (m) => m[0] === 4 && idOf(m) === 3))[5], 0x41);
	t.client.close(); await t.done; t.stop();
	const u = await setup(); await u.nx();
	const dead = net.createServer(); await new Promise((r) => dead.listen(0, "127.0.0.1", r)); const p = dead.address().port; await new Promise((r) => dead.close(r));
	u.client.send(connectPk(4, p, "echo.test"));
	assert.equal((await next(u.nx, (m) => m[0] === 4 && idOf(m) === 4))[5], 0x42);
	u.client.close(); await u.done; u.stop();
});

test("max streams", async () => {
	const t = await setup({ maxStreams: 2 }); await t.nx();
	for (const id of [1, 2, 3]) t.client.send(connectPk(id, t.port, "echo.test"));
	const m = await next(t.nx, (x) => x[0] === 4 && idOf(x) === 3);
	assert.equal(m[5], 0x49);
	t.client.close(); await t.done; t.stop();
});

test("session byte cap closes the websocket with demo-limit", async () => {
	const t = await setup({ maxSessionBytes: 1000 }); await t.nx();
	t.client.send(connectPk(1, t.port, "echo.test"));
	t.client.send(pk(2, 1, new Uint8Array(2000)));
	const total = await t.done;
	assert.ok(total >= 1000);
	assert.deepEqual(t.client.closed, { code: 4000, reason: "demo-limit" });
	t.stop();
});

test("quota report returning false ends the session; usage is reported", async () => {
	const seen = [];
	const t = await setup({}, { report: async (n) => { seen.push(n); return seen.reduce((a, b) => a + b, 0) < 100; } }); await t.nx();
	t.client.send(connectPk(1, t.port, "echo.test"));
	t.client.send(pk(2, 1, new Uint8Array(500)));
	await t.done;
	assert.equal(t.client.closed?.reason, "demo-limit");
	assert.ok(seen.reduce((a, b) => a + b, 0) >= 500);
	t.stop();
});
