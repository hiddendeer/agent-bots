# Pi 协作工作台 · MyGo 桌面端 MVP 原型

独立 Go 桌面壳目录，基于固定版本 **`github.com/egoist/mygo v0.7.4`**（MIT License，见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）与 Windows 系统 **WebView2**，复用现有 React 工作台（不重写 UI），并通过 CLI-first 契约对接 `agent-bots-pi` 与 `abp`。

## 架构边界与 CLI-first 原则

- **零 UI 私有能力**：桌面壳与诊断页的每一个状态检查、探针和重启操作都有等价的命令行入口，见下表。
- **零本机路径硬编码**：通过 `--project-root` / `ABP_PROJECT_ROOT` / 当前目录与可执行文件目录向上探测仓库根；`abp` 通过 `--abp-bin` / `ABP_BIN` / 系统 `PATH` 解析。
- **安全与生命周期**：
  - 单实例锁：重复启动仅唤醒已有窗口并退出（退出码 `0`）。
  - Windows Job Object 托管自有子进程（`node src/mcp/server.ts`、`abp daemon`），桌面壳退出或崩溃时自动回收；对外部已存在的健康服务执行**复用**，关闭窗口时不会误杀外部进程。
  - `abp daemon` 每次启动使用 `<UserCacheDir>/pi-workbench-desktop/abp-home/run-<ts>-<pid>` 独立私有目录，遵循 `O_EXCL` 契约，不删除历史目录。
  - `runtime-state.json` 仅记录非敏感运行元数据（回环地址、PID、端口、目录），严禁写入任何密钥或 Bearer Token。

## CLI-first 操作映射

| 桌面 / 接口能力 | HTTP 接口 | 等价 CLI 命令 |
|---|---|---|
| Doctor 状态体检 | `GET /api/abp/doctor` / `GET /api/shell/status` | `abp doctor --json` |
| 引擎列表 | `GET /api/abp/engines` | `abp engine list --json` |
| 运行态与日志 | `GET /api/abp/runtime` | `abp daemon` / `node src/mcp/server.ts` |
| 只读任务探针 | `POST /api/abp/probe` / `POST /api/shell/probe` | `abp run --engine <e> --probe <p> --mode readonly --cwd <TMP> --timeout <t> --json` |
| 查询任务状态 | `GET /api/abp/tasks/:taskId` | `abp status <TASK_ID> --json` |

## 构建与运行

前置要求：Go `>= 1.27.3`、Node.js `>= 22.19`、`abp` 已加入 `User PATH`、Windows Edge WebView2 Runtime。

```powershell
Set-Location desktop
go mod tidy
go vet ./...
go test -v ./...
go build -ldflags="-H=windowsgui" -trimpath -o pi-workbench-desktop.exe .
```

双击运行 `desktop\pi-workbench-desktop.exe`，或在仓库根目录执行：

```powershell
.\desktop\pi-workbench-desktop.exe
```

常用可选参数：

- `--port 8787`：指定本地工作台回环端口。
- `--mode workbench|diagnostics`：启动进入工作台首页或内置 CLI 诊断页。
- `--project-root <REPO_DIR>`：显式指定 `agent-bots-pi` 仓库根目录。
- `--abp-bin <ABP_EXE>`：显式指定 `abp` 可执行文件。
- `--screenshot <PNG>` / `--screenshot-delay <MS>` / `--metrics-out <JSON>` / `--auto-exit`：自动化截图与启动/内存基线采集。

## 日志与状态位置

- `<LocalAppData>\pi-workbench-desktop\logs\desktop.log`
- `<LocalAppData>\pi-workbench-desktop\logs\workbench-sidecar.log`
- `<LocalAppData>\pi-workbench-desktop\logs\abp-daemon.log`
- `<LocalAppData>\pi-workbench-desktop\runtime-state.json`

## 已知限制（MVP）

- 仅覆盖 Windows `amd64` 实机验证；macOS 需实机补充构建与 `WKWebView` 验收。
- 当前只读探针仅开放 `mock`（`read`/`init`）、`agy-acp`（`init`/`read`）、`codex-acp`（`init`/`local-status`）白名单，不开放真实仓库写入。
- 桌面工作台首屏已内置 Doctor 6 项状态条与只读检测入口；也可随时通过顶部原生菜单栏「工作台 → 诊断与 CLI 状态」（`Ctrl+2`）查看完整诊断与实时日志。
