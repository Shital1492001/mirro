import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { Stage, Layer, Rect, Ellipse, Text, Group, Circle, Arrow } from "react-konva";

type Obj = {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  from?: string;
  to?: string;
};
type Cursor = { id: number; name: string; color: string; x: number; y: number };
type Job = { kind: string; status: string; progress: number; error?: string | null };
type Version = { id: string; label: string; created_at: string; objects: string | number };

const params = new URLSearchParams(location.search);
const BOARD = params.get("board") ?? "";
const TOKEN = params.get("token") ?? "";
const COLORS = ["#e63946", "#2a9d8f", "#6a4c93", "#f77f00", "#1d3557", "#d62828"];
const SYNC_URL: string = import.meta.env.VITE_SYNC_URL ?? "ws://localhost:1234/collab";
const API = SYNC_URL.replace(/^ws/, "http").replace(/\/collab$/, "");
const authHeaders = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };

// point where the line from the centre of `o` towards (tx, ty) leaves its box
function edgePoint(o: Obj, tx: number, ty: number) {
  const cx = o.x + o.w / 2;
  const cy = o.y + o.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const k = Math.min((o.w / 2) / (Math.abs(dx) || 1e-9), (o.h / 2) / (Math.abs(dy) || 1e-9));
  return { x: cx + dx * k, y: cy + dy * k };
}

export default function App() {
  const doc = useRef(new Y.Doc()).current;
  const objectsMap = doc.getMap<Y.Map<unknown>>("objects");
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const undoRef = useRef<Y.UndoManager | null>(null);

  const [objs, setObjs] = useState<Obj[]>([]);
  const [status, setStatus] = useState("connecting");
  const [readOnly, setReadOnly] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight - 40 });
  const [job, setJob] = useState<Job | null>(null);
  const [lastJob, setLastJob] = useState<string | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const loadVersions = async () => {
    const r = await fetch(`${API}/api/boards/${BOARD}/versions`, { headers: authHeaders });
    if (r.ok) setVersions((await r.json()).versions);
  };

  const saveVersion = async () => {
    const label = window.prompt("Version name", "Manual save");
    if (label === null) return;
    await fetch(`${API}/api/boards/${BOARD}/versions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ label }),
    });
    if (showHistory) loadVersions();
  };

  const restoreVersion = async (v: Version) => {
    if (!window.confirm(`Restore "${v.label}"? The current state is saved as a version first.`)) return;
    await fetch(`${API}/api/boards/${BOARD}/versions/${v.id}/restore`, { method: "POST", headers: authHeaders });
    setSelected([]);
    loadVersions();
  };

  useEffect(() => {
    const provider = new HocuspocusProvider({
      url: SYNC_URL,
      name: BOARD,
      token: TOKEN,
      document: doc,
      onStatus: ({ status }) => setStatus(status),
      onAuthenticated: (d: any) => setReadOnly((d.authorizedScope ?? d.scope) === "readonly"),
    });
    providerRef.current = provider;
    undoRef.current = new Y.UndoManager(objectsMap);

    const sync = () => {
      const list: Obj[] = [];
      objectsMap.forEach((m, id) => list.push({ id, ...(m.toJSON() as Omit<Obj, "id">) }));
      setObjs(list);
    };
    objectsMap.observeDeep(sync);
    sync();

    const aw: any = provider.awareness;
    if (aw) {
      aw.setLocalStateField("user", {
        name: "User " + (doc.clientID % 1000),
        color: COLORS[doc.clientID % COLORS.length],
      });
      aw.on("change", () => {
        const list: Cursor[] = [];
        aw.getStates().forEach((s: any, id: number) => {
          if (id !== doc.clientID && s.user && s.cursor) list.push({ id, ...s.user, ...s.cursor });
        });
        setCursors(list);
      });
    }

    const onResize = () => setSize({ w: innerWidth, h: innerHeight - 40 });
    addEventListener("resize", onResize);
    return () => {
      objectsMap.unobserveDeep(sync);
      removeEventListener("resize", onResize);
      undoRef.current?.destroy();
      provider.destroy();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (readOnly) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.shiftKey ? undoRef.current?.redo() : undoRef.current?.undo();
      } else if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        undoRef.current?.redo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected.length) {
        deleteSelected();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [readOnly, selected, objs]);

  const deleteSelected = () => {
    doc.transact(() => {
      selected.forEach((id) => objectsMap.delete(id));
      // connectors attached to a deleted shape go with it
      objs.forEach((o) => {
        if (o.type === "connector" && (selected.includes(o.from ?? "") || selected.includes(o.to ?? ""))) {
          objectsMap.delete(o.id);
        }
      });
    });
    setSelected([]);
  };

  const add = (type: string) => {
    const m = new Y.Map<unknown>();
    const cx = (size.w / 2 - view.x) / view.scale;
    const cy = (size.h / 2 - view.y) / view.scale;
    m.set("type", type);
    m.set("x", cx - 60 + Math.random() * 40);
    m.set("y", cy - 60 + Math.random() * 40);
    m.set("w", 120);
    m.set("h", 120);
    m.set("text", type === "sticky" ? "New note" : "");
    objectsMap.set(crypto.randomUUID(), m);
  };

  const shapesSelected = selected.filter((id) => {
    const o = objs.find((x) => x.id === id);
    return o && o.type !== "connector" && o.type !== "frame";
  });

  const connect = () => {
    if (shapesSelected.length !== 2) return;
    const m = new Y.Map<unknown>();
    m.set("type", "connector");
    m.set("x", 0);
    m.set("y", 0);
    m.set("w", 0);
    m.set("h", 0);
    m.set("from", shapesSelected[0]);
    m.set("to", shapesSelected[1]);
    m.set("text", "");
    objectsMap.set(crypto.randomUUID(), m);
  };

  const move = (id: string, x: number, y: number) => {
    const m = objectsMap.get(id);
    if (!m) return;
    doc.transact(() => {
      m.set("x", x);
      m.set("y", y);
    });
  };

  const resize = (id: string, w: number, h: number) => {
    const m = objectsMap.get(id);
    if (!m) return;
    doc.transact(() => {
      m.set("w", Math.max(40, w));
      m.set("h", Math.max(40, h));
    });
  };

  const editText = (o: Obj) => {
    if (readOnly) return;
    const t = prompt("Text", o.text ?? "");
    if (t !== null) objectsMap.get(o.id)?.set("text", t);
  };

  const runAi = async (kind: "summary" | "cluster" | "diagram") => {
    const ids = selected.filter((id) => objs.find((o) => o.id === id)?.type === "sticky");
    let prompt = "";
    if (kind === "cluster" && ids.length < 2) {
      setJob({ kind, status: "failed", progress: 0, error: "Shift+click 2 or more sticky notes first" });
      return;
    }
    if (kind === "diagram") {
      prompt = window.prompt("Describe the diagram", "draw the architecture of a URL shortener") ?? "";
      if (!prompt.trim()) return;
    }
    setJob({ kind, status: "queued", progress: 0 });
    try {
      const r = await fetch(`${API}/api/boards/${BOARD}/ai/${kind}`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ ids, prompt }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "request failed");
      const jobId: string = body.job_id;
      for (let i = 0; i < 120; i++) {
        await new Promise((res) => setTimeout(res, 1000));
        const s = await fetch(`${API}/api/boards/${BOARD}/ai/jobs/${jobId}`, { headers: authHeaders });
        const j: Job = await s.json();
        setJob(j);
        if (j.status === "done") {
          setLastJob(jobId);
          return;
        }
        if (j.status === "failed") return;
      }
    } catch (e: any) {
      setJob({ kind, status: "failed", progress: 0, error: String(e.message ?? e) });
    }
  };

  const undoAi = async () => {
    if (!lastJob) return;
    await fetch(`${API}/api/boards/${BOARD}/ai/jobs/${lastJob}/undo`, { method: "POST", headers: authHeaders });
    setLastJob(null);
    setJob(null);
  };

  const onWheel = (e: any) => {
    e.evt.preventDefault();
    const stage = e.target.getStage();
    const pointer = stage.getPointerPosition();
    const factor = e.evt.deltaY < 0 ? 1.1 : 1 / 1.1;
    const scale = Math.min(4, Math.max(0.1, view.scale * factor));
    const mx = (pointer.x - view.x) / view.scale;
    const my = (pointer.y - view.y) / view.scale;
    setView({ scale, x: pointer.x - mx * scale, y: pointer.y - my * scale });
  };

  const onMouseMove = (e: any) => {
    const p = e.target.getStage().getRelativePointerPosition();
    if (p) providerRef.current?.setAwarenessField("cursor", { x: p.x, y: p.y });
  };

  const byId = new Map(objs.map((o) => [o.id, o]));
  const connectors = objs.filter((o) => o.type === "connector");
  const shapes = objs
    .filter((o) => o.type !== "connector")
    .sort((a, b) => (a.type === "frame" ? 0 : 1) - (b.type === "frame" ? 0 : 1));
  const busy = job?.status === "queued" || job?.status === "running";

  return (
    <div>
          <div style={{ position: "relative" }}>
        <button disabled={readOnly} onClick={() => add("sticky")}>Sticky</button>
        <button disabled={readOnly} onClick={() => add("rect")}>Rectangle</button>
        <button disabled={readOnly} onClick={() => add("ellipse")}>Ellipse</button>
        <button disabled={readOnly || shapesSelected.length !== 2} onClick={connect}>Connect</button>
        <button disabled={readOnly} onClick={() => undoRef.current?.undo()}>Undo</button>
        <button disabled={readOnly} onClick={() => undoRef.current?.redo()}>Redo</button>
        <button disabled={readOnly || !selected.length} onClick={deleteSelected}>Delete</button>
        <span>|</span>
        <button disabled={readOnly || busy} onClick={() => runAi("summary")}>AI: Summary</button>
        <button disabled={readOnly || busy} onClick={() => runAi("cluster")}>AI: Cluster selected</button>
        <button disabled={readOnly || busy} onClick={() => runAi("diagram")}>AI: Diagram</button>
        <button disabled={readOnly || !lastJob} onClick={undoAi}>Undo AI</button>
        <span>|</span>
        <button disabled={readOnly} onClick={saveVersion}>Save version</button>
        <button onClick={() => { const next = !showHistory; setShowHistory(next); if (next) loadVersions(); }}>History</button>
        {job && (
          <span>
            AI {job.kind}: {job.status}
            {job.status === "running" ? ` ${job.progress}%` : ""}
            {job.error ? ` (${job.error})` : ""}
          </span>
        )}
        <span>
          {status} · {objs.length} objects · {readOnly ? "read-only" : "can edit"}
        </span>
      </div>
      {showHistory && (
        <div style={{ position: "absolute", top: 44, right: 8, zIndex: 10, width: 280, maxHeight: "70vh", overflowY: "auto", background: "#fff", color: "#222", border: "1px solid #999", borderRadius: 6, padding: 8 }}>
          <b>Version history</b>
          {versions.length === 0 && <div style={{ padding: "8px 0" }}>No versions yet</div>}
          {versions.map((v) => (
            <div key={v.id} style={{ borderTop: "1px solid #ddd", marginTop: 6, paddingTop: 6 }}>
              <div>{v.label}</div>
              <div style={{ fontSize: 12, color: "#666" }}>
                {new Date(v.created_at).toLocaleString()} · {v.objects} objects
              </div>
              <button disabled={readOnly} onClick={() => restoreVersion(v)}>Restore</button>
            </div>
          ))}
        </div>
      )}
      <Stage
        width={size.w}
        height={size.h}
        draggable
        x={view.x}
        y={view.y}
        scaleX={view.scale}
        scaleY={view.scale}
        onWheel={onWheel}
        onMouseMove={onMouseMove}
        onMouseDown={(e) => {
          if (e.target === e.target.getStage()) setSelected([]);
        }}
        onDragEnd={(e) => {
          if (e.target === e.target.getStage()) setView({ ...view, x: e.target.x(), y: e.target.y() });
        }}
        style={{ background: "#f5f5f5" }}
      >
        <Layer>
          {shapes.map((o) => {
            const sel = selected.includes(o.id);
            const stroke = sel ? "#1971c2" : "#333";
            const strokeWidth = sel ? 3 : 1;
            return (
              <Group
                key={o.id}
                x={o.x}
                y={o.y}
                draggable={!readOnly}
                onMouseDown={(e) => {
                  if (e.evt.shiftKey) {
                    setSelected((s) => (s.includes(o.id) ? s.filter((x) => x !== o.id) : [...s, o.id]));
                  } else if (!sel) {
                    setSelected([o.id]);
                  }
                }}
                onDragEnd={(e) => {
                  if (e.target !== e.currentTarget) return;
                  move(o.id, e.target.x(), e.target.y());
                }}
                onDblClick={() => editText(o)}
              >
                {o.type === "frame" ? (
                  <>
                    <Rect width={o.w} height={o.h} fill="rgba(80,120,200,0.08)" stroke={sel ? "#1971c2" : "#7a8cc4"} strokeWidth={strokeWidth} dash={[8, 5]} />
                    <Text x={4} y={-22} width={o.w} text={o.text ?? ""} fontSize={16} fontStyle="bold" fill="#2b3a67" />
                  </>
                ) : (
                  <>
                    {o.type === "ellipse" ? (
                      <Ellipse x={o.w / 2} y={o.h / 2} radiusX={o.w / 2} radiusY={o.h / 2} fill="#bde0fe" stroke={stroke} strokeWidth={strokeWidth} />
                    ) : (
                      <Rect width={o.w} height={o.h} fill={o.type === "sticky" ? "#ffe066" : "#caffbf"} stroke={stroke} strokeWidth={strokeWidth} />
                    )}
                    <Text x={8} y={8} width={o.w - 16} height={o.h - 16} ellipsis text={o.text ?? ""} fontSize={o.type === "text" ? 13 : 16} fill="#222" />
                  </>
                )}
                {sel && selected.length === 1 && !readOnly && (
                  <Rect
                    x={o.w - 10}
                    y={o.h - 10}
                    width={14}
                    height={14}
                    fill="#1971c2"
                    draggable
                    onDragStart={(e) => { e.cancelBubble = true; }}
                    onDragMove={(e) => {
                      e.cancelBubble = true;
                      resize(o.id, e.target.x() + 10, e.target.y() + 10);
                    }}
                    onDragEnd={(e) => { e.cancelBubble = true; }}
                  />
                )}
              </Group>
            );
          })}
          {connectors.map((c) => {
            const a = byId.get(c.from ?? "");
            const b = byId.get(c.to ?? "");
            if (!a || !b) return null;
            const p1 = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2);
            const p2 = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2);
            const sel = selected.includes(c.id);
            return (
              <Group key={c.id} onMouseDown={() => setSelected([c.id])}>
                <Arrow
                  points={[p1.x, p1.y, p2.x, p2.y]}
                  stroke={sel ? "#1971c2" : "#444"}
                  fill={sel ? "#1971c2" : "#444"}
                  strokeWidth={sel ? 3 : 2}
                  pointerLength={10}
                  pointerWidth={10}
                  hitStrokeWidth={14}
                />
                {c.text ? (
                  <Text x={(p1.x + p2.x) / 2 - 40} y={(p1.y + p2.y) / 2 - 18} width={80} align="center" text={c.text} fontSize={12} fill="#222" />
                ) : null}
              </Group>
            );
          })}
        </Layer>
        <Layer listening={false}>
          {cursors.map((c) => (
            <Group key={c.id} x={c.x} y={c.y}>
              <Circle radius={5 / view.scale} fill={c.color} />
              <Text x={8 / view.scale} y={4 / view.scale} text={c.name} fontSize={13 / view.scale} fill={c.color} />
            </Group>
          ))}
        </Layer>
      </Stage>
    </div>
  );
}