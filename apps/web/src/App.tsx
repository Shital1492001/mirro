import { useEffect, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

const doc = new Y.Doc();
const objects = doc.getMap<Y.Map<unknown>>("objects");

export default function App() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const provider = new HocuspocusProvider({
      url: "ws://localhost:1234/collab",
      name: new URLSearchParams(location.search).get("board") ?? "",
      token: new URLSearchParams(location.search).get("token") ?? "",
      document: doc,
    });
    const update = () => setCount(objects.size);
    objects.observe(update);
    return () => {
      objects.unobserve(update);
      provider.destroy();
    };
  }, []);

  const add = () => {
    const note = new Y.Map<unknown>();
    note.set("type", "sticky");
    objects.set(crypto.randomUUID(), note);
  };

  return <button onClick={add}>Add sticky ({count})</button>;
}