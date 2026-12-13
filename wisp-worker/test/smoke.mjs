// SPDX-License-Identifier: MIT
// Smoke test of a deployed relay: node test/smoke.mjs wss://kyanite-wisp.X.workers.dev/ https://your-page.netlify.app [host] [port]
// Opens one Wisp stream to host:port (default deb.debian.org:80), sends a HEAD request, prints the status line.
const [url, origin, host = "deb.debian.org", port = "80"] = process.argv.slice(2);
if (!url || !origin) { console.error("usage: node test/smoke.mjs <wss-url> <page-origin> [host] [port]"); process.exit(2); }
// Preflight with a plain HTTPS upgrade request, to see the status the WebSocket API hides (403: origin, 429: quota, 1101/5xx: the Worker failed).
import https from "node:https";
const status = await new Promise((resolve) => {
	const u = new URL(url.replace(/^ws/, "http"));
	const r = https.request({ host: u.host, path: u.pathname, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", Origin: origin } });
	r.on("upgrade", (res, sock) => { sock.destroy(); resolve(`${res.statusCode} (upgrade accepted)`); });
	r.on("response", (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => resolve(`${res.statusCode} ${b.slice(0, 200).trim()}`)); });
	r.on("error", (e) => resolve(`error ${e.message}`));
	r.end();
});
console.log("preflight:", status);
if (!status.startsWith("101")) process.exit(1);
const ws = new WebSocket(url, { headers: { Origin: origin } });
ws.binaryType = "arraybuffer";
const pk = (t, id, payload) => { const b = new Uint8Array(5 + payload.length); b[0] = t; new DataView(b.buffer).setUint32(1, id, true); b.set(payload, 5); return b; };
const timer = setTimeout(() => { console.error("FAIL: timeout"); process.exit(1); }, 15000);
let text = "";
ws.onerror = (e) => { console.error("FAIL: websocket error", e.message ?? ""); process.exit(1); };
ws.onclose = (e) => { console.log(`websocket closed: ${e.code} ${e.reason}`); };
ws.onmessage = (e) => {
	const m = new Uint8Array(e.data), id = new DataView(m.buffer).getUint32(1, true);
	if (m[0] === 3 && id === 0) {
		console.log("handshake ok, buffer", new DataView(m.buffer).getUint32(5, true));
		const h = new TextEncoder().encode(host), c = new Uint8Array(3 + h.length);
		c[0] = 1; new DataView(c.buffer).setUint16(1, Number(port), true); c.set(h, 3);
		ws.send(pk(1, 1, c));
		ws.send(pk(2, 1, new TextEncoder().encode(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)));
	} else if (m[0] === 2) {
		text += new TextDecoder().decode(m.subarray(5));
		if (text.includes("\r\n")) { console.log("PASS:", text.split("\r\n")[0]); clearTimeout(timer); ws.close(); }
	} else if (m[0] === 4) {
		console.error(`FAIL: stream closed, reason 0x${m[5].toString(16)}`); process.exit(1);
	}
};
