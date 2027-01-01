import { expect, test } from "bun:test";
import { summarizeWorkspacePulse } from "../ui/squads";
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
