# Mirro architecture

## Overview

Mirro is a realtime collaborative whiteboard. Many users edit one board at once, and changes merge without conflicts using a CRDT (Yjs).

## Diagram

```
 Browser (React + Yjs)
     |   WebSocket /collab (token)      REST /api/... (Bearer token)
     v                                   v
 +-------------------------------------------+
 |  apps/sync  (Express + Hocuspocus)        |
 |  - auth: bcrypt + JWT                     |
 |  - roles checked from the database        |
 |  - Yjs sync over WebSocket                |
 |  - REST endpoints edit the same Y.Doc     |
 +-------------------------------------------+
     |
     v
 Postgres (Neon)
   users, boards, board_members, board_updates

 apps/worker (planned): async AI jobs
```

## Data model

Postgres:

- `users`: id, email, name, password_hash
- `boards`: id, name, owner_id
- `board_members`: board_id, user_id, role (owner, editor, commenter, viewer)
- `board_updates`: id, board_id, data (binary Yjs update)

Yjs document (one per board):

- `objects`: Y.Map of object id -> Y.Map with fields type, x, y, w, h, text

## Auth and permissions

- Passwords are stored as bcrypt hashes. Login returns a JWT that holds only the user id.
- The role is never stored in the token. On every request the server looks it up in `board_members`, so a client cannot change its own role.
- REST: `requireAuth` checks the token, `requireRole(min)` compares the user's role rank (viewer < commenter < editor < owner) with the minimum needed.
- WebSocket: Hocuspocus `onAuthenticate` runs when a client connects. No token or no membership means the connection is rejected. Viewers and commenters get a read-only connection, so the server ignores their document updates.

## How sync works

Each change is a small Yjs update. The server stores every update in `board_updates` and applies them all in order when a board is opened. Yjs merges updates from different users in any order and gets the same result, so there are no lost edits.

Each object is its own Y.Map, so two users changing different fields of the same object do not overwrite each other. If two users change the same field, Yjs picks one deterministically, and every client sees the same winner.

## Trade-offs

- Sync and API run in one process so REST edits go through the same live Y.Doc and browsers see them instantly. The downside is that scaling needs a shared channel such as Redis.
- Storing every update makes loading slower over time. Planned fix: snapshot compaction.
- The role is read from the database on each request. That costs one query but means a role change takes effect immediately.
- The AI worker will be a separate process, so slow AI calls never block realtime sync.