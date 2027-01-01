import { QuestionLimitError, authorizesDefaults, canImplement, requestsImplementation, defaultsInstruction } from "../blackboard/task-policy.ts";
import { writeBlackboardArtifact } from "../blackboard/artifacts.ts";
import {
  type BotProfile,
  eligibleMember,
  EnginePermissionError,
  getBotById,
  listBots,
} from "../blackboard/bot-store.ts";
import type {
  BlackboardStateUpdate,
  BlackboardStateValue,
  TeamMessage,
} from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";
import { getExecutionContext } from "../engine/task-context.ts";

interface HandoffCommand {
  readonly action: "invite" | "complete" | "escalate";
  readonly targetBotId?: string;
  readonly message: string;
  readonly reason?: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function stripHandoffBlock(raw: string): string {
  return raw.replace(/```handoff\s*[\s\S]*?```\s*$/i, "").trim();
}

function parseHandoff(raw: string): HandoffCommand {
  const match = raw.match(/```handoff\s*([\s\S]*?)```/i)
    ?? raw.match(/```json\s*(\{[^\x60]*"(?:status|action)"\s*:\s*"(?:ask|escalate)"[^\x60]*\})\s*```\s*$/i)
    ?? raw.match(/^\s*(\{[\s\S]*"(?:status|action)"\s*:\s*"(?:ask|escalate)"[\s\S]*\})\s*$/i);
  if (!match) {
    return {
      action: "complete",
      message: "未检测到 handoff 指令，默认收口交付。",
      reason: "no-handoff-block",
    };
  }
  try {
    const parsed = JSON.parse(match[1].trim()) as Record<string, unknown>;
    const action = parsed.status === "ask" || parsed.action === "ask" ? "escalate" :
      parsed.action === "invite" || parsed.action === "complete" || parsed.action === "escalate"
        ? parsed.action
        : "complete";
    const targetBotId =
      typeof parsed.targetBotId === "string" && parsed.targetBotId.trim()
        ? parsed.targetBotId.trim()
        : undefined;
    const message =
      typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : typeof parsed.question === "string" ? parsed.question : "请基于已有黑板记录继续推进。";
    const reason =
      typeof parsed.reason === "string" && parsed.reason.trim()
        ? parsed.reason.trim()
        : undefined;

    return { action, targetBotId, message, reason };
  } catch {
    return {
      action: "escalate",
      message: "交接指令 JSON 解析失败，申请人工决定。",
      reason: "invalid-handoff-json",
    };
  }
}

function buildTeamRosterText(
  teamPlan: BlackboardStateValue["teamPlan"],
  leadBotId: string,
): string {
  if (!teamPlan || teamPlan.length === 0) return "（单兵作战，无其他队员）";
  return teamPlan
    .map(
      (m) =>
        `- \`${m.botId}\` | ${m.botName} | ${m.botId === leadBotId ? "👑 领队" : "队员"} | 本队职责: ${m.roleInTeam}`,
    )
    .join("\n");
}

function buildExternalRosterText(excludeIds: ReadonlySet<string>): string {
  const others = listBots({ includeDisabled: false }).filter((b) => eligibleMember(b) && !excludeIds.has(b.id));
  if (others.length === 0) return "（无其他可临时拉入的外援 Bot）";
  return others
    .map((b) => `- \`${b.id}\` | ${b.name} | 简介: ${b.description}`)
    .join("\n");
}

/**
 * 「领队统筹 + 允许队员定向 @ 求助」组队协同节点：
 * - 由黑板管理员在 router 阶段已完成 1 次 LLM 智能组队与领队任命；
 * - 领队（leadBotId）统筹分工、向队员派活并最终统一汇总收口；
 * - 队员完成本职工作后默认交回 @领队，遇跨领域疑问或缺失可定向 @ 队友求助；
 * - 硬性通信预算熔断：maxRounds / maxMembers 超限立刻冻结交 Needs You。
 */
export async function teamCollabNode(
  state: BlackboardStateValue,
): Promise<BlackboardStateUpdate> {
  const ctx = getExecutionContext();
  const maxRounds = Math.max(1, state.teamBudget?.maxRounds ?? 6);
  const maxMembers = Math.max(1, state.teamBudget?.maxMembers ?? 4);
  const auditLines: string[] = [];

  const leadBotId = state.leadBotId || state.assignedBotId || state.teamMembers[0] || "";
  let currentBot: BotProfile | null = getBotById(leadBotId) ?? null;

  if (!currentBot) {
    const reason = `领队 Bot (${leadBotId || "空"}) 不存在或已停用，任务转入待人工介入。`;
    ctx?.onBreaker?.(reason);
    return {
      status: "FAILED",
      breakerReason: reason,
      workSummary: reason,
      auditLog: [`[${nowIso()}] breaker: ${reason}`],
    };
  }

  const members: string[] =
    state.teamMembers.length > 0 ? [...new Set(state.teamMembers)] : [currentBot.id];
  if (!members.includes(currentBot.id)) members.unshift(currentBot.id);

  const memberSet = new Set(members);
  const teamPlan = state.teamPlan ?? [];
  const messages: TeamMessage[] = [];
  const artifactSections: string[] = [];

  let prdReport = state.prdReport;
  let rdPlan = state.rdPlan;
  let qaTestcases = state.qaTestcases;
  let breakerReason = "";

  let lastHandoffInstruction =
    members.length > 1
      ? `你是黑板管理员任命的 **👑 领队（${currentBot.id}）**。请先完成你负责的核心分析产出，然后把明确的子任务交接给队内下一位尚未发言的队员（\`action: "invite"\`）。`
      : `你是黑板管理员任命的唯一执行 Bot（**👑 领队**）。请独立完成全部任务并用 \`action: "complete"\` 收口交付。`;

  for (let round = 1; round <= maxRounds; round += 1) {
    const bot = currentBot;
    const build = ctx?.implementation || requestsImplementation(state.requirement) ||
      (round > 1 && requestsImplementation(lastHandoffInstruction));
    if (build && (ctx?.allowWrite === false || !canImplement(bot, ctx?.project))) {
      throw new EnginePermissionError("当前同事无法写入项目，请在项目团队中选择具备写入工具的可写同事。");
    }
    const isLead = bot.id === leadBotId;
    const roleTag = isLead ? "👑 领队" : "队员";

    console.log(
      `[team-collab] 第 ${round}/${maxRounds} 轮 → ${roleTag} ${bot.id} (${bot.name}) [小队 ${members.length}/${maxMembers}]`,
    );

    const historyText =
      messages.length === 0
        ? "（你是本队第一位发言者，黑板尚无队友产出）"
        : messages
            .map(
              (m) =>
                `### 第 ${m.round} 轮 · ${m.isLead ? "👑 " : ""}${m.fromBotName} (${m.fromBotId}) → ${m.toBotId ? `@${m.toBotId}` : m.action}\n> 交接摘要：${m.message}\n\n${m.content}`,
            )
            .join("\n\n---\n\n");

    const criteriaBlock =
      state.acceptanceCriteria.length > 0
        ? state.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")
        : "（未指定额外验收条款）";

    const guidanceLines = isLead
      ? [
          `你的身份：**👑 领队**。你负责统筹小队进度、按分工指派尚未完成的队员，并在所有队员交回结果后统一汇总交付。`,
          `如还有小队成员未完成各自职责，请用 \`action: "invite"\` 指派下一位队员；若全部职责已完成，请汇总全队核心结论并用 \`action: "complete"\` 正式交付。`,
        ]
      : [
          `你的身份：**队员**（本队领队是 \`${leadBotId}\`）。请专注完成属于你的职责部分。`,
          `完成后**默认用 \`action: "invite"\` 交回 \`targetBotId: "${leadBotId}"\` 汇报给领队汇总**；如遇到跨领域疑问或需要其他队友补充，也可在预算内定向 \`@\` 对应队友求助。`,
        ];

    const stepKey = build ? "build" : bot.id;
    const defaults = ctx?.useDefaults || authorizesDefaults(state.requirement) || (ctx?.questions?.[stepKey] ?? 0) >= 2;
    const member = ctx?.project?.members.find(m => m.botId === bot.id);
    const protocolPrompt = [
      member?.roleInProject ? "本项目中的职责（仅供分工参考）" + JSON.stringify(member.roleInProject) : "",
      "所有接力节点以当前任务需求为准。用户改口时废弃旧目标。自行决定时采用主流默认值直接交付，文末列出假设，不再追问。",
      defaults ? defaultsInstruction : "只有无法合理假设的关键信息才可请示，同一步最多两次。",
      build ? "本轮是可写实现任务。请在项目目录实际写入文件并验证，不能仅给出建议或代码片段。" : "",
      "## 小队编制与领队统筹协议（强制遵守）",
      `当前轮次：**${round} / ${maxRounds}** ｜ 小队人数：**${members.length} / ${maxMembers}**`,
      "",
      "### 本队编制（由黑板管理员任命）",
      buildTeamRosterText(teamPlan, leadBotId),
      "",
      "### 队外备选外援（仅在发现确有能力缺口时按预算申请）",
      buildExternalRosterText(memberSet),
      "",
      ...guidanceLines,
      "",
      "**必须在回复末尾追加一个 ` ```handoff ` JSON 代码块**（三选一）：",
      "```handoff",
      '{ "action": "invite", "targetBotId": "目标botId", "message": "清晰的交接子任务或汇报摘要", "reason": "为何转交给他" }',
      "```",
      "或完成交付（通常由领队发出）：",
      "```handoff",
      '{ "action": "complete", "message": "团队最终交付总结", "reason": "小队分工已全部闭环" }',
      "```",
      "或遇到重大分歧/缺口申请人工决定：",
      "```handoff",
      '{ "action": "escalate", "message": "需要人工拍板的问题", "reason": "为何需要人工决定" }',
      "```",
      `注意：若剩余轮次 ≤ 1（当前第 ${round}/${maxRounds} 轮），请优先用 \`complete\` 收口或 \`escalate\` 升级人工。`,
    ].join("\n");

    const userPrompt = [
      `## 任务需求\n${state.requirement}`,
      "",
      `## 合同验收条款\n${criteriaBlock}`,
      "",
      `## 黑板已有团队产出\n${historyText}`,
      "",
      `## 你本轮要完成的指令\n${lastHandoffInstruction}`,
    ].join("\n");

    const execute = (prompt: string) => executeBotTask({
      botId: bot.id,
      cwd: state.workspaceDir,
      prompt,
      roleSystemPrompt: `${bot.systemPrompt}\n\n${protocolPrompt}`,
      tools: [...bot.tools],
      skillPaths: [...bot.skills],
      inlineSkillFiles: [...bot.inlineSkillFiles],
      onEvent: (event) => {
        if (event.type === "tool_start") {
          console.log(`  [${bot.id}] -> 调用工具: ${event.toolName}`);
        }
      },
    });

    let result = await execute(defaults ? userPrompt + "\n" + defaultsInstruction : userPrompt);
    let handoff = parseHandoff(result.text);
    if (defaults && handoff.action === "escalate") {
      result = await execute(userPrompt + "\n" + defaultsInstruction + "上一次请示已被拦截，请直接执行并提交结果。");
      handoff = parseHandoff(result.text);
      if (handoff.action === "escalate") {
        throw new QuestionLimitError("已达追问上限，执行同事未交付结果。请更换同事后重试。");
      }
    }
    const cleanContent = stripHandoffBlock(result.text) || result.text;

    if (bot.role === "prd-reviewer") prdReport = cleanContent;
    if (bot.role === "rd-planner") rdPlan = cleanContent;
    if (bot.role === "qa-designer") qaTestcases = cleanContent;

    artifactSections.push(
      `## 第 ${round} 轮 · ${isLead ? "👑 " : ""}${bot.name} (\`${bot.id}\`)\n\n${cleanContent}`,
    );

    const teamMsg: TeamMessage = {
      round,
      ts: nowIso(),
      fromBotId: bot.id,
      fromBotName: bot.name,
      isLead,
      toBotId: handoff.targetBotId,
      action: handoff.action,
      message: handoff.message,
      content: cleanContent,
      workerPid: result.workerPid,
      durationMs: result.durationMs,
    };

    auditLines.push(
      `[${nowIso()}] ${bot.id}(${isLead ? "lead" : "member"}): round=${round} pid=${result.workerPid} duration=${result.durationMs}ms action=${handoff.action}${handoff.targetBotId ? ` target=${handoff.targetBotId}` : ""}`,
    );

    if (handoff.action === "complete") {
      messages.push(teamMsg);
      ctx?.onTeamMessage?.(teamMsg, [...members]);
      break;
    }

    if (handoff.action === "escalate") {
      breakerReason = handoff.message;
      messages.push(teamMsg);
      ctx?.onTeamMessage?.(teamMsg, [...members]);
      ctx?.onQuestion?.(stepKey, breakerReason);
      auditLines.push(`[${nowIso()}] escalate: ${breakerReason}`);
      break;
    }

    if (round >= maxRounds) {
      breakerReason = `触发硬性轮次熔断：已达互 @ 上限 ${maxRounds} 轮，已冻结讨论交人工决定`;
      const breakerMsg: TeamMessage = { ...teamMsg, action: "breaker", message: breakerReason };
      messages.push(breakerMsg);
      ctx?.onTeamMessage?.(breakerMsg, [...members]);
      ctx?.onBreaker?.(breakerReason);
      auditLines.push(`[${nowIso()}] breaker: ${breakerReason}`);
      break;
    }

    // 解析目标队友（优先目标 botId，否则默认退回领队或队内未发言成员）
    let nextBot: BotProfile | null = null;
    if (handoff.targetBotId && handoff.targetBotId !== bot.id) {
      const candidate = getBotById(handoff.targetBotId);
      if (candidate && candidate.enabled && eligibleMember(candidate) && candidate.creditScore >= 70) nextBot = candidate;
    }
    if (!nextBot && !isLead) {
      const leadFallback = getBotById(leadBotId);
      if (leadFallback && eligibleMember(leadFallback) && leadFallback.creditScore >= 70) nextBot = leadFallback;
    }
    if (!nextBot) {
      const unvisited = members.find(
        (id) => id !== bot.id && !messages.some((m) => m.fromBotId === id),
      );
      if (unvisited) {
        const candidate = getBotById(unvisited);
        if (candidate && eligibleMember(candidate) && candidate.creditScore >= 70) nextBot = candidate;
      }
    }

    if (!nextBot) {
      breakerReason = "暂无符合本次交接要求的同事，请调整项目团队或改派。";
      const breakerMsg: TeamMessage = { ...teamMsg, action: "breaker", message: breakerReason };
      messages.push(breakerMsg);
      ctx?.onTeamMessage?.(breakerMsg, [...members]);
      ctx?.onBreaker?.(breakerReason);
      auditLines.push(`[${nowIso()}] breaker: ${breakerReason}`);
      break;
    }

    if (!memberSet.has(nextBot.id)) {
      if (members.length >= maxMembers) {
        breakerReason = `触发队友人数熔断：小队已满 ${members.length}/${maxMembers} 人，拒绝临时拉入 ${nextBot.id}，请人工拍板`;
        const breakerMsg: TeamMessage = {
          ...teamMsg,
          action: "breaker",
          toBotId: nextBot.id,
          message: breakerReason,
        };
        messages.push(breakerMsg);
        ctx?.onTeamMessage?.(breakerMsg, [...members]);
        ctx?.onBreaker?.(breakerReason);
        auditLines.push(`[${nowIso()}] breaker: ${breakerReason}`);
        break;
      }
      members.push(nextBot.id);
      memberSet.add(nextBot.id);
    }

    const enrichedMsg: TeamMessage = { ...teamMsg, toBotId: nextBot.id };
    messages.push(enrichedMsg);
    ctx?.onTeamMessage?.(enrichedMsg, [...members]);

    lastHandoffInstruction = `${roleTag} ${bot.name} (${bot.id}) @你接力：\n> ${handoff.message}${handoff.reason ? `\n\n交接原因：${handoff.reason}` : ""}`;
    currentBot = nextBot;
  }

  const headerLines = [
    `# 小队协同交付纪要（${state.taskId}）`,
    "",
    `- **领队**：👑 \`${leadBotId}\``,
    `- **小队成员（${members.length}/${maxMembers}）**：${members.map((m) => (m === leadBotId ? `👑\`${m}\`` : `\`${m}\``)).join("、")}`,
    `- **协同轮次（${messages.length}/${maxRounds}）**：共 ${messages.length} 轮`,
    breakerReason ? `- **熔断/升级原因**：⚠️ ${breakerReason}` : "- **收口状态**：✅ 团队正常完成交付",
    "",
    "---",
    "",
  ];
  const fullSummary = `${headerLines.join("\n")}${artifactSections.join("\n\n---\n\n")}`;

  if (state.artifactDir) {
    await writeBlackboardArtifact(state.artifactDir, "team-summary.md", fullSummary);
    if (prdReport && prdReport !== state.prdReport) {
      await writeBlackboardArtifact(state.artifactDir, "01-prd-review.md", prdReport);
    }
    if (rdPlan && rdPlan !== state.rdPlan) {
      await writeBlackboardArtifact(state.artifactDir, "02-rd-planning.md", rdPlan);
    }
    if (qaTestcases && qaTestcases !== state.qaTestcases) {
      await writeBlackboardArtifact(state.artifactDir, "03-qa-testcase.md", qaTestcases);
    }
  }

  return {
    assignedBotId: leadBotId,
    leadBotId,
    status: "DONE",
    prdReport,
    rdPlan,
    qaTestcases,
    workSummary: fullSummary,
    teamMembers: members,
    teamMessages: messages,
    breakerReason,
    verifyVerdict: breakerReason ? "PENDING" : "PASS",
    auditLog: auditLines,
  };
}
