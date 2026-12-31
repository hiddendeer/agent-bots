# abp • Go CLI 与 ACP 协议尖峰

2026-12-31，Windows x64，dev 基线 fa30de1。Go 标准库实现 HTTP 回环 daemon、CLI 和 ACP v1 stdio 客户端。Mygo 只需调用 CLI。为避免将真实工作区交给引擎，当前只接受内置合成任务。

## 版本锁定与安装

本机 Alma 的 desktop-native/go.mod 用 replace 指向 ./third_party/mygo。两处 go.mod 均声明 go 1.27.3，故选官方同系列稳定补丁版 1.27.5。没有改系统级 Machine PATH、系统权限或仓库依赖。

| 工具 | 版本 | 推荐安装位置与来源 |
|---|---|---|
| Go | 1.27.5 windows/amd64 | `<GO_ROOT>\go\bin\go.exe`，[官方 ZIP](https://dl.google.com/go/go1.27.5.windows-amd64.zip) |
| agy | 1.6.6 | `<AGY_DIR>\bin\agy.exe`，本机既有 |
| codex-acp | 2.18.0 | `<CODEX_ACP_DIR>\node_modules\.bin\codex-acp.exe`（独立目录，规避 npx EBUSY），[npm 固定版本](https://registry.npmjs.org/@agentclientprotocol%2fcodex-acp/2.18.0) |
| Codex CLI | 0.180.0 | 同一 node_modules 下的 `.bin\codex.exe`，适配器依赖 |
| Node | 24.24.0 / 26.15.1 | 本机既有，只有 Codex 适配器、模拟引擎和测试脚本依赖它 |

ZIP 实测 SHA-256 与 [Go 官方清单](https://go.dev/dl/) 和 [中国镜像](https://golang.google.cn/dl/?mode=json) 一致。
`d32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847`

安装时在独立目录 `<CODEX_ACP_DIR>` 固定适配器版本并通过 overrides 固定配套 Codex，执行 `bun install --ignore-scripts --registry https://registry.npmjs.org`，保留独立 `bun.lock`。`abp` 源码不硬编码任何本机盘符路径，统一按以下顺序解析工具：`SPIKE_<NAME>` 绝对路径环境变量 > 系统 `PATH`（`exec.LookPath`）。可用覆盖变量包括 `SPIKE_GO`、`SPIKE_AGY`、`SPIKE_CODEX`、`SPIKE_CODEX_ACP`、`SPIKE_NODE`；缺失、覆盖路径非法或执行失败时返回 `available: false`、`version: ""` 及明确修复命令。Windows 新终端验收应将 `<GO_ROOT>\go\bin`、`<CODEX_ACP_DIR>\node_modules\.bin`、`<ABP_BUILD_DIR>` 加入当前用户级 `User PATH`（禁止使用 `setx` 以防 1024 字符截断）。

## 构建与自动复测

从仓库根目录执行（前提：`<GO_ROOT>\go\bin` 与 `<ABP_BUILD_DIR>` 已在当前 `User PATH`）：

```powershell
Set-Location spikes/acp-cli
go version
go vet ./...
go test -v ./...
go build -trimpath -o <ABP_BUILD_DIR>\abp.exe .
abp doctor --json
abp engine list --json
node check.mjs
node check.mjs --codex-init
$env:SPIKE_LOCAL_SESSION='1'
node check.mjs --codex-init
$env:SPIKE_LOCAL_SESSION='0'
node check.mjs --live-agy
```

`cli.mjs` 优先读取 `ABP_BIN` 环境变量，其次同目录 `abp.exe`/`abp`，最后回退到系统 `PATH` 中的 `abp.exe`/`abp`。`check.mjs` 每次在独立临时目录拉起一个 Go daemon，完成后结束该测试进程。离线测试需要 Node；live-agy 调用已登录模型，可能消耗额度。fixture.mjs 嵌入 Go 二进制，macOS 上用 `go build -trimpath -o abp .` 后将所在目录加入 `PATH` 或设置 `ABP_BIN` 为绝对路径。

## 手工调用

在第一个 PowerShell 终端执行下列命令，记下打印的目录。第二个终端设置相同的 `ABP_HOME`，切勿输出 `endpoint.json` 内容。每次启动使用一个新的私有目录，避免覆盖旧注册文件。此尖峰不主动删除任何旧目录。

```powershell
$env:ABP_HOME=Join-Path $env:TEMP ('abp-'+[guid]::NewGuid())
$env:ABP_HOME
abp daemon
```

```powershell
abp run --engine agy-acp --cwd $env:TEMP --prompt 'read sample.txt' --mode readonly --timeout 45 --stream
abp run --engine mock --mode edit --timeout 60 --stream
# 从其他终端按事件中的 ID 选择批准、拒绝或取消
abp status TASK_ID --json
abp approve TASK_ID APPROVAL_ID --json
abp reject TASK_ID APPROVAL_ID --json
abp cancel TASK_ID --json
```

- `engine list --json` 返回 `{ code, os, arch, daemon, engines, missing, guide }`：`engines` 含 `agy-acp`、`codex-acp`、`mock`，每项提供 `id`、`command`、`path`、`version`、`inPath`、`source`、`available`、`required`、`readonly`、`capabilities`（永不为 `null`）、`error`、`fix`；缺失项同步汇总到 `missing`。
- `doctor --json` 在上述基础上增加：
  - `tools`：`go`（强制校验 `>=1.27.3` 并输出 `minVersion` / `meetsMinVersion`）、`codex`、`abp`（含 `inPath` 检查）；
  - `environment`（全部只读检测，带 `readonly: true`）：`node`、`bun`（可选，缺失不令退出码变为 10）、`git`、`webview2`（Windows EdgeUpdate 注册表只读查询）、`executionPolicy`（剔除 `PSExecutionPolicyPreference` 后读取持久策略与作用域明细）；
  - `missing` 与 `summary`（`ready`、`requiredMissing`、`optionalMissing`）；仅当 `required: true` 项未就绪时退出码为 `10`。
- `available` 仅表示命令可执行且版本校验通过，不代表引擎已完成账号登录。`daemon` 是前台进程，首次输出 `ready`。任务控制只能通过同一 `daemon`。
- `run` 接受 `agy-acp`、`codex-acp`、`mock`。`--cwd` 是创建随机临时子目录的绝对父路径，推荐系统临时目录。`--prompt` 仅允许 `read sample.txt` 或 `write result.txt`，必须匹配模式，也可省略。`--mode` 为 `readonly` 或 `edit`，`--timeout` 为 `1–180` 秒，默认 `60`。`--probe` 支持 `init`/`read`/`write`，`mock` 额外支持 `hang`/`crash`，`codex-acp` 支持 `local-status`。
- `--json` 等到终态输出单对象。需要实时控制时用 `--stream`，首条拿 `taskId`，审批等待 `approvalId`。事件包络为 `ts`、`ms`、`taskId`、`engine`、`seq`、`type`、`payload`。主要事件为 `task.started`、`engine.started`、`initialized`、`session.started`、`text.delta`、`tool.call`、`usage`、`approval.requested`、`approval.decided`、`session.cancelled`、`rpc.error`、`error`、`task.finished`。仅匹配随机样本前缀的只读文本可回显，其余仅记录长度。
- `status` 返回 `state`、`approvalId`、`usage`、`seq`、`code`。执行中 `code` 为 `-1`。审批只允许一次有效 ID，`cancel` 可重复。运行中命令的返回只代表控制请求被接收，最终状态以 `task.finished` 为准。未实现备注审计。
- 退出码为 `0` 成功、`1` 内部或结果校验错误、`2` 参数或过期审批、`10` 引擎/必需工具或 daemon 未就绪、`20` 拒绝或审批超时、`30` 已取消、`40` 执行超时、`50` 子进程崩溃。超时可能附加 `1.2s` 取消宽限。终态保留至任务创建后 15 分钟。

## 兼容性和实测证据

| 检查 | agy 1.6.6 | codex-acp 2.18.0 | mock |
|---|---|---|---|
| initialize / session/new | v1 通过 | v1 通过，空配置返回认证错误 | 通过 |
| session/prompt、分段事件 | 模型读取随机文件，拼接匹配 | /status 本地命令返回 text.delta，未做模型读取 | fs/read_text_file 回调、拼接匹配 |
| 文件修改与审批 | 暂存区生成，目标写入批准/拒绝通过 | 未验 | session/request_permission 批准、拒绝、超时通过 |
| 取消、超时 | 真取消回执和建会话超时通过 | 未验 | 挂起后取消及超时通过 |
| 崩溃后继续接单 | 未注入 | 未注入 | 同一 daemon，子进程退出 23 映射 50，后续读取成功 |
| 用量和错误 | usage_update、输入/输出统计 | session/new 认证失败可分类 | 用量及错误事件 |

实测时间从 Go 任务开始计算，非统计分位数。自动化逐行解析 JSON 并检查序号、状态、退出码及文件断言。以下列出任务 ID 前段用于识别本次运行。

- abp-2345281701，agy 初始化 162ms、建会话 4728ms、首段 12493ms、完成 13132ms。读工具事件后两段文本拼接并去首尾空白，与刚生成的随机文件一致。usage 输入 15310，输出 288。
- abp-529186772，4282ms 会话就绪，4381ms 收到 cancelled，4420ms 退出 30。abp-2513574655，1s 预算，1029ms 退出 40。
- abp-19907492、abp-1089502645，真实 agy 在 work 生成 result.txt，Go 校验合成内容后由另一 CLI 发起批准或拒绝，分别退出 0/20。仅批准时创建同一临时根目录下的 accepted.txt。该审批针对交付目标，agy 编辑暂存文件时未请求原生审批。
- abp-1303285342，已有登录的 Codex 初始化 345ms、建会话 460ms；abp-1809364551，适配器本地 /status 走 session/prompt，516ms 收到 text.delta，526ms 成功结束。未输出账号正文。abp-3438136676，干净配置在 session/new 收到 -32000 auth，退出 10。
- 离线 8 个流式场景及 1 次单对象 JSON 成功。崩溃后同一 daemon 再次接单成功，不承诺原任务自动续跑。daemon 未运行时 status 退出 10。
- 本次 Windows daemon 启动至 ready 29ms，读取期间采样工作集 daemon PID 42264 约 10.0 MiB，CLI PID 23096 约 9.0 MiB，agy PID 12876 约 207.6 MiB。单点采样不包含完整进程树。Windows 可执行文件约 11.3 MB。`go vet ./...`、`go test -v ./...`、Windows amd64 及 `GOOS=darwin` 下 arm64/amd64 交叉编译通过，未进行 Mac 实机测试。
- 原仓库 `node node_modules/typescript/bin/tsc --noEmit`、`node --experimental-test-module-mocks scripts/smoke-tasks.ts` 通过。M1 回归 `node --test --experimental-test-module-mocks scripts/regression-m1.ts` 15/15。MCP 使用真实本地客户端/服务端，mock.module 隔离 config/env 和 graph/workflow 后导入 scripts/smoke-mcp.ts 通过。脚本自带业务需求未发送到真实模型。

## Mygo 边界与后续任务

1. Mygo 只拉起、探活本机 daemon，调用与 Muse 相同的命令，展示状态和人类决策。禁止桌面直接启动引擎、读取认证文件或绕开审批。Go daemon 在 127.0.0.1 随机端口监听，凭据每次启动随机生成，控制文件只在本机使用。并行最多两个任务。桌面集成前验证 Windows 目录 ACL、进程树回收、并发取消和重连，当前仅回收直接子进程，不作强隔离承诺。
2. P0：不可直接开放真实项目写入。--sandbox 未阻止 agy 写自身工作区。当前仅验证固定内容、独占创建合成目标，真实引擎额外权限请求一律拒绝。下一步做系统级隔离、差异预览、基线校验、审批绑定与审计。mock 的审批结果不能替代真实引擎策略验证。
3. P0：Codex 默认新建空 CODEX_HOME。已有工具配置含额外 MCP 和指令，SPIKE_LOCAL_SESSION=1 只用于 init 与 local-status，后者可能查询账户配额。待提供独立且通过官方登录的干净测试配置后，在启动 daemon 前将 SPIKE_CODEX_PROFILE 指向其绝对目录，复跑 read、取消与超时。不得复制凭据或把内部资料送入提示词。
4. P1：将任务生命周期持久化，补重启恢复、输出限流、异常断连、双平台性能分位数及 Mygo 的界面验证。当前为合成场景验证，无自动重放写操作、跨重启任务历史或生产部署。
