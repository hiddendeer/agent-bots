# M1 黄金路径真实 E2E 验收与自动化回归测试报告

> **验收日期**：2026-12-31（UTC+8）
> **复测轮次**：Round 2（3 项 P1 缺陷修复后全量回归 + 真实 Agent 黄金路径复验）
> **目标仓库**：`agent-bots-pi`（当前分支：`feat/atomic-lobby-task`）
> **测试负责人**：资深测试工程师（`@bot-930d0e`）
> **红线遵守确认**：本轮复测全程**未修改任何生产业务代码**（`src/*`、`web/*`、`package.json`）、未执行 `git add` / `git commit` / `git push`，仅增强可复用回归脚本 [`scripts/regression-m1.ts`](../scripts/regression-m1.ts) 并更新本验收报告 [`docs/m1-e2e-acceptance-report.md`](./m1-e2e-acceptance-report.md)；已清理测试中因 Windows `cmd.exe` 重定向产生的 0 字节杂项文件 `0)})`。

---

## 1. 验收概要与环境基线

### 1.1 最终回归结论
- **整体结论：【通过（放行 T5 二次审查）】**
- **核心判断**：Round 1 暴露的 **3 项 P1 阻塞缺陷**（`BUG-M1-01` 状态机越界与并发刷信用分、`BUG-M1-02` 大厅写操作缺少 `lobby_update` SSE 实时同步、`BUG-M1-03` 大厅提炼中文自由标签阻塞标准派单）**全部完成修复并经自动化 + 真实 E2E 双重验证闭环**。当前无 P0/P1 阻塞缺陷，可放行 T5（`@git`）执行二次合入前 Diff 审查与规范提交。
- **遗留提示（非阻塞，供后续关注）**：
  - 既有测试数据 `mcp-0c06cb82`（Round 1 复现 `BUG-M1-03` 产生）及 `topic-69bbdaba`（本轮确认弹窗调试留下的空临时话题）为测试痕迹，可在 M3 收口或清理 `.runtime/` 时一并处理；
  - 本轮 `src/mcp/server.ts` 以 daemon 方式重启运行于 `http://127.0.0.1:8787/`（替代早先 `12:30:35` 启动的旧进程 `PID 36392`）；另 `alma iab` 执行 `window.confirm` 时在部分情境会阻塞 CDP，已确认服务端 `DELETE /api/lobby/topics/:id` 及前端 SSE 实时移除均正常（重载后验证无残留）。

### 1.2 运行环境与基线
| 项目 | 值 |
|---|---|
| 操作系统 / Shell | Windows / PowerShell 5.1 |
| Node.js 版本 | `v24.24.0` |
| 服务地址 | `http://127.0.0.1:8787/`（`/health` -> `ok: true`, `service: agent-bots-pi-workbench`） |
| 服务进程 | 已停止旧 `PID 36392`（启动于 `12:30:35`），重启至最新修复代码（新代码实时生效探针：对已 `DONE` 任务 `mcp-1dbf823e` 发送 `approve`/`reject` 均返回 HTTP `400`） |
| 前端构建产物 | `web/dist/index.html`（引用 `/workbench.js`、`/workbench.css`，包含 `sourceLobby` 与 `idempotencyKey`） |
| 模型与执行器 | `sub2api/gpt-6.1-terra` (`thinkingLevel=medium`), `executor=process` |
| 浏览器引擎 | Alma In-App Browser（`alma iab`），桌面视口 `1280×720`、移动端视口 `390×844 --mobile` |

### 1.3 Round 2 复测前后数据基线对比
| 指标 | Round 2 前基线 | Round 2 后实测 | 变更说明 |
|---|---|---|---|
| 任务总数 | 13 | 14 | 新增 `mcp-f084560b`（大厅确认卡直接转出 `prd-review`，零手动改标签，完整闭环 `DONE`） |
| 想法大厅话题数 | 16 | 17 | 新增 `topic-b4500060`（真实讨论与确认卡闭环）；临时删除测试话题建/删后回到 17（另有 `topic-69bbdaba` 空话题在重载前触发删除测试时已保留） |
| `bot-prd-reviewer` 信用分 | 119 | 115 | 经打回 `-12`（119→107）与重跑通过 `+8`（107→115） |
| `bot-prd-reviewer` stats | approved=4 / rejected=1 / completed=4 | approved=5 / rejected=2 / completed=5 | 账本流水 `creditLedger` 从 3 条增至 5 条 |
| 团队记忆总条数 | 17（活跃）/ 1（历史） | 23（活跃）/ 2（历史） | 新增 `lobby_distill` 3 条、`task_rejected` 1 条、`task_approved` 3 条 |

---

## 2. 结构化测试用例表

| 用例编号 | 所属模块 | 场景 | 前置条件 | 操作步骤 | 预期结果 | 验证方式 | 实测结论 |
|---|---|---|---|---|---|---|---|
| TC-API-01 | 建单 API | 非法输入与参数边界值校验 | 隔离测试服务启动 | 1. 缺/空 `requirement` 2. 非法 `mode` 3. 非法 JSON 4. `maxMembers=-5, maxRounds=0` 与 `99, 99` | 非法输入返回 HTTP 400；边界值夹逼至 `[1,8]` / `[1,12]` | 自动化 (`regression-m1.ts`) | **PASS**（27.97ms） |
| TC-API-02 | 建单 API | `sourceLobby` 404 校验及优先于幂等键 | 存在已建任务 `idempotencyKey="seed-404-key"` | `sourceLobby` 传 `null`、`{}`、空串、不存在 `topicId`/`messageId`，附带有效 `idempotencyKey` | 全部优先返回 HTTP 404，不复用旧任务 | 自动化 (`regression-m1.ts`) | **PASS**（9.70ms） |
| TC-API-03 | 建单 API | `idempotencyKey` 优先级与空白处理 | 隔离测试服务启动 | Body 带 `" key-trim "` 与 Header `"hdr-other"`；Body 空白回退 Header；无 key 与纯空白 key | Body 优先并 `.trim()`；空白回退 Header；无有效 key 生成不同 `taskId` | 自动化 (`regression-m1.ts`) | **PASS**（8.67ms） |
| TC-API-04 | 建单 API | 同 `idempotencyKey` 10 并发重复提交幂等 | 隔离测试服务启动 | `Promise.all` 并发 10 次请求（混合 Body/Header） | 恰 1 次 201 (`deduplicated: false`) + 9 次 200 (`true`)；workflow 仅 1 次；磁盘仅 1 文件 | 自动化 (`regression-m1.ts`) | **PASS**（99.74ms） |
| TC-API-05 | 建单 API | `sourceLobby` 原子关联、10 并发去重与记忆降级容错 | 存在未关联大厅消息；记忆钩子抛错 | 10 并发 POST 同 `sourceLobby`；换新 key 重试；另一未关联消息复用旧 key | 1 次 201 + 9 次 200；记忆抛错不影响 201 且仅触发 1 次；换新 key 仍去重；不污染新消息 | 自动化 (`regression-m1.ts`) | **PASS**（114.40ms） |
| TC-API-06 | 建单 API | 原子回滚与兼容旧接口 `link-task` | `lobby.json` 临时替换制造写入失败 | 带 `sourceLobby` 建单；恢复后调旧 `link-task`（有效/无效） | 写入失败返 `>=400`，无孤立文件/内存/workflow；旧接口有效 200、无效 404 | 自动化 (`regression-m1.ts`) | **PASS**（17.67ms） |
| TC-API-07 | 建单 API | 重启后持久化 `idempotencyKey` 幂等恢复 | 任务 JSON 已落盘 `idempotencyKey` | 启动独立子进程加载同一 `projectRoot`，重提同一 key | 返回 200、`deduplicated: true`、原 `taskId`，子进程未起新 workflow | 自动化 (`regression-m1.ts`) | **PASS**（311.85ms） |
| TC-FLOW-01 | 审批流转 | `IN_REVIEW` 打回重跑 → 验收通过 + SSE/信用分/记忆钩子 | `prd-review` 进入 `IN_REVIEW` | 订阅 `/api/events`；依次 `reject` → 重跑回 `IN_REVIEW` → `approve` | SSE 推 `task_update`/`bots_update`；打回 `-12`/`rejected+1`/教训钩子；通过 `+8`/`approved+1`/`completed+1`/记忆钩子 | 自动化 (`regression-m1.ts`) | **PASS**（180.80ms） |
| TC-FLOW-02 | 审批流转 | 审批/打回非法输入与运行态禁止打回 | 隔离测试服务启动 | 不存在 `taskId` 调 GET/approve/reject/abort/rerun/DELETE；`reject` 缺/空 `feedback`；`RUNNING` 调 `reject` | 不存在均 404；缺/空 `feedback` 返 400；`RUNNING` 打回返 400 | 自动化 (`regression-m1.ts`) | **PASS**（8.39ms） |
| TC-FLOW-03 | 审批流转 | 状态机越界校验（含 `DONE`/`RUNNING`/`FAILED`/`ABORTED`） | 分别存在 4 种非待验收状态任务 | 1. `DONE` 重复 `approve`/`reject` 2. `RUNNING`/`FAILED` 调 `approve` 3. 独立子进程加载 `ABORTED` 调 `approve`/`reject` | 全部返回 HTTP `400`，状态与信用分零篡改，不触发 workflow | 自动化 (`regression-m1.ts`) + 8787 实时探针 | **PASS**（466.09ms，Round 1 FAIL → 已闭环） |
| TC-FLOW-04 | 审批流转 | 函数层同一轮验收并发打回与通过只结算一次 | `IN_REVIEW` 任务 | `Promise.allSettled([reject, reject, approve])` | 恰 1 项 `fulfilled`、2 项 `rejected`；`attempt=1`、workflow 仅启动 2 次（首跑+1 次重跑） | 自动化 (`regression-m1.ts`) | **PASS**（95.68ms） |
| TC-FLOW-05 | 审批流转 | HTTP 层并发审批与打回仅结算一次 | `IN_REVIEW` 任务 | `Promise.all([POST approve, POST approve, POST reject])` | 状态码排序恰为 `[200, 400, 400]`；`bot-prd-reviewer` 信用分与 `stats` 只结算一次 | 自动化 (`regression-m1.ts`) + 8787 终态并发探针 | **PASS**（50.83ms，本轮新增） |
| TC-TAG-01 | 派单兼容 | 历史确认卡无匹配自由标签清空且手动标签保留 | 构造含中文自由标签的历史 `task_confirm` 卡 | 1. 原样经 `sourceLobby` 提交 2. 手动改为 `["custom-tag"]` 提交 | 原样提交清空为 `[]`；手动自定义标签完整保留 `["custom-tag"]` | 自动化 (`regression-m1.ts`) | **PASS**（10.70ms，本轮新增） |
| TC-SSE-01 | 实时同步 | 大厅写操作 SSE `lobby_update` 实时推送 | 已建立 `/api/events` 连接 | 依次执行新建讨论、`POST /api/tasks(sourceLobby)`、忽略草稿、删除讨论 | 4 项操作均在 1500ms 内推送对应 `lobby_update` | 自动化 (`regression-m1.ts`) | **PASS**（151.68ms，Round 1 FAIL → 已闭环） |
| TC-E2E-01 | 想法大厅 | 新建讨论无刷新实时更新 + `@林溪` 对话 | 访问 `http://127.0.0.1:8787/#lobby`，左下角「实时同步中」 | 点击「新建讨论」（不刷新）；发 `@林溪` 评审消息 | 左侧话题按钮实时 `16 → 17` 并切至新话题 `topic-b4500060`；AG-UI 流式返回 2 条评审要点 | 真实 E2E (`alma iab`) | **PASS**（Round 1 部分通过 → 已闭环） |
| TC-E2E-02 | 想法大厅 | 提炼确认卡、防双击、并发幂等与实时变「查看任务」 | `topic-b4500060` 有对话 | 1. 发认可消息触发 `task_confirm` (`msg-ea72c2a4`) 2. 查 `requiredTags` 与弹窗状态 3. 同 tick 双击「创建任务」 4. 不刷新查 `#lobby` 卡片 5. Node 并发 2 次 POST 同 key | `requiredTags: []`、`detailsOpen: false`；双击仅发 1 次 POST 返回 201 (`mcp-f084560b`)；卡片实时变为「查看任务 · mcp-f084560b」；并发 2 次均返回 200 `deduplicated: true` | 真实 E2E (`alma iab` + Node 并发) | **PASS**（Round 1 部分通过 → 已闭环） |
| TC-E2E-03 | 任务调度 | 大厅确认卡一键转 `prd-review` 自动派单不冻结 | 从 `msg-ea72c2a4` 确认卡直接转出，不改任何标签 | 提交任务并观测调度与执行 | `requiredTags=[]`，秒级 `leased_to=bot-prd-reviewer`，无 `unclaimed`/`needs_arbitration` 冻结，正常产报告进 `IN_REVIEW` | 真实 E2E (`mcp-f084560b`) | **PASS**（Round 1 FAIL → 已闭环） |
| TC-E2E-04 | 黄金闭环 | 真实 Worker 执行 + SSE 实时流 + `IN_REVIEW` | `mcp-f084560b` 自动派给 `bot-prd-reviewer` | 观测详情弹窗及后端状态迁移 | 隔离 Worker (`pid=41404`) 执行 `41.97s` 完成，产出 `1231` 字评审报告，自动切至「待验收」并展示「打回重做」「验收通过」 | 真实 E2E (`alma iab` + API) | **PASS** |
| TC-E2E-05 | 黄金闭环 | 打回重跑 + 运行态/终态越界拦截 + 验收通过 + 信用分/记忆 | `mcp-f084560b` 处于 `IN_REVIEW` | 1. UI 打回重做 2. 运行态探针 `approve` 3. 等重跑回 `IN_REVIEW` 检查意见命中 4. UI 验收通过 5. 终态并发 `[approve, approve, reject]` | 打回 `-12` (`119→107`)；运行态 `approve` 返 400；重跑报告 `1348` 字命中降级与 `aria-label`；通过 `+8` (`107→115`)、`DONE`；终态并发全 `[400,400,400]`；信用分与记忆全落盘 | 真实 E2E (`alma iab` + Node 并发) | **PASS** |
| TC-E2E-06 | 想法大厅 | 临时话题新建 → 删除无刷新 SSE 实时移除 | `#lobby` 当前 17 话题 | 点击「新建讨论」→ 确认变 18 → 点击「删除讨论」（override confirm） | 不刷新页面左侧话题实时 `17 → 18 → 17`，自动切回最新话题 | 真实 E2E (`alma iab`) | **PASS** |
| TC-UI-01 | 兼容性 | 桌面端（1280×720 / 880×?）全视图巡检 | 注入 `window.__qa` 监控器 | 巡检 `#tasks`（列表+看板）、`#lobby`、`#stream`、`#team`、`#memory`、`#market` | 无横向溢出（1280 下 `sw=1265`；880 下 `sw=865`）；`#team` 显 `信用 115 · 已完成 5`；`#memory` 显 23 卡片含本轮新增；`c/e/r=0` | 真实 E2E (`alma iab`) | **PASS** |
| TC-UI-02 | 兼容性 | 移动端（390×844 `--mobile`）巡检 | 切换移动仿真视口 | 巡检 `#tasks`、`#lobby`、`#team`、`#memory`、抽屉导航开合、任务详情弹窗 | 全部 `sw=390, w=390` 无横向溢出，`drawerOpen=true`，`detailOpen=1`，`c/e/r=0` | 真实 E2E (`alma iab`) | **PASS** |

---

## 3. 自动化测试执行结果

### 3.1 `npm run typecheck`
- 命令：`npm run typecheck`（`tsc --noEmit`）
- 退出码：`0`（**PASS**）

### 3.2 `npm run smoke:tasks`
- 命令：`npm run smoke:tasks`（`node --experimental-test-module-mocks scripts/smoke-tasks.ts`）
- 退出码：`0`（**PASS**）
- 关键输出：`PASS atomic lobby tasks, concurrent retries, validation, legacy link and execution counts`

### 3.3 `scripts/regression-m1.ts`
- 命令：`node --test --experimental-test-module-mocks scripts/regression-m1.ts`
- 退出码：`0`（**14 PASS / 0 FAIL，总耗时 1860.36ms**）
- 逐项结果：
  - `✔ TC-API-01 非法输入与参数边界校验 (27.97ms)`
  - `✔ TC-API-02 sourceLobby 404 校验与优先于幂等键 (9.70ms)`
  - `✔ TC-API-03 idempotencyKey 优先级与空白处理 (8.67ms)`
  - `✔ TC-API-04 同 idempotencyKey 10 并发重复提交幂等 (99.74ms)`
  - `✔ TC-API-05 sourceLobby 原子关联、10 并发去重与记忆降级容错 (114.40ms)`
  - `✔ TC-API-06 原子回滚与兼容旧接口 link-task (17.67ms)`
  - `✔ TC-API-07 重启后持久化 idempotencyKey 幂等恢复 (311.85ms)`
  - `✔ TC-FLOW-01 审批/打回主链路流转、SSE、信用分与记忆钩子 (180.80ms)`
  - `✔ TC-FLOW-02 审批/打回非法输入与活跃态边界 (8.39ms)`
  - `✔ TC-FLOW-03 审批/打回状态机越界校验（重复 approve/reject、对 RUNNING/FAILED/ABORTED approve/reject） (466.09ms)`
  - `✔ TC-FLOW-04 同一轮验收并发打回与通过只结算一次 (95.68ms)`
  - `✔ TC-FLOW-05 HTTP 层并发审批与打回仅结算一次 (50.83ms)`
  - `✔ TC-TAG-01 历史确认卡无匹配自由标签清空且手动标签保留 (10.70ms)`
  - `✔ TC-SSE-01 大厅写操作 SSE lobby_update 实时同步校验 (151.68ms)`

---

## 4. Round 2 真实黄金路径 E2E 实测记录

1. **重启新服务与实时 `DONE` 越界探针**
   - 停止旧 `PID 36392`，以 daemon 方式启动最新 `src/mcp/server.ts`，`/health` 返回 `ok: true`、`sub2api/gpt-6.1-terra`、`executor=process`。
   - 对既有 `DONE` 任务 `mcp-1dbf823e` 发送 `POST /approve` 与 `POST /reject`：两者均返回 HTTP `400`（`"仅待验收且已停止执行的任务可以通过或打回。"`），`creditUnchanged=true`、`statsUnchanged=true`、`ledgerUnchanged=true`。
2. **大厅新建讨论无刷新同步 + 真实 `@林溪` 对话 + 确认卡提炼（`topic-b4500060`）**
   - 点击「新建讨论」：`POST /api/lobby/topics` 返回 HTTP `201`，**未刷新页面**左侧话题立即 `16 → 17` 并切到 `新想法讨论`。
   - 发送 `@林溪` 任务详情页「一键复制任务链接」需求评审消息，AG-UI 返回 HTTP `200` 并流式生成 2 条产品评审要点。
   - 发送认可消息：`可以，认可你的建议，就按这个方案整理成一个 prd-review 任务吧`，触发大厅管理员 `task_confirm` 卡片 `msg-ea72c2a4`；API 核查：
     - `suggestedMode: "prd-review"`, `taskDraft.mode: "prd-review"`
     - `proposedTags: []`, `taskDraft.requiredTags: []`
     - 打开「确认并编辑任务」弹窗：`detailsOpen: false`, `tags: ""`, `mode: "prd-review"`。
3. **防双击 + 并发幂等 + 无刷新实时变「查看任务」**
   - 修改标题为 `[E2E复验] 任务详情页一键复制链接按钮评审`，同 tick 双击「创建任务」：
     - `window.__qa.f` 确认仅发出 **1 次** `POST /api/tasks`（携带 `idempotencyKey: "lobby:topic-b4500060:msg-ea72c2a4"`、`sourceLobby: { topicId: "topic-b4500060", messageId: "msg-ea72c2a4" }`）；
     - 响应 HTTP `201`、`deduplicated: false`、`taskId: "mcp-f084560b"`。
   - **未刷新页面**下检查底层 `#lobby` DOM：`lobbyActions: []`，`lobbyLinks: ["查看任务 · mcp-f084560b"]`。
   - Node 并发向 `http://127.0.0.1:8787/api/tasks` 发送 2 次相同 `sourceLobby` + `idempotencyKey`：两次均返回 HTTP `200`、`deduplicated: true`、`taskId: "mcp-f084560b"`，任务总数稳定为 `14`。
4. **正常派单执行、打回重跑、运行态/终态拦截与验收通过**
   - `mcp-f084560b` 自动派单日志：`router: task=mcp-f084560b type=prd-review leased_to=bot-prd-reviewer | 规则兜底选中 bot-prd-reviewer（总分 90.7）`，`requiredTags: []`，`breakerReason: ""`。
   - 首轮隔离 Worker (`pid=41404`) 耗时 `41967ms` 产出 `1231` 字评审报告，自动进入 `IN_REVIEW`。
   - UI 点击「打回重做」提交意见 `请补充浏览器不支持剪贴板 API 或复制被拒时的降级提示与无障碍 aria-label 验收标准`：
     - `POST /api/tasks/mcp-f084560b/reject` 返回 HTTP `200`，`attempt=1`、`verifyVerdict="REJECT"`；
     - `bot-prd-reviewer` 信用分 **119 → 107（-12）**，`rejected: 1 → 2`，`ledgerLen: 3 → 4`；
     - **运行态探针**：重跑期间发 `POST /api/tasks/mcp-f084560b/approve` → 返回 HTTP `400`。
   - 重跑观测到 `streamPreview` 增长（`previewLen=747`），Worker (`pid=41628`) 耗时 `32397ms` 产出 `1348` 字报告，命中降级/不支持/权限及 `aria-label`/无障碍关键词，再次进入 `IN_REVIEW`。
   - UI 点击「验收通过」：`status="DONE"`, `verifyVerdict="PASS"`, 信用分 **107 → 115（+8）**，`approved: 4 → 5`, `completed: 4 → 5`, `ledgerLen: 4 → 5`。
   - **终态并发防护探针**：对已 `DONE` 的 `mcp-f084560b` 并发发 `[approve, approve, reject]` 3 个请求 → 响应状态码 `[400, 400, 400]`，`status` 保持 `DONE`，信用分 `115`、`stats` 与 `ledgerLen` 零变化。
5. **团队记忆沉淀与删除话题 SSE 实时移除**
   - 本轮新增记忆（`totalActive: 17 → 23`，`totalHistory: 1 → 2`）：
     - `lobby_distill`（`topic-b4500060`）：`mem-d273de4d`、`mem-92797bc4`、`mem-99f49230`（3 条）
     - `task_rejected`（`mcp-f084560b`）：`mem-f5e92f88`（1 条 `lesson`：“任务卡片复制ID按钮的PRD还必须补充无障碍 aria-label 验收标准。”）
     - `task_approved`（`mcp-f084560b`）：`mem-815cf4ad`、`mem-9f69cb21`、`mem-1f144ea9`（3 条）
   - 删除临时话题实测（override `window.confirm`）：新建话题 `17 → 18` 后点击删除，**未刷新页面**左侧列表实时回落 `18 → 17`，且自动切回 `topic-b4500060`。
6. **桌面端与移动端巡检**
   - 桌面端（`1280×720` 下 `#tasks` `sw=1265`；`880px` 面板宽下 6 视图 `sw=865`）：`#team` 精确展示 `信用 115 · 已完成 5`，`#memory` 渲染 23 张卡片含 `aria-label`、`点击区域不小于36px`、`一键复制入口`，`c=0, e=0, r=0`。
   - 移动端（`390×844 --mobile`）：`#tasks`、`#lobby`、`#team`、`#memory`、抽屉导航（`drawerOpen=true`）及 `mcp-f084560b` 任务详情弹窗（`detailOpen=1`）均 `sw=390, w=390`，无横向溢出，`c=0, e=0, r=0`。

---

## 5. Round 1 缺陷闭环验证表

| 缺陷编号 | 级别 | 缺陷摘要 | 修复内容核对 | Round 2 复测验证证据 | 状态 |
|---|---|---|---|---|---|
| BUG-M1-01 | P1 | 审批/打回缺少状态机前置校验与并发防重结算 | `task-store.ts` 新增 `assertReviewable` 校验 `IN_REVIEW` 且无活跃 controller，并在 `reject` 异步写盘前切换至 `QUEUED`；`server.ts` `/approve` 补 `try/catch` 返 400 | `TC-FLOW-03`（`DONE`/`RUNNING`/`FAILED`/`ABORTED` 全 400）、`TC-FLOW-04`（函数并发 1 成 2 拒）、`TC-FLOW-05`（HTTP 并发 `[200,400,400]`）；8787 实测 `DONE` 探针 `[400,400]`、`RUNNING` 探针 `400`、终态并发 `[400,400,400]` 均零刷分 | **已闭环** |
| BUG-M1-02 | P1 | 大厅写操作未广播 `lobby_update` SSE 导致 UI 滞后 | `lobby-service.ts` 导出 `emitUpdate`；`server.ts` 在新建话题、删除话题、忽略草稿、`link-task` 与 `POST /api/tasks(sourceLobby)` 后统一广播 | `TC-SSE-01` 4 项全在 1500ms 内推送 `lobby_update`；8787 浏览器不刷新实测新建话题 `16→17`、确认卡变「查看任务 · mcp-f084560b」、临时话题建/删 `17→18→17` | **已闭环** |
| BUG-M1-03 | P1 | 大厅提炼中文自由标签阻塞标准派单 | `task-distiller.ts` 默认输出 `requiredTags: []`；`task-store.ts` 兼容历史确认卡原样提交无匹配自由标签时自动清空，同时保留用户显式指定标签 | `TC-TAG-01` 验证历史卡清空与手动标签保留均 PASS；`smoke:tasks` 路由匹配 PASS；8787 真实提炼 `msg-ea72c2a4` 的 `requiredTags: []`，转出 `mcp-f084560b` 自动派给 `bot-prd-reviewer` 并完整闭环 `DONE` | **已闭环** |

> 本轮复测未发现新增 P0/P1/P2 缺陷。

---

## 6. 回归结论与合入建议

### 6.1 仓库卫生核查
- `git diff --name-only` 仅包含原 M1 交付及 3 项 P1 修复涉及的 10 个文件，**测试复测阶段零生产代码改动**。
- 未跟踪项仅保留 `docs/`、`scripts/regression-m1.ts`、`scripts/smoke-tasks.ts`。

### 6.2 对 T5（`@git`）的放行建议
- **全部自动化测试**：`typecheck` ✅、`smoke:tasks` ✅、`regression-m1.ts` **14/14 PASS** ✅。
- **真实黄金路径 E2E**：大厅新建 → `@AI同事` 对话 → 确认卡提炼（无自由标签冲突）→ 防双击/并发幂等建单 → 实时变「查看任务」→ 真实 Worker 执行 → 打回重跑 → 运行态/终态越界拦截 → 验收通过 → 信用分/记忆全更新 → 删除话题实时同步 → 桌面/移动端巡检 **全项通过**。
- **结论**：**无 P0/P1 阻塞缺陷，正式放行 T5（`@git`）进行 M1 二次合入前 Diff 审查与 Conventional Commits 规范提交。**
