const BASE = process.env.BASE ?? "http://localhost:1234";
const WEB = process.env.WEB ?? "http://localhost:5173";

const session = await (await fetch(`${BASE}/api/eval/session`, { method: "POST" })).json();
const objects = Array.from({ length: 2000 }, (_, i) => ({
  type: ["sticky", "rect", "ellipse"][i % 3],
  x: (i % 50) * 140,
  y: Math.floor(i / 50) * 140,
  w: 120,
  h: 100,
  text: `Note ${i}`,
}));

const t0 = Date.now();
const r = await fetch(`${BASE}/api/boards/${session.board_id}/objects/bulk`, {
  method: "POST",
  headers: { Authorization: `Bearer ${session.editor_token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ objects }),
});
console.log("bulk status", r.status, await r.json(), `${Date.now() - t0} ms`);
console.log(`Open: ${WEB}/?board=${session.board_id}&token=${session.editor_token}`);
console.log(`Board id (for compaction): ${session.board_id}`);
console.log(`Owner token: ${session.owner_token}`);