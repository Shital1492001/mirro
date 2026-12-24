import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { Stage, Layer, Rect, Ellipse, Text, Group } from "react-konva";

type Obj = {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
};

const params = new URLSearchParams(location.search);
const BOARD = params.get("board") ?? "";
const TOKEN = params.get("token") ?? "";

export default function App() {
  const doc = useRef(new Y.Doc()).current;
  const objectsMap = doc.getMap<Y.Map<unknown>>("objects");
  const [objs, setObjs] = useState<Obj[]>([]);
  const [status, setStatus] = useState("connecting");
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight - 40 });

  useEffect(() => {
    const provider = new HocuspocusProvider({
      url: "ws://localhost:1234/collab",
      name: BOARD,
      token: TOKEN,
      document: doc,
      onStatus: ({ status }) => setStatus(status),
    });
    const sync = () => {
      const list: Obj[] = [];
      objectsMap.forEach((m, id) => list.push({ id, ...(m.toJSON() as Omit<Obj, "id">) }));
      setObjs(list);
    };
    objectsMap.observeDeep(sync);
    sync();
    const onResize = () => setSize({ w: innerWidth, h: innerHeight - 40 });
    addEventListener("resize", onResize);
    return () => {
      objectsMap.unobserveDeep(sync);
      removeEventListener("resize", onResize);
      provider.destroy();
    };
  }, []);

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

  const editText = (o: Obj) => {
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

  return (
    <div>
      <div style={{ height: 40, display: "flex", gap: 8, alignItems: "center", padding: "0 8px" }}>
        <button onClick={() => add("sticky")}>Sticky</button>
        <button onClick={() => add("rect")}>Rectangle</button>
        <button onClick={() => add("ellipse")}>Ellipse</button>
        <span>{status} · {objs.length} objects</span>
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
              draggable
              onDragEnd={(e) => move(o.id, e.target.x(), e.target.y())}
              onDblClick={() => editText(o)}
            >
              {o.type === "ellipse" ? (
                <Ellipse x={o.w / 2} y={o.h / 2} radiusX={o.w / 2} radiusY={o.h / 2} fill="#bde0fe" stroke="#333" />
              ) : (
                <Rect width={o.w} height={o.h} fill={o.type === "sticky" ? "#ffe066" : "#caffbf"} stroke="#333" />
              )}
              <Text x={8} y={8} width={o.w - 16} text={o.text ?? ""} fontSize={16} fill="#222" />
            </Group>
          ))}
        </Layer>
      </Stage>
    </div>
  );
}