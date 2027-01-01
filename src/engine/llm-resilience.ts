import { EventEmitter } from "node:events";
import { loadConfig, type ThinkingLevel } from "../config/env.ts";
import { JsonTextFieldStreamer } from "../lobby/ag-ui.ts";

/**
 * 弹性模型通道与基础设施容错中心（Resilience & Circuit Breaker）：
 * 1. 故障分级：严格区分「基础设施故障（429/额度/5xx/断网/Key/ACP启动失败）」与「AI同事交付问题」；
 *    基础设施故障绝不扣 AI同事信用分，任务自动暂停并在通道恢复后自动续跑。
 * 2. 自动退避重试：对瞬时限流 / 5xx / 网络波动自动退避重试（尊重 Retry-After 响应头）。
 * 3. 主备自动切换：主通道（sub2api/gpt-6.1-terra）超额或连续报错时，全局熔断并无缝切换至备用通道（glm/glm-5.3-flash）。
 * 4. 后台探测自愈：熔断冷却期满后后台自动发轻量探针，恢复即自动切回主通道并唤醒挂起任务。
 */

export type ErrorCategory =
  | "quota_exceeded"
  | "rate_limit"
  | "auth_error"
  | "server_error"
  | "network_error"
  | "acp_unavailable"
  | "business_error";

export type ChannelId = "primary" | "fallback";
export type ChannelApiKind = "openai-responses" | "openai-completions";

export interface ErrorClassification {
  readonly category: ErrorCategory;
  readonly isInfra: boolean;
  readonly retryable: boolean;
  readonly shouldSwitchChannel: boolean;
  readonly cooldownMs: number;
  readonly humanReason: string;
  readonly rawMessage: string;
}

export interface ModelChannelSpec {
  readonly id: ChannelId;
  readonly provider: string;
  readonly api: ChannelApiKind;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly thinkingLevel: ThinkingLevel;
  readonly label: string;
}

export interface ChannelRuntimeState {
  readonly id: ChannelId;
  readonly provider: string;
  readonly model: string;
  readonly label: string;
  status: "healthy" | "open";
  consecutiveFailures: number;
  lastError?: string;
  lastCategory?: ErrorCategory;
  lastFailureAt?: string;
  openUntil?: string;
}

export interface SystemHealthSnapshot {
  readonly status: "healthy" | "degraded" | "unavailable";
  readonly activeChannel: ChannelId | null;
  readonly activeModelLabel: string;
  readonly bannerText: string;
  readonly primary: ChannelRuntimeState;
  readonly fallback: ChannelRuntimeState | null;
  readonly updatedAt: string;
}

export class InfraExecutionError extends Error {
  readonly isInfra = true;
  readonly classification: ErrorClassification;

  constructor(classification: ErrorClassification) {
    super(classification.humanReason);
    this.name = "InfraExecutionError";
    this.classification = classification;
  }
}

export function hasModelKey(key: string | undefined): boolean {
  return !!key?.trim() && !/(?:placeholder|^test$|^dummy$|^invalid$|^your[-_ ]?(?:api[-_ ]?)?key|^change[-_ ]?me$|^sk-?x+$)/i.test(key.trim());
}

export function requireModelKey(key: string, channel: ChannelId = "primary"): void {
  if (hasModelKey(key)) return;
  const name = channel === "primary" ? "LLM_API_KEY" : "FALLBACK_LLM_API_KEY";
  const message = `Pi 模型需要有效的 ${name}，请在 .env 中填写后重启服务。可写同事也可在「环境」切换到本机 ACP。`;
  throw new InfraExecutionError({
    category: "auth_error", isInfra: true, retryable: false, shouldSwitchChannel: true,
    cooldownMs: 0, humanReason: message, rawMessage: message,
  });
}

export function classifyError(err: unknown): ErrorClassification {
  if (err instanceof InfraExecutionError) {
    return err.classification;
  }
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();

  // 1. ACP 本地进程不可用（未安装 / 命令不存在 / 启动崩溃）
  if (
    lower.includes("启动 acp 进程失败") ||
    lower.includes("acp 进程已退出") ||
    lower.includes("acp 请求超时") ||
    lower.includes("未配置启动命令") ||
    (lower.includes("enoent") && lower.includes("acp"))
  ) {
    return {
      category: "acp_unavailable",
      isInfra: true,
      retryable: false,
      shouldSwitchChannel: false,
      cooldownMs: 0,
      humanReason: `本地 ACP 智能体暂不可用（${raw.slice(0, 120)}）`,
      rawMessage: raw,
    };
  }

  // 2. 额度耗尽 / 余额不足（直接熔断主通道并切换备用，无需原地反复重试）
  if (
    lower.includes("insufficient_quota") ||
    lower.includes("quota exceeded") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("insufficient balance") ||
    lower.includes("billing") ||
    lower.includes("http 402") ||
    lower.includes("402 ") ||
    raw.includes("余额不足") ||
    raw.includes("额度") ||
    raw.includes("欠费")
  ) {
    return {
      category: "quota_exceeded",
      isInfra: true,
      retryable: false,
      shouldSwitchChannel: true,
      cooldownMs: 180_000,
      humanReason: "大模型额度已用尽或余额不足",
      rawMessage: raw,
    };
  }

  // 3. 鉴权 / Key 失效
  if (
    /^(?:401|403)\b/.test(lower) ||
    lower.includes("http 401") ||
    lower.includes("http 403") ||
    lower.includes("invalid_api_key") ||
    lower.includes("incorrect api key") ||
    lower.includes("unauthorized") ||
    raw.includes("密钥无效")
  ) {
    return {
      category: "auth_error",
      isInfra: true,
      retryable: false,
      shouldSwitchChannel: true,
      cooldownMs: 300_000,
      humanReason: "模型鉴权失败，请检查 .env 的 LLM_API_KEY 或备用通道密钥后重启服务",
      rawMessage: "模型鉴权失败",
    };
  }

  // 4. 限流（HTTP 429）：先退避重试，仍失败则切备用
  if (
    lower.includes("http 429") ||
    lower.includes("429 ") ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("too many requests") ||
    raw.includes("限流") ||
    raw.includes("频率超限")
  ) {
    return {
      category: "rate_limit",
      isInfra: true,
      retryable: true,
      shouldSwitchChannel: true,
      cooldownMs: 90_000,
      humanReason: "大模型通道触发限流（HTTP 429）",
      rawMessage: raw,
    };
  }

  // 5. 服务端 5xx / 过载
  if (
    /http 5\d\d|\b50[0234]\b|bad gateway|service unavailable|gateway timeout|overloaded|internal server error/i.test(
      raw,
    )
  ) {
    return {
      category: "server_error",
      isInfra: true,
      retryable: true,
      shouldSwitchChannel: true,
      cooldownMs: 60_000,
      humanReason: "大模型服务端暂时异常（5xx / 过载）",
      rawMessage: raw,
    };
  }

  // 6. 网络 / 超时 / 断连
  if (
    /econnrefused|econnreset|etimedout|enotfound|ehostunreach|fetch failed|network|socket hang up|timed out|timeout|请求超时|killed after|aborterror|operation was aborted/i.test(
      raw,
    )
  ) {
    const isTimeout = /timed out|timeout|请求超时|aborterror|operation was aborted/i.test(raw);
    return {
      category: "network_error",
      isInfra: true,
      // 超时已等待完整窗口，有备用通道时直接熔断秒切，不再原地重复干等第二轮
      retryable: !isTimeout,
      shouldSwitchChannel: true,
      cooldownMs: 60_000,
      humanReason: isTimeout ? "大模型通道响应超时" : "大模型网络连接中断",
      rawMessage: raw,
    };
  }

  return {
    category: "business_error",
    isInfra: false,
    retryable: false,
    shouldSwitchChannel: false,
    cooldownMs: 0,
    humanReason: raw || "未知执行错误",
    rawMessage: raw,
  };
}

export function isInfraError(err: unknown): boolean {
  return classifyError(err).isInfra;
}

// ===== 通道配置读取 =====
export function getChannelSpec(id: ChannelId): ModelChannelSpec | null {
  const cfg = loadConfig();
  if (id === "primary") {
    return {
      id: "primary",
      provider: cfg.llmProvider,
      api: "openai-responses",
      baseUrl: cfg.llmBaseUrl,
      apiKey: cfg.llmApiKey,
      model: cfg.llmModel,
      thinkingLevel: cfg.llmThinkingLevel,
      label: `${cfg.llmProvider}/${cfg.llmModel}`,
    };
  }
  if (!cfg.fallbackLlmProvider || !cfg.fallbackLlmBaseUrl || !cfg.fallbackLlmApiKey || !cfg.fallbackLlmModel) {
    return null;
  }
  return {
    id: "fallback",
    provider: cfg.fallbackLlmProvider,
    api: cfg.fallbackLlmApi,
    baseUrl: cfg.fallbackLlmBaseUrl,
    apiKey: cfg.fallbackLlmApiKey,
    model: cfg.fallbackLlmModel,
    thinkingLevel: "low",
    label: `${cfg.fallbackLlmProvider}/${cfg.fallbackLlmModel}`,
  };
}

// ===== 全局熔断状态机 =====
const healthBus = new EventEmitter();
healthBus.setMaxListeners(100);

const channelStates = new Map<ChannelId, ChannelRuntimeState>();
let probeLoopTimer: ReturnType<typeof setInterval> | null = null;
let probingInFlight = false;

function ensureChannelState(id: ChannelId): ChannelRuntimeState | null {
  const spec = getChannelSpec(id);
  if (!spec) return null;
  let existing = channelStates.get(id);
  if (!existing) {
    existing = {
      id,
      provider: spec.provider,
      model: spec.model,
      label: spec.label,
      status: "healthy",
      consecutiveFailures: 0,
    };
    channelStates.set(id, existing);
  }
  return existing;
}

function isChannelOpen(st: ChannelRuntimeState | null): boolean {
  if (!st || st.status !== "open") return false;
  if (st.openUntil && Date.now() >= Date.parse(st.openUntil)) {
    // 冷却期已过，允许半开探测尝试
    return false;
  }
  return true;
}

function emitHealth(): void {
  healthBus.emit("change", getSystemHealthSnapshot());
}

export function subscribeSystemHealth(
  listener: (snapshot: SystemHealthSnapshot) => void,
): () => void {
  healthBus.on("change", listener);
  return () => healthBus.off("change", listener);
}

export function getSystemHealthSnapshot(): SystemHealthSnapshot {
  const primary = ensureChannelState("primary")!;
  const fallback = ensureChannelState("fallback");
  const primaryOpen = isChannelOpen(primary);
  const fallbackOpen = fallback ? isChannelOpen(fallback) : true;

  let status: SystemHealthSnapshot["status"] = "healthy";
  let activeChannel: ChannelId | null = "primary";
  let activeModelLabel = primary.label;
  let bannerText = "";

  if (!primaryOpen) {
    status = "healthy";
    activeChannel = "primary";
    activeModelLabel = primary.label;
  } else if (fallback && !fallbackOpen) {
    status = "degraded";
    activeChannel = "fallback";
    activeModelLabel = fallback.label;
    const reason = primary.lastCategory === "quota_exceeded"
      ? "主模型额度受限"
      : primary.lastCategory === "rate_limit"
        ? "主模型触发限流"
        : "主模型通道暂时波动";
    bannerText = `${reason}，已自动切换至备用通道（${fallback.model}）继续工作，恢复后将自动切回。`;
  } else {
    status = "unavailable";
    activeChannel = null;
    activeModelLabel = "等待恢复";
    bannerText = "主备大模型通道均暂时不可用，进行中的任务已自动暂停（不扣信用分），通道恢复后将自动续跑。";
  }

  return {
    status,
    activeChannel,
    activeModelLabel,
    bannerText,
    primary: { ...primary },
    fallback: fallback ? { ...fallback } : null,
    updatedAt: new Date().toISOString(),
  };
}

export function selectPreferredChannel(): ModelChannelSpec | null {
  const primary = ensureChannelState("primary");
  const fallback = ensureChannelState("fallback");
  if (primary && !isChannelOpen(primary)) {
    return getChannelSpec("primary");
  }
  if (fallback && !isChannelOpen(fallback)) {
    return getChannelSpec("fallback");
  }
  // 冷却期内的半开回退尝试
  return getChannelSpec("primary") ?? getChannelSpec("fallback");
}

export function recordChannelSuccess(id: ChannelId): void {
  const st = ensureChannelState(id);
  if (!st) return;
  const wasOpen = st.status === "open" || st.consecutiveFailures > 0;
  st.status = "healthy";
  st.consecutiveFailures = 0;
  st.lastError = undefined;
  st.lastCategory = undefined;
  st.openUntil = undefined;
  if (wasOpen) {
    console.log(`[llm-resilience] 通道 ${st.label} 已恢复健康`);
    emitHealth();
  }
}

export function recordChannelFailure(id: ChannelId, err: unknown): ErrorClassification {
  const cls = classifyError(err);
  const st = ensureChannelState(id);
  if (!st || !cls.isInfra || !hasModelKey(getChannelSpec(id)?.apiKey)) return cls;

  st.consecutiveFailures += 1;
  st.lastError = cls.humanReason;
  st.lastCategory = cls.category;
  st.lastFailureAt = new Date().toISOString();

  // 额度耗尽 / 鉴权失败 1 次即熔断；限流 / 5xx / 网络连续 2 次（或切备用前）熔断
  const threshold =
    cls.category === "quota_exceeded" || cls.category === "auth_error" ? 1 : 2;
  if (st.consecutiveFailures >= threshold || cls.shouldSwitchChannel) {
    st.status = "open";
    st.openUntil = new Date(Date.now() + Math.max(20_000, cls.cooldownMs)).toISOString();
    console.warn(
      `[llm-resilience] 通道 ${st.label} 已熔断至 ${st.openUntil}（原因：${cls.humanReason}）`,
    );
    emitHealth();
  }
  return cls;
}

/** 仅用于测试脚本或运维模拟验证熔断与自动恢复 */
export function simulateChannelFailure(id: ChannelId, reason: string, cooldownMs = 60_000): void {
  const st = ensureChannelState(id);
  if (!st) return;
  const cls = classifyError(new Error(reason));
  st.status = "open";
  st.consecutiveFailures = Math.max(2, st.consecutiveFailures + 1);
  st.lastError = cls.humanReason;
  st.lastCategory = cls.category === "business_error" ? "quota_exceeded" : cls.category;
  st.lastFailureAt = new Date().toISOString();
  st.openUntil = new Date(Date.now() + cooldownMs).toISOString();
  emitHealth();
}

export function resetChannelHealth(): void {
  for (const id of ["primary", "fallback"] as const) {
    const st = ensureChannelState(id);
    if (!st) continue;
    st.status = "healthy";
    st.consecutiveFailures = 0;
    st.lastError = undefined;
    st.lastCategory = undefined;
    st.openUntil = undefined;
  }
  emitHealth();
}

async function probeSingleChannel(spec: ModelChannelSpec): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    if (spec.api === "openai-responses") {
      const res = await fetch(`${spec.baseUrl.replace(/\/+$/, "")}/responses`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${spec.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: spec.model,
          input: "ping",
          reasoning: { effort: "low" },
        }),
        signal: controller.signal,
      });
      return res.ok;
    }
    const res = await fetch(`${spec.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${spec.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: spec.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 16,
      }),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function runRecoveryProbeOnce(): Promise<void> {
  if (probingInFlight) return;
  probingInFlight = true;
  try {
    for (const id of ["primary", "fallback"] as const) {
      const st = ensureChannelState(id);
      if (!st || st.status !== "open") continue;
      if (st.openUntil && Date.now() < Date.parse(st.openUntil)) continue;
      const spec = getChannelSpec(id);
      if (!spec || !hasModelKey(spec.apiKey)) continue;
      const ok = await probeSingleChannel(spec);
      if (ok) {
        recordChannelSuccess(id);
      } else {
        st.openUntil = new Date(Date.now() + 45_000).toISOString();
      }
    }
  } finally {
    probingInFlight = false;
  }
}

export function startHealthRecoveryLoop(): void {
  if (probeLoopTimer) return;
  probeLoopTimer = setInterval(() => {
    void runRecoveryProbeOnce();
  }, 20_000);
  probeLoopTimer.unref?.();
}

// ===== 统一 HTTP 弹性调用（支持 Responses API + Chat Completions，非流式与流式）=====
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(res: Response): number | null {
  const val = res.headers.get("retry-after");
  if (!val) return null;
  const secs = Number(val);
  if (Number.isFinite(secs) && secs > 0 && secs <= 30) {
    return Math.round(secs * 1000);
  }
  return null;
}

function extractTextFromJson(json: Record<string, unknown>): string {
  if (typeof json.output_text === "string" && json.output_text.trim()) {
    return json.output_text;
  }
  const output = json.output;
  if (Array.isArray(output)) {
    for (const item of output) {
      if (item && typeof item === "object") {
        const content = (item as { content?: unknown }).content;
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part && typeof part === "object") {
              const text = (part as { text?: unknown }).text;
              if (typeof text === "string" && text.trim()) return text;
            }
          }
        }
      }
    }
  }
  const choices = json.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const msg = (choices[0] as { message?: { content?: unknown; reasoning_content?: unknown } }).message;
    if (typeof msg?.content === "string" && msg.content.trim()) return msg.content;
    if (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim()) {
      return msg.reasoning_content;
    }
  }
  return "";
}

async function fetchOnceOnChannel(params: {
  spec: ModelChannelSpec;
  instructions: string;
  input: string;
  stream: boolean;
  onTextDelta?: (delta: string) => void;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<{ text: string; retryAfterMs?: number }> {
  const { spec, instructions, input, stream, onTextDelta, signal, timeoutMs } = params;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onOuterAbort, { once: true });

  const base = spec.baseUrl.replace(/\/+$/, "");
  const isResponses = spec.api === "openai-responses";
  const endpoint = isResponses ? `${base}/responses` : `${base}/chat/completions`;
  const body = isResponses
    ? {
        model: spec.model,
        instructions,
        input,
        ...(stream ? { stream: true } : {}),
        reasoning: { effort: spec.thinkingLevel },
      }
    : {
        model: spec.model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: input },
        ],
        max_tokens: 4096,
        ...(stream ? { stream: true } : {}),
      };

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${spec.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(res);
      const err = new Error(`HTTP ${res.status}: ${errText.slice(0, 220)}`);
      (err as { retryAfterMs?: number | null }).retryAfterMs = retryAfterMs;
      throw err;
    }

    const contentType = res.headers.get("content-type") || "";
    if (!stream || !contentType.includes("text/event-stream") || !res.body) {
      const json = (await res.json()) as Record<string, unknown>;
      const raw = extractTextFromJson(json).trim();
      if (onTextDelta && raw) {
        const streamer = new JsonTextFieldStreamer();
        const decoded = streamer.push(raw);
        if (decoded) onTextDelta(decoded);
      }
      return { text: raw };
    }

    const streamer = new JsonTextFieldStreamer();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let sseFullText = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIdx = buffer.indexOf("\n\n");
      while (sepIdx !== -1) {
        const block = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        sepIdx = buffer.indexOf("\n\n");

        const dataLines = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim());
        for (const dataStr of dataLines) {
          if (!dataStr || dataStr === "[DONE]") continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(dataStr) as Record<string, unknown>;
          } catch {
            continue;
          }
          const evtType = typeof evt.type === "string" ? evt.type : "";
          if (evtType === "response.output_text.delta" && typeof evt.delta === "string") {
            sseFullText += evt.delta;
            const d = streamer.push(evt.delta);
            if (d) onTextDelta?.(d);
          } else if (evtType === "response.completed" && evt.response && typeof evt.response === "object") {
            if (!sseFullText) {
              const fb = extractTextFromJson(evt.response as Record<string, unknown>);
              if (fb) {
                sseFullText = fb;
                const d = streamer.push(fb);
                if (d) onTextDelta?.(d);
              }
            }
          } else if (Array.isArray(evt.choices)) {
            const first = evt.choices[0] as { delta?: { content?: unknown } } | undefined;
            if (typeof first?.delta?.content === "string") {
              sseFullText += first.delta.content;
              const d = streamer.push(first.delta.content);
              if (d) onTextDelta?.(d);
            }
          }
        }
      }
    }

    return { text: (sseFullText || streamer.fullRaw).trim() };
  } catch (err) {
    if (timedOut && !signal?.aborted) {
      throw new Error(`请求超时（${timeoutMs}ms）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onOuterAbort);
  }
}

export interface ResilientLlmResult {
  readonly text: string;
  readonly channel: ChannelId;
  readonly modelLabel: string;
  readonly switchedToFallback: boolean;
}

export async function callResilientLlm(params: {
  instructions: string;
  input: string;
  stream?: boolean;
  onTextDelta?: (delta: string) => void;
  onChannelSwitch?: (from: ModelChannelSpec, to: ModelChannelSpec, reason: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  thinkingLevelOverride?: ThinkingLevel;
}): Promise<ResilientLlmResult> {
  const timeoutMs = params.timeoutMs ?? 30_000;
  const primarySpec = getChannelSpec("primary");
  const fallbackSpec = getChannelSpec("fallback");
  if (!primarySpec) {
    throw new Error("未配置主大模型通道");
  }

  const effectivePrimary: ModelChannelSpec = params.thinkingLevelOverride
    ? { ...primarySpec, thinkingLevel: params.thinkingLevelOverride }
    : primarySpec;

  // 若主通道已熔断且备用可用，直接走备用通道，不重复撞墙
  const primaryState = ensureChannelState("primary");
  const ordered: ModelChannelSpec[] = [];
  if (primaryState && isChannelOpen(primaryState) && fallbackSpec) {
    ordered.push(fallbackSpec);
  } else {
    ordered.push(effectivePrimary);
    if (fallbackSpec) ordered.push(fallbackSpec);
  }

  let lastErr: unknown;
  let switched = false;

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const spec = ordered[idx];
    const maxAttempts = spec.id === "primary" ? 2 : 2;
    const backoffMs = [1200, 3500];

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (params.signal?.aborted) {
        throw new Error("aborted");
      }
      try {
        requireModelKey(spec.apiKey, spec.id);
        const res = await fetchOnceOnChannel({
          spec,
          instructions: params.instructions,
          input: params.input,
          stream: Boolean(params.stream),
          onTextDelta: params.onTextDelta,
          signal: params.signal,
          timeoutMs,
        });
        recordChannelSuccess(spec.id);
        return {
          text: res.text,
          channel: spec.id,
          modelLabel: spec.label,
          switchedToFallback: switched || spec.id === "fallback",
        };
      } catch (err) {
        if (params.signal?.aborted) throw err;
        lastErr = err;
        const cls = classifyError(err);
        const retryAfter = (err as { retryAfterMs?: number | null }).retryAfterMs;

        // 额度耗尽 / 鉴权失败直接熔断并切换下一通道，不原地白等
        if (!cls.retryable || attempt === maxAttempts - 1) {
          recordChannelFailure(spec.id, err);
          if (idx + 1 < ordered.length) {
            switched = true;
            params.onChannelSwitch?.(spec, ordered[idx + 1], cls.humanReason);
          }
          break;
        }

        const waitMs = retryAfter ?? backoffMs[attempt] ?? 2000;
        await sleep(waitMs, params.signal);
      }
    }
  }

  const finalCls = classifyError(lastErr);
  if (finalCls.isInfra) {
    throw new InfraExecutionError(finalCls);
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
