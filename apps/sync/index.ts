import { Hocuspocus } from "@hocuspocus/server";
import express from "express";
import expressWs from "express-ws";
import pg from "pg";
import * as Y from "yjs";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";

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
    const { rows } = await db.query(
      "SELECT data FROM board_updates WHERE board_id = $1 ORDER BY id",
      [documentName],
    );
    for (const row of rows) Y.applyUpdate(document, row.data);
  },

  async onChange({ documentName, update }) {
    await db.query(
      "INSERT INTO board_updates (board_id, data) VALUES ($1, $2)",
      [documentName, Buffer.from(update)],
    );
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

async function getRole(boardId: string, userId: string): Promise<Role | null> {
  const { rows } = await db.query(
    "SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2",
    [boardId, userId],
  );
  return rows[0]?.role ?? null;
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
app.use(express.json());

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

async function withObjects<T>(
  boardId: string,
  fn: (objects: Y.Map<Y.Map<unknown>>) => T,
): Promise<T> {
  const conn = await hocuspocus.openDirectConnection(boardId, {});
  try {
    let result!: T;
    await conn.transact((doc) => {
      result = fn(doc.getMap("objects") as Y.Map<Y.Map<unknown>>);
    });
    return result;
  } finally {
    await conn.disconnect();
  }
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

app.post("/api/boards/:boardId/ai/jobs/:jobId/undo", requireAuth, requireRole("editor"), async (req, res) => {
  const jobId = String(req.params.jobId);
  const removed = await withObjects(String(req.params.boardId), (objects) => {
    const ids: string[] = [];
    objects.forEach((o, id) => {
      if (o.get("aiJob") === jobId) ids.push(id);
    });
    ids.forEach((id) => objects.delete(id));
    return ids.length;
  });
  res.json({ removed });
});

const port = Number(process.env.PORT) || 1234;
app.listen(port, () => console.log(`Server running on port ${port}`));