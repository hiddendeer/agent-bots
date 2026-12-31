import { listBots } from "../blackboard/bot-store.ts";
import type { TaskType } from "../blackboard/state.ts";
import { loadConfig } from "../config/env.ts";
import { callResilientLlm } from "../engine/llm-resilience.ts";
import { getLobbyTopic, type LobbyMessage } from "./lobby-store.ts";
import { getBackendPersona } from "./personas.ts";

/**
 * 大厅管理员「话题去噪提炼为完整任务」服务：
 * - 一个真实群聊话题往往混杂问候、闲聊、跑题吐槽和正式讨论；
 * - 当用户在某条消息上点击「转为任务」（或顶部「整理成任务」）时，
 *   管理员通读本话题相关上下文，以用户选中的消息为锚点：
 *   1) 自动过滤无关闲聊与问候；
 *   2) 把散落在多轮对话（以及员工转交/补充）中的背景、规则、技术点、测试点收集齐；
 *   3) 合成为结构完整、可直接上看板执行的任务草稿（含标题、模式、人数建议、正文、验收标准）。
 */

export interface DistilledTaskDraft {
  readonly title: string;
  readonly mode: TaskType;
  readonly maxMembers: number;
  readonly maxRounds: number;
  readonly requiredTags: string[];
  readonly requirement: string;
  readonly acceptanceCriteria: string[];
  readonly filteredNoiseCount: number;
  readonly summaryNote: string;
  readonly sourceMessageIds: string[];
}

const VALID_MODES = new Set<TaskType>([
  "team-collab",
  "rd-pipeline",
  "prd-review",
  "review",
  "code-and-verify",
]);

function extractOutputText(responseJson: Record<string, unknown>): string {
  if (typeof responseJson.output_text === "string" && responseJson.output_text.trim()) {
    return responseJson.output_text;
  }
  const output = responseJson.output;
  if (Array.isArray(output)) {
    for (const item of output) {
      if (item && typeof item === "object") {
        const content = (item as { content?: unknown }).content;
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part && typeof part === "object") {
              const text = (part as { text?: unknown }).text;
              if (typeof text === "string" && text.trim()) {
                return text;
              }
            }
          }
        }
      }
    }
  }
  const choices = responseJson.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const msg = (choices[0] as { message?: { content?: unknown } }).message;
    if (typeof msg?.content === "string") return msg.content;
  }
  return "";
}

function parseJsonObject(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("提炼结果不含合法 JSON");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

function formatTranscript(messages: readonly LobbyMessage[], anchorId?: string): string {
  return messages
    .map((m, idx) => {
      const marker = anchorId && m.id === anchorId ? " 【★用户选中锚点】" : "";
      const role = m.role === "user" ? "用户" : m.role === "system" ? "系统" : m.authorName;
      const meta = m.kind === "proposal" && m.proposedTitle ? ` [方案：${m.proposedTitle}]` : m.handoffToName ? ` [转交给 ${m.handoffToName}]` : "";
      const raw = m.content.trim();
      const body = raw.length > 700 ? `${raw.slice(0, 700)}\n...(已截断长文)` : raw;
      return `[${idx + 1}] id=${m.id} ${role}${meta}${marker}：\n${body}`;
    })
    .join("\n\n");
}

function buildFallbackDraft(
  messages: readonly LobbyMessage[],
  anchor: LobbyMessage | undefined,
  topicTitle: string,
): DistilledTaskDraft {
  const userMsgs = messages.filter((m) => m.role === "user");
  const botMsgs = messages.filter((m) => m.role === "bot");
  const relevant = anchor ? [anchor, ...userMsgs.slice(-1)] : [...userMsgs.slice(-2), ...botMsgs.slice(-3)];
  const unique = [...new Map(relevant.map((m) => [m.id, m])).values()];
  const mode: TaskType =
    anchor?.suggestedMode && VALID_MODES.has(anchor.suggestedMode)
      ? anchor.suggestedMode
      : botMsgs.length >= 2
        ? "team-collab"
        : "prd-review";

  return {
    title: anchor?.proposedTitle || topicTitle || "大厅讨论任务",
    mode,
    maxMembers: mode === "team-collab" ? Math.min(4, Math.max(2, new Set(botMsgs.map((b) => b.authorId)).size)) : 1,
    maxRounds: mode === "team-collab" ? 4 : 2,
    requiredTags: anchor?.proposedTags?.slice(0, 4) ?? [],
    requirement: unique
      .map((m) => `### ${m.role === "user" ? "用户想法" : m.authorName}\n${m.content}`)
      .join("\n\n"),
    acceptanceCriteria: ["完整覆盖讨论中提到的核心诉求与边界条件", "输出清晰可落地的结论或清单"],
    filteredNoiseCount: Math.max(0, messages.length - unique.length),
    summaryNote: "已按兜底规则汇集相关讨论内容，请确认后发布。",
    sourceMessageIds: unique.map((m) => m.id),
  };
}

export async function distillTopicToTask(input: {
  topicId: string;
  anchorMessageId?: string;
}): Promise<DistilledTaskDraft> {
  const topic = getLobbyTopic(input.topicId);
  if (!topic) {
    throw new Error("未找到对应话题。");
  }
  const meaningful = topic.messages.filter((m) => m.role !== "system");
  if (meaningful.length === 0) {
    throw new Error("这个话题里还没有可提炼的对话内容。");
  }

  const anchor = input.anchorMessageId
    ? meaningful.find((m) => m.id === input.anchorMessageId)
    : undefined;

  const roster = listBots({ includeDisabled: false })
    .map((b) => {
      const p = getBackendPersona(b);
      return `- ${p.displayName}（${p.jobTitle}）：${b.description}`;
    })
    .join("\n");

  const instructions = [
    "你是「大厅管理员」，负责把一段真实群聊话题提炼成一张**信息完整、可直接上看板执行**的任务单。",
    "",
    "你必须做到：",
    "1. **精准去噪**：如果话题中混有问候（如「大家好」「有人吗」）、闲聊、午餐/天气/情绪吐槽等与目标任务**无关**的消息，全部丢弃并如实统计 `filteredNoiseCount`！",
    "2. **跨轮次收集完整信息**：如果用户指定了【★用户选中锚点】，请以该锚点为核心主题，把**整个话题中所有与该主题相关**的用户原始诉求、同事补充、转交讨论、规则约束、技术注意点、测试点全部合并整理进 `requirement`（结构化 Markdown：包含「背景与目标 / 核心需求 / 讨论达成要点 / 注意事项」），不要漏掉关键细节！",
    "3. **合理选择协作模式**：",
    "   - 跨角色需要多人协作 → `team-collab`（maxMembers 2–4）",
    "   - 产品需求评审到研发排期再到测试用例 → `rd-pipeline`",
    "   - 单纯评审需求/输出清单 → `prd-review`（maxMembers 1）",
    "   - 单纯只读代码审查 → `review`（maxMembers 1）",
    "   - 需要改代码并独立验收 → `code-and-verify`",
    "4. **只输出纯 JSON，不要输出任何额外说明**：",
    "{",
    '  "title": "精炼清晰的任务标题（≤24字）",',
    '  "mode": "team-collab | rd-pipeline | prd-review | review | code-and-verify",',
    '  "maxMembers": 1,',
    '  "maxRounds": 4,',
    '  "requiredTags": ["最多4个短标签"],',
    '  "requirement": "结构完整、可直接交给员工执行的多段 Markdown 正文",',
    '  "acceptanceCriteria": ["具体可验收条目1", "条目2"],',
    '  "filteredNoiseCount": 0,',
    '  "summaryNote": "1句简短提示，如：已汇总 3 轮告警弹窗相关讨论，并过滤 2 条问候闲聊",',
    '  "sourceMessageIds": ["被纳入提炼的消息 id"]',
    "}",
  ].join("\n");

  const userPrompt = [
    `## 话题标题：${topic.title}`,
    "",
    "## 在岗团队参考",
    roster,
    "",
    `## 完整群聊记录（共 ${meaningful.length} 条）`,
    formatTranscript(meaningful, input.anchorMessageId),
  ].join("\n");

  const cfg = loadConfig();
  try {
    const res = await callResilientLlm({
      instructions,
      input: userPrompt,
      timeoutMs: 55_000,
      thinkingLevelOverride: cfg.dispatcherThinkingLevel,
    });
    const raw = res.text.trim();
    const parsed = parseJsonObject(raw);

    const rawMode = typeof parsed.mode === "string" ? parsed.mode : "";
    const mode: TaskType = VALID_MODES.has(rawMode as TaskType) ? (rawMode as TaskType) : "team-collab";
    const requirement =
      typeof parsed.requirement === "string" && parsed.requirement.trim()
        ? parsed.requirement.trim()
        : buildFallbackDraft(meaningful, anchor, topic.title).requirement;
    const validIds = new Set(meaningful.map((m) => m.id));
    const sourceMessageIds = Array.isArray(parsed.sourceMessageIds)
      ? parsed.sourceMessageIds.filter((id): id is string => typeof id === "string" && validIds.has(id))
      : [];

    return {
      title:
        typeof parsed.title === "string" && parsed.title.trim()
          ? parsed.title.trim().slice(0, 40)
          : anchor?.proposedTitle || topic.title || "大厅讨论任务",
      mode,
      maxMembers: Math.max(1, Math.min(8, Number(parsed.maxMembers) || (mode === "team-collab" ? 3 : 1))),
      maxRounds: Math.max(1, Math.min(12, Number(parsed.maxRounds) || 4)),
      requiredTags: Array.isArray(parsed.requiredTags)
        ? parsed.requiredTags.filter((t): t is string => typeof t === "string" && Boolean(t.trim())).slice(0, 4)
        : [],
      requirement,
      acceptanceCriteria: Array.isArray(parsed.acceptanceCriteria)
        ? parsed.acceptanceCriteria.filter((c): c is string => typeof c === "string" && Boolean(c.trim())).slice(0, 6)
        : [],
      filteredNoiseCount: Math.max(0, Math.round(Number(parsed.filteredNoiseCount) || 0)),
      summaryNote:
        typeof parsed.summaryNote === "string" && parsed.summaryNote.trim()
          ? parsed.summaryNote.trim()
          : "已自动从本话题汇总相关内容并过滤无关闲聊。",
      sourceMessageIds,
    };
  } catch (err) {
    console.warn("[distill-task] LLM 提炼降级到规则汇总:", err instanceof Error ? err.message : String(err));
    return buildFallbackDraft(meaningful, anchor, topic.title);
  }
}
