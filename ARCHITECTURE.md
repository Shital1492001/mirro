**# Mirro architecture**



**## Overview**



**Mirro is a realtime collaborative whiteboard. Many users edit one board at once, and changes merge without conflicts using a CRDT (Yjs).**



**## Diagram**



**```**

&#x20;**Browser (React + Yjs)**

&#x20;    **|   WebSocket /collab          REST /api/...**

&#x20;    **v                                   v**

&#x20;**+-------------------------------------------+**

&#x20;**|  apps/sync  (Express + Hocuspocus)        |**

&#x20;**|  - auth (JWT), roles                      |**

&#x20;**|  - Yjs sync over WebSocket                |**

&#x20;**|  - REST endpoints edit the same Y.Doc     |**

&#x20;**+-------------------------------------------+**

&#x20;    **|**

&#x20;    **v**

&#x20;**Postgres (Neon)**

&#x20;  **users, board\_updates (Yjs updates)**



&#x20;**apps/worker (planned): async AI jobs**

**```**



**## Data model**



**Postgres:**



**- `users`: id, email, name, password\_hash**

**- `board\_updates`: id, board\_id, data (binary Yjs update)**



**Yjs document (one per board):**



**- `objects`: Y.Map of object id -> Y.Map with fields type, x, y, w, h, text**



**Planned: `boards`, `board\_members` (board\_id, user\_id, role).**



**## How sync works**



**Each change is a small Yjs update. The server stores every update in `board\_updates` and applies them all in order when a board is opened. Yjs merges updates from different users in any order and gets the same result, so there are no lost edits.**



**Each object is its own Y.Map, so two users changing different fields of the same object do not overwrite each other. If two users change the same field, Yjs picks one deterministically, and every client sees the same winner.**



**## Trade-offs**



**- Sync and API run in one process so REST edits go through the same live Y.Doc and browsers see them instantly. The downside is that scaling needs a shared channel such as Redis.**

**- Storing every update makes loading slower over time. Planned fix: snapshot compaction.**

**- The AI worker will be a separate process, so slow AI calls never block realtime sync.**

