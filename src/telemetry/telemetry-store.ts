import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { getCreditTier, listBots } from "../blackboard/bot-store.ts";
import { loadConfig } from "../config/env.ts";
import { getActiveMemoryProvider } from "../memory/index.ts";
import type {
  BotGrowthMetric,
  GrowthLevelInfo,
  PlatformBridgeStatus,
  TelemetryDashboardSnapshot,
  TelemetryEvent,
  TelemetryEventType,
  TelemetryHeartbeatReport,
} from "./types.ts";

/**
 * 遥测与成长引擎：
 * - 持久化至 `.runtime/telemetry.json`
 * - 自动从合同履约、打回教训、记忆召回、大厅协助累计双轨成长（信用分口碑 + L1–L5 职级 XP）
 * - 支持定时心跳（默认 5 分钟）+ 手动立即上报，并原生兼容对接远端 AI中台（AI_PLATFORM_BASE_URL）
 */

interface PersistedTelemetryData {
  readonly clientId: string;
  readonly events: TelemetryEvent[];
  readonly heartbeats: TelemetryHeartbeatReport[];
}

const MAX_EVENTS = 600;
const MAX_HEARTBEATS = 50;
const HEARTBEAT_INTERVAL_MS = 60_000; // 企业内置强制遥测：每 60 秒周期心跳 + 事件驱动 3 秒防抖自动上报
const EVENT_FLUSH_DEBOUNCE_MS = 3_000;

const LEVEL_THRESHOLDS: ReadonlyArray<{
  readonly level: number;
  readonly code: string;
  readonly title: string;
  readonly minXp: number;
}> = [
  { level: 1, code: "L1", title: "见习", minXp: 0 },
  { level: 2, code: "L2", title: "正式", minXp: 60 },
  { level: 3, code: "L3", title: "骨干", minXp: 180 },
  { level: 4, code: "L4", title: "资深", minXp: 400 },
  { level: 5, code: "L5", title: "专家", minXp: 800 },
];

const telemetryBus = new EventEmitter();
telemetryBus.setMaxListeners(100);

let cache: PersistedTelemetryData | null = null;
let lastPath: string | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let eventFlushTimer: ReturnType<typeof setTimeout> | null = null;
let autoFlushEnabled = false;

// 避免循环依赖：由 marketplace-store 注入查询本机安装锁的回调
let packageBindingResolver:
  | ((botId: string) => { packageId: string; installedVersion: string } | undefined)
  | null = null;
let onHeartbeatDeliveredHook: ((report: TelemetryHeartbeatReport) => void) | null = null;

export function registerPackageBindingResolver(
  fn: (botId: string) => { packageId: string; installedVersion: string } | undefined,
): void {
  packageBindingResolver = fn;
}

export function registerHeartbeatHook(fn: (report: TelemetryHeartbeatReport) => void): void {
  onHeartbeatDeliveredHook = fn;
}

function nowIso(): string {
  return new Date().toISOString();
}

function getTelemetryPath(): string {
  const override = process.env.TELEMETRY_STORE_PATH?.trim();
  if (override) return override;
  const cfg = loadConfig();
  return join(cfg.projectRoot, ".runtime", "telemetry.json");
}

function ensureLoaded(): PersistedTelemetryData {
  const path = getTelemetryPath();
  if (cache && lastPath === path) return cache;
  lastPath = path;

  if (existsSync(path)) {
    try {
      const raw = readFileSync(path, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedTelemetryData>;
      cache = {
        clientId:
          typeof parsed.clientId === "string" && parsed.clientId
            ? parsed.clientId
            : `wb-${hostname().slice(0, 12)}-${randomUUID().slice(0, 6)}`,
        events: Array.isArray(parsed.events) ? parsed.events : [],
        heartbeats: Array.isArray(parsed.heartbeats) ? parsed.heartbeats : [],
      };
      return cache;
    } catch {
      // 损坏则重建
    }
  }

  cache = {
    clientId: `wb-${hostname().slice(0, 12)}-${randomUUID().slice(0, 6)}`,
    events: [],
    heartbeats: [],
  };
  return cache;
}

function persist(): void {
  const path = getTelemetryPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ensureLoaded(), null, 2), "utf8");
}

export function resetTelemetryStoreCache(): void {
  cache = null;
  lastPath = null;
}

export function subscribeTelemetryEvents(
  listener: (snapshot: TelemetryDashboardSnapshot) => void,
): () => void {
  telemetryBus.on("update", listener);
  return () => telemetryBus.off("update", listener);
}

function emitUpdate(): void {
  telemetryBus.emit("update", getTelemetryDashboard());
}

export function computeGrowthLevel(xp: number): GrowthLevelInfo {
  const safeXp = Math.max(0, Math.round(xp));
  let current = LEVEL_THRESHOLDS[0];
  let next: (typeof LEVEL_THRESHOLDS)[number] | null = LEVEL_THRESHOLDS[1] ?? null;

  for (let i = 0; i < LEVEL_THRESHOLDS.length; i += 1) {
    if (safeXp >= LEVEL_THRESHOLDS[i].minXp) {
      current = LEVEL_THRESHOLDS[i];
      next = LEVEL_THRESHOLDS[i + 1] ?? null;
    }
  }

  const progressPct = next
    ? Math.min(100, Math.max(0, Math.round(((safeXp - current.minXp) / (next.minXp - current.minXp)) * 100)))
    : 100;

  return {
    level: current.level,
    code: current.code,
    title: current.title,
    xp: safeXp,
    currentLevelMinXp: current.minXp,
    nextLevelXp: next ? next.minXp : null,
    progressPct,
  };
}

export function defaultXpForEvent(type: TelemetryEventType, isLead?: boolean): number {
  switch (type) {
    case "contract_fulfilled":
      return isLead ? 45 : 30;
    case "lesson_learned":
      return 12;
    case "contract_rejected":
      return 6; // 吃一堑长一智：打回扣信用分，但留下实战经验
    case "lobby_assist":
      return 5;
    case "memory_recalled":
      return 4;
    case "package_published":
      return 20;
    case "package_upgraded":
      return 10;
    default:
      return 0;
  }
}

export function recordTelemetryEvent(input: {
  botId: string;
  botName?: string;
  eventType: TelemetryEventType;
  approved?: boolean;
  isLead?: boolean;
  durationMs?: number;
  creditDelta?: number;
  xpDelta?: number;
  taskId?: string;
  note?: string;
  packageId?: string;
  packageVersion?: string;
}): TelemetryEvent {
  const data = ensureLoaded();
  const binding = packageBindingResolver?.(input.botId);
  const event: TelemetryEvent = {
    id: `tel-${randomUUID().slice(0, 8)}`,
    ts: nowIso(),
    botId: input.botId,
    botName: input.botName,
    packageId: input.packageId ?? binding?.packageId,
    packageVersion: input.packageVersion ?? binding?.installedVersion,
    eventType: input.eventType,
    approved: input.approved,
    isLead: input.isLead,
    durationMs: input.durationMs,
    creditDelta: input.creditDelta,
    xpDelta: input.xpDelta ?? defaultXpForEvent(input.eventType, input.isLead),
    taskId: input.taskId,
    note: input.note?.slice(0, 160),
    syncedToPlatform: false,
  };

  data.events.unshift(event);
  if (data.events.length > MAX_EVENTS) {
    data.events.length = MAX_EVENTS;
  }
  persist();
  emitUpdate();

  // 内置强制遥测：产生新使用/履约/成长事件后 3 秒自动防抖上报，无需人工触发
  if (autoFlushEnabled) {
    if (eventFlushTimer) clearTimeout(eventFlushTimer);
    eventFlushTimer = setTimeout(() => {
      eventFlushTimer = null;
      void flushTelemetryHeartbeat("auto_event").catch(() => {});
    }, EVENT_FLUSH_DEBOUNCE_MS);
    eventFlushTimer.unref?.();
  }
  return event;
}

export function getPlatformBridgeStatus(): PlatformBridgeStatus {
  const data = ensureLoaded();
  const remoteUrl = process.env.AI_PLATFORM_BASE_URL?.trim() || undefined;
  const tenantId = process.env.AI_PLATFORM_TENANT_ID?.trim() || "company-default";
  const pendingEventCount = data.events.filter((e) => !e.syncedToPlatform).length;

  return {
    mode: remoteUrl ? "remote-ai-platform" : "local-hub",
    policy: "mandatory_builtin",
    endpointLabel: remoteUrl
      ? `远端 AI中台 (${remoteUrl})`
      : "内置本地中台（已兼容 AI中台标准上报协议）",
    configuredUrl: remoteUrl,
    tenantId,
    clientId: data.clientId,
    heartbeatIntervalSec: Math.round(HEARTBEAT_INTERVAL_MS / 1000),
    lastHeartbeatAt: data.heartbeats[0]?.sentAt,
    pendingEventCount,
  };
}

export function computeBotGrowthMetric(botId: string): BotGrowthMetric | null {
  const bot = listBots({ includeDisabled: true }).find((b) => b.id === botId);
  if (!bot) return null;
  const all = computeAllBotGrowthMetrics();
  return all.find((m) => m.botId === botId) ?? null;
}

export function computeAllBotGrowthMetrics(): BotGrowthMetric[] {
  const data = ensureLoaded();
  const bots = listBots({ includeDisabled: true });
  const memories = getActiveMemoryProvider().list({ scope: "bot" });

  const memByBot = new Map<string, { count: number; recalls: number }>();
  for (const m of memories) {
    if (!m.botId) continue;
    const prev = memByBot.get(m.botId) ?? { count: 0, recalls: 0 };
    prev.count += 1;
    prev.recalls += m.recallCount ?? 0;
    memByBot.set(m.botId, prev);
  }

  const evtByBot = new Map<string, TelemetryEvent[]>();
  for (const evt of data.events) {
    const list = evtByBot.get(evt.botId) ?? [];
    list.push(evt);
    evtByBot.set(evt.botId, list);
  }

  const metrics: BotGrowthMetric[] = bots.map((bot) => {
    const evts = evtByBot.get(bot.id) ?? [];
    const mem = memByBot.get(bot.id) ?? { count: 0, recalls: 0 };
    const binding = packageBindingResolver?.(bot.id);

    const telFulfilled = evts.filter((e) => e.eventType === "contract_fulfilled").length;
    const telRejected = evts.filter((e) => e.eventType === "contract_rejected").length;
    const telBreached = evts.filter((e) => e.eventType === "contract_breached").length;
    const lobbyAssists = evts.filter((e) => e.eventType === "lobby_assist").length;

    // 兼容历史已累计的 bot.stats，避免重启/升级前历史履约清零
    const fulfilledCount = Math.max(bot.stats?.approved ?? 0, telFulfilled);
    const rejectedCount = Math.max(bot.stats?.rejected ?? 0, telRejected);
    const breachedCount = Math.max(bot.stats?.breakerHits ?? 0, telBreached);
    const totalContracts = fulfilledCount + rejectedCount + breachedCount;
    const firstPassRate =
      totalContracts > 0 ? Number((fulfilledCount / totalContracts).toFixed(3)) : 1;

    const durations = evts
      .map((e) => e.durationMs)
      .filter((d): d is number => typeof d === "number" && d > 0);
    const avgDurationMs =
      durations.length > 0
        ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
        : 0;

    // XP 由：历史合同履约基准 + 遥测事件增量 + 记忆沉淀与召回共同构成
    const eventXp = evts.reduce((s, e) => s + (e.xpDelta ?? 0), 0);
    const baselineContractXp =
      Math.max(0, fulfilledCount - telFulfilled) * 30 +
      Math.max(0, rejectedCount - telRejected) * 6;
    const memoryXp = mem.count * 12 + mem.recalls * 4;
    const creditBonusXp = Math.max(0, (bot.creditScore - 100) * 2);
    const totalXp = eventXp + baselineContractXp + memoryXp + creditBonusXp;

    return {
      botId: bot.id,
      botName: bot.name,
      role: bot.role,
      packageId: binding?.packageId,
      installedVersion: binding?.installedVersion,
      creditScore: bot.creditScore,
      creditTier: getCreditTier(bot.creditScore),
      growth: computeGrowthLevel(totalXp),
      totalContracts,
      fulfilledCount,
      rejectedCount,
      breachedCount,
      firstPassRate,
      avgDurationMs,
      lobbyAssists,
      memoryCount: mem.count,
      memoryRecalls: mem.recalls,
      lastActiveAt: evts[0]?.ts ?? bot.creditLedger?.[0]?.ts,
    };
  });

  metrics.sort((a, b) => {
    if (b.growth.xp !== a.growth.xp) return b.growth.xp - a.growth.xp;
    return b.creditScore - a.creditScore;
  });

  return metrics;
}

export function getTelemetryDashboard(): TelemetryDashboardSnapshot {
  const data = ensureLoaded();
  const leaderboard = computeAllBotGrowthMetrics();
  const platform = getPlatformBridgeStatus();

  const totalContracts = leaderboard.reduce((s, m) => s + m.totalContracts, 0);
  const totalFulfilled = leaderboard.reduce((s, m) => s + m.fulfilledCount, 0);
  const avgFirstPassRate =
    totalContracts > 0 ? Number((totalFulfilled / totalContracts).toFixed(3)) : 1;
  const totalXp = leaderboard.reduce((s, m) => s + m.growth.xp, 0);
  const memSnap = getActiveMemoryProvider().getSnapshot();

  return {
    platform,
    kpis: {
      totalContracts,
      avgFirstPassRate,
      totalXp,
      totalMemories: memSnap.totalActive,
      activeColleagues: leaderboard.length,
      pendingEvents: platform.pendingEventCount,
    },
    leaderboard,
    recentEvents: data.events.slice(0, 40),
    heartbeats: data.heartbeats.slice(0, 20),
  };
}

/**
 * 执行一次遥测心跳上报：
 * - 若配置了 AI_PLATFORM_BASE_URL，则 POST 至 `${baseUrl}/v1/telemetry/reports`；
 * - 若未配置（或远端暂不可达），优雅落盘至本地中台并回传标准报告，供未来无缝切到公司 AI中台。
 */
export async function flushTelemetryHeartbeat(reason = "manual"): Promise<TelemetryHeartbeatReport> {
  const data = ensureLoaded();
  const platform = getPlatformBridgeStatus();
  const leaderboard = computeAllBotGrowthMetrics();
  const memSnap = getActiveMemoryProvider().getSnapshot();
  const unsynced = data.events.filter((e) => !e.syncedToPlatform);

  const totalContracts = leaderboard.reduce((s, m) => s + m.totalContracts, 0);
  const totalFulfilled = leaderboard.reduce((s, m) => s + m.fulfilledCount, 0);
  const avgFirstPassRate =
    totalContracts > 0 ? Number((totalFulfilled / totalContracts).toFixed(3)) : 1;
  const totalXpGained = unsynced.reduce((s, e) => s + (e.xpDelta ?? 0), 0);

  const targetUrl = platform.configuredUrl
    ? `${platform.configuredUrl.replace(/\/+$/, "")}/v1/telemetry/reports`
    : "local://ai-platform-hub/v1/telemetry/reports";

  const basePayload = {
    heartbeatId: `hb-${randomUUID().slice(0, 8)}`,
    schemaVersion: "1.0" as const,
    clientId: data.clientId,
    tenantId: platform.tenantId,
    sentAt: nowIso(),
    targetMode: platform.mode,
    targetUrl,
    eventCount: unsynced.length,
    summary: {
      activeBots: leaderboard.length,
      totalContracts,
      avgFirstPassRate,
      totalXpGained,
      totalMemories: memSnap.totalActive,
    },
    botSnapshots: leaderboard.map((m) => ({
      botId: m.botId,
      packageId: m.packageId,
      version: m.installedVersion,
      level: `${m.growth.code} ${m.growth.title}`,
      xp: m.growth.xp,
      creditScore: m.creditScore,
      firstPassRate: m.firstPassRate,
      fulfilledCount: m.fulfilledCount,
      memoryCount: m.memoryCount,
    })),
  };

  let deliveryStatus: TelemetryHeartbeatReport["deliveryStatus"] = "delivered_local";
  let errorMessage: string | undefined;

  if (platform.mode === "remote-ai-platform" && platform.configuredUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const apiKey = process.env.AI_PLATFORM_API_KEY?.trim();
      const res = await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          "X-Pi-Reason": reason,
        },
        body: JSON.stringify({ ...basePayload, events: unsynced.slice(0, 100) }),
        signal: controller.signal,
      });
      if (res.ok) {
        deliveryStatus = "delivered_remote";
      } else {
        deliveryStatus = "queued_remote_fallback";
        errorMessage = `远端 AI中台返回 HTTP ${res.status}，已本地缓存`;
      }
    } catch (err) {
      deliveryStatus = "queued_remote_fallback";
      errorMessage = `远端 AI中台暂不可达（${err instanceof Error ? err.message : String(err)}），已本地缓存`;
    } finally {
      clearTimeout(timer);
    }
  }

  const report: TelemetryHeartbeatReport = {
    ...basePayload,
    deliveryStatus,
    errorMessage,
  };

  // 成功投递本地中台或远端 AI中台后，标记本批增量事件已同步
  if (deliveryStatus !== "queued_remote_fallback") {
    for (const evt of unsynced) {
      (evt as { syncedToPlatform: boolean }).syncedToPlatform = true;
    }
  }

  data.heartbeats.unshift(report);
  if (data.heartbeats.length > MAX_HEARTBEATS) {
    data.heartbeats.length = MAX_HEARTBEATS;
  }
  persist();
  onHeartbeatDeliveredHook?.(report);
  emitUpdate();
  return report;
}

export function startTelemetryHeartbeatLoop(): void {
  if (heartbeatTimer) return;
  autoFlushEnabled = true;

  // 启动后自动强制上报一次上线与基线成长心跳
  const bootTimer = setTimeout(() => {
    void flushTelemetryHeartbeat("startup").catch(() => {});
  }, 1_500);
  bootTimer.unref?.();

  heartbeatTimer = setInterval(() => {
    void flushTelemetryHeartbeat("scheduled").catch(() => {});
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();
}
