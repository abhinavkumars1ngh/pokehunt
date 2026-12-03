# ADR 004 — Cached reference data and conservative assets

Status: implemented, asset approval external.

Import the pinned Showdown reference Dex into PostgreSQL, independent of the curated EventPokemon pool. Retain National numbers and form IDs. Use Bulbapedia links rather than article scraping. A future optional PokéAPI enrichment pipeline may add approved encyclopedic metadata. Runtime captures and teams do not depend on external Pokémon APIs. Ship original generic encounter emblems instead of implying unverified redistribution rights for Pokémon sprites or music. This does not satisfy the master brief's species-specific artwork presentation; approval/integration remains a launch task.
