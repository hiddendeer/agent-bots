import { selectBotForRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export async function reviewerNode(state: BlackboardStateValue): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("reviewer", state.taskType);
  console.log(`[${bot.id}] 启动独立 Worker 执行只读代码审查，工作目录: ${state.workspaceDir}`);

  const criteriaBlock =
    state.acceptanceCriteria.length > 0
      ? `\n\n审查关注点：\n${state.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
      : "";

  const result = await executeBotTask({
    botId: bot.id,
    cwd: state.workspaceDir,
    prompt: `${state.requirement}${criteriaBlock}`,
    roleSystemPrompt: bot.systemPrompt,
    tools: [...bot.tools],
    skillPaths: [...bot.skills],
    inlineSkillFiles: [...bot.inlineSkillFiles],
    onEvent: (event) => {
      if (event.type === "tool_start") {
        console.log(`  [${bot.id}] -> 调用工具: ${event.toolName}`);
      }
    },
  });

  const toolsUsed = result.toolCalls.map((c) => c.toolName).join(", ") || "none";
  console.log(
    `[${bot.id}] 审查完成 (pid=${result.workerPid}, ${result.durationMs}ms, model=${result.modelId}, thinking=${result.thinkingLevel}, tools=[${toolsUsed}])`,
  );

  return {
    status: "DONE",
    assignedBotId: bot.id,
    workSummary: result.text,
    verifyVerdict: "PASS",
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} completed in ${result.durationMs}ms model=${result.modelId} thinking=${result.thinkingLevel} tools=[${toolsUsed}]`,
    ],
  };
}
