import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  BookOpen,
  Boxes,
  ChevronRight,
  ClipboardList,
  MessagesSquare,
  PanelLeft,
  Search,
  Store,
  Users,
  X,
  ArrowUpRight,
} from "lucide-react";
import { type Draft, type Run, useStore } from "./data";
import { Board, Create, Detail } from "./Tasks";
import { Team, Memory, Market, Stream } from "./Resources";
import { Lobby } from "./Lobby";
import { DesktopDoctor } from "./DesktopDoctor";
import "./style.css";
import { Desk } from "./Desk";
import "./desk.css";

const desktop =
  new URLSearchParams(location.search).get("desktop") === "1" ||
  Boolean(
    (window as Window & { chrome?: { webview?: unknown } }).chrome?.webview,
  );

const pages = [
  ["任务中心", ClipboardList],
  ["想法大厅", MessagesSquare],
  ["执行动态", Activity],
  ["AI 同事", Users],
  ["团队记忆", BookOpen],
  ["同事市场", Store],
] as const;
const routes = ["tasks", "lobby", "stream", "team", "memory", "market"];
const route = () => routes.indexOf(location.hash.slice(1));
function App() {
  const data = useStore();
  const [page, visit] = useState(route),
    [collapsed, toggle] = useState(false);
  const [search, find] = useState(""),
    input = useRef<HTMLInputElement>(null);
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
  useEffect(() => {
    function nav() {
      visit(route());
      find("");
      open("");
      create(undefined);
      if (matchMedia("(max-width: 850px)").matches) toggle(false);
    }
    function keys(e: KeyboardEvent) {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog")
      ) {
        e.preventDefault();
        input.current?.focus();
      }
      if (e.key === "Escape" && !document.querySelector("dialog")) {
        find("");
        if (innerWidth <= 850) toggle(false);
      }
    }
    addEventListener("hashchange", nav);
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("hashchange", nav);
      removeEventListener("keydown", keys);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const host = document.querySelector("dialog") || document.body;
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
  const common = { data, run, busy, query: search.trim().toLowerCase(), open };
  if (page === -1) return (
    <Desk data={data} run={run} busy={busy} open={open}>
      {task && <Detail key={id} {...common} task={task} close={() => open("")} />}
    </Desk>
  );
  return (
    <div className={"app " + (collapsed ? "toggle" : "")}>
      <button
        className="shade"
        aria-label="关闭导航"
        onClick={() => toggle(false)}
      />
      <aside>
        <div className="brand">
          <svg viewBox="0 0 36 36" width="34" aria-hidden="true">
            <rect width="36" height="36" rx="10" fill="currentColor" />
            <path
              d="M7 13Q8 10 12 10H29L27 14H24L22 23Q22 25 26 24L25 27Q17 29 18 22L20 14H15Q14 25 10 28L7 25Q10 22 11 14H7Z"
              fill="white"
            />
          </svg>
          Pi 工作台
        </div>
        <nav>
          {pages.map(([name, Icon], i) => (
            <div key={name}>
              {(i === 0 || i === 3) && (
                <small>{i ? "团队管理" : "工作空间"}</small>
              )}
              <a
                href={"#" + routes[i]}
                aria-current={page === i ? "page" : undefined}
                onClick={() => {
                  if (innerWidth <= 850) toggle(false);
                }}
              >
                <Icon />
                {name}
                {i === 0 && data.ready && <span>{data.tasks.length}</span>}
              </a>
            </div>
          ))}
        </nav>
        <div className="bottom">
          <a href="#desk">返回操作台 <ArrowUpRight size={15} /></a>
          <a href="/legacy">
            原版工作台 <ArrowUpRight size={15} />
          </a>
          <div>
            <i className={data.sync === "实时同步中" ? "online" : ""} />
            {data.sync}
          </div>
        </div>
      </aside>
      <main>
        <header className="top">
          <button
            className="icon"
            aria-label="切换导航"
            onClick={() => toggle(!collapsed)}
          >
            <PanelLeft size={19} />
          </button>
          <span className="crumb">
            <Boxes size={16} />
            工作台 <ChevronRight size={14} />
          </span>
          <strong>{pages[page][0]}</strong>
          <div className="search">
            <Search size={17} />
            <input
              ref={input}
              value={search}
              onChange={(e) => find(e.target.value)}
              placeholder={
                "搜索" +
                ["任务", "讨论", "动态", "同事", "记忆", "市场"][page] +
                "…"
              }
              aria-label="搜索"
            />
            {search ? (
              <button aria-label="清除搜索" onClick={() => find("")}>
                <X size={16} />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>
          <span className="self" title="本地工作空间">
            Pi
          </span>
        </header>
        <div className="workspace" key={page}>
          {desktop && page === 0 && <DesktopDoctor />}
          {data.health && data.health.status !== "healthy" && (
            <p className="warning">
              {data.health.bannerText || "模型通道不稳定，正在自动恢复。"}
            </p>
          )}
          {data.sync === "正在重连" && (
            <p className="warning">与工作台服务的连接已中断，正在自动重连。</p>
          )}
          {data.failure ? (
            <p className="warning" role="alert">
              {data.failure} <button className="link" onClick={data.reconnect}>重新连接</button>
            </p>
          ) : !data.ready && data.sync !== "正在重连" && (
            <p role="status">正在读取工作台数据…</p>
          )}
          {data.ready && (
            <>
              {data.backendMode === "go-only" && (
                <p className="warning" role="status">
                  纯 Go 模式 · 当前显示只读快照。可运行本机检测，编辑任务请切换到混合模式。
                </p>
              )}
              {page === 0 && <Board {...common} create={() => create({})} />}
              {page === 1 && <Lobby {...common} create={create} />}
              {page === 2 && <Stream {...common} />}
              {page === 3 && <Team {...common} />}
              {page === 4 && <Memory {...common} />}
              {page === 5 && <Market {...common} />}
            </>
          )}
        </div>
      </main>
      {draft && (
        <Create {...common} draft={draft} close={() => create(undefined)} />
      )}
      {task && (
        <Detail key={id} {...common} task={task} close={() => open("")} />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
