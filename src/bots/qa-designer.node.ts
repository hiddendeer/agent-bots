import { writeBlackboardArtifact } from "../blackboard/artifacts.ts";
import { selectBotForRole } from "../blackboard/registry.ts";
import type { BlackboardStateUpdate, BlackboardStateValue } from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

export async function qaDesignerNode(
  state: BlackboardStateValue,
): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("qa-designer", state.taskType);
  console.log(`[${bot.id}] 启动独立 Worker 执行 QA 测试用例拆解...`);

  const prompt = [
    "请联动以下原始 PRD、产品功能清单（Checklist）与研发任务拆解结果，输出标准 7 列测试用例清单、P0 冒烟范围与待确认口径。",
    "",
    "### 原始 PRD",
    state.requirement,
    "",
    "### 上游 PRD 评审与功能清单报告",
    state.prdReport || "（未提供上游评审报告）",
    "",
    "### 上游研发任务拆解与排期表",
    state.rdPlan || "（未提供上游研发排期）",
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
    await writeBlackboardArtifact(state.artifactDir, "03-qa-testcase.md", result.text);
  }

  const toolsUsed = result.toolCalls.map((c) => c.toolName).join(", ") || "none";
  console.log(
    `[${bot.id}] 测试用例拆解完成 (pid=${result.workerPid}, ${result.durationMs}ms, model=${result.modelId}, thinking=${result.thinkingLevel}, tools=[${toolsUsed}])`,
  );

  const summary = [
    state.prdReport,
    "",
    "---",
    "",
    state.rdPlan,
    "",
    "---",
    "",
    result.text,
  ].join("\n");

  return {
    assignedBotId: bot.id,
    status: "DONE",
    verifyVerdict: "PASS",
    qaTestcases: result.text,
    workSummary: summary,
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} duration=${result.durationMs}ms model=${result.modelId} thinking=${result.thinkingLevel} tools=[${toolsUsed}] artifact=03-qa-testcase.md`,
    ],
  };
}
