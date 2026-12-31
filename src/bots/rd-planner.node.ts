import { writeBlackboardArtifact } from "../blackboard/artifacts.ts";
import { selectBotForRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export async function rdPlannerNode(
  state: BlackboardStateValue,
): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("rd-planner", state.taskType);
  console.log(`[${bot.id}] 启动独立 Worker 执行研发任务拆解与排期规划...`);

  const prompt = [
    "请基于以下原始 PRD 与上游 PRD 评审报告（含功能清单 Checklist），完成研发任务拆解与排期规划。",
    "",
    "### 原始 PRD",
    state.requirement,
    "",
    "### 上游 PRD 评审与功能清单报告",
    state.prdReport || "（未提供上游评审报告）",
  ].join("\n");

  const result = await executeBotTask({
    botId: bot.id,
    cwd: state.workspaceDir,
    prompt,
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
    await writeBlackboardArtifact(state.artifactDir, "02-rd-planning.md", result.text);
  }

  const toolsUsed = result.toolCalls.map((c) => c.toolName).join(", ") || "none";
  console.log(
    `[${bot.id}] 研发拆解完成 (pid=${result.workerPid}, ${result.durationMs}ms, model=${result.modelId}, thinking=${result.thinkingLevel}, tools=[${toolsUsed}])`,
  );

  return {
    assignedBotId: bot.id,
    status: "IN_PROGRESS",
    rdPlan: result.text,
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} duration=${result.durationMs}ms model=${result.modelId} thinking=${result.thinkingLevel} tools=[${toolsUsed}] artifact=02-rd-planning.md`,
    ],
  };
}
