# Security and launch review

## Implemented controls

- Auth.js Google OIDC with state, PKCE, nonce, exact hosted-domain and verified-email checks; stable Google subject keys.
- Signed/encrypted expiring Auth.js JWT session cookies. Live account/role checks on requests; self-promotion and self-demotion by admins are rejected. No fixture login endpoint exists.
- Protected server pages and API ownership checks. Explicit Origin validation and JSON-only mutations; 32 KiB body checks. Auth.js handles its OAuth/sign-out CSRF flow.
- 256-bit random QR secrets, peppered HMAC at rest, fixed parser grammar and origin restriction, POST-only claims, revocation/rotation, one unique claim per trainer and transactional limits.
- Database rate buckets across web replicas. Authenticated requests: 120/minute; capture attempts: 20/minute; encounter lookups: 30/minute. Buckets are cleaned by the worker. Reverse proxy/WAF request limits are still needed for unauthenticated traffic.
- Legal team checks and capture ownership at save, activation and battle acceptance; immutable database snapshots.
- Two-minute HMAC-signed battle credentials bound to subject, battle, slot, issuer and audience; token travels in the first WebSocket message, never in a URL. Origin restriction, bounded message size, connection cap and per-socket rate limit. New socket must authenticate within five seconds.
- Private Showdown streams; forbidden simulator commands and multiline injection rejected. Browser cannot select winners or issue rewards.
- Unique badge and ledger sources; cancelled battles receive no rewards.
- Mandatory admin audit reasons. Structured server error/capture/battle logs omit raw QR tokens, OAuth tokens, JWTs and email addresses.
- React text rendering, no HTML battle-log injection; no-referrer, nosniff, frame-denial and camera-only permission headers.
- Service worker caches only public icon/offline fallback. No offline success, authentication data or collection caching.

## Operational obligations

Use HTTPS/WSS and independent random secrets. Redact `/catch/*` paths and credentials from reverse proxy, hosting access logs and analytics; the application does not log encounter secrets, but infrastructure must also be configured. Restrict database and backup access. Rotate QR secrets for compromised cards; rotating the global pepper invalidates all cards. Rotating the auth secret signs out everyone. Keep the battle secret consistent only across the trusted web/worker services.

Static QR photography/sharing cannot be prevented by scanning. Do not advertise physical-presence proof. Staff supervision or separately approved proximity verification would be needed for that.

Institutional OAuth and real mobile camera testing are launch gates. Publish organiser contact, consent/privacy information and an approved retention policy. The UI proposes 90 days, but automatic deletion/export workflows are not yet implemented. External log retention and monitoring must be configured by the operator.

## Dependency audit

The locked dependency set was audited with npm. Patched transitive overrides are recorded in package.json for effect, deepmerge-ts, websocket-driver, tar, nodemailer, @tootallnate/once and sockjs's uuid. The overridden email/server packages are not used as application features. Re-run installation, migration/build, simulator and authentication tests on updates; never blindly apply a forced major downgrade suggested by npm audit. Current audit result is recorded in TESTING.md.

## Not a security certification

Automated tests cover selected threat cases; this is not an independent penetration test. Review hosting configuration, institutional identity, infrastructure logs, database privileges, capacity and remaining features before operating a competitive event.
