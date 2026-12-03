# PokéHunt

A mobile-first university Pokémon hunt with authenticated QR captures, a PostgreSQL collection, legal owned teams and a separate Pokémon Showdown battle worker.

**Implemented locally, not deployed or cleared for a live event.** Google OAuth requires the organiser's credentials and a real VIT Workspace account for verification. The application has no demo login or production authentication bypass. See [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md) for the verified scope and remaining work.

## The QR experience

1. An administrator creates an encounter and prints its QR card.
2. The QR contains either `https://your-domain/catch/<random-secret>` or `POKEHUNT:<random-secret>`.
3. A URL code works with a native phone camera. A text code works with the in-app scanner or paste box.
4. The trainer signs in with verified `@vitstudent.ac.in` Google identity, sees the encounter and taps **Catch Pokémon**.
5. A protected POST validates the event, account, secret, availability and limits. The database atomically saves the capture and points.
6. Only after confirmation does the reveal appear. Repeated scans return the existing capture without another award.

The secret is 256 random bits; only a peppered HMAC is stored. Changing a species ID cannot grant a Pokémon. Printed codes are not proof of physical presence: photographs can be shared. Staffed checkpoints and rotation are operational options.

## Requested hosting setup

For **Vercel frontend + backend/database on your Mac**, follow [MAC_HOSTING.md](MAC_HOSTING.md). Your Mac stays awake while players use the Vercel URL. No database or OAuth secret is uploaded to Vercel in this mode.

## Local setup

Use Node 24 LTS, npm and PostgreSQL 17 or a compatible hosted PostgreSQL database. A lockfile is included. Development was verified with Node 25.9.0 and local PostgreSQL; container execution requires Docker and has not been run here.

```sh
npm ci
cp .env.example .env
# Set DATABASE_URL and generate three independent strong secrets.
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm run db:migrate
npm run db:seed
npm run dev
# In a second terminal:
npm run battle
```

Open [localhost:3000](http://localhost:3000). Never print localhost QR cards for an actual event: use your public HTTPS origin in `APP_URL` before generating them. Mobile camera access requires HTTPS except for localhost.

## Google identity

Create a Google OAuth web client; configure the authorised callback exactly as `https://YOUR_DOMAIN/api/auth/callback/google` (localhost callback for local development). Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_URL`, `NEXTAUTH_URL` and `NEXTAUTH_SECRET`.

Auth.js/OpenID Client performs OIDC verification and state, PKCE and nonce checks. The sign-in callback additionally requires verified email, the exact `vitstudent.ac.in` email domain and exact `hd` claim. Do not weaken these checks if institutional tokens differ; resolve that with the university. `sub` is the stable identity key. Requested scopes are only `openid email profile`.

After the first organiser has signed in normally, explicitly bootstrap their existing verified account:

```sh
npx tsx --env-file=.env scripts/bootstrap-admin.ts organiser@vitstudent.ac.in
```

The first visitor is never automatically an administrator. Visit **Event control**, set the hunting phase, generate codes, promote leaders, create gyms and later enable battling. Every privileged mutation requires an audit reason. Do not expose database credentials to participants.

## Validation

```sh
npm run typecheck
npm run build
npm test
npm run test:e2e
npm audit
```

Tests require an isolated test database and test environment; follow [TESTING.md](TESTING.md). They use signed fixture sessions outside the application and do not prove that a real Google sign-in has completed.

## Architecture and operation

- Next.js 16 App Router and strict TypeScript; responsive accessible native controls and custom CSS.
- Auth.js/NextAuth 4 stable release, PostgreSQL and Prisma 6 pinned together.
- Cached Showdown reference data; 18 default event species. No live Pokémon API needed for catches or battles.
- ZXing scanner, server-side QR generation and PDF sheets.
- Fixed casual level-50 Gen 9 OU teams; Showdown validates actual legality.
- Persistent Node WebSocket worker, per-player private streams, automatic team injection, 120-second decision timer, reconnect replay and atomic rewards.
- Single active event and single battle worker replica. Queue refresh uses polling.
- Public-only offline fallback; no private data, QR secrets or authoritative actions cached by the service worker.

See [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), [DEPLOYMENT.md](DEPLOYMENT.md), [ATTRIBUTION.md](ATTRIBUTION.md) and [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md).

PokéHunt is an unofficial fan event, not affiliated with or endorsed by Nintendo, Game Freak, Creatures Inc. or The Pokémon Company. Original generic encounter emblems are included; Pokémon sprites, artwork and music are not bundled.
