import { useState } from "react";
import { CircleCheck, CircleX, FolderOpen, RefreshCw, ShieldCheck, Wrench } from "lucide-react";
import { api, engineStatus, useEngineDetection, urlId, type Bot, type Data, type Run } from "./data";
import { Action, Modal } from "./kit";

interface EngineChoice {
  id: string;
  label: string;
  command: string;
  args: string[];
  note: string;
  builtin?: boolean;
}

const DEFAULT_CHOICES: readonly EngineChoice[] = [
  {
    id: "codex-acp",
    label: "Codex CLI",
    command: "npx",
    args: ["-y", "--package=@agentclientprotocol/codex-acp@^2.16.0", "--", "codex-acp"],
    note: "连接本机已登录的 Codex；如已安装全局 codex-acp 会自动直连",
  },
  {
    id: "agy-acp",
    label: "Antigravity",
    command: "agy",
    args: ["acp"],
    note: "连接本机已登录的 Antigravity CLI（agy acp）",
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
    note: "通过本机 OpenCode 启动 ACP 服务",
  },
  {
    id: "pi-acp",
    label: "Pi CLI",
    command: "npx",
    args: ["-y", "--package=pi-acp@^0.0.36", "--", "pi-acp"],
    note: "需本机已安装 pi CLI",
  },
  {
    id: "pi-sdk",
    label: "内置引擎",
    command: "",
    args: [],
    note: "回退使用系统配置的 API 模型（无需本地 CLI）",
    builtin: true,
  },
];

export function EnvSetupModal({
  data,
  currentProjectDir,
  busy,
  readOnly,
  run,
  onSaveProjectDir,
  close,
}: {
  data: Data;
  currentProjectDir: string;
  busy: boolean;
  readOnly: boolean;
  run: Run;
  onSaveProjectDir: (dir: string) => void;
  close: () => void;
}) {
  const { engines, checking, error, refresh } = useEngineDetection(true);
  const [selected, setSelected] = useState("");
  const [override, setOverride] = useState<{ command: string; args: string }>();
  const preferred = engines.find(e => e.source === "local") ||
    engines.find(e => e.source === "cache") ||
    engines.find(e => e.source === "cli" && e.available) ||
    engines.find(e => e.available);
  const selectedId = selected || preferred?.id || "codex-acp";
  const choice = DEFAULT_CHOICES.find(c => c.id === selectedId) || DEFAULT_CHOICES[0];
  const detectedChoice = engines.find(e => e.id === selectedId);
  const command = override?.command ?? detectedChoice?.command ?? choice.command;
  const argsText = override?.args ?? (detectedChoice?.args ?? choice.args).join(" ");
  const [projectDir, setProjectDir] = useState(currentProjectDir);
  const [probeState, setProbeState] = useState<"idle" | "pending" | "ok" | "err">("idle");
  const [probeMsg, setProbeMsg] = useState("");

  const enabledBots = data.bots.filter((b) => b.enabled);
  const readonlyBots = enabledBots.filter(
    (b) => !b.tools.some((t) => t === "edit" || t === "write" || t === "bash"),
  );
  const writeBots = enabledBots.filter((b) =>
    b.tools.some((t) => t === "edit" || t === "write" || t === "bash"),
  );

  function selectEngine(id: string) {
    setSelected(id);
    setOverride(undefined);
    setProbeState("idle");
    setProbeMsg("");
  }

  function editCommand(command: string, args: string) {
    setSelected(selectedId);
    setOverride({ command, args });
    setProbeMsg("");
    setProbeState("idle");
  }

  function buildBackendPayload() {
    if (choice.builtin) return { type: "pi-sdk" as const };
    return {
      type: "acp-stdio" as const,
      preset: choice.id,
      command: command.trim(),
      args: argsText.trim().split(/\s+/).filter(Boolean),
      permissionMode: "auto_approve" as const,
    };
  }

  function testConnection() {
    if (choice.builtin || !command.trim()) return;
    setSelected(selectedId);
    void run(async () => {
      setProbeState("pending");
      setProbeMsg(command.trim() === "npx" ? "正在准备引擎并测试连接，首次下载最多等待 120 秒…" : "正在测试 ACP 连接…");
      try {
        await api("acp/probe", buildBackendPayload());
        setProbeState("ok");
        setProbeMsg("ACP 握手成功。实际执行仍需有效的模型授权。");
        if (command.trim() === "npx" && !override) refresh();
      } catch (e) {
        setProbeState("err");
        setProbeMsg(e instanceof Error ? e.message : "连接失败");
        throw e;
      }
    });
  }

  function applyToBots(scope: "all" | "dev") {
    if (readOnly) return;
    const targets: Bot[] =
      scope === "dev"
        ? enabledBots.filter((b) =>
            ["coder", "verifier", "reviewer"].includes(b.role),
          )
        : enabledBots;
    if (!targets.length) return;
    const trimmedDir = projectDir.trim();
    if (!choice.builtin && !command.trim()) {
      setProbeState("err");
      setProbeMsg("请先填写启动命令");
      return;
    }
    const backend = buildBackendPayload();
    void run(async () => {
      if (trimmedDir) onSaveProjectDir(trimmedDir);
      for (const b of targets) {
        await api("bots/" + urlId(b.id), { backend }, "PATCH");
      }
      close();
    }, `已将 ${targets.length} 位同事切换为「${choice.label}」${trimmedDir ? "并绑定项目" : ""}`);
  }

  return (
    <Modal title="本机工作环境（ACP · 项目）" wide close={close}>
      <div className="env-modal-body">
        <section className="env-sec" aria-label="第一步：选择本机执行引擎">
          <div className="env-sec-head">
            <strong>1. 选择本机 AI 引擎</strong>
            <button
              type="button"
              className="link env-refresh-btn"
              disabled={checking || busy}
              onClick={() => { setProbeMsg(""); setProbeState("idle"); refresh(); }}
            >
              <RefreshCw size={13} className={checking ? "spin" : undefined} />
              {checking ? "检测中…" : "重新检测"}
            </button>
          </div>
          <div className="env-engine-grid" role="radiogroup" aria-label="选择本机 AI 引擎">
            {DEFAULT_CHOICES.map((c) => {
              const detected = engines.find((e) => e.id === c.id);
              const active = selectedId === c.id;
              return (
                <button
                  type="button"
                  key={c.id}
                  role="radio"
                  aria-checked={active}
                  className={"env-engine-card" + (active ? " on" : "")}
                  disabled={busy || checking}
                  onClick={() => selectEngine(c.id)}
                >
                  <span className="env-engine-name">{c.label}</span>
                  {checking || !detected ? (
                    <span className="env-engine-badge neutral">{checking ? "检测中…" : "检测失败"}</span>
                  ) : (
                    <span className={"env-engine-badge " + (!detected.available ? "off" : detected.command === "npx" ? "neutral" : "ok")}>
                      {!detected.available ? <CircleX size={12} /> : detected.command !== "npx" && <CircleCheck size={12} />}
                      {engineStatus(detected)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {error && <p className="warning">自动检测失败，仍可手动设置。{error}</p>}
          <p className="env-note">{choice.note}{command === "npx" && "。首次连接将按需下载到 Guse 独立缓存，最多等待 120 秒。"}</p>
          {!choice.builtin && (
            <div className="env-cmd-box">
              <div className="env-cmd-row">
                <input
                  type="text"
                  aria-label="启动命令"
                  placeholder="启动命令，例如 codex-acp 或 agy"
                  value={command}
                  disabled={busy || checking}
                  onChange={(e) => editCommand(e.target.value, argsText)}
                />
                <input
                  type="text"
                  aria-label="启动参数"
                  placeholder="参数（可留空）"
                  value={argsText}
                  disabled={busy || checking}
                  onChange={(e) => editCommand(command, e.target.value)}
                />
                <Action
                  disabled={busy || checking || readOnly || !command.trim()}
                  onClick={testConnection}
                >
                  {probeState === "pending" ? "连接中…" : "测试连接"}
                </Action>
              </div>
              {probeMsg && (
                <p className={"env-probe-msg " + probeState}>{probeMsg}</p>
              )}
            </div>
          )}
        </section>

        <section className="env-sec" aria-label="第二步：关联本地项目">
          <div className="env-sec-head">
            <strong>2. 关联默认项目目录</strong>
          </div>
          <label className="env-dir-field">
            <FolderOpen size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder="例如：E:\projects\my-repo"
              value={projectDir}
              onChange={(e) => setProjectDir(e.target.value)}
            />
          </label>
          <p className="env-note">保存后会设为各小队的默认工作目录，派活时仍可随时切换其他目录。</p>
        </section>

        <section className="env-sec" aria-label="权限边界说明">
          <div className="env-sec-head">
            <strong>3. 同事权限边界</strong>
          </div>
          <div className="env-perm-list">
            <div className="env-perm-row">
              <ShieldCheck size={15} className="env-perm-ic ro" aria-hidden="true" />
              <span>
                <strong>只读（不改代码）</strong>：
                {readonlyBots.map((b) => b.name.replace(/\s*(?:bot|助手)$/i, "")).join("、") || "暂无"}
              </span>
            </div>
            <div className="env-perm-row">
              <Wrench size={15} className="env-perm-ic rw" aria-hidden="true" />
              <span>
                <strong>可改代码 / 跑检查</strong>：
                {writeBots.map((b) => b.name.replace(/\s*(?:bot|助手)$/i, "")).join("、") || "暂无"}
              </span>
            </div>
          </div>
        </section>

        {readOnly && (
          <p className="warning">
            只读预览模式暂不支持保存引擎配置，请切换到完整读写模式后操作。
          </p>
        )}

        <div className="actions env-actions">
          <button
            type="button"
            className="team-text-btn mr-auto"
            onClick={() => {
              const trimmed = projectDir.trim();
              if (trimmed) {
                onSaveProjectDir(trimmed);
                close();
              }
            }}
            disabled={!projectDir.trim()}
          >
            仅保存项目目录
          </button>
          <Action
            disabled={busy || checking || readOnly || !enabledBots.length}
            onClick={() => applyToBots("dev")}
          >
            仅应用到研发同事
          </Action>
          <Action
            primary
            disabled={busy || checking || readOnly || !enabledBots.length}
            onClick={() => applyToBots("all")}
          >
            应用到全部启用同事
          </Action>
        </div>
      </div>
    </Modal>
  );
}
