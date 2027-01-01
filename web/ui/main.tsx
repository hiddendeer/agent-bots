import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Draft, type Run, useStore } from "./data";
import { Create, Detail } from "./Tasks";
import { Desk, type View } from "./Desk";
import "./style.css";
import "./desk.css";
import "./office.css";

const subviews: Exclude<View, "desk">[] = [
  "tasks",
  "stream",
  "team",
  "office",
  "memory",
  "market",
];
const readView = (): View => {
  const hash = location.hash.slice(1);
  if (hash === "lobby" || hash === "desk") return "desk";
  return subviews.includes(hash as Exclude<View, "desk">)
    ? (hash as Exclude<View, "desk">)
    : "desk";
};

function App() {
  const data = useStore();
  const [view, setView] = useState<View>(readView);
  const [draft, create] = useState<Draft>(),
    [id, open] = useState("");
  const [busy, lock] = useState(false),
    pending = useRef(false);
  const [notice, notify] = useState<{ message: string; error?: boolean }>();
  const run: Run = async (fn, message) => {
    if (pending.current) return;
    pending.current = true;
    lock(true);
    try {
      await fn();
      if (message) notify({ message });
    } catch (e) {
      notify({
        message: e instanceof Error ? e.message : String(e),
        error: true,
      });
    } finally {
      pending.current = false;
      lock(false);
    }
  };
  const navigate = (next: View) => {
    const hash = next === "desk" ? "#desk" : "#" + next;
    if (location.hash !== hash) location.hash = hash;
    setView(next);
    open("");
    create(undefined);
  };
  useEffect(() => {
    if (!location.hash) history.replaceState(null, "", "#desk");
    function onHash() {
      setView(readView());
      open("");
      create(undefined);
    }
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const host = document.querySelector("dialog[open]") || document.body;
    const el = document.createElement("div");
    el.className = "notice" + (notice.error ? " bad" : "");
    el.role = "alert";
    el.textContent = notice.message;
    host.append(el);
    const timer = setTimeout(() => notify(undefined), 4500);
    return () => {
      clearTimeout(timer);
      el.remove();
    };
  }, [notice]);
  const task = data.tasks.find((t) => t.taskId === id);
  const common = { data, run, busy, query: "", open };
  return (
    <Desk
      data={data}
      run={run}
      busy={busy}
      view={view}
      navigate={navigate}
      open={open}
      create={create}
    >
      {draft && (
        <Create {...common} draft={draft} close={() => create(undefined)} />
      )}
      {task && (
        <Detail key={id} {...common} task={task} close={() => open("")} />
      )}
    </Desk>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
