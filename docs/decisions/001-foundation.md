# ADR 001 — University identity, database and event scope

Status: implemented.

Use stable Auth.js/NextAuth 4 with its OpenID Client rather than inventing identity verification. Restrict both verified email domain and Google hosted-domain claim; key users by subject. No development auth provider is exposed. Use PostgreSQL and pinned Prisma 6 with migrations, unique constraints and transactional writes. New users are trainers; administrator bootstrapping is an explicit server operation against an already verified account. Support one active campus event initially. Multiple simultaneous events and advanced registration workflows remain future work.
