import { addProject, createProject, changeProject, listProjects, requireProject } from "../blackboard/project-store.ts";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  ACP_PRESETS,
  type BotBackendConfig,
  type BotBackendType,
  type BotRole,
  deleteBot,
  getCreditTier,
  getCreditTierLabel,
  listBots,
  patchBot,
  recoverBotCredit,
  upsertBot,
} from "../blackboard/bot-store.ts";
import { getBotRegistry } from "../blackboard/registry.ts";
import { loadConfig } from "../config/env.ts";
import { detectEngines } from "../engine/acp-engines.ts";
import { probeAcpAgent } from "../engine/acp-runner.ts";
import {
  getSystemHealthSnapshot,
  runRecoveryProbeOnce,
  subscribeSystemHealth,
} from "../engine/llm-resilience.ts";
import {
  getLobbySnapshot,
  postIdeaToLobby,
  runLobbyAgUiStream,
  emitUpdate as emitLobbyUpdate,
  subscribeLobbyEvents,
} from "../lobby/lobby-service.ts";
import {
  createLobbyTopic,
  deleteLobbyTopic,
  dismissLobbyTaskConfirm,
  getLobbyTopic,
  linkLobbyMessageToTask,
  listLobbyTopics,
} from "../lobby/lobby-store.ts";
import { distillTopicToTask } from "../lobby/task-distiller.ts";
import {
  extractAndReconcileMemory,
  getActiveMemoryProvider,
  ingestDistilledTaskMemory,
  type MemoryKind,
  type MemoryScope,
  subscribeMemoryEvents,
} from "../memory/index.ts";
import {
  exportColleagueBundle,
  getBotMarketplaceStatus,
  getMarketplaceSnapshot,
  installMarketplacePackage,
  publishBotToMarketplace,
  reviewExperiencePr,
  submitExperiencePr,
  subscribeMarketplaceEvents,
  upgradeInstalledBot,
} from "../marketplace/index.ts";
import {
  computeBotGrowthMetric,
  flushTelemetryHeartbeat,
  getTelemetryDashboard,
  startTelemetryHeartbeatLoop,
  subscribeTelemetryEvents,
} from "../telemetry/index.ts";
import {
  AbpValidationError,
  getAbpRuntimeStatus,
  getAbpTaskStatus,
  runAbpDoctor,
  runAbpEngineList,
  runAbpReadonlyProbe,
} from "./abp-bridge.ts";
import {
  abortBlackboardTask,
  approveBlackboardTask,
  resolveArbitration,
  deleteBlackboardTask,
  emitBotsUpdate,
  getActiveTaskSummary,
  getBlackboardTask,
  initInfraAutoResume,
  listBlackboardTasks,
  type McpTaskMode,
  rejectBlackboardTask,
  rerunBlackboardTask,
  resumePausedInfraTasks,
  submitBlackboardTask,
  publishProjects,
  submitTaskOnce,
  LobbyMessageNotFound,
  subscribeWorkbenchEvents,
} from "./task-store.ts";

const VALID_MODES = new Set<string>([
  "prd-review",
  "rd-pipeline",
  "review",
  "code-and-verify",
  "team-collab",
]);

function createRdMcpServer(): McpServer {
  const server = new McpServer({
    name: "agent-bots-pi-mcp",
    version: "0.5.0",
  });

  server.registerTool(
    "submit_rd_task",
    {
      title: "提交研发黑板任务",
      description:
        "向 LangGraph + Pi Agent 研发黑板异步提交任务，立即返回 taskId。支持 prd-review、rd-pipeline、review、team-collab（平级自由组队 @ 邀请 + 硬熔断）。",
      inputSchema: {
        mode: z
          .enum(["prd-review", "rd-pipeline", "review", "team-collab"])
          .default("rd-pipeline")
          .describe("执行模式：prd-review / rd-pipeline / review / team-collab"),
        requirement: z
          .string()
          .min(1)
          .describe("完整的 PRD 文档正文或代码审查任务描述"),
        requiredTags: z
          .array(z.string())
          .optional()
          .describe("可选能力标签，用于 0 Token 硬筛选与定标"),
        projectId: z.string().min(1).optional(),
        cwd: z
          .string()
          .optional()
          .describe("可选工作区目录路径"),
      },
    },
    async ({ mode, requirement, requiredTags, cwd, projectId }) => {
      const record = await submitBlackboardTask({ mode, requirement, requiredTags, cwd, projectId });
      const payload = {
        taskId: record.taskId,
        status: record.status,
        mode: record.mode,
        artifactDir: record.artifactDir,
        tip: "任务已在后台独立 Worker 进程中异步启动，请间隔调用 get_rd_task_status 查询进度与报告。",
      };
      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    "get_rd_task_status",
    {
      title: "查询研发黑板任务进度与结果",
      description:
        "根据 taskId 查询黑板任务状态、当前阶段、审计日志及已生成的阶段报告正文。",
      inputSchema: {
        taskId: z.string().min(1).describe("submit_rd_task 返回的任务 ID"),
        includeFullArtifacts: z
          .boolean()
          .default(true)
          .describe("是否返回各阶段完整 Markdown 报告正文"),
      },
    },
    async ({ taskId, includeFullArtifacts }) => {
      const record = getBlackboardTask(taskId);
      if (!record) {
        return {
          isError: true,
          content: [{ type: "text", text: `未找到任务：${taskId}` }],
        };
      }

      const payload = includeFullArtifacts
        ? record
        : {
            taskId: record.taskId,
            mode: record.mode,
            status: record.status,
            currentStage: record.currentStage,
            assignedBotId: record.assignedBotId,
            teamMembers: record.teamMembers,
            breakerReason: record.breakerReason,
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            finishedAt: record.finishedAt,
            artifactDir: record.artifactDir,
            hasPrdReport: Boolean(record.prdReport),
            hasRdPlan: Boolean(record.rdPlan),
            hasQaTestcases: Boolean(record.qaTestcases),
            auditLog: record.auditLog,
            error: record.error,
          };

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      };
    },
  );

  server.registerTool(
    "list_rd_tasks",
    {
      title: "查看近期研发黑板任务",
      description: "按创建时间倒序列出近期提交到黑板的任务摘要列表。",
      inputSchema: {
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("返回条数上限（1–50）"),
      },
    },
    async ({ limit }) => {
      const items = listBlackboardTasks(limit).map((record) => ({
        taskId: record.taskId,
        title: record.title,
        mode: record.mode,
        status: record.status,
        currentStage: record.currentStage,
        assignedBotId: record.assignedBotId,
        teamMembers: record.teamMembers,
        createdAt: record.createdAt,
        finishedAt: record.finishedAt,
        artifactDir: record.artifactDir,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ tasks: items }, null, 2) }],
      };
    },
  );

  server.registerTool(
    "list_bot_capabilities",
    {
      title: "查看黑板 Bot 能力卡",
      description: "返回当前黑板注册的全部专职 Bot 能力卡（含标签、信用分、启停状态与工具）。",
      inputSchema: {},
    },
    async () => {
      const bots = getBotRegistry().map((bot) => ({
        id: bot.id,
        name: bot.name,
        role: bot.role,
        enabled: bot.enabled,
        tags: bot.tags,
        creditScore: bot.creditScore,
        supportedTaskTypes: bot.supportedTaskTypes,
        tools: bot.tools,
        skills: bot.skills,
        priority: bot.priority,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ bots }, null, 2) }],
      };
    },
  );

  return server;
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const raw = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw),
    "Cache-Control": "no-store",
  });
  res.end(raw);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error("请求体超过 2MB 限制");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isAuthorized(req: IncomingMessage, expectedToken: string | undefined): boolean {
  if (!expectedToken) return true;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ") && constantTimeEquals(auth.slice(7).trim(), expectedToken)) {
    return true;
  }
  const apiKeyHeader = req.headers["x-api-key"];
  const apiKey = Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;
  return Boolean(apiKey && constantTimeEquals(apiKey.trim(), expectedToken));
}

function parseBackendInput(val: unknown): BotBackendConfig | undefined {
  if (!val || typeof val !== "object") return undefined;
  const raw = val as Record<string, unknown>;
  const type = typeof raw.type === "string" ? (raw.type as BotBackendType) : "pi-sdk";
  if (type === "pi-sdk") return { type: "pi-sdk" };
  if (type === "pi-remote") {
    return {
      type: "pi-remote",
      remoteUrl: typeof raw.remoteUrl === "string" ? raw.remoteUrl.trim() : "",
    };
  }
  const args = Array.isArray(raw.args)
    ? raw.args.map((a) => String(a)).filter(Boolean)
    : typeof raw.args === "string"
      ? raw.args.trim().split(/\s+/).filter(Boolean)
      : [];
  let env: Record<string, string> | undefined;
  if (raw.env && typeof raw.env === "object" && !Array.isArray(raw.env)) {
    env = Object.fromEntries(
      Object.entries(raw.env as Record<string, unknown>)
        .map(([k, v]) => [k.trim(), String(v ?? "")])
        .filter(([k]) => Boolean(k)),
    );
  } else if (typeof raw.env === "string" && raw.env.trim()) {
    const pairs: Record<string, string> = {};
    for (const line of raw.env.split(/\r?\n/)) {
      const idx = line.indexOf("=");
      if (idx > 0) {
        pairs[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }
    if (Object.keys(pairs).length > 0) env = pairs;
  }
  return {
    type: "acp-stdio",
    preset: typeof raw.preset === "string" ? raw.preset : "custom",
    command: typeof raw.command === "string" ? raw.command.trim() : "",
    args,
    cwd: typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd.trim() : undefined,
    env,
    permissionMode: "auto_approve",
  };
}

function formatBotView(bot: ReturnType<typeof listBots>[number], activeByBot: Map<string, { taskId: string; pid?: number; title?: string }>) {
  const active = activeByBot.get(bot.id);
  const growthMetric = computeBotGrowthMetric(bot.id);
  const marketStatus = getBotMarketplaceStatus(bot.id);
  return {
    id: bot.id,
    name: bot.name,
    role: bot.role,
    enabled: bot.enabled,
    builtin: Boolean(bot.builtin),
    avatar: bot.avatar,
    description: bot.description,
    antiScope: bot.antiScope,
    tags: bot.tags,
    supportedTaskTypes: bot.supportedTaskTypes,
    tools: bot.tools,
    skills: bot.skills.map((s) => s.split(/[\\/]/).slice(-1)[0] ?? s),
    systemPrompt: bot.systemPrompt,
    priority: bot.priority,
    maxConcurrency: bot.maxConcurrency,
    creditScore: bot.creditScore,
    creditTier: getCreditTier(bot.creditScore),
    creditTierLabel: getCreditTierLabel(getCreditTier(bot.creditScore)),
    creditLedger: bot.creditLedger ?? [],
    growth: growthMetric?.growth ?? null,
    firstPassRate: growthMetric?.firstPassRate ?? 1,
    marketplace: marketStatus,
    stats: bot.stats,
    backend: bot.backend ?? { type: "pi-sdk" },
    status: active ? "BUSY" : bot.enabled ? "IDLE" : "DISABLED",
    activeTaskId: active?.taskId,
    activeTaskTitle: active?.title,
    activePid: active?.pid,
  };
}

function buildOverview() {
  const cfg = loadConfig();
  const { activeByBot, runningCount, pausedInfraCount, inReviewCount, doneCount, failedCount } =
    getActiveTaskSummary();
  const tasks = listBlackboardTasks(200);
  const allBots = listBots({ includeDisabled: true });
  const health = getSystemHealthSnapshot();

  return {
    service: {
      name: "Pi Agent 黑板工作台",
      version: "1.3.0",
      model: health.activeModelLabel,
      primaryModel: `${cfg.llmProvider}/${cfg.llmModel}`,
      fallbackModel: cfg.fallbackLlmProvider && cfg.fallbackLlmModel
        ? `${cfg.fallbackLlmProvider}/${cfg.fallbackLlmModel}`
        : null,
      thinkingLevel: cfg.llmThinkingLevel,
      dispatcherModel: `${cfg.dispatcherModel} (${cfg.dispatcherThinkingLevel})`,
      executor: cfg.workerExecutor,
      projectRoot: cfg.projectRoot,
      mcpEnabled: true,
      feishuConfigured: Boolean(cfg.feishuAppId && cfg.feishuAppSecret),
      authEnabled: Boolean(cfg.mcpAuthToken),
    },
    health,
    counts: {
      total: tasks.length,
      running: runningCount,
      pausedInfra: pausedInfraCount,
      inReview: inReviewCount,
      done: doneCount,
      failed: failedCount,
      busyBots: activeByBot.size,
      totalBots: allBots.length,
      enabledBots: allBots.filter((b) => b.enabled).length,
    },
    bots: allBots.map((bot) => formatBotView(bot, activeByBot)),
  };
}

function parseStringArray(val: unknown): string[] | undefined {
  if (Array.isArray(val)) {
    return val.filter((v): v is string => typeof v === "string").map((s) => s.trim()).filter(Boolean);
  }
  if (typeof val === "string") {
    return val.split(/[,\n，]+/).map((s) => s.trim()).filter(Boolean);
  }
  return undefined;
}

const STATIC_FILES = new Map<string, { file: string; contentType: string }>([
  ["/workbench.css", { file: "dist/workbench.css", contentType: "text/css; charset=utf-8" }],
  ["/workbench.js", { file: "dist/workbench.js", contentType: "application/javascript; charset=utf-8" }],
  ["/favicon.svg", { file: "dist/favicon.svg", contentType: "image/svg+xml" }],
  ["/favicon.ico", { file: "dist/favicon.ico", contentType: "image/x-icon" }],
  ["/", { file: "dist/index.html", contentType: "text/html; charset=utf-8" }],
  ["/index.html", { file: "dist/index.html", contentType: "text/html; charset=utf-8" }],
]);

const DIST_ASSET_RE = /^\/(?:assets|avatars)\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?\.(js|css|webp|png|jpg|jpeg|svg|ico)$/;

const ASSET_CONTENT_TYPES: Record<string, string> = {
  js: "application/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

function resolveStaticAsset(pathname: string): { file: string; contentType: string } | undefined {
  const hit = STATIC_FILES.get(pathname);
  if (hit) return hit;
  const match = DIST_ASSET_RE.exec(pathname);
  if (!match) return undefined;
  const contentType = ASSET_CONTENT_TYPES[match[1]];
  if (!contentType) return undefined;
  return { file: "dist" + pathname, contentType };
}

async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
): Promise<boolean> {
  if (!pathname.startsWith("/api/")) return false;

  const authCfg = loadConfig();
  if (authCfg.mcpAuthToken && !isAuthorized(req, authCfg.mcpAuthToken)) {
    writeJson(res, 401, { error: "Unauthorized", code: "AUTH_REQUIRED" });
    return true;
  }

  if (pathname === "/api/overview" && method === "GET") {
    writeJson(res, 200, buildOverview());
    return true;
  }

  if (pathname === "/api/events" && method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sendEvent = (event: string, data: unknown): void => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent("snapshot", {
      projects: listProjects(true),
      overview: buildOverview(),
      tasks: listBlackboardTasks(100),
      lobby: getLobbySnapshot(),
      acpPresets: ACP_PRESETS,
      memories: getActiveMemoryProvider().getSnapshot(),
      marketplace: getMarketplaceSnapshot(),
      telemetry: getTelemetryDashboard(),
    });

    const unsubscribe = subscribeWorkbenchEvents((evt) => {
      if (evt.type === "bots_update") {
        const { activeByBot } = getActiveTaskSummary();
        sendEvent("bots_update", {
          bots: evt.bots.map((b) => formatBotView(b, activeByBot)),
        });
      } else {
        sendEvent(evt.type, evt);
      }
    });

    const unsubscribeLobby = subscribeLobbyEvents((payload) => {
      sendEvent("lobby_update", payload);
    });

    const unsubscribeHealth = subscribeSystemHealth((health) => {
      sendEvent("system_health", { health });
    });

    const unsubscribeMemory = subscribeMemoryEvents((snapshot) => {
      sendEvent("memories_update", { memories: snapshot });
    });

    const unsubscribeMarket = subscribeMarketplaceEvents((snapshot) => {
      sendEvent("marketplace_update", { marketplace: snapshot });
    });

    const unsubscribeTelemetry = subscribeTelemetryEvents((snapshot) => {
      sendEvent("telemetry_update", { telemetry: snapshot });
    });

    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 15_000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeLobby();
      unsubscribeHealth();
      unsubscribeMemory();
      unsubscribeMarket();
      unsubscribeTelemetry();
    });
    return true;
  }

  // ===== 模型通道健康检查与主动探针恢复 API =====
  if (pathname === "/api/health/channels" && method === "GET") {
    writeJson(res, 200, { health: getSystemHealthSnapshot() });
    return true;
  }

  if (pathname === "/api/health/probe" && method === "POST") {
    await runRecoveryProbeOnce();
    const health = getSystemHealthSnapshot();
    const resumed = health.status !== "unavailable" ? await resumePausedInfraTasks("手动探测恢复") : [];
    writeJson(res, 200, { health, resumed });
    return true;
  }

  // ===== ACP 预设与连通性探测 API =====
  if (pathname === "/api/acp/engines" && method === "GET") {
    writeJson(res, 200, { engines: await detectEngines() });
    return true;
  }
  if (pathname === "/api/acp/presets" && method === "GET") {
    writeJson(res, 200, { presets: ACP_PRESETS });
    return true;
  }

  if (pathname === "/api/acp/probe" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const backend = parseBackendInput(body.backend ?? body);
      if (!backend || backend.type !== "acp-stdio") {
        writeJson(res, 400, { ok: false, error: "仅支持探测 acp-stdio 类型引擎" });
        return true;
      }
      const cfg = loadConfig();
      const result = await probeAcpAgent(backend, cfg.projectRoot);
      writeJson(res, result.ok ? 200 : 400, result);
    } catch (err) {
      writeJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // ===== 想法大厅（Lobby）API =====
  if (pathname === "/api/lobby/topics" && method === "GET") {
    writeJson(res, 200, getLobbySnapshot());
    return true;
  }

  if (pathname === "/api/lobby/topics" && method === "POST") {
    try {
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
      const topic = createLobbyTopic(typeof body.title === "string" ? body.title : undefined);
      emitLobbyUpdate();
      writeJson(res, 201, { topic, topics: listLobbyTopics() });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const lobbyTopicMatch = pathname.match(/^\/api\/lobby\/topics\/([a-zA-Z0-9_-]+)$/);
  if (lobbyTopicMatch && method === "DELETE") {
    const deleted = deleteLobbyTopic(lobbyTopicMatch[1]);
    if (!deleted) {
      writeJson(res, 404, { error: "未找到该话题" });
      return true;
    }
    emitLobbyUpdate();
    writeJson(res, 200, { ok: true, topics: listLobbyTopics() });
    return true;
  }

  // ===== AG-UI 实时流式交互端点（POST /api/lobby/ag-ui）=====
  if (pathname === "/api/lobby/ag-ui" && method === "POST") {
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      return true;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const controller = new AbortController();
    let closed = false;
    req.on("close", () => {
      closed = true;
      controller.abort();
    });

    const emit = (event: unknown): void => {
      if (closed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
      await runLobbyAgUiStream({
        topicId: typeof body.threadId === "string" ? body.threadId : typeof body.topicId === "string" ? body.topicId : undefined,
        content: typeof body.content === "string" ? body.content : "",
        mentionedBotIds: parseStringArray(body.mentionedBotIds),
        quoteText: typeof body.quoteText === "string" ? body.quoteText : undefined,
        signal: controller.signal,
        emit,
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
    return true;
  }

  if (pathname === "/api/lobby/messages" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const content = typeof body.content === "string" ? body.content : "";
      const topic = await postIdeaToLobby({
        topicId: typeof body.topicId === "string" ? body.topicId : undefined,
        content,
        mentionedBotIds: parseStringArray(body.mentionedBotIds),
      });
      writeJson(res, 201, { topic, topics: listLobbyTopics() });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // ===== 大厅管理员：话题去噪提炼为完整任务草稿 =====
  if (pathname === "/api/lobby/distill-task" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const topicId = typeof body.topicId === "string" ? body.topicId : "";
      if (!topicId) {
        writeJson(res, 400, { error: "缺少 topicId" });
        return true;
      }
      const draft = await distillTopicToTask({
        topicId,
        anchorMessageId: typeof body.anchorMessageId === "string" ? body.anchorMessageId : undefined,
      });
      writeJson(res, 200, { draft });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const dismissMatch = pathname.match(/^\/api\/lobby\/messages\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/dismiss$/);
  if (dismissMatch && method === "POST") {
    const topic = dismissLobbyTaskConfirm(dismissMatch[1], dismissMatch[2]);
    if (!topic) {
      writeJson(res, 404, { error: "未找到对应大厅消息" });
      return true;
    }
    emitLobbyUpdate();
    writeJson(res, 200, { topic, topics: listLobbyTopics() });
    return true;
  }

  const linkMatch = pathname.match(/^\/api\/lobby\/messages\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/link-task$/);
  if (linkMatch && method === "POST") {
    const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
    const taskId = typeof body.taskId === "string" ? body.taskId : "";
    const topic = linkLobbyMessageToTask(linkMatch[1], linkMatch[2], taskId);
    if (!topic) {
      writeJson(res, 404, { error: "未找到对应大厅消息" });
      return true;
    }
    const linkedMsg = getLobbyTopic(linkMatch[1])?.messages.find((m) => m.id === linkMatch[2]);
    if (linkedMsg?.taskDraft) {
      void ingestDistilledTaskMemory(linkedMsg.taskDraft, linkMatch[1]).catch(() => {});
    }
    emitLobbyUpdate();
    writeJson(res, 200, { topic, topics: listLobbyTopics() });
    return true;
  }

  // ===== 团队记忆管理与检索 API（Supermemory + Mem0 融合引擎）=====
  if (pathname === "/api/memories" && method === "GET") {
    const url = new URL(req.url ?? "/", "http://localhost");
    const scopeParam = url.searchParams.get("scope") ?? "all";
    const kindParam = url.searchParams.get("kind") ?? "all";
    const botId = url.searchParams.get("botId") || undefined;
    const namespace = url.searchParams.get("namespace") || undefined;
    const query = url.searchParams.get("q") || undefined;
    const includeHistory = url.searchParams.get("includeHistory") === "1";

    const validScopes = new Set(["all", "team", "project", "bot"]);
    const validKinds = new Set(["all", "static", "dynamic", "lesson"]);
    const snapshot = getActiveMemoryProvider().getSnapshot({
      scope: validScopes.has(scopeParam) ? (scopeParam as MemoryScope | "all") : "all",
      kind: validKinds.has(kindParam) ? (kindParam as MemoryKind | "all") : "all",
      botId,
      namespace,
      query,
      includeHistory,
    });
    writeJson(res, 200, { memories: snapshot });
    return true;
  }

  if (pathname === "/api/memories" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const content = typeof body.content === "string" ? body.content.trim() : "";
      if (!content) {
        writeJson(res, 400, { error: "请填写记忆内容" });
        return true;
      }
      const rawScope = typeof body.scope === "string" ? body.scope : "team";
      const scope: MemoryScope =
        rawScope === "project" || rawScope === "bot" ? rawScope : "team";
      const rawKind = typeof body.kind === "string" ? body.kind : "static";
      const kind: MemoryKind =
        rawKind === "dynamic" || rawKind === "lesson" ? rawKind : "static";
      const projectId = scope === "project" && typeof body.projectId === "string" ? requireProject(body.projectId).id : undefined;
      const projectLabel =
        typeof body.projectLabel === "string" && body.projectLabel.trim()
          ? body.projectLabel.trim()
          : undefined;
      const botId =
        typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
      const tags = parseStringArray(body.tags) ?? [];

      // 若 mode="extract"，走 Mem0+Supermemory 两阶段提炼与冲突覆盖裁决；手动弹窗选定层级时锁定用户所选 scope
      if (body.mode === "extract") {
        const result = await extractAndReconcileMemory({
          rawText: content,
          source: "manual",
          sourceLabel: "手动提炼入库",
          defaultScope: scope,
          defaultKind: kind,
          projectId,
          defaultProjectLabel: projectLabel,
          defaultBotId: botId,
          lockScope: true,
          allowDeterministicFallback: true,
          explicitOverridePinned: true,
        });
        writeJson(res, 201, { result, memories: getActiveMemoryProvider().getSnapshot() });
        return true;
      }

      const record = await getActiveMemoryProvider().addRecord({
        scope,
        projectId,
        projectLabel,
        botId,
        kind,
        content,
        tags,
        pinned: Boolean(body.pinned),
        forgetAfter:
          kind === "dynamic"
            ? new Date(Date.now() + (Number(body.ttlDays) || 30) * 86_400_000).toISOString()
            : undefined,
        source: "manual",
        sourceLabel: "手动添加",
      });
      writeJson(res, 201, { record, memories: getActiveMemoryProvider().getSnapshot() });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (pathname === "/api/memories/search" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const query = typeof body.query === "string" ? body.query : "";
      const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
      const limit = Number(body.limit) || 8;
      const hits = await getActiveMemoryProvider().search(query, {
        projectId: typeof body.projectId === "string" ? body.projectId : undefined,
        botId,
        limit,
        includeRelated: true,
      });
      writeJson(res, 200, { hits });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const memMatch = pathname.match(/^\/api\/memories\/([a-zA-Z0-9_-]+)$/);
  if (memMatch) {
    const memId = memMatch[1];
    if (method === "PATCH") {
      try {
        const body = await readJsonBody(req);
        const updated = getActiveMemoryProvider().updateRecord(memId, {
          content: typeof body.content === "string" ? body.content : undefined,
          pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
          tags: body.tags !== undefined ? parseStringArray(body.tags) : undefined,
          kind:
            body.kind === "static" || body.kind === "dynamic" || body.kind === "lesson"
              ? body.kind
              : undefined,
        });
        if (!updated) {
          writeJson(res, 404, { error: "未找到该记忆" });
          return true;
        }
        writeJson(res, 200, { record: updated, memories: getActiveMemoryProvider().getSnapshot() });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (method === "DELETE") {
      const ok = getActiveMemoryProvider().forget(memId);
      if (!ok) {
        writeJson(res, 404, { error: "未找到该记忆" });
        return true;
      }
      writeJson(res, 200, { ok: true, id: memId, memories: getActiveMemoryProvider().getSnapshot() });
      return true;
    }
  }

  // ===== AI同事市场 & 经验提案（Experience PR）API =====
  if (pathname === "/api/marketplace" && method === "GET") {
    writeJson(res, 200, { marketplace: getMarketplaceSnapshot() });
    return true;
  }

  if (pathname === "/api/marketplace/publish" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const botId = typeof body.botId === "string" ? body.botId.trim() : "";
      if (!botId) {
        writeJson(res, 400, { error: "请选择要发布的 AI同事" });
        return true;
      }
      const result = await publishBotToMarketplace({
        botId,
        department: typeof body.department === "string" ? body.department : undefined,
        author: typeof body.author === "string" ? body.author : undefined,
        summary: typeof body.summary === "string" ? body.summary : undefined,
        changelog: typeof body.changelog === "string" ? body.changelog : undefined,
        includePersonalMemories: body.includePersonalMemories !== false,
        useLlmSanitize: Boolean(body.useLlmSanitize),
      });
      emitBotsUpdate();
      writeJson(res, 201, {
        ...result,
        marketplace: getMarketplaceSnapshot(),
        telemetry: getTelemetryDashboard(),
      });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (pathname === "/api/marketplace/install" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const packageId = typeof body.packageId === "string" ? body.packageId.trim() : "";
      if (!packageId) {
        writeJson(res, 400, { error: "缺少 packageId" });
        return true;
      }
      const result = await installMarketplacePackage(
        packageId,
        typeof body.version === "string" ? body.version : undefined,
      );
      emitBotsUpdate();
      writeJson(res, 201, {
        ...result,
        marketplace: getMarketplaceSnapshot(),
        telemetry: getTelemetryDashboard(),
      });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const upgradeMatch = pathname.match(/^\/api\/marketplace\/upgrade\/([a-zA-Z0-9_-]+)$/);
  if (upgradeMatch && method === "POST") {
    try {
      const result = await upgradeInstalledBot(upgradeMatch[1]);
      emitBotsUpdate();
      writeJson(res, 200, {
        ...result,
        marketplace: getMarketplaceSnapshot(),
        telemetry: getTelemetryDashboard(),
      });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const exportMatch = pathname.match(/^\/api\/marketplace\/export\/([a-zA-Z0-9_-]+)$/);
  if (exportMatch && method === "GET") {
    try {
      const bundle = exportColleagueBundle(exportMatch[1]);
      writeJson(res, 200, { bundle });
    } catch (err) {
      writeJson(res, 404, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (pathname === "/api/marketplace/experience-prs" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const botId = typeof body.botId === "string" ? body.botId.trim() : "";
      if (!botId) {
        writeJson(res, 400, { error: "缺少 botId" });
        return true;
      }
      const pr = await submitExperiencePr({
        botId,
        submittedBy: typeof body.submittedBy === "string" ? body.submittedBy : undefined,
        summary: typeof body.summary === "string" ? body.summary : undefined,
        useLlmSanitize: body.useLlmSanitize !== false,
      });
      writeJson(res, 201, { pr, marketplace: getMarketplaceSnapshot() });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const prReviewMatch = pathname.match(/^\/api\/marketplace\/experience-prs\/([a-zA-Z0-9_-]+)\/review$/);
  if (prReviewMatch && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const decision = body.decision === "reject" ? "reject" : "merge";
      const result = reviewExperiencePr(
        prReviewMatch[1],
        decision,
        typeof body.reviewNote === "string" ? body.reviewNote : undefined,
      );
      emitBotsUpdate();
      writeJson(res, 200, { ...result, marketplace: getMarketplaceSnapshot() });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // ===== 遥测与成长看板 API（兼容对接远端 AI中台）=====
  if (pathname === "/api/telemetry" && method === "GET") {
    writeJson(res, 200, { telemetry: getTelemetryDashboard() });
    return true;
  }

  if (pathname === "/api/telemetry/heartbeat" && method === "POST") {
    try {
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
      const report = await flushTelemetryHeartbeat(
        typeof body.reason === "string" ? body.reason : "manual",
      );
      writeJson(res, 200, {
        report,
        telemetry: getTelemetryDashboard(),
        marketplace: getMarketplaceSnapshot(),
      });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  // ===== Bot 能力卡管理 API =====
  if (pathname === "/api/bots" && method === "GET") {
    const { activeByBot } = getActiveTaskSummary();
    writeJson(res, 200, {
      bots: listBots({ includeDisabled: true }).map((b) => formatBotView(b, activeByBot)),
    });
    return true;
  }

  if (pathname === "/api/bots" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" ? body.id : "";
      const name = typeof body.name === "string" ? body.name : "";
      const supportedTaskTypes = parseStringArray(body.supportedTaskTypes)?.filter((m): m is McpTaskMode =>
        VALID_MODES.has(m),
      );
      const bot = upsertBot({
        id,
        name,
        role: typeof body.role === "string" ? (body.role as BotRole) : "specialist",
        enabled: typeof body.enabled === "boolean" ? body.enabled : true,
        avatar: typeof body.avatar === "string" ? body.avatar : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        antiScope: typeof body.antiScope === "string" ? body.antiScope : undefined,
        tags: parseStringArray(body.tags),
        supportedTaskTypes,
        tools: parseStringArray(body.tools),
        systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
        priority: typeof body.priority === "number" ? body.priority : Number(body.priority) || 100,
        maxConcurrency:
          typeof body.maxConcurrency === "number"
            ? body.maxConcurrency
            : Number(body.maxConcurrency) || 2,
        backend: parseBackendInput(body.backend),
      });
      emitBotsUpdate();
      const { activeByBot } = getActiveTaskSummary();
      writeJson(res, 201, { bot: formatBotView(bot, activeByBot) });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const recoverMatch = pathname.match(/^\/api\/bots\/([a-zA-Z0-9_-]+)\/recover$/);
  if (recoverMatch && method === "POST") {
    const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
    const note = typeof body.note === "string" ? body.note : undefined;
    const bot = recoverBotCredit(recoverMatch[1], note);
    if (!bot) {
      writeJson(res, 404, { error: "未找到该员工" });
      return true;
    }
    emitBotsUpdate();
    const { activeByBot } = getActiveTaskSummary();
    writeJson(res, 200, { bot: formatBotView(bot, activeByBot) });
    return true;
  }

  const botMatch = pathname.match(/^\/api\/bots\/([a-zA-Z0-9_-]+)$/);
  if (botMatch) {
    const botId = botMatch[1];
    if (method === "PATCH") {
      try {
        const body = await readJsonBody(req);
        const supportedTaskTypes =
          body.supportedTaskTypes !== undefined
            ? parseStringArray(body.supportedTaskTypes)?.filter((m): m is McpTaskMode =>
                VALID_MODES.has(m),
              )
            : undefined;
        const bot = patchBot(botId, {
          name: typeof body.name === "string" ? body.name : undefined,
          role: typeof body.role === "string" ? (body.role as BotRole) : undefined,
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          avatar: typeof body.avatar === "string" ? body.avatar : undefined,
          description: typeof body.description === "string" ? body.description : undefined,
          antiScope: typeof body.antiScope === "string" ? body.antiScope : undefined,
          tags: body.tags !== undefined ? parseStringArray(body.tags) : undefined,
          supportedTaskTypes,
          tools: body.tools !== undefined ? parseStringArray(body.tools) : undefined,
          systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
          priority:
            body.priority !== undefined ? Number(body.priority) : undefined,
          maxConcurrency:
            body.maxConcurrency !== undefined ? Number(body.maxConcurrency) : undefined,
          backend: body.backend !== undefined ? parseBackendInput(body.backend) : undefined,
        });
        if (!bot) {
          writeJson(res, 404, { error: "未找到该 Bot" });
          return true;
        }
        emitBotsUpdate();
        const { activeByBot } = getActiveTaskSummary();
        writeJson(res, 200, { bot: formatBotView(bot, activeByBot) });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (method === "DELETE") {
      try {
        const deleted = deleteBot(botId);
        if (!deleted) {
          writeJson(res, 404, { error: "未找到该 Bot" });
          return true;
        }
        emitBotsUpdate();
        writeJson(res, 200, { ok: true, id: botId });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }
  }

  // ===== 任务管理 API =====
  const projectRoute = pathname.match(/^\/api\/projects(?:\/([a-zA-Z0-9_-]+))?$/);
  if (projectRoute) {
    try {
      const id = projectRoute[1];
      let project;
      if (id === "create" && method === "POST") {
        const body = await readJsonBody(req);
        project = await createProject(typeof body.parentPath === "string" ? body.parentPath : "",
          typeof body.folderName === "string" ? body.folderName : "");
      } else if (!id && method === "POST") {
        const body = await readJsonBody(req);
        project = await addProject(typeof body.rootPath === "string" ? body.rootPath : "");
      } else if (id && (method === "PATCH" || method === "DELETE")) {
        project = changeProject(id, method === "DELETE" ? null : await readJsonBody(req));
      } else if (id || method !== "GET") {
        writeJson(res, 405, { error: "不支持的项目操作" });
        return true;
      }
      if (method !== "GET") publishProjects();
      writeJson(res, 200, { project, projects: listProjects(true) });
    } catch (err) {
      writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (pathname === "/api/tasks" && method === "GET") {
    writeJson(res, 200, { tasks: listBlackboardTasks(100) });
    return true;
  }

  if (pathname === "/api/tasks" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const rawMode = typeof body.mode === "string" ? body.mode : "rd-pipeline";
      if (!VALID_MODES.has(rawMode)) {
        writeJson(res, 400, { error: `不支持的任务模式: ${rawMode}` });
        return true;
      }
      const requirement = typeof body.requirement === "string" ? body.requirement.trim() : "";
      if (!requirement) {
        writeJson(res, 400, { error: "请填写任务需求 / PRD 正文" });
        return true;
      }
      const acceptanceCriteria = Array.isArray(body.acceptanceCriteria)
        ? body.acceptanceCriteria.filter((v): v is string => typeof v === "string")
        : undefined;
      const requiredTags = parseStringArray(body.requiredTags);

      const header = req.headers["idempotency-key"];
      const idempotencyKey = (typeof body.idempotencyKey === "string" && body.idempotencyKey.trim())
        || (Array.isArray(header) ? header[0] : header);
      const source = body.sourceLobby;
      let sourceLobby: { topicId: string; messageId: string } | undefined;
      if (source !== undefined) {
        if (!source || typeof source !== "object" ||
            !("topicId" in source) || typeof source.topicId !== "string" ||
            !("messageId" in source) || typeof source.messageId !== "string") {
          throw new LobbyMessageNotFound("未找到对应大厅消息");
        }
        sourceLobby = { topicId: source.topicId.trim(), messageId: source.messageId.trim() };
      }
      const result = submitTaskOnce({
        idempotencyKey,
        sourceLobby,
        title: typeof body.title === "string" ? body.title : undefined,
        mode: rawMode as McpTaskMode,
        requirement,
        requiredTags,
        teamBudget: {
          maxRounds: Number(body.maxRounds) || 6,
          maxMembers: Number(body.maxMembers) || 4,
        },
        acceptanceCriteria,
        requireReview: body.requireReview !== false,
        projectId: body.projectId === undefined ? undefined : String(body.projectId),
        targetBotId: typeof body.targetBotId === "string" ? body.targetBotId : undefined,
        cwd: typeof body.cwd === "string" ? body.cwd : undefined,
      });
      if (sourceLobby && !result.deduplicated) {
        emitLobbyUpdate();
        const draft = result.topic?.messages.find((m) => m.id === sourceLobby.messageId)?.taskDraft;
        if (draft) void ingestDistilledTaskMemory(draft, sourceLobby.topicId, result.task.projectId).catch(() => {});
      }
      writeJson(res, result.deduplicated ? 200 : 201, {
        ...result,
        topics: result.topic ? listLobbyTopics() : undefined,
      });
    } catch (err) {
      writeJson(res, err instanceof LobbyMessageNotFound ? 404 : 400, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9_-]+)(?:\/(abort|approve|reject|rerun|clarify|reassign|skip))?$/);
  if (taskMatch) {
    const taskId = taskMatch[1];
    const action = taskMatch[2];

    if (!action && method === "GET") {
      const record = getBlackboardTask(taskId);
      if (!record) {
        writeJson(res, 404, { error: "未找到该任务" });
        return true;
      }
      writeJson(res, 200, { task: record });
      return true;
    }

    if (!action && method === "DELETE") {
      const deleted = await deleteBlackboardTask(taskId);
      if (!deleted) {
        writeJson(res, 404, { error: "未找到该任务" });
        return true;
      }
      writeJson(res, 200, { ok: true, taskId });
      return true;
    }

    if ((action === "clarify" || action === "reassign" || action === "skip") && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const task = await resolveArbitration(taskId, action, {
          feedback: typeof body.feedback === "string" ? body.feedback.trim() : "",
          targetBotId: typeof body.targetBotId === "string" ? body.targetBotId.trim() : "",
        });
        writeJson(res, task ? 200 : 404, task ? { task } : { error: "未找到该任务" });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (action === "abort" && method === "POST") {
      const record = await abortBlackboardTask(taskId);
      if (!record) {
        writeJson(res, 404, { error: "未找到该任务" });
        return true;
      }
      writeJson(res, 200, { task: record });
      return true;
    }

    if (action === "approve" && method === "POST") {
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
      const note = typeof body.note === "string" ? body.note : undefined;
      try {
        const record = await approveBlackboardTask(taskId, note);
        if (!record) {
          writeJson(res, 404, { error: "未找到该任务" });
          return true;
        }
        writeJson(res, 200, { task: record });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (action === "reject" && method === "POST") {
      try {
        const body = await readJsonBody(req);
        const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
        if (!feedback) {
          writeJson(res, 400, { error: "打回重做时请填写修改意见" });
          return true;
        }
        const record = await rejectBlackboardTask(taskId, feedback);
        if (!record) {
          writeJson(res, 404, { error: "未找到该任务" });
          return true;
        }
        writeJson(res, 200, { task: record });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    if (action === "rerun" && method === "POST") {
      try {
        const record = await rerunBlackboardTask(taskId);
        if (!record) {
          writeJson(res, 404, { error: "未找到该任务" });
          return true;
        }
        writeJson(res, 200, { task: record });
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }
  }

  // ===== CLI-first abp 桥接 API（增量扩展，零破坏既有契约）=====
  if (pathname === "/api/abp/doctor" && method === "GET") {
    const payload = await runAbpDoctor();
    writeJson(res, payload.doctor ? 200 : 503, payload);
    return true;
  }

  if (pathname === "/api/abp/engines" && method === "GET") {
    const payload = await runAbpEngineList();
    writeJson(res, payload.result ? 200 : 503, payload);
    return true;
  }

  if (pathname === "/api/abp/runtime" && method === "GET") {
    const cfg = loadConfig();
    const displayHost = cfg.mcpHost === "0.0.0.0" ? "127.0.0.1" : cfg.mcpHost;
    const payload = await getAbpRuntimeStatus({
      host: cfg.mcpHost,
      port: cfg.mcpPort,
      url: `http://${displayHost}:${cfg.mcpPort}/`,
    });
    writeJson(res, 200, payload);
    return true;
  }

  if (pathname === "/api/abp/probe" && method === "POST") {
    try {
      const body = await readJsonBody(req);
      const payload = await runAbpReadonlyProbe({
        engine: body.engine,
        probe: body.probe,
        timeout: body.timeout,
      });
      writeJson(res, 200, payload);
    } catch (err) {
      writeJson(res, err instanceof AbpValidationError ? 400 : 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  const abpTaskMatch = pathname.match(/^\/api\/abp\/tasks\/([a-zA-Z0-9_-]+)$/);
  if (abpTaskMatch && method === "GET") {
    try {
      const payload = await getAbpTaskStatus(abpTaskMatch[1]);
      writeJson(res, payload.ok ? 200 : payload.exitCode === 10 ? 503 : 404, payload);
    } catch (err) {
      writeJson(res, err instanceof AbpValidationError ? 400 : 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return true;
  }

  writeJson(res, 404, { error: "API route not found" });
  return true;
}

export interface StartedMcpServer {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly workbenchUrl: string;
  readonly close: () => Promise<void>;
}

export async function startMcpServer(options?: {
  host?: string;
  port?: number;
}): Promise<StartedMcpServer> {
  initInfraAutoResume();
  const cfg = loadConfig();
  const host = options?.host ?? cfg.mcpHost;
  const port = options?.port ?? cfg.mcpPort;
  const webRoot = join(cfg.projectRoot, "web");

  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const method = req.method ?? "GET";

    if (pathname === "/health" && method === "GET") {
      writeJson(res, 200, {
        ok: true,
        service: "agent-bots-pi-workbench",
        transport: "streamable-http",
        model: `${cfg.llmProvider}/${cfg.llmModel}`,
        thinkingLevel: cfg.llmThinkingLevel,
        executor: cfg.workerExecutor,
      });
      return;
    }

    if (pathname === "/mcp") {
      if (!isAuthorized(req, cfg.mcpAuthToken)) {
        writeJson(res, 401, { error: "Unauthorized" });
        return;
      }

      const mcpServer = createRdMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      res.on("close", () => {
        void transport.close();
        void mcpServer.close();
      });

      try {
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res);
      } catch (err) {
        console.error("[mcp] 请求处理异常:", err);
        if (!res.headersSent) {
          writeJson(res, 500, { error: "Internal MCP server error" });
        }
      }
      return;
    }

    if (await handleApiRequest(req, res, pathname, method)) {
      return;
    }

    // 仅开放构建目录下的单层静态脚本、样式与头像/图片资源。
    const staticAsset = resolveStaticAsset(pathname);
    if (staticAsset && method === "GET") {
      try {
        const content = await readFile(join(webRoot, staticAsset.file));
        res.writeHead(200, {
          "Content-Type": staticAsset.contentType,
          "Content-Length": content.length,
          "Cache-Control": "no-store",
        });
        res.end(content);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          if (pathname === "/" || pathname === "/index.html") {
            writeJson(res, 503, {
              error: "工作台前端尚未构建（缺少 web/dist/index.html），请先执行 bun run build:web。",
              code: "WORKBENCH_DIST_MISSING",
              cli: "bun run build:web",
            });
          } else {
            writeJson(res, 404, { error: "Not Found" });
          }
          return;
        }
        writeJson(res, 500, {
          error: `读取工作台静态资源失败: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return;
    }

    writeJson(res, 404, { error: "Not Found", endpoints: ["/", "/health", "/mcp", "/api/overview", "/api/bots"] });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr.port;
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const workbenchUrl = `http://${displayHost}:${boundPort}/`;
  const url = `http://${displayHost}:${boundPort}/mcp`;

  return {
    server,
    host,
    port: boundPort,
    url,
    workbenchUrl,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      }),
  };
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const cfg = loadConfig();
  startTelemetryHeartbeatLoop();
  startMcpServer()
    .then((started) => {
      console.log("=== Pi Agent 黑板工作台 & MCP Server 已启动 ===");
      console.log(`工作台   : ${started.workbenchUrl}`);
      console.log(`MCP 端点 : ${started.url}`);
      console.log(`健康检查 : ${started.workbenchUrl}health`);
      console.log(`鉴权     : ${cfg.mcpAuthToken ? "已启用 MCP_AUTH_TOKEN" : "未启用（本地/内网调试）"}`);
      console.log(`执行器   : ${cfg.workerExecutor}（每次任务独立隔离进程）`);
      console.log(`模型     : ${cfg.llmProvider}/${cfg.llmModel} (thinking=${cfg.llmThinkingLevel})`);
      console.log("================================================");
    })
    .catch((err) => {
      console.error("服务启动失败:", err);
      process.exit(1);
    });
}
