import { Server } from "@hocuspocus/server";
import pg from "pg";
import * as Y from "yjs";

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

await db.query(`CREATE TABLE IF NOT EXISTS board_updates (
  id BIGSERIAL PRIMARY KEY,
  board_id TEXT NOT NULL,
  data BYTEA NOT NULL
)`);

const server = new Server({
  port: Number(process.env.PORT) || 1234,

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

server.listen();