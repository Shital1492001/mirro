import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

const BASE = process.env.BASE ?? "http://localhost:1234";
const WS = BASE.replace(/^http/, "ws") + "/collab";
const CLIENTS = 6;
const PER = 30;

const s = await (await fetch(`${BASE}/api/eval/session`, { method: "POST" })).json();
const tokens = [s.owner_token, s.editor_token];

function connect(i) {
  const doc = new Y.Doc();
  return new Promise((resolve, reject) => {
    const provider = new HocuspocusProvider({
      url: WS,
      name: s.board_id,
      token: tokens[i % 2],
      document: doc,
      WebSocketPolyfill: WebSocket,
      onSynced: () => resolve({ doc, provider }),
      onAuthenticationFailed: () => reject(new Error(`client ${i} auth failed`)),
    });
  });
}

const clients = await Promise.all(Array.from({ length: CLIENTS }, (_, i) => connect(i)));
console.log(`${CLIENTS} clients connected`);

const t0 = Date.now();
await Promise.all(
  clients.map(async ({ doc }, i) => {
    const objects = doc.getMap("objects");
    for (let n = 0; n < PER; n++) {
      const m = new Y.Map();
      m.set("type", "sticky");
      m.set("x", n * 20);
      m.set("y", i * 20);
      m.set("w", 100);
      m.set("h", 100);
      m.set("text", `c${i}-${n}`);
      objects.set(crypto.randomUUID(), m);
      await new Promise((r) => setTimeout(r, Math.random() * 40));
    }
  }),
);
await new Promise((r) => setTimeout(r, 4000));

const want = CLIENTS * PER;
let ok = true;
clients.forEach(({ doc }, i) => {
  const size = doc.getMap("objects").size;
  console.log(`client ${i} sees ${size}/${want}`);
  if (size !== want) ok = false;
});
const list = await (
  await fetch(`${BASE}/api/boards/${s.board_id}/objects`, { headers: { Authorization: `Bearer ${s.viewer_token}` } })
).json();
console.log(`server REST sees ${list.objects.length}/${want} (${Date.now() - t0} ms)`);
if (list.objects.length !== want) ok = false;

clients.forEach(({ provider }) => provider.destroy());
console.log(ok ? "PASSED: no lost edits across 6 clients" : "FAILED");
process.exit(ok ? 0 : 1);