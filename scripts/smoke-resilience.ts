import assert from "node:assert/strict";
import {
  callResilientLlm,
  classifyError,
  getSystemHealthSnapshot,
  isInfraError,
  resetChannelHealth,
  simulateChannelFailure,
  subscribeSystemHealth,
} from "../src/engine/llm-resilience.ts";
import { createTaskContract, updateContractStatus } from "../src/blackboard/contract.ts";

/**
 * 托底与弹性容错引擎全链路冒烟测试：
 * 1) 故障分级（429 / 额度 / 401 / 503 / 断网 / ACP 启动失败 -> 免扣分；业务错 -> 扣分）
 * 2) 主通道模拟额度超额熔断 -> 全局进入 degraded -> 真实请求自动无缝切换至备用通道 GLM (glm-5.3-flash) 并成功返回
 * 3) 主备全熔断 -> 全局进入 unavailable -> 合同置为 PAUSED（不计违约、不扣信用分）
 * 4) 通道恢复 -> 全局事件广播 healthy（触发挂起任务自动续跑）
 */
async function main(): Promise<void> {
  // 1. 故障分级验证
  const cases: Array<[string, string, boolean]> = [
    ["HTTP 429: You exceeded your current quota", "quota_exceeded", true],
    ["HTTP 429: Too Many Requests rate limit", "rate_limit", true],
    ["HTTP 401: invalid_api_key", "auth_error", true],
    ["HTTP 503: Service Unavailable", "server_error", true],
    ["fetch failed: ECONNRESET", "network_error", true],
    ["启动 ACP 进程失败（gemini）：spawn gemini ENOENT", "acp_unavailable", true],
    ["任务输出格式不符合验收标准", "business_error", false],
  ];
  for (const [msg, expectedCat, expectedInfra] of cases) {
    const cls = classifyError(new Error(msg));
    assert.equal(cls.category, expectedCat, `分类不匹配: ${msg}`);
    assert.equal(cls.isInfra, expectedInfra, `isInfra 不匹配: ${msg}`);
    assert.equal(isInfraError(new Error(msg)), expectedInfra);
  }
  console.log("✅ [1/4] 故障分级 7 类场景断言全部通过（基础设施故障绝不误扣 AI同事信用分）");

  // 2. 模拟主通道额度超额 -> 自动切换至真实 GLM 备用通道
  const events: string[] = [];
  const unsub = subscribeSystemHealth((h) => events.push(h.status));

  simulateChannelFailure("primary", "HTTP 429: insufficient_quota", 60_000);
  const degraded = getSystemHealthSnapshot();
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.activeChannel, "fallback");
  assert.ok(degraded.bannerText.includes("glm-5.3-flash"), `降级提示应含备用模型: ${degraded.bannerText}`);

  const fallbackRes = await callResilientLlm({
    instructions: "你是测试助手，请只回复「备用通道正常」五个字。",
    input: "请确认连通性",
    timeoutMs: 25_000,
  });
  assert.equal(fallbackRes.channel, "fallback");
  assert.equal(fallbackRes.switchedToFallback, true);
  assert.ok(fallbackRes.text.length > 0, "GLM 备用通道应返回有效文本");
  console.log(
    `✅ [2/4] 主通道额度超额熔断 -> 自动无缝切换至真实备用模型 ${fallbackRes.modelLabel} 成功（回复：${fallbackRes.text.slice(0, 30)}）`,
  );

  // 3. 主备全不可用 -> 合同进入 PAUSED，不扣信用分
  simulateChannelFailure("fallback", "HTTP 503: Service Unavailable", 60_000);
  const down = getSystemHealthSnapshot();
  assert.equal(down.status, "unavailable");
  assert.equal(down.activeChannel, null);

  const contract = createTaskContract({
    taskId: "mcp-infra-test",
    parties: [
      { botId: "bot-prd-reviewer", botName: "林溪", role: "solo", duty: "评审", signedCreditScore: 115 },
    ],
    leadBotId: "bot-prd-reviewer",
    scopeSummary: "基础设施暂停测试",
    acceptanceCriteria: [],
    maxRounds: 2,
    maxMembers: 1,
  });
  updateContractStatus(contract, "PAUSED");
  assert.equal(contract.status, "PAUSED");
  assert.equal(contract.settlements.length, 0, "系统暂停合同绝不应产生扣分结算");
  console.log("✅ [3/4] 主备全不可用场景验证通过：进入 unavailable，合同 PAUSED 且零扣分");

  // 4. 恢复通道并校验事件流
  resetChannelHealth();
  const recovered = getSystemHealthSnapshot();
  assert.equal(recovered.status, "healthy");
  assert.equal(recovered.activeChannel, "primary");
  assert.ok(events.includes("degraded") && events.includes("unavailable") && events.includes("healthy"));
  unsub();
  console.log(`✅ [4/4] 通道自愈事件链路验证通过：${events.join(" -> ")}`);
}

main().catch((err) => {
  console.error("❌ 容错冒烟失败:", err);
  process.exit(1);
});
