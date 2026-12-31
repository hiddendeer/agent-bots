import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as lark from "@larksuiteoapi/node-sdk";
import type { TaskType } from "../blackboard/state.ts";
import { loadConfig } from "../config/env.ts";
import { createBlackboardWorkflow } from "../graph/workflow.ts";

const MAX_FEISHU_TEXT_CHARS = 3500;
const seenMessageIds = new Set<string>();

interface ParsedCommand {
  mode: TaskType | "help";
  content: string;
}

function parseFeishuCommand(rawText: string): ParsedCommand {
  const cleaned = rawText.replace(/@_user_\d+\s*/g, "").trim();
  if (!cleaned || cleaned === "/help" || cleaned === "帮助") {
    return { mode: "help", content: "" };
  }
  if (cleaned.startsWith("/prd ")) {
    return { mode: "prd-review", content: cleaned.slice(5).trim() };
  }
  if (cleaned.startsWith("/pipeline ")) {
    return { mode: "rd-pipeline", content: cleaned.slice(10).trim() };
  }
  if (cleaned.startsWith("/review ")) {
    return { mode: "review", content: cleaned.slice(8).trim() };
  }
  // 普通文本或长 PRD 默认走三 Bot 全链路流水线
  return { mode: "rd-pipeline", content: cleaned };
}

async function resolveInputContent(raw: string): Promise<{ text: string; sourceHint?: string }> {
  const unquoted = raw.replace(/^["']|["']$/g, "").trim();
  if (unquoted.length < 260 && !unquoted.includes("\n") && existsSync(unquoted)) {
    const filePath = resolve(unquoted);
    const text = await readFile(filePath, "utf8");
    return { text, sourceHint: filePath };
  }
  return { text: raw };
}

function splitMessageChunks(text: string, maxChars = MAX_FEISHU_TEXT_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let splitAt = remaining.lastIndexOf("\n", maxChars);
    if (splitAt < maxChars * 0.5) splitAt = maxChars;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

async function replyText(
  client: lark.Client,
  chatId: string,
  text: string,
): Promise<void> {
  const chunks = splitMessageChunks(text);
  for (let i = 0; i < chunks.length; i += 1) {
    const prefix = chunks.length > 1 ? `[${i + 1}/${chunks.length}]\n` : "";
    await client.im.message.create({
      params: { receive_id_type: "chat_id" },
      data: {
        receive_id: chatId,
        msg_type: "text",
        content: JSON.stringify({ text: `${prefix}${chunks[i]}` }),
      },
    });
  }
}

function printSetupGuide(): void {
  console.error("缺少飞书机器人配置（FEISHU_APP_ID / FEISHU_APP_SECRET）。");
  console.error("");
  console.error("快速接入步骤（纯本地长连接，无需公网域名）：");
  console.error("1. 登录飞书开放平台 https://open.feishu.cn/app 创建「企业自建应用」。");
  console.error("2. 在「添加应用能力」中开启「机器人」。");
  console.error("3. 在「权限管理」中开通消息收发权限：im:message、im:message:send_as_bot、im:message.p2p_msg:readonly（群聊再加 im:message.group_at_msg:readonly）。");
  console.error("4. 在「事件与回调」中选择「使用长连接接收事件」，添加事件 im.message.receive_v1。");
  console.error("5. 发布一个应用版本并启用。");
  console.error("6. 将凭证与密钥填入 E:\\果下科技\\规划项目\\agent-bots-pi\\.env：");
  console.error("   FEISHU_APP_ID=cli_xxxxxxxx");
  console.error("   FEISHU_APP_SECRET=xxxxxxxx");
  console.error("7. 重新运行：npm run feishu");
}

async function handleTaskAsync(
  client: lark.Client,
  chatId: string,
  mode: TaskType,
  rawContent: string,
): Promise<void> {
  const cfg = loadConfig();
  const taskId = `fs-${randomUUID().slice(0, 8)}`;
  const artifactDir = join(cfg.artifactsRoot, taskId);

  try {
    const { text: requirement, sourceHint } = await resolveInputContent(rawContent);
    const sourceLabel = sourceHint ? `\n来源文件：${sourceHint}` : "";

    await replyText(
      client,
      chatId,
      `任务已上黑板：${taskId}\n模式：${mode}\n执行器：${cfg.workerExecutor}（独立进程隔离）${sourceLabel}\n模型：${cfg.llmProvider}/${cfg.llmModel} (${cfg.llmThinkingLevel})\n正在调度对应 Bot 执行，请稍候...`,
    );

    const workflow = createBlackboardWorkflow();
    const stream = await workflow.stream(
      {
        taskId,
        taskType: mode,
        workspaceDir: cfg.projectRoot,
        artifactDir,
        requirement,
        acceptanceCriteria: [],
        maxRetries: cfg.maxVerifyRetries,
        auditLog: [],
      },
      { configurable: { thread_id: taskId } },
    );

    for await (const step of stream) {
      for (const [nodeName, update] of Object.entries(step)) {
        const patch = update as Record<string, unknown>;
        if (nodeName === "prdReviewer" && typeof patch.prdReport === "string") {
          await replyText(
            client,
            chatId,
            `✅ [${taskId}] 阶段 1 完成：PRD 评审与功能清单\n完整文件：${join(artifactDir, "01-prd-review.md")}\n\n${patch.prdReport}`,
          );
        } else if (nodeName === "rdPlanner" && typeof patch.rdPlan === "string") {
          await replyText(
            client,
            chatId,
            `✅ [${taskId}] 阶段 2 完成：研发任务拆解与排期\n完整文件：${join(artifactDir, "02-rd-planning.md")}\n\n${patch.rdPlan}`,
          );
        } else if (nodeName === "qaDesigner" && typeof patch.qaTestcases === "string") {
          await replyText(
            client,
            chatId,
            `✅ [${taskId}] 阶段 3 完成：QA 测试用例清单\n完整文件：${join(artifactDir, "03-qa-testcase.md")}\n\n${patch.qaTestcases}`,
          );
        } else if (nodeName === "reviewer" && typeof patch.workSummary === "string") {
          await replyText(
            client,
            chatId,
            `✅ [${taskId}] 代码审查完成\n\n${patch.workSummary}`,
          );
        }
      }
    }

    await replyText(
      client,
      chatId,
      `🎉 [${taskId}] 全部流程已完成。本地产物目录：${artifactDir}`,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[feishu] 任务 ${taskId} 失败:`, err);
    await replyText(client, chatId, `❌ [${taskId}] 执行失败：${message}`);
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  if (!cfg.feishuAppId || !cfg.feishuAppSecret) {
    printSetupGuide();
    process.exit(1);
  }

  const client = new lark.Client({
    appId: cfg.feishuAppId,
    appSecret: cfg.feishuAppSecret,
  });

  const eventDispatcher = new lark.EventDispatcher({}).register({
    "im.message.receive_v1": async (data) => {
      const msg = data.message;
      if (!msg?.message_id || msg.message_type !== "text") return;
      if (seenMessageIds.has(msg.message_id)) return;
      seenMessageIds.add(msg.message_id);
      if (seenMessageIds.size > 1000) {
        const oldest = seenMessageIds.values().next().value;
        if (oldest) seenMessageIds.delete(oldest);
      }

      let rawText = "";
      try {
        const parsed = JSON.parse(msg.content) as { text?: string };
        rawText = parsed.text ?? "";
      } catch {
        return;
      }

      const cmd = parseFeishuCommand(rawText);
      if (cmd.mode === "help") {
        await replyText(
          client,
          msg.chat_id,
          [
            "🤖 研发黑板 Bot 指令说明：",
            "• 直接发送 PRD 正文或本地 .md 文件路径：执行全链路（PRD评审 → 研发拆解 → QA用例）",
            "• /pipeline <PRD正文或路径>：显式执行全链路",
            "• /prd <PRD正文或路径>：仅执行 PRD 评审与功能清单拆解",
            "• /review <任务描述>：执行只读代码审查",
            "• /help：显示本帮助",
          ].join("\n"),
        );
        return;
      }

      // 异步执行避免阻塞飞书事件 ACK 超时
      void handleTaskAsync(client, msg.chat_id, cmd.mode, cmd.content);
    },
  });

  const wsClient = new lark.WSClient({
    appId: cfg.feishuAppId,
    appSecret: cfg.feishuAppSecret,
    loggerLevel: lark.LoggerLevel.info,
  });

  console.log("=== 飞书机器人长连接启动 ===");
  console.log(`Executor : ${cfg.workerExecutor}`);
  console.log(`Model    : ${cfg.llmProvider}/${cfg.llmModel} (${cfg.llmThinkingLevel})`);
  await wsClient.start({ eventDispatcher });
  console.log("飞书长连接已就绪，正在监听 im.message.receive_v1 ...");
}

main().catch((err) => {
  console.error("飞书机器人启动失败:", err);
  process.exit(1);
});
