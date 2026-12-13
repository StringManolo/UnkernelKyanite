// SPDX-License-Identifier: MIT
// Copyright (C) 2026 StringManolo
// A Wisp v1 relay (https://github.com/MercuryWorkshop/wisp-protocol), TCP only,
// for Cloudflare Workers (TCP through connect() of "cloudflare:sockets") and
// anything else that has the same socket shape (the tests use node:net).
//
// Packets: [type u8][stream id u32 LE][payload]
//   0x01 CONNECT  type u8 (1 TCP, 2 UDP), port u16 LE, hostname    client -> server
//   0x02 DATA     bytes                                           both
//   0x03 CONTINUE buffer remaining u32 LE (packets)               server -> client
//   0x04 CLOSE    reason u8                                       both
// The server opens with CONTINUE on stream 0.

export interface Sock {
	readable: ReadableStream<Uint8Array>;
	writable: WritableStream<Uint8Array>;
	opened: Promise<unknown>;
	close(): Promise<void> | void;
}
export interface WsLike {
	send(data: ArrayBuffer | Uint8Array): void;
	close(code?: number, reason?: string): void;
	addEventListener(type: "message", fn: (e: { data: unknown }) => void): void;
	addEventListener(type: "close" | "error", fn: () => void): void;
}
export interface Limits {
	/** Concurrent TCP streams in one WebSocket. */
	maxStreams: number;
	/** Ports that may be connected to (empty: any, except `deniedPorts`). */
	allowedPorts: ReadonlySet<number>;
	/** Bytes relayed (both directions) in one WebSocket before it is closed (demo limit). */
	maxSessionBytes: number;
	/** Seconds one WebSocket may last. */
	maxSessionSeconds: number;
	/** Packets the client may have in flight per stream. */
	buffer: number;
	connectTimeoutMs: number;
}
export interface Deps {
	connect(host: string, port: number): Sock;
	now(): number;
	/** Called with the bytes relayed since the last call (every `reportMs`) and at the end; return false to end the session (quota used up). */
	report?(bytes: number): Promise<boolean> | boolean;
	reportMs?: number;
	log?(msg: string): void;
}

export const DEFAULT_LIMITS: Limits = {
	maxStreams: 48,
	allowedPorts: new Set([80, 443, 8080, 8443]),
	maxSessionBytes: 512 * 1024 * 1024,
	maxSessionSeconds: 3600,
	buffer: 128,
	connectTimeoutMs: 10_000,
};

/** Close reasons of the Wisp spec. */
export const R = { UNSPECIFIED: 0x01, VOLUNTARY: 0x02, NETWORK: 0x03, INVALID: 0x41, UNREACHABLE: 0x42, TIMEOUT: 0x43, REFUSED: 0x44, BLOCKED: 0x48, THROTTLED: 0x49 };

const dec = new TextDecoder();

function packet(type: number, id: number, payload?: Uint8Array): Uint8Array {
	const b = new Uint8Array(5 + (payload?.length ?? 0));
	b[0] = type;
	new DataView(b.buffer).setUint32(1, id, true);
	if (payload) b.set(payload, 5);
	return b;
}
const cont = (id: number, n: number) => { const p = new Uint8Array(4); new DataView(p.buffer).setUint32(0, n, true); return packet(0x03, id, p); };

/** Addresses a relay must never reach, as literals (the runtime also refuses them): private, loopback, link-local, CGNAT, multicast. */
export function blockedHost(h: string): boolean {
	const host = h.toLowerCase().replace(/^\[|\]$/g, "");
	if (!host || host.length > 253) return true;
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (m) {
		const [a, b] = [Number(m[1]), Number(m[2])];
		return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || (a === 192 && b === 0);
	}
	if (host.includes(":")) return host === "::" || host === "::1" || /^(fc|fd|fe[89ab]|ff)/.test(host) || host.startsWith("::ffff:");
	return !/^[a-z0-9._-]+$/.test(host);
}

/** Serve one WebSocket as a Wisp session. Resolves with the bytes relayed when it ends. */
export function serve(ws: WsLike, deps: Deps, lim: Limits = DEFAULT_LIMITS): Promise<number> {
	const log = deps.log ?? (() => {});
	const started = deps.now();
	interface St { sock: Sock; writer: WritableStreamDefaultWriter<Uint8Array>; pending: number; sinceCont: number; closed: boolean }
	const streams = new Map<number, St>();
	let total = 0, reported = 0, over = false, ended = false;
	let finish!: (n: number) => void;
	const done = new Promise<number>((r) => (finish = r));

	const send = (p: Uint8Array) => { if (!ended) { try { ws.send(p); } catch { /* closed */ } } };
	const closeStream = (id: number, st: St, reason: number | null) => {
		if (st.closed) return;
		st.closed = true;
		streams.delete(id);
		if (reason !== null) send(packet(0x04, id, Uint8Array.of(reason)));
		try { void Promise.resolve(st.sock.close()).catch(() => {}); } catch { /* already closed */ }
	};
	const end = (code: number, why: string) => {
		if (ended) return;
		for (const [id, st] of [...streams]) closeStream(id, st, R.THROTTLED);
		ended = true;
		clearInterval(tick);
		try { ws.close(code, why); } catch { /* closed */ }
		void flush().finally(() => finish(total));
	};
	const flush = async () => {
		const n = total - reported;
		reported = total;
		if (n > 0 && deps.report) await deps.report(n);
	};
	const account = (n: number) => {
		total += n;
		if (total >= lim.maxSessionBytes && !over) { over = true; end(4000, "demo-limit"); }
	};

	const tick = setInterval(async () => {
		if (ended) return;
		if ((deps.now() - started) / 1000 >= lim.maxSessionSeconds) return end(4000, "demo-limit");
		const n = total - reported;
		reported = total;
		if (deps.report && !(await deps.report(n))) end(4000, "demo-limit");
	}, deps.reportMs ?? 30_000);

	async function pump(id: number, st: St) {
		const reader = st.sock.readable.getReader();
		try {
			for (;;) {
				const { value, done: d } = await reader.read();
				if (d || st.closed) break;
				for (let o = 0; o < value.length; o += 65536) {
					const part = value.subarray(o, o + 65536);
					const p = new Uint8Array(5 + part.length);
					p[0] = 0x02;
					new DataView(p.buffer).setUint32(1, id, true);
					p.set(part, 5);
					send(p);
					account(part.length);
				}
			}
			closeStream(id, st, R.VOLUNTARY);
		} catch { closeStream(id, st, R.NETWORK); }
		finally { try { reader.releaseLock(); } catch { /* released */ } }
	}

	function onConnect(id: number, payload: Uint8Array) {
		if (streams.has(id) || payload.length < 4) return send(packet(0x04, id, Uint8Array.of(R.INVALID)));
		const kind = payload[0]!, port = new DataView(payload.buffer, payload.byteOffset).getUint16(1, true);
		const host = dec.decode(payload.subarray(3));
		if (kind !== 1) return send(packet(0x04, id, Uint8Array.of(R.INVALID))); // UDP: not carried
		if (streams.size >= lim.maxStreams) return send(packet(0x04, id, Uint8Array.of(R.THROTTLED)));
		if (blockedHost(host) || port === 0 || (lim.allowedPorts.size && !lim.allowedPorts.has(port))) return send(packet(0x04, id, Uint8Array.of(R.BLOCKED)));
		let sock: Sock;
		try { sock = deps.connect(host, port); } catch { return send(packet(0x04, id, Uint8Array.of(R.UNREACHABLE))); }
		const st: St = { sock, writer: sock.writable.getWriter(), pending: 0, sinceCont: 0, closed: false };
		streams.set(id, st);
		const timer = setTimeout(() => closeStream(id, st, R.TIMEOUT), lim.connectTimeoutMs);
		sock.opened.then(() => { clearTimeout(timer); void pump(id, st); }, () => { clearTimeout(timer); closeStream(id, st, R.UNREACHABLE); });
	}

	function onData(id: number, payload: Uint8Array) {
		const st = streams.get(id);
		if (!st || st.closed) return;
		account(payload.length);
		st.pending++;
		st.writer.write(payload.slice()).then(() => {
			st.pending--; st.sinceCont++;
			if (st.closed) return;
			if (st.pending === 0 || st.sinceCont >= lim.buffer / 4) { st.sinceCont = 0; send(cont(id, lim.buffer - st.pending)); }
		}, () => closeStream(id, st, R.NETWORK));
	}

	send(cont(0, lim.buffer));
	ws.addEventListener("message", (e) => {
		if (ended) return;
		const d = e.data;
		if (typeof d === "string") return;
		const m = d instanceof Uint8Array ? d : new Uint8Array(d as ArrayBuffer);
		if (m.length < 5) return;
		const id = new DataView(m.buffer, m.byteOffset, m.byteLength).getUint32(1, true);
		const payload = m.subarray(5);
		switch (m[0]) {
		case 0x01: return onConnect(id, payload);
		case 0x02: return onData(id, payload);
		case 0x04: { const st = streams.get(id); if (st) closeStream(id, st, null); return; }
		}
	});
	const gone = () => { if (ended) return; ended = true; clearInterval(tick); for (const [id, st] of [...streams]) closeStream(id, st, null); void flush().finally(() => finish(total)); };
	ws.addEventListener("close", gone);
	ws.addEventListener("error", gone);
	log("session start");
	return done;
}
