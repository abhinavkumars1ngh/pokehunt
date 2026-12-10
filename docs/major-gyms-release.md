# PokéHunt major gyms and battle preparation

## Running the release

From the project directory on the hosting Mac, with the event database configured in the local environment file, run the following during an event break. If the existing hosting terminal is running, end that hosting session before starting the updated build.

```sh
npm run db:migrate
npm run db:seed
npm run build
python3 start_pokehunt.py
```

Keep the Mac awake and the hosting terminal open. In another terminal, run `python3 start_pokehunt.py status` to check the public connection. The Mac launcher synchronizes the tunnel address with Vercel. Verification for this release used a separate PostgreSQL database and local web and battle services. Applying the migrations to the live event and publishing this build are pending.

## Organizing the event

1. Sign in as an administrator and open **Event control → People**. Set the registered organizers’ roles to Gym Leader, Sub-Leader or Team Rocket Member.
2. Under **Official Gyms**, select a gym, assign the primary leader and Sub-Leader, review Easy, Medium and Hard, then open the gym. Both representatives can open **My gym**, set their own availability and share their rotating entry code.
3. To replace Dark Gym’s Sableye with Lokix, allocate Lokix to Dark Gym, select Easy, replace Sableye’s slot and save the preset. The editor keeps previously saved configurations for retained slots.
4. Under **Team Rocket**, create the encounter, assign its members, allocate Pokémon and enable it. Members can set their availability separately. Administrators can edit or archive the encounter and inspect its history. The history views show up to the latest 100 challenges and 100 awards.
5. Trainers enter the representative’s code under **Gyms**. After acceptance, each participant opens **Enter battle**. Trainers choose eligible captures. Official defenders select a difficulty. Rocket members choose from their encounter’s allocations. The first Pokémon in the saved order leads. Either participant can cancel during preparation. Once both confirm, Showdown starts with their locked teams.
6. Battles can run during the hunting and battling phases when the event is open. A victory at an official gym uses the existing badge and reward logic. Rocket encounters use the existing points reward.

## Implementation

| Area | Files and behavior |
|---|---|
| Presets and registry | `src/lib/official-presets.json`, `src/lib/official-gyms.ts`, `src/lib/movesets.ts`, `prisma/seed.ts`. Eight official gyms, three difficulties per gym, three Pokémon per team. All nine Ground configurations include the requested moves, abilities, natures and EVs. Other sets use the existing legality and recommendation engine. Seeding fills pristine presets and preserves administrator edits. |
| Storage | `prisma/schema.prisma` and migrations `202612100001_preparation` and `202612100002_rocket_availability` add ordered drafts and readiness for both participants, plus a separate availability flag per Rocket membership. Existing battle team snapshots, challenge IDs, captures and badges retain their relationships. |
| Access and lifecycle | `src/lib/preparation.ts`, `src/app/api/[...path]/route.ts`, `services/battle.ts`. Authenticated participant reads return their own options and the opponent’s readiness. The server validates ownership or allocation, serializes confirmation and starts a single battle. Worker restarts reconstruct the selected order and replay committed moves. |
| Interfaces | `src/components/battle-preparation.tsx`, `battle-arena.tsx`, `official-admin.tsx`, `leader-dashboard.tsx`, `hunt-app.tsx` and `src/app/globals.css`. Sprite-based selection, moves and stats, touch-friendly ordering, independent leadership, encounter management and histories. |
| Sprites | Added local Dragonair, Gabite and Kingdra PNGs in `public/sprites` from the PokéAPI sprite repository. The remaining preset species already had local assets. |
| Verification | `tests/official-gyms-architecture.test.ts`, `tests/e2e/journey.spec.ts`, `tests/e2e/preparation.spec.ts`, `scripts/battle-load.ts`, `scripts/load-test.ts` and `scripts/production-load.ts`. |

## Verification on the hosting Mac

| Check | Result |
|---|---|
| TypeScript and Next.js production build | Passed |
| Vitest with PostgreSQL | 81 passed. Includes repeated seed, preservation of a customized team, the nine Ground sets, authorization, concurrency and badge deduplication. |
| Playwright with independent signed browser sessions | 8 passed. Covers the QR-to-badge journey, all four preparation roles, saved drafts after reload, rejection of unauthorized choices, both participants confirming, and mobile layout. |
| Battle load | 23 of 23 battles finished, 46 authenticated sockets, zero protocol errors. Two representatives per official gym used the same Hard preset in separate rooms, alongside seven Rocket defenders. [Raw battle result](major-gym-load-results.json) |
| Player traffic | A test launched alongside the battle benchmark issued 64 profile requests and 64 capture requests. All returned HTTP 200 and 64 captures persisted. [Raw HTTP result](major-gym-http-results.json) |
| Worker failure | The test killed the worker after a player's move was committed, restarted it, reconnected both players and finished the same battle. The ownership token advanced from 1 to 2. [Recovery result](prepared-battle-recovery.json) |

These measurements use automated clients, fixture sign-ins and local networking. Public tunnel performance, physical phone cameras and real university OAuth were outside this run. No supplied Ground configuration required a substitution.

## Screenshots

[Official gym administration](preparation-screenshots/Official-Gyms.png) · [Rocket administration](preparation-screenshots/Team-Rocket.png)

[Trainer](preparation-screenshots/trainer.png) · [Gym Leader](preparation-screenshots/GYM_LEADER.png) · [Sub-Leader on mobile](preparation-screenshots/SUB_LEADER.png) · [Rocket member](preparation-screenshots/TEAM_ROCKET_MEMBER.png)

## Reproducing the checks

Follow [the isolated test setup](../TESTING.md) for the test database and ports. Run the migrations and seed before the suites. Use one test battle worker at a time.

```sh
npm run typecheck
npm run build
npm test
# With the test web server and test worker running
npm run test:e2e
npx tsx --env-file=.env.test scripts/battle-load.ts --major-gyms
LOAD_PARTICIPANTS=64 npx tsx --env-file=.env.test scripts/load-test.ts --major-gyms
# Stop the test battle worker first. The recovery test starts its own worker.
npx tsx --env-file=.env.test scripts/production-load.ts --recovery-only
```
