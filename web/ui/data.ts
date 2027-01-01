import { useEffect, useState } from "react";
import type { McpTaskRecord, WorkbenchEvent } from "../../src/mcp/task-store";
import type { BotProfile, AcpPreset } from "../../src/blackboard/bot-store";
import type { LobbyTopic, LobbyMessage } from "../../src/lobby/lobby-store";
import type { MemorySnapshot } from "../../src/memory/types";
import type { MarketplaceSnapshot } from "../../src/marketplace/types";

export type { ProjectRecord as Project, ProjectMember } from "../../src/blackboard/project-store";
import type { ProjectRecord } from "../../src/blackboard/project-store";
import type { TelemetryDashboardSnapshot, TelemetryEvent } from "../../src/telemetry/types";
export type Task = McpTaskRecord;
export type Bot = BotProfile;
export type Draft = Partial<NonNullable<LobbyMessage["taskDraft"]>> & {
  sourceLobby?: { topicId: string; messageId: string };
  projectId?: string;
  targetBotId?: string;
  cwd?: string;
};
export const modes = {
  "team-collab": "智能组队",
  "rd-pipeline": "研发接力",
  "prd-review": "PRD 评审",
  review: "代码审查",
  "code-and-verify": "编码验收",
};
export const statuses = {
  QUEUED: "排队中",
  RUNNING: "进行中",
  IN_REVIEW: "待验收",
  DONE: "已完成",
  FAILED: "执行失败",
  ABORTED: "已中止",
  PAUSED_INFRA: "通道暂停",
};
export function taskStatusLabel(t: Task): string {
  if (
    t.status === "IN_REVIEW" &&
    (t.currentStage === "needs_arbitration" || !!t.breakerReason?.trim())
  ) {
    return "待决策";
  }
  return statuses[t.status];
}
export function stepStatusLabel(s?: string): string {
  switch ((s || "").toLowerCase()) {
    case "done":
    case "completed":
    case "ok":
      return "已完成";
    case "running":
    case "in_progress":
      return "执行中";
    case "error":
    case "failed":
      return "异常";
    case "pending":
    case "queued":
      return "待处理";
    case "skipped":
      return "已跳过";
    default:
      return "处理中";
  }
}
export function prStatusLabel(s?: string): string {
  switch ((s || "").toLowerCase()) {
    case "pending":
      return "待审核";
    case "merged":
    case "approved":
      return "已合入";
    case "rejected":
      return "已驳回";
    default:
      return s || "未知";
  }
}
export function healthLabel(s?: string): string {
  switch ((s || "").toLowerCase()) {
    case "healthy":
      return "正常";
    case "degraded":
      return "波动";
    case "unhealthy":
      return "异常";
    default:
      return "未知";
  }
}
export function backendModeLabel(m?: string): string {
  return m === "go-only" ? "只读预览" : "完整读写模式";
}
export const title = (t: Task) =>
  t.title || t.requirement?.slice(0, 45) || t.taskId;
export function fullTime(s: string): string {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "--";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
export function time(s: string): string {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "--";
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  if (diffMs < 60_000) return "刚刚";
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 86_400_000;
  if (d.getTime() >= todayStart) {
    return `${Math.floor(diffMin / 60)} 小时前`;
  }
  if (d.getTime() >= yesterdayStart) {
    return `昨天 ${hm}`;
  }
  const diffDays = Math.floor((todayStart - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000);
  if (diffDays < 7) return `${diffDays} 天前`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}
export const relativeTime = time;
export const urlId = encodeURIComponent;
export async function checkResponse(res: Response) {
  if (res.ok) return;
  if (res.status === 401) throw Error("会话无效或已过期，请重新打开 Guse。");
  if (res.status === 403) throw Error("访问被拒绝，请从受信任的 Guse 入口打开。");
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
export interface DetectedEngine {
  id: string;
  command: string;
  args: string[];
  source: "local" | "cache" | "cli" | "download" | "missing" | "builtin";
  available: boolean;
  version?: string;
}

export function engineStatus(e: DetectedEngine) {
  const version = e.version ? " " + e.version : "";
  switch (e.source) {
    case "builtin": return e.available ? "密钥待验证" : "未配置有效密钥";
    case "local": return "本机已安装" + version;
    case "cache": return "已缓存" + version;
    case "cli": return e.available ? "已安装 CLI · 需适配器" : "已安装 CLI · 缺少 npx";
    case "download": return "可按需下载";
    case "missing": return e.command === "npx" ? "缺少 npx" : "未检测到";
  }
}

export function useEngineDetection(enabled: boolean) {
  const [engines, setEngines] = useState<DetectedEngine[]>([]);
  const [checking, setChecking] = useState(enabled);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setChecking(true);
    setError("");
    fetch("/api/acp/engines", { signal: controller.signal, cache: "no-store" })
      .then(async res => {
        await checkResponse(res);
        const result = await res.json();
        if (!controller.signal.aborted) setEngines(result.engines);
      })
      .catch(e => {
        if (!controller.signal.aborted) {
          setEngines([]);
          setError(e.message || "检测失败");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [enabled, attempt]);
  return { engines, checking, error, refresh: () => retry(n => n + 1) };
}

interface Store {
  backendMode?: string;
  projects: ProjectRecord[];
  telemetry?: Partial<TelemetryDashboardSnapshot> & { events?: TelemetryEvent[] };
  overview?: {
    service?: {
      projectRoot?: string;
      model?: string;
      primaryModel?: string;
      executor?: string;
    };
  };
  health?: { status: string; bannerText?: string };
  tasks: Task[];
  bots: Bot[];
  topics: LobbyTopic[];
  memories?: MemorySnapshot;
  marketplace?: MarketplaceSnapshot;
  acpPresets: AcpPreset[];
}
const initial: Store = { projects: [], tasks: [], bots: [], topics: [], acpPresets: [] };
function update(s: Store, e: WorkbenchEvent): Store {
  switch (e.type) {
    case "projects_update":
      return { ...s, projects: e.projects };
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
      const fallback = "实时连接已断开，请检查 Guse 服务。";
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
      setSync(d.backendMode === "go-only" ? "只读预览" : "实时同步中");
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
    for (const key of ["memories", "marketplace", "topics", "telemetry", "projects"]) {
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
  function setProjects(projects: ProjectRecord[]) {
    set(s => ({ ...s, projects }));
  }
  return { ...data, sync, ready, failure, reconnect, setProjects };
}
export type Data = ReturnType<typeof useStore>;
export type Run = (
  action: () => Promise<unknown>,
  success?: string,
) => Promise<void>;
