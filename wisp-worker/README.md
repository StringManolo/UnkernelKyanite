English | [Español](README.es.md)

# Kyanite Wisp relay (Cloudflare Workers, free plan)

Gives the Kyanite running in the browser access to the internet: the browser opens a WebSocket
(Wisp v1 protocol) and the Worker opens the TCP connections.

It is TCP only (no UDP). The Workers runtime cannot connect to Cloudflare IP addresses, so sites
behind Cloudflare fail. Debian/`kpkg` (deb.debian.org) and most ordinary HTTP/HTTPS sites work.

## Built-in limits

- Only pages listed in `ALLOWED_ORIGINS` (others get 403).
- Ports `80,443,8080,8443` (`ALLOWED_PORTS`); no private or loopback addresses.
- Per tab: 48 streams, 512 MB, 1 h (`MAX_STREAMS`, `MAX_SESSION_MB`, `MAX_SESSION_SECONDS`).
- Per IP and UTC day: 300 MB and 60 sessions (`IP_DAILY_MB`, `IP_DAILY_SESSIONS`), tracked with a Durable Object.
- Over a limit, the WebSocket is closed and the page says that it is a DEMO.

## Set it up

1. Create a free account at https://dash.cloudflare.com (no card needed).
2. `cd wisp-worker && npm install && npx wrangler login`
3. Edit `wrangler.toml`: set `ALLOWED_ORIGINS` to the exact origin of your page
   (`https://unkernel-kyanite.netlify.app`; separate several with commas).
4. `npx wrangler deploy` prints `https://kyanite-wisp.<your-subdomain>.workers.dev`.
5. Test it: `node test/smoke.mjs wss://kyanite-wisp.<your-subdomain>.workers.dev/ https://unkernel-kyanite.netlify.app`
   (it should print `PASS: HTTP/1.1 200 OK`).
6. In GitHub, go to Settings → Secrets and variables → Actions → **Variables**, set
   `KW_WISP` = `wss://kyanite-wisp.<your-subdomain>.workers.dev/` and run the deploy workflow again.
   Every visitor then has internet by default (`?wisp=0` turns it off, `?wisp=URL` uses another relay).

Live logs: `npx wrangler tail`. Local tests: `npm test`.
