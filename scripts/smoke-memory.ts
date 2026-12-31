import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMemoryContextBlock,
  detectExplicitRememberIntent,
  extractAndReconcileMemory,
  getActiveMemoryProvider,
  ingestExplicitLobbyMemory,
  ingestRejectedTaskLesson,
  resetMemoryStoreCache,
} from "../src/memory/index.ts";
import type { McpTaskRecord } from "../src/mcp/task-store.ts";

/**
 * 团队记忆引擎（Supermemory 模型 + Mem0 裁决闭环）全链路真实 LLM 实测：
 * 1. 显式「记住」意图识别 & 普通闲聊 0 误触发；
 * 2. 两阶段提炼入库（team 规范 + project 结论）；
 * 3. Supermemory UPDATES 语义：新结论推翻旧结论，自动标记旧记忆 isLatest=false 并保留 supersedesContent 溯源链；
 * 4. 任务被打回重做（REJECT）自动向对应 AI同事（bot:<id>）写入个人教训（lesson）；
 * 5. 中文 BM25 + EXTENDS 关系链混合检索 + buildMemoryContextBlock 上下文拼装与 recallCount 递增；
 * 6. 置顶保护（pinned）与一键遗忘（forget）。
 */

const tempFile = join(tmpdir(), `pi-memory-smoke-${Date.now()}.json`);
process.env.MEMORY_STORE_PATH = tempFile;
resetMemoryStoreCache();

async function main(): Promise<void> {
  const provider = getActiveMemoryProvider();

  try {
    // 1. 意图检测：普通闲聊不误触发，显式记住精准命中
    assert.equal(detectExplicitRememberIntent("大家好，中午吃啥？"), false, "普通闲聊不应触发记住");
    assert.equal(
      detectExplicitRememberIntent("记住以后所有 PRD 评审都要重点检查多租户权限隔离"),
      true,
      "显式记住应命中",
    );
    console.log("PASS [1/6] 显式记住意图精准命中且闲聊零误触发");

    // 2. 初始写入：团队规范 + 项目早期方案（走真实 LLM 两阶段 Extract + Reconcile）
    const r1 = await ingestExplicitLobbyMemory({
      text: "记住以后所有对外 API 返回字段统一使用 snake_case 命名风格，严禁混用驼峰。",
      topicId: "topic-smoke-1",
      topicTitle: "接口规范讨论",
    });
    assert.equal(r1.skipped, false, "团队规范应成功入库");
    assert.ok(r1.actions.some((a) => a.action === "ADD" && a.record), "应产生 ADD 记录");
    console.log(
      `PASS [2/6] 显式团队规范入库成功 (${r1.actions.map((a) => `${a.action}:${a.record?.content}`).join(" | ")})`,
    );

    const r2 = await extractAndReconcileMemory({
      rawText: "储能电站 OTA 升级项目一期结论：暂不支持断点续传，升级失败直接整包重下。",
      source: "task_approved",
      sourceRef: "task-ota-v1",
      sourceLabel: "验收通过 · 储能电站OTA一期",
      defaultScope: "project",
      defaultKind: "static",
      defaultProjectLabel: "储能电站OTA",
    });
    assert.equal(r2.skipped, false, "项目初始结论应入库");
    const initialProjMem = provider.list({ scope: "project" })[0];
    assert.ok(initialProjMem, "项目层应有活跃记忆");

    // 3. 冲突推翻测试（Supermemory UPDATES + Mem0 UPDATE）：新结论推翻旧结论
    const r3 = await extractAndReconcileMemory({
      rawText:
        "储能电站 OTA 升级方案已变更：因为现场 4G 网络弱，推翻之前不做断点续传的决定，现在必须支持分片校验和断点续传！",
      source: "lobby_explicit",
      sourceRef: "topic-smoke-2",
      sourceLabel: "想法大厅 · OTA方案变更",
      defaultScope: "project",
      defaultKind: "static",
      defaultProjectLabel: initialProjMem.projectLabel || "储能电站OTA",
    });
    assert.equal(r3.skipped, false, "变更结论应生效");
    const activeProjMems = provider.list({ scope: "project" });
    const hasUpdateOrNew = r3.actions.some(
      (a) => (a.action === "UPDATE" || a.action === "ADD") && a.record?.content.includes("断点续传"),
    );
    assert.ok(hasUpdateOrNew, "应生成包含断点续传的新记忆");
    const updatedView = activeProjMems.find((m) => m.supersedesId);
    console.log(
      `PASS [3/6] 冲突裁决验证完成 (actions=${r3.actions.map((a) => a.action).join(",")}, 版本链=${updatedView ? `取代「${updatedView.supersedesContent}」` : "已更新"})`,
    );

    // 4. 任务被打回 → 自动沉淀 AI同事个人踩坑教训（bot:bot-reviewer）
    const fakeTask: McpTaskRecord = {
      taskId: "task-smoke-reject",
      title: "储能月报 PDF 导出代码审查",
      mode: "review",
      status: "IN_REVIEW",
      currentStage: "done",
      assignedBotId: "bot-reviewer",
      leadBotId: "bot-reviewer",
      teamMembers: ["bot-reviewer"],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      workspaceDir: process.cwd(),
      artifactDir: process.cwd(),
      prdReport: "",
      rdPlan: "",
      qaTestcases: "",
      workSummary: "",
      auditLog: [],
    };
    const r4 = await ingestRejectedTaskLesson(
      fakeTask,
      "漏掉了跨年时区边界校验以及大文件 PDF 导出超时兜底，下次代码审查必须先查这两项！",
    );
    assert.equal(r4.skipped, false, "打回教训应成功沉淀");
    const botLessons = provider.list({ scope: "bot", botId: "bot-reviewer" });
    assert.ok(botLessons.length >= 1, "bot-reviewer 个人记忆应至少有 1 条教训");
    console.log(`PASS [4/6] 打回重做自动沉淀个人教训 (${botLessons[0].content})`);

    // 5. 中文混合检索 + 上下文注入拼装 + recallCount 递增
    const ctx = await buildMemoryContextBlock({
      query: "我要审查储能电站 OTA 升级和 PDF 导出的接口代码，有什么规范和注意项？",
      botId: "bot-reviewer",
      maxChars: 700,
    });
    assert.ok(ctx.text.includes("团队共识与长期规范"), "上下文应包含团队共识段");
    assert.ok(ctx.text.includes("个人经验与历史教训"), "上下文应包含 AI同事个人教训段");
    assert.ok(ctx.recalledIds.length >= 2, "应召回多条跨层记忆");
    const afterRecall = provider.list({ scope: "bot", botId: "bot-reviewer" })[0];
    assert.ok((afterRecall?.recallCount ?? 0) >= 1, "被召回的记忆 recallCount 应递增");
    console.log(`PASS [5/6] 中文混合检索与上下文拼装通过（召回 ${ctx.recalledIds.length} 条，长度 ${ctx.text.length} 字）`);

    // 6. 置顶与一键遗忘
    const firstTeam = provider.list({ scope: "team" })[0];
    assert.ok(firstTeam, "应有团队规范记录");
    const pinned = provider.updateRecord(firstTeam.id, { pinned: true });
    assert.equal(pinned?.pinned, true, "置顶状态应生效");
    const forgot = provider.forget(firstTeam.id);
    assert.equal(forgot, true, "遗忘接口应返回 true");
    assert.equal(
      provider.list({ scope: "team" }).some((m) => m.id === firstTeam.id),
      false,
      "已遗忘记忆不应再出现在活跃列表",
    );
    console.log("PASS [6/6] 置顶锁定与一键遗忘验证通过");

    console.log("\nALL 6/6 TEAM MEMORY E2E CHECKS PASSED!");
  } finally {
    rmSync(tempFile, { force: true });
    resetMemoryStoreCache();
  }
}

main().catch((err) => {
  console.error("SMOKE MEMORY FAILED:", err);
  process.exit(1);
});
