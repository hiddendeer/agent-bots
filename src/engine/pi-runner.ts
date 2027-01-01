import { requireModelKey } from "./llm-resilience.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, type ThinkingLevel } from "../config/env.ts";

export interface PiToolCallRecord {
  readonly toolName: string;
  readonly isError?: boolean;
}

export type PiProgressEvent =
  | { readonly type: "tool_start"; readonly toolName: string }
  | { readonly type: "tool_end"; readonly toolName: string; readonly isError: boolean }
  | { readonly type: "text_delta"; readonly delta: string };

export interface PiRunRequest {
  readonly botId: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly roleSystemPrompt: string;
  readonly tools: string[];
  readonly skillPaths?: string[];
  /**
   * 显式内联注入到系统提示词的 Skill 文件路径（去除 YAML frontmatter）。
   * 适合规范严格的专职 Bot，确保 100% 遵循格式且省去模型额外调 read 读规范的轮次。
   */
  readonly inlineSkillFiles?: string[];
  readonly providerId?: string;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly modelId?: string;
  readonly thinkingLevel?: ThinkingLevel;
  readonly timeoutMs?: number;
  readonly onEvent?: (event: PiProgressEvent) => void;
}

export interface PiRunResult {
  readonly text: string;
  readonly toolCalls: PiToolCallRecord[];
  readonly durationMs: number;
  readonly modelId: string;
  readonly thinkingLevel: ThinkingLevel;
  readonly workerPid?: number;
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
  return (match ? match[1] : normalized).trim();
}

async function buildEffectiveSystemPrompt(
  roleSystemPrompt: string,
  inlineSkillFiles: string[] | undefined,
): Promise<string> {
  if (!inlineSkillFiles || inlineSkillFiles.length === 0) {
    return roleSystemPrompt;
  }

  const sections: string[] = [roleSystemPrompt];
  for (const filePath of inlineSkillFiles) {
    const raw = await readFile(filePath, "utf8");
    const body = stripFrontmatter(raw);
    if (body) {
      sections.push(`\n\n## 角色专属技能规范\n\n${body}`);
    }
  }
  return sections.join("");
}

export async function runPiTask(req: PiRunRequest): Promise<PiRunResult> {
  const cfg = loadConfig();
  const startedAt = Date.now();
  const providerId = req.providerId ?? cfg.llmProvider;
  const modelId = req.modelId ?? cfg.llmModel;
  const baseUrl = req.baseUrl ?? cfg.llmBaseUrl;
  const apiKey = req.apiKey ?? cfg.llmApiKey;
  requireModelKey(apiKey);
  const thinkingLevel = req.thinkingLevel ?? cfg.llmThinkingLevel;
  const timeoutMs = req.timeoutMs ?? cfg.piTaskTimeoutMs;

  const modelRuntime = await ModelRuntime.create({
    authPath: join(cfg.runtimeAgentDir, "auth.json"),
    modelsPath: cfg.modelsPath,
  });
  await modelRuntime.setRuntimeApiKey(providerId, apiKey);

  const baseModel = modelRuntime.getModel(providerId, modelId);
  if (!baseModel) {
    throw new Error(
      `Model "${providerId}/${modelId}" not found in ${cfg.modelsPath}.`,
    );
  }
  const model = {
    ...baseModel,
    baseUrl,
  };

  const settingsManager = SettingsManager.inMemory({
    ...(cfg.piShellPath ? { shellPath: cfg.piShellPath } : {}),
    retry: { enabled: true, maxRetries: 2 },
  });

  const effectiveSystemPrompt = await buildEffectiveSystemPrompt(
    req.roleSystemPrompt,
    req.inlineSkillFiles,
  );

  const resourceLoader = new DefaultResourceLoader({
    cwd: req.cwd,
    agentDir: cfg.runtimeAgentDir,
    settingsManager,
    noExtensions: true,
    noThemes: true,
    noPromptTemplates: true,
    noSkills: true,
    additionalSkillPaths: req.skillPaths ?? [],
    appendSystemPromptOverride: (base) => [...base, effectiveSystemPrompt],
  });
  await resourceLoader.reload();

  const { session } = await createAgentSession({
    cwd: req.cwd,
    agentDir: cfg.runtimeAgentDir,
    model,
    thinkingLevel,
    modelRuntime,
    resourceLoader,
    tools: req.tools,
    sessionManager: SessionManager.inMemory(req.cwd),
    settingsManager,
  });

  const toolCalls: PiToolCallRecord[] = [];
  let timedOut = false;

  const unsubscribe = session.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      toolCalls.push({ toolName: event.toolName });
      req.onEvent?.({ type: "tool_start", toolName: event.toolName });
    } else if (event.type === "tool_execution_end") {
      const last = [...toolCalls].reverse().find((c) => c.toolName === event.toolName);
      if (last) {
        (last as { isError?: boolean }).isError = Boolean(event.isError);
      }
      req.onEvent?.({
        type: "tool_end",
        toolName: event.toolName,
        isError: Boolean(event.isError),
      });
    } else if (
      event.type === "message_update" &&
      event.assistantMessageEvent.type === "text_delta"
    ) {
      req.onEvent?.({ type: "text_delta", delta: event.assistantMessageEvent.delta });
    }
  });

  const timer = setTimeout(() => {
    timedOut = true;
    void session.abort();
  }, timeoutMs);

  try {
    await session.prompt(req.prompt);
    if (timedOut) {
      throw new Error(`Bot "${req.botId}" timed out after ${timeoutMs}ms.`);
    }

    const last = session.messages.findLast(m => m.role === "assistant");
    if (last?.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted")) {
      throw new Error(last.errorMessage || "Pi SDK 请求中断，未生成交付结果");
    }
    const text = session.getLastAssistantText() ?? "";
    return {
      text,
      toolCalls,
      durationMs: Date.now() - startedAt,
      modelId: model.id,
      thinkingLevel,
      workerPid: process.pid,
    };
  } finally {
    clearTimeout(timer);
    unsubscribe();
    session.dispose();
  }
}
