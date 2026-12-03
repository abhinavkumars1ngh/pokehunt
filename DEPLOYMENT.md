# Deployment and recovery

**Current user-selected topology:** Vercel frontend with API, PostgreSQL and battle service on the organiser’s Mac. Follow [MAC_HOSTING.md](MAC_HOSTING.md) for that setup. The cloud-backend instructions below are an alternative, not a requirement for the requested deployment.

## Required inputs

- Google OAuth web-client ID/secret and institution approval where required. Test with an actual verified VIT Workspace account.
- PostgreSQL connection URL, public HTTPS application origin and a public WSS worker endpoint.
- Three independent 32+ character secrets: NEXTAUTH_SECRET, QR_TOKEN_PEPPER and BATTLE_SERVICE_SECRET.
- Organiser contact, event schedule, approved privacy/retention policy and asset permissions if Pokémon artwork is added.

Run `npx tsx --env-file=.env scripts/check-env.ts` before launch. No paid third-party integration is required by the code. Hosting/database costs depend on the provider and measured resource use; no plan is purchased or assumed sufficient here.

## Main application

The Next.js app can run as a Node service or on Vercel. Configure environment variables from `.env.example` in the hosting secret store. `APP_URL` and `NEXTAUTH_URL` must be the same exact canonical HTTPS origin, without a trailing slash. Register `/api/auth/callback/google` on that origin in Google Cloud.

1. `npm ci`
2. `npm run db:migrate` against the intended database using an operator account.
3. `npm run db:seed` (idempotent; no users or encounter secrets created).
4. `npm run build`
5. Deploy/start with `npm start`, then check `/api/health`.
6. Sign in normally as the organiser, run the bootstrap-admin script against that verified account, and configure the event.

Use bounded database connection pooling. Never expose the database, service credentials or QR pepper through a NEXT_PUBLIC variable. The application fails closed for unauthenticated protected actions but its public landing page may render without OAuth configured.

## Stateful worker

Run `npx tsx services/battle.ts` in a long-lived Node 24 service, with environment injected by the host. For local development `npm run battle` reads `.env`. Set `BATTLE_HOST=0.0.0.0` in containers and `BATTLE_PORT` as required. Put TLS termination in front of the worker and forward WebSocket upgrades. Configure the browser-visible URL in `BATTLE_SERVICE_URL` and the identical `APP_URL` origin in both services.

Run exactly one replica. Horizontal worker scaling needs explicit per-battle routing and is not supported by this version. The worker reads trusted snapshots directly from PostgreSQL and commits results itself. No inbound result webhook is required. Health is `/health` on the worker port.

Allow graceful SIGTERM shutdown: ongoing matches are explicitly cancelled, never awarded a guessed winner. After a crash, the replacement worker cancels expired ACTIVE leases after 45 seconds. Existing collections and badges remain safe. Restarted matches are not reconstructed; trainers should issue a new challenge after the cooldown.

## Docker

`compose.yaml` includes Postgres, web and worker. Set POSTGRES_PASSWORD and application secrets in `.env` before use. Container ports bind to localhost; terminate HTTPS/WSS with your own reverse proxy for public use.

```sh
docker compose up -d db
docker compose build
docker compose run --rm web npm run db:migrate
docker compose run --rm web npm run db:seed
docker compose up -d web battle
```

The local Docker daemon was unavailable, so the Docker build/compose path is supplied but unverified. Native Node/PostgreSQL migration and production builds were exercised.

## Backups

Use managed PostgreSQL point-in-time recovery where available, or encrypted, access-controlled `pg_dump --format=custom` backups before event opening and periodically during the event. Keep the QR pepper and auth secrets in a separate secure secret store. Restore into an isolated database with `pg_restore`, run migration status, compare captures/points/badges, and test login before switching the production URL. Never restore directly over a running event without an explicit operator recovery decision.

Database loss can invalidate captures and rewards; browser storage is not a backup. A restored database must cancel previously ACTIVE battles. Test restore procedures on staging. Exact retention, backup frequency and incident contacts require organiser approval.

## Monitoring and launch gates

Watch web/worker health, database connection counts, 5xx responses, claim latency, worker heartbeats, cancellations and duplicate rejection rates. JSON logs are written to stdout. Connect your platform log collector and alerting; no third-party monitoring account is silently created.

Suppress raw encounter paths in access logs and analytics. Set proxy limits for unauthenticated requests and socket handshakes. Run the complete test suite and repeat load tests on the actual hosting tier. Verify real Android/iOS camera, background/reconnect behavior and printed QR readability outdoors. The local 300-request benchmark is not a hosting guarantee; see TESTING.md.
