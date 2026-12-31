import { dispatchWithBlackboardAdmin } from "../blackboard/admin-dispatcher.ts";
import { scoreAndSelectBot } from "../blackboard/bot-store.ts";
import type { BotRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { getExecutionContext } from "../engine/task-context.ts";

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * 黑板路由与管理员派单节点：
 * - team-collab 模式：由「黑板管理员」发 1 次轻量 LLM 请求，通读所有 Bot 能力简介与不擅长边界，
 *   智能组建小队并任命 1 名领队（leadBotId）；若无匹配专长（如剪视频却只有代码 Bot），
 *   宁缺毋滥直接拦截并转 Needs You 建议新建 Bot。
 * - 其他固定流水线模式：走确定性角色路由。
 */
export async function routerNode(state: BlackboardStateValue): Promise<BlackboardStateUpdate> {
  const ctx = getExecutionContext();

  if (state.taskType === "team-collab") {
    const maxMembers = Math.max(1, state.teamBudget?.maxMembers ?? 4);
    console.log(`[admin-dispatcher] 黑板管理员正在评估任务意图与 Bot 能力简介（最多 ${maxMembers} 人小队）...`);

    const decision = await dispatchWithBlackboardAdmin({
      requirement: state.requirement,
      taskType: state.taskType,
      requiredTags: state.requiredTags,
      acceptanceCriteria: state.acceptanceCriteria,
      maxMembers,
    });

    ctx?.onDispatch?.(decision);

    if (decision.status === "insufficient" || !decision.leadBotId || decision.team.length === 0) {
      const missingText =
        decision.missingCapabilities.length > 0
          ? `建议新建：${decision.missingCapabilities.join("、")}`
          : "请补充对应专长 Bot";
      const reason = `能力缺口（黑板管理员拒绝硬凑）：${decision.reason}（${missingText}）`;
      console.log(`[admin-dispatcher] ${reason}`);
      ctx?.onBreaker?.(reason);
      return {
        assignedBotId: "",
        leadBotId: "",
        teamMembers: [],
        teamPlan: [],
        status: "FAILED",
        breakerReason: reason,
        workSummary: reason,
        auditLog: [
          `[${nowIso()}] admin-dispatcher(${decision.source}, ${decision.durationMs}ms): INSUFFICIENT -> ${reason}`,
        ],
      };
    }

    const memberIds = decision.team.map((m) => m.botId);
    console.log(
      `[admin-dispatcher] (${decision.source}, ${decision.durationMs}ms) 已组建小队 [${memberIds.join(", ")}]，任命领队: ${decision.leadBotId}`,
    );

    return {
      assignedBotId: decision.leadBotId,
      leadBotId: decision.leadBotId,
      teamMembers: memberIds,
      teamPlan: decision.team,
      status: "LEASED",
      auditLog: [
        `[${nowIso()}] admin-dispatcher(${decision.source}, ${decision.durationMs}ms): team=[${memberIds.join(",")}] lead=${decision.leadBotId} | ${decision.reason}`,
      ],
    };
  }

  let role: BotRole;
  switch (state.taskType) {
    case "prd-review":
    case "rd-pipeline":
      role = "prd-reviewer";
      break;
    case "review":
      role = "reviewer";
      break;
    case "code-and-verify":
      role = "coder";
      break;
  }

  const match = scoreAndSelectBot({
    role,
    taskType: state.taskType,
    requiredTags: state.requiredTags,
    requireLeadEligible: true,
  });

  ctx?.onMatch?.({
    ts: nowIso(),
    stage: "router",
    requiredTags: [...state.requiredTags],
    chosenBotId: match.chosen?.id ?? null,
    reason: match.reason,
    candidates: match.candidates,
  });

  if (!match.chosen) {
    const reason = match.reason || `无人认领：taskType=${state.taskType}`;
    ctx?.onBreaker?.(reason);
    return {
      assignedBotId: "",
      status: "FAILED",
      breakerReason: reason,
      workSummary: reason,
      auditLog: [`[${nowIso()}] router(unclaimed): ${reason}`],
    };
  }

  const bot = match.chosen;
  console.log(`[router] ${match.reason}`);

  return {
    assignedBotId: bot.id,
    status: "LEASED",
    auditLog: [
      `[${nowIso()}] router: task=${state.taskId} type=${state.taskType} leased_to=${bot.id} | ${match.reason}`,
    ],
  };
}
