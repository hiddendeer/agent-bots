import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startMcpServer } from "../src/mcp/server.ts";

function getFirstText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content;
  assert(Array.isArray(content) && content.length > 0, "MCP tool returned empty content");
  const first = content[0] as { type?: string; text?: string };
  assert.equal(first.type, "text", `Expected text content, got ${first.type}`);
  return first.text ?? "";
}

async function main(): Promise<void> {
  const started = await startMcpServer({ host: "127.0.0.1", port: 0 });
  console.log(`[smoke] MCP Server started at ${started.url}`);

  const client = new Client({ name: "smoke-mcp-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(started.url));

  try {
    await client.connect(transport);

    // 1. 检查工具清单
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    console.log(`[smoke] listTools -> [${names.join(", ")}]`);
    for (const expected of [
      "get_rd_task_status",
      "list_bot_capabilities",
      "list_rd_tasks",
      "submit_rd_task",
    ]) {
      assert(names.includes(expected), `Missing tool: ${expected}`);
    }

    // 2. 查询 Bot 能力卡
    const capRes = await client.callTool({ name: "list_bot_capabilities", arguments: {} });
    const capData = JSON.parse(getFirstText(capRes)) as { bots: Array<{ id: string }> };
    console.log(`[smoke] list_bot_capabilities -> ${capData.bots.length} bots`);
    const ids = new Set((capData.bots as { id: string }[]).map((bot) => bot.id));
    for (const id of ["bot-prd-reviewer", "bot-rd-planner", "bot-qa-designer", "bot-reviewer", "bot-coder", "bot-verifier"]) {
      assert(ids.has(id), `Missing built-in bot: ${id}`);
    }

    // 3. 异步提交 prd-review 任务，校验立即返回（< 2000ms）
    const submitStart = Date.now();
    const submitRes = await client.callTool({
      name: "submit_rd_task",
      arguments: {
        mode: "prd-review",
        requirement: `# 储能告警推送测试需求（v1.0）\n1. 新增低电量 SOC 低于 15% 告警规则。\n2. 地图概览卡片新增离线设备数量展示。\n3. 权限沿用现有项目隔离逻辑。`,
      },
    });
    const submitElapsed = Date.now() - submitStart;
    const submitted = JSON.parse(getFirstText(submitRes)) as {
      taskId: string;
      status: string;
      artifactDir: string;
    };
    console.log(
      `[smoke] submit_rd_task -> taskId=${submitted.taskId} status=${submitted.status} (${submitElapsed}ms)`,
    );
    assert(submitElapsed < 2000, `submit_rd_task took too long: ${submitElapsed}ms`);
    assert(
      submitted.status === "QUEUED" || submitted.status === "RUNNING",
      `Unexpected initial status: ${submitted.status}`,
    );

    // 4. 轮询直到完成
    let finalRecord: Record<string, unknown> | undefined;
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 3000));
      const statusRes = await client.callTool({
        name: "get_rd_task_status",
        arguments: { taskId: submitted.taskId, includeFullArtifacts: true },
      });
      const record = JSON.parse(getFirstText(statusRes)) as Record<string, unknown>;
      console.log(
        `[smoke] poll #${i + 1} -> status=${record.status} stage=${record.currentStage} bot=${record.assignedBotId}`,
      );
      if (record.status === "IN_REVIEW" || record.status === "DONE" || record.status === "FAILED") {
        finalRecord = record;
        break;
      }
    }

    assert(finalRecord, "Task did not finish within timeout");
    assert.equal(finalRecord.status, "IN_REVIEW", `Task failed: ${String(finalRecord.error ?? "")}`);
    assert.equal(finalRecord.currentStage, "in_review");
    const prdReport = String(finalRecord.prdReport ?? "");
    assert(prdReport.includes("功能清单"), "prdReport missing 功能清单 section");

    console.log(`[smoke] PASS! prdReport length=${prdReport.length} chars`);
    console.log(`[smoke] auditLog:\n${(finalRecord.auditLog as string[]).join("\n")}`);
  } finally {
    await client.close();
    await started.close();
  }
}

main().catch((err) => {
  console.error("[smoke] FAILED:", err);
  process.exit(1);
});
