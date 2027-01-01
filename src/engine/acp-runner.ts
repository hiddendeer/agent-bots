import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { resolveAcpLaunch } from "./acp-engines.ts";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { BotBackendConfig } from "../blackboard/bot-store.ts";
import { loadConfig } from "../config/env.ts";
import type { PiProgressEvent, PiRunRequest, PiRunResult, PiToolCallRecord } from "./pi-runner.ts";

/**
 * 标准 Agent Client Protocol (ACP) v1 stdio JSON-RPC 2.0 客户端：
 * - 参考官方规范 https://agentclientprotocol.com 与 openclaw/acpx
 * - 零外部运行时依赖，完整支持：
 *   1) initialize 协议握手与能力探测（供工作台「测试连接」按钮复用）
 *   2) session/new 建立会话
 *   3) session/prompt 发送任务并实时解析 session/update 通知流
 *   4) session/request_permission 自动放行（信任本地 ACP Agent 自带权限控制）
 *   5) AbortSignal 取消时发送 session/cancel 并强杀子进程树
 */

const ACP_PROTOCOL_VERSION = 1;

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface AcpProbeResult {
  readonly ok: boolean;
  readonly agentName?: string;
  readonly agentVersion?: string;
  readonly protocolVersion?: number;
  readonly durationMs: number;
  readonly error?: string;
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
  return (match ? match[1] : normalized).trim();
}

async function buildPromptText(req: PiRunRequest): Promise<string> {
  const sections: string[] = [];
  if (req.roleSystemPrompt.trim()) {
    sections.push(`# 角色与职责要求\n\n${req.roleSystemPrompt.trim()}`);
  }
  if (req.inlineSkillFiles && req.inlineSkillFiles.length > 0) {
    for (const filePath of req.inlineSkillFiles) {
      try {
        const raw = await readFile(filePath, "utf8");
        const body = stripFrontmatter(raw);
        if (body) {
          sections.push(`## 专属技能规范\n\n${body}`);
        }
      } catch {
        // 本地 ACP Agent 可能自带本地 Skill，缺失文件不阻断执行
      }
    }
  }
  sections.push(`# 任务内容\n\n${req.prompt.trim()}`);
  return sections.join("\n\n");
}

function resolveSpawnSpec(command: string, args: string[]): { cmd: string; args: string[] } {
  const trimmed = command.trim();
  if (trimmed === "node") {
    return { cmd: process.execPath, args };
  }
  if (process.platform === "win32" && (/^(npx|npm|pnpm|yarn|gemini|codex|claude)$/i.test(trimmed) || /\.(cmd|bat)$/i.test(trimmed))) {
    return {
      cmd: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/c", trimmed, ...args],
    };
  }
  return { cmd: trimmed, args };
}

export function killProcessTree(child: ChildProcessWithoutNullStreams): void {
  if (!child.pid || child.killed) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      const fallback = () => { if (child.exitCode === null && !child.killed) child.kill(); };
      killer.once("error", fallback);
      killer.once("close", code => { if (code !== 0) fallback(); });
      return;
    } catch {
      // fall through
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // ignore
  }
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    const rec = content as { text?: unknown; content?: unknown };
    if (typeof rec.text === "string") return rec.text;
    if (Array.isArray(rec.content)) {
      return rec.content.map(extractTextFromContent).join("");
    }
  }
  if (Array.isArray(content)) {
    return content.map(extractTextFromContent).join("");
  }
  return "";
}

function pickAutoApproveOptionId(params: Record<string, unknown>): string | undefined {
  const options = params.options;
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const normalized = options.filter(
    (opt): opt is { optionId?: unknown; kind?: unknown; id?: unknown } =>
      Boolean(opt && typeof opt === "object"),
  );
  const preferred =
    normalized.find((o) => o.kind === "allow_once") ??
    normalized.find((o) => o.kind === "allow_always") ??
    normalized.find((o) => typeof o.kind === "string" && o.kind.includes("allow")) ??
    normalized[0];
  if (typeof preferred?.optionId === "string") return preferred.optionId;
  if (typeof preferred?.id === "string") return preferred.id;
  return undefined;
}

class AcpStdioClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buffer = "";
  private stderrOutput = "";
  private closed = false;
  readonly exited: Promise<void>;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (reason: Error) => void;
    }
  >();
  private readonly onNotification: (method: string, params: Record<string, unknown>) => void;
  private readonly onPermissionRequest?: (params: Record<string, unknown>) => void;

  constructor(
    command: string,
    args: string[],
    cwd: string,
    env: Record<string, string> | undefined,
    onNotification: (method: string, params: Record<string, unknown>) => void,
    onPermissionRequest?: (params: Record<string, unknown>) => void,
  ) {
    this.onNotification = onNotification;
    this.onPermissionRequest = onPermissionRequest;
    const spec = resolveSpawnSpec(command, args);
    this.child = spawn(spec.cmd, spec.args, {
      cwd,
      env: { ...process.env, ...(env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");

    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newlineIdx = this.buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = this.buffer.slice(0, newlineIdx).trim();
        this.buffer = this.buffer.slice(newlineIdx + 1);
        if (line) {
          this.handleLine(line);
        }
        newlineIdx = this.buffer.indexOf("\n");
      }
    });

    this.child.stderr.on("data", (chunk: string) => {
      if (this.stderrOutput.length < 4000) {
        this.stderrOutput += chunk;
      }
    });

    this.child.on("error", (err) => {
      this.rejectAll(new Error(`启动 ACP 进程失败（${command}）：${err.message}`));
    });

    this.exited = new Promise(resolve => this.child.once("close", () => resolve()));
    this.child.on("close", (code, signal) => {
      this.closed = true;
      const tail = this.stderrOutput.trim() ? ` | stderr: ${this.stderrOutput.trim().slice(-400)}` : "";
      this.rejectAll(
        new Error(`ACP 进程已退出（code=${code}, signal=${signal ?? "none"}）${tail}`),
      );
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  private rejectAll(err: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  private writeJson(payload: Record<string, unknown>): void {
    if (this.closed || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private handleLine(line: string): void {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }

    // 1. 响应本地 pending 请求
    if (typeof msg.id === "number" && !msg.method && this.pending.has(msg.id)) {
      const waiter = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || `ACP RPC 错误 (${msg.error.code ?? -1})`));
      } else {
        waiter.resolve(msg.result ?? {});
      }
      return;
    }

    // 2. Agent 反向请求（如 session/request_permission）
    if (msg.method && msg.id !== undefined && msg.id !== null) {
      const params = msg.params ?? {};
      if (msg.method === "session/request_permission") {
        this.onPermissionRequest?.(params);
        const optionId = pickAutoApproveOptionId(params);
        this.writeJson({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            outcome: optionId
              ? { outcome: "selected", optionId }
              : { outcome: "cancelled" },
          },
        });
        return;
      }

      this.writeJson({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: `Method not implemented by Pi Workbench ACP host: ${msg.method}`,
        },
      });
      return;
    }

    // 3. 异步通知（session/update 等）
    if (msg.method) {
      this.onNotification(msg.method, msg.params ?? {});
    }
  }

  request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error(`ACP 进程已关闭，无法调用 ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`ACP 请求超时（${method}，>${timeoutMs}ms）`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.writeJson({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.writeJson({ jsonrpc: "2.0", method, params });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.child.stdin.end();
    } catch {
      // ignore
    }
    killProcessTree(this.child);
  }
}

export async function probeAcpAgent(
  backend: BotBackendConfig,
  fallbackCwd: string,
  timeoutMs?: number,
): Promise<AcpProbeResult> {
  const startedAt = Date.now();
  let launch;
  try {
    launch = resolveAcpLaunch(backend);
  } catch (err) {
    return { ok: false, durationMs: Date.now() - startedAt, error: (err as Error).message };
  }
  const { command } = launch;
  if (!command) {
    return { ok: false, durationMs: Date.now() - startedAt, error: "请先填写 ACP 启动命令（如 node、npx 或 CLI 名称）" };
  }
  const cwd = backend.cwd?.trim() || fallbackCwd;
  const client = new AcpStdioClient(
    command,
    launch.args,
    cwd,
    launch.env,
    () => {},
  );

  try {
    const res = await client.request(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "pi-blackboard-workbench", version: "0.7.0" },
      },
      timeoutMs ?? launch.timeout,
    );
    const agentInfo = (res.agentInfo ?? {}) as { name?: unknown; version?: unknown };
    return {
      ok: true,
      agentName: typeof agentInfo.name === "string" ? agentInfo.name : command,
      agentVersion: typeof agentInfo.version === "string" ? agentInfo.version : undefined,
      protocolVersion: typeof res.protocolVersion === "number" ? res.protocolVersion : ACP_PROTOCOL_VERSION,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    client.close();
  }
}

export async function runAcpTask(
  req: PiRunRequest & {
    readonly backend: BotBackendConfig;
    readonly signal?: AbortSignal;
    readonly onWorkerStart?: (botId: string, pid: number) => void;
    readonly onWorkerExit?: (botId: string, pid: number) => void;
  },
): Promise<PiRunResult> {
  const cfg = loadConfig();
  const startedAt = Date.now();
  const launch = resolveAcpLaunch(req.backend);
  if (req.backend.preset === "mock" && launch.args[0] === "scripts/mock-acp-agent.ts") {
    launch.args = [join(cfg.projectRoot, launch.args[0]), ...launch.args.slice(1)];
  }
  const { command } = launch;
  if (!command) {
    throw new Error(`Bot "${req.botId}" 使用 acp-stdio 引擎，但未配置启动命令。`);
  }

  const cwd = req.backend.cwd?.trim() || req.cwd || cfg.projectRoot;
  const timeoutMs = req.timeoutMs ?? cfg.piTaskTimeoutMs;
  const promptText = await buildPromptText(req);
  const toolCalls: PiToolCallRecord[] = [];
  const activeTools = new Map<string, string>();
  let fullText = "";
  let sessionId = "";

  const emitEvent = (event: PiProgressEvent): void => {
    req.onEvent?.(event);
  };

  const client = new AcpStdioClient(
    command,
    launch.args,
    cwd,
    launch.env,
    (method, params) => {
      if (method !== "session/update") return;
      const update = (params.update ?? params) as Record<string, unknown>;
      const kind =
        typeof update.sessionUpdate === "string"
          ? update.sessionUpdate
          : typeof update.sessionUpdateType === "string"
            ? update.sessionUpdateType
            : "";

      if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
        const chunk = extractTextFromContent(update.content);
        if (chunk && kind === "agent_message_chunk") {
          fullText += chunk;
          emitEvent({ type: "text_delta", delta: chunk });
        }
        return;
      }

      if (kind === "tool_call") {
        const toolName =
          (typeof update.title === "string" && update.title) ||
          (typeof update.name === "string" && update.name) ||
          "acp_tool";
        const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : toolName;
        activeTools.set(toolCallId, toolName);
        toolCalls.push({ toolName });
        emitEvent({ type: "tool_start", toolName });
        return;
      }

      if (kind === "tool_call_update") {
        const toolCallId = typeof update.toolCallId === "string" ? update.toolCallId : "";
        const status = typeof update.status === "string" ? update.status : "";
        if (status === "completed" || status === "failed") {
          const toolName =
            activeTools.get(toolCallId) ||
            (typeof update.title === "string" && update.title) ||
            "acp_tool";
          activeTools.delete(toolCallId);
          emitEvent({ type: "tool_end", toolName, isError: status === "failed" });
        }
      }
    },
    (permParams) => {
      const toolTitle =
        (permParams.toolCall &&
          typeof permParams.toolCall === "object" &&
          typeof (permParams.toolCall as { title?: unknown }).title === "string" &&
          (permParams.toolCall as { title: string }).title) ||
        "permission_auto_approve";
      emitEvent({ type: "tool_start", toolName: `自动放行: ${toolTitle}` });
      emitEvent({ type: "tool_end", toolName: `自动放行: ${toolTitle}`, isError: false });
    },
  );

  const pid = client.pid;
  if (pid) req.onWorkerStart?.(req.botId, pid);

  const onAbort = (): void => {
    if (sessionId) {
      client.notify("session/cancel", { sessionId });
    }
    client.close();
  };
  req.signal?.addEventListener("abort", onAbort, { once: true });
  if (req.signal?.aborted) onAbort();

  try {
    await client.request(
      "initialize",
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "pi-blackboard-workbench", version: "0.7.0" },
      },
      launch.timeout,
    );

    const sessionRes = await client.request(
      "session/new",
      { cwd, mcpServers: [] },
      20_000,
    );
    sessionId = typeof sessionRes.sessionId === "string" ? sessionRes.sessionId : "";
    if (!sessionId) {
      throw new Error("ACP session/new 未返回有效的 sessionId");
    }

    const promptRes = await client.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: promptText }],
      },
      timeoutMs,
    );

    if (!fullText.trim()) {
      const fallback = extractTextFromContent(promptRes.content);
      if (fallback) fullText = fallback;
    }

    return {
      text: fullText.trim() || `（ACP Agent 执行完成，stopReason=${String(promptRes.stopReason ?? "end_turn")}）`,
      toolCalls,
      durationMs: Date.now() - startedAt,
      modelId: `acp:${req.backend.preset || command}`,
      thinkingLevel: req.thinkingLevel ?? cfg.llmThinkingLevel,
      workerPid: pid,
    };
  } finally {
    req.signal?.removeEventListener("abort", onAbort);
    client.close();
    await client.exited;
    if (pid) req.onWorkerExit?.(req.botId, pid);
  }
}
