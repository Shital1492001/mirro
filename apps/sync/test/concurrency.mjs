const BASE = process.env.BASE ?? "http://localhost:1234";
const WORKERS = 6;
const PER_WORKER = 50;

const s = await (await fetch(`${BASE}/api/eval/session`, { method: "POST" })).json();
const tokens = [s.owner_token, s.editor_token];
const post = (token, body) =>
  fetch(`${BASE}/api/boards/${s.board_id}/objects`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const t0 = Date.now();
const failures = [];
await Promise.all(
  Array.from({ length: WORKERS }, async (_, w) => {
    for (let i = 0; i < PER_WORKER; i++) {
      const r = await post(tokens[w % 2], { type: "sticky", x: i * 10, y: w * 10, w: 100, h: 100, text: `w${w}-${i}` });
      if (!r.ok) failures.push(`w${w}-${i} -> ${r.status}`);
    }
  }),
);

const list = await (
  await fetch(`${BASE}/api/boards/${s.board_id}/objects`, { headers: { Authorization: `Bearer ${s.viewer_token}` } })
).json();
const texts = new Set(list.objects.map((o) => o.text));
const missing = [];
for (let w = 0; w < WORKERS; w++) for (let i = 0; i < PER_WORKER; i++) if (!texts.has(`w${w}-${i}`)) missing.push(`w${w}-${i}`);

console.log(`created ${list.objects.length} objects in ${Date.now() - t0} ms, request failures: ${failures.length}, missing: ${missing.length}`);
if (failures.length || missing.length || list.objects.length !== WORKERS * PER_WORKER) {
  console.error("FAILED", failures.slice(0, 5), missing.slice(0, 5));
  process.exit(1);
}
console.log("PASSED: no lost edits");