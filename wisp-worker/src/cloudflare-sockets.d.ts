declare module "cloudflare:sockets" {
	export function connect(addr: { hostname: string; port: number } | string, opts?: unknown): {
		readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; opened: Promise<unknown>; close(): Promise<void>;
	};
}
