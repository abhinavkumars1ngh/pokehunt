# Implementation report

## What is working

A real locally tested vertical slice exists: signed university-account session → administrator QR generation → scanner/text-code encounter → explicit capture POST → persistent collection → legal owned team → gym challenge → leader acceptance → automatically injected Showdown battle → engine result → badge/points → leaderboard.

The browser scenario uses three separate real browser contexts and signed fixture sessions. The actual Google consent/token exchange has not been performed because credentials and a real institutional account are not available.

| Area | Implemented scope |
|---|---|
| Authentication | Google OAuth/OIDC provider; exact verified VIT email/hosted-domain checks; live user status and role checks; sign-out; server page guards |
| Roles | TRAINER, GYM_LEADER, ADMIN; explicit bootstrap script; role changes and audit reasons |
| QR encounters | 256-bit secrets, hashes at rest, URL and POKEHUNT text codes, native-camera links, in-app ZXing camera, switch/torch when supported, paste fallback |
| QR operations | Create, revoke/reactivate, rotate, session-only secret display; PNG, SVG and printable multi-card PDF exports |
| Captures | Authenticated same-origin POST, event/eligibility/time/limit validation, row locks, one claim per trainer/encounter, unique points ledger |
| Collection | Persistent captures, mystery cards, search/type/generation/rarity filters, number/date/stat sorting, reference details and progress |
| Teams | Multiple saved teams, active selection, captured-only membership, accessible ordering, casual legal moves/ability, Showdown validation and team export |
| Gyms | Create/edit gyms, assign existing leaders, approved rosters, leader team selection and availability, pending/accept/decline queues, cooldown and concurrency checks |
| Battles | Separate trusted worker, immutable snapshots, real Showdown engine, private WebSockets, move/switch/preview/Tera/forfeit controls, HP/status and event log, reconnect, decision timeout and cancellation policy |
| Progress | One verified badge per gym, idempotent points, leaderboard, history, basic derived capture milestones |
| Event operations | Phase controls, hunting/battling overlap, emergency pause, team size bounds, announcement, account disabling, encounter management, battle monitor, audit trail |
| Presentation | Mobile/desktop UI, dark/light themes, reduced-motion capture reveal, original generic illustrations, mobile menu, public-only offline fallback |
| Engineering | PostgreSQL migrations, cached reference seed, environment template, Docker/compose configuration, health endpoints, unit/integration/browser tests, load scripts and operational documentation |

## Verification

See [TESTING.md](TESTING.md) for actual results and benchmark caveats. The core browser journey and real battle are passing; 27 unit/database/QR tests pass. A local run completed 150 simultaneous small battles with 300 authenticated sockets. A separate 300-capture burst persisted every claim exactly once. The initial 300-profile burst had 18 connection resets, so the attendance target is **not certified** for deployment.

## External launch requirements

1. Google client ID/secret and successful real VIT Workspace sign-in, with institutional approval if applicable.
2. Public HTTPS web hosting, persistent WSS worker hosting, production PostgreSQL, configured connection limits, backups and monitoring.
3. Approved species-specific Pokémon artwork/sprites if desired; current artwork is generic and original. No music is included.
4. Organiser contact, published schedule, approved privacy/retention policy and event operating rules.
5. Real-phone camera/torch and mobile-network/reconnect testing; physical print testing; deployment-specific load and security review.

## Master-brief features still unfinished

This is not a claim that the full 31-section production specification is complete. The following remain:

- Competitive moves/item/nature/EV/IV editing, configurable battle generations/formats/legendary rules and type-weakness/strength visualization.
- Finals/championship qualification and tournament flow. FINALS currently closes ordinary hunting/gym challenges; it does not create a finals competition.
- Multiple event registrations, configurable per-trainer encounter claim counts above one, encounter-specific battle overrides, configurable mystery visibility and duplicate/rarity policies.
- Rich gym requirements/opening schedules/attempt limits/difficulty, leader-readable trainer identity in queues instead of shortened IDs, and spectator mode.
- Advanced achievement definitions/rewards; current milestones are derived capture-count indicators.
- Full administrator corrections/reports/statistics export, privacy export/deletion workflows, persistent suspicious-activity review UI, pagination and automated retention. Current structured failure logs and audit history cover only implemented actions.
- PokéAPI encyclopedic enrichment, approved species art/sprites and richer battle animation. Cached Showdown reference data is used instead.
- Full simulator restart recovery and multi-worker socket routing. The documented policy cancels interrupted matches without rewards.
- Full PWA installation validation across devices, accessibility audit, sustained real-world capacity test and container deployment validation.

No fake buttons or user-submitted winners substitute for these features. They are explicitly outside the current implemented release and must be completed or removed from the event's advertised scope before launch.

## Start here

Follow [README.md](README.md) for local setup and [DEPLOYMENT.md](DEPLOYMENT.md) for hosting. The generated local `.env` is ignored and must not be shared. This project was built in `outputs/pokehunt`; no pre-existing repository was overwritten.
