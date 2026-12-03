# ADR 003 — Authoritative Showdown worker and rewards

Status: integrated; local end-to-end tested.

Pin pokemon-showdown 0.11.11 and use its real Dex, TeamValidator, Teams and BattleStream APIs, verified against package source and simulator documentation. Casual Gen 9 OU singles provides real mechanics without arbitrary team imports. Both sides' approved teams are loaded from immutable database snapshots; the client chooses only legal actions. Split private streams prevent hidden-information disclosure. The host assigns request IDs. A dedicated single-replica Node worker owns active simulations, writes per-player event history, signs no client result claims and directly commits verified engine results. Unique badge/ledger sources make completion idempotent. Because supported full restart reconstruction is not implemented, stale matches are explicitly cancelled without rewards. Main web hosting may be serverless; battle hosting must be stateful.
