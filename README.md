# Mirro

Realtime collaborative whiteboard with an AI facilitator.

Live link: _to be added after deployment_

## Setup

Requires Node.js 20+ and a Postgres database (Neon works).

```bash
# sync + API server
cd apps/sync
npm install
cp .env.example .env   # on Windows: copy .env.example .env
npm start

# web client (second terminal)
cd apps/web
npm install
npm run dev
```

The server runs on http://localhost:1234 and the web app on http://localhost:5173.

Environment variables (see `apps/sync/.env.example`):

- `DATABASE_URL`: Postgres connection string
- `JWT_SECRET`: long random string used to sign login tokens
- `ENABLE_EVAL`: set to `true` to enable the `/api/eval/session` test hook

## Test logins

Local test accounts (created through `/api/auth/signup`):

| Email | Password | Role on test board |
|---|---|---|
| test@example.com | secret123 | owner |
| viewer@example.com | secret123 | viewer |

## Feature status

| Feature | Status |
|---|---|
| Signup and login (JWT) | Done |
| Boards and roles (owner, editor, commenter, viewer) | Done, enforced on REST and WebSocket |
| Realtime sync (Yjs) | Basic sync works |
| Persistence (Postgres updates) | Done, snapshots not yet |
| Test endpoints (/api/eval/...) | Done |
| Canvas (shapes, connectors, frames, undo) | Not started |
| Comments and mentions | Not started |
| Version history and restore | Not started |
| AI facilitator | Not started |

## AI usage log

| Date | AI tool | What I used it for | What I did |
|---|---|---|---|
| 21 Dec | Claude | Code and steps for Yjs/Hocuspocus sync and Postgres persistence | Ran it locally and tested sync and reload |
| 22 Dec | Claude | Code and steps for Express API, signup/login with bcrypt and JWT | Ran it locally and tested with curl |
| 23 Dec | Claude | Code and steps for boards, roles and WebSocket permission checks | Ran locally, tested owner and viewer with two tokens |
| 24 Dec | Claude | Code and steps for eval session and objects REST endpoints via Hocuspocus direct connection | Ran locally, tested with curl and watched the browser update live |
| 24 Dec | Claude | Code and steps for Konva canvas with pan, zoom, drag, text edit | Ran locally, tested editor and viewer in two windows |
| 24 Dec | Claude | Code and steps for undo/redo, resize, live cursors, read-only UI | Ran locally, tested with editor and viewer in two windows |