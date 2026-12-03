# Vercel frontend + Mac backend

This is the requested deployment mode. Vercel serves the website; the organiser's Mac runs PostgreSQL, the authoritative API and Google auth, and the persistent Showdown battle worker. The Mac must stay awake, connected to the internet and plugged in, with its lid open. The hosting launcher uses caffeinate to prevent idle sleep while it runs; it does not override lid-close or power-off behavior.

```text
Phone → Vercel website
          └─ /api/* → HTTPS tunnel → Mac Next.js API → local PostgreSQL
Phone → WSS tunnel → Mac Showdown worker → local PostgreSQL
```

Vercel uses one non-secret environment variable, `MAC_BACKEND_ORIGIN`, pointing at the Mac API's HTTPS tunnel. The Next.js before-files rewrite keeps browser requests on the Vercel origin, including OAuth callback and secure cookies. Protected frontend pages ask the Mac to verify the session and role. They do not need the database URL, Google client secret, session secret, QR pepper or battle secret on Vercel.

## Start hosting

Keep local secrets in `.env` (never commit it). Install Node 24, PostgreSQL, cloudflared and the Vercel CLI. Sign into Vercel and link this checkout to the `pokehunt` project once. Build the local backend without `MAC_BACKEND_ORIGIN` set:

```sh
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm run host:mac -- https://YOUR-PRODUCTION-DOMAIN.vercel.app --sync-vercel
```

The launcher starts two tunnels, the API on `127.0.0.1:3300`, the battle worker on `127.0.0.1:3301`, and caffeinate. It updates Vercel's production `MAC_BACKEND_ORIGIN` and deploys when `--sync-vercel` is provided. Keep that terminal open. Ctrl+C shuts down only the launcher's own processes. Check `.hosting/runtime.json` for current non-secret endpoint URLs. This folder is ignored by Git and deployment upload.

For an existing stable tunnel setup, set `MAC_API_TUNNEL_URL` and `MAC_BATTLE_TUNNEL_URL` to their HTTPS origins before running the launcher; it then uses those endpoints instead of spawning temporary tunnels. Those tunnels must route to ports 3300 and 3301 respectively and stay running independently. The launcher never changes the database's network exposure: PostgreSQL remains local.

## Google callback

Register the exact production callback with the Google OAuth web client:

`https://YOUR-PRODUCTION-DOMAIN.vercel.app/api/auth/callback/google`

The launcher sets both APP_URL and NEXTAUTH_URL to that Vercel origin for the Mac processes, and uses the WSS tunnel for battle connections. Print QR cards only after the canonical Vercel domain is fixed. Temporary backend tunnel changes do not change printed QR URLs.

## Temporary tunnel limits

Cloudflare Quick Tunnels are appropriate for testing this setup. Their URLs change on restart, they have no uptime guarantee, and each is limited to 200 in-flight requests. The launcher can sync a changed API endpoint and redeploy, but existing battles are interrupted when tunnels stop. The previous 300-player localhost benchmark does not establish capacity through Quick Tunnels.

For a real campus event, keep the same Mac architecture but use named Cloudflare tunnels with stable hostnames and verify the actual campus connection. No cloud database or always-on paid battle host is required by this mode; the Mac supplies that availability.

## When the Mac is unavailable

The public Vercel website still loads. Protected pages show an event-server-unavailable message when the Mac cannot be reached; captures and battles cannot proceed offline. Collections remain in the Mac's PostgreSQL database. Restart the hosting command and resync temporary tunnel URLs to reconnect it.

## References

- Vercel external rewrites: https://vercel.com/docs/routing/rewrites
- Cloudflare Quick Tunnel setup and limits: https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/
- Cloudflare WebSocket support: https://developers.cloudflare.com/network/websockets/
