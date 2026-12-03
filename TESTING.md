# Verification and reproducible tests

## Actual results

- Initial PostgreSQL migration applied successfully to separate local development and test databases.
- Reference import: 1,417 species/forms in the development database, with 18 curated event species. Earlier test seed used 911 format-supported forms; all 18 event defaults are tested.
- Strict TypeScript and Next.js production builds passed.
- Vitest: **27 tests passed** across identity/domain checks, QR parsing, image decoding in both QR modes, real PostgreSQL capture transactions, concurrent duplicates/global limits, eligibility/phase/expiry/revocation, ownership, illegal teams, actual Showdown simulation and reward idempotency.
- Playwright: **4 tests passed in the final combined run**, including the complete administrator/trainer/leader journey, API authorization/CSRF/ownership, and mobile/deep-link/foreign-QR checks. The WebSocket scenario passed for forged tokens, command injection, hidden information, reconnection and forfeit outcomes. Fixtures use the real Auth.js session codec; no application login bypass exists.
- Desktop 1440px and mobile 390px layouts inspected. Mobile horizontal overflow check passed. Physical camera permissions/focus/torch and iOS/Android hardware remain untested.
- npm audit: **zero known vulnerabilities** with the committed lockfile and pinned transitive overrides.
- Timeout outcomes were exercised with a 1.5-second test timer: one waiting player wins when the other times out; both inactive players tie without rewards. Production default is 120 seconds.
- Docker was not run because the daemon was unavailable. Public deployment and real institutional Google login have not been performed.

## Local load measurements

Raw reports: [HTTP load](docs/load-results.json), [battle load](docs/battle-load-results.json), and [pre-fix battle run](docs/battle-load-before-startup-fix.json).

| Check | Measured result |
|---|---|
| 300 simultaneous profile requests | 282 HTTP 200, 18 transport resets; p95 190 ms among measured attempts |
| 300 simultaneous capture POSTs on one QR | 300 HTTP 200; exactly 300 database captures; p95 664 ms; total wave 695 ms |
| Database connections observed after HTTP burst | 45 across local services/test clients |
| 150 simultaneous one-Pokémon battles / 300 sockets | 300 authenticated connections; 150 completed; zero protocol errors |
| Battle benchmark elapsed | 1,234 ms including 520 ms sequential socket establishment |
| Worker RSS observed during battle run | Approximately 290 MiB; a sample, not a measured peak |

These are single-host localhost tests using Node 25.9.0, not capacity certification. The initial profile burst encountered operating-system/network connection resets and needs deployment-specific investigation. The first battle load test found a startup race (269 authenticated, 119 completed); sharing the in-flight initialization promise fixed it in the rerun. The battle benchmark uses one Pokémon per side and fast automated choices; it does not establish six-Pokémon, long-duration mobile performance. Repeat with the actual hosting tier and realistic teams before committing to 300 attendees.

## Isolated test setup

Do not run tests against production. Create a separate database with `pokehunt_codex_test` in its name (the scripts guard this marker). Copy `.env.example` to `.env.test`, use that database and independent test-only secrets, and set:

```dotenv
APP_URL=http://localhost:3100
NEXTAUTH_URL=http://localhost:3100
BATTLE_SERVICE_URL=ws://localhost:3101
BATTLE_PORT=3101
```

Google credentials are not required for fixture-session tests. Migrate and seed explicitly:

```sh
node --env-file=.env.test node_modules/prisma/build/index.js migrate deploy
npx tsx --env-file=.env.test prisma/seed.ts
npm test
npm run build
```

Start the production web and worker in separate terminals:

```sh
node --env-file=.env.test node_modules/next/dist/bin/next start -p 3100
npx tsx --env-file=.env.test services/battle.ts
```

Then `npm run test:e2e`. Playwright uses installed Google Chrome (`channel: chrome`); install Chrome or change the configuration to downloaded Chromium and run `npx playwright install chromium`. The tests create unique fixtures and retain them for diagnosis. Recreate the isolated database between major test runs if desired; never truncate a live database.

Benchmarks must run after the functional suite because they modify test event phases:

```sh
npx tsx --env-file=.env.test scripts/load-test.ts
npx tsx --env-file=.env.test scripts/battle-load.ts
```

For timeout checks, stop the regular test worker, start it with `BATTLE_TURN_MS=1500`, then run `npx tsx --env-file=.env.test scripts/timeout-check.ts`. Restore the default worker afterward. Authentication fixtures prove authorization and persistence behavior, not real Google issuer/network integration. Real Workspace sign-in remains a launch gate.
