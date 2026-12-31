import { selectBotForRole } from "../blackboard/registry.ts";
import type {
  BlackboardStateUpdate,
  BlackboardStateValue,
  VerifyVerdict,
} from "../blackboard/state.ts";
import { executeBotTask } from "../engine/executor.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function parseVerdict(text: string): VerifyVerdict {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i] === "VERDICT: PASS") return "PASS";
    if (lines[i] === "VERDICT: REJECT") return "REJECT";
  }
  return "REJECT";
}

export async function verifierNode(state: BlackboardStateValue): Promise<BlackboardStateUpdate> {
  const bot = selectBotForRole("verifier", state.taskType);
  console.log(`[${bot.id}] 启动独立全新 Worker 会话验收（第 ${state.attempt} 次产出）...`);

  const criteriaBlock =
    state.acceptanceCriteria.length > 0
      ? state.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")
      : "（未指定额外条款，请按任务需求客观核实）";

  const prompt = [
    "请独立验收当前工作区的实际代码与运行结果。",
    "",
    `原始需求：\n${state.requirement}`,
    "",
    `验收条款：\n${criteriaBlock}`,
    "",
    `编码 Bot 提交的说明（仅供参考，务必亲自核实）：\n${state.workSummary}`,
    "",
    "请在回复最后一行严格输出 `VERDICT: PASS` 或 `VERDICT: REJECT`。",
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

  const verdict = parseVerdict(result.text);
  const exhausted = state.attempt > state.maxRetries;
  const nextStatus = verdict === "PASS" ? "DONE" : exhausted ? "FAILED" : "IN_PROGRESS";

  const toolsUsed = result.toolCalls.map((c) => c.toolName).join(", ") || "none";
  console.log(
    `[${bot.id}] 验收结论: ${verdict} -> 状态 ${nextStatus} (pid=${result.workerPid}, ${result.durationMs}ms, tools=[${toolsUsed}])`,
  );

  return {
    assignedBotId: bot.id,
    status: nextStatus,
    verifyVerdict: verdict,
    verifyFeedback: result.text,
    auditLog: [
      `[${nowIso()}] ${bot.id}: pid=${result.workerPid} attempt=${state.attempt} verdict=${verdict} next_status=${nextStatus} duration=${result.durationMs}ms tools=[${toolsUsed}]`,
    ],
  };
}
