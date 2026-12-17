[English](README.md) | Español

# Kyanite Wisp relay (Cloudflare Workers, free plan)

Da internet al Kyanite del navegador: el navegador abre un WebSocket (protocolo
Wisp v1) y el Worker abre las conexiones TCP.

Es solo TCP (sin UDP). El runtime de Workers no permite conectar a IPs de
Cloudflare, así que las webs que están detrás de Cloudflare fallarán.
Debian/`kpkg` (deb.debian.org) y la mayoría de HTTP/HTTPS normales funcionan.

## Límites que ya trae

- Solo páginas de `ALLOWED_ORIGINS` (si no, 403).
- Puertos `80,443,8080,8443` (`ALLOWED_PORTS`); nada de IPs privadas/loopback.
- Por pestaña: 48 streams, 512 MB, 1 h (`MAX_STREAMS`, `MAX_SESSION_MB`, `MAX_SESSION_SECONDS`).
- Por IP y día UTC: 300 MB y 60 sesiones (`IP_DAILY_MB`, `IP_DAILY_SESSIONS`), con un Durable Object.
- Al pasarse: el WebSocket se cierra y la página avisa de que es una DEMO.

## Poner en marcha

1. Cuenta gratis en https://dash.cloudflare.com (sin tarjeta).
2. `cd wisp-worker && npm install && npx wrangler login`
3. Edita `wrangler.toml`: `ALLOWED_ORIGINS` = el origen exacto de tu página
   (`https://unkernel-kyanite.netlify.app`; varios separados por comas).
4. `npx wrangler deploy` → imprime `https://kyanite-wisp.<tu-subdominio>.workers.dev`.
5. Prueba: `node test/smoke.mjs wss://kyanite-wisp.<tu-subdominio>.workers.dev/ https://unkernel-kyanite.netlify.app`
   (debe imprimir `PASS: HTTP/1.1 200 OK`).
6. GitHub → Settings → Secrets and variables → Actions → **Variables** →
   `KW_WISP` = `wss://kyanite-wisp.<tu-subdominio>.workers.dev/` y relanza *Deploy web*.
   Todos los usuarios tendrán internet por defecto (`?wisp=0` lo apaga, `?wisp=URL` usa otro).

Logs en vivo: `npx wrangler tail`. Tests locales: `npm test`.
