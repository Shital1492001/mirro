# Mirro

Realtime collaborative whiteboard with an AI facilitator.

- Live app: https://mirro-ecru.vercel.app
- Sync + API server: https://mirro-sync-us.onrender.com (free plan, wakes up in about a minute after being idle; open `/health` first)

## How to try the live app

There is no login page yet. The board link carries a token. Create a test board with four users:

```bash
curl -X POST https://mirro-sync-us.onrender.com/api/eval/session
```

Then open `https://mirro-ecru.vercel.app/?board=BOARD_ID&token=EDITOR_TOKEN`, using `board_id` and `editor_token` from the response. The other tokens (`owner_token`, `commenter_token`, `viewer_token`) show how roles behave. Viewer and commenter canvases are read-only; a commenter can still write comments.

Controls:

- Toolbar: Sticky, Rectangle, Ellipse; Connect (select two shapes with Shift+click); Undo, Redo, Delete.
- Pan: drag empty space. Zoom: mouse wheel. Move: drag. Resize: drag the blue corner handle. Edit text: double-click.
- AI: Summary, Cluster selected (Shift+click several sticky notes first), Diagram (asks for a prompt), Undo AI.
- History: Save version, History panel with Restore.
- Comments: select one shape, open Comments, write. Mention someone with `@handle` (the handles are listed at the bottom of the panel). Notifications shows mentions and replies.

## Setup

Requires Node.js 22+ and a Postgres database (Neon works).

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

Server: http://localhost:1234. Web app: http://localhost:5173.

Environment variables for `apps/sync` (see `apps/sync/.env.example`):

- `DATABASE_URL`: Postgres connection string
- `JWT_SECRET`: long random string used to sign login tokens
- `ENABLE_EVAL`: set to `true` to enable the `/api/eval/session` test hook
- `GEMINI_API_KEY`: Google Gemini API key for the AI facilitator
- `GEMINI_MODEL`: Gemini model name (default `gemini-3.5-flash-lite`)

Environment variable for `apps/web`:

- `VITE_SYNC_URL`: WebSocket URL of the sync server, for example `wss://mirro-sync-us.onrender.com/collab`. Without it the app uses `ws://localhost:1234/collab`.

Deployment: `apps/sync` on Render (region Ohio, same region as the Neon database; root directory `apps/sync`, start command `npm run start:prod`), `apps/web` on Vercel (root directory `apps/web`), database on Neon.

## Test logins

Test accounts are created on the fly by `POST /api/eval/session` (needs `ENABLE_EVAL=true`). It returns a board and one token each for owner, editor, commenter and viewer.

Normal accounts can be created with `POST /api/auth/signup` (JSON body with `email`, `name`, `password`) and `POST /api/auth/login`. The web app has no sign-up page yet.

## API summary

| Endpoint | Role needed | What it does |
|---|---|---|
| `POST /api/auth/signup`, `POST /api/auth/login` | none | Returns a JWT |
| `POST /api/boards`, `GET /api/boards` | login | Create a board, list my boards |
| `GET /api/boards/:id/objects` | viewer | List objects |
| `POST /api/boards/:id/objects` | editor | Create an object |
| `PATCH /api/boards/:id/objects/:objectId` | editor | Update fields of an object |
| `POST /api/boards/:id/objects/bulk` | editor | Create many objects (used by the seed script) |
| `POST /api/eval/session` | none (flag) | Test board with four users |
| `POST /api/boards/:id/ai/summary`, `/ai/cluster`, `/ai/diagram` | editor | Start an AI job, returns `job_id` |
| `GET /api/boards/:id/ai/jobs/:jobId` | viewer | Job status and progress |
| `POST /api/boards/:id/ai/jobs/:jobId/undo` | editor | Undo an AI job for everyone |
| `POST/GET /api/boards/:id/versions` | editor / viewer | Save and list versions |
| `POST /api/boards/:id/versions/:versionId/restore` | editor | Restore a version |
| `POST /api/boards/:id/compact` | owner | Merge stored updates into one row |
| `GET/POST /api/boards/:id/comments`, `.../comments/:commentId/resolve` | viewer reads, commenter writes | Comments and replies |
| `GET /api/boards/:id/members` | viewer | Members and their `@handle` |
| `GET /api/notifications`, `POST /api/notifications/read` | login | My notifications |

Board endpoints expect `Authorization: Bearer <token>`.

## Feature status

| Feature | Status |
|---|---|
| Signup and login (JWT) | Done (API only, no login page) |
| Roles (owner, editor, commenter, viewer) | Done, enforced on REST and WebSocket |
| Workspaces and share links | Not started (boards and members only) |
| Canvas: pan, zoom, sticky, rectangle, ellipse, text, connectors, frames | Done. Frames and text objects are created by the AI features; there is no manual frame or text tool |
| Canvas: select, move, resize, delete | Done |
| Undo and redo per user | Done (Yjs UndoManager) |
| Realtime sync, live cursors and names | Done (names are random like "User 123" because there is no login page) |
| Offline edits and reconnect | Done: edits made while disconnected are kept in IndexedDB and merged on reconnect. Refreshing the page while offline shows the board read-only until the server is reachable |
| Persistence and snapshot compaction | Done |
| Version history and restore | Done |
| Test endpoints (`/api/eval/...`, objects REST) | Done, they go through the live Yjs document |
| 2,000 object performance | Done: only visible objects are drawn (see numbers below) |
| Comments, mentions, notifications | Done (threads, resolve, @mentions, notifications refreshed by polling every 8 seconds) |
| AI: board summary with action items | Done |
| AI: cluster selected sticky notes into themes | Done |
| AI: text to diagram (shapes and connectors) | Done |
| AI jobs async with progress, result is a normal edit, undoable | Done |
| Export (PNG, SVG, PDF) and templates | Not started |
| Automated tests | Partial: scripts for concurrency and 6 clients (see Tests) |
| Bonus features | Not started |

## Performance numbers

- 2,000 objects, production build served locally, fresh incognito window: board visible in 386 ms.
- Same board on the live deployment, measured from India (the server is in Ohio): 2734 ms. This includes the network round trips to Ohio, so it is slower than the local number.
- Concurrency tests, 300 REST writes from 6 workers: no lost edits. Total time is dominated by the network between my laptop and the server.

## Tests

From `apps/sync`, with a server running (`BASE=https://... npm run ...` to point at the live server):

- `npm run test:concurrency`: 6 parallel REST workers create 300 objects, then checks that none are lost.
- `npm run test:clients`: 6 real Yjs clients connect over WebSocket, each writes 30 objects at random times, then checks that every client and the REST API see all 180.
- `npm run seed`: creates a board with 2,000 objects and prints a link to open it.

## Known gaps

- No login page: the token is passed in the link.
- Export, templates, share links and workspaces are not built. No bonus features.
- The AI job runs inside the sync server process, not as a separate worker service.
- Render free plan sleeps after 15 minutes without traffic, so the first request after a pause is slow (an UptimeRobot monitor pings `/health` every 5 minutes).
- The live load time for 2,000 objects (2734 ms from India) is above 2 seconds because of distance to the server.

## AI usage log

| Date | AI tool | What I used it for | What I did |
|---|---|---|---|
| 21 Dec | Claude | Code and steps for Yjs/Hocuspocus sync and Postgres persistence | Ran it locally and tested sync and reload |
| 22 Dec | Claude | Code and steps for Express API, signup/login with bcrypt and JWT | Ran it locally and tested with curl |
| 22 Dec | Claude | Code and steps for boards, roles and WebSocket permission checks | Ran locally, tested owner and viewer with two tokens |
| 24 Dec | Claude | Code and steps for eval session and objects REST endpoints via Hocuspocus direct connection | Ran locally, tested with curl and watched the browser update live |
| 24 Dec | Claude | Code and steps for Konva canvas with pan, zoom, drag, text edit, undo/redo, resize, live cursors and read-only UI | Ran locally, tested editor and viewer in two windows |
| 25 Dec | Claude | Steps to deploy sync server on Render and web app on Vercel | Deployed, fixed VITE_SYNC_URL, tested in incognito |
| 25 Dec | Claude | Code and steps for async AI jobs (Gemini): summary, cluster, text to diagram, AI panel, undo | Ran locally, tested each job, undo and live sync in two windows |
| 26 Dec | Claude | Code and steps for connectors, snapshot compaction, version history and restore | Ran locally, tested restore in two windows and compaction row count in Neon |
| 26 Dec | Claude | Code and steps for comments, mentions and notifications | Ran locally, tested mention and reply notifications between commenter and editor, viewer blocked |
| 26 Dec | Claude | Code and steps for viewport culling, IndexedDB offline storage, board connection reuse, role cache and the test scripts | Ran seed, concurrency and 6-client scripts locally and live, tested offline merge |