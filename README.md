# agent-bots-pi

基于 **LangGraph.js（黑板状态机 + 合同网路由）** + **Pi Coding Agent SDK（执行引擎）** + **远程 Streamable HTTP MCP Server** 搭建的多 Bot 研发协同引擎，支持上传为 **飞书/豆包工作 AI 同事插件** 调用，也保留独立飞书长连接机器人入口。

## 核心特性

1. **三专职研发 Bot 接力流水线（已接入团队 3 个 Skill）**：
   - `bot-prd-reviewer`（[skills/prd-review/SKILL.md](skills/prd-review/SKILL.md)）：PRD 评审与四列功能清单（Checklist）拆解
   - `bot-rd-planner`（[skills/rd-planning/SKILL.md](skills/rd-planning/SKILL.md)）：按增量拆解 PingCode 友好的前后端原子化研发任务表、隐性底座项与待确认风险
   - `bot-qa-designer`（[skills/qa-testcase/SKILL.md](skills/qa-testcase/SKILL.md)）：联动 PRD 与研发任务生成 ISTQB 标准 7 列测试用例与 P0 冒烟范围
2. **代码执行与验收 Bot**：
   - `bot-reviewer`：只读代码审查
   - `bot-coder` + `bot-verifier`：编码实现 + 独立全新会话验收，失败自动打回重试
3. **进程级隔离模拟 Docker 容器（`WORKER_EXECUTOR=process`）**：
   - 每次 Bot 执行都会动态拉起一个独立 Node 子进程（[src/engine/worker-entry.ts](src/engine/worker-entry.ts)），通过 `stdin/stdout` JSONL 通信，执行完立即退出销毁，审计日志记录每次独立的 `workerPid`。
   - 后续迁移到 Linux 云服务器时，只需把 [src/engine/executor.ts](src/engine/executor.ts) 中的 `spawn(process.execPath, ...)` 替换为 `spawn("docker", ["run", "--rm", "-i", ...])`，上下游 LangGraph 和协议零改动。
4. **飞书/豆包 AI 同事标准 MCP 插件对接（推荐）**：
   - [src/mcp/server.ts](src/mcp/server.ts)：无状态 Streamable HTTP MCP Server（默认 `http://127.0.0.1:8787/mcp`），暴露 4 个异步工具：`submit_rd_task`、`get_rd_task_status`、`list_rd_tasks`、`list_bot_capabilities`。
   - [doubao-plugin/](doubao-plugin/)：符合豆包开放平台 Agent Plugins 规范的插件包，包含 `plugin.json`、`mcp.json`、`com.doubao/assets/plugin-icon.png`、`skills/rd-blackboard/SKILL.md`。

## 目录结构

```text
agent-bots-pi/
├── config/models.json            # 自定义模型网关（sub2api -> gpt-6.1-terra, medium）
├── doubao-plugin/                # 飞书/豆包 AI 同事插件包（可用 dbx 上传）
│   ├── plugin.json
│   ├── mcp.json
│   ├── com.doubao/assets/plugin-icon.png
│   └── skills/rd-blackboard/SKILL.md
├── scripts/smoke-mcp.ts          # 官方 MCP SDK 端到端协议实测脚本
├── skills/                       # 5 个团队/通用 Skill 规范
├── src/
│   ├── config/env.ts
│   ├── engine/                   # Pi SDK 封装 + 隔离 Worker 入口 + 执行器抽象
│   ├── blackboard/               # LangGraph BlackboardState + 能力注册表 + 产物落盘
│   ├── bots/                     # 各专职 Bot 节点
│   ├── graph/workflow.ts         # 状态图编排
│   ├── mcp/                      # 异步任务仓库 + Streamable HTTP MCP Server
│   ├── feishu/bot.ts             # 可选：独立飞书长连接机器人入口
│   └── index.ts                  # 本地 CLI 演练入口
└── .runtime/                     # 运行时隔离目录、产物与任务记录（已 gitignore）
```

## Web 工作台与设计规范

新版位于 `web/ui/`，采用 React、TypeScript、Tailwind CSS 和 Astryx UI。首次使用时从项目根目录运行以下命令。

```powershell
Push-Location web
bun install --frozen-lockfile
Pop-Location
bun run build:web
```

启动工作台后，`/` 直接加载 `web/dist` 构建产物（未构建时返回 `503 WORKBENCH_DIST_MISSING`，请先执行 `bun run build:web`）。开发时保持后端运行，另开终端在根目录执行 `bun run dev`。Vite 将接口和事件流转发到本机 8787 端口，自定义端口时在两个终端设置相同的 `MCP_PORT`。

- 主题集中在 `web/ui/style.css`。沿用 Astryx Neutral，主色用于首要操作和选中态，绿、琥珀、红分别表示完成、等待与异常。状态同时显示图标和文字。
- 正文 14px，辅助文字 12–13px，页面标题 25px。间距以 4px 为基准，内容面板圆角 14px，控件圆角 8–10px。宽度不超过 850px 时收起侧栏，700px 以内使用紧凑任务行。
- 从 `web/ui/kit.tsx` 复用 Action、Field、Form、Modal、Tabs、Avatar、Status 和 Empty。主操作使用 Action 的 primary 属性，提交时传入 busy，失败后保留表单内容。
- `web/ui/data.ts` 统一管理 API、事件流和服务端类型。页面通过属性消费状态，避免重复建立 SSE 连接。Markdown 报告按需加载。

## 本地启动与验证命令

```powershell
# 1. 类型检查
npm run typecheck

# 2. 启动轻量 Web 管理工作台 & Streamable HTTP MCP Server（默认 http://127.0.0.1:8787/）
npm run workbench
# （等价于 npm run mcp，同端口同时提供工作台界面、REST/SSE API 与 /mcp 协议端点）

# 3. 端到端 MCP 协议实测（自动拉起服务 + 官方 Client 连接 + 异步提交与轮询）
npm run smoke:mcp

# 4. 用 Doubao Dev CLI 调试本地 MCP Server（可视化检查工具）
npx dbx inspect --mcp-server http://127.0.0.1:8787/mcp

# 5. CLI 直接跑三 Bot 全链路演练
npm run demo:pipeline
npm run demo:pipeline -- --file "D:\你的PRD.md"
```

## 上传到飞书 / 豆包 AI 同事步骤

1. **部署 MCP Server 并暴露 HTTPS 地址**：
   - 豆包插件规范要求 `doubao-plugin/mcp.json` 中的 `url` 必须是 **HTTPS 绝对地址**（禁止 `localhost` / `127.0.0.1`），且不能在 `headers` 里写敏感 API Key。
   - **本地演练**：用 `cloudflared` / `ngrok` / 内网穿透工具将 `http://127.0.0.1:8787` 映射为一个 HTTPS 公网地址（例如 `https://xxx.trycloudflare.com/mcp`）。
   - **正式上线**：将 `agent-bots-pi` 部署到你的 Linux 云服务器，前挂 Nginx/Caddy TLS 证书暴露 HTTPS `/mcp`（或使用企业 AnyCross 代理集群穿透）。
2. **修改 `doubao-plugin/mcp.json` 中的地址**：
   ```json
   {
     "mcpServers": {
       "rdBlackboard": {
         "type": "streamable-http",
         "url": "https://你的公网或穿透域名/mcp"
       }
     }
   }
   ```
3. **使用官方 `dbx` CLI 登录并上传插件**：
   ```powershell
   cd E:\果下科技\规划项目\agent-bots-pi\doubao-plugin
   npx dbx auth login
   # 仅本人试用
   npx dbx upload --source personal
   # 或上传为企业专属插件（需企业管理员权限）
   npx dbx upload --source enterprise
   # 调试测试版
   npx dbx preview --plugin --source enterprise
   ```
4. **在飞书 AI 同事后台启用该插件**后，直接发一段 PRD 或云文档内容给 AI 同事即可自动触发 `rdBlackboard` 异步执行与结果回传。

> **安全提示**：正式对外暴露 `/mcp` 时，建议在 `.env` 配置 `MCP_AUTH_TOKEN` 并在反向代理或平台鉴权层（DCR OAuth）配合校验。
