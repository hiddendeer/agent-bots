# Pi 协作工作台 · MyGo 桌面端与 Go 控制面（S1）

独立 Go 桌面壳与核心控制面目录，基于固定版本 **`github.com/egoist/mygo v0.7.4`**（MIT License，见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）与 Windows 系统 **WebView2**，复用现有 React 工作台（不重写 UI），并通过 CLI-first 契约对接 `agent-bots-pi` 与 `abp`。

## 架构与 S1 核心下沉能力

- **零 UI 私有能力**：桌面壳与诊断页的每一个状态检查、探针、鉴权与任务恢复操作都有等价命令行入口（`abp` / `abpd`）。
- **三态后端模式（`--backend` / `ABP_WORKBENCH_BACKEND`）**：
  - `go-hybrid`（默认）：由 Go 控制面直接接管 `127.0.0.1:8787`（空闲态 **`node.exe = 0`**），托管 `web/dist`、原生 `/api/abp/*` 与 `.runtime/` 只读快照；仅首次触发写/LLM/MCP 请求时经 singleflight 惰性拉起隐藏 Node 上游（内部随机端口 + `MCP_AUTH_TOKEN`），活跃流/任务期禁止回收，空闲超时自动回收。
  - `go-only`：彻底不启动 `node.exe`（显著降低常驻内存），支持首屏浏览、Doctor 与只读探针、任务持久化恢复查询；未迁写路由与 `/mcp` 统一返 `503` + `code: "NODE_BACKEND_DISABLED"` + 等价 CLI。
  - `node`：一键回滚至阶段一纯 Node 托管模式。
- **统一鉴权护栏（`--auth-mode` / `ABP_AUTH_MODE`）**：
  - 默认 `strict`：覆盖 Go 控制面 `/api/*`、`/mcp` 与桌面 Shell Server `/api/shell/*`。CLI 走 `Authorization: Bearer`（兼容 `X-API-Key`）；WebView2 启动时通过短 TTL 单次 ticket 换取 `HttpOnly; SameSite=Strict` 会话 Cookie（302 剥离 URL 参数，`Referrer-Policy: no-referrer`）。
  - 非回环 `Origin` 与 `Sec-Fetch-Site: cross-site` 一律返 `403`（`AUTH_ORIGIN_FORBIDDEN`）。
  - `compat` 回滚模式仅允许绑定回环地址（`127.0.0.1`/`localhost`/`::1`），绑定非回环地址拒绝启动（`AUTH_COMPAT_NON_LOOPBACK`）。
- **纯 Go 任务持久化与崩溃收敛**：
  - 目录 `<StateDir>/tasks`（默认 `<UserCacheDir>/pi-workbench-desktop/state/tasks`）与 `abp daemon` 每次启动的 `run-<ts>-<pid>` 解耦，使用原子临时文件重命名与追加式 JSONL 事件日志（零 CGO）。
  - 启动自动将孤儿 `QUEUED`、`RUNNING`、`WAITING_APPROVAL` 收敛落盘为 `ABORTED`（`reason: "daemon_restarted"`、`recovered: true`）。

## CLI-first 操作映射

| 能力 | HTTP 接口 | 等价 CLI 命令 |
|---|---|---|
| Doctor 状态体检 | `GET /api/abp/doctor` | `abp doctor --json` / `abpd doctor --json` |
| 引擎列表 | `GET /api/abp/engines` | `abp engine list --json` / `abpd engine list --json` |
| 鉴权状态（不含明文 Token） | `GET /api/auth/status` | `abpd auth status --json` |
| 启动 Go 控制面 | — | `abpd serve --backend go-hybrid\|go-only --auth-mode strict\|compat` |
| 持久化任务列表/详情/恢复 | `GET /api/abp/tasks` / `/:taskId` | `abpd task list\|get\|recover --json` |
| 只读任务探针 | `POST /api/abp/probe` | `abp run --engine <e> --probe <p> --mode readonly --cwd <TMP> --timeout <t> --json` |

## 构建与运行

前置要求：Go `>= 1.27.3`、Node.js `>= 22.19`（仅 `go-hybrid`/`node` 兼容模式需要）、`abp` 已加入 `User PATH`、Windows Edge WebView2 Runtime。

```powershell
Set-Location desktop
go vet ./...
go test -v ./...
go build -ldflags="-H=windowsgui" -trimpath -o pi-workbench-desktop.exe .
go build -trimpath -o abpd.exe ./cmd/abpd
```

运行示例：

```powershell
.\desktop\pi-workbench-desktop.exe                      # 默认 go-hybrid + strict 鉴权
.\desktop\pi-workbench-desktop.exe --backend go-only    # 纯 Go 模式（0 node.exe）
.\desktop\pi-workbench-desktop.exe --backend node       # 一键回滚纯 Node 模式
```

## 日志与状态位置

- `<LocalAppData>\pi-workbench-desktop\logs\{desktop,workbench-sidecar,abp-daemon}.log`
- `<LocalAppData>\pi-workbench-desktop\state\auth.json`（`0600`，仅本地 CLI 使用，严禁入库或外传）
- `<LocalAppData>\pi-workbench-desktop\state\tasks\`（持久化任务快照与 JSONL 事件日志）
- `<LocalAppData>\pi-workbench-desktop\runtime-state.json`（仅非敏感运行元数据）

## 当前状态与已知限制

- React 工作台首屏已接入 Doctor 六项环境状态条与只读探针弹窗（`web/ui/DesktopDoctor.tsx`）。
- 当前 S1 仅对 `.runtime/` 做只读兼容快照展示，不修改既有 7 份 JSON 文件格式；完整写路径下沉与 macOS 实机验证将在后续切片推进。
