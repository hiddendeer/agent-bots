import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "node:test";
import type { McpTaskRecord } from "../src/mcp/task-store.ts";

const root = mkdtempSync(join(tmpdir(), "guse-projects-"));
const mcpTasksDir = join(root, ".runtime", "mcp-tasks");
const config = { projectRoot: root, mcpTasksDir, artifactsRoot: join(root, "artifacts") };
mock.module("../src/config/env.ts", { namedExports: { loadConfig: () => config } });
const prompts: string[] = [];
const jobs = new Map<string, (error?: string | Error) => void>();
const { getExecutionContext } = await import("../src/engine/task-context.ts");
mock.module("../src/graph/workflow.ts", { namedExports: {
  createBlackboardWorkflow: () => ({
    async *stream({ taskId, requirement }: { taskId: string; requirement: string }) {
      const ctx = getExecutionContext();
      prompts.push(requirement);
      await new Promise<void>((done, fail) => {
        jobs.set(taskId, error => {
          if (error === "ask") {
            ctx?.onQuestion?.("build", "需要哪些数据？");
            done();
          } else if (error instanceof Error) {
            ctx?.onMatch?.({ ts: new Date().toISOString(), stage: "router", chosenBotId: "bot-coder",
              requiredTags: [], reason: "test", candidates: [] });
            fail(error);
          } else if (error) fail(Error(error));
          else done();
        });
      });
    },
  }),
} });
let fact = "ORCHID7459 unique project rule";
mock.module("../src/engine/llm-resilience.ts", { namedExports: {
  ...await import("../src/engine/llm-resilience.ts"),
  callResilientLlm: async () => ({ text: JSON.stringify({ facts: [{ scope: "team", content: fact }] }) }),
} });

try {
  const store = await import("../src/blackboard/project-store.ts");
  const tasks = await import("../src/mcp/task-store.ts");
  const memory = await import("../src/memory/index.ts");
  const bots = await import("../src/blackboard/bot-store.ts");
  const { runWithExecutionContext } = await import("../src/engine/task-context.ts");
  mkdirSync(mcpTasksDir, { recursive: true });
  const a = join(root, "A");
  const b = join(root, "B");
  mkdirSync(a);
  mkdirSync(b);
  for (const [taskId, workspaceDir] of [["legacy", a], ["unbound", root]]) {
    writeFileSync(join(mcpTasksDir, taskId + ".json"), JSON.stringify({
      taskId, workspaceDir, status: "DONE", title: taskId, auditLog: [],
    }));
  }
  const projectsFile = join(root, ".runtime", "projects.json");
  const oldProject = {
    id: "previous", name: "Previous", cwd: a, owner: "manager", lead: "bot-reviewer", branch: "main",
    members: [{ botId: "bot-coder", duty: "review" }, { botId: "bot-reviewer", permission: "read-only" }],
  };
  const previous = JSON.stringify([oldProject, { id: "missing", name: "Missing" },
    { id: "relative", cwd: "." }, { id: "offline", cwd: join(root, "offline") },
    { id: "modern", rootPath: b, cwd: a, git: { isGitRepo: false }, members: [{ botId: "bot-coder", permission: "read-write" }] }]);
  writeFileSync(projectsFile, previous);
  const [old, missing, relative, offline, modern] = store.listProjects(true);
  assert.equal(old.id, "previous");
  assert.equal(old.rootPath, a);
  assert.equal(old.git.branch, "main");
  assert.equal(old.members[0].roleInProject, "review");
  assert.equal(old.members[0].permission, "read-only");
  assert.equal(store.requireProject(old.id).ownerName, "manager");
  assert.equal(store.projectForPath(a)?.id, old.id);
  assert.equal(store.projectForPath(root), undefined);
  assert.equal(store.projectForPath(process.cwd()), undefined);
  assert.equal(modern.rootPath, b);
  assert.equal(modern.members[0].permission, "read-write");
  for (const invalid of [missing, relative, offline]) {
    assert(invalid.directoryUnavailable);
    assert.throws(() => store.requireProject(invalid.id), /路径|目录/);
  }
  assert.equal(bots.scoreAndSelectBot({ project: old, role: "coder" }).chosen, null);
  assert.equal((await store.addProject(a)).id, old.id);
  assert.equal(readFileSync(projectsFile, "utf8"), previous);
  store.changeProject(modern.id, { name: "updated" });
  assert.deepEqual(JSON.parse(readFileSync(projectsFile, "utf8"))[0], oldProject);
  writeFileSync(projectsFile, "[]");
  console.log("PASS legacy and mixed project reads, safe permissions, offline paths and no migration");
  const [A, B, duplicate] = await Promise.all([store.addProject(a), store.addProject(b), store.addProject(a + "/.")]);
  assert.equal(A.id, duplicate.id);
  assert.equal(store.listProjects().length, 2);
  assert.equal(A.git.isGitRepo, false);
  assert.equal(tasks.getBlackboardTask("legacy")?.projectId, A.id);
  assert.equal(tasks.getBlackboardTask("unbound")?.projectId, undefined);
  await assert.rejects(store.addProject("relative"));
  await assert.rejects(store.addProject(join(a, "missing")));
  for (const invalid of ["", " ", ".", "..", "../escape", "x\\y", "D:root", "ab?", "bad\0name", "a.", "b ", "NUL", "Con.txt", "com¹", "LPT9.log", "A"]) {
    await assert.rejects(store.createProject(root, invalid), /名称|已存在|关联/);
  }
  await assert.rejects(store.createProject(join(root, "absent"), "child"), /目录/);
  await assert.rejects(store.createProject("relative", "child"), /绝对/);
  const raced = await Promise.allSettled([store.createProject(root, "中文 新项目"), store.createProject(root, "中文 新项目")]);
  assert.equal(raced.filter(r => r.status === "fulfilled").length, 1);
  const created = store.projectForPath(join(root, "中文 新项目"))!;
  assert(created.members.length && existsSync(created.rootPath));
  writeFileSync(join(created.rootPath, "keep.txt"), "intact");
  await assert.rejects(store.createProject(root, "中文 新项目"), /已存在|关联/);
  assert.equal(readFileSync(join(created.rootPath, "keep.txt"), "utf8"), "intact");
  store.changeProject(created.id, null);
  console.log("PASS single-folder validation, exclusive creation and initialization");
  const submit = (id: string, mode: McpTaskRecord["mode"] = "code-and-verify") =>
    tasks.submitTaskOnce({ mode, projectId: id, cwd: root, requirement: "isolation" }).task;
  assert.throws(() => submit("invalid"), /项目不存在/);
  assert.equal(store.listProjects(true).find(p => p.id === A.id)?.isEmpty, true);
  writeFileSync(join(a, "sample.txt"), "existing");
  assert.equal(store.listProjects(true).find(p => p.id === A.id)?.isEmpty, false);
  const lead = "bot-qa-designer";
  const preferred = store.changeProject(A.id, {
    leadBotId: lead, members: A.members.map(m => ({ ...m, reserve: m.botId === "bot-coder",
      roleInProject: m.botId === lead ? " 验收标准 " : "" })),
  })!;
  assert.equal(store.requireProject(A.id).members.find(m => m.botId === lead)?.roleInProject, "验收标准");
  assert.throws(() => store.changeProject(A.id, { leadBotId: "outsider" }), /常驻/);
  assert.throws(() => store.changeProject(A.id, { leadBotId: "bot-coder" }), /常驻/);
  assert.equal(bots.scoreAndSelectBot({ project: preferred, taskType: "team-collab" }).chosen?.id, lead);
  assert.equal(bots.scoreAndSelectBot({ project: preferred, taskType: "team-collab", implementation: true }).chosen?.id, "bot-coder");
  await runWithExecutionContext({ taskId: "named", project: preferred, targetBotId: "bot-reviewer" }, async () => {
    assert.equal(bots.scoreAndSelectBot({ taskType: "team-collab" }).chosen?.id, "bot-reviewer");
  });
  assert.equal(store.requireProject(B.id).leadBotId, undefined);
  assert.equal(store.changeProject(A.id, { members: A.members.filter(m => m.botId !== lead) })?.leadBotId, undefined);
  console.log("PASS project duty, preferred lead, reserve, explicit target and capability checks");
  const restricted = store.changeProject(A.id, {
    members: A.members.map(m => ({ ...m, permission: "read-only" })),
  })!;
  assert.throws(() => submit(A.id), /项目团队/);
  const build = (targetBotId?: string) => tasks.submitTaskOnce({
    projectId: A.id, mode: "team-collab", requirement: "写一个爬虫脚本", targetBotId,
  });
  assert.throws(() => build(), /可写同事/);
  assert.equal(bots.scoreAndSelectBot({ project: restricted, taskType: "team-collab", implementation: true }).chosen, null);
  await runWithExecutionContext({ taskId: "scope", project: restricted }, async () => {
    assert.equal(bots.scoreAndSelectBot({ role: "coder" }).chosen, null);
    assert(bots.scoreAndSelectBot({ role: "reviewer" }).chosen);
  });
  store.changeProject(A.id, { members: A.members });
  assert.throws(() => build("bot-prd-reviewer"), /权限不足/);
  assert.equal(bots.scoreAndSelectBot({ project: A, implementation: true, taskType: "team-collab" }).chosen?.id, "bot-coder");
  const coder = bots.getBotById("bot-coder")!;
  bots.patchBot(coder.id, { tools: ["bash", "read"] });
  assert.throws(() => build(), /可写同事/);
  assert.throws(() => submit(A.id), /可写研发/);
  bots.patchBot(coder.id, { tools: coder.tools });
  const acp = { type: "acp-stdio" as const, preset: "codex-acp", command: "codex-acp" };
  for (const [role, mode] of [["reviewer", "review"], ["verifier", "code-and-verify"]] as const) {
    const id = "bot-" + role;
    const members = A.members.map(m => m.botId === id
      ? { ...m, permission: "read-only" as const, acpOverride: acp } : m);
    store.changeProject(A.id, { members });
    assert.throws(() => submit(A.id, mode), /只读.*Pi SDK/);
    assert.equal(jobs.size, 0);
    assert.equal(bots.listBots().find(b => b.id === id)?.creditScore, 100);
  }
  bots.patchBot("bot-reviewer", { backend: acp });
  store.changeProject(A.id, { members: A.members });
  assert.throws(() => submit(A.id, "review"), /只读.*Pi SDK/);
  const pi = { type: "pi-sdk" as const };
  store.changeProject(A.id, { members: A.members.map(m => m.botId === "bot-reviewer"
    ? { ...m, acpOverride: pi } : m) });
  const allowed = submit(A.id, "review");
  await until(() => jobs.has(allowed.taskId));
  jobs.get(allowed.taskId)!();
  await until(() => tasks.getBlackboardTask(allowed.taskId)?.status === "IN_REVIEW");
  bots.patchBot("bot-reviewer", { backend: pi });
  console.log("PASS read-only ACP preflight, global engine and project override");
  store.changeProject(A.id, { members: A.members, name: "alpha", ownerName: "owner", rootPath: b });
  assert.equal(store.requireProject(A.id).rootPath, a);
  assert.match(readFileSync(join(root, ".runtime", "projects.json"), "utf8"), /alpha/);
  console.log("PASS concurrent import, paths, legacy tasks, team permissions");

  const get = (task: McpTaskRecord) => tasks.getBlackboardTask(task.taskId)!;
  async function until(test: () => boolean) {
    for (let n = 0; n < 500; n++) {
      if (test()) return;
      await delay(10);
    }
    throw Error("timed out waiting for scheduler");
  }
  const question = build().task;
  async function answerPrompt(answer?: string) {
    await until(() => jobs.has(question.taskId));
    const complete = jobs.get(question.taskId)!;
    jobs.delete(question.taskId);
    complete(answer);
    await until(() => get(question).status === "IN_REVIEW");
  }
  await answerPrompt("ask");
  assert.equal(get(question).currentStage, "needs_arbitration");
  await assert.rejects(tasks.approveBlackboardTask(question.taskId), /等待决定/);
  await assert.rejects(tasks.rejectBlackboardTask(question.taskId, "重做"), /等待决定/);
  await tasks.resolveArbitration(question.taskId, "clarify", { feedback: "不写爬虫，写雪花算法", targetBotId: "" });
  await answerPrompt("ask");
  await tasks.resolveArbitration(question.taskId, "clarify", { feedback: "你随便写一个", targetBotId: "" });
  await answerPrompt();
  assert.equal(prompts.at(-1), "写雪花算法\n你随便写一个");
  assert.equal(get(question).effectiveRequirement, prompts.at(-1));
  assert.equal(get(question).revisionHistory?.length, 2);
  assert.equal(get(question).requirement, "写一个爬虫脚本");
  assert.equal(get(question).questions?.build, 2);
  assert.equal(bots.getBotById("bot-coder")?.creditScore, 100);
  assert.equal(get(question).currentStage, "in_review");
  console.log("PASS clarification history, changed goal, arbitration guards and broadcast");

  const first = submit(A.id);
  const second = tasks.submitTaskOnce({ mode: "code-and-verify", cwd: a, requirement: "second" }).task;
  const third = submit(A.id);
  const read = submit(A.id, "review");
  const cross = submit(B.id);
  assert.equal(first.workspaceDir, a);
  assert.equal(second.projectId, A.id);
  assert.equal(second.status, "QUEUED");
  assert.equal(second.queueReason, "等待同项目前序写任务完成");
  await until(() => [first, read, cross].every(t => jobs.has(t.taskId)));
  assert(!jobs.has(second.taskId));
  jobs.get(first.taskId)!();
  await until(() => jobs.has(second.taskId));
  assert.equal(get(first).status, "IN_REVIEW");
  assert.equal(get(second).queueReason, undefined);
  assert(!jobs.has(third.taskId));
  jobs.get(second.taskId)!("test failure");
  await until(() => jobs.has(third.taskId));
  assert.equal(get(second).status, "FAILED");
  const skipped = submit(A.id);
  await tasks.abortBlackboardTask(skipped.taskId);
  const fourth = submit(A.id);
  jobs.get(third.taskId)!("HTTP 503");
  await until(() => jobs.has(fourth.taskId));
  assert.equal(get(third).status, "PAUSED_INFRA");
  assert(!jobs.has(skipped.taskId));
  const fifth = submit(A.id);
  await tasks.abortBlackboardTask(fourth.taskId);
  assert.equal(get(fifth).status, "QUEUED");
  jobs.get(fourth.taskId)!();
  await until(() => jobs.has(fifth.taskId));
  assert.equal(get(fourth).status, "ABORTED");
  for (const t of [read, cross, fifth]) jobs.get(t.taskId)!();
  await until(() => [read, cross, fifth].every(t => get(t).status === "IN_REVIEW"));
  console.log("PASS FIFO writes, concurrent reads and other projects, failed/paused/aborted release");

  for (const error of [new bots.EnginePermissionError("只读冲突"), new Error("测试真实违约")]) {
    const t = submit(A.id);
    await until(() => jobs.has(t.taskId));
    jobs.get(t.taskId)!(error);
    await until(() => get(t).status === "FAILED");
    const conflict = error instanceof bots.EnginePermissionError;
    assert.equal(get(t).contract?.status, conflict ? "VOIDED" : "BREACHED");
    assert.equal(get(t).contract?.settlements.length, conflict ? 0 : 1);
    assert.equal(bots.listBots().find(b => b.id === "bot-coder")?.creditScore, conflict ? 100 : 82);
  }
  console.log("PASS runtime engine conflict exempt, business failure penalized");

  for (const feedback of ["你是需要我提供资料是吗", "你随便写一个", "请先补充需求文档"]) {
    assert.equal((await memory.ingestRejectedTaskLesson({ ...first, assignedBotId: "bot-coder" }, feedback)).skipped, true);
  }
  const result = await memory.ingestApprovedTaskMemory({ ...first, workSummary: fact });
  const privateRecord = result.actions[0].record!;
  assert.equal(privateRecord.namespace, "project:" + A.id);
  assert.equal(privateRecord.projectId, A.id);
  fact = "CANARY9933 distinct draft";
  const distilled = await memory.ingestDistilledTaskMemory({
    title: "not-a-namespace", requirement: fact, acceptanceCriteria: [], summaryNote: fact,
  }, "lobby", B.id);
  assert.equal(distilled.actions[0].record?.namespace, "project:" + B.id);
  const botId = "bot-coder";
  const base = { kind: "static", source: "manual" } as const;
  await memory.addMemoryRecord({ ...base, scope: "team", content: "TEAM9731 rule", extendsId: privateRecord.id });
  await memory.addMemoryRecord({ ...base, scope: "bot", content: "BOT5837 rule", botId });
  await memory.addMemoryRecord({ ...base, scope: "project", content: "ORCHID7459 archived", projectLabel: "legacy" });
  const query = "ORCHID7459 TEAM9731 rule";
  const context = await memory.buildMemoryContextBlock({ query, projectId: B.id, botId });
  assert.doesNotMatch(context.text, /ORCHID7459/);
  assert.match(context.text, /TEAM9731/);
  assert.match(context.text, /BOT5837/);
  assert.doesNotMatch(JSON.stringify(await memory.searchMemories(query, {projectId:B.id, botId})), /ORCHID7459/);
  assert.match((await memory.buildMemoryContextBlock({query, projectId:A.id, botId})).text, /ORCHID7459/);
  store.changeProject(A.id, null);
  assert(existsSync(a));
  assert.equal(get(first).projectId, A.id);
  await assert.rejects(tasks.rerunBlackboardTask(first.taskId), /解除关联/);
  console.log("PASS approval and lobby namespaces, context, legacy/related isolation, unlink history");
} finally {
  rmSync(root, { recursive: true, force: true });
}
