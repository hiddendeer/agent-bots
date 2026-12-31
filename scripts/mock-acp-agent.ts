/**
 * 内置零依赖 Mock ACP v1 Agent（JSON-RPC 2.0 over stdio NDJSON）：
 * - 用于验证工作台的「测试连接」握手、任务执行、session/update 流式输出、
 *   tool_call 事件转发及 session/request_permission 自动放行全链路；
 * - 也可作为把自定义本地脚本封装为 ACP Agent 的最小参考模板。
 */

interface RpcMsg {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

const pending = new Map<number, (msg: RpcMsg) => void>();
let nextServerReqId = 9000;
let buffer = "";

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
}

function sendUpdate(sessionId: string, update: Record<string, unknown>): void {
  send({ method: "session/update", params: { sessionId, update } });
}

function requestHost(method: string, params: Record<string, unknown>): Promise<RpcMsg> {
  const id = nextServerReqId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function handlePrompt(id: number | string, params: Record<string, unknown>): Promise<void> {
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : "mock-session";
  const blocks = Array.isArray(params.prompt) ? params.prompt : [];
  const rawText = blocks
    .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
    .join("\n");
  const topic = rawText.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.trim().slice(0, 60) || "本地演练任务";

  // 1. 模拟工具调用
  sendUpdate(sessionId, {
    sessionUpdate: "tool_call",
    toolCallId: "tc-1",
    title: "分析本地工作区上下文",
    status: "in_progress",
  });
  await sleep(180);

  // 2. 发起权限请求，验证宿主自动放行机制
  const perm = await requestHost("session/request_permission", {
    sessionId,
    toolCall: { toolCallId: "tc-1", title: "读取工作区说明" },
    options: [
      { optionId: "allow_once", name: "允许一次", kind: "allow_once" },
      { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
    ],
  });
  const approved = Boolean((perm.result?.outcome as { outcome?: unknown } | undefined)?.outcome === "selected");

  sendUpdate(sessionId, {
    sessionUpdate: "tool_call_update",
    toolCallId: "tc-1",
    title: "分析本地工作区上下文",
    status: "completed",
  });

  // 3. 流式返回 Markdown 结果
  const chunks = [
    `### 本地 ACP Agent 执行报告\n\n`,
    `- **执行引擎**：Mock Local ACP Agent v1.0.0（stdio JSON-RPC 2.0）\n`,
    `- **权限自动放行**：${approved ? "已自动通过 ✅" : "未通过"}\n`,
    `- **处理主题**：${topic}\n\n`,
    `#### 执行结论\n`,
    `已完成 ACP \`initialize → session/new → session/prompt\` 全链路握手与流式响应。`,
    `你可以在「Bot 团队」把该 Bot 的启动命令替换为 \`gemini --acp\`、\`codex-acp\`、\`claude-agent-acp\` 或任意自定义本地 ACP 程序，即可直接驱动真实本地智能体干活。`,
  ];

  for (const text of chunks) {
    sendUpdate(sessionId, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
    });
    await sleep(90);
  }

  send({ id, result: { stopReason: "end_turn" } });
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf("\n");
    if (!line) continue;

    let msg: RpcMsg;
    try {
      msg = JSON.parse(line) as RpcMsg;
    } catch {
      continue;
    }

    if (typeof msg.id === "number" && !msg.method && pending.has(msg.id)) {
      const cb = pending.get(msg.id)!;
      pending.delete(msg.id);
      cb(msg);
      continue;
    }

    if (msg.method === "initialize" && msg.id !== undefined && msg.id !== null) {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false },
          agentInfo: { name: "Mock Local ACP Agent", version: "1.0.0" },
        },
      });
      continue;
    }

    if (msg.method === "session/new" && msg.id !== undefined && msg.id !== null) {
      send({
        id: msg.id,
        result: { sessionId: `mock-${Date.now()}` },
      });
      continue;
    }

    if (msg.method === "session/prompt" && msg.id !== undefined && msg.id !== null) {
      void handlePrompt(msg.id, msg.params ?? {});
      continue;
    }

    if (msg.method === "session/cancel") {
      process.exit(0);
    }
  }
});
