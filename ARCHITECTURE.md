# Mirro architecture

## Overview

Mirro is a realtime collaborative whiteboard. Many users edit one board at once, and changes merge without conflicts using a CRDT (Yjs). An AI facilitator (Gemini) can summarise the board, cluster sticky notes and draw diagrams. Its results are written to the board as normal edits.

## Diagram

```
 Browser (React, react-konva, Yjs, IndexedDB)
     |  WebSocket /collab (token)       REST /api/... (Bearer token)
     v                                    v
 +----------------------------------------------------+
 |  apps/sync  (Express + Hocuspocus)                 |
 |  - auth: bcrypt + JWT                              |
 |  - roles checked from the database (10 s cache)    |
 |  - Yjs sync over WebSocket                         |
 |  - REST object endpoints edit the same live Y.Doc  |
 |    (openDirectConnection)                          |
 |  - AI jobs (async) --> Gemini API                  |
 |  - comments, notifications                         |
 |  - compaction timer, version history               |
 +----------------------------------------------------+
     |
     v
 Postgres (Neon, Ohio)
   users, boards, board_members, board_updates,
   board_versions, ai_jobs, comments, notifications

 Hosting: web on Vercel, sync + API on Render (Ohio), database on Neon (Ohio).
```

## Data model

Postgres:

- `users`: id, email, name, password_hash
- `boards`: id, name, owner_id
- `board_members`: board_id, user_id, role (owner, editor, commenter, viewer)
- `board_updates`: id, board_id, data (binary Yjs update)
- `board_versions`: id, board_id, label, created_at, objects (JSON copy of the board)
- `ai_jobs`: id, board_id, kind (summary, cluster, diagram), status, progress, error, undo_data
- `comments`: id, board_id, object_id, parent_id (replies), author_id, body, resolved
- `notifications`: id, user_id, board_id, comment_id, kind (mention, reply), is_read

Yjs document (one per board):

- `objects`: Y.Map of object id -> Y.Map. Fields: type (sticky, rect, ellipse, text, connector, frame), x, y, w, h, text. A connector also has `from` and `to` (object ids). Objects made by the AI also have `aiJob` (the job id).

## Auth and permissions

- Passwords are stored as bcrypt hashes. Login returns a JWT that holds only the user id.
- The role is never stored in the token. The server looks it up in `board_members` and keeps it in memory for 10 seconds, so a role change takes effect within 10 seconds and a client cannot change its own role.
- REST: `requireAuth` checks the token, `requireRole(min)` compares the user's role rank (viewer < commenter < editor < owner) with the minimum needed.
- WebSocket: Hocuspocus `onAuthenticate` runs when a client connects. No token or no membership means the connection is rejected. Viewers and commenters get a read-only connection, so the server ignores their document updates. Disabled buttons in the browser are only a convenience; the server enforces the role.

## How sync works

Each change is a small Yjs update. The server stores every update in `board_updates` and applies them all in order when a board is opened. Yjs merges updates from different users in any order and gets the same result, so there are no lost edits.

How a conflict is resolved: each object is its own Y.Map, so two users changing different fields of the same object (one moves it, one edits its text) both win. If two users change the same field at the same moment, Yjs picks one deterministically from the update ids, so every client ends with the same value. If one user deletes an object while another edits it, the delete wins and the object disappears for everyone.

Undo and redo use `Y.UndoManager`, which tracks only the local user's own changes, so my undo never removes another person's edit. Live cursors and names travel through Yjs awareness, which is not stored in the document.

## REST object endpoints and test hooks

- `GET/POST /api/boards/:id/objects` and `PATCH /api/boards/:id/objects/:objectId` read and write the board.
- They do not touch the database directly. The server opens the live document with `openDirectConnection` and changes it inside `transact`. This is a normal Yjs update: it is sent to every connected browser and saved in `board_updates`.
- The direct connection to a board is kept open for 60 seconds after its last use, so a burst of REST calls does not reload the board from the database each time.
- The server tracks database inserts that are still running and waits for them before loading a board, so a fresh load cannot miss an update that is not saved yet.
- `POST /api/eval/session` creates a board with four users and returns their tokens. It exists only when `ENABLE_EVAL=true`.

## Persistence, snapshots and history

- Every change is stored as one Yjs update row in `board_updates` (incremental updates).
- Compaction (`compactBoard`) reads all rows up to the current highest id, merges them into one Yjs update with `Y.encodeStateAsUpdate`, then deletes those rows and inserts the merged row in one transaction. Rows that arrive while it runs have a higher id and are kept. Yjs updates can be applied in any order and more than once, so this is safe. A timer compacts boards with more than 200 rows, and the owner can call `POST /api/boards/:id/compact`.
- Versions are JSON copies of the `objects` map in `board_versions` (the latest 50 per board are kept).
- Restore does not apply an old Yjs snapshot, because merging an old state into a CRDT keeps the newer changes. Instead it writes new edits so the live document matches the old version: it deletes extra objects, recreates missing ones and resets changed fields. It saves a "Before restore" version first, so a restore can itself be undone.

## Performance and offline

- Only objects inside the visible area (plus a margin) are drawn, and text is hidden when zoomed far out. Updates from Yjs are batched with `requestAnimationFrame`.
- Offline: `y-indexeddb` stores the Yjs document in the browser. Edits made while disconnected are kept and sent when the provider reconnects. Yjs merges them with other people's edits.

## AI facilitator

- Three jobs: summary with action items, cluster selected sticky notes into labelled themes, and text to diagram.
- The API creates a row in `ai_jobs` (status queued) and returns a `job_id` straight away. The job then runs in the background of the server process (`setImmediate`), updating `status` and `progress`. The browser polls `GET /ai/jobs/:jobId` and shows the progress.
- Each job asks Gemini for JSON only, then validates it before touching the board (unknown node ids are dropped, node counts are limited). Bad AI output cannot corrupt the board.
- The result is written with `openDirectConnection` inside one `transact`, so it is a normal Yjs update: it syncs to every browser and is stored like any other edit.
- Undo for everyone: every object the AI creates carries `aiJob`. `POST /ai/jobs/:jobId/undo` deletes those objects. The cluster job also saves the old positions of the notes it moved in `ai_jobs.undo_data`, and undo puts them back. This is a server-side "undo AI change", separate from each user's own `Ctrl+Z`. If someone moved those notes after the AI ran, undo moves them back to their old place.

## Comments, mentions and notifications

- Comments are not stored in the Yjs document. They belong to an object by `object_id` and live in Postgres, so they can be queried per user and the board document stays light.
- Permissions: commenter, editor and owner can write (`requireRole("commenter")`), viewer can only read. Commenters have a read-only WebSocket, which is why comments go through REST.
- Mentions: the server reads `@handle` in the text (handle = start of the email) and only notifies people who are members of that board. A reply notifies the author of the comment it answers.
- The browser polls comments and notifications every 8 seconds.

## Trade-offs

- Sync and API run in one process so REST edits and AI results go through the same live Y.Doc and browsers see them instantly. The downside is that two server instances would need a shared channel such as Redis pub/sub, which is not built.
- The AI job runs inside the sync process instead of a separate worker service. It does not block realtime sync (the Gemini call is async), but a restart can lose a running job. A queue and a separate worker would be the next step.
- Storing every update makes loading slower over time. Compaction fixes this, at the cost of one big merge.
- Versions store full JSON, which is larger than Yjs diffs, so only the latest 50 are kept.
- The role cache makes a role change take up to 10 seconds, in exchange for far fewer database queries.
- The board link carries the token in the URL. This is simple for tests but not safe for real users; a login page with the token kept in memory is the next step.
- Comments and notifications use polling instead of push. It is simpler and good enough, but updates take up to 8 seconds.
- The free Render plan sleeps when idle, so the first request after a pause is slow.

## Not built yet

Export (PNG, SVG, PDF), templates, share links and workspaces, a login page, a separate AI worker with a queue, and the bonus features.