import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultsInstruction } from "../blackboard/task-policy.ts";
import { requireProject } from "../blackboard/project-store.ts";
import { eligibleMember, EnginePermissionError, listBots, resolveBotAccess } from "../blackboard/bot-store.ts";
import { loadConfig } from "../config/env.ts";
import { buildMemoryContextBlock } from "../memory/index.ts";
import { killProcessTree, runAcpTask } from "./acp-runner.ts";
import {
  classifyError,
  getChannelSpec,
  InfraExecutionError,
  type ModelChannelSpec,
  recordChannelFailure,
  requireModelKey,
  recordChannelSuccess,
  selectPreferredChannel,
} from "./llm-resilience.ts";
import { type PiProgressEvent, type PiRunRequest, type PiRunResult, runPiTask } from "./pi-runner.ts";
import { getExecutionContext } from "./task-context.ts";

type WorkerWireMessage =
  | { readonly kind: "event"; readonly event: PiProgressEvent }
  | { readonly kind: "result"; readonly result: PiRunResult }
  | { readonly kind: "error"; readonly message: string };

const currentDir = dirname(fileURLToPath(import.meta.url));
const workerEntryPath = join(currentDir, "worker-entry.ts");

export interface ExtendedPiRunRequest extends PiRunRequest {
  readonly signal?: AbortSignal;
}

/**
 * 统一执行入口：
 * - process（默认）：每次任务拉起独立 Node 子进程跑 Pi SDK，通过 stdin/stdout JSONL 通信，执行完销毁。
 *   同时会自动绑定当前 AsyncLocalStorage 的 ExecutionContext（用于工作台实时 SSE 观测与中止强杀）。
 *   未来迁移到 Linux 云服务器 Docker 隔离时，只需将此处 spawn(process.execPath, ...) 替换为：
 *   spawn("docker", ["run", "--rm", "-i", "--cpus=2", "--memory=4g", "pi-worker:latest"], ...)
 *   上下游 LangGraph 节点和 JSONL 通信协议保持 100% 不变。
 * - inline：在当前进程内直接执行（仅建议本地快速调试使用）。
 */
export async function executeBotTask(req: ExtendedPiRunRequest): Promise<PiRunResult> {
  const cfg = loadConfig();
  const ctx = getExecutionContext();

  const mergedOnEvent = (event: PiProgressEvent): void => {
    req.onEvent?.(event);
    ctx?.onEvent?.(req.botId, event);
  };

  const signal = req.signal ?? ctx?.signal;
  if (signal?.aborted) {
    throw new Error(`Bot "${req.botId}" aborted before start.`);
  }

  // 自动召回「团队共识 + 项目上下文 + 该 AI同事个人历史教训」并注入系统提示词
  const memCtx = await buildMemoryContextBlock({
    projectId: ctx?.project?.id,
    query: req.prompt.slice(0, 600),
    botId: req.botId,
    maxChars: 650,
    touchRecall: true,
  }).catch(() => ({ text: "", recalledIds: [] }));
  let enrichedReq: ExtendedPiRunRequest = memCtx.text
    ? {
        ...req,
        roleSystemPrompt: `${req.roleSystemPrompt}\n\n## 团队记忆与你的历史经验（执行任务时务必参考并遵守）\n${memCtx.text}`,
      }
    : req;

  if (ctx?.useDefaults) {
    enrichedReq = { ...enrichedReq, prompt: `${enrichedReq.prompt}\n\n${defaultsInstruction}` };
  }

  // 根据 AI同事持久化配置路由执行引擎（pi-sdk / acp-stdio / 预留 pi-remote）
  const botProfile = listBots({ includeDisabled: true }).find((b) => b.id === req.botId);
  const project = ctx?.project && requireProject(ctx.project.id);
  const { backend, readOnly } = resolveBotAccess(botProfile, project, ctx?.allowWrite !== false);
  if (project && (!botProfile || !eligibleMember(botProfile, project))) {
    throw new EnginePermissionError("同事未获本项目执行权限，请检查项目团队与可写工具。");
  }
  if (project || readOnly) {
    enrichedReq = {
      ...enrichedReq,
      cwd: project?.rootPath ?? req.cwd,
      tools: readOnly ? req.tools.filter(t => ["read", "ls", "grep", "find"].includes(t)) : req.tools,
    };
  }
  if (backend?.type === "acp-stdio") {
    try {
      return await runAcpTask({
        ...enrichedReq,
        backend: project ? { ...backend, cwd: project.rootPath } : backend,
        onEvent: mergedOnEvent,
        signal,
        onWorkerStart: ctx?.onWorkerStart,
        onWorkerExit: ctx?.onWorkerExit,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      const cls = classifyError(err);
      if (cls.isInfra) {
        throw new InfraExecutionError(cls);
      }
      throw err;
    }
  }
  if (backend?.type === "pi-remote") {
    const endpoint = backend.remoteUrl || "未配置远程地址";
    throw new InfraExecutionError({
      category: "acp_unavailable",
      isInfra: true,
      retryable: false,
      shouldSwitchChannel: false,
      cooldownMs: 0,
      humanReason: `AI同事 "${req.botId}" 的远程 Pi 服务（${endpoint}）暂未启用，已免扣信用分。`,
      rawMessage: `pi-remote not ready: ${endpoint}`,
    });
  }

  const runOnChannel = async (spec: ModelChannelSpec): Promise<PiRunResult> => {
    const channelReq: PiRunRequest = {
      ...enrichedReq,
      providerId: spec.provider,
      baseUrl: spec.baseUrl,
      apiKey: spec.apiKey,
      modelId: spec.model,
      thinkingLevel: spec.id === "fallback" ? spec.thinkingLevel : (enrichedReq.thinkingLevel ?? spec.thinkingLevel),
      onEvent: mergedOnEvent,
    };
    if (cfg.workerExecutor === "inline") {
      ctx?.onWorkerStart?.(req.botId, process.pid);
      try {
        return await runPiTask(channelReq);
      } finally {
        ctx?.onWorkerExit?.(req.botId, process.pid);
      }
    }
    return runInIsolatedProcess(
      channelReq,
      channelReq.cwd,
      cfg.piTaskTimeoutMs,
      signal,
      ctx?.onWorkerStart,
      ctx?.onWorkerExit,
    );
  };

  const preferred = selectPreferredChannel() ?? getChannelSpec("primary")!;
  const fallback = getChannelSpec("fallback");
  const channelsToTry: ModelChannelSpec[] = [preferred];
  if (preferred.id === "primary" && fallback) {
    channelsToTry.push(fallback);
  }

  let lastErr: unknown;
  for (let i = 0; i < channelsToTry.length; i += 1) {
    const spec = channelsToTry[i];
    if (signal?.aborted) {
      throw new Error(`任务已人工中止（${req.botId}）`);
    }
    try {
      requireModelKey(spec.apiKey, spec.id);
      const result = await runOnChannel(spec);
      recordChannelSuccess(spec.id);
      return result;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      const cls = recordChannelFailure(spec.id, err);
      if (cls.isInfra && cls.shouldSwitchChannel && i + 1 < channelsToTry.length) {
        const next = channelsToTry[i + 1];
        console.warn(
          `[executor] ${spec.label} 遇到基础设施异常（${cls.humanReason}），自动切至备用通道 ${next.label} 继续执行`,
        );
        mergedOnEvent({
          type: "tool_start",
          toolName: `已自动切至备用模型: ${next.model}`,
        });
        mergedOnEvent({
          type: "tool_end",
          toolName: `已自动切至备用模型: ${next.model}`,
          isError: false,
        });
        continue;
      }
      if (cls.isInfra) {
        throw new InfraExecutionError(cls);
      }
      throw err;
    }
  }

  const finalCls = classifyError(lastErr);
  if (finalCls.isInfra) {
    throw new InfraExecutionError(finalCls);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function runInIsolatedProcess(
  req: PiRunRequest,
  projectRoot: string,
  defaultTimeoutMs: number,
  signal?: AbortSignal,
  onWorkerStart?: (botId: string, pid: number) => void,
  onWorkerExit?: (botId: string, pid: number) => void,
): Promise<PiRunResult> {
  const { onEvent, ...serializableReq } = req;
  const timeoutMs = (req.timeoutMs ?? defaultTimeoutMs) + 15_000;

  return new Promise<PiRunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [workerEntryPath], {
      cwd: projectRoot,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const childPid = child.pid;
    if (childPid) {
      onWorkerStart?.(req.botId, childPid);
    }

    let stdoutBuffer = "";
    let stderrOutput = "";
    let finalResult: PiRunResult | undefined;
    let workerError: string | undefined;
    let killedByTimeout = false;
    let killedByAbort = false;

    const killChild = (): void => killProcessTree(child);

    const onAbort = (): void => {
      killedByAbort = true;
      killChild();
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const killTimer = setTimeout(() => {
      killedByTimeout = true;
      killChild();
    }, timeoutMs);

    const cleanup = (): void => {
      clearTimeout(killTimer);
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      if (childPid) {
        onWorkerExit?.(req.botId, childPid);
      }
    };

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const frame = JSON.parse(trimmed) as WorkerWireMessage;
        if (frame.kind === "event") {
          onEvent?.(frame.event);
        } else if (frame.kind === "result") {
          finalResult = frame.result;
        } else if (frame.kind === "error") {
          workerError = frame.message;
        }
      } catch {
        stderrOutput += `\n[non-json stdout] ${trimmed}`;
      }
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      let newlineIdx = stdoutBuffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx);
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        handleLine(line);
        newlineIdx = stdoutBuffer.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrOutput += chunk;
    });

    child.on("error", (err) => {
      cleanup();
      rejectPromise(new Error(`Failed to spawn worker for bot "${req.botId}": ${err.message}`));
    });

    child.on("close", (code) => {
      cleanup();
      if (stdoutBuffer.trim()) {
        handleLine(stdoutBuffer);
      }

      if (killedByAbort) {
        rejectPromise(new Error(`任务已人工中止（Bot: ${req.botId}）`));
        return;
      }

      if (killedByTimeout) {
        rejectPromise(new Error(`Worker process for bot "${req.botId}" killed after ${timeoutMs}ms.`));
        return;
      }

      if (finalResult) {
        resolvePromise(finalResult);
        return;
      }

      const detail = workerError ?? (stderrOutput.trim() || `exit code ${code}`);
      rejectPromise(new Error(`Worker process for bot "${req.botId}" failed: ${detail}`));
    });

    child.stdin.on("error", () => {
      // 子进程提前退出时忽略 EPIPE，统一由 close 事件报错
    });
    child.stdin.end(`${JSON.stringify(serializableReq)}`);
  });
}
