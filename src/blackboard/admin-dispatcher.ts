import { getExecutionContext } from "../engine/task-context.ts";
import { loadConfig } from "../config/env.ts";
import { callResilientLlm } from "../engine/llm-resilience.ts";
import { buildMemoryContextBlock } from "../memory/index.ts";
import {
  type BotProfile,
  canAcceptDispatchByCredit,
  canLeadByCredit,
  getCreditTier,
  getCreditTierLabel,
  eligibleMember,
  projectPriority,
  listBots,
  scoreAndSelectBot,
} from "./bot-store.ts";
import { canImplement, requestsImplementation } from "./task-policy.ts";
import type { TaskType } from "./state.ts";

export interface TeamAssignmentMember {
  readonly botId: string;
  readonly botName: string;
  readonly roleInTeam: string;
  readonly isLead: boolean;
}

export interface AdminDispatchDecision {
  readonly ts: string;
  readonly source: "admin-llm" | "fallback-rule";
  readonly model: string;
  readonly thinkingLevel: string;
  readonly status: "matched" | "insufficient";
  readonly team: TeamAssignmentMember[];
  readonly leadBotId: string | null;
  readonly reason: string;
  readonly missingCapabilities: string[];
  readonly durationMs: number;
  readonly fallbackNote?: string;
}

export interface AdminDispatchInput {
  readonly requirement: string;
  readonly taskType: TaskType;
  readonly requiredTags?: readonly string[];
  readonly acceptanceCriteria?: readonly string[];
  readonly maxMembers: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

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
    throw new Error(`黑板管理员返回内容不含合法 JSON: ${candidate.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

function buildRosterSummary(bots: readonly BotProfile[]): string {
  const project = getExecutionContext()?.project;
  return bots
    .map((b, idx) => {
      const member = project?.members.find(m => m.botId === b.id);
      const duty = member ? JSON.stringify({ 项目职责: member.roleInProject, 候补: !!member.reserve, 优先领队: b.id === project?.leadBotId }) : "";
      const tierLabel = getCreditTierLabel(getCreditTier(b.creditScore));
      const leadFlag = canLeadByCredit(b.creditScore) ? "可任领队" : "观察期·禁任领队";
      return `${idx + 1}. id="${b.id}" | 名称="${b.name}" | 信用分=${b.creditScore}（${tierLabel}，${leadFlag}） | 能力简介="${b.description}" | 不擅长边界="${b.antiScope}" ${duty}`;
    })
    .join("\n");
}

/**
 * 黑板管理员（Blackboard Admin）单次 LLM 智能派单与选领队引擎：
 * - 通读所有启用 Bot 的自然语言「能力简介 + 不擅长边界 + 信用分」，仅发 1 次轻量 LLM 请求；
 * - 宁缺毋滥：若花名册中没有真正匹配该领域能力的 Bot（如剪视频却只有代码 Bot），
 *   返回 status="insufficient" 并列出建议新建的 Bot 类型，绝不硬凑乱派单；
 * - 若成功组队，在同一请求内一并指定 1 名「领队（leadBotId）」负责统筹派活与收口交付；
 * - 仅当管理员 LLM 调用失败/超时/解析失败时，才自动回退至旧规则兜底。
 */
export async function dispatchWithBlackboardAdmin(
  input: AdminDispatchInput,
): Promise<AdminDispatchDecision> {
  const cfg = loadConfig();
  const startedAt = Date.now();
  const implementation = getExecutionContext()?.implementation || requestsImplementation(input.requirement);
  const enabledForMode = listBots({ includeDisabled: false }).filter((b) =>
    eligibleMember(b) && b.supportedTaskTypes.includes(input.taskType) &&
    (!implementation || canImplement(b, getExecutionContext()?.project)),
  );
  // 信用硬约束：<70 分（限单）自动暂停主动派单
  const restrictedBots = enabledForMode.filter((b) => !canAcceptDispatchByCredit(b.creditScore));
  const availableBots = enabledForMode.filter((b) => canAcceptDispatchByCredit(b.creditScore));

  const target = getExecutionContext()?.targetBotId;
  const named = availableBots.find(b => b.id === target && (b.creditScore >= 90 || b.id === getExecutionContext()?.reworkLead));
  if (named) {
    return {
      ts: nowIso(), source: "fallback-rule", model: cfg.dispatcherModel,
      thinkingLevel: cfg.dispatcherThinkingLevel, status: "matched",
      team: [{ botId: named.id, botName: named.name, roleInTeam: "指定主责", isLead: true }],
      leadBotId: named.id, reason: "项目指定同事", missingCapabilities: [], durationMs: 0,
    };
  }
  if (target || availableBots.length === 0) {
    const extra =
      restrictedBots.length > 0
        ? `（另有 ${restrictedBots.map((b) => `${b.name}[${b.creditScore}分-限单]`).join("、")} 因信用低于 70 暂停主动派单）`
        : "";
    return {
      ts: nowIso(),
      source: "admin-llm",
      model: cfg.dispatcherModel,
      thinkingLevel: cfg.dispatcherThinkingLevel,
      status: "insufficient",
      team: [],
      leadBotId: null,
      reason: `当前花名册中没有支持模式 "${input.taskType}" 且信用达标（≥70）的启用 Bot${extra}。`,
      missingCapabilities:
        restrictedBots.length > 0
          ? ["恢复限单员工接单资格"]
          : [`支持 ${input.taskType} 的专职 Bot`],
      durationMs: Date.now() - startedAt,
    };
  }

  const botMap = new Map(availableBots.map((b) => [b.id, b]));

  const systemPrompt = [
    "你是「黑板管理员（Blackboard Admin）」，负责根据任务真实领域意图与 Bot 花名册中的自然语言能力简介，做一次精准的智能组队与领队任命。",
    "",
    "必须严格遵守以下原则：",
    "1. **宁缺毋滥（最关键红线）**：仔细核对每个 Bot 的「能力简介」与「不擅长边界」。如果任务的核心领域（例如视频剪辑、导演分镜、平面设计、法务合同、财务审计等）在现有花名册中**没有任何真正匹配能力的 Bot**，绝不允许硬凑研发/代码/PRD Bot 去顶替！必须返回 `status: \"insufficient\"` 并在 `missingCapabilities` 中建议应新建哪些专长 Bot。",
    "2. **最小精干小队**：从真正匹配任务的 Bot 中挑选 1 到 maxMembers 名组成小队，不要为了凑人数拉入无关 Bot。",
    "3. **同时任命 1 名领队（leadBotId）**：所有 Bot 地位平级，但必须指定小队中 1 名最懂全局拆解、且信用分较高的成员担任本次任务的领队，负责统筹分工与汇总收口。",
    "4. **只输出纯 JSON，不要输出任何额外解释文本**。",
    "",
    "返回 JSON 格式：",
    "{",
    '  "status": "matched" | "insufficient",',
    '  "team": [{ "botId": "花名册中的准确id", "roleInTeam": "该成员在本队负责的具体子职责（≤20字）" }],',
    '  "leadBotId": "team 中的 1 个 botId（insufficient 时填 null）",',
    '  "reason": "1-2 句说明为何选这几个 Bot 与为何由它担任领队（或为何判定能力缺口）",',
    '  "missingCapabilities": ["insufficient 时列出建议新建的专长 Bot 名称，如 视频导演 Bot、剪辑合成 Bot；matched 时为空数组"]',
    "}",
  ].join("\n");

  const memCtx = await buildMemoryContextBlock({
    projectId: getExecutionContext()?.project?.id,
    query: input.requirement.slice(0, 400),
    maxChars: 420,
    touchRecall: true,
  }).catch(() => ({ text: "", recalledIds: [] }));

  const userPrompt = [
    `## 待派发任务`,
    input.requirement,
    "",
    input.requiredTags && input.requiredTags.length > 0
      ? `## 发布者补充标签参考（非强制）\n${input.requiredTags.join(", ")}\n`
      : "",
    input.acceptanceCriteria && input.acceptanceCriteria.length > 0
      ? `## 验收条款\n${input.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n`
      : "",
    memCtx.text ? `## 团队历史偏好与共识（派单参考）\n${memCtx.text}\n` : "",
    `## 本次小队人数上限\n最多 **${input.maxMembers}** 名 Bot。`,
    "",
    `## 当前可用 Bot 花名册（共 ${availableBots.length} 名）`,
    "满足能力和权限要求时优先使用常驻成员和优先领队，能力不足时可邀请本项目候补。职责仅描述分工，不改变工具权限。",
    buildRosterSummary(availableBots),
  ].join("\n");

  try {
    const res = await callResilientLlm({
      instructions: systemPrompt,
      input: userPrompt,
      timeoutMs: 30_000,
      thinkingLevelOverride: cfg.dispatcherThinkingLevel,
    });
    const rawText = res.text;
    const parsed = parseJsonObject(rawText);

    const status = parsed.status === "matched" ? "matched" : "insufficient";
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : status === "matched"
          ? "黑板管理员已根据能力简介完成组队与领队任命。"
          : "当前花名册缺少匹配该任务领域的专长 Bot。";
    const missingCapabilities = Array.isArray(parsed.missingCapabilities)
      ? parsed.missingCapabilities
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .map((s) => s.trim())
      : [];

    if (status === "insufficient") {
      return {
        ts: nowIso(),
        source: "admin-llm",
        model: cfg.dispatcherModel,
        thinkingLevel: cfg.dispatcherThinkingLevel,
        status: "insufficient",
        team: [],
        leadBotId: null,
        reason,
        missingCapabilities:
          missingCapabilities.length > 0 ? missingCapabilities : ["对应领域的专职 Bot"],
        durationMs: Date.now() - startedAt,
      };
    }

    const rawTeam = Array.isArray(parsed.team) ? parsed.team : [];
    const seen = new Set<string>();
    const validTeam: Array<{ bot: BotProfile; roleInTeam: string }> = [];

    for (const item of rawTeam) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { botId?: unknown; roleInTeam?: unknown };
      const botId = typeof rec.botId === "string" ? rec.botId.trim() : "";
      if (!botId || seen.has(botId)) continue;
      const bot = botMap.get(botId);
      if (!bot) continue;
      const duty = typeof rec.roleInTeam === "string" ? rec.roleInTeam : "";
      if ((/\bbuild\b/i.test(duty) || requestsImplementation(duty)) &&
          !canImplement(bot, getExecutionContext()?.project)) continue;
      seen.add(botId);
      validTeam.push({
        bot,
        roleInTeam:
          typeof rec.roleInTeam === "string" && rec.roleInTeam.trim()
            ? rec.roleInTeam.trim()
            : bot.name,
      });
      if (validTeam.length >= input.maxMembers) break;
    }

    if (validTeam.length === 0) {
      return {
        ts: nowIso(),
        source: "admin-llm",
        model: cfg.dispatcherModel,
        thinkingLevel: cfg.dispatcherThinkingLevel,
        status: "insufficient",
        team: [],
        leadBotId: null,
        reason: `${reason}（管理员未选中任何花名册内有效 Bot，已按能力缺口拦截）`,
        missingCapabilities:
          missingCapabilities.length > 0 ? missingCapabilities : ["对应领域的专职 Bot"],
        durationMs: Date.now() - startedAt,
      };
    }

    const requestedLead =
      typeof parsed.leadBotId === "string" ? parsed.leadBotId.trim() : "";
    const eligibleLeads = validTeam.filter((m) => canLeadByCredit(m.bot.creditScore));
    if (eligibleLeads.length === 0) {
      // 小队全员都在观察期（70–89）：尝试从花名册外部补位 1 名高信用且支持该模式的领队？不强塞不相关角色，诚实拦截提示人工介入
      const probationNames = validTeam.map((m) => `${m.bot.name}(${m.bot.creditScore}分)`).join("、");
      return {
        ts: nowIso(),
        source: "admin-llm",
        model: cfg.dispatcherModel,
        thinkingLevel: cfg.dispatcherThinkingLevel,
        status: "insufficient",
        team: [],
        leadBotId: null,
        reason: `匹配的候选成员（${probationNames}）当前均处于观察期（<90 分，不可担任领队），请先恢复其中至少一位 AI同事的领队资格或添加新 AI同事。`,
        missingCapabilities: ["信用≥90 可任领队的负责人"],
        durationMs: Date.now() - startedAt,
      };
    }

    const project = getExecutionContext()?.project;
    const preferred = Math.max(...eligibleLeads.map(m => projectPriority(m.bot.id, project)));
    const candidates = eligibleLeads.filter(m => projectPriority(m.bot.id, project) === preferred);
    const requestedEligible = candidates.find((m) => m.bot.id === requestedLead)?.bot;
    const leadBot =
      requestedEligible ??
      [...candidates].sort((a, b) => b.bot.creditScore - a.bot.creditScore)[0].bot;

    const leadGuardNote =
      requestedLead && requestedLead !== leadBot.id
        ? `（按项目分工与信用条件改任 ${leadBot.name}[${leadBot.creditScore}分] 为领队）`
        : "";

    return {
      ts: nowIso(),
      source: "admin-llm",
      model: cfg.dispatcherModel,
      thinkingLevel: cfg.dispatcherThinkingLevel,
      status: "matched",
      team: validTeam.map((m) => ({
        botId: m.bot.id,
        botName: m.bot.name,
        roleInTeam: m.roleInTeam,
        isLead: m.bot.id === leadBot.id,
      })),
      leadBotId: leadBot.id,
      reason: `${reason}${leadGuardNote}`,
      missingCapabilities: [],
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    // 管理员 LLM 调用失败时，按约定自动回退旧规则兜底
    const errMsg = err instanceof Error ? err.message : String(err);
    const fallback = scoreAndSelectBot({
      implementation,
      taskType: input.taskType,
      requiredTags: input.requiredTags,
      requireLeadEligible: true,
    });
    if (!fallback.chosen) {
      return {
        ts: nowIso(),
        source: "fallback-rule",
        model: cfg.dispatcherModel,
        thinkingLevel: cfg.dispatcherThinkingLevel,
        status: "insufficient",
        team: [],
        leadBotId: null,
        reason: fallback.reason,
        missingCapabilities: ["对应领域的专职 Bot"],
        durationMs: Date.now() - startedAt,
        fallbackNote: errMsg,
      };
    }
    return {
      ts: nowIso(),
      source: "fallback-rule",
      model: cfg.dispatcherModel,
      thinkingLevel: cfg.dispatcherThinkingLevel,
      status: "matched",
      team: [
        {
          botId: fallback.chosen.id,
          botName: fallback.chosen.name,
          roleInTeam: "规则兜底主责执行",
          isLead: true,
        },
      ],
      leadBotId: fallback.chosen.id,
      reason: `管理员派单异常已自动回退规则兜底：${fallback.reason}`,
      missingCapabilities: [],
      durationMs: Date.now() - startedAt,
      fallbackNote: errMsg,
    };
  }
}
