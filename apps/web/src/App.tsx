import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { Stage, Layer, Rect, Ellipse, Text, Group, Circle } from "react-konva";

type Obj = { id: string; type: string; x: number; y: number; w: number; h: number; text?: string };
type Cursor = { id: number; name: string; color: string; x: number; y: number };

const params = new URLSearchParams(location.search);
const BOARD = params.get("board") ?? "";
const TOKEN = params.get("token") ?? "";
const COLORS = ["#e63946", "#2a9d8f", "#6a4c93", "#f77f00", "#1d3557", "#d62828"];

export default function App() {
  const doc = useRef(new Y.Doc()).current;
  const objectsMap = doc.getMap<Y.Map<unknown>>("objects");
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const undoRef = useRef<Y.UndoManager | null>(null);

  const [objs, setObjs] = useState<Obj[]>([]);
  const [status, setStatus] = useState("connecting");
  const [readOnly, setReadOnly] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight - 40 });

  useEffect(() => {
    const provider = new HocuspocusProvider({
      url: import.meta.env.VITE_SYNC_URL ?? "ws://localhost:1234/collab",
      name: BOARD,
      token: TOKEN,
      document: doc,
      onStatus: ({ status }) => setStatus(status),
      onAuthenticated: (d: any) =>
        setReadOnly((d.authorizedScope ?? d.scope) === "readonly"),
    });
    providerRef.current = provider;

    // undo/redo: only this user's own edits are tracked
    undoRef.current = new Y.UndoManager(objectsMap);

    const sync = () => {
      const list: Obj[] = [];
      objectsMap.forEach((m, id) => list.push({ id, ...(m.toJSON() as Omit<Obj, "id">) }));
      setObjs(list);
    };
    objectsMap.observeDeep(sync);
    sync();

    // live cursors through Yjs awareness
    const aw: any = provider.awareness;
    if (aw) {
      aw.setLocalStateField("user", {
        name: "User " + (doc.clientID % 1000),
        color: COLORS[doc.clientID % COLORS.length],
      });
      const onAw = () => {
        const list: Cursor[] = [];
        aw.getStates().forEach((s: any, id: number) => {
          if (id !== doc.clientID && s.user && s.cursor) list.push({ id, ...s.user, ...s.cursor });
        });
        setCursors(list);
      };
      aw.on("change", onAw);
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

  // keyboard: undo, redo, delete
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
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected) {
        objectsMap.delete(selected);
        setSelected(null);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [readOnly, selected]);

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

  return (
    <div>
      <div style={{ height: 40, display: "flex", gap: 8, alignItems: "center", padding: "0 8px" }}>
        <button disabled={readOnly} onClick={() => add("sticky")}>Sticky</button>
        <button disabled={readOnly} onClick={() => add("rect")}>Rectangle</button>
        <button disabled={readOnly} onClick={() => add("ellipse")}>Ellipse</button>
        <button disabled={readOnly} onClick={() => undoRef.current?.undo()}>Undo</button>
        <button disabled={readOnly} onClick={() => undoRef.current?.redo()}>Redo</button>
        <button disabled={readOnly || !selected} onClick={() => { objectsMap.delete(selected!); setSelected(null); }}>
          Delete
        </button>
        <span>
          {status} · {objs.length} objects · {readOnly ? "read-only" : "can edit"}
        </span>
      </div>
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
          if (e.target === e.target.getStage()) setSelected(null);
        }}
        onDragEnd={(e) => {
          if (e.target === e.target.getStage()) {
            setView({ ...view, x: e.target.x(), y: e.target.y() });
          }
        }}
        style={{ background: "#f5f5f5" }}
      >
        <Layer>
          {objs.map((o) => (
            <Group
              key={o.id}
              x={o.x}
              y={o.y}
              draggable={!readOnly}
              onMouseDown={() => setSelected(o.id)}
              onDragEnd={(e) => {
                if (e.target !== e.currentTarget) return;
                move(o.id, e.target.x(), e.target.y());
              }}
              onDblClick={() => editText(o)}
            >
              {o.type === "ellipse" ? (
                <Ellipse
                  x={o.w / 2}
                  y={o.h / 2}
                  radiusX={o.w / 2}
                  radiusY={o.h / 2}
                  fill="#bde0fe"
                  stroke={selected === o.id ? "#1971c2" : "#333"}
                  strokeWidth={selected === o.id ? 3 : 1}
                />
              ) : (
                <Rect
                  width={o.w}
                  height={o.h}
                  fill={o.type === "sticky" ? "#ffe066" : "#caffbf"}
                  stroke={selected === o.id ? "#1971c2" : "#333"}
                  strokeWidth={selected === o.id ? 3 : 1}
                />
              )}
              <Text x={8} y={8} width={o.w - 16} text={o.text ?? ""} fontSize={16} fill="#222" />
              {selected === o.id && !readOnly && (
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
          ))}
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