import { expect, test } from "bun:test";
import { resolveBotOfficeStatus, summarizeWorkspacePulse } from "../ui/squads";
import type { Bot, Task } from "../ui/data";

const bots = [{ id: "coder", enabled: true }] as Bot[];
const work = { taskId: "run", projectId: "a", assignedBotId: "coder", updatedAt: "1", status: "RUNNING" } as Task;
const ask = { ...work, taskId: "ask", status: "IN_REVIEW", assignedBotId: "" } as Task;

test("unclaimed decisions survive a concurrent worker, scoped by project", () => {
  const tasks = [work, ask];
  expect(summarizeWorkspacePulse(tasks, bots, 1, "a")).toBe("1 项等你决策 · 1 位工作中");
  expect(summarizeWorkspacePulse(tasks, bots, 1)).toBe("1 项等你决策 · 1 位工作中");
  expect(summarizeWorkspacePulse([work, { ...ask, targetBotId: "coder" }], bots, 1)).toBe("1 项等你决策 · 1 位工作中");
  expect(summarizeWorkspacePulse(tasks, bots, 0, "b")).toBe("1 位工作中");
});
test("assigned decisions count people once without counting their tasks twice", () => {
  const review = { ...ask, assignedBotId: "coder" };
  expect(summarizeWorkspacePulse([review, work], bots, 1)).toBe("1 位等你决策");
  expect(summarizeWorkspacePulse([review, { ...review, taskId: "second" }], bots, 2)).toBe("1 位等你决策");
  expect(summarizeWorkspacePulse([review, ask], bots, 2)).toBe("1 位等你决策 · 1 项等你决策");
});
test("office scopes handoffs and hides private cross-project task details", () => {
  const foreign = { ...work, title: "Alpha only" };
  const other = resolveBotOfficeStatus(bots[0], [foreign], "b");
  expect(other.task).toBeUndefined();
  expect(other.taskText).toBe("正在其他项目忙碌");
  const decision = { ...foreign, status: "IN_REVIEW" } as Task;
  expect(resolveBotOfficeStatus(bots[0], [decision], "b").isDecision).toBe(false);
  const local = { ...work, taskId: "mine", projectId: "b" };
  expect(resolveBotOfficeStatus(bots[0], [decision, local], "b").task).toBe(local);
});
