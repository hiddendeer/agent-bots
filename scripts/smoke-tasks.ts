import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { SubmitTaskResult } from "../src/mcp/task-store.ts";
import type { LobbyTopic } from "../src/lobby/lobby-store.ts";

const projectRoot = mkdtempSync(join(tmpdir(), "pi-task-test-"));
const mcpTasksDir = join(projectRoot, "tasks");
const starts: string[] = [];
// 保留真实 HTTP、存储与调度，只隔离运行目录和外部 Agent。
const config = { projectRoot, mcpTasksDir, artifactsRoot: join(projectRoot, "artifacts") };
mock.module("../src/config/env.ts", { namedExports: { loadConfig: () => config } });
let modelText = JSON.stringify({ mode: "prd-review", requirement: "评审任务卡片", requiredTags: ["工作台"] });
mock.module("../src/engine/llm-resilience.ts", {
  namedExports: {
    ...await import("../src/engine/llm-resilience.ts"),
    callResilientLlm: async () => ({ text: modelText }),
  },
});
const ingest = mock.fn(async () => { throw new Error("memory offline"); });
mock.module("../src/memory/index.ts", {
  namedExports: { ...await import("../src/memory/index.ts"), ingestDistilledTaskMemory: ingest },
});
mock.module("../src/graph/workflow.ts", {
  namedExports: {
    createBlackboardWorkflow: () => ({
      stream({ taskId }: { taskId: string }) {
        starts.push(taskId);
        return new Promise(() => {});
      },
    }),
  },
});

try {
  const { startMcpServer } = await import("../src/mcp/server.ts");
  const { listLobbyTopics, appendLobbyMessage } = await import("../src/lobby/lobby-store.ts");
  const [topic] = listLobbyTopics();
  const sourceLobby = { topicId: topic.id, messageId: topic.messages[0].id };
  const server = await startMcpServer({ host: "127.0.0.1", port: 0 });
  async function post(body: object, key?: string, path = "api/tasks") {
    const response = await fetch(server.workbenchUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
      body: JSON.stringify({ requirement: "测试建单", ...body }),
    });
    const data = await response.json() as SubmitTaskResult & { topics?: LobbyTopic[] };
    return { ...data, status: response.status };
  }
  try {
    const first = await post({ sourceLobby, idempotencyKey: " first " }, "header");
    assert.equal(first.status, 201);
    assert.equal(first.deduplicated, false);
    assert.equal(first.task.idempotencyKey, "first");
    assert.equal(first.topic?.messages[0].linkedTaskId, first.task.taskId);
    assert.equal(first.topics?.[0].messages[0].linkedTaskId, first.task.taskId);
    const retry = await post({ sourceLobby });
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.task.taskId, first.task.taskId);

    const pair = await Promise.all([post({}, "header"), post({ idempotencyKey: "header" })]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);
    assert.equal(pair[0].task.taskId, pair[1].task.taskId);
    assert.notEqual(pair[0].task.taskId, first.task.taskId);
    assert.equal((await post({}, "header")).deduplicated, true);

    appendLobbyMessage(topic.id, {
      ...topic.messages[0], id: "second", role: "bot", linkedTaskId: undefined,
      suggestedMode: "prd-review", proposedTags: ["工作台"],
      taskDraft: {
        title: "测试", mode: "rd-pipeline", maxMembers: 1, maxRounds: 1, requiredTags: ["工作台", "任务卡片"],
        requirement: "测试", acceptanceCriteria: [], filteredNoiseCount: 0, summaryNote: "",
      },
    });
    const second = { mode: "rd-pipeline", requiredTags: ["工作台", "任务卡片"], sourceLobby: { topicId: topic.id, messageId: "second" } };
    const lobbyFile = join(projectRoot, ".runtime", "lobby.json");
    renameSync(lobbyFile, lobbyFile + ".bak");
    mkdirSync(lobbyFile);
    assert.ok((await post(second)).status >= 400);
    assert.equal(topic.messages[1].linkedTaskId, undefined);
    assert.equal(readdirSync(mcpTasksDir).length, 2);
    rmdirSync(lobbyFile);
    renameSync(lobbyFile + ".bak", lobbyFile);
    const race = await Promise.all([post(second), post(second)]);
    assert.deepEqual(race.map((r) => r.deduplicated).sort(), [false, true]);
    assert.equal(race[0].task.taskId, race[1].task.taskId);
    assert.deepEqual(race[0].task.requiredTags, [], "历史确认卡的自由标签不得阻断角色派单");
    assert.equal(ingest.mock.callCount(), 1);
    for (const invalid of [null, {}, { ...sourceLobby, topicId: "missing" }, { ...sourceLobby, messageId: "missing" }]) {
      assert.equal((await post({ sourceLobby: invalid, idempotencyKey: "first" })).status, 404);
    }
    appendLobbyMessage(topic.id, {
      ...topic.messages[1], id: "edited", linkedTaskId: undefined,
    });
    const a = await post({
      sourceLobby: { topicId: topic.id, messageId: "edited" }, requiredTags: ["指定能力"],
    });
    assert.deepEqual(a.task.requiredTags, ["指定能力"]);
    const b = await post({ idempotencyKey: "  " });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.task.taskId, b.task.taskId);
    const legacy = await post({ taskId: a.task.taskId }, undefined,
      "api/lobby/messages/" + topic.id + "/second/link-task");
    assert.equal(legacy.topic?.messages[1].linkedTaskId, a.task.taskId);

    const expected = [first, pair[0], race[0], a, b].map((r) => r.task.taskId).sort();
    for (let i = 0; i < 100 && starts.length < expected.length; i++) await delay(10);
    assert.deepEqual(starts.sort(), expected);
    assert.equal(readdirSync(mcpTasksDir).length, expected.length);
    const persisted = JSON.parse(readFileSync(join(mcpTasksDir, first.task.taskId + ".json"), "utf8"));
    assert.equal(persisted.idempotencyKey, "first");
    const { distillTopicToTask } = await import("../src/lobby/task-distiller.ts");
    const { routerNode } = await import("../src/bots/router.node.ts");
    const anchor = { topicId: topic.id, anchorMessageId: "second" };
    const draft = await distillTopicToTask(anchor);
    assert.equal(draft.requirement, "评审任务卡片");
    assert.deepEqual(draft.requiredTags, []);
    const { START, END, StateGraph } = await import("@langchain/langgraph");
    const { BlackboardState } = await import("../src/blackboard/state.ts");
    const router = new StateGraph(BlackboardState)
      .addNode("router", routerNode)
      .addEdge(START, "router")
      .addEdge("router", END)
      .compile();
    const routed = await router.invoke({
      taskId: "tag-check", taskType: draft.mode, requiredTags: draft.requiredTags,
      requirement: draft.requirement, workspaceDir: projectRoot,
    });
    assert.equal(routed.assignedBotId, "bot-prd-reviewer");
    modelText = "invalid-json";
    assert.deepEqual((await distillTopicToTask(anchor)).requiredTags, []);
    console.log("PASS atomic lobby tasks, concurrent retries, validation, legacy link and execution counts");
  } finally {
    await server.close();
  }
} finally {
  rmSync(projectRoot, { recursive: true, force: true });
}
