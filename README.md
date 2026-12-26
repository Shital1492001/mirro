# Mirro

Realtime collaborative whiteboard with an AI facilitator.

- Live app: https://mirro-ecru.vercel.app
- Sync + API server: https://mirro-sync-lwbi.onrender.com (free plan, may need about a minute to wake up; open `/health` first)

## How to try the live app

There is no login screen yet. The board link carries a token. Create a test board with four users:

```bash
curl -X POST https://mirro-sync-lwbi.onrender.com/api/eval/session
```

Then open `https://mirro-ecru.vercel.app/?board=BOARD_ID&token=EDITOR_TOKEN`, using the `board_id` and `editor_token` from the response. Use the other tokens (`owner_token`, `commenter_token`, `viewer_token`) to see how roles behave. Viewer and commenter links are read-only.

Canvas controls:

- Toolbar: add Sticky, Rectangle, Ellipse; Connect (select two shapes with Shift+click); Undo, Redo, Delete.
- Pan: drag empty space. Zoom: mouse wheel. Move: drag a shape. Resize: drag the blue corner handle of a selected shape. Edit text: double-click.
- AI: Summary, Cluster selected (Shift+click several sticky notes first), Diagram (asks for a prompt), Undo AI.
- History: Save version, and the History panel with Restore.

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

Environment variables for `apps/sync` (see `apps/sync/.env.example`):

- `DATABASE_URL`: Postgres connection string
- `JWT_SECRET`: long random string used to sign login tokens
- `ENABLE_EVAL`: set to `true` to enable the `/api/eval/session` test hook
- `GEMINI_API_KEY`: Google Gemini API key for the AI facilitator
- `GEMINI_MODEL`: Gemini model name (default `gemini-3.5-flash-lite`)

Environment variable for `apps/web`:

- `VITE_SYNC_URL`: WebSocket URL of the sync server, for example `wss://mirro-sync-lwbi.onrender.com/collab`. If it is not set, the app uses `ws://localhost:1234/collab`.

Deployment: `apps/sync` runs on Render (root directory `apps/sync`, start command `npm run start:prod`), `apps/web` runs on Vercel (root directory `apps/web`), the database is on Neon.

## Test logins

Test accounts are created on the fly by `POST /api/eval/session` (needs `ENABLE_EVAL=true`). It returns a board and one token each for owner, editor, commenter and viewer.

Normal accounts can be created with `POST /api/auth/signup` and `POST /api/auth/login` (JSON body with `email`, `password`, and `name` for signup). There is no sign-up page in the web app yet.

## API summary

| Endpoint | Role needed | What it does |
|---|---|---|
| `POST /api/auth/signup`, `POST /api/auth/login` | none | Returns a JWT |
| `POST /api/boards`, `GET /api/boards` | login | Create a board, list my boards |
| `GET /api/boards/:id/objects` | viewer | List objects |
| `POST /api/boards/:id/objects` | editor | Create an object |
| `PATCH /api/boards/:id/objects/:objectId` | editor | Update fields of an object |
| `POST /api/eval/session` | none (flag) | Test board with four users |
| `POST /api/boards/:id/ai/summary`, `/ai/cluster`, `/ai/diagram` | editor | Start an AI job, returns `job_id` |
| `GET /api/boards/:id/ai/jobs/:jobId` | viewer | Job status and progress |
| `POST /api/boards/:id/ai/jobs/:jobId/undo` | editor | Undo an AI job for everyone |
| `POST /api/boards/:id/versions`, `GET .../versions` | editor / viewer | Save and list versions |
| `POST /api/boards/:id/versions/:versionId/restore` | editor | Restore a version |
| `POST /api/boards/:id/compact` | owner | Merge stored updates into one row |

All board endpoints expect `Authorization: Bearer <token>`.

## Feature status

| Feature | Status |
|---|---|
| Signup and login (JWT) | Done (API only, no login page) |
| Roles (owner, editor, commenter, viewer) | Done, enforced on REST and WebSocket |
| Workspaces and share links | Not started (boards and members only) |
| Canvas: pan, zoom, sticky, rectangle, ellipse, text, connectors, frames | Done. Frames are created by the AI cluster feature; there is no manual frame tool |
| Canvas: select, move, resize, delete | Done |
| Undo and redo per user | Done (Yjs UndoManager) |
| Realtime sync, live cursors | Done (cursor names are random for now) |
| Offline edits and reconnect | Reconnect works inside a session; offline storage in the browser is not added and the offline test is not done yet |
| Persistence (incremental updates) and snapshot compaction | Done |
| Version history and restore | Done |
| Test endpoints (`/api/eval/...`, objects REST) | Done, go through the live Yjs document |
| 2,000 object performance | Not tested yet |
| Comments, mentions, notifications | Not started |
| AI: board summary with action items | Done |
| AI: cluster selected sticky notes into themes | Done |
| AI: text to diagram | Done |
| AI jobs run asynchronously with progress, result is a normal edit, undoable | Done |
| Export (PNG, SVG, PDF), templates | Not started |
| Automated tests | Not started |
| Bonus features | Not started |

## Known gaps

- No login page, the token is passed in the link.
- Comments and notifications are not built.
- The AI job runs inside the sync server process, not as a separate worker service.
- Render free plan sleeps after 15 minutes without traffic, so the first request after a pause is slow.

## AI usage log

| Date | AI tool | What I used it for | What I did |
|---|---|---|---|
| 21 Dec | Claude | Code and steps for Yjs/Hocuspocus sync and Postgres persistence | Ran it locally and tested sync and reload |
| 22 Dec | Claude | Code and steps for Express API, signup/login with bcrypt and JWT | Ran it locally and tested with curl |
| 22 Dec | Claude | Code and steps for boards, roles and WebSocket permission checks | Ran locally, tested owner and viewer with two tokens |
| 24 Dec | Claude | Code and steps for eval session and objects REST endpoints via Hocuspocus direct connection | Ran locally, tested with curl and watched the browser update live |
| 24 Dec | Claude | Code and steps for Konva canvas with pan, zoom, drag and text edit | Ran locally, tested editor and viewer in two windows |
| 24 Dec | Claude | Code and steps for undo/redo, resize, live cursors and read-only UI | Ran locally, tested with editor and viewer in two windows |
| 25 Dec | Claude | Steps to deploy sync server on Render and web app on Vercel | Deployed, fixed VITE_SYNC_URL, tested in incognito |
| 25 Dec | Claude | Code and steps for async AI summary job (Gemini), job status table and undo | Ran locally, checked the summary object appears live and undo removes it |
| 25 Dec | Claude | Code and steps for AI cluster job, AI panel with progress, multi-select, frames, CORS | Ran locally, tested cluster, undo and live sync in two windows |
| 25 Dec | Claude | Code and steps for connectors and AI text-to-diagram job | Ran locally, tested connect, diagram and undo |
| 26 Dec | Claude | Code and steps for snapshot compaction, version history and restore | Ran locally, tested restore in two windows and compaction row count in Neon |