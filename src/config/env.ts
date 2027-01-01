import "dotenv/config";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
export type WorkerExecutorMode = "process" | "inline";

const VALID_THINKING_LEVELS = new Set<string>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

const VALID_EXECUTOR_MODES = new Set<string>(["process", "inline"]);

export interface AppConfig {
  readonly projectRoot: string;
  readonly modelsPath: string;
  readonly runtimeAgentDir: string;
  readonly artifactsRoot: string;
  readonly mcpTasksDir: string;
  readonly llmProvider: string;
  readonly llmBaseUrl: string;
  readonly llmApiKey: string;
  readonly llmModel: string;
  readonly llmThinkingLevel: ThinkingLevel;
  readonly fallbackLlmProvider: string | undefined;
  readonly fallbackLlmApi: "openai-responses" | "openai-completions";
  readonly fallbackLlmBaseUrl: string | undefined;
  readonly fallbackLlmApiKey: string | undefined;
  readonly fallbackLlmModel: string | undefined;
  readonly dispatcherModel: string;
  readonly dispatcherThinkingLevel: ThinkingLevel;
  readonly piShellPath: string | undefined;
  readonly piTaskTimeoutMs: number;
  readonly maxVerifyRetries: number;
  readonly workerExecutor: WorkerExecutorMode;
  readonly mcpHost: string;
  readonly mcpPort: number;
  readonly mcpAuthToken: string | undefined;
  readonly feishuAppId: string | undefined;
  readonly feishuAppSecret: string | undefined;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(currentDir, "..", "..");

function parseThinkingLevel(raw: string | undefined): ThinkingLevel {
  const value = (raw ?? "medium").trim().toLowerCase();
  if (VALID_THINKING_LEVELS.has(value)) {
    return value as ThinkingLevel;
  }
  throw new Error(
    `Invalid LLM_THINKING_LEVEL "${raw}". Expected one of: ${[...VALID_THINKING_LEVELS].join(", ")}`,
  );
}

function parseWorkerExecutor(raw: string | undefined): WorkerExecutorMode {
  const value = (raw ?? "process").trim().toLowerCase();
  if (VALID_EXECUTOR_MODES.has(value)) {
    return value as WorkerExecutorMode;
  }
  throw new Error(
    `Invalid WORKER_EXECUTOR "${raw}". Expected one of: ${[...VALID_EXECUTOR_MODES].join(", ")}`,
  );
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === "") return fallback;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid ${name} "${raw}". Expected a positive integer.`);
  }
  return num;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw || raw.trim() === "") return fallback;
  const num = Number.parseInt(raw, 10);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid ${name} "${raw}". Expected a non-negative integer.`);
  }
  return num;
}

// On Windows the system bash.exe may only be a WSL launcher with no distro.
function gitBash(): string | undefined {
  if (process.platform !== "win32") return;
  for (const entry of (process.env.PATH ?? "").split(";")) {
    if (!entry || !existsSync(join(entry, "git.exe"))) continue;
    const bash = resolve(entry, "../bin/bash.exe");
    if (existsSync(bash)) return bash;
  }
}

const defaultGitBash = gitBash();

export function loadConfig(): AppConfig {
  const llmApiKey = process.env.LLM_API_KEY?.trim() ?? "";

  return {
    projectRoot,
    modelsPath: join(projectRoot, "config", "models.json"),
    runtimeAgentDir: join(projectRoot, ".runtime", "agent"),
    artifactsRoot: join(projectRoot, ".runtime", "artifacts"),
    mcpTasksDir: join(projectRoot, ".runtime", "mcp-tasks"),
    llmProvider: process.env.LLM_PROVIDER?.trim() || "sub2api",
    llmBaseUrl: process.env.LLM_BASE_URL?.trim() || "https://sub2api.hanchuess.net/v1",
    llmApiKey,
    llmModel: process.env.LLM_MODEL?.trim() || "gpt-6.1-terra",
    llmThinkingLevel: parseThinkingLevel(process.env.LLM_THINKING_LEVEL),
    fallbackLlmProvider: process.env.FALLBACK_LLM_PROVIDER?.trim() || undefined,
    fallbackLlmApi:
      process.env.FALLBACK_LLM_API?.trim() === "openai-responses"
        ? "openai-responses"
        : "openai-completions",
    fallbackLlmBaseUrl: process.env.FALLBACK_LLM_BASE_URL?.trim() || undefined,
    fallbackLlmApiKey: process.env.FALLBACK_LLM_API_KEY?.trim() || undefined,
    fallbackLlmModel: process.env.FALLBACK_LLM_MODEL?.trim() || undefined,
    dispatcherModel:
      process.env.DISPATCHER_MODEL?.trim() || process.env.LLM_MODEL?.trim() || "gpt-6.1-terra",
    dispatcherThinkingLevel: parseThinkingLevel(
      process.env.DISPATCHER_THINKING_LEVEL || "low",
    ),
    piShellPath: process.env.PI_SHELL_PATH?.trim() || defaultGitBash,
    piTaskTimeoutMs: parsePositiveInt(process.env.PI_TASK_TIMEOUT_MS, 180_000, "PI_TASK_TIMEOUT_MS"),
    maxVerifyRetries: parseNonNegativeInt(process.env.MAX_VERIFY_RETRIES, 2, "MAX_VERIFY_RETRIES"),
    workerExecutor: parseWorkerExecutor(process.env.WORKER_EXECUTOR),
    mcpHost: process.env.MCP_HOST?.trim() || "0.0.0.0",
    mcpPort: parsePositiveInt(process.env.MCP_PORT, 8787, "MCP_PORT"),
    mcpAuthToken: process.env.MCP_AUTH_TOKEN?.trim() || undefined,
    feishuAppId: process.env.FEISHU_APP_ID?.trim() || undefined,
    feishuAppSecret: process.env.FEISHU_APP_SECRET?.trim() || undefined,
  };
}
