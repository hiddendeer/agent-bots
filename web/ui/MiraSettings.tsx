import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot as BotIcon,
  Cpu,
  FolderOpen,
  Gauge,
  Info,
  Palette,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  backendModeLabel,
  engineStatus,
  healthLabel,
  useEngineDetection,
  type Data,
  type Project,
  type Run,
} from "./data";
import { DesktopDoctor } from "./DesktopDoctor";
import { applyThemePref, getBotDisplayTitle, saveThemePref, type ThemePref } from "./personas";
import { projectLabel } from "./squads";

export type SettingsTab =
  | "agents"
  | "models"
  | "usage"
  | "spaces"
  | "appearance"
  | "diagnostics"
  | "about";

const NAV_ITEMS: { id: SettingsTab; label: string; keywords: string; icon: typeof BotIcon }[] = [
  { id: "agents", label: "智能体", keywords: "同事 角色 在岗 停用 添加", icon: BotIcon },
  { id: "models", label: "模型与引擎", keywords: "模型 api codex claude gemini acp 内置引擎 连接", icon: Cpu },
  { id: "usage", label: "额度与用量", keywords: "额度 用量 统计 任务数 通道", icon: Gauge },
  { id: "spaces", label: "空间", keywords: "项目 目录 文件夹 协作空间", icon: FolderOpen },
  { id: "appearance", label: "外观与语言", keywords: "主题 浅色 深色 跟随系统 语言 字号", icon: Palette },
  { id: "diagnostics", label: "诊断与状态", keywords: "doctor 检查 环境 端口 健康", icon: Activity },
  { id: "about", label: "应用与更新", keywords: "版本 关于 更新 guse 数据位置", icon: Info },
];

export function MiraSettings({
  open,
  initialTab = "appearance",
  data,
  themePref,
  onChangeTheme,
  onClose,
  onAddBot,
  onOpenEnvSetup,
  onAddProject,
  onEditProject,
  onOpenProject,
  readOnly,
  run,
}: {
  open: boolean;
  initialTab?: SettingsTab;
  data: Data;
  themePref: ThemePref;
  onChangeTheme: (pref: ThemePref) => void;
  onClose: () => void;
  onAddBot: () => void;
  onOpenEnvSetup: () => void;
  onAddProject: () => void;
  onEditProject: (p: Project) => void;
  onOpenProject: (p: Project) => void;
  readOnly: boolean;
  run: Run;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [query, setQuery] = useState("");
  const { engines, checking, refresh } = useEngineDetection(open && tab === "models");

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setQuery("");
    }
  }, [open, initialTab]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  // Fallback light-dismiss for engines without <dialog closedby>
  useEffect(() => {
    const el = ref.current;
    if (!el || "closedBy" in HTMLDialogElement.prototype) return;
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) onClose();
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const filteredNav = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return NAV_ITEMS;
    return NAV_ITEMS.filter((item) =>
      `${item.label} ${item.keywords}`.toLowerCase().includes(q),
    );
  }, [query]);

  useEffect(() => {
    if (filteredNav.length && !filteredNav.some((i) => i.id === tab)) {
      setTab(filteredNav[0].id);
    }
  }, [filteredNav, tab]);

  const activeNav = NAV_ITEMS.find((i) => i.id === tab) || NAV_ITEMS[0];
  const enabledBots = data.bots.filter((b) => b.enabled);
  const disabledBots = data.bots.filter((b) => !b.enabled);
  const doneCount = data.tasks.filter((t) => t.status === "DONE").length;
  const activeTaskCount = data.tasks.filter((t) =>
    ["RUNNING", "QUEUED", "IN_REVIEW"].includes(t.status),
  ).length;
  const systemDark =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;

  function pickTheme(next: ThemePref) {
    onChangeTheme(next);
    saveThemePref(next);
    applyThemePref(next);
  }

  return (
    <dialog
      ref={ref}
      className="m-settings-dialog"
      aria-labelledby="m-settings-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      {...({ closedby: "any" } as Record<string, unknown>)}
    >
      <div className="m-set-side">
        <div className="m-set-search">
          <Search />
          <input
            type="search"
            aria-label="搜索设置项"
            placeholder="搜索设置…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                if (query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                } else {
                  e.preventDefault();
                  onClose();
                }
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="m-search-clear"
              aria-label="清除搜索"
              onClick={() => setQuery("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
        {filteredNav.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className={"m-set-nav" + (tab === item.id ? " on" : "")}
              onClick={() => setTab(item.id)}
            >
              <Icon />
              <span>{item.label}</span>
            </button>
          );
        })}
        {!filteredNav.length && (
          <small style={{ padding: "8px 11px", color: "var(--m-weak)" }}>
            没有匹配的设置项
          </small>
        )}
      </div>

      <div className="m-set-body">
        <div className="m-set-hd">
          <h1 id="m-settings-title">{activeNav.label}</h1>
          <button
            type="button"
            className="m-icon-btn"
            aria-label="关闭设置"
            onClick={onClose}
          >
            <X />
          </button>
        </div>

        <div className="m-set-content">
          {tab === "agents" && (
            <div className="m-set-group">
              <h4>当前团队</h4>
              <div className="m-set-item">
                <div>
                  <strong>{enabledBots.length} 位 AI 同事在岗</strong>
                  <small>
                    {disabledBots.length > 0
                      ? `另有 ${disabledBots.length} 位已停用（${disabledBots.map((b) => getBotDisplayTitle(b).displayName).join("、")}）`
                      : "全部同事均已启用，随时可以派活或私信"}
                  </small>
                </div>
                <button
                  type="button"
                  className="m-btn sm"
                  disabled={readOnly}
                  onClick={() => {
                    onClose();
                    onAddBot();
                  }}
                >
                  添加同事
                </button>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>协作规则</strong>
                  <small>
                    派活、跟进度可以直接找对应同事或发话题讨论；涉及改代码或关键决策前，系统会交给你拍板确认。
                  </small>
                </div>
              </div>
            </div>
          )}

          {tab === "models" && (
            <>
              <div className="m-set-group">
                <h4>默认模型</h4>
                <div className="m-set-item">
                  <div>
                    <strong>{data.overview?.service?.model || data.overview?.service?.primaryModel || "内置引擎"}</strong>
                    <small>
                      通道状态：{healthLabel(data.health?.status)} · 运行模式：{backendModeLabel(data.backendMode)}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="m-btn ghost sm"
                    disabled={readOnly}
                    onClick={() => {
                      onClose();
                      onOpenEnvSetup();
                    }}
                  >
                    配置本机引擎
                  </button>
                </div>
              </div>
              <div className="m-set-group">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <h4>本机已检测到的引擎</h4>
                  <button
                    type="button"
                    className="m-text-link"
                    style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                    disabled={checking}
                    onClick={refresh}
                  >
                    <RefreshCw size={12} className={checking ? "spin" : undefined} />
                    {checking ? "检测中…" : "重新检测"}
                  </button>
                </div>
                {checking && !engines.length && (
                  <small style={{ color: "var(--m-weak)" }}>正在检测本机可用引擎…</small>
                )}
                {engines.map((e) => (
                  <div className="m-set-item" key={e.id}>
                    <div>
                      <strong>{e.id}</strong>
                      <small>{engineStatus(e)}</small>
                    </div>
                    <span className={"m-status-pill" + (e.available ? " running" : "")}>
                      {e.available ? "可用" : "未就绪"}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "usage" && (
            <div className="m-set-group">
              <h4>当前用量概览</h4>
              <div className="m-set-item">
                <div>
                  <strong>计费方式</strong>
                  <small>
                    由你本机配置的模型接口或已登录的 CLI 引擎直接结算，Guse 不额外扣费。
                  </small>
                </div>
                <span className="m-status-pill running">
                  {healthLabel(data.health?.status)}
                </span>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>累计任务记录</strong>
                  <small>
                    已完成 {doneCount} 项 · 当前活跃 {activeTaskCount} 项 · 共 {data.tasks.length} 项记录
                  </small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>沉淀资料与记忆</strong>
                  <small>
                    共 {data.memories?.memories?.length || 0} 条长期记忆 · {data.topics.length} 个讨论话题
                  </small>
                </div>
              </div>
            </div>
          )}

          {tab === "spaces" && (
            <div className="m-set-group">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <h4>已关联项目空间（{data.projects.length}）</h4>
                <button
                  type="button"
                  className="m-btn sm"
                  disabled={readOnly}
                  onClick={() => {
                    onClose();
                    onAddProject();
                  }}
                >
                  关联本地项目
                </button>
              </div>
              {!data.projects.length ? (
                <div className="m-set-item">
                  <div>
                    <strong>这台电脑还没关联项目空间</strong>
                    <small>关联本地文件夹后，就能把项目分配给 AI 同事并直接派活。</small>
                  </div>
                </div>
              ) : (
                data.projects.map((p) => (
                  <div className="m-set-item" key={p.id}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{projectLabel(p, data.projects)}</strong>
                      <small style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {p.rootPath} · {p.members.length} 位成员
                      </small>
                    </div>
                    <div style={{ display: "flex", gap: 6, flex: "none" }}>
                      <button
                        type="button"
                        className="m-btn ghost sm"
                        onClick={() => onOpenProject(p)}
                      >
                        打开目录
                      </button>
                      <button
                        type="button"
                        className="m-btn ghost sm"
                        disabled={readOnly}
                        onClick={() => {
                          onClose();
                          onEditProject(p);
                        }}
                      >
                        编辑
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "appearance" && (
            <>
              <div className="m-set-group">
                <h4>主题</h4>
                <div className="m-theme-grid" role="radiogroup" aria-label="界面主题">
                  {(
                    [
                      { id: "light", label: "浅色", cls: "light" },
                      { id: "dark", label: "深色", cls: "dark" },
                      { id: "system", label: "跟随系统", cls: "system" },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={themePref === t.id}
                      className={"m-theme-card" + (themePref === t.id ? " on" : "")}
                      onClick={() => pickTheme(t.id)}
                    >
                      <span className={"m-theme-preview " + t.cls}>
                        <i />
                      </span>
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
                <small style={{ color: "var(--m-weak)" }}>
                  当前系统偏好：{systemDark ? "深色" : "浅色"}
                </small>
              </div>
              <div className="m-set-group">
                <h4>语言与排版</h4>
                <div className="m-set-item">
                  <div>
                    <strong>界面语言</strong>
                    <small>简体中文</small>
                  </div>
                  <span className="m-card-tag">默认</span>
                </div>
                <div className="m-set-item">
                  <div>
                    <strong>界面字号与动效</strong>
                    <small>标准字阶 · 克制过渡动效</small>
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === "diagnostics" && (
            <div className="m-set-group">
              <h4>本机运行状态</h4>
              <DesktopDoctor />
              <div className="m-set-item">
                <div>
                  <strong>服务连接</strong>
                  <small>
                    {backendModeLabel(data.backendMode)} · {data.sync} · 通道{healthLabel(data.health?.status)}
                  </small>
                </div>
                <button
                  type="button"
                  className="m-btn ghost sm"
                  onClick={() => void run(() => fetch("/api/health/probe", { method: "POST" }), "已完成通道探测")}
                >
                  重新探测
                </button>
              </div>
            </div>
          )}

          {tab === "about" && (
            <div className="m-set-group">
              <h4>关于 Guse</h4>
                <div className="m-set-item">
                  <div>
                    <strong>Guse 桌面工作台</strong>
                    <small>版本 0.2.0</small>
                  </div>
                </div>
              <div className="m-set-item">
                <div>
                  <strong>本地数据与状态</strong>
                  <small>
                    项目、同事、对话与任务均保存在本机工作目录，不上传云端。
                  </small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>后端模式</strong>
                  <small>
                    {backendModeLabel(data.backendMode)}（{data.sync}）
                  </small>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
