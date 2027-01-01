import { useEffect, useRef, useState } from "react";
import { Plus, Pin, Activity, SlidersHorizontal, FileSearch, Bug } from "lucide-react";
import {
  engineStatus,
  useEngineDetection,
  type Data,
  type Bot,
  type Run,
  modes,
  api,
  fullTime,
  prStatusLabel,
  stepStatusLabel,
  time,
  title,
  urlId,
} from "./data";
import {
  Action,
  Avatar,
  Empty,
  Field,
  Form,
  Modal,
  Select,
  Tabs,
  field,
} from "./kit";
import { engineLabel, summarizeBotTools } from "./squads";
import {
  defaultAvatarForRole,
  PRESET_AVATARS,
  resolveBotAvatarId,
  resolveBotAvatarUrl,
  resolvePresetAvatarBySeed,
} from "./avatars";
import { OfficeView, resolveBotOfficeStatus } from "./OfficeView";

type Props = {
  data: Data;
  query: string;
  run: Run;
  busy: boolean;
  open: (id: string) => void;
};
export const roles = {
  specialist: "专项协作",
  "prd-reviewer": "PRD 评审",
  "rd-planner": "研发拆解",
  "qa-designer": "QA 测试",
  reviewer: "代码审查",
  coder: "编码实现",
  verifier: "验收验证",
};
type RoleKey = keyof typeof roles;
type ModeKey = keyof typeof modes;

const TOOL_OPTIONS: [string, string][] = [
  ["read", "读取"],
  ["grep", "搜索"],
  ["find", "查找"],
  ["ls", "目录"],
  ["edit", "编辑"],
  ["write", "写入"],
  ["bash", "命令"],
];
const ALL_TOOL_KEYS = TOOL_OPTIONS.map(([k]) => k);
const READONLY_TOOLS = ["read", "grep", "find", "ls"];

const DEFAULT_ACP_PRESETS = [
  {
    id: "codex-acp",
    label: "Codex CLI",
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/codex-acp@^2.16.0", "--", "codex-acp"],
    note: "官方 ACP 适配器，需提前完成 Codex CLI 登录",
  },
  {
    id: "agy-acp",
    label: "Antigravity",
    command: "agy",
    args: ["acp"],
    note: "需本机已安装并登录 Antigravity CLI（agy acp）",
  },
  {
    id: "claude-acp",
    label: "Claude Code",
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/claude-agent-acp@^0.100.0", "--", "claude-agent-acp"],
    note: "官方 ACP 适配器，需提前完成 Claude Code 登录",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    args: ["--acp"],
    note: "需本机已安装并登录 gemini CLI",
  },
  {
    id: "opencode",
    label: "OpenCode",
    command: "npx",
    args: ["-y", "--package=opencode-ai", "--", "opencode", "acp"],
    note: "通过本地 OpenCode 以 ACP 模式启动",
  },
  {
    id: "pi-acp",
    label: "Pi CLI",
    command: "npx",
    args: ["-y", "--package=pi-acp@^0.0.36", "--", "pi-acp"],
    note: "需本机已安装 pi CLI",
  },
  {
    id: "mock",
    label: "Mock 演练",
    command: "node",
    args: ["scripts/mock-acp-agent.ts"],
    note: "零依赖测试本地 ACP 握手与流式输出",
  },
  {
    id: "custom",
    label: "自定义",
    command: "",
    args: [],
    note: "填写任何支持 ACP v1 stdio 协议的本地命令",
  },
] as const;

const ACP_SHORT_LABELS: Record<string, string> = {
  "codex-acp": "Codex CLI",
  "agy-acp": "Antigravity",
  "claude-acp": "Claude Code",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  "pi-acp": "Pi CLI",
  mock: "Mock 演练",
  custom: "自定义",
};

const ENGINE_OPTIONS: {
  value: "pi-sdk" | "acp-stdio" | "pi-remote";
  label: string;
  hint: string;
}[] = [
  { value: "pi-sdk", label: "内置引擎", hint: "开箱即用" },
  { value: "acp-stdio", label: "本地 ACP", hint: "Codex / Claude…" },
  { value: "pi-remote", label: "远程引擎", hint: "连接远端服务" },
];

const BOT_TEMPLATES: {
  label: string;
  name: string;
  role: RoleKey;
  description: string;
  tags: string;
  taskTypes: ModeKey[];
  tools: string[];
}[] = [
  {
    label: "产品评审",
    name: "产品评审助手",
    role: "prd-reviewer",
    description: "审查产品需求文档的业务闭环、边界缺口与验收标准，输出可落地修改清单。",
    tags: "prd, requirement, review",
    taskTypes: ["prd-review", "rd-pipeline", "team-collab"],
    tools: READONLY_TOOLS,
  },
  {
    label: "全栈研发",
    name: "全栈研发助手",
    role: "coder",
    description: "按需求完成前后端代码实现、Bug 修复与本地验证，保持改动最小清晰。",
    tags: "fullstack, code, implement",
    taskTypes: ["code-and-verify", "team-collab"],
    tools: ALL_TOOL_KEYS,
  },
  {
    label: "前端开发",
    name: "前端开发助手",
    role: "coder",
    description: "负责界面布局、交互组件开发与样式打磨，注重响应速度与一致性。",
    tags: "frontend, ui, react",
    taskTypes: ["code-and-verify", "team-collab"],
    tools: ALL_TOOL_KEYS,
  },
  {
    label: "代码审查",
    name: "代码审查助手",
    role: "reviewer",
    description: "只读审查仓库改动、安全风险与可维护性问题，给出分级建议。",
    tags: "code-review, security, audit",
    taskTypes: ["review", "team-collab"],
    tools: READONLY_TOOLS,
  },
  {
    label: "QA 测试",
    name: "QA 测试助手",
    role: "qa-designer",
    description: "编写测试用例、边界异常检查和提测冒烟清单。",
    tags: "qa, test, testcase",
    taskTypes: ["rd-pipeline", "team-collab"],
    tools: READONLY_TOOLS,
  },
  {
    label: "专项顾问",
    name: "专项协作顾问",
    role: "specialist",
    description: "处理通用方案评估、文档梳理或特定领域协作任务。",
    tags: "specialist, collab",
    taskTypes: ["team-collab"],
    tools: READONLY_TOOLS,
  },
];

function defaultTaskTypesForRole(role: RoleKey): ModeKey[] {
  switch (role) {
    case "prd-reviewer":
      return ["prd-review", "rd-pipeline", "team-collab"];
    case "rd-planner":
    case "qa-designer":
      return ["rd-pipeline", "team-collab"];
    case "reviewer":
      return ["review", "team-collab"];
    case "coder":
    case "verifier":
      return ["code-and-verify", "team-collab"];
    default:
      return ["team-collab"];
  }
}

function defaultToolsForRole(role: RoleKey): string[] {
  if (role === "coder") return [...ALL_TOOL_KEYS];
  if (role === "verifier") return [...READONLY_TOOLS, "bash"];
  return [...READONLY_TOOLS];
}

function inferBotRole(name: string, desc: string): RoleKey {
  const s = `${name} ${desc}`.toLowerCase();
  if (/prd|需求评审|产品需求|需求文档|requirement/.test(s)) return "prd-reviewer";
  if (/拆解|排期|架构|研发规划|planning/.test(s)) return "rd-planner";
  if (/独立验收|verdict|verify/.test(s)) return "verifier";
  if (/qa|测试|用例|冒烟|test/.test(s)) return "qa-designer";
  if (/审查|审计|安全|合规|review|audit|security/.test(s)) return "reviewer";
  if (/代码|编码|开发|前端|后端|全栈|修复|bug|coder|implement/.test(s)) return "coder";
  return "specialist";
}

function generateBotId(
  name: string,
  role: RoleKey,
  existingIds: Set<string>,
): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);
  const baseSlug = ascii.length >= 2 ? `bot-${ascii}` : `bot-${role}`;
  const cleanBase = baseSlug.slice(0, 42).replace(/-+$/g, "");
  if (/^[a-z0-9][a-z0-9_-]{1,48}$/.test(cleanBase) && !existingIds.has(cleanBase)) {
    return cleanBase;
  }
  const suffix = Math.random().toString(36).slice(2, 6);
  let candidate = `${cleanBase.slice(0, 43)}-${suffix}`;
  let n = 2;
  while (existingIds.has(candidate)) {
    candidate = `${cleanBase.slice(0, 41)}-${n++}`;
  }
  return candidate;
}

const scopeNames = { team: "团队", project: "项目", bot: "个人" };
function match(q: string, ...items: unknown[]) {
  return items.join(" ").toLowerCase().includes(q);
}
function BotSelect({ data }: { data: Data }) {
  const [botId, setBotId] = useState(data.bots[0]?.id || "");
  return (
    <div className="form-field">
      <span className="form-label">AI 同事</span>
      <Select
        name="botId"
        variant="field"
        ariaLabel="AI 同事"
        value={botId}
        onChange={setBotId}
        options={data.bots.map((b) => ({
          value: b.id,
          label: b.name,
        }))}
      />
    </div>
  );
}
function AvatarChoiceImg({ src, id }: { src: string; id: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (failed) {
    return (
      <span className="avatar-choice-fallback" aria-hidden="true">
        {id.replace("avatar-", "")}
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

export function BotForm({
  bot: b,
  close,
  data,
  run,
  busy,
}: { bot?: Bot; close: () => void } & Pick<Props, "data" | "run" | "busy">) {
  const [name, setName] = useState(b?.name || "");
  const [description, setDescription] = useState(b?.description || "");
  const [role, setRole] = useState<RoleKey>(b?.role || "specialist");
  const [roleLocked, setRoleLocked] = useState(!!b);
  const [avatarId, setAvatarId] = useState<string>(() =>
    b ? resolveBotAvatarId(b) : defaultAvatarForRole("specialist"),
  );
  const [avatarLocked, setAvatarLocked] = useState(!!b);
  const avatarLockedRef = useRef(!!b);
  const [selectedTypes, setSelectedTypes] = useState<ModeKey[]>(
    b?.supportedTaskTypes?.length
      ? [...b.supportedTaskTypes]
      : ["team-collab"],
  );
  const [selectedTools, setSelectedTools] = useState<string[]>(
    b?.tools?.length ? [...b.tools] : [...READONLY_TOOLS],
  );
  const [tags, setTags] = useState(b?.tags.join(", ") || "");
  const [engine, setEngine] = useState<"pi-sdk" | "acp-stdio" | "pi-remote">(
    b?.backend?.type || "pi-sdk",
  );
  const presetList = data.acpPresets.length ? data.acpPresets : DEFAULT_ACP_PRESETS;
  const initialPreset =
    b?.backend?.type === "acp-stdio" ? b.backend.preset || "codex-acp" : "codex-acp";
  const initialSpec =
    presetList.find((p) => p.id === initialPreset) || presetList[0];
  const [preset, setPreset] = useState<string>(initialPreset);
  const [acpCommand, setAcpCommand] = useState<string>(
    b?.backend?.type === "acp-stdio"
      ? b.backend.command || initialSpec?.command || ""
      : initialSpec?.command || "",
  );
  const [acpArgs, setAcpArgs] = useState<string>(
    b?.backend?.type === "acp-stdio"
      ? (b.backend.args || initialSpec?.args || []).join(" ")
      : (initialSpec?.args || []).join(" "),
  );
  const [acpCwd, setAcpCwd] = useState<string>(b?.backend?.cwd || "");
  const [remoteUrl, setRemoteUrl] = useState<string>(b?.backend?.remoteUrl || "");
  const spec = presetList.find((p) => p.id === preset);
  const { engines } = useEngineDetection(engine === "acp-stdio");
  const detected = engines.find(e => e.id === preset);
  const auto = detected && acpCommand === spec?.command && acpArgs === spec.args.join(" ");
  const launchCommand = auto ? detected.command : acpCommand;
  const launchArgs = auto ? detected.args.join(" ") : acpArgs;

  function selectAcpPreset(nextId: string) {
    setPreset(nextId);
    if (b?.backend?.type === "acp-stdio" && nextId === b.backend.preset) {
      setAcpCommand(b.backend.command || "");
      setAcpArgs((b.backend.args || []).join(" "));
      return;
    }
    const found = presetList.find((p) => p.id === nextId);
    setAcpCommand(found?.command || "");
    setAcpArgs((found?.args || []).join(" "));
  }

  function applyRole(nextRole: RoleKey, lock = true) {
    setRole(nextRole);
    if (lock) setRoleLocked(true);
    if (!avatarLockedRef.current && !b) {
      setAvatarId(defaultAvatarForRole(nextRole));
    }
    if (!b) {
      setSelectedTypes(defaultTaskTypesForRole(nextRole));
      setSelectedTools(defaultToolsForRole(nextRole));
    }
  }

  function applyTemplate(tpl: (typeof BOT_TEMPLATES)[number]) {
    setName(tpl.name);
    setDescription(tpl.description);
    setRole(tpl.role);
    setRoleLocked(true);
    if (!avatarLockedRef.current && !b) {
      setAvatarId(defaultAvatarForRole(tpl.role));
    }
    setTags(tpl.tags);
    setSelectedTypes([...tpl.taskTypes]);
    setSelectedTools([...tpl.tools]);
  }

  function maybeInferRole(nextName: string, nextDesc: string) {
    if (roleLocked || b) return;
    const inferred = inferBotRole(nextName, nextDesc);
    if (inferred !== role) {
      setRole(inferred);
      if (!avatarLockedRef.current) setAvatarId(defaultAvatarForRole(inferred));
      setSelectedTypes(defaultTaskTypesForRole(inferred));
      setSelectedTools(defaultToolsForRole(inferred));
    }
  }

  function toggleType(modeKey: ModeKey) {
    setSelectedTypes((prev) =>
      prev.includes(modeKey)
        ? prev.length > 1
          ? prev.filter((x) => x !== modeKey)
          : prev
        : [...prev, modeKey],
    );
  }

  function toggleTool(tool: string) {
    setSelectedTools((prev) =>
      prev.includes(tool)
        ? prev.length > 1
          ? prev.filter((x) => x !== tool)
          : prev
        : [...prev, tool],
    );
  }

  function backend() {
    return engine === "acp-stdio"
      ? {
          type: engine,
          preset,
          command: launchCommand.trim(),
          args: launchArgs.trim().split(/\s+/).filter(Boolean),
          cwd: acpCwd.trim(),
          permissionMode: "auto_approve",
        }
      : engine === "pi-remote"
        ? { type: engine, remoteUrl: remoteUrl.trim() }
        : { type: engine };
  }

  return (
    <Modal title={b ? "编辑 AI 同事" : "添加 AI 同事"} close={close}>
      <Form
        busy={busy}
        submit={b ? "保存修改" : "添加同事"}
        save={(f) =>
          run(async () => {
            const cleanName = name.trim();
            const cleanDesc = description.trim();
            if (!cleanName) throw Error("请填写同事姓名");
            if (!cleanDesc) throw Error("请填写一句话职责或能力");
            const existingIds = new Set(data.bots.map((x) => x.id));
            const manualId = b ? b.id : field(f, "id").toLowerCase();
            if (!b && manualId && !/^[a-z0-9][a-z0-9_-]{1,48}$/.test(manualId)) {
              throw Error("同事 ID 仅支持小写字母、数字、-、_，长度 2–49 位");
            }
            const id = b?.id || manualId || generateBotId(cleanName, role, existingIds);
            if (!b && existingIds.has(id)) throw Error("同事 ID 已存在");
            if (engine === "acp-stdio" && !acpCommand.trim()) {
              throw Error("请填写或选择本地 ACP 启动命令");
            }
            if (engine === "pi-remote" && !remoteUrl.trim()) {
              throw Error("请填写远程引擎服务地址");
            }
            await api(
              b ? "bots/" + urlId(id) : "bots",
              {
                ...Object.fromEntries(f),
                id,
                name: cleanName,
                description: cleanDesc,
                role,
                tags,
                avatar: avatarId,
                supportedTaskTypes: selectedTypes,
                tools: selectedTools,
                maxConcurrency: Number(f.get("maxConcurrency")) || 2,
                priority: Number(f.get("priority")) || 100,
                backend: backend(),
              },
              b ? "PATCH" : "POST",
            );
            close();
          }, b ? "已保存修改" : "已添加同事")
        }
      >
        {!b && (
          <div className="form-field">
            <span className="form-label">快速模板</span>
            <div className="preset-chips">
              {BOT_TEMPLATES.map((tpl) => (
                <button
                  type="button"
                  key={tpl.label}
                  className={
                    "preset-chip" +
                    (name === tpl.name && role === tpl.role ? " active" : "")
                  }
                  onClick={() => applyTemplate(tpl)}
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <label>
          姓名 *
          <input
            type="text"
            name="name"
            required
            placeholder="例如：前端规范审查助手"
            value={name}
            onChange={(e) => {
              const v = e.target.value;
              setName(v);
              maybeInferRole(v, description);
            }}
          />
        </label>
        <label>
          一句话职责 / 能力 *
          <textarea
            name="description"
            rows={2}
            required
            placeholder="说明他擅长做什么，方便系统自动派单"
            value={description}
            onChange={(e) => {
              const v = e.target.value;
              setDescription(v);
              maybeInferRole(name, v);
            }}
          />
        </label>
        <div className="form-field">
          <span className="form-label">执行引擎</span>
          <div className="engine-seg" role="radiogroup" aria-label="执行引擎">
            {ENGINE_OPTIONS.map((opt) => (
              <button
                type="button"
                key={opt.value}
                role="radio"
                aria-checked={engine === opt.value}
                className={
                  "engine-seg-item" + (engine === opt.value ? " active" : "")
                }
                onClick={() => setEngine(opt.value)}
              >
                <strong>{opt.label}</strong>
                <span>{opt.hint}</span>
              </button>
            ))}
          </div>
          {engine === "acp-stdio" && (
            <div className="acp-panel">
              <div className="preset-chips" role="radiogroup" aria-label="选择本地 ACP 代理">
                {presetList.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    role="radio"
                    aria-checked={preset === p.id}
                    className={"preset-chip" + (preset === p.id ? " active" : "")}
                    onClick={() => selectAcpPreset(p.id)}
                  >
                    {ACP_SHORT_LABELS[p.id] || p.label}
                  </button>
                ))}
              </div>
              <div className="acp-meta-row">
                <small className="acp-note">
                  {detected && engineStatus(detected) + " · "}
                  {spec?.note || "通过本地 CLI 以 ACP stdio 模式执行"}
                  {launchCommand === "npx" && "。首次下载最多等待 120 秒。"}
                </small>
                <button
                  type="button"
                  className="acp-probe-btn"
                  disabled={busy || !acpCommand.trim()}
                  onClick={() => {
                    void run(
                      () =>
                        api("acp/probe", {
                          ...backend(),
                          args: launchArgs.trim(),
                        }),
                      "连接成功",
                    );
                  }}
                >
                  测试连接
                </button>
              </div>
              <details
                className="acp-cmd-fold"
                open={preset === "custom"}
                key={preset === "custom" ? "custom-open" : "preset-closed"}
              >
                <summary>查看或修改启动命令</summary>
                <div className="grid gap-2.5 mt-2">
                  <label>
                    命令
                    <input
                      type="text"
                      name="command"
                      placeholder="例如：npx 或 gemini"
                      value={launchCommand}
                      onChange={(e) => { setAcpCommand(e.target.value); setAcpArgs(launchArgs); }}
                    />
                  </label>
                  <label>
                    参数
                    <input
                      type="text"
                      name="args"
                      placeholder="空格分隔"
                      value={launchArgs}
                      onChange={(e) => { setAcpArgs(e.target.value); setAcpCommand(launchCommand); }}
                    />
                  </label>
                  <label>
                    工作目录（可选）
                    <input
                      type="text"
                      name="cwd"
                      placeholder="留空则使用任务目录"
                      value={acpCwd}
                      onChange={(e) => setAcpCwd(e.target.value)}
                    />
                  </label>
                  <p className="warning">
                    本地 ACP 代理会在本机运行命令并自动批准操作，请仅使用可信配置。
                  </p>
                </div>
              </details>
            </div>
          )}
          {engine === "pi-remote" && (
            <label className="mt-2">
              服务地址
              <input
                type="text"
                name="remoteUrl"
                placeholder="http://127.0.0.1:..."
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
              />
            </label>
          )}
        </div>
        <div className="form-field">
          <span className="form-label">
            职责类型
            {!b && !roleLocked && (
              <small className="form-hint">（随描述自动匹配，也可点选）</small>
            )}
          </span>
          <div className="role-chips" role="radiogroup" aria-label="职责类型">
            {(Object.entries(roles) as [RoleKey, string][]).map(([k, v]) => (
              <button
                type="button"
                key={k}
                role="radio"
                aria-checked={role === k}
                className={"role-chip" + (role === k ? " active" : "")}
                onClick={() => applyRole(k, true)}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
        <div className="form-field">
          <span className="form-label">
            选择头像
            <small className="form-hint">（默认按岗位分配，点选可自定义）</small>
          </span>
          <div
            className="avatar-grid"
            role="radiogroup"
            aria-label="选择头像"
          >
            {PRESET_AVATARS.map((av) => {
              const selected = avatarId === av.id;
              return (
                <button
                  type="button"
                  key={av.id}
                  role="radio"
                  aria-checked={selected}
                  aria-label={av.label}
                  title={av.label}
                  className={"avatar-choice" + (selected ? " active" : "")}
                  onClick={() => {
                    avatarLockedRef.current = true;
                    setAvatarId(av.id);
                    setAvatarLocked(true);
                  }}
                >
                  <AvatarChoiceImg src={av.src} id={av.id} />
                </button>
              );
            })}
          </div>
        </div>
        <details className="form-advanced">
          <summary>高级设置</summary>
          {!b && (
            <Field
              name="id"
              label="同事 ID（留空自动生成）"
              placeholder="英文、数字或短横线"
            />
          )}
          <Field name="antiScope" label="能力边界" value={b?.antiScope} />
          <label>
            能力标签
            <input
              type="text"
              name="tags"
              placeholder="用逗号分隔，例如：frontend, review"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </label>
          <fieldset>
            擅长任务类型
            <div className="flex flex-wrap gap-3 mt-1.5">
              {(Object.entries(modes) as [ModeKey, string][]).map(([k, v]) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={selectedTypes.includes(k)}
                    onChange={() => toggleType(k)}
                  />{" "}
                  {v}
                </label>
              ))}
            </div>
          </fieldset>
          <Field
            name="systemPrompt"
            label="角色提示词"
            area={3}
            value={b?.systemPrompt}
          />
          <div className="grid grid-cols-2 gap-3">
            <Field
              type="number"
              name="maxConcurrency"
              label="并发量"
              value={b?.maxConcurrency ?? 2}
            />
            <Field
              type="number"
              name="priority"
              label="优先级"
              value={b?.priority ?? 100}
            />
          </div>
          <fieldset>
            工具权限
            <div className="flex gap-3 flex-wrap mt-1.5">
              {TOOL_OPTIONS.map(([s, zh]) => (
                <label key={s}>
                  <input
                    type="checkbox"
                    checked={selectedTools.includes(s)}
                    onChange={() => toggleTool(s)}
                  />{" "}
                  {zh}（{s}）
                </label>
              ))}
            </div>
          </fieldset>
        </details>
      </Form>
    </Modal>
  );
}

function BotDetailModal({
  bot: b,
  busyTask,
  close,
  onEdit,
  onOpenTask,
  run,
}: {
  bot: Bot;
  busyTask?: { taskId: string; title?: string; requirement?: string };
  close: () => void;
  onEdit: () => void;
  onOpenTask: (id: string) => void;
  run: Run;
}) {
  const path = "bots/" + urlId(b.id);
  const recentLedger = (b.creditLedger || []).slice(0, 6);
  const engName = engineLabel(b.backend?.type, b.backend?.preset);
  return (
    <Modal title={b.name} close={close}>
      <div className="bot-detail-body">
        <div className="flex items-center gap-3">
          <Avatar name={b.name} src={resolveBotAvatarUrl(b)} large />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <strong>{roles[b.role]}</strong>
              <span
                className={
                  "team-engine-badge" +
                  (b.backend?.type === "acp-stdio" ? " acp" : "")
                }
              >
                {engName}
              </span>
            </div>
            <small>
              信用 {b.creditScore} · 已完成 {b.stats.completed} 项
              {b.creditScore >= 100 ? " · 近期稳定" : ""}
            </small>
          </div>
          {busyTask ? (
            <button
              type="button"
              className="team-busy-pill"
              onClick={() => {
                close();
                onOpenTask(busyTask.taskId);
              }}
            >
              <span className="team-busy-dot" />
              进行中
            </button>
          ) : (
            <span className="team-status-tag">
              {b.enabled ? "空闲" : "已停用"}
            </span>
          )}
        </div>

        <p className="bot-detail-desc">{b.description}</p>

        <dl className="bot-detail-kv">
          <dt>擅长任务</dt>
          <dd>{b.supportedTaskTypes.map((k) => modes[k]).join(" · ")}</dd>
          <dt>工具权限</dt>
          <dd>{summarizeBotTools(b.tools)}</dd>
          {b.antiScope && (
            <>
              <dt>能力边界</dt>
              <dd>{b.antiScope}</dd>
            </>
          )}
          {b.tags.length > 0 && (
            <>
              <dt>能力标签</dt>
              <dd>{b.tags.join("、")}</dd>
            </>
          )}
          {b.backend?.type === "acp-stdio" && b.backend.command && (
            <>
              <dt>启动命令</dt>
              <dd className="bot-detail-mono">
                {[b.backend.command, ...(b.backend.args || [])].join(" ")}
              </dd>
            </>
          )}
          {b.backend?.type === "pi-remote" && b.backend.remoteUrl && (
            <>
              <dt>服务地址</dt>
              <dd className="bot-detail-mono">{b.backend.remoteUrl}</dd>
            </>
          )}
        </dl>

        {recentLedger.length > 0 && (
          <div className="bot-detail-ledger">
            <span className="form-label">最近信用记录</span>
            <div className="credit-ledger">
              {recentLedger.map((entry) => (
                <div key={entry.id} className="credit-ledger-row">
                  <span
                    className={
                      entry.delta >= 0
                        ? "credit-delta plus"
                        : "credit-delta minus"
                    }
                  >
                    {entry.delta >= 0 ? `+${entry.delta}` : entry.delta}
                  </span>
                  <span
                    className="credit-ledger-title"
                    title={entry.reason}
                  >
                    {entry.taskTitle || entry.reason}
                  </span>
                  <time dateTime={entry.ts} title={fullTime(entry.ts)}>
                    {time(entry.ts)}
                  </time>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="actions bot-detail-actions">
          {!b.builtin && (
            <button
              type="button"
              className="danger mr-auto"
              onClick={() => {
                if (confirm("确定删除同事 " + b.name + "？"))
                  void run(async () => {
                    await api(path, undefined, "DELETE");
                    close();
                  }, "已删除");
              }}
            >
              删除同事
            </button>
          )}
          {b.creditScore < 100 && (
            <Action
              onClick={() => {
                if (confirm("确认恢复该同事信用至 100 分？"))
                  void run(() => api(path + "/recover", {}), "已恢复");
              }}
            >
              恢复信用
            </Action>
          )}
          <Action
            primary
            onClick={() => {
              close();
              onEdit();
            }}
          >
            编辑配置
          </Action>
        </div>
      </div>
    </Modal>
  );
}

export function Team({
  data,
  query,
  run,
  busy,
  open,
  viewMode: controlledViewMode,
  onViewModeChange,
  selectedBotId,
  onSelectBot,
  onOpenEnvSetup,
  onQuickStart,
}: Props & {
  viewMode?: "office" | "cards";
  onViewModeChange?: (mode: "office" | "cards") => void;
  selectedBotId?: string;
  onSelectBot?: (botId: string) => void;
  onOpenEnvSetup?: () => void;
  onQuickStart?: (mode: "prd-review" | "code-and-verify") => void;
}) {
  const [edit, set] = useState<Bot | null>();
  const [detail, setDetail] = useState<Bot | null>();
  const [localViewMode, setLocalViewMode] = useState<"office" | "cards">(() => {
    try {
      return localStorage.getItem("pi-workbench-team-view") === "cards"
        ? "cards"
        : "office";
    } catch {
      return "office";
    }
  });
  const viewMode = controlledViewMode ?? localViewMode;
  const switchView = (next: "office" | "cards") => {
    if (onViewModeChange) {
      onViewModeChange(next);
    } else {
      setLocalViewMode(next);
      try {
        localStorage.setItem("pi-workbench-team-view", next);
      } catch {
        // 忽略受限环境写入失败
      }
    }
  };
  const bots = data.bots.filter((b) =>
    match(query, b.name, b.id, b.tags, b.description),
  );
  const officeBots = bots.filter((b) => b.enabled);
  const runningTasks = data.tasks.filter((t) => t.status === "RUNNING");
  const enabledCount = data.bots.filter((b) => b.enabled).length;
  const acpCount = data.bots.filter(
    (b) => b.enabled && b.backend?.type === "acp-stdio",
  ).length;
  const officeStatuses = data.bots
    .filter((b) => b.enabled)
    .map((b) => resolveBotOfficeStatus(b, data.tasks));
  const workingCount = officeStatuses.filter((s) => s.state === "work").length;
  const waitingCount = officeStatuses.filter((s) => s.state === "wait").length;
  return (
    <>
      <div className="heading">
        <div>
          <h1>AI 同事</h1>
          {viewMode === "office" ? (
            <p className="team-subhead">
              {enabledCount} 位在岗
              {acpCount > 0 ? ` · ${acpCount} 位本地 ACP` : " · 内置引擎"} · 点人物查看详情 / 派活
              <span className="office-legend" aria-label="状态图例">
                <span className="office-legend-item">
                  <i className="office-legend-dot work" />
                  干活中{workingCount > 0 ? ` ${workingCount}` : ""}
                </span>
                <span className="office-legend-item">
                  <i className="office-legend-dot wait" />
                  等你决策{waitingCount > 0 ? ` ${waitingCount}` : ""}
                </span>
                <span className="office-legend-item">
                  <i className="office-legend-dot idle" />
                  空闲
                </span>
              </span>
            </p>
          ) : (
            <p className="team-subhead">
              共 {data.bots.length} 位同事 · {enabledCount} 位已启用
              {acpCount > 0 ? ` · ${acpCount} 位本地 ACP` : ""} ·{" "}
              {workingCount > 0 ? `${workingCount} 位进行中` : "全部空闲"}
            </p>
          )}
        </div>
        <div className="team-heading-ops">
          <div
            className="team-view-toggle"
            role="tablist"
            aria-label="AI 同事视图切换"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "office"}
              className={viewMode === "office" ? "on" : ""}
              onClick={() => switchView("office")}
            >
              办公室视图
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "cards"}
              className={viewMode === "cards" ? "on" : ""}
              onClick={() => switchView("cards")}
            >
              卡片视图
            </button>
          </div>
          {onOpenEnvSetup && (
            <Action
              icon={<SlidersHorizontal size={14} />}
              onClick={onOpenEnvSetup}
            >
              环境
            </Action>
          )}
          <Action primary icon={<Plus size={15} />} onClick={() => set(null)}>
            添加
          </Action>
        </div>
      </div>
      {viewMode === "office" && (onQuickStart || (onOpenEnvSetup && acpCount === 0)) && (
        <div className="office-quickstart-bar" aria-label="快速开跑">
          {onOpenEnvSetup && acpCount === 0 && (
            <button
              type="button"
              className="office-qs-pill env"
              onClick={onOpenEnvSetup}
            >
              <SlidersHorizontal size={14} />
              一键连接本机 Codex / Antigravity
            </button>
          )}
          {onQuickStart && (
            <>
              <button
                type="button"
                className="office-qs-pill"
                onClick={() => onQuickStart("prd-review")}
              >
                <FileSearch size={14} />
                评审一份需求文档
                <small>只读</small>
              </button>
              <button
                type="button"
                className="office-qs-pill"
                onClick={() => onQuickStart("code-and-verify")}
              >
                <Bug size={14} />
                修完一个 Bug 并验收
                <small>含复核</small>
              </button>
            </>
          )}
        </div>
      )}
      {viewMode === "office" ? (
        officeBots.length ? (
          <OfficeView
            bots={bots}
            tasks={data.tasks}
            selectedBotId={selectedBotId}
            onSelectBot={(id) => onSelectBot?.(id)}
          />
        ) : (
          <Empty>暂无已启用的 AI 同事，请切到卡片视图启用</Empty>
        )
      ) : (
      <div className="cards">
        {bots.map((b) => {
          const path = "bots/" + urlId(b.id);
          const busyTask = runningTasks.find(
            (t) => (t.activeBotId || t.assignedBotId) === b.id,
          );
          const engName = engineLabel(b.backend?.type, b.backend?.preset);
          const isAcp = b.backend?.type === "acp-stdio";
          return (
            <article className="sheet team-card" key={b.id}>
              <div className="flex items-center gap-3 min-w-0">
                <Avatar
                  name={b.name}
                  src={resolveBotAvatarUrl(b)}
                  large
                />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate">{b.name}</h3>
                  <div className="team-role-row">
                    <small>{roles[b.role]}</small>
                    <span
                      className={"team-engine-badge" + (isAcp ? " acp" : "")}
                      title={
                        isAcp
                          ? "通过本地 ACP Agent CLI 执行"
                          : "使用当前系统内置引擎"
                      }
                    >
                      {engName}
                    </span>
                  </div>
                </div>
                {busyTask ? (
                  <button
                    type="button"
                    className="team-busy-pill"
                    title={title(busyTask)}
                    onClick={() => open(busyTask.taskId)}
                  >
                    <span className="team-busy-dot" />
                    进行中
                  </button>
                ) : (
                  <span className="team-status-tag">
                    {b.enabled ? "空闲" : "已停用"}
                  </span>
                )}
              </div>
              <p className="team-desc" title={b.description}>
                {b.description}
              </p>
              <div className="team-caps">
                {b.supportedTaskTypes
                  .slice(0, 3)
                  .map((k) => modes[k])
                  .join(" · ")}
              </div>
              <div className="team-credit-head">
                <span>
                  信用 {b.creditScore} · 已完成 {b.stats.completed} 项
                  {b.creditScore >= 100 ? "，近期稳定" : ""}
                </span>
                {b.creditScore < 100 && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      if (confirm("确认恢复该同事信用至 100 分？"))
                        void run(() => api(path + "/recover", {}), "已恢复");
                    }}
                  >
                    恢复信用
                  </button>
                )}
              </div>
              <div className="team-card-foot">
                <button
                  type="button"
                  className="team-text-btn"
                  onClick={() => setDetail(b)}
                >
                  详情
                </button>
                <div className="team-card-ops">
                  <button
                    type="button"
                    className="team-text-btn"
                    onClick={() =>
                      run(
                        () => api(path, { enabled: !b.enabled }, "PATCH"),
                        "状态已更新",
                      )
                    }
                  >
                    {b.enabled ? "停用" : "启用"}
                  </button>
                  <button
                    type="button"
                    className="team-text-btn"
                    onClick={() => set(b)}
                  >
                    编辑
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
      )}
      {viewMode === "cards" && !bots.length && <Empty>暂无匹配的 AI 同事</Empty>}
      {detail && (
        <BotDetailModal
          bot={data.bots.find((x) => x.id === detail.id) || detail}
          busyTask={runningTasks.find(
            (t) => (t.activeBotId || t.assignedBotId) === detail.id,
          )}
          close={() => setDetail(null)}
          onEdit={() => set(detail)}
          onOpenTask={open}
          run={run}
        />
      )}
      {edit !== undefined && (
        <BotForm
          bot={edit || undefined}
          close={() => set(undefined)}
          data={data}
          busy={busy}
          run={run}
        />
      )}
    </>
  );
}
export function Memory({ data, query, run, busy }: Props) {
  const [tab, change] = useState("全部"),
    [adding, add] = useState(false),
    [scope, select] = useState("team"),
    [kind, setKind] = useState("static");
  const botName = (id?: string) =>
    id ? data.bots.find((b) => b.id === id)?.name || id : "共享记忆";
  const list =
    data.memories?.memories
      .filter(
        (m) =>
          (tab === "全部" || scopeNames[m.scope] === tab) &&
          match(query, m.content, m.tags, m.projectLabel, m.botId),
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned)) || [];
  return (
    <>
      <div className="heading">
        <h1>团队记忆</h1>
        <Action primary icon={<Plus size={16} />} onClick={() => add(true)}>
          新增记忆
        </Action>
      </div>
      <Tabs
        items={["全部", ...Object.values(scopeNames)]}
        active={tab}
        change={change}
      />
      <div className="cards">
        {list.map((m) => {
          const path = "memories/" + urlId(m.id);
          return (
            <article className="sheet" key={m.id}>
              <h3>
                {m.pinned && <Pin size={15} />} {scopeNames[m.scope]} ·{" "}
                {m.projectLabel || botName(m.botId)}
              </h3>
              <p>{m.content}</p>
              {m.tags.length > 0 && <small>{m.tags.join(" · ")}</small>}
              <div className="actions">
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    if (confirm("确认删除记忆？"))
                      void run(() => api(path, undefined, "DELETE"), "已删除");
                  }}
                >
                  删除
                </button>
                <Action
                  onClick={() =>
                    run(
                      () => api(path, { pinned: !m.pinned }, "PATCH"),
                      "已更新",
                    )
                  }
                >
                  {m.pinned ? "取消置顶" : "置顶"}
                </Action>
              </div>
            </article>
          );
        })}
      </div>
      {!list.length && <Empty>暂无记忆</Empty>}
      {adding && (
        <Modal title="新增记忆" close={() => add(false)}>
          <Form
            busy={busy}
            save={(f) =>
              run(async () => {
                await api("memories", {
                  ...Object.fromEntries(f),
                  scope,
                  kind,
                  pinned: f.has("pinned"),
                  mode: f.has("extract") ? "extract" : "manual",
                });
                add(false);
              }, "记忆已保存")
            }
          >
            <div className="form-field">
              <span className="form-label">范围</span>
              <Select
                variant="field"
                ariaLabel="记忆范围"
                value={scope}
                onChange={select}
                options={Object.entries(scopeNames).map(([k, v]) => ({
                  value: k,
                  label: v,
                }))}
              />
            </div>
            {scope === "bot" && <BotSelect data={data} />}
            {scope === "project" && (
              <Field name="projectLabel" required label="项目名称 *" />
            )}
            <Field name="content" label="记忆内容 *" required area={4} />
            <details className="form-advanced">
              <summary>高级设置</summary>
              <div className="form-field">
                <span className="form-label">类型</span>
                <Select
                  name="kind"
                  variant="field"
                  ariaLabel="记忆类型"
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: "static", label: "长期偏好" },
                    { value: "dynamic", label: "动态信息" },
                    { value: "lesson", label: "经验教训" },
                  ]}
                />
              </div>
              <Field name="tags" label="标签" />
              <label>
                <input type="checkbox" name="pinned" /> 置顶
              </label>
              <label>
                <input type="checkbox" name="extract" /> 自动提炼合并
              </label>
            </details>
          </Form>
        </Modal>
      )}
    </>
  );
}
export function Market({ data, query, run, busy }: Props) {
  const [adding, add] = useState(false),
    [tab, change] = useState("全部同事");
  const list =
    data.marketplace?.packages.filter(
      (p) =>
        match(query, p.name, p.summary, p.department) &&
        (tab === "全部同事" || !!p.installedBotId),
    ) || [];
  const prs =
    data.marketplace?.experiencePrs.filter((p) =>
      match(query, p.packageName, p.summary),
    ) || [];
  return (
    <>
      <div className="heading">
        <h1>同事市场</h1>
        <Action primary onClick={() => add(true)}>
          打包发布
        </Action>
      </div>
      <Tabs
        items={["全部同事", "已安装", "经验提案"]}
        active={tab}
        change={change}
      />
      {tab === "经验提案" ? (
        <div className="cards">
          {prs.map((p) => (
            <article className="sheet" key={p.prId}>
              <h3>
                {p.packageName} · {prStatusLabel(p.status)}
              </h3>
              <p>{p.summary}</p>
              {p.items.map((x) => (
                <p key={x.rawMemoryId}>{x.sanitizedContent}</p>
              ))}
              {p.status === "pending" && (
                <div className="actions">
                  {["reject", "merge"].map((d) => (
                    <Action
                      key={d}
                      onClick={() => {
                        if (confirm("确认处理该提案？"))
                          void run(
                            () =>
                              api(
                                "marketplace/experience-prs/" +
                                  urlId(p.prId) +
                                  "/review",
                                { decision: d },
                              ),
                            "提案已处理",
                          );
                      }}
                    >
                      {d === "reject" ? "驳回" : "合入并发布新版"}
                    </Action>
                  ))}
                </div>
              )}
            </article>
          ))}
          {!prs.length && <Empty>暂无经验提案</Empty>}
        </div>
      ) : (
        <div className="cards">
          {list.map((p) => {
            const id = urlId(p.packageId),
              bot = p.installedBotId;
            const installedBot = bot
              ? data.bots.find((x) => x.id === bot)
              : undefined;
            return (
              <article className="sheet" key={id}>
                <div className="flex gap-3 items-center">
                  <Avatar
                    name={p.name}
                    src={
                      installedBot
                        ? resolveBotAvatarUrl(installedBot)
                        : resolvePresetAvatarBySeed(p.name)
                    }
                    large
                  />
                  <h3>{p.name}</h3>
                </div>
                <small>
                  {p.department} · {p.author} · v{p.latestVersion}
                </small>
                <p className="team-desc" title={p.summary}>
                  {p.summary}
                </p>
                {p.useCases && p.useCases.length > 0 && (
                  <small>{p.useCases.join(" · ")}</small>
                )}
                <details>
                  <summary>版本记录</summary>
                  {p.versions.map((v) => (
                    <p key={v.version}>
                      {v.version}　{v.changelog}
                    </p>
                  ))}
                </details>
                <div className="actions">
                  {bot ? (
                    <>
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          run(async () => {
                            const { bundle } = await api<{
                              bundle: { packageId: string; version: string };
                            }>(
                              "marketplace/export/" + urlId(bot),
                              undefined,
                              "GET",
                            );
                            const link = document.createElement("a");
                            link.href = URL.createObjectURL(
                              new Blob([JSON.stringify(bundle, null, 2)], {
                                type: "application/json",
                              }),
                            );
                            link.download =
                              bundle.packageId +
                              "-v" +
                              bundle.version +
                              ".colleague.json";
                            link.click();
                            setTimeout(
                              () => URL.revokeObjectURL(link.href),
                              1000,
                            );
                          })
                        }
                      >
                        导出
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          if (confirm("确认提炼并提交脱敏经验提案？"))
                            void run(
                              () =>
                                api("marketplace/experience-prs", {
                                  botId: bot,
                                  useLlmSanitize: true,
                                }),
                              "提案已提交",
                            );
                        }}
                      >
                        提交经验
                      </button>
                      {p.hasUpdate ? (
                        <Action
                          onClick={() =>
                            run(
                              () =>
                                api("marketplace/upgrade/" + urlId(bot), {}),
                              "已升级",
                            )
                          }
                        >
                          升级
                        </Action>
                      ) : (
                        <small>已安装</small>
                      )}
                    </>
                  ) : (
                    <Action
                      primary
                      onClick={() =>
                        run(
                          () =>
                            api("marketplace/install", {
                              packageId: p.packageId,
                            }),
                          "已安装",
                        )
                      }
                    >
                      安装同事
                    </Action>
                  )}
                </div>
              </article>
            );
          })}
          {!list.length && <Empty>暂无可用同事包</Empty>}
        </div>
      )}
      {adding && (
        <Modal title="打包发布 AI 同事" close={() => add(false)}>
          <Form
            busy={busy}
            submit="发布"
            save={(f) =>
              run(async () => {
                await api("marketplace/publish", {
                  ...Object.fromEntries(f),
                  includePersonalMemories: f.has("personal"),
                  useLlmSanitize: false,
                });
                add(false);
              }, "已发布")
            }
          >
            <BotSelect data={data} />
            <Field name="changelog" label="更新说明" area={3} placeholder="选填，说明版本亮点" />
            <details className="form-advanced">
              <summary>高级设置</summary>
              <Field name="department" label="部门" placeholder="选填" />
              <Field name="author" label="作者" placeholder="选填" />
              <label>
                <input name="personal" type="checkbox" />{" "}
                包含个人记忆，请先确认内容可共享
              </label>
            </details>
          </Form>
        </Modal>
      )}
    </>
  );
}
export function Stream({ data, query, open }: Props) {
  const botName = (id?: string) =>
    id ? data.bots.find((b) => b.id === id)?.name || id : "系统";
  const events = data.tasks
    .flatMap((t) => (t.steps || []).map((step) => ({ step, t })))
    .filter(({ step, t }) =>
      match(query, step.title, title(t), step.botId, botName(step.botId)),
    )
    .sort((a, b) => b.step.ts.localeCompare(a.step.ts));
  return (
    <>
      <div className="heading">
        <h1>执行动态</h1>
      </div>
      <div className="stream-list">
        {events.slice(0, 200).map(({ step: s, t }) => (
          <button
            className="event"
            key={t.taskId + s.id}
            onClick={() => open(t.taskId)}
          >
            <span className="stream-icon" aria-hidden="true">
              <Activity size={16} />
            </span>
            <span className="min-w-0">
              <strong>{s.title}</strong>
              <small className="block truncate">
                {title(t)} · {botName(s.botId)} · {stepStatusLabel(s.status)}
              </small>
            </span>
            <time dateTime={s.ts} title={fullTime(s.ts)}>
              {time(s.ts)}
            </time>
          </button>
        ))}
        {!events.length && <Empty>暂无执行动态</Empty>}
      </div>
    </>
  );
}
