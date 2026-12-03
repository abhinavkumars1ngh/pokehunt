# API reference

All protected endpoints use Auth.js session cookies. Mutations require an exact APP_URL Origin header and JSON body. Errors return `{error: string}` with 400/401/403/404/415/429/500 as appropriate. Every identifier is scoped server-side. Returned trainer profiles never grant authority to the client.

| Endpoint | Methods | Scope |
|---|---|---|
| /api/public, /api/health | GET | Public event/configuration status and database liveness |
| /api/auth/* | Auth.js | Google authentication and CSRF-protected sign-out |
| /api/me | GET, PATCH | Own profile; PATCH accepts only name |
| /api/pokedex, /api/collection, /api/pokemon/:id | GET | Event catalogue, own captures and reference detail |
| /api/encounters/:token | GET | Encounter preview; never capture |
| /api/captures/claim | POST | `{token}`; idempotent authenticated claim |
| /api/teams | GET, POST | Own saved teams; create `{name,captureIds}` |
| /api/teams/:id | PATCH, DELETE | Own team update/delete |
| /api/teams/:id/activate | POST | Own validated active team |
| /api/teams/:id/export | GET | Own Showdown human-readable export |
| /api/gyms | GET | Public-to-trainers gym directory |
| /api/gyms/:id/challenge | POST | Eligible trainer, active owned team |
| /api/challenges | GET | Own queue/history |
| /api/gym-leader/dashboard | GET | Assigned leader's gym and queue |
| /api/gym-leader/availability | PATCH | Assigned leader; `{available}` |
| /api/gym-leader/team | PATCH | Approved roster only; `{speciesIds}` |
| /api/gym-leader/challenges/:id/accept or decline | POST | Assigned leader; acceptance snapshots both teams |
| /api/battles, /api/battles/:id | GET | Own participant records; no opponent secret sets |
| /api/battles/:id/events | GET | Own private event history, including finished matches |
| /api/battles/:id/join | POST | Participant; returns two-minute scoped token and worker URL |
| /api/leaderboard | GET | Top 100 public trainer names/verified totals |
| /api/admin/overview | GET | Admin event, participants, encounters, gyms, monitoring, audit |
| /api/admin/event | PATCH | Admin; phase/pause/overlap/announcement/team bounds |
| /api/admin/users | PATCH | Admin; role/status; cannot change own admin access |
| /api/admin/pool | POST | Admin; enable species in event pool |
| /api/admin/encounters | POST | Admin; issue new secret once |
| /api/admin/encounters/:id | PATCH | Admin; active status or rotation |
| /api/admin/gyms, /api/admin/gyms/:id | POST, PATCH | Admin; create/edit gym and approved roster |
| /api/admin/qr | POST | Admin; `{tokens,mode,format,reason}`; binary PNG/SVG/PDF |

Every admin mutation includes `reason` (5–300 characters). QR exports accept 1–24 known current secrets. PNG/SVG export the first token; PDF exports all. URLs use APP_URL; text payloads use POKEHUNT:. Existing hashes cannot be reversed for reprinting; rotate instead.

WebSocket messages: first `{type:'auth',token}`; then `{type:'choice',rqid,choice}` or `{type:'forfeit'}`. The server returns replay, event, accepted, ended or error messages. The server only accepts bounded move/switch/team single-line choices. No winner-reporting endpoint exists.
