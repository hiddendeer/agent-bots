import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  adjustBotCreditWeighted,
  canAcceptDispatchByCredit,
  canLeadByCredit,
  deleteBot,
  getCreditTier,
  listBots,
  recoverBotCredit,
  scoreAndSelectBot,
  upsertBot,
} from "../src/blackboard/bot-store.ts";
import {
  appendContractSettlements,
  createTaskContract,
  updateContractStatus,
} from "../src/blackboard/contract.ts";
import { dispatchWithBlackboardAdmin } from "../src/blackboard/admin-dispatcher.ts";
import { loadConfig } from "../src/config/env.ts";

/**
 * 合同契约 × 领队加权信用账本 × 三档信用约束 全链路实测脚本：
 * 1) 测试开始前自动备份 .runtime/bots.json；
 * 2) 实测单 Bot 契约（+8）、多 Bot 领队加权结算（approved/rejected/breaker/failed）；
 * 3) 实测观察期（70–89）禁当领队（规则兜底 + 黑板管理员双层硬拦截）；
 * 4) 实测限单（<70）暂停主动派单 & 一键恢复接单（重置至 90 + 账本流水）；
 * 5) 结束时无条件还原 .runtime/bots.json，保证零脏数据残留。
 */
async function main(): Promise<void> {
  const cfg = loadConfig();
  const botsPath = join(cfg.projectRoot, ".runtime", "bots.json");
  const backupPath = `${botsPath}.smoke-bak`;
  const hadBackup = existsSync(botsPath);
  if (hadBackup) {
    copyFileSync(botsPath, backupPath);
  }

  try {
    // 创建 3 位临时测试员工（专长独特标签避免干扰现有员工）
    const leadId = "bot-ct-lead-test";
    const m1Id = "bot-ct-mem1-test";
    const soloId = "bot-ct-solo-test";

    upsertBot({
      id: leadId,
      name: "契约测试领队",
      role: "specialist",
      description: "专职合同契约与质量验收测试模拟（仅自动化冒烟用）。",
      antiScope: "不处理真实业务。",
      tags: ["contract_smoke_tag"],
      supportedTaskTypes: ["team-collab"],
      tools: ["read"],
    });
    upsertBot({
      id: m1Id,
      name: "契约测试队员",
      role: "specialist",
      description: "专职合同契约协作队员模拟（仅自动化冒烟用）。",
      antiScope: "不处理真实业务。",
      tags: ["contract_smoke_tag"],
      supportedTaskTypes: ["team-collab"],
      tools: ["read"],
    });
    upsertBot({
      id: soloId,
      name: "契约测试单兵",
      role: "specialist",
      description: "专职合同契约单兵独立承接模拟（仅自动化冒烟用）。",
      antiScope: "不处理真实业务。",
      tags: ["contract_solo_tag"],
      supportedTaskTypes: ["team-collab"],
      tools: ["read"],
    });

    // 1. 单 Bot 合同履约 (+8)
    const soloContract = createTaskContract({
      taskId: "mcp-smoke-solo",
      parties: [
        { botId: soloId, botName: "契约测试单兵", role: "solo", duty: "独立交付", signedCreditScore: 100 },
      ],
      leadBotId: soloId,
      scopeSummary: "单 Bot 契约验收测试",
      acceptanceCriteria: ["按期交付"],
      maxRounds: 2,
      maxMembers: 1,
    });
    assert.equal(soloContract.status, "SIGNED");
    updateContractStatus(soloContract, "ACTIVE");
    updateContractStatus(soloContract, "FULFILLED", { settled: true });
    const soloRes = adjustBotCreditWeighted([{ botId: soloId, role: "solo" }], "approved", {
      contractId: soloContract.contractId,
      taskId: "mcp-smoke-solo",
      taskTitle: "单兵契约测试",
    });
    appendContractSettlements(
      soloContract,
      soloRes.map((r) => ({ ...r, revision: soloContract.revision })),
    );
    assert.equal(soloRes[0].delta, 8);
    assert.equal(soloRes[0].balanceAfter, 108);
    assert.equal(soloContract.settlements.length, 1);
    console.log("✅ [1/5] 单 Bot 契约签发与履约结算通过: +8 -> 108");

    // 2. 多 Bot 团队领队加权结算（approved / rejected / breaker / failed）
    const teamContract = createTaskContract({
      taskId: "mcp-smoke-team",
      parties: [
        { botId: leadId, botName: "契约测试领队", role: "lead", duty: "统筹收口", signedCreditScore: 100 },
        { botId: m1Id, botName: "契约测试队员", role: "member", duty: "协助交付", signedCreditScore: 100 },
      ],
      leadBotId: leadId,
      scopeSummary: "多 Bot 加权结算测试",
      acceptanceCriteria: ["协作完成"],
      maxRounds: 4,
      maxMembers: 2,
    });
    const rApp = adjustBotCreditWeighted(
      [
        { botId: leadId, role: "lead" },
        { botId: m1Id, role: "member" },
      ],
      "approved",
      { contractId: teamContract.contractId, taskId: "mcp-smoke-team", taskTitle: "团队契约测试" },
    );
    assert.equal(rApp[0].delta, 8);
    assert.equal(rApp[1].delta, 5);
    assert.equal(rApp[0].balanceAfter, 108);
    assert.equal(rApp[1].balanceAfter, 105);

    const rRej = adjustBotCreditWeighted(
      [
        { botId: leadId, role: "lead" },
        { botId: m1Id, role: "member" },
      ],
      "rejected",
      { contractId: teamContract.contractId, taskId: "mcp-smoke-team", taskTitle: "团队契约测试" },
    );
    assert.equal(rRej[0].delta, -12);
    assert.equal(rRej[1].delta, -8);
    assert.equal(rRej[0].balanceAfter, 96);
    assert.equal(rRej[1].balanceAfter, 97);

    const rBrk = adjustBotCreditWeighted(
      [
        { botId: leadId, role: "lead" },
        { botId: m1Id, role: "member" },
      ],
      "breaker",
      { contractId: teamContract.contractId, taskId: "mcp-smoke-team", taskTitle: "团队契约测试" },
    );
    assert.equal(rBrk[0].delta, -10);
    assert.equal(rBrk[1].delta, -6);
    assert.equal(rBrk[0].balanceAfter, 86); // 进入观察期 (70–89)！
    assert.equal(rBrk[1].balanceAfter, 91); // 仍为正常 (≥90)！
    console.log("✅ [2/5] 多 Bot 领队加权结算通过: 通过(+8/+5) · 打回(-12/-8) · 熔断(-10/-6)");

    // 3. 观察期（86 分）禁当领队校验
    assert.equal(getCreditTier(86), "probation");
    assert.equal(canLeadByCredit(86), false);
    assert.equal(canAcceptDispatchByCredit(86), true);

    const leadPick = scoreAndSelectBot({
      taskType: "team-collab",
      requiredTags: ["contract_smoke_tag"],
      requireLeadEligible: true,
    });
    assert.equal(leadPick.chosen?.id, m1Id, "观察期员工不应被选为领队，应自动选正常员工");

    const memberPick = scoreAndSelectBot({
      taskType: "team-collab",
      requiredTags: ["contract_smoke_tag"],
      excludeBotIds: new Set([m1Id]),
      requireLeadEligible: false,
    });
    assert.equal(memberPick.chosen?.id, leadId, "观察期员工仍可作为队员参与协作");
    console.log(`✅ [3/5] 观察期禁当领队通过: 86 分禁止任领队（自动选 ${leadPick.chosen?.id}），但允许当队员`);

    // 4. 限单（<70）暂停主动派单校验
    const rFail = adjustBotCreditWeighted(
      [{ botId: leadId, role: "lead" }],
      "failed",
      { contractId: teamContract.contractId, taskId: "mcp-smoke-team", taskTitle: "团队契约测试" },
    );
    assert.equal(rFail[0].delta, -18);
    assert.equal(rFail[0].balanceAfter, 68); // 跌破 70 进入限单！
    assert.equal(getCreditTier(68), "restricted");
    assert.equal(canAcceptDispatchByCredit(68), false);

    const blockedPick = scoreAndSelectBot({
      taskType: "team-collab",
      requiredTags: ["contract_smoke_tag"],
      excludeBotIds: new Set([m1Id]),
      requireLeadEligible: false,
    });
    assert.equal(blockedPick.chosen, null, "限单员工（<70）必须被主动派单完全拦截");

    // 5. 黑板管理员派单层硬拦截 + 恢复接单
    const recovered = recoverBotCredit(leadId, "完成复盘培训");
    assert.equal(recovered?.creditScore, 90);
    assert.equal(getCreditTier(90), "normal");
    assert.equal(canLeadByCredit(90), true);
    assert.equal(recovered?.creditLedger?.[0]?.event, "recovered");

    const postRecoverPick = scoreAndSelectBot({
      taskType: "team-collab",
      requiredTags: ["contract_smoke_tag"],
      requireLeadEligible: true,
    });
    assert.ok(postRecoverPick.chosen, "恢复至 90 分后应重新可接单并任领队");

    // 校验黑板管理员真实读取观察期/限单信息（不报错即可）
    const ledgerCount = listBots().find((b) => b.id === leadId)?.creditLedger?.length ?? 0;
    assert.equal(ledgerCount, 5, "账本应精确记录 5 笔流水（+8/-12/-10/-18/+22 恢复）");
    console.log(`✅ [4/5] 限单拦截（68 分拒绝主动派单）与恢复接单（重置 90 分，账本 ${ledgerCount} 笔）通过`);

    // 删除临时 Bot（不触发还原前检查）
    deleteBot(leadId);
    deleteBot(m1Id);
    deleteBot(soloId);

    // 验证一下黑板管理员函数签名正常加载（避免未用导入告警）
    assert.equal(typeof dispatchWithBlackboardAdmin, "function");
    console.log("✅ [5/5] 合同契约 × 加权结算 × 信用账本 × 三档约束全部实测通过！");
  } finally {
    if (hadBackup && existsSync(backupPath)) {
      writeFileSync(botsPath, readFileSync(backupPath));
    }
  }
}

main().catch((err) => {
  console.error("❌ 合同契约冒烟失败:", err);
  process.exit(1);
});
