import { Hocuspocus } from "@hocuspocus/server";
import express from "express";
import expressWs from "express-ws";
import pg from "pg";
import * as Y from "yjs";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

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

const JWT_SECRET = process.env.JWT_SECRET!;

const hocuspocus = new Hocuspocus({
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

app.ws("/collab", (ws, req) => {
  hocuspocus.handleConnection(ws, req);
});

const port = Number(process.env.PORT) || 1234;
app.listen(port, () => console.log(`Server running on port ${port}`));