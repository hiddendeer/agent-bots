---
name: rd-blackboard
description: "调用自建 LangGraph + Pi Agent 研发黑板 MCP 服务（rdBlackboard），异步执行 PRD 评审与功能清单拆解、研发任务拆解排期、ISTQB 7 列 QA 测试用例生成及只读代码审查。当用户要求评审 PRD、拆解研发任务、编写测试用例、跑全链路研发协同流水线或做代码审查时使用。"
---

# 研发黑板协同引擎（rdBlackboard）

本技能通过远程 MCP 服务 `rdBlackboard` 调度后台多 Bot 研发协同流水线。由于全链路三 Bot（PRD 评审 → 研发拆解 → QA 测试用例）通常耗时 1–3 分钟，请严格采用 **异步提交 + 轮询查询** 的两步流程调用。

## 可用工具

- `submit_rd_task`：向研发黑板提交异步任务，1 秒内立即返回 `taskId`。
  - `mode`：
    - `prd-review`：仅执行 PRD 评审与四列功能清单（Checklist）拆解
    - `rd-pipeline`（默认）：执行全链路 **PRD 评审 → 研发任务拆解与排期 → QA 7 列测试用例**
    - `review`：执行只读代码审查
  - `requirement`：完整的 PRD 正文（若用户在飞书云文档中提供，请先读取正文再传入）或审查任务描述
  - `cwd`（可选）：目标工作区路径（一般仅 `review` 模式按需传递）
- `get_rd_task_status`：查询任务进度与阶段产物。
  - `taskId`：提交时返回的 `taskId`
  - `includeFullArtifacts`：设为 `true` 可获取完整的 Markdown 报告正文
- `list_rd_tasks`：列出近期提交到黑板的任务摘要
- `list_bot_capabilities`：查看黑板当前注册的全部专职 Bot 能力卡与挂载工具

## 标准执行步骤

1. **判断模式并提交任务**：
   - 仅评审 PRD / 拆功能清单 → 调用 `submit_rd_task({ mode: "prd-review", requirement })`
   - 要完整研发协同产物（PRD 评审 + 研发排期 + QA 测试用例）→ 调用 `submit_rd_task({ mode: "rd-pipeline", requirement })`
   - 做代码审查 → 调用 `submit_rd_task({ mode: "review", requirement, cwd })`
2. **立即告知用户**：提交成功后，向用户反馈 `taskId`、模式及后台正在执行，请稍候。
3. **轮询直到完成**：间隔调用 `get_rd_task_status({ taskId, includeFullArtifacts: true })`，查看 `status` 和 `currentStage`：
   - 若 `status` 为 `QUEUED` 或 `RUNNING`，继续等待并再次查询；
   - 若 `status` 为 `FAILED`，如实向用户反馈 `error` 详情；
   - 若 `status` 为 `DONE`，读取返回的 `prdReport`、`rdPlan`、`qaTestcases`（或 `workSummary`）。
4. **交付结果**：
   - 严格保留报告原有 Markdown 结构与表格，**不要擅自压缩、改写列名或删减行**；
   - 若用户要求写入飞书云文档或多维表格，可将对应章节内容直接导入飞书文档。

## 注意事项

- 若用户问“你有哪些 Bot / 能做什么”，直接调用 `list_bot_capabilities` 并基于返回结果如实回答。
- 提交任务时尽量传入完整 PRD 正文，若缺少原型图或外部附件，须提醒上游报告会标注“待补充”。
