import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteBot } from "../src/blackboard/bot-store.ts";
import {
  exportColleagueBundle,
  getBotMarketplaceStatus,
  getMarketplaceSnapshot,
  installMarketplacePackage,
  publishBotToMarketplace,
  resetMarketplaceStoreCache,
  reviewExperiencePr,
  submitExperiencePr,
  upgradeInstalledBot,
} from "../src/marketplace/index.ts";
import {
  addMemoryRecord,
  botNamespace,
  listActiveByNamespace,
  resetMemoryStoreCache,
} from "../src/memory/index.ts";
import {
  computeBotGrowthMetric,
  flushTelemetryHeartbeat,
  getTelemetryDashboard,
  recordTelemetryEvent,
  resetTelemetryStoreCache,
} from "../src/telemetry/index.ts";

/**
 * AI同事市场 + 脱敏经验提案 PR + 无损热升级 + 双轨成长遥测 全链路实测
 */

const stamp = Date.now();
const memFile = join(tmpdir(), `pi-mkt-mem-${stamp}.json`);
const telFile = join(tmpdir(), `pi-mkt-tel-${stamp}.json`);
const mktFile = join(tmpdir(), `pi-mkt-reg-${stamp}.json`);
const lockFile = join(tmpdir(), `pi-mkt-lock-${stamp}.json`);

process.env.MEMORY_STORE_PATH = memFile;
process.env.TELEMETRY_STORE_PATH = telFile;
process.env.MARKETPLACE_STORE_PATH = mktFile;
process.env.MARKETPLACE_LOCK_PATH = lockFile;

resetMemoryStoreCache();
resetTelemetryStoreCache();
resetMarketplaceStoreCache();

let installedBotId: string | null = null;

async function main(): Promise<void> {
  try {
    // 1. 种子市场目录与 AI中台资源引用校验
    const snap0 = getMarketplaceSnapshot();
    assert.ok(snap0.packages.length >= 5, "应预置至少 5 位跨部门种子 AI同事");
    const targetPkg = snap0.packages.find((p) => p.packageId === "pkg-data-bi-analyst");
    assert.ok(targetPkg, "应包含数据指标与 BI 分析师");
    assert.ok(
      targetPkg.latestSpec.manifest.resourceRefs.mcps.length > 0,
      "资产包应声明 AI中台 MCP 资源引用",
    );
    console.log(`PASS [1/7] 市场种子目录就绪（共 ${snap0.packages.length} 位，含 AI中台 MCP/Skill 引用）`);

    // 2. 一键安装 + 基线记忆注入 + Lock 锁记录
    const installed = await installMarketplacePackage("pkg-data-bi-analyst");
    installedBotId = installed.bot.id;
    assert.equal(installed.lock.installedVersion, "1.0.0", "应锁定在 v1.0.0");
    assert.ok(installed.installedMemoriesCount >= 1, "应自动注入出厂基线经验");
    const memsAfterInstall = listActiveByNamespace(botNamespace(installedBotId));
    assert.equal(memsAfterInstall.length, installed.installedMemoriesCount);
    console.log(`PASS [2/7] 一键安装成功 (${installedBotId} @ v1.0.0，注入 ${installed.installedMemoriesCount} 条基线经验)`);

    // 3. 合同履约遥测 + 成长值 XP / 职级跃升
    recordTelemetryEvent({
      botId: installedBotId,
      botName: installed.bot.name,
      eventType: "contract_fulfilled",
      approved: true,
      isLead: true,
      durationMs: 18_500,
      creditDelta: 8,
      note: "领队完成储能月报口径验收",
    });
    recordTelemetryEvent({
      botId: installedBotId,
      botName: installed.bot.name,
      eventType: "contract_fulfilled",
      approved: true,
      isLead: false,
      durationMs: 12_000,
      creditDelta: 5,
      note: "完成跨年时区验算",
    });
    const growth = computeBotGrowthMetric(installedBotId);
    assert.ok(growth && growth.growth.xp >= 60, `经验值应增长至 L2 以上 (actual=${growth?.growth.xp})`);
    assert.ok(growth.growth.level >= 2, `职级应晋升至 L2 正式 (actual=${growth.growth.code})`);
    console.log(`PASS [3/7] 合同履约驱动双轨成长 (${growth.growth.code} ${growth.growth.title} · ${growth.growth.xp} XP · 通过率 ${Math.round(growth.firstPassRate * 100)}%)`);

    // 4. 本地沉淀含敏感路径与密钥的私密教训 → 提交经验提案（Experience PR）自动脱敏
    const privateLesson = await addMemoryRecord({
      scope: "bot",
      botId: installedBotId,
      kind: "lesson",
      content:
        "排查报表导出超时时，必须检查 C:\\Users\\Admin\\secret\\db.conf 中的分页上限，禁止在日志里打印 sk-abcdef1234567890abcdef 密钥。",
      tags: ["报表", "安全"],
      source: "task_rejected",
      sourceLabel: "打回教训",
    });
    const pr = await submitExperiencePr({
      botId: installedBotId,
      submittedBy: "测试同事",
      useLlmSanitize: false, // 确定性正则脱敏零抖动校验
    });
    assert.equal(pr.status, "pending");
    assert.equal(pr.items.length, 1, "应只采集新增本地经验，不含出厂基线");
    assert.ok(!pr.items[0].sanitizedContent.includes("C:\\Users"), "本机路径必须被脱敏");
    assert.ok(!pr.items[0].sanitizedContent.includes("sk-abcdef"), "API 密钥必须被脱敏");
    assert.ok(pr.items[0].redactions.length >= 2, "应记录脱敏类别标记");
    console.log(`PASS [4/7] 经验提案自动脱敏通过 (脱敏项: ${pr.items[0].redactions.join("、")})`);

    // 5. 维护者审核合入 Experience PR → 自动发版 v1.1.0 → 本机点亮可升级提醒
    const reviewed = reviewExperiencePr(pr.prId, "merge", "核验通过，合入公共基线");
    assert.equal(reviewed.pr.status, "merged");
    assert.equal(reviewed.newVersion?.version, "1.1.0");
    const statusBeforeUpgrade = getBotMarketplaceStatus(installedBotId);
    assert.equal(statusBeforeUpgrade.hasUpdate, true, "已安装同事应检测到新版本可升级");
    assert.equal(statusBeforeUpgrade.latestVersion, "1.1.0");
    console.log(`PASS [5/7] 审核合入发版成功 (v1.0.0 → v1.1.0 · SHA ${reviewed.newVersion?.sha256})`);

    // 6. 无损热升级（刷新官方基线 + 100% 保留本地私有记忆）+ 打包发布/离线导出
    const upgraded = await upgradeInstalledBot(installedBotId);
    assert.equal(upgraded.toVersion, "1.1.0");
    assert.equal(upgraded.preservedLocalCount, 1, "必须 100% 保留本地新增的私有教训");
    const memsAfterUpgrade = listActiveByNamespace(botNamespace(installedBotId));
    assert.ok(
      memsAfterUpgrade.some((m) => m.id === privateLesson.id),
      "升级后本地私有记忆原 ID 必须完好保留",
    );
    const published = await publishBotToMarketplace({
      botId: "bot-prd-reviewer",
      department: "产品与需求",
      author: "本机团队",
      changelog: "首次打包林溪上架测试",
      includePersonalMemories: false,
    });
    assert.equal(published.version.version, "1.0.0");
    const bundle = exportColleagueBundle(installedBotId);
    assert.equal(bundle.schemaVersion, "1.0");
    assert.ok(typeof bundle.sha256 === "string" && bundle.sha256.length > 0);
    console.log(`PASS [6/7] 无损热升级（保留 ${upgraded.preservedLocalCount} 条本地经验）+ 发布打包 + 标准导出全部通过`);

    // 7. 遥测心跳上报（AI中台标准 schema v1.0 协议）
    const hb = await flushTelemetryHeartbeat("smoke_test");
    assert.equal(hb.schemaVersion, "1.0");
    assert.equal(hb.deliveryStatus, "delivered_local");
    assert.ok(hb.eventCount >= 3, "本次心跳应包含前置产生的增量遥测事件");
    const dashAfter = getTelemetryDashboard();
    assert.equal(dashAfter.platform.pendingEventCount, 0, "上报后待同步增量事件应清零");
    console.log(`PASS [7/7] AI中台标准遥测心跳上报通过 (${hb.heartbeatId} · ${hb.eventCount} 条事件已归档)`);

    console.log("\nALL 7/7 MARKETPLACE & TELEMETRY E2E CHECKS PASSED!");
  } finally {
    if (installedBotId) {
      try {
        deleteBot(installedBotId);
      } catch {
        // ignore
      }
    }
    for (const f of [memFile, telFile, mktFile, lockFile]) {
      rmSync(f, { force: true });
    }
    resetMemoryStoreCache();
    resetTelemetryStoreCache();
    resetMarketplaceStoreCache();
  }
}

main().catch((err) => {
  console.error("SMOKE MARKETPLACE FAILED:", err);
  process.exit(1);
});
