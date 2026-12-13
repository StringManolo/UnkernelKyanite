// SPDX-License-Identifier: MIT
// Copyright (C) 2026 StringManolo
// Kyanite Wisp relay for Cloudflare Workers (free plan): the browser's
// WebSocket in, TCP out (connect() of cloudflare:sockets).
//   - only the Origins of ALLOWED_ORIGINS get the WebSocket (403 otherwise);
//   - per session: streams, ports, bytes and time caps (wisp.ts Limits);
//   - per IP and day (the Quota Durable Object): sessions and bytes.
// A browser that is refused (403, 429) sees "wisp server unavailable".
import { connect } from "cloudflare:sockets";
import { DEFAULT_LIMITS, serve, type Limits, type Sock } from "./wisp.ts";

interface Env {
	QUOTA?: { idFromName(n: string): unknown; get(id: unknown): { fetch(u: string): Promise<Response> } };
	ALLOWED_ORIGINS: string;
	ALLOWED_PORTS?: string;
	MAX_STREAMS?: string;
	MAX_SESSION_MB?: string;
	MAX_SESSION_SECONDS?: string;
	IP_DAILY_MB?: string;
	IP_DAILY_SESSIONS?: string;
}
declare const WebSocketPair: new () => { 0: any; 1: any };

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const MB = 1024 * 1024;

function limits(env: Env): Limits {
	const ports = env.ALLOWED_PORTS === undefined ? DEFAULT_LIMITS.allowedPorts : new Set(env.ALLOWED_PORTS.split(",").map((p) => Number(p.trim())).filter(Boolean));
	return {
		...DEFAULT_LIMITS,
		allowedPorts: ports,
		maxStreams: num(env.MAX_STREAMS, DEFAULT_LIMITS.maxStreams),
		maxSessionBytes: num(env.MAX_SESSION_MB, 512) * MB,
		maxSessionSeconds: num(env.MAX_SESSION_SECONDS, 3600),
	};
}

/** The client's quota key: its IP (an IPv6 one by its /64). */
function ipKey(req: Request): string {
	const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
	return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
}

export default {
	async fetch(req: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
		if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return new Response("Kyanite Wisp relay (demo). WebSocket only.\n", { status: 200, headers: { "content-type": "text/plain" } });
		}
		const origin = req.headers.get("Origin") ?? "";
		const allowed = env.ALLOWED_ORIGINS.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
		if (!allowed.includes(origin)) return new Response("forbidden origin", { status: 403 });

		const dailyCap = num(env.IP_DAILY_MB, 300) * MB;
		const q = env.QUOTA ? env.QUOTA.get(env.QUOTA.idFromName(ipKey(req))) : null;
		const qs = `cap=${dailyCap}&sessions=${num(env.IP_DAILY_SESSIONS, 60)}`;
		if (q) {
			const r = (await (await q.fetch(`https://quota/open?${qs}`)).json()) as { ok: boolean };
			if (!r.ok) return new Response("daily demo limit reached", { status: 429, headers: { "retry-after": "86400" } });
		}

		const pair = new WebSocketPair();
		const [client, server] = [pair[0], pair[1]];
		server.accept();
		const done = serve(server, {
			connect: (hostname, port) => connect({ hostname, port }) as unknown as Sock,
			now: () => Date.now(),
			report: async (bytes) => {
				if (!q) return true;
				const r = (await (await q.fetch(`https://quota/use?bytes=${bytes}&${qs}`)).json()) as { ok: boolean };
				return r.ok;
			},
		}, limits(env));
		ctx.waitUntil(done);
		return new Response(null, { status: 101, webSocket: client } as ResponseInit);
	},
};

/** Per-IP daily counters (one object per client key; SQLite-backed, free plan). */
export class Quota {
	ctx: any;
	constructor(ctx: any) { this.ctx = ctx; }
	async fetch(req: Request): Promise<Response> {
		const u = new URL(req.url);
		const cap = Number(u.searchParams.get("cap")), maxSessions = Number(u.searchParams.get("sessions"));
		const day = new Date().toISOString().slice(0, 10);
		let s = (await this.ctx.storage.get("s")) as { day: string; bytes: number; sessions: number } | undefined;
		if (!s || s.day !== day) s = { day, bytes: 0, sessions: 0 };
		let ok = true;
		if (u.pathname === "/open") {
			ok = s.bytes < cap && s.sessions < maxSessions;
			if (ok) s.sessions++;
		} else if (u.pathname === "/use") {
			s.bytes += Number(u.searchParams.get("bytes")) || 0;
			ok = s.bytes < cap;
		}
		await this.ctx.storage.put("s", s);
		await this.ctx.storage.setAlarm(Date.now() + 36 * 3600 * 1000); // forget idle clients
		return Response.json({ ok, bytes: s.bytes, sessions: s.sessions });
	}
	async alarm() { await this.ctx.storage.deleteAll(); }
}
