import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { TaskType } from "./blackboard/state.ts";
import { loadConfig } from "./config/env.ts";
import { createBlackboardWorkflow } from "./graph/workflow.ts";

interface CliArgs {
  mode: TaskType;
  cwd: string;
  task: string;
  file?: string;
}

const VALID_MODES = new Set<string>([
  "prd-review",
  "rd-pipeline",
  "review",
  "code-and-verify",
  "team-collab",
]);

const DEFAULT_DEMO_PRD = `# 移动储能站设备告警推送改造（v1.0）

## 1. 背景与目标
为降低移动储能柜现场亏电风险，本期补充低电量告警阈值配置、地图离线状态提示，并下线不再维护的旧版短信模板配置菜单。

## 2. 功能范围
1. **告警规则（新增）**：支持在告警规则页新增“SOC 低于 15%”阈值规则（可配置 5%–30%），触发后推送告警列表与站内通知。
   - 待确认：告警解除滞回值（如恢复到 20% 还是 18% 解除）暂标黄待产品拍板。
2. **地图概览（改造）**：地图概览页项目卡片新增离线设备红点标识与离线数量统计；悬浮卡片展示最新上报时间。
3. **系统管理（移除）**：下线左侧菜单中的“旧版短信模板管理”入口。
4. **权限控制（沿用）**：项目级数据隔离权限保持现网逻辑不变。
`;

function parseArgs(argv: string[]): CliArgs {
  let mode: TaskType = "rd-pipeline";
  let cwd = process.cwd();
  let task = "";
  let file: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      const val = argv[i + 1];
      if (!VALID_MODES.has(val)) {
        throw new Error(
          `Invalid --mode "${val}". Expected one of: ${[...VALID_MODES].join(", ")}`,
        );
      }
      mode = val as TaskType;
      i += 1;
    } else if (arg === "--cwd" && argv[i + 1]) {
      cwd = resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--task" && argv[i + 1]) {
      task = argv[i + 1];
      i += 1;
    } else if (arg === "--file" && argv[i + 1]) {
      file = resolve(argv[i + 1]);
      i += 1;
    }
  }

  return { mode, cwd, task, file };
}

async function resolveRequirement(args: CliArgs): Promise<string> {
  if (args.file) {
    return readFile(args.file, "utf8");
  }
  if (args.task) {
    return args.task;
  }
  switch (args.mode) {
    case "prd-review":
    case "rd-pipeline":
    case "team-collab":
      return DEFAULT_DEMO_PRD;
    case "review":
      return "请只读查看当前项目 package.json 和 src/graph/workflow.ts，用3句话概括这个骨架的架构，不要修改任何文件。";
    case "code-and-verify":
      return "请在当前工作区创建一个 hello.ts 文件并导出 greet(name: string): string 函数，使用 node 验证输出正常。";
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const args = parseArgs(process.argv.slice(2));
  const taskId = `task-${randomUUID().slice(0, 8)}`;
  const artifactDir = join(cfg.artifactsRoot, taskId);
  const requirement = await resolveRequirement(args);

  console.log("=== agent-bots-pi 启动 ===");
  console.log(`Task ID  : ${taskId}`);
  console.log(`Main PID : ${process.pid}`);
  console.log(`Mode     : ${args.mode}`);
  console.log(`Executor : ${cfg.workerExecutor}`);
  console.log(`CWD      : ${args.cwd}`);
  if (args.file) console.log(`PRD File : ${args.file}`);
  console.log(`Artifact : ${artifactDir}`);
  console.log(`Model    : ${cfg.llmProvider}/${cfg.llmModel} (thinking=${cfg.llmThinkingLevel})`);
  console.log("==========================\n");

  const workflow = createBlackboardWorkflow();
  const finalState = await workflow.invoke(
    {
      taskId,
      taskType: args.mode,
      workspaceDir: args.cwd,
      artifactDir,
      requirement,
      acceptanceCriteria:
        args.mode === "review"
          ? ["基于实际读取的文件给出结论", "不修改任何文件"]
          : args.mode === "code-and-verify"
            ? ["完整实现需求", "运行必要检查确保无语法或类型错误"]
            : [],
      maxRetries: cfg.maxVerifyRetries,
      auditLog: [],
    },
    { configurable: { thread_id: taskId } },
  );

  console.log("\n=== 执行结果 ===");
  console.log(`最终状态 : ${finalState.status}`);
  console.log(`验收结论 : ${finalState.verifyVerdict}`);
  console.log(`执行轮次 : ${finalState.attempt}`);

  if (args.mode === "prd-review" || args.mode === "rd-pipeline") {
    console.log("\n--- 落盘产物 ---");
    console.log(`1. PRD 评审清单 : ${join(artifactDir, "01-prd-review.md")}`);
    if (args.mode === "rd-pipeline") {
      console.log(`2. 研发任务拆解 : ${join(artifactDir, "02-rd-planning.md")}`);
      console.log(`3. QA 测试用例  : ${join(artifactDir, "03-qa-testcase.md")}`);
    }
  } else {
    console.log("\n--- 产出内容 ---");
    console.log(finalState.workSummary);
    if (args.mode === "code-and-verify") {
      console.log("\n--- 验收反馈 ---");
      console.log(finalState.verifyFeedback);
    }
  }

  console.log("\n--- 黑板审计日志 ---");
  for (const line of finalState.auditLog) {
    console.log(line);
  }
}

main().catch((err) => {
  console.error("运行失败:", err);
  process.exit(1);
});
