# 阶段二 S1 核心下沉 × Muse 式三栏操作台（一期）独立验收报告

- **验收日期**：2026-12-31（UTC+8）
- **验收执行**：资深测试工程师（`@bot-930d0e`）
- **验收结论**：**通过（建议放行进入 `@git` 只读终审；零 P0/P1/P2 阻塞，记录 3 项 P3 观察项）**
- **分支与红线守卫**：仅在 `dev` 工作区只读核验并新增本报告与 [regression-s1.ts](../scripts/regression-s1.ts)；**零生产代码修改、零 Git 提交/合并/推送、零文件删除**（保留未跟踪的 0 字节文件 `x.src)` 原样）。

---

## 一、被测构建与产物指纹

| 对象 | 路径 | 时间 / 规格 |
|---|---|---|
| 桌面端 exe | `desktop/pi-workbench-desktop.exe` | `2026-12-31 16:36:25`（15,346,688 B） |
| 独立控制面 CLI | `desktop/abpd.exe` | `2026-12-31 16:36:26`（11,970,560 B） |
| 前端静态包 | `web/dist/{index.html,workbench.js,workbench.css}` | `2026-12-31 16:44:16`（495 B / 402,029 B / 423,127 B） |
| 本机 `abp` CLI | `abp`（`PATH` / `ABP_BIN`） | `go 1.27.5`、`codex-acp 2.18.0`、`agy 1.6.6` |
| 仓库外证据目录 | `<EVIDENCE_DIR>/qa-s1-muse/` | 含 10 张实机/CDP PNG 截图、6 份指标 JSON、macOS 交叉编译产物 |

---

## 二、S1 验收矩阵结果（`TC-S1-01 ~ TC-S1-08`）

| 用例 | 结论 | 验证摘要与关键证据 |
|---|---|---|
| **TC-S1-01** 统一鉴权、换票 Cookie 与越界防护 | **PASS** | `regression-s1.ts`（168.7 ms）：未鉴权访问 `/api/overview`、`/api/abp/doctor`、`/api/events`、`/mcp` 与 `POST /api/auth/ticket` 均返 `401 AUTH_REQUIRED`；跨站 `Origin` 与 `Sec-Fetch-Site: cross-site` 即使带合法 Bearer 均返 `403 AUTH_ORIGIN_FORBIDDEN`；`abpd auth status` 零明文 Token；ticket 换 `abp_session`（`HttpOnly; SameSite=Strict`）并 302 剥离参数 + `no-store` + `no-referrer`，重放返 `401 AUTH_TICKET_INVALID`；`redirectTo: "/\\evil.com"` 消毒为 `/`（**`BUG-S1-05` 闭环**）。 |
| **TC-S1-02** `compat` 回滚安全边界 | **PASS** | `regression-s1.ts`（83.3 ms）：`--auth-mode compat --host 0.0.0.0` 拒启（`exit=10`，`AUTH_COMPAT_NON_LOOPBACK`）；绑 `127.0.0.1` 回环免凭据 `200`，但非回环 `Origin: http://192.168.1.99:8787` 仍拦 `403`。 |
| **TC-S1-03** 纯 Go `go-only` 模式与降级契约 | **PASS** | `regression-s1.ts`（6,840.4 ms）+ 实窗 Run A：`POST /api/tasks` 与 `POST /mcp` 返 `503`（`code: "NODE_BACKEND_DISABLED"`, `backendMode: "go-only"`, `recoverable: true`, `cli: "abpd serve --backend go-hybrid"`）；Doctor 6 项卡片与 `abp doctor --json` 退出码一致；真实 `mock/read` 与 `agy-acp/init` 探针全 `ok=true, exitCode=0`；SSE 首包推送 `snapshot`（`backendMode: "go-only"`）与 `runtime_mode`；实窗 `nodeProcessCount = 0`。 |
| **TC-S1-04** 任务持久化与强杀崩溃恢复 | **PASS** | `regression-s1.ts`（614.0 ms）：预置 `DONE` / `RUNNING` / `QUEUED` / `WAITING_APPROVAL` + `corrupt.json`，强杀重启后 `DONE` 完整保留、全部非终态均原子收敛落盘为 `ABORTED`（`recovered: true, exitCode: 50`，JSONL 含 `task.recovered`）；`abpd task get <id> --state-dir <dir> --json` 参数后置可用（**P3 闭环**）。 |
| **TC-S1-05** 并发原子写与槽位背压 | **PASS** | 并发 5 路 `POST /api/abp/probe`（`mock/read`）全部 HTTP `200`、零崩溃、零半写损坏 JSON；受 `spikes/acp-cli/main.go:1059`（`slots := make(chan struct{}, 2)`）设计限流保护，2 路成功落盘、3 路 cleanly 返回 `exitCode=10, error="busy"`；追加 2 路真并发批次全部 `ok=true` 且跨强杀重启 JSON/JSONL 均完整。 |
| **TC-S1-06** `go-hybrid` 惰性单启、SSE 切流与回收 | **PASS** | `regression-s1.ts`（6,727.5 ms）：初始 `state=idle, starts=0, pid=0`；建立只读 SSE（`nodeRunning=false`）后并发 3 路 `POST /api/memories/search` 全 `200`、`starts=1`（singleflight 无双启）；原 SSE 收到 `retry: 300` + `nodeRunning=true, reconnect=true` 并断开完成切流（**`BUG-S1-01` 闭环**）；空闲超 4s 后 `state=idle, idleReaps=1, pid=0`，原 Node PID 已退出无僵尸。 |
| **TC-S1-07** 一键回滚、复用与存量零回归 | **PASS** | Run C（`--backend node`）成功启动并渲染新版三栏；Run D 复用外部 `abpd.exe` 验证 `AUTH_UNCHANGED=True`、`EXT_ALIVE=True`、零 401 白屏（**`BUG-S1-02` 闭环**），诊断页显示 `running · reused · go-only`（**`BUG-S1-04` 闭环**）；全量回归见第四节。 |
| **TC-S1-08** 跨平台编译与脱敏扫描 | **PASS** | `regression-s1.ts`（1,018.0 ms）：`darwin/arm64`（`abpd` + `desktop`）与 `darwin/amd64`（`abpd`）交叉编译全 `exit=0` 且产物 >1 MB；全量扫描 `desktop/internal/{auth,taskstore,controlplane,shellserver}`、`desktop/cmd/abpd`、`desktop/main.go`、`src/mcp/server.ts`、`web/ui/`，本机路径/密钥/Muse 外部品牌泄露 0 命中。 |

---

## 三、Muse 一期 + S1 交叉态验收结果（`TC-MUSE-01 ~ TC-MUSE-07`）

| 用例 | 映射 AC | 结论 | 验证摘要与关键证据 |
|---|---|---|---|
| **TC-MUSE-01** 默认统一入口与首屏 4 问 | `AC-UX-01` | **PASS** | Headless Edge 直访普通浏览器 `/`（无 `#desk`/`?desktop=1`）直接渲染三栏 `.desk`（`π Pi 工作空间`、`执行里程碑`、`等我决定`、`团队成员`、`Doctor`）；旧 6 管理页收纳于 `更多工作台`，切 `#tasks` 后点 `返回操作台` 正常回三栏。 |
| **TC-MUSE-02** 输入框、附件边界与幂等派单 | `AC-UX-02` | **PASS** | 空文件（0B）、超大文件（33,000B）、二进制含 NUL 字节文件均正确报错拦截；合法 UTF-8 `note.txt` 成功附着；CLI 弹窗（`命令行操作`）正确展示等价 `abp`/`curl` 模板；连续双击发送仅产生 **1 次** `POST /api/tasks`（`createCalls=1, distinctKeys=1`）。 |
| **TC-MUSE-03** 五类卡与三棒接力、执行态透明 | `AC-UX-02/03` | **PASS** | `rd-pipeline` 三棒（`1 产品` / `2 研发` / `3 测试`）全部高亮完成；3 条 `teamMessages` 同线接力；产物卡（产品评审/研发计划/测试用例/交付总结）齐全；里程碑卡展示最近命令/卡点/下一步；`PAUSED_INFRA` 任务出现在右侧「后台任务」且对应 Bot 显「等待恢复」而非「空闲」（**`BUG-MUSE-03` 闭环**）。 |
| **TC-MUSE-04** 决策审批闭环 | `AC-UX-02` | **PASS** | 点「提出修改」后空意见「打回重做」按钮 `disabled=true`；填意见打回后状态变「待处理」；对新任务点「验收通过」后右侧「等我决定」角标从 `2` 实时降至 `1`。 |
| **TC-MUSE-05** 深浅色、Doctor 异常卡与缩放 | `AC-UX-04` | **PASS** | 深色模式 `.desk.night` 下 `<Detail>` 位于 `.desk` 内，`dialog` 背景为 `rgb(26, 29, 36)`（**`BUG-MUSE-01` 闭环**）；CDP 注入 Doctor 缺项后自动展开、`data-issue="true"`、标题橙色 `rgb(255, 181, 129)`、内联显露 `请运行 abp install agy-acp`（**`BUG-MUSE-02` 闭环**）；`1440×900`、`1280×800`、`960×720`、`760×640` 均零横向溢出（`scrollWidth === innerWidth`）且发送按钮可见。 |
| **TC-MUSE-06** S1 × Muse 交叉态（`401` / `go-only`） | S1×UX | **PASS** | 未鉴权访问 `strict` `abpd.exe` 显示 `会话无效或已过期，请重新打开工作台` 与 `重新连接`，右上 `已断开`，4s 内 `/api/events` 仅发起 **3 次**（无死循环重连风暴）；ticket 换票后 `go-only` 显示 `纯 Go 快照`，附件 `input[type=file]`、输入框、发送按钮、审批按钮全禁用（**`BUG-MUSE-03` 闭环**）。 |
| **TC-MUSE-07** 实机截图、性能对比与零回归 | `AC-UX-05` | **PASS** | 全部 10 张 PNG 截图目视核验齐全；内存/启动耗时显著优于 MVP 基线；全量回归 PASS；详见第四、五、六节。 |

---

## 四、存量与新增自动化回归汇总（串行执行）

| 套件 | 命令 | 结果 | 备注 |
|---|---|---|---|
| S1 自动化验收 | `node scripts/regression-s1.ts` | **6/6 PASS**（`exit=0`，19.44s） | 含 `BUG-S1-01/03/05`、P3 实测与 darwin 交叉编译 |
| 主工程类型检查 | `npm run typecheck` | **PASS**（`exit=0`） | |
| 前端类型检查 | `node web/node_modules/typescript/bin/tsc --noEmit` | **PASS**（`exit=0`） | Bun 生成的是 `tsc.exe` 而非 `tsc.cmd` |
| Go 静态检查 & 单测 | `go vet -p 1 ./...` + `go test -p 1 -count=1 -v ./...` | **14/14 PASS**（`exit=0`） | 含 `BUG-S1-01/02/03/05` 回归单测 |
| 幂等建单冒烟 | `npm run smoke:tasks` | **PASS**（`exit=0`） | |
| ABP 桥接单测 | `node scripts/test-abp-bridge.ts` | **4/4 PASS**（`exit=0`） | |
| M1 自动化回归 | `node --experimental-test-module-mocks scripts/regression-m1.ts` | **15/15 PASS**（`exit=0`，1.75s） | |

---

## 五、Windows 实窗启动耗时与 4 进程树内存基线对比

| 运行模式 | `startupToReadyMs` | `startupToLoadedMs` | `node` 进程数 | 壳 WS / Priv (MiB) | WebView2 WS (MiB) | `abp` WS (MiB) | `node` WS (MiB) | **总 WS (MB)** | **总 Priv (MB)** | 较基线 WS 变化 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| MVP 基线 (`desktop-ui-metrics.json`) | 477 | 1633 | 1 | 77.0 | 461.6 | 8.4 | 247.4 | **794.32** | **651.22** | 基线 |
| MVP 基线 (`desktop-ui-verified.json`) | 615 | 2137 | 1 | 75.7 | 465.4 | 8.4 | 266.9 | **816.41** | **664.99** | 基线 |
| **S1 `go-only`（Run A）** | **447** | **452** | **0** | 34.9 | 449.0 | 8.4 | 0 | **492.25** | **345.72** | **-302.07 ~ -324.16 MB** |
| **S1 `go-hybrid` 空闲（Run B）** | **429** | **429** | **0** | 36.8 | 454.2 | 8.4 | 0 | **499.44** | **351.07** | **-294.88 ~ -316.97 MB** |
| **S1 `node` 一键回滚（Run C）** | 660 | 1815 | 1 | 30.9 | 461.6 | 8.4 | 267.7 | **768.59** | **633.28** | **-25.73 ~ -47.82 MB** |
| **S1 复用外部 `abpd`（Run D1）** | 632 | 632 | 0 | 30.7 | 456.4 | 8.6 | 0 | **495.73** | **344.30** | **-298.59 ~ -320.68 MB** |
| **S1 诊断页（Run D2）** | 490 | 490 | 0 | 72.9 | 410.1 | 8.4 | 0 | **491.37** | **344.90** | — |

- 结论：`go-only` 与 `go-hybrid`（空闲）相比 MVP 基线总工作集直降 **~295–324 MB**（按 690 MiB 口径亦降 **≥190 MiB**，远超 `≥150 MiB` 验收门槛），且首屏加载速度由 `1633–2137 ms` 缩短至 **`429–452 ms`（提速 3.6–4.9×）**。

---

## 六、`.runtime/` 存量数据零破坏核验

1. **终核对比**：`bots.json`、`lobby.json`、`marketplace.json`、`marketplace-lock.json`、`memories.json` 5 份文件 SHA-256 **100% 未变**。
2. **`telemetry.json` 变动溯源（非 S1 Go 问题）**：Run C（`--backend node` 回滚运行旧 `src/mcp/server.ts`）于 `16:50:39` 启动后 1.5s 触发既有 `startTelemetryHeartbeatLoop()` → `flushTelemetryHeartbeat("startup")`（滚动保留 `heartbeats=50` 条，文件体积仍为 `157,322 B`，`VALID_JSON=true`）。
3. **纯 Go 零写实测复核**：单独执行 `--backend go-only` 前后对全部 6 份 `.runtime/*.json` 复算 SHA-256，结果 **`GO_ONLY_6_OF_6_HASHES_UNCHANGED=True`（`exit=0`）**。静态检索 `desktop/internal/controlplane/*.go`（非测试文件）确认零 `.runtime/` 写入操作。

---

## 七、截图证据清单（仓库外证据目录占位符路径）

- Windows 实窗（`go-only`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-desktop-go-only.png`
- Windows 实窗（`go-hybrid`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-desktop-go-hybrid.png`
- Windows 实窗（`node` 回滚）：`<EVIDENCE_DIR>/qa-s1-muse/qa-desktop-node.png`
- Windows 实窗（复用外部 `abpd`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-desktop-reuse.png`
- Windows 实窗（诊断页 `BUG-S1-04`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-desktop-diagnostics.png`
- CDP 深色模式：`<EVIDENCE_DIR>/qa-s1-muse/qa-muse-dark.png`
- CDP 深色弹窗（`BUG-MUSE-01`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-muse-dark-detail.png`
- CDP Doctor 异常行动卡（`BUG-MUSE-02`）：`<EVIDENCE_DIR>/qa-s1-muse/qa-muse-doctor-error.png`
- CDP 窄窗 `760×640`：`<EVIDENCE_DIR>/qa-s1-muse/qa-muse-narrow-760.png`
- CDP 未鉴权 `401` 防风暴：`<EVIDENCE_DIR>/qa-s1-muse/qa-muse-401.png`

---

## 八、残余 P3 观察项（非阻塞，建议二期顺手修复）

| 编号 | 级别 | 现象与定位 | 建议修复 |
|---|---|---|---|
| **OBS-MUSE-01** | P3（视觉） | 「交付验收」卡内 **`验收通过`** 主按钮（背景 `rgb(82, 96, 206)`）里的 `<Check>` 图标被 `desk.css` 中 `.d-card svg { color: var(--accent); }` 覆盖为同色 `rgb(82, 96, 206)`，导致勾选图标隐形、文字视觉偏右（实窗截图 `qa-desktop-go-hybrid.png` 与 `qa-desktop-node.png` 均可见）。 | 在 `desk.css` 补 `.d-primary svg { color: currentColor; }`。 |
| **OBS-MUSE-02** | P3（交互细节） | `.notice` Toast 默认悬浮底部中央（如 `qa-muse-dark.png`、`qa-muse-narrow-760.png` 中 4.5s 自动消失期间短暂遮挡模式下拉框）。 | 可将 `.desk` 下 `.notice` 移至顶部居中或右上角。 |
| **OBS-S1-01** | P3（提示文案） | `abp daemon` 满 2 槽位触发并发背压返 `exitCode=10, stderr="busy"` 时，[doctor.go](../desktop/internal/sidecar/doctor.go) 的通用 `fix` 文案误报 `"Ensure abp daemon is running with matching ABP_HOME..."`。 | 对 `stderr === "busy"` 分支改为提示并发槽位已满、稍后重试。 |
