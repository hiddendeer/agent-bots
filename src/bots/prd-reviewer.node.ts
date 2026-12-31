import { writeBlackboardArtifact } from "../blackboard/artifacts.ts";
import { selectBotForRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export async function prdReviewerNode(
  state: BlackboardStateValue,
): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("prd-reviewer", state.taskType);
  console.log(`[${bot.id}] 启动独立 Worker 执行 PRD 评审与功能清单拆解...`);

  const result = await executeBotTask({
    botId: bot.id,
    cwd: state.workspaceDir,
    prompt: `请对以下 PRD 内容执行评审并拆解功能清单（Checklist）：\n\n${state.requirement}`,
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

  if (state.artifactDir) {
    await writeBlackboardArtifact(state.artifactDir, "01-prd-review.md", result.text);
  }

  const toolsUsed = result.toolCalls.map((c) => c.toolName).join(", ") || "none";
  const nextStatus = state.taskType === "prd-review" ? "DONE" : "IN_PROGRESS";
  console.log(
    `[${bot.id}] PRD 评审完成 (pid=${result.workerPid}, ${result.durationMs}ms, model=${result.modelId}, thinking=${result.thinkingLevel}, tools=[${toolsUsed}])`,
  );

  return {
    assignedBotId: bot.id,
    status: nextStatus,
    prdReport: result.text,
    workSummary: result.text,
    ...(state.taskType === "prd-review" ? { verifyVerdict: "PASS" as const } : {}),
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} duration=${result.durationMs}ms model=${result.modelId} thinking=${result.thinkingLevel} tools=[${toolsUsed}] artifact=01-prd-review.md`,
    ],
  };
}
