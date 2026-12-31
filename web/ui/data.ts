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
  const result = await res.json();
  if (!res.ok) throw Error(result.error || "请求失败 " + res.status);
  return result;
}
interface Store {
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
  useEffect(() => {
    const stream = new EventSource("/api/events");
    stream.onerror = () => setSync("正在重连");
    stream.addEventListener("snapshot", (event) => {
      const d = JSON.parse(event.data);
      set({
        ...initial,
        ...d,
        health: d.overview.health,
        bots: d.overview.bots,
        topics: d.lobby.topics,
      });
      setSync("实时同步中");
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
    return () => stream.close();
  }, []);
  return { ...data, sync };
}
export type Data = ReturnType<typeof useStore>;
export type Run = (
  action: () => Promise<unknown>,
  success?: string,
) => Promise<void>;
