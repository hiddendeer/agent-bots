import { useEffect, useState } from "react";
import type { McpTaskRecord, WorkbenchEvent } from "../../src/mcp/task-store";
import type { BotProfile, AcpPreset } from "../../src/blackboard/bot-store";
import type { LobbyTopic, LobbyMessage } from "../../src/lobby/lobby-store";
import type { MemorySnapshot } from "../../src/memory/types";
import type { MarketplaceSnapshot } from "../../src/marketplace/types";

export type Task = McpTaskRecord;
export type Bot = BotProfile;
export type Draft = Partial<NonNullable<LobbyMessage["taskDraft"]>> & {
  sourceLobby?: { topicId: string; messageId: string };
};
export const modes = {
  "team-collab": "智能组队",
  "rd-pipeline": "研发接力",
  "prd-review": "PRD 评审",
  review: "代码审查",
  "code-and-verify": "编码验收",
};
export const statuses = {
  QUEUED: "待处理",
  RUNNING: "执行中",
  IN_REVIEW: "待验收",
  DONE: "已完成",
  FAILED: "失败",
  ABORTED: "已中止",
  PAUSED_INFRA: "等待恢复",
};
export const title = (t: Task) =>
  t.title || t.requirement?.slice(0, 45) || t.taskId;
export const time = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
export const urlId = encodeURIComponent;
export async function checkResponse(res: Response) {
  if (res.ok) return;
  if (res.status === 401) throw Error("会话无效或已过期，请重新打开工作台。");
  if (res.status === 403) throw Error("访问被拒绝，请从受信任的工作台入口打开。");
  const body = await res.json().catch(() => null);
  if (res.status === 503 && body?.code === "NODE_BACKEND_DISABLED") {
    throw Error("纯 Go 模式暂不支持此操作，请切换到混合模式。");
  }
  throw Error(body?.error || "请求失败 " + res.status);
}

export async function api<T = unknown>(
  path: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const res = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await checkResponse(res);
  return res.json();
}
interface Store {
  backendMode?: string;
  health?: { status: string; bannerText?: string };
  tasks: Task[];
  bots: Bot[];
  topics: LobbyTopic[];
  memories?: MemorySnapshot;
  marketplace?: MarketplaceSnapshot;
  acpPresets: AcpPreset[];
}
const initial: Store = { tasks: [], bots: [], topics: [], acpPresets: [] };
function update(s: Store, e: WorkbenchEvent): Store {
  switch (e.type) {
    case "task_update":
      return {
        ...s,
        tasks: [e.task, ...s.tasks.filter((t) => t.taskId !== e.task.taskId)],
      };
    case "task_deleted":
      return { ...s, tasks: s.tasks.filter((t) => t.taskId !== e.taskId) };
    case "text_delta":
      return {
        ...s,
        tasks: s.tasks.map((t) =>
          t.taskId === e.taskId ? { ...t, streamPreview: e.preview } : t,
        ),
      };
    case "bots_update":
      return { ...s, bots: e.bots };
  }
}
export function useStore() {
  const [data, set] = useState(initial);
  const [sync, setSync] = useState("连接中");
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const stream = new EventSource("/api/events");
    stream.onerror = async () => {
      if (stream.readyState !== EventSource.CLOSED) {
        setSync("正在重连");
        return;
      }
      // EventSource 不暴露 HTTP 状态。只在永久断开时检查一次同源响应。
      setSync("已断开");
      setReady(false);
      const fallback = "实时连接已断开，请检查工作台服务。";
      try {
        const res = await fetch("/api/events", {
          headers: { Accept: "text/event-stream" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        await checkResponse(res);
        await res.body?.cancel();
        setFailure(fallback);
      } catch (e) {
        if (!controller.signal.aborted)
          setFailure(e instanceof Error && e.name === "Error" ? e.message : fallback);
      }
    };
    stream.addEventListener("snapshot", (event) => {
      const d = JSON.parse(event.data);
      set({
        ...initial,
        ...d,
        health: d.overview.health,
        bots: d.overview.bots,
        topics: d.lobby.topics,
      });
      setSync(d.backendMode === "go-only" ? "纯 Go 快照" : "实时同步中");
      setReady(true);
    });
    stream.addEventListener("system_health", (event) => {
      const { health } = JSON.parse(event.data);
      set((s) => ({ ...s, health }));
    });
    for (const name of [
      "task_update",
      "task_deleted",
      "text_delta",
      "bots_update",
    ]) {
      stream.addEventListener(name, (e) =>
        set((s) => update(s, { ...JSON.parse(e.data), type: name })),
      );
    }
    for (const key of ["memories", "marketplace", "topics"]) {
      stream.addEventListener(
        (key === "topics" ? "lobby" : key) + "_update",
        (e) => {
          const payload = JSON.parse(e.data);
          if (payload[key]) set((s) => ({ ...s, [key]: payload[key] }));
        },
      );
    }
    return () => {
      controller.abort();
      stream.close();
    };
  }, [attempt]);
  function reconnect() {
    setFailure("");
    setSync("连接中");
    retry((n) => n + 1);
  }
  return { ...data, sync, ready, failure, reconnect };
}
export type Data = ReturnType<typeof useStore>;
export type Run = (
  action: () => Promise<unknown>,
  success?: string,
) => Promise<void>;
