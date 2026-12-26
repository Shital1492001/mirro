import { Hocuspocus } from "@hocuspocus/server";
import express from "express";
import expressWs from "express-ws";
import pg from "pg";
import * as Y from "yjs";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import cors from "cors";

type Role = "owner" | "editor" | "commenter" | "viewer";
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await db.query(`CREATE TABLE IF NOT EXISTS board_updates (
  id BIGSERIAL PRIMARY KEY,
  board_id TEXT NOT NULL,
  data BYTEA NOT NULL
)`);

await db.query(`CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL
)`);

await db.query(`CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id BIGINT NOT NULL REFERENCES users(id)
)`);

await db.query(`CREATE TABLE IF NOT EXISTS board_members (
  board_id TEXT NOT NULL REFERENCES boards(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (board_id, user_id)
)`);

const JWT_SECRET = process.env.JWT_SECRET!;

const pendingWrites = new Map<string, Set<Promise<unknown>>>();
const hocuspocus = new Hocuspocus({
async onAuthenticate({ token, documentName, connectionConfig }) {
    const userId = userIdFromToken(token);
    if (!userId) throw new Error("login required");
    const role = await getRole(documentName, userId);
    if (!role) throw new Error("no access to this board");
    if (RANK[role] < RANK.editor) connectionConfig.readOnly = true;
    return { userId, role };
  },

   async onLoadDocument({ documentName, document }) {
    const waiting = pendingWrites.get(documentName);
    if (waiting) await Promise.allSettled([...waiting]);
    const { rows } = await db.query(
      "SELECT data FROM board_updates WHERE board_id = $1 ORDER BY id",
      [documentName],
    );
    for (const row of rows) Y.applyUpdate(document, row.data);
  },

  async onChange({ documentName, update }) {
    const write = db.query("INSERT INTO board_updates (board_id, data) VALUES ($1, $2)", [
      documentName,
      Buffer.from(update),
    ]);
    let set = pendingWrites.get(documentName);
    if (!set) {
      set = new Set();
      pendingWrites.set(documentName, set);
    }
    set.add(write);
    try {
      await write;
    } finally {
      set.delete(write);
      if (set.size === 0 && pendingWrites.get(documentName) === set) pendingWrites.delete(documentName);
    }
  },
});

function userIdFromToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { userId: string };
    return String(payload.userId);
  } catch {
    return null;
  }
}

function bearer(req: Request): string {
  const h = req.headers.authorization ?? "";
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const userId = userIdFromToken(bearer(req));
  if (!userId) return res.status(401).json({ error: "login required" });
  (req as any).userId = userId;
  next();
}

const roleCache = new Map<string, { role: Role; at: number }>();

async function getRole(boardId: string, userId: string): Promise<Role | null> {
  const key = `${boardId}:${userId}`;
  const hit = roleCache.get(key);
  if (hit && Date.now() - hit.at < 10_000) return hit.role;
  const { rows } = await db.query(
    "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
    [boardId, userId],
  );
  const role: Role | null = rows[0]?.role ?? null;
  if (role) roleCache.set(key, { role, at: Date.now() });
  return role;
}
function requireRole(min: Role) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const role = await getRole(String(req.params.boardId), (req as any).userId);
    if (!role) return res.status(403).json({ error: "no access to this board" });
    if (RANK[role] < RANK[min]) return res.status(403).json({ error: `needs ${min} role` });
    (req as any).role = role;
    next();
  };
}


const { app } = expressWs(express());
app.use(cors());
app.use(express.json({ limit: "5mb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/auth/signup", async (req, res) => {
  const { email, name, password } = req.body ?? {};
  if (!email || !name || !password || password.length < 6) {
    return res.status(400).json({ error: "email, name and password (6+ chars) required" });
  }
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await db.query(
      "INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id",
      [email.toLowerCase(), name, hash],
    );
    const token = jwt.sign({ userId: rows[0].id }, JWT_SECRET, { expiresIn: "7d" });
    res.json({ token, name });
  } catch {
    res.status(409).json({ error: "email already registered" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body ?? {};
  const { rows } = await db.query(
    "SELECT id, name, password_hash FROM users WHERE email = $1",
    [String(email ?? "").toLowerCase()],
  );
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(password ?? ""), user.password_hash))) {
    return res.status(401).json({ error: "invalid email or password" });
  }
  const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, name: user.name });
});

app.post("/api/boards", requireAuth, async (req, res) => {
  const userId = (req as any).userId;
  const id = crypto.randomUUID();
  const name = String(req.body?.name ?? "Untitled board");
  await db.query("INSERT INTO boards (id, name, owner_id) VALUES ($1, $2, $3)", [id, name, userId]);
  await db.query("INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'owner')", [id, userId]);
  res.json({ id, name });
});

app.get("/api/boards", requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT b.id, b.name, m.role FROM boards b
     JOIN board_members m ON m.board_id = b.id WHERE m.user_id = $1`,
    [(req as any).userId],
  );
  res.json({ boards: rows });
});

// temporary: proves role checks work
app.get("/api/boards/:boardId/whoami", requireAuth, requireRole("viewer"), (req, res) => {
  res.json({ role: (req as any).role });
});

app.post("/api/boards/:boardId/test-write", requireAuth, requireRole("editor"), (_req, res) => {
  res.json({ ok: true });
});

app.ws("/collab", (ws, req) => {
  hocuspocus.handleConnection(ws, req);
});

const OBJECT_TYPES = ["sticky", "rect", "ellipse", "text", "connector", "frame"];

const directConns = new Map<string, { conn: Promise<any>; last: number }>();

function getDirectConn(boardId: string) {
  let e = directConns.get(boardId);
  if (!e) {
    const conn = hocuspocus.openDirectConnection(boardId, {});
    conn.catch(() => directConns.delete(boardId));
    e = { conn, last: Date.now() };
    directConns.set(boardId, e);
  }
  e.last = Date.now();
  return e.conn;
}

// close board connections that nobody used for 60 seconds
setInterval(async () => {
  for (const [id, e] of directConns) {
    if (Date.now() - e.last > 60_000) {
      directConns.delete(id);
      try {
        await (await e.conn).disconnect();
      } catch {}
    }
  }
}, 15_000);

async function withObjects<T>(
  boardId: string,
  fn: (objects: Y.Map<Y.Map<unknown>>) => T,
): Promise<T> {
  const conn = await getDirectConn(boardId);
  let result!: T;
  await conn.transact((doc: Y.Doc) => {
    result = fn(doc.getMap("objects") as Y.Map<Y.Map<unknown>>);
  });
  return result;
}
app.get("/api/boards/:boardId/objects", requireAuth, requireRole("viewer"), async (req, res) => {
  const list = await withObjects(String(req.params.boardId), (objects) => {
    const out: unknown[] = [];
    objects.forEach((obj, id) => out.push({ id, ...obj.toJSON() }));
    return out;
  });
  res.json({ objects: list });
});

app.post("/api/boards/:boardId/objects", requireAuth, requireRole("editor"), async (req, res) => {
  const body = req.body ?? {};
  if (!OBJECT_TYPES.includes(body.type)) {
    return res.status(400).json({ error: "invalid type" });
  }
  const id = crypto.randomUUID();
  await withObjects(String(req.params.boardId), (objects) => {
    const obj = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(body)) if (k !== "id") obj.set(k, v);
    objects.set(id, obj);
  });
  res.json({ id });
});

app.patch("/api/boards/:boardId/objects/:id", requireAuth, requireRole("editor"), async (req, res) => {
  const body = req.body ?? {};
  const found = await withObjects(String(req.params.boardId), (objects) => {
    const obj = objects.get(String(req.params.id));
    if (!obj) return false;
    for (const [k, v] of Object.entries(body)) if (k !== "id") obj.set(k, v);
    return true;
  });
  if (!found) return res.status(404).json({ error: "object not found" });
  res.json({ ok: true });
});

if (process.env.ENABLE_EVAL === "true") {
  app.post("/api/eval/session", async (_req, res) => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const roles: Role[] = ["owner", "editor", "commenter", "viewer"];
    const hash = await bcrypt.hash(crypto.randomUUID(), 4);
    const boardId = crypto.randomUUID();
    const tokens: Record<string, string> = {};
    let ownerId = "";

    for (const role of roles) {
      const { rows } = await db.query(
        "INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id",
        [`eval-${role}-${suffix}@example.com`, `Eval ${role}`, hash],
      );
      const userId = String(rows[0].id);
      tokens[`${role}_token`] = jwt.sign({ userId }, JWT_SECRET, { expiresIn: "1d" });
      if (role === "owner") {
        ownerId = userId;
        await db.query("INSERT INTO boards (id, name, owner_id) VALUES ($1, $2, $3)", [boardId, "Eval board", ownerId]);
      }
      await db.query(
        "INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, $3)",
        [boardId, userId, role],
      );
    }
    res.json({ board_id: boardId, ...tokens });
  });
}

await db.query(`CREATE TABLE IF NOT EXISTS ai_jobs (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INT NOT NULL DEFAULT 0,
  error TEXT
)`);

await db.query("ALTER TABLE ai_jobs ADD COLUMN IF NOT EXISTS undo_data JSONB");

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? "gemini-2.5-flash";

async function askGemini(prompt: string): Promise<any> {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY not set");
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
  );
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data: any = await r.json();
  return JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}");
}

async function updateJob(id: string, status: string, progress: number, error?: string) {
  await db.query("UPDATE ai_jobs SET status=$2, progress=$3, error=$4 WHERE id=$1", [
    id, status, progress, error ?? null,
  ]);
}

async function runSummary(boardId: string, jobId: string) {
  await updateJob(jobId, "running", 10);
  const notes = await withObjects(boardId, (objects) => {
    const out: { type: string; text: string }[] = [];
    objects.forEach((o) => {
      const text = String(o.get("text") ?? "").trim();
      if (text && !o.get("aiJob")) out.push({ type: String(o.get("type")), text });
    });
    return out;
  });
  if (notes.length === 0) throw new Error("board has no text to summarise");

  await updateJob(jobId, "running", 30);
  const result = await askGemini(
    `You facilitate a team whiteboard. Here are the notes as JSON: ${JSON.stringify(notes)}\n` +
      `Return JSON only: {"summary": "3-5 sentences", "action_items": ["short imperative item", ...]}`,
  );

  await updateJob(jobId, "running", 80);
  const items: string[] = Array.isArray(result.action_items) ? result.action_items : [];
  const text =
    `AI summary\n\n${result.summary ?? ""}\n\nAction items:\n` + items.map((i) => `- ${i}`).join("\n");
  await withObjects(boardId, (objects) => {
    let maxX = 0;
    let minY = 0;
    objects.forEach((o) => {
      maxX = Math.max(maxX, Number(o.get("x") ?? 0) + Number(o.get("w") ?? 0));
      minY = Math.min(minY, Number(o.get("y") ?? 0));
    });
    const m = new Y.Map<unknown>();
    m.set("type", "text");
    m.set("x", maxX + 60);
    m.set("y", minY);
    m.set("w", 360);
    m.set("h", 300);
    m.set("text", text);
    m.set("aiJob", jobId);
    objects.set(crypto.randomUUID(), m);
  });
  await updateJob(jobId, "done", 100);
}

app.post("/api/boards/:boardId/ai/summary", requireAuth, requireRole("editor"), async (req, res) => {
  const boardId = String(req.params.boardId);
  const jobId = crypto.randomUUID();
  await db.query(
    "INSERT INTO ai_jobs (id, board_id, kind, status, progress) VALUES ($1, $2, 'summary', 'queued', 0)",
    [jobId, boardId],
  );
  res.json({ job_id: jobId });
  setImmediate(() => {
    runSummary(boardId, jobId).catch((e) => updateJob(jobId, "failed", 0, String(e.message ?? e)));
  });
});

app.get("/api/boards/:boardId/ai/jobs/:jobId", requireAuth, requireRole("viewer"), async (req, res) => {
  const { rows } = await db.query(
    "SELECT id, kind, status, progress, error FROM ai_jobs WHERE id = $1 AND board_id = $2",
    [req.params.jobId, req.params.boardId],
  );
  if (!rows[0]) return res.status(404).json({ error: "job not found" });
  res.json(rows[0]);
});

async function runCluster(boardId: string, jobId: string, ids: string[]) {
  await updateJob(jobId, "running", 10);
  const notes = await withObjects(boardId, (objects) => {
    const out: { id: string; text: string }[] = [];
    for (const id of ids) {
      const o = objects.get(id);
      if (o && o.get("type") === "sticky") out.push({ id, text: String(o.get("text") ?? "") });
    }
    return out;
  });
  if (notes.length < 2) throw new Error("select at least 2 sticky notes");

  await updateJob(jobId, "running", 30);
  const result = await askGemini(
    `Group these whiteboard sticky notes into 2 to 6 themes. Notes: ${JSON.stringify(
      notes.map((n, i) => ({ i, text: n.text })),
    )}\nReturn JSON only: {"themes":[{"label":"short theme name","notes":[note indexes]}]}. ` +
      `Every note index must appear in exactly one theme.`,
  );

  await updateJob(jobId, "running", 70);
  const used = new Set<number>();
  const themes: { label: string; ids: string[] }[] = [];
  for (const t of Array.isArray(result.themes) ? result.themes : []) {
    const tids: string[] = [];
    for (const i of Array.isArray(t.notes) ? t.notes : []) {
      if (Number.isInteger(i) && notes[i] && !used.has(i)) {
        used.add(i);
        tids.push(notes[i].id);
      }
    }
    if (tids.length) themes.push({ label: String(t.label ?? "Theme").slice(0, 60), ids: tids });
  }
  const rest = notes.filter((_, i) => !used.has(i)).map((n) => n.id);
  if (rest.length) themes.push({ label: "Other", ids: rest });

  const moved: Record<string, { x: number; y: number }> = {};
  await withObjects(boardId, (objects) => {
    let minX = Infinity;
    let maxY = 0;
    objects.forEach((o) => {
      minX = Math.min(minX, Number(o.get("x") ?? 0));
      maxY = Math.max(maxY, Number(o.get("y") ?? 0) + Number(o.get("h") ?? 0));
    });
    if (!isFinite(minX)) minX = 0;
    const top = maxY + 80;
    themes.forEach((theme, col) => {
      const fx = minX + col * 240;
      const frame = new Y.Map<unknown>();
      frame.set("type", "frame");
      frame.set("x", fx);
      frame.set("y", top);
      frame.set("w", 200);
      frame.set("h", 60 + theme.ids.length * 140);
      frame.set("text", theme.label);
      frame.set("aiJob", jobId);
      objects.set(crypto.randomUUID(), frame);
      theme.ids.forEach((id, k) => {
        const o = objects.get(id);
        if (!o) return;
        moved[id] = { x: Number(o.get("x") ?? 0), y: Number(o.get("y") ?? 0) };
        o.set("x", fx + 40);
        o.set("y", top + 50 + k * 140);
      });
    });
  });
  await db.query("UPDATE ai_jobs SET undo_data = $2 WHERE id = $1", [jobId, JSON.stringify({ moved })]);
  await updateJob(jobId, "done", 100);
}

app.post("/api/boards/:boardId/ai/cluster", requireAuth, requireRole("editor"), async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (ids.length < 2) return res.status(400).json({ error: "select at least 2 sticky notes" });
  const boardId = String(req.params.boardId);
  const jobId = crypto.randomUUID();
  await db.query(
    "INSERT INTO ai_jobs (id, board_id, kind, status, progress) VALUES ($1, $2, 'cluster', 'queued', 0)",
    [jobId, boardId],
  );
  res.json({ job_id: jobId });
  setImmediate(() => {
    runCluster(boardId, jobId, ids).catch((e) => updateJob(jobId, "failed", 0, String(e.message ?? e)));
  });
});

app.post("/api/boards/:boardId/ai/jobs/:jobId/undo", requireAuth, requireRole("editor"), async (req, res) => {
  const boardId = String(req.params.boardId);
  const jobId = String(req.params.jobId);
  const { rows } = await db.query("SELECT undo_data FROM ai_jobs WHERE id = $1 AND board_id = $2", [jobId, boardId]);
  if (!rows[0]) return res.status(404).json({ error: "job not found" });
  const moved: Record<string, { x: number; y: number }> = rows[0].undo_data?.moved ?? {};
  const removed = await withObjects(boardId, (objects) => {
    for (const [id, pos] of Object.entries(moved)) {
      const o = objects.get(id);
      if (o) {
        o.set("x", pos.x);
        o.set("y", pos.y);
      }
    }
    const ids: string[] = [];
    objects.forEach((o, id) => {
      if (o.get("aiJob") === jobId) ids.push(id);
    });
    ids.forEach((id) => objects.delete(id));
    return ids.length;
  });
  res.json({ removed });
});

async function runDiagram(boardId: string, jobId: string, prompt: string) {
  await updateJob(jobId, "running", 10);
  const result = await askGemini(
    `Turn this request into a diagram: "${prompt}"\n` +
      `Return JSON only: {"nodes":[{"id":"short_id","label":"short label","shape":"rect"|"ellipse"}],` +
      `"edges":[{"from":"node id","to":"node id","label":"optional short label"}]}. ` +
      `Use 3 to 12 nodes. Edges must use existing node ids.`,
  );

  await updateJob(jobId, "running", 60);
  const nodes: { id: string; label: string; shape?: string }[] = (
    Array.isArray(result.nodes) ? result.nodes : []
  )
    .filter((n: any) => n && typeof n.id === "string" && n.label)
    .slice(0, 15);
  if (nodes.length < 2) throw new Error("AI returned no usable diagram");
  const known = new Set(nodes.map((n) => n.id));
  const edges: { from: string; to: string; label?: string }[] = (
    Array.isArray(result.edges) ? result.edges : []
  )
    .filter((e: any) => known.has(e?.from) && known.has(e?.to) && e.from !== e.to)
    .slice(0, 30);

  // layers: nodes with no incoming edge start at 0, others follow their parents
  const layer = new Map<string, number>();
  const hasIncoming = new Set(edges.map((e) => e.to));
  const queue = nodes.filter((n) => !hasIncoming.has(n.id)).map((n) => n.id);
  if (!queue.length) queue.push(nodes[0].id);
  queue.forEach((id) => layer.set(id, 0));
  for (let i = 0; i < queue.length; i++) {
    for (const e of edges) {
      if (e.from === queue[i] && !layer.has(e.to)) {
        layer.set(e.to, layer.get(queue[i])! + 1);
        queue.push(e.to);
      }
    }
  }
  nodes.forEach((n) => {
    if (!layer.has(n.id)) layer.set(n.id, 0);
  });

  await withObjects(boardId, (objects) => {
    let minX = Infinity;
    let maxY = 0;
    objects.forEach((o) => {
      minX = Math.min(minX, Number(o.get("x") ?? 0));
      maxY = Math.max(maxY, Number(o.get("y") ?? 0) + Number(o.get("h") ?? 0));
    });
    if (!isFinite(minX)) minX = 0;
    const rows = new Map<number, number>();
    const objId = new Map<string, string>();
    for (const n of nodes) {
      const l = layer.get(n.id)!;
      const row = rows.get(l) ?? 0;
      rows.set(l, row + 1);
      const m = new Y.Map<unknown>();
      m.set("type", n.shape === "ellipse" ? "ellipse" : "rect");
      m.set("x", minX + l * 240);
      m.set("y", maxY + 80 + row * 150);
      m.set("w", 160);
      m.set("h", 90);
      m.set("text", String(n.label).slice(0, 60));
      m.set("aiJob", jobId);
      const id = crypto.randomUUID();
      objects.set(id, m);
      objId.set(n.id, id);
    }
    for (const e of edges) {
      const c = new Y.Map<unknown>();
      c.set("type", "connector");
      c.set("x", 0);
      c.set("y", 0);
      c.set("w", 0);
      c.set("h", 0);
      c.set("from", objId.get(e.from));
      c.set("to", objId.get(e.to));
      c.set("text", String(e.label ?? "").slice(0, 40));
      c.set("aiJob", jobId);
      objects.set(crypto.randomUUID(), c);
    }
  });
  await updateJob(jobId, "done", 100);
}

app.post("/api/boards/:boardId/ai/diagram", requireAuth, requireRole("editor"), async (req, res) => {
  const prompt = String(req.body?.prompt ?? "").trim().slice(0, 500);
  if (!prompt) return res.status(400).json({ error: "prompt required" });
  const boardId = String(req.params.boardId);
  const jobId = crypto.randomUUID();
  await db.query(
    "INSERT INTO ai_jobs (id, board_id, kind, status, progress) VALUES ($1, $2, 'diagram', 'queued', 0)",
    [jobId, boardId],
  );
  res.json({ job_id: jobId });
  setImmediate(() => {
    runDiagram(boardId, jobId, prompt).catch((e) => updateJob(jobId, "failed", 0, String(e.message ?? e)));
  });
});

await db.query(`CREATE TABLE IF NOT EXISTS board_versions (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  objects JSONB NOT NULL
)`);
await db.query("CREATE INDEX IF NOT EXISTS board_updates_board_idx ON board_updates (board_id, id)");

async function snapshotObjects(boardId: string) {
  return withObjects(boardId, (objects) => {
    const out: Record<string, unknown> = {};
    objects.forEach((o, id) => {
      out[id] = o.toJSON();
    });
    return out;
  });
}

async function saveVersion(boardId: string, label: string) {
  const id = crypto.randomUUID();
  const objects = await snapshotObjects(boardId);
  await db.query("INSERT INTO board_versions (id, board_id, label, objects) VALUES ($1, $2, $3, $4)", [
    id, boardId, label, JSON.stringify(objects),
  ]);
  await db.query(
    `DELETE FROM board_versions WHERE board_id = $1 AND id NOT IN
       (SELECT id FROM board_versions WHERE board_id = $1 ORDER BY created_at DESC LIMIT 50)`,
    [boardId],
  );
  return { id, objects: Object.keys(objects).length };
}

// merge all stored updates of a board into one row
async function compactBoard(boardId: string): Promise<{ merged: number }> {
  const client = await db.connect();
  try {
    const { rows: m } = await client.query("SELECT max(id) AS max FROM board_updates WHERE board_id = $1", [boardId]);
    const maxId = m[0]?.max;
    if (!maxId) return { merged: 0 };
    const { rows } = await client.query(
      "SELECT data FROM board_updates WHERE board_id = $1 AND id <= $2 ORDER BY id",
      [boardId, maxId],
    );
    if (rows.length < 2) return { merged: 0 };
    const doc = new Y.Doc();
    for (const r of rows) Y.applyUpdate(doc, r.data);
    const merged = Y.encodeStateAsUpdate(doc);
    await client.query("BEGIN");
    await client.query("DELETE FROM board_updates WHERE board_id = $1 AND id <= $2", [boardId, maxId]);
    await client.query("INSERT INTO board_updates (board_id, data) VALUES ($1, $2)", [boardId, Buffer.from(merged)]);
    await client.query("COMMIT");
    return { merged: rows.length };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

setInterval(async () => {
  try {
    const { rows } = await db.query(
      "SELECT board_id FROM board_updates GROUP BY board_id HAVING count(*) > 200",
    );
    for (const r of rows) {
      const { merged } = await compactBoard(r.board_id);
      if (merged > 0) await saveVersion(r.board_id, "Auto (after compaction)");
    }
  } catch (e) {
    console.error("compaction failed", e);
  }
}, 5 * 60 * 1000);

app.post("/api/boards/:boardId/compact", requireAuth, requireRole("owner"), async (req, res) => {
  res.json(await compactBoard(String(req.params.boardId)));
});

app.post("/api/boards/:boardId/versions", requireAuth, requireRole("editor"), async (req, res) => {
  const label = String(req.body?.label ?? "Manual save").slice(0, 80);
  res.json(await saveVersion(String(req.params.boardId), label));
});

app.get("/api/boards/:boardId/versions", requireAuth, requireRole("viewer"), async (req, res) => {
  const { rows } = await db.query(
    `SELECT v.id, v.label, v.created_at,
            (SELECT count(*) FROM jsonb_object_keys(v.objects)) AS objects
     FROM board_versions v WHERE v.board_id = $1 ORDER BY v.created_at DESC LIMIT 50`,
    [req.params.boardId],
  );
  res.json({ versions: rows });
});

app.post("/api/boards/:boardId/versions/:versionId/restore", requireAuth, requireRole("editor"), async (req, res) => {
  const boardId = String(req.params.boardId);
  const { rows } = await db.query("SELECT objects FROM board_versions WHERE id = $1 AND board_id = $2", [
    req.params.versionId, boardId,
  ]);
  if (!rows[0]) return res.status(404).json({ error: "version not found" });
  const target: Record<string, Record<string, unknown>> = rows[0].objects;

  await saveVersion(boardId, "Before restore"); // so a restore can itself be undone

  await withObjects(boardId, (objects) => {
    const gone: string[] = [];
    objects.forEach((_o, id) => {
      if (!(id in target)) gone.push(id);
    });
    gone.forEach((id) => objects.delete(id));
    for (const [id, fields] of Object.entries(target)) {
      let o = objects.get(id);
      if (!o) {
        o = new Y.Map<unknown>();
        objects.set(id, o);
      }
      for (const k of Array.from(o.keys())) if (!(k in fields)) o.delete(k);
      for (const [k, v] of Object.entries(fields)) if (o.get(k) !== v) o.set(k, v);
    }
  });
  res.json({ ok: true });
});

await db.query(`CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  parent_id TEXT,
  author_id BIGINT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
await db.query("CREATE INDEX IF NOT EXISTS comments_board_idx ON comments (board_id, created_at)");

await db.query(`CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  board_id TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
await db.query("CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at)");

function handleOf(email: string) {
  return email.split("@")[0].toLowerCase();
}

app.get("/api/boards/:boardId/members", requireAuth, requireRole("viewer"), async (req, res) => {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, m.role FROM board_members m
     JOIN users u ON u.id = m.user_id WHERE m.board_id = $1 ORDER BY u.name`,
    [req.params.boardId],
  );
  res.json({
    me: { role: (req as any).role },
    members: rows.map((r) => ({ id: String(r.id), name: r.name, handle: handleOf(r.email), role: r.role })),
  });
});

app.get("/api/boards/:boardId/comments", requireAuth, requireRole("viewer"), async (req, res) => {
  const { rows } = await db.query(
    `SELECT c.id, c.object_id, c.parent_id, c.body, c.resolved, c.created_at, u.name AS author
     FROM comments c JOIN users u ON u.id = c.author_id
     WHERE c.board_id = $1 ORDER BY c.created_at`,
    [req.params.boardId],
  );
  res.json({ comments: rows });
});

app.post("/api/boards/:boardId/comments", requireAuth, requireRole("commenter"), async (req, res) => {
  const boardId = String(req.params.boardId);
  const userId = (req as any).userId as string;
  let objectId = String(req.body?.object_id ?? "").trim();
  const body = String(req.body?.body ?? "").trim().slice(0, 2000);
  const parentId = req.body?.parent_id ? String(req.body.parent_id) : null;
  if (!body || (!objectId && !parentId)) {
    return res.status(400).json({ error: "body and object_id (or parent_id) required" });
  }

  let parentAuthor: string | null = null;
  if (parentId) {
    const { rows } = await db.query("SELECT author_id, object_id FROM comments WHERE id = $1 AND board_id = $2", [
      parentId, boardId,
    ]);
    if (!rows[0]) return res.status(404).json({ error: "parent comment not found" });
    parentAuthor = String(rows[0].author_id);
    objectId = rows[0].object_id; // a reply always stays on the same object
  }

  const id = crypto.randomUUID();
  await db.query(
    "INSERT INTO comments (id, board_id, object_id, parent_id, author_id, body) VALUES ($1, $2, $3, $4, $5, $6)",
    [id, boardId, objectId, parentId, userId, body],
  );

  // who gets a notification: replied-to author, and anyone @mentioned (board members only)
  const { rows: members } = await db.query(
    "SELECT u.id, u.email FROM board_members m JOIN users u ON u.id = m.user_id WHERE m.board_id = $1",
    [boardId],
  );
  const byHandle = new Map<string, string>(members.map((m) => [handleOf(m.email), String(m.id)]));
  const notify = new Map<string, string>();
  if (parentAuthor && parentAuthor !== userId) notify.set(parentAuthor, "reply");
  for (const m of body.matchAll(/@([A-Za-z0-9._-]+)/g)) {
    const uid = byHandle.get(m[1].replace(/[._-]+$/, "").toLowerCase());
    if (uid && uid !== userId) notify.set(uid, "mention");
  }
  for (const [uid, kind] of notify) {
    await db.query(
      "INSERT INTO notifications (id, user_id, board_id, comment_id, kind) VALUES ($1, $2, $3, $4, $5)",
      [crypto.randomUUID(), uid, boardId, id, kind],
    );
  }
  res.json({ id });
});

app.post("/api/boards/:boardId/comments/:commentId/resolve", requireAuth, requireRole("commenter"), async (req, res) => {
  const resolved = req.body?.resolved !== false;
  const r = await db.query("UPDATE comments SET resolved = $3 WHERE id = $1 AND board_id = $2", [
    req.params.commentId, req.params.boardId, resolved,
  ]);
  if (!r.rowCount) return res.status(404).json({ error: "comment not found" });
  res.json({ ok: true });
});

app.get("/api/notifications", requireAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT n.id, n.kind, n.is_read, n.created_at, n.board_id, b.name AS board_name,
            c.body, c.object_id, u.name AS author
     FROM notifications n
     JOIN comments c ON c.id = n.comment_id
     JOIN users u ON u.id = c.author_id
     JOIN boards b ON b.id = n.board_id
     WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 50`,
    [(req as any).userId],
  );
  res.json({ notifications: rows, unread: rows.filter((r) => !r.is_read).length });
});

app.post("/api/notifications/read", requireAuth, async (req, res) => {
  await db.query("UPDATE notifications SET is_read = true WHERE user_id = $1", [(req as any).userId]);
  res.json({ ok: true });
});

app.post("/api/boards/:boardId/objects/bulk", requireAuth, requireRole("editor"), async (req, res) => {
  const items: any[] = Array.isArray(req.body?.objects) ? req.body.objects.slice(0, 5000) : [];
  let count = 0;
  await withObjects(String(req.params.boardId), (objects) => {
    for (const body of items) {
      if (!OBJECT_TYPES.includes(body?.type)) continue;
      const obj = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(body)) if (k !== "id") obj.set(k, v);
      objects.set(crypto.randomUUID(), obj);
      count++;
    }
  });
  res.json({ count });
});

const port = Number(process.env.PORT) || 1234;
app.listen(port, () => console.log(`Server running on port ${port}`));