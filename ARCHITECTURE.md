# Architecture

## Trust boundaries

The browser presents state and sends intentions. Next.js authenticates university identity, reads the live database user role, validates ownership and event rules, and prepares immutable battle snapshots. PostgreSQL owns collections, claim limits, snapshots, ledger entries, badges and logs. A separate trusted worker has database access and runs Showdown. Clients cannot report authoritative winners.

## Source map

- `src/lib/auth.ts`: Google provider, identity restriction, session resolution, role checks, origin checks and shared rate limits.
- `src/lib/security.ts`, `qr.ts`: token issuance/hash and browser-safe QR parser.
- `src/lib/game.ts`: capture transaction, casual movesets, actual Showdown validation and reward transaction.
- `src/app/api/[...path]/route.ts`: request validation and API dispatch, admin audit writes and QR exports.
- `src/app/[[...page]]/page.tsx`: server-side page access checks.
- `src/components`: functional trainer/admin/leader/scanner/arena interfaces.
- `services/battle.ts`: scoped socket authentication, Showdown streams, durable per-player events, decisions, timeout and restart policy.
- `prisma`: normalized schema, versioned migration and idempotent cached-data seed.

## Atomic capture

A read-committed transaction takes shared event and user row locks, then an exclusive encounter row lock. Availability and limits are read after the lock. A unique `(userId, encounterId)` constraint prevents duplicate captures; capture, claim counter and uniquely sourced ledger entry commit together. The lock avoids repeated serialization failures during bursts on a single printed QR. Returned duplicate results contain no new points. An administrative update waits for currently committed claims to finish.

Other cross-record changes use serializable transactions with bounded retries. These include team activation, challenge creation/acceptance, event changes, and badge awards. No write API permits editing battle team snapshots.

## Teams and data

Showdown Dex is imported once into a reference catalogue. National numbers and form IDs are stored separately. EventPokemon is a curated encounter pool. Capture ownership is separate from catalogue visibility. Casual sets choose generation-9 learnable damaging moves with type coverage, a non-banned available ability, neutral nature, level 50, IVs 31 and balanced EVs 85 per stat (510 total). Actual Showdown TeamValidator is authoritative. Not every reference form can form a legal Gen 9 OU team; the API rejects unsupported choices rather than inventing legality.

## Battle lifecycle

`PENDING challenge → ACCEPTED + QUEUED battle → ACTIVE → FINISHED / CANCELLED`.

The worker atomically claims queued battles, validates snapshots, packs teams and injects them into BattleStream. Player streams are split using the pinned simulator's `getPlayerStreams`. Only a player's own private stream reaches that player; omniscient streams are drained and never broadcast. Request IDs are assigned by the host because this simulator version does not supply them. Choices are a restricted single-line grammar, scoped to the authenticated slot and current request. No raw simulator commands are accepted.

Battle logs are persisted before broadcasting. Active-room history is replayed synchronously on reconnect to avoid gaps between a database query and subscription. The worker grants a 120-second decision period, including reconnect time. A single timeout loses, simultaneous timeouts tie. A match exceeding 90 minutes is cancelled. Worker heartbeats are renewed every two seconds; a battle with a heartbeat older than 45 seconds is cancelled by the running worker, never rewarded. No claim of simulator state restoration after restart is made.

The worker trusts only engine `win`/`tie` output. Results and badge points are committed in one transaction; each gym badge and its points source are unique. A retry cannot duplicate a reward. There is no externally callable result webhook.

## Scaling boundary

One worker replica is supported. Do not add replicas behind a load balancer until battle-to-worker routing is implemented. The lease can prevent duplicate startup but is not a substitute for routing sockets to their owning worker. PostgreSQL must use a bounded connection pool; use the hosted provider's documented pooled endpoint for web workloads and a compatible direct endpoint for migrations. Load results are local measurements, not deployment capacity promises.
