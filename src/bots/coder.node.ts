import { selectBotForRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export async function coderNode(state: BlackboardStateValue): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("coder", state.taskType);
  const nextAttempt = state.attempt + 1;
  console.log(`[${bot.id}] 启动独立 Worker 执行第 ${nextAttempt} 次实现，工作目录: ${state.workspaceDir}`);

  const criteriaBlock =
    state.acceptanceCriteria.length > 0
      ? `\n\n验收条款：\n${state.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
      : "";

  const retryBlock = state.verifyFeedback
    ? `\n\n上次独立验收被打回，请逐条修复以下问题：\n${state.verifyFeedback}`
    : "";

  const result = await executeBotTask({
    botId: bot.id,
    cwd: state.workspaceDir,
    prompt: `${state.requirement}${criteriaBlock}${retryBlock}`,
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
    `[${bot.id}] 第 ${nextAttempt} 次执行完成 (pid=${result.workerPid}, ${result.durationMs}ms, tools=[${toolsUsed}])`,
  );

  return {
    attempt: nextAttempt,
    status: "VERIFYING",
    assignedBotId: bot.id,
    workSummary: result.text,
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} attempt=${nextAttempt} completed in ${result.durationMs}ms model=${result.modelId} tools=[${toolsUsed}]`,
    ],
  };
}
