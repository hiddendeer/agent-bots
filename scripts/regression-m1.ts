import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { LobbyTopic } from "../src/lobby/lobby-store.ts";
import type { McpTaskRecord, SubmitTaskResult } from "../src/mcp/task-store.ts";

const thisFile = fileURLToPath(import.meta.url);
const childRoot = process.env.REGRESSION_M1_CHILD_ROOT;

// ========== 子进程冷启动重启持久化幂等验证模式 ==========
if (childRoot) {
  let childStarts = 0;
  const childConfig = {
    projectRoot: childRoot,
    mcpTasksDir: join(childRoot, "tasks"),
    artifactsRoot: join(childRoot, "artifacts"),
    llmProvider: "mock",
    llmModel: "mock-model",
    llmThinkingLevel: "low",
    dispatcherModel: "mock-model",
    dispatcherThinkingLevel: "low",
    workerExecutor: "process",
    maxVerifyRetries: 1,
    mcpHost: "127.0.0.1",
    mcpPort: 0,
  };
  mock.module("../src/config/env.ts", {
    namedExports: { loadConfig: () => childConfig },
  });
  mock.module("../src/graph/workflow.ts", {
    namedExports: {
      createBlackboardWorkflow: () => ({
        async stream() {
          childStarts += 1;
          return (async function* () {
            yield {};
          })();
        },
      }),
    },
  });

  const { startMcpServer } = await import("../src/mcp/server.ts");
  const server = await startMcpServer({ host: "127.0.0.1", port: 0 });
  try {
    const checkAbortedId = process.env.REGRESSION_M1_CHECK_ABORTED_ID;
    if (checkAbortedId) {
      const appRes = await fetch(server.workbenchUrl + `api/tasks/${checkAbortedId}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: "越界通过已中止任务" }),
      });
      const rejRes = await fetch(server.workbenchUrl + `api/tasks/${checkAbortedId}/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: "越界打回已中止任务" }),
      });
      const getRes = await fetch(server.workbenchUrl + `api/tasks/${checkAbortedId}`);
      const getBody = (await getRes.json()) as { task?: McpTaskRecord };
      assert.equal(appRes.status, 400, `ABORTED approve 应返回 400，实际 ${appRes.status}`);
      assert.equal(rejRes.status, 400, `ABORTED reject 应返回 400，实际 ${rejRes.status}`);
      assert.equal(getBody.task?.status, "ABORTED", `ABORTED 状态不应被篡改，实际 ${getBody.task?.status}`);
      assert.equal(childStarts, 0, "ABORTED 越界请求不应拉起 workflow");
      console.log(
        JSON.stringify({
          ok: true,
          approveStatus: appRes.status,
          rejectStatus: rejRes.status,
          status: getBody.task?.status,
          childStarts,
        }),
      );
    } else {
      const checkKey = process.env.REGRESSION_M1_CHECK_KEY!;
      const expectedTaskId = process.env.REGRESSION_M1_EXPECTED_TASK_ID!;
      const res = await fetch(server.workbenchUrl + "api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "prd-review",
          requirement: "重启后幂等校验",
          idempotencyKey: checkKey,
        }),
      });
      const body = (await res.json()) as SubmitTaskResult;
      assert.equal(res.status, 200, `重启后重试应返回 200，实际 ${res.status}`);
      assert.equal(body.deduplicated, true, "重启后重试应命中 deduplicated=true");
      assert.equal(
        body.task.taskId,
        expectedTaskId,
        `重启后应返回原任务 ${expectedTaskId}，实际 ${body.task.taskId}`,
      );
      assert.equal(childStarts, 0, "重启后幂等命中不应重复拉起 workflow");
      console.log(
        JSON.stringify({
          ok: true,
          status: res.status,
          deduplicated: body.deduplicated,
          taskId: body.task.taskId,
          childStarts,
        }),
      );
    }
  } finally {
    await server.close();
  }
  process.exit(0);
}

// ========== 主回归测试套件 ==========
const projectRoot = mkdtempSync(join(tmpdir(), "pi-m1-regression-"));
const mcpTasksDir = join(projectRoot, "tasks");
const artifactsRoot = join(projectRoot, "artifacts");

const config = {
  projectRoot,
  mcpTasksDir,
  artifactsRoot,
  llmProvider: "mock",
  llmModel: "mock-model",
  llmThinkingLevel: "low",
  dispatcherModel: "mock-model",
  dispatcherThinkingLevel: "low",
  workerExecutor: "process",
  maxVerifyRetries: 1,
  mcpHost: "127.0.0.1",
  mcpPort: 0,
};

const workflowStarts: Array<{ taskId: string; requirement: string }> = [];
let shouldDistillFail = true;

mock.module("../src/config/env.ts", {
  namedExports: { loadConfig: () => config },
});

const realMemory = await import("../src/memory/index.ts");
const ingestDistilledSpy = mock.fn(async () => {
  if (shouldDistillFail) throw new Error("memory distilled offline");
  return { actions: [], skipped: true };
});
const ingestApprovedSpy = mock.fn(async () => ({ actions: [], skipped: true }));
const ingestRejectedSpy = mock.fn(async () => ({ actions: [], skipped: true }));

mock.module("../src/memory/index.ts", {
  namedExports: {
    ...realMemory,
    ingestDistilledTaskMemory: ingestDistilledSpy,
    ingestApprovedTaskMemory: ingestApprovedSpy,
    ingestRejectedTaskLesson: ingestRejectedSpy,
  },
});

mock.module("../src/graph/workflow.ts", {
  namedExports: {
    createBlackboardWorkflow: () => ({
      async stream({ taskId, requirement }: { taskId: string; requirement: string }) {
        workflowStarts.push({ taskId, requirement });
        if (requirement.includes("[FAIL]")) {
          throw new Error("业务执行模拟失败（非基础设施故障）");
        }
        if (requirement.includes("[COMPLETE]")) {
          return (async function* () {
            yield {
              prd_reviewer: {
                assignedBotId: "bot-prd-reviewer",
                prdReport: "# PRD 评审报告\n\n## 功能清单\n| 编号 | 功能 | 优先级 |\n|---|---|---|\n| F1 | 示例 | P0 |",
                auditLog: [`[${new Date().toISOString()}] bot-prd-reviewer: completed mock review`],
              },
            };
          })();
        }
        // 默认挂起，模拟运行中的长任务，防止后台噪音干扰
        return new Promise<AsyncGenerator<Record<string, unknown>>>(() => {});
      },
    }),
  },
});

const { startMcpServer } = await import("../src/mcp/server.ts");
const { appendLobbyMessage, listLobbyTopics } = await import("../src/lobby/lobby-store.ts");

let baseUrl = "";
let closeServer: () => Promise<void>;
let primaryTopicId = "";
let primaryMessageId = "";
let persistedKeyTaskId = "";

interface SseEvent {
  event: string;
  data: unknown;
}

class SseCollector {
  private controller = new AbortController();
  public events: SseEvent[] = [];
  private readyResolve!: () => void;
  public ready: Promise<void>;
  private loopPromise: Promise<void>;

  constructor(url: string) {
    this.ready = new Promise<void>((resolve) => {
      this.readyResolve = resolve;
    });
    this.loopPromise = this.run(url);
  }

  private async run(url: string): Promise<void> {
    try {
      const res = await fetch(url, {
        headers: { Accept: "text/event-stream" },
        signal: this.controller.signal,
      });
      if (!res.ok || !res.body) return;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const blocks = buf.split("\n\n");
        buf = blocks.pop() ?? "";
        for (const block of blocks) {
          if (!block.trim() || block.startsWith(":")) continue;
          let event = "message";
          let dataRaw = "";
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
          }
          if (!dataRaw) continue;
          try {
            const data = JSON.parse(dataRaw);
            this.events.push({ event, data });
            if (event === "snapshot") this.readyResolve();
          } catch {
            // ignore non-json frames
          }
        }
      }
    } catch {
      // aborted
    }
  }

  async waitFor(
    predicate: (evt: SseEvent) => boolean,
    fromIndex: number,
    timeoutMs = 1500,
  ): Promise<SseEvent | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < this.events.length; i += 1) {
        if (predicate(this.events[i])) return this.events[i];
      }
      await delay(25);
    }
    return undefined;
  }

  async close(): Promise<void> {
    this.controller.abort();
    await this.loopPromise;
  }
}

async function apiJson<T = Record<string, unknown>>(
  path: string,
  options?: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> },
): Promise<{ status: number; data: T }> {
  const method = options?.method ?? "POST";
  const headers: Record<string, string> = {
    ...(method === "GET" || method === "DELETE" ? {} : { "Content-Type": "application/json" }),
    ...(options?.headers ?? {}),
  };
  const body =
    options?.rawBody !== undefined
      ? options.rawBody
      : options?.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  const res = await fetch(baseUrl + path, { method, headers, body });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function waitForTask(
  taskId: string,
  predicate: (task: McpTaskRecord) => boolean,
  timeoutMs = 4000,
): Promise<McpTaskRecord> {
  const deadline = Date.now() + timeoutMs;
  let last: McpTaskRecord | undefined;
  while (Date.now() < deadline) {
    const res = await apiJson<{ task: McpTaskRecord }>("api/tasks/" + taskId, { method: "GET" });
    last = res.data.task;
    if (res.status === 200 && predicate(last)) return last;
    await delay(30);
  }
  throw new Error(
    `等待任务 ${taskId} 达标超时 (${timeoutMs}ms)，最后状态: ${last?.status}/${last?.currentStage}`,
  );
}

before(async () => {
  const [topic] = listLobbyTopics();
  primaryTopicId = topic.id;
  primaryMessageId = topic.messages[0].id;
  const started = await startMcpServer({ host: "127.0.0.1", port: 0 });
  baseUrl = started.workbenchUrl;
  closeServer = started.close;
});

after(async () => {
  if (closeServer) await closeServer();
  rmSync(projectRoot, { recursive: true, force: true });
});

test("TC-API-01 非法输入与参数边界校验", async () => {
  const noReq = await apiJson("api/tasks", { body: { mode: "prd-review" } });
  assert.equal(noReq.status, 400, "缺少 requirement 应返回 400");

  const blankReq = await apiJson("api/tasks", { body: { mode: "prd-review", requirement: "   \n " } });
  assert.equal(blankReq.status, 400, "纯空白 requirement 应返回 400");

  const badMode = await apiJson("api/tasks", { body: { mode: "invalid-mode", requirement: "测试" } });
  assert.equal(badMode.status, 400, "非法 mode 应返回 400");

  const badJson = await apiJson("api/tasks", { rawBody: "{not-json" });
  assert.equal(badJson.status, 400, "非法 JSON 应返回 400");

  const lowBounds = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "team-collab", requirement: "边界值低", maxMembers: -5, maxRounds: 0 },
  });
  assert.equal(lowBounds.status, 201);
  // 注意：server.ts 使用 Number(body.maxMembers) || 4，0 会回退为默认值 4/6；负数会被夹逼到 1
  assert.ok(
    lowBounds.data.task.teamBudget!.maxMembers >= 1 && lowBounds.data.task.teamBudget!.maxMembers <= 8,
    `maxMembers 应位于 [1,8]，实际 ${lowBounds.data.task.teamBudget!.maxMembers}`,
  );
  assert.ok(
    lowBounds.data.task.teamBudget!.maxRounds >= 1 && lowBounds.data.task.teamBudget!.maxRounds <= 12,
    `maxRounds 应位于 [1,12]，实际 ${lowBounds.data.task.teamBudget!.maxRounds}`,
  );

  const highBounds = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "team-collab", requirement: "边界值高", maxMembers: 99, maxRounds: 99 },
  });
  assert.equal(highBounds.status, 201);
  assert.equal(highBounds.data.task.teamBudget?.maxMembers, 8, "maxMembers 超上限应夹逼为 8");
  assert.equal(highBounds.data.task.teamBudget?.maxRounds, 12, "maxRounds 超上限应夹逼为 12");
});

test("TC-API-02 sourceLobby 404 校验与优先于幂等键", async () => {
  // 先建一条含有效 idempotencyKey 的任务
  const seed = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "校验 seed", idempotencyKey: "seed-404-key" },
  });
  assert.equal(seed.status, 201);
  persistedKeyTaskId = seed.data.task.taskId;

  const invalidCases = [
    null,
    {},
    { topicId: "", messageId: "" },
    { topicId: "missing-topic", messageId: primaryMessageId },
    { topicId: primaryTopicId, messageId: "missing-msg" },
  ];
  for (const sourceLobby of invalidCases) {
    const res = await apiJson("api/tasks", {
      body: {
        mode: "prd-review",
        requirement: "无效大厅来源",
        sourceLobby,
        idempotencyKey: "seed-404-key",
      },
    });
    assert.equal(
      res.status,
      404,
      `sourceLobby=${JSON.stringify(sourceLobby)} 即使附带已存在幂等键也应返回 404，实际 ${res.status}`,
    );
  }
});

test("TC-API-03 idempotencyKey 优先级与空白处理", async () => {
  const first = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "trim 优先测试", idempotencyKey: " key-trim " },
    headers: { "Idempotency-Key": "hdr-other" },
  });
  assert.equal(first.status, 201);
  assert.equal(first.data.deduplicated, false);
  assert.equal(first.data.task.idempotencyKey, "key-trim", "Body 应优先于 Header 且做 trim");

  // Body 为纯空格时应回退到 Header
  const fallback1 = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "header fallback", idempotencyKey: "   " },
    headers: { "Idempotency-Key": "hdr-fallback" },
  });
  const fallback2 = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "header fallback retry" },
    headers: { "Idempotency-Key": "hdr-fallback" },
  });
  assert.equal(fallback1.status, 201);
  assert.equal(fallback1.data.task.idempotencyKey, "hdr-fallback");
  assert.equal(fallback2.status, 200);
  assert.equal(fallback2.data.deduplicated, true);
  assert.equal(fallback2.data.task.taskId, fallback1.data.task.taskId);

  // 无 key 与纯空白 key（无 Header）应分别创建新任务
  const noKey1 = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "无 key 1" },
  });
  const noKey2 = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "无 key 2", idempotencyKey: "  " },
  });
  assert.equal(noKey1.status, 201);
  assert.equal(noKey2.status, 201);
  assert.notEqual(noKey1.data.task.taskId, noKey2.data.task.taskId);
});

test("TC-API-04 同 idempotencyKey 10 并发重复提交幂等", async () => {
  const beforeStarts = workflowStarts.length;
  const beforeFiles = readdirSync(mcpTasksDir).length;
  const sharedKey = "concurrent-10-key";

  const results = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      apiJson<SubmitTaskResult>(
        "api/tasks",
        idx % 2 === 0
          ? { body: { mode: "prd-review", requirement: `并发#${idx}`, idempotencyKey: sharedKey } }
          : {
              body: { mode: "prd-review", requirement: `并发#${idx}` },
              headers: { "Idempotency-Key": sharedKey },
            },
      ),
    ),
  );

  const created = results.filter((r) => r.status === 201);
  const deduped = results.filter((r) => r.status === 200);
  assert.equal(created.length, 1, `应恰好 1 次返回 201，实际 ${created.length}`);
  assert.equal(deduped.length, 9, `应恰好 9 次返回 200，实际 ${deduped.length}`);
  assert.equal(created[0].data.deduplicated, false);
  assert.ok(deduped.every((r) => r.data.deduplicated === true));

  const taskIds = new Set(results.map((r) => r.data.task.taskId));
  assert.equal(taskIds.size, 1, `10 次并发应返回同一 taskId，实际 ${taskIds.size} 个`);
  const sharedTaskId = created[0].data.task.taskId;
  await delay(80);
  const startedForShared = workflowStarts.filter((s) => s.taskId === sharedTaskId).length;
  assert.equal(beforeStarts >= 0, true);
  assert.equal(startedForShared, 1, `共享任务 ${sharedTaskId} 的 workflow 应仅启动 1 次`);
  assert.equal(readdirSync(mcpTasksDir).length - beforeFiles, 1, "磁盘应仅新增 1 个任务文件");
});

test("TC-API-05 sourceLobby 原子关联、10 并发去重与记忆降级容错", async () => {
  const msgId = "msg-race-10";
  appendLobbyMessage(primaryTopicId, {
    id: msgId,
    role: "bot",
    ts: new Date().toISOString(),
    authorId: "lobby-admin",
    authorName: "大厅管理员",
    content: "待确认方案",
    kind: "task_confirm",
    taskDraft: {
      title: "并发大厅转任务",
      mode: "prd-review",
      maxMembers: 1,
      maxRounds: 2,
      requiredTags: ["prd"],
      requirement: "测试并发原子关联",
      acceptanceCriteria: ["只建一单"],
      filteredNoiseCount: 0,
      summaryNote: "摘要",
    },
  });

  shouldDistillFail = true;
  const beforeStarts = workflowStarts.length;
  const beforeDistill = ingestDistilledSpy.mock.callCount();
  const sourceLobby = { topicId: primaryTopicId, messageId: msgId };

  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      apiJson<SubmitTaskResult & { topics?: LobbyTopic[] }>("api/tasks", {
        body: { mode: "prd-review", requirement: "大厅并发转任务", sourceLobby },
      }),
    ),
  );

  const created = results.filter((r) => r.status === 201);
  const deduped = results.filter((r) => r.status === 200);
  assert.equal(created.length, 1, `应恰好 1 次 201，实际 ${created.length}`);
  assert.equal(deduped.length, 9, `应恰好 9 次 200，实际 ${deduped.length}`);
  const taskId = created[0].data.task.taskId;
  assert.ok(results.every((r) => r.data.task.taskId === taskId));
  assert.equal(
    created[0].data.topic?.messages.find((m) => m.id === msgId)?.linkedTaskId,
    taskId,
  );
  assert.equal(
    created[0].data.topics?.find((t) => t.id === primaryTopicId)?.messages.find((m) => m.id === msgId)
      ?.linkedTaskId,
    taskId,
  );
  await delay(80);
  const startedForLobby = workflowStarts.filter((s) => s.taskId === taskId).length;
  assert.equal(beforeStarts >= 0, true);
  assert.equal(startedForLobby, 1, `大厅并发任务 ${taskId} 的 workflow 应仅启动 1 次`);
  assert.equal(
    ingestDistilledSpy.mock.callCount() - beforeDistill,
    1,
    "记忆提炼应仅触发 1 次，且抛错不影响 201",
  );

  // 已关联消息换新 idempotencyKey 重试仍幂等返回原任务
  const retryNewKey = await apiJson<SubmitTaskResult>("api/tasks", {
    body: {
      mode: "prd-review",
      requirement: "换新键重试",
      sourceLobby,
      idempotencyKey: "brand-new-key-for-linked-msg",
    },
  });
  assert.equal(retryNewKey.status, 200);
  assert.equal(retryNewKey.data.deduplicated, true);
  assert.equal(retryNewKey.data.task.taskId, taskId);

  // 另一条未关联消息复用已存在 idempotencyKey：返回旧任务，但不得污染新消息 linkedTaskId
  const otherMsgId = "msg-unlinked-no-pollute";
  appendLobbyMessage(primaryTopicId, {
    id: otherMsgId,
    role: "bot",
    ts: new Date().toISOString(),
    authorId: "lobby-admin",
    authorName: "大厅管理员",
    content: "另一条待确认方案",
    kind: "task_confirm",
  });
  const reuseKey = await apiJson<SubmitTaskResult>("api/tasks", {
    body: {
      mode: "prd-review",
      requirement: "复用已存在 key",
      sourceLobby: { topicId: primaryTopicId, messageId: otherMsgId },
      idempotencyKey: "seed-404-key",
    },
  });
  assert.equal(reuseKey.status, 200);
  assert.equal(reuseKey.data.deduplicated, true);
  assert.equal(reuseKey.data.task.taskId, persistedKeyTaskId);
  assert.equal(
    reuseKey.data.topic?.messages.find((m) => m.id === otherMsgId)?.linkedTaskId,
    undefined,
    "命中旧 idempotencyKey 时不应污染另一条未关联消息",
  );
});

test("TC-API-06 原子回滚与兼容旧接口 link-task", async () => {
  const rollbackMsgId = "msg-rollback";
  appendLobbyMessage(primaryTopicId, {
    id: rollbackMsgId,
    role: "bot",
    ts: new Date().toISOString(),
    authorId: "lobby-admin",
    authorName: "大厅管理员",
    content: "回滚测试消息",
  });

  const beforeFiles = readdirSync(mcpTasksDir).length;
  const beforeStarts = workflowStarts.length;
  const beforeTasksRes = await apiJson<{ tasks: McpTaskRecord[] }>("api/tasks", { method: "GET" });
  const beforeTasksCount = beforeTasksRes.data.tasks.length;

  // 制造 lobby.json 写入失败（同名目录占位）
  const lobbyFile = join(projectRoot, ".runtime", "lobby.json");
  renameSync(lobbyFile, lobbyFile + ".bak");
  mkdirSync(lobbyFile);
  let failedStatus = 0;
  try {
    const failed = await apiJson("api/tasks", {
      body: {
        mode: "prd-review",
        requirement: "应回滚",
        sourceLobby: { topicId: primaryTopicId, messageId: rollbackMsgId },
      },
    });
    failedStatus = failed.status;
  } finally {
    rmdirSync(lobbyFile);
    renameSync(lobbyFile + ".bak", lobbyFile);
  }
  assert.ok(failedStatus >= 400, `大厅写入失败时建单应失败，实际 ${failedStatus}`);
  assert.equal(readdirSync(mcpTasksDir).length, beforeFiles, "回滚后磁盘不应残留孤立任务文件");
  assert.equal(workflowStarts.length, beforeStarts, "回滚后不应启动 workflow");
  const afterTasksRes = await apiJson<{ tasks: McpTaskRecord[] }>("api/tasks", { method: "GET" });
  assert.equal(afterTasksRes.data.tasks.length, beforeTasksCount, "回滚后内存 taskStore 不应残留");

  // 兼容旧接口 link-task
  const legacyOk = await apiJson<{ topic: LobbyTopic }>(
    `api/lobby/messages/${primaryTopicId}/${rollbackMsgId}/link-task`,
    { body: { taskId: persistedKeyTaskId } },
  );
  assert.equal(legacyOk.status, 200);
  assert.equal(
    legacyOk.data.topic.messages.find((m) => m.id === rollbackMsgId)?.linkedTaskId,
    persistedKeyTaskId,
  );

  const legacyMissing = await apiJson(
    `api/lobby/messages/${primaryTopicId}/not-exist-msg/link-task`,
    { body: { taskId: persistedKeyTaskId } },
  );
  assert.equal(legacyMissing.status, 404);
});

test("TC-API-07 重启后持久化 idempotencyKey 幂等恢复", async () => {
  const persistedRaw = readFileSync(join(mcpTasksDir, `${persistedKeyTaskId}.json`), "utf8");
  const persisted = JSON.parse(persistedRaw) as McpTaskRecord;
  assert.equal(persisted.idempotencyKey, "seed-404-key");

  const stdout = execFileSync(
    process.execPath,
    ["--experimental-test-module-mocks", thisFile],
    {
      env: {
        ...process.env,
        REGRESSION_M1_CHILD_ROOT: projectRoot,
        REGRESSION_M1_CHECK_KEY: "seed-404-key",
        REGRESSION_M1_EXPECTED_TASK_ID: persistedKeyTaskId,
      },
      encoding: "utf8",
    },
  );
  const lastLine = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  const parsed = JSON.parse(lastLine ?? "{}") as { ok?: boolean; deduplicated?: boolean; taskId?: string };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.deduplicated, true);
  assert.equal(parsed.taskId, persistedKeyTaskId);
});

test("TC-FLOW-01 审批/打回主链路流转、SSE、信用分与记忆钩子", async () => {
  const sse = new SseCollector(baseUrl + "api/events");
  try {
    await sse.ready;
    const startIdx = sse.events.length;

    const created = await apiJson<SubmitTaskResult>("api/tasks", {
      body: { mode: "prd-review", requirement: "[COMPLETE] 黄金闭环回归测试", requireReview: true },
    });
    assert.equal(created.status, 201);
    const taskId = created.data.task.taskId;

    const inReview = await waitForTask(taskId, (t) => t.status === "IN_REVIEW");
    assert.equal(inReview.currentStage, "in_review");
    const sawTaskUpdate = await sse.waitFor(
      (e) =>
        e.event === "task_update" &&
        (e.data as { task?: McpTaskRecord }).task?.taskId === taskId &&
        (e.data as { task?: McpTaskRecord }).task?.status === "IN_REVIEW",
      startIdx,
      2000,
    );
    assert.ok(sawTaskUpdate, "SSE 应推送 task_update 至 IN_REVIEW");

    const botsBefore = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number; completed: number } }> }>(
      "api/bots",
      { method: "GET" },
    );
    const bot0 = botsBefore.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
    const beforeRejectSpy = ingestRejectedSpy.mock.callCount();
    const beforeApproveSpy = ingestApprovedSpy.mock.callCount();
    const rejectStartIdx = sse.events.length;

    // 1. 打回重跑
    const rejected = await apiJson<{ task: McpTaskRecord }>(`api/tasks/${taskId}/reject`, {
      body: { feedback: "补充权限边界测试用例" },
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.task.attempt, 1);
    assert.equal(rejected.data.task.verifyVerdict, "REJECT");

    const sawBotsReject = await sse.waitFor((e) => e.event === "bots_update", rejectStartIdx, 1500);
    assert.ok(sawBotsReject, "打回结算后 SSE 应推送 bots_update");

    const botsAfterReject = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number; completed: number } }> }>(
      "api/bots",
      { method: "GET" },
    );
    const bot1 = botsAfterReject.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
    assert.equal(bot1.creditScore, bot0.creditScore - 12, "独立/领队打回信用分应 -12");
    assert.equal(bot1.stats.rejected, bot0.stats.rejected + 1);
    await delay(50);
    assert.ok(
      ingestRejectedSpy.mock.callCount() > beforeRejectSpy,
      "打回后应触发 ingestRejectedTaskLesson",
    );

    // 等待重跑再次进入 IN_REVIEW
    const backInReview = await waitForTask(
      taskId,
      (t) => t.status === "IN_REVIEW" && (t.attempt ?? 0) >= 1,
    );
    assert.equal(backInReview.status, "IN_REVIEW");

    // 2. 验收通过
    const approveStartIdx = sse.events.length;
    const approved = await apiJson<{ task: McpTaskRecord }>(`api/tasks/${taskId}/approve`, {
      body: { note: "复核通过" },
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.data.task.status, "DONE");
    assert.equal(approved.data.task.verifyVerdict, "PASS");

    const sawBotsApprove = await sse.waitFor((e) => e.event === "bots_update", approveStartIdx, 1500);
    assert.ok(sawBotsApprove, "通过结算后 SSE 应推送 bots_update");

    const botsAfterApprove = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number; completed: number } }> }>(
      "api/bots",
      { method: "GET" },
    );
    const bot2 = botsAfterApprove.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
    assert.equal(bot2.creditScore, bot1.creditScore + 8, "独立/领队验收通过信用分应 +8");
    assert.equal(bot2.stats.approved, bot1.stats.approved + 1);
    assert.equal(bot2.stats.completed, bot1.stats.completed + 1);
    await delay(50);
    assert.ok(
      ingestApprovedSpy.mock.callCount() > beforeApproveSpy,
      "通过后应触发 ingestApprovedTaskMemory",
    );
  } finally {
    await sse.close();
  }
});

test("TC-FLOW-02 审批/打回非法输入与活跃态边界", async () => {
  const ghostId = "mcp-does-not-exist";
  assert.equal((await apiJson(`api/tasks/${ghostId}`, { method: "GET" })).status, 404);
  assert.equal((await apiJson(`api/tasks/${ghostId}/approve`, { body: {} })).status, 404);
  assert.equal(
    (await apiJson(`api/tasks/${ghostId}/reject`, { body: { feedback: "x" } })).status,
    404,
  );
  assert.equal((await apiJson(`api/tasks/${ghostId}/abort`, { body: {} })).status, 404);
  assert.equal((await apiJson(`api/tasks/${ghostId}/rerun`, { body: {} })).status, 404);
  assert.equal((await apiJson(`api/tasks/${ghostId}`, { method: "DELETE" })).status, 404);

  const running = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "挂起运行中任务" },
  });
  const runningId = running.data.task.taskId;
  assert.equal((await apiJson(`api/tasks/${runningId}/reject`, { body: {} })).status, 400);
  assert.equal(
    (await apiJson(`api/tasks/${runningId}/reject`, { body: { feedback: "   " } })).status,
    400,
  );
  const rejectRunning = await apiJson(`api/tasks/${runningId}/reject`, {
    body: { feedback: "运行中不允许打回" },
  });
  assert.equal(rejectRunning.status, 400, "RUNNING 状态任务应禁止打回重做");
});

test("TC-FLOW-03 审批/打回状态机越界校验（重复 approve/reject、对 RUNNING/FAILED approve）", async () => {
  // 1. 创建一个正常完成并进入 DONE 的任务
  const created = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "[COMPLETE] 状态机重复审批探针", requireReview: true },
  });
  const doneTaskId = created.data.task.taskId;
  await waitForTask(doneTaskId, (t) => t.status === "IN_REVIEW");
  await apiJson(`api/tasks/${doneTaskId}/approve`, { body: { note: "首次验收通过" } });

  const botsBefore = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number } }> }>(
    "api/bots",
    { method: "GET" },
  );
  const prdBefore = botsBefore.data.bots.find((b) => b.id === "bot-prd-reviewer")!;

  const issues: string[] = [];

  // 2. 对已 DONE 任务重复调用 approve
  const dupApprove = await apiJson(`api/tasks/${doneTaskId}/approve`, {
    body: { note: "重复验收" },
  });
  const botsAfterDup = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number } }> }>(
    "api/bots",
    { method: "GET" },
  );
  const prdAfterDup = botsAfterDup.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
  if (dupApprove.status < 400 || prdAfterDup.creditScore !== prdBefore.creditScore) {
    issues.push(
      `[DONE 重复 approve] HTTP=${dupApprove.status}, creditScore ${prdBefore.creditScore} -> ${prdAfterDup.creditScore}, approved ${prdBefore.stats.approved} -> ${prdAfterDup.stats.approved}`,
    );
  }

  // 3. 对已 DONE 任务调用 reject
  const rejectDone = await apiJson(`api/tasks/${doneTaskId}/reject`, {
    body: { feedback: "已完结任务越界打回" },
  });
  const botsAfterRejectDone = await apiJson<{ bots: Array<{ id: string; creditScore: number; stats: { approved: number; rejected: number } }> }>(
    "api/bots",
    { method: "GET" },
  );
  const prdAfterRejectDone = botsAfterRejectDone.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
  if (rejectDone.status < 400 || prdAfterRejectDone.creditScore !== prdAfterDup.creditScore) {
    issues.push(
      `[DONE 越界 reject] HTTP=${rejectDone.status}, creditScore ${prdAfterDup.creditScore} -> ${prdAfterRejectDone.creditScore}, rejected ${prdAfterDup.stats.rejected} -> ${prdAfterRejectDone.stats.rejected}`,
    );
  }

  // 4. 对 RUNNING 任务调用 approve
  const running = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "RUNNING 越界 approve 探针" },
  });
  const runningId = running.data.task.taskId;
  await waitForTask(runningId, (t) => t.status === "RUNNING");
  const approveRunning = await apiJson<{ task?: McpTaskRecord }>(`api/tasks/${runningId}/approve`, {
    body: { note: "越界通过运行中任务" },
  });
  if (approveRunning.status < 400 || approveRunning.data.task?.status === "DONE") {
    issues.push(
      `[RUNNING 越界 approve] HTTP=${approveRunning.status}, 返回状态=${approveRunning.data.task?.status}`,
    );
  }

  // 5. 对 FAILED 任务调用 approve
  const failed = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "[FAIL] FAILED 越界 approve 探针" },
  });
  const failedId = failed.data.task.taskId;
  await waitForTask(failedId, (t) => t.status === "FAILED");
  const approveFailed = await apiJson<{ task?: McpTaskRecord }>(`api/tasks/${failedId}/approve`, {
    body: { note: "越界通过失败任务" },
  });
  if (approveFailed.status < 400 || approveFailed.data.task?.status === "DONE") {
    issues.push(
      `[FAILED 越界 approve] HTTP=${approveFailed.status}, 返回状态=${approveFailed.data.task?.status}`,
    );
  }

  // 6. 对 ABORTED 任务调用 approve 与 reject（mock 的挂起 Promise 不响应 AbortSignal，通过持久化文件 + 独立子进程加载验证）
  const aborted = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "[FAIL] ABORTED 越界探针" },
  });
  const abortedId = aborted.data.task.taskId;
  await waitForTask(abortedId, (t) => t.status === "FAILED");
  const abortedPath = join(mcpTasksDir, `${abortedId}.json`);
  const abortedJson = JSON.parse(readFileSync(abortedPath, "utf8")) as McpTaskRecord;
  abortedJson.status = "ABORTED";
  abortedJson.currentStage = "aborted";
  const { writeFileSync } = await import("node:fs");
  writeFileSync(abortedPath, JSON.stringify(abortedJson, null, 2), "utf8");
  const abortedStdout = execFileSync(
    process.execPath,
    ["--experimental-test-module-mocks", thisFile],
    {
      env: {
        ...process.env,
        REGRESSION_M1_CHILD_ROOT: projectRoot,
        REGRESSION_M1_CHECK_ABORTED_ID: abortedId,
      },
      encoding: "utf8",
    },
  );
  const abortedLastLine = abortedStdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  const abortedCheck = JSON.parse(abortedLastLine ?? "{}") as {
    ok?: boolean;
    approveStatus?: number;
    rejectStatus?: number;
    status?: string;
  };
  if (
    !abortedCheck.ok ||
    abortedCheck.approveStatus !== 400 ||
    abortedCheck.rejectStatus !== 400 ||
    abortedCheck.status !== "ABORTED"
  ) {
    issues.push(
      `[ABORTED 越界校验] approve=${abortedCheck.approveStatus}, reject=${abortedCheck.rejectStatus}, status=${abortedCheck.status}`,
    );
  }

  assert.equal(issues.length, 0, `检测到状态机越界缺陷:\n- ${issues.join("\n- ")}`);
});

test("TC-FLOW-04 同一轮验收并发打回与通过只结算一次", async () => {
  const created = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "[COMPLETE] 并发验收", requireReview: true },
  });
  const id = created.data.task.taskId;
  await waitForTask(id, (t) => t.status === "IN_REVIEW");
  const { rejectBlackboardTask, approveBlackboardTask } = await import("../src/mcp/task-store.ts");
  const results = await Promise.allSettled([
    rejectBlackboardTask(id, "补充边界条件"),
    rejectBlackboardTask(id, "重复打回"),
    approveBlackboardTask(id),
  ]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "rejected"]);
  const rerun = await waitForTask(id, (t) => t.status === "IN_REVIEW");
  assert.equal(rerun.attempt, 1);
  assert.equal(workflowStarts.filter((w) => w.taskId === id).length, 2);
});

test("TC-FLOW-05 HTTP 层并发审批与打回仅结算一次", async () => {
  const created = await apiJson<SubmitTaskResult>("api/tasks", {
    body: { mode: "prd-review", requirement: "[COMPLETE] HTTP 并发验收", requireReview: true },
  });
  const id = created.data.task.taskId;
  await waitForTask(id, (t) => t.status === "IN_REVIEW");

  const botsBefore = await apiJson<{
    bots: Array<{
      id: string;
      creditScore: number;
      stats: { approved: number; rejected: number; completed: number };
    }>;
  }>("api/bots", { method: "GET" });
  const prdBefore = botsBefore.data.bots.find((b) => b.id === "bot-prd-reviewer")!;

  const results = await Promise.all([
    apiJson<{ task?: McpTaskRecord }>(`api/tasks/${id}/approve`, { body: { note: "并发通过#1" } }),
    apiJson<{ task?: McpTaskRecord }>(`api/tasks/${id}/approve`, { body: { note: "并发通过#2" } }),
    apiJson<{ task?: McpTaskRecord }>(`api/tasks/${id}/reject`, { body: { feedback: "并发打回" } }),
  ]);

  const statuses = results.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 400, 400], `应恰 1 次 200 与 2 次 400，实际 ${statuses.join(",")}`);

  const botsAfter = await apiJson<{
    bots: Array<{
      id: string;
      creditScore: number;
      stats: { approved: number; rejected: number; completed: number };
    }>;
  }>("api/bots", { method: "GET" });
  const prdAfter = botsAfter.data.bots.find((b) => b.id === "bot-prd-reviewer")!;
  const approvedWon = results[0].status === 200 || results[1].status === 200;
  if (approvedWon) {
    assert.equal(prdAfter.creditScore, prdBefore.creditScore + 8, "并发 approve 赢家应只加分 +8");
    assert.equal(prdAfter.stats.approved, prdBefore.stats.approved + 1);
    assert.equal(prdAfter.stats.rejected, prdBefore.stats.rejected);
  } else {
    assert.equal(prdAfter.creditScore, prdBefore.creditScore - 12, "并发 reject 赢家应只扣分 -12");
    assert.equal(prdAfter.stats.rejected, prdBefore.stats.rejected + 1);
    assert.equal(prdAfter.stats.approved, prdBefore.stats.approved);
  }
});

test("TC-TAG-01 历史确认卡无匹配自由标签清空且手动标签保留", async () => {
  const legacyTags = ["工作台", "任务卡片", "复制剪贴板"];
  const msgAutoId = "msg-legacy-tags-auto";
  const msgCustomId = "msg-legacy-tags-custom";

  appendLobbyMessage(primaryTopicId, {
    id: msgAutoId,
    role: "bot",
    ts: new Date().toISOString(),
    authorId: "lobby-admin",
    authorName: "大厅管理员",
    content: "历史确认卡（原样提交）",
    kind: "task_confirm",
    suggestedMode: "prd-review",
    proposedTags: legacyTags,
    taskDraft: {
      title: "历史确认卡标签自动清理",
      mode: "prd-review",
      maxMembers: 1,
      maxRounds: 2,
      requiredTags: legacyTags,
      requirement: "验证历史确认卡原样提交清理无匹配自由标签",
      acceptanceCriteria: [],
      filteredNoiseCount: 0,
      summaryNote: "摘要",
    },
  });

  const autoRes = await apiJson<SubmitTaskResult>("api/tasks", {
    body: {
      mode: "prd-review",
      requirement: "历史确认卡原样提交",
      requiredTags: legacyTags,
      sourceLobby: { topicId: primaryTopicId, messageId: msgAutoId },
    },
  });
  assert.equal(autoRes.status, 201);
  assert.deepEqual(autoRes.data.task.requiredTags, [], "原样提交的无匹配历史自由标签应被清空");

  appendLobbyMessage(primaryTopicId, {
    id: msgCustomId,
    role: "bot",
    ts: new Date().toISOString(),
    authorId: "lobby-admin",
    authorName: "大厅管理员",
    content: "历史确认卡（手动指定标签）",
    kind: "task_confirm",
    suggestedMode: "prd-review",
    proposedTags: legacyTags,
    taskDraft: {
      title: "历史确认卡手动覆盖标签",
      mode: "prd-review",
      maxMembers: 1,
      maxRounds: 2,
      requiredTags: legacyTags,
      requirement: "验证手动修改的标签不被覆盖清空",
      acceptanceCriteria: [],
      filteredNoiseCount: 0,
      summaryNote: "摘要",
    },
  });

  const customRes = await apiJson<SubmitTaskResult>("api/tasks", {
    body: {
      mode: "prd-review",
      requirement: "历史确认卡手动指定自定义标签",
      requiredTags: ["custom-tag"],
      sourceLobby: { topicId: primaryTopicId, messageId: msgCustomId },
    },
  });
  assert.equal(customRes.status, 201);
  assert.deepEqual(customRes.data.task.requiredTags, ["custom-tag"], "手动指定的自定义标签应完整保留");
});

test("TC-FLOW-06 收尾写盘期间保持运行态，发布后可立即审批或重跑", { timeout: 10000 }, async (t) => {
  const { default: fs } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const { getBlackboardTask, approveBlackboardTask, rerunBlackboardTask } = await import("../src/mcp/task-store.ts");
  const write = fs.writeFile;
  const observed: string[] = [];
  const wrapped: typeof write = async (path, data, options) => {
    if (typeof path === "string" && path.startsWith(mcpTasksDir) && typeof data === "string") {
      const snapshot = JSON.parse(data) as McpTaskRecord;
      if (snapshot.requirement?.includes("收尾时序") && ["IN_REVIEW", "FAILED"].includes(snapshot.status)) {
        // 精确观察写盘未完成的窗口，避免靠随机睡眠碰撞。
        observed.push(getBlackboardTask(snapshot.taskId)?.status ?? "missing");
      }
    }
    return write(path, data, options);
  };
  const spy = t.mock.method(fs, "writeFile", wrapped);
  syncBuiltinESMExports();
  try {
    for (const marker of ["[COMPLETE]", "[FAIL]"]) {
      const created = await apiJson<SubmitTaskResult>("api/tasks", {
        body: { mode: "prd-review", requirement: marker + " 收尾时序", requireReview: true },
      });
      const id = created.data.task.taskId;
      const success = marker === "[COMPLETE]";
      await waitForTask(id, (task) => task.status === (success ? "IN_REVIEW" : "FAILED"));
      if (success) {
        assert.equal((await approveBlackboardTask(id))?.status, "DONE");
      } else {
        assert.equal((await rerunBlackboardTask(id))?.status, "RUNNING");
        await waitForTask(id, (task) => task.status === "FAILED" && task.attempt === 1);
      }
    }
    assert.deepEqual(observed, ["RUNNING", "RUNNING", "RUNNING"]);
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
});

test("TC-SSE-01 大厅写操作 SSE lobby_update 实时同步校验", async () => {
  const sse = new SseCollector(baseUrl + "api/events");
  const missing: string[] = [];
  try {
    await sse.ready;

    // 1. 新建讨论
    let idx = sse.events.length;
    const createdTopic = await apiJson<{ topic: LobbyTopic }>("api/lobby/topics", {
      body: { title: "SSE 同步验证话题" },
    });
    assert.equal(createdTopic.status, 201);
    const topicId = createdTopic.data.topic.id;
    const onCreate = await sse.waitFor(
      (e) =>
        e.event === "lobby_update" &&
        Boolean((e.data as { topics?: LobbyTopic[] }).topics?.some((t) => t.id === topicId)),
      idx,
      1500,
    );
    if (!onCreate) missing.push("POST /api/lobby/topics 未推送 lobby_update");

    // 准备一条待确认消息用于转任务与忽略检测
    const msgLink = "msg-sse-link";
    const msgDismiss = "msg-sse-dismiss";
    appendLobbyMessage(topicId, {
      id: msgLink,
      role: "bot",
      ts: new Date().toISOString(),
      authorId: "lobby-admin",
      authorName: "大厅管理员",
      content: "待转任务消息",
      kind: "task_confirm",
    });
    appendLobbyMessage(topicId, {
      id: msgDismiss,
      role: "bot",
      ts: new Date().toISOString(),
      authorId: "lobby-admin",
      authorName: "大厅管理员",
      content: "待忽略消息",
      kind: "task_confirm",
    });

    // 2. sourceLobby 建单关联
    idx = sse.events.length;
    const linked = await apiJson<SubmitTaskResult>("api/tasks", {
      body: {
        mode: "prd-review",
        requirement: "SSE 关联同步探针",
        sourceLobby: { topicId, messageId: msgLink },
      },
    });
    assert.equal(linked.status, 201);
    const onLink = await sse.waitFor(
      (e) =>
        e.event === "lobby_update" &&
        Boolean(
          (e.data as { topics?: LobbyTopic[] }).topics
            ?.find((t) => t.id === topicId)
            ?.messages.find((m) => m.id === msgLink)?.linkedTaskId,
        ),
      idx,
      1500,
    );
    if (!onLink) missing.push("POST /api/tasks(sourceLobby) 未推送 lobby_update");

    // 3. 忽略草稿
    idx = sse.events.length;
    const dismissed = await apiJson(`api/lobby/messages/${topicId}/${msgDismiss}/dismiss`, {
      body: {},
    });
    assert.equal(dismissed.status, 200);
    const onDismiss = await sse.waitFor(
      (e) =>
        e.event === "lobby_update" &&
        Boolean(
          (e.data as { topics?: LobbyTopic[] }).topics
            ?.find((t) => t.id === topicId)
            ?.messages.find((m) => m.id === msgDismiss)?.draftDismissed,
        ),
      idx,
      1500,
    );
    if (!onDismiss) missing.push("POST /api/lobby/messages/:topicId/:messageId/dismiss 未推送 lobby_update");

    // 4. 删除讨论
    idx = sse.events.length;
    const deleted = await apiJson(`api/lobby/topics/${topicId}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    const onDelete = await sse.waitFor(
      (e) =>
        e.event === "lobby_update" &&
        !(e.data as { topics?: LobbyTopic[] }).topics?.some((t) => t.id === topicId),
      idx,
      1500,
    );
    if (!onDelete) missing.push("DELETE /api/lobby/topics/:id 未推送 lobby_update");
  } finally {
    await sse.close();
  }

  assert.equal(missing.length, 0, `检测到 SSE lobby_update 缺失:\n- ${missing.join("\n- ")}`);
});
