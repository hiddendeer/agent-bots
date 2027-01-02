import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot as BotIcon,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileText,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Grid2x2,
  HelpCircle,
  Inbox,
  LayoutGrid,
  List,
  ListPlus,
  MessageSquare,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Store,
  Trash2,
  Users,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import {
  api,
  backendModeLabel,
  fullTime,
  healthLabel,
  modes,
  time,
  title,
  urlId,
  useEngineDetection,
  type Bot,
  type Data,
  type Draft,
  type Project,
  type Run,
  type Task,
} from "./data";
import { Action, Field, Form, Modal, Select } from "./kit";
import { EnvSetupModal } from "./EnvSetupModal";
import { DesktopDoctor } from "./DesktopDoctor";
import { OfficeView } from "./OfficeView";
import { ProjectEditor, ProjectForm, desktopFolder, removeProject } from "./Projects";
import { BotForm, DEFAULT_ACP_PRESETS, roles } from "./Resources";
import { ArbitrationActions, Board } from "./Tasks";
import { BotAvatar, MiraDrawer, type DrawerPayload } from "./MiraDrawer";
import { MiraChat } from "./MiraChat";
import { MiraSettings, type SettingsTab } from "./MiraSettings";
import {
  ContractDrawerBody,
  SquadBlackboardMain,
  TeamListPane,
  type SquadTabId,
} from "./TeamBlackboard";
import { deriveSquadSummaries } from "./blackboard";
import {
  MARKET_INTENTS,
  MARKET_INTENT_META,
  applyThemePref,
  botMatchesMessage,
  classifyPackageIntent,
  extractLibraryArtifacts,
  getBotDisplayTime,
  getBotDisplayTitle,
  getBotPersonaGuide,
  getBotSortTimestamp,
  getUnifiedBotStatus,
  loadThemePref,
  plainSummaryText,
  type MarketIntent,
  type ThemePref,
} from "./personas";
import {
  SQUAD_PROJECTS_KEY,
  deriveSquads,
  engineLabel,
  isArbitrationTask,
  isDecisionTask,
  loadRecord,
  middleEllipsisPath,
  projectLabel,
  sortActiveTasks,
  summarizeTaskOneLiner,
  taskDotTone,
  taskShortStatus,
} from "./squads";
import { resolvePresetAvatarBySeed } from "./avatars";

export type NavSection = "msg" | "tasks" | "team" | "library" | "plugins";
type MsgTab = "all" | "dm" | "topic";
type TeamSub = "now" | "market" | "office" | "squads";
type MarketSeg = "intent" | "squads" | "single";
type LibSub = "all" | "artifacts" | "memories" | "spaces";
type PlugSub = "all" | "connectors" | "skills" | "extensions";
type ToolPop = "decisions" | "quick" | "status" | "help" | null;

const SQUAD_VALUE_DESC: Record<string, string> = {
  "squad-prd-rd-qa": "评审需求、拆开发任务、写测试用例",
  "squad-dev-verify": "写代码、修 Bug，改完自己跑验收",
  "squad-code-audit": "合并前只读把关，标出风险等级",
  "squad-specialists": "方案讨论、资料整理等临时协作",
};

const getSquadValueDesc = (sqId: string, defaultMode: keyof typeof modes) =>
  SQUAD_VALUE_DESC[sqId] || `${modes[defaultMode]}协作`;

const cleanPkgName = (s: string) =>
  (s || "").replace(/\s*(?:bot|助手)$/i, "").trim() || s;

const shortPkgLabel = (name: string) => {
  const clean = cleanPkgName(name);
  if (clean.length <= 5) return clean;
  if (/prd|需求评审/i.test(clean)) return "产品评审";
  if (/仓库|git/i.test(clean)) return "仓库管理";
  if (/安全|审计/i.test(clean)) return "安全审计";
  if (/储能.*架构|架构顾问/i.test(clean)) return "储能架构";
  if (/数据指标|数据分析/i.test(clean)) return "数据分析";
  if (/前端体验|前端/i.test(clean)) return "前端体验";
  if (/发布护航|发布/i.test(clean)) return "发布护航";
  return clean.slice(0, 5);
};

const pendingProposal = (m: Data["topics"][number]["messages"][number]) =>
  !m.linkedTaskId && !m.draftDismissed && (m.taskDraft || m.isProposal);

function readInitialSection(): NavSection {
  const h = location.hash.slice(1);
  if (h === "tasks") return "tasks";
  if (h === "team" || h === "office" || h === "market") return "team";
  if (h === "library" || h === "memory") return "library";
  if (h === "plugins" || h === "plug" || h === "stream") return "plugins";
  return "msg";
}

function readInitialTeamSub(): TeamSub {
  const h = location.hash.slice(1);
  if (h === "office") return "office";
  if (h === "market") return "market";
  if (h === "now") return "now";
  return "squads";
}

function GuseLogoMark() {
  return (
    <img src="/avatars/guse-logo.webp?v=2" alt="Guse" draggable={false} />
  );
}

/* 左侧窄导航统一线性图标：24x24 圆润描边、统一视觉重心 */
function NavMsgIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 11.8c0 4.5-3.8 8.2-8.5 8.2a9 9 0 0 1-3.4-.66L4 20.6l1.15-3.9A7.9 7.9 0 0 1 3.5 11.8c0-4.5 3.8-8.3 8.5-8.3s8.5 3.8 8.5 8.3Z" />
    </svg>
  );
}
function NavTaskIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4.5" width="16" height="15" rx="3" />
      <rect x="7.6" y="8.2" width="2.4" height="2.4" rx="0.6" fill="currentColor" stroke="none" />
      <path d="M12.5 9.4h3.9" />
      <path d="M7.8 13.5h8.6" />
      <path d="M7.8 16.5h6.1" />
    </svg>
  );
}
function NavTeamIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9.2" cy="8.4" r="3.1" />
      <path d="M3.6 19.2v-1.1a4.7 4.7 0 0 1 4.7-4.7h1.8a4.7 4.7 0 0 1 4.7 4.7v1.1" />
      <circle cx="16.4" cy="9.2" r="2.3" />
      <path d="M16.8 13.8a3.8 3.8 0 0 1 3.6 3.8v1.6" />
    </svg>
  );
}
function NavLibraryIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3.5H7.2A2.2 2.2 0 0 0 5 5.7v12.6a2.2 2.2 0 0 0 2.2 2.2h9.6a2.2 2.2 0 0 0 2.2-2.2V8.5L14 3.5Z" />
      <path d="M14 3.5V8a1 1 0 0 0 1 1h4" />
      <path d="M8.8 12.6h6.4" />
      <path d="M8.8 16h4.5" />
    </svg>
  );
}
function NavPluginIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.4 7.5V6.2a2.1 2.1 0 1 1 4.2 0v1.3h2.9a1.5 1.5 0 0 1 1.5 1.5v2.9h1.2a2.1 2.1 0 1 1 0 4.2H18v2.9a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 19v-2.9a2.1 2.1 0 0 0 0-4.2V9a1.5 1.5 0 0 1 1.5-1.5h2.9Z" />
    </svg>
  );
}

const QUICK_STARTS: {
  id: string;
  title: string;
  desc: string;
  mode: keyof typeof modes;
  prompt: string;
}[] = [
  {
    id: "q-prd",
    title: "评审需求查缺口",
    desc: "发来 PRD 或想法，列出风险和验收清单",
    mode: "prd-review",
    prompt: "评审这份需求文档：列出业务缺口、边界风险与四列验收标准",
  },
  {
    id: "q-code",
    title: "修 Bug 写代码并验收",
    desc: "说明现象和预期，改完自动跑验证",
    mode: "code-and-verify",
    prompt: "修复以下问题并运行检查验证：",
  },
  {
    id: "q-rd",
    title: "需求拆研发与测试用例",
    desc: "拆前后端任务、估工作量、出测试清单",
    mode: "rd-pipeline",
    prompt: "把这个需求拆解为前后端开发任务与 QA 测试用例：",
  },
  {
    id: "q-review",
    title: "只读代码安全审查",
    desc: "只看不改代码，按严重程度标出隐患",
    mode: "review",
    prompt: "只读审查本次代码改动，排查安全与逻辑隐患",
  },
];

function MiraDecisions({
  data,
  reviews,
  topics,
  busy,
  readOnly,
  run,
  create,
  onOpenTask,
  onOpenTopic,
  onDispatchNew,
  onTalkTeam,
}: {
  data: Data;
  reviews: Task[];
  topics: Data["topics"];
  busy: boolean;
  readOnly: boolean;
  run: Run;
  create: (d: Draft) => void;
  onOpenTask: (taskId: string) => void;
  onOpenTopic: (topicId: string) => void;
  onDispatchNew: () => void;
  onTalkTeam: () => void;
}) {
  const [rejectingId, setRejectingId] = useState("");
  const [feedbackMap, setFeedbackMap] = useState<Record<string, string>>({});
  const proposals = useMemo(
    () =>
      topics.flatMap((tp) =>
        (tp.messages || []).filter(pendingProposal).map((msg) => ({ topic: tp, msg })),
      ),
    [topics],
  );
  const blocked = busy || readOnly;

  function actTask(t: Task, reject: boolean) {
    const fb = (feedbackMap[t.taskId] || "").trim();
    const path = "tasks/" + urlId(t.taskId) + "/";
    void run(
      async () => {
        if (reject && !fb) throw Error("请填写修改意见");
        await api(
          path + (reject ? "reject" : "approve"),
          reject ? { feedback: fb } : { note: "人工确认通过" },
        );
        setRejectingId("");
        setFeedbackMap((prev) => {
          const next = { ...prev };
          delete next[t.taskId];
          return next;
        });
      },
      reject ? "已打回重做，下次同类任务会带上这条意见" : "验收通过",
    );
  }

  if (!reviews.length && !proposals.length) {
    return (
      <div className="m-empty-box">
        <h4>没有等你决策的事</h4>
        <p>待验收任务和讨论提案都处理好了，接下来想做什么？</p>
        <div className="m-empty-actions">
          <button
            type="button"
            className="m-btn"
            disabled={readOnly}
            onClick={onDispatchNew}
          >
            派个新目标
          </button>
          <button
            type="button"
            className="m-btn ghost"
            onClick={onTalkTeam}
          >
            找同事聊聊
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {reviews.length > 0 && (
        <section className="m-section" style={{ marginBottom: 0 }}>
          <div className="m-section-hd">
            <h4>待验收 / 等你拍板</h4>
            <span>全部 {reviews.length}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {reviews.map((t) => {
              const proj = data.projects.find((p) => p.id === t.projectId);
              const actorId = t.activeBotId || t.steps?.at(-1)?.botId || t.assignedBotId;
              const actorName = data.bots.find((b) => b.id === actorId)?.name || "";
              const oneLiner = summarizeTaskOneLiner(t, actorName, proj?.name);
              const isArb = isArbitrationTask(t);
              const isRejecting = rejectingId === t.taskId;
              const fb = feedbackMap[t.taskId] || "";
              return (
                <article className="m-card" key={t.taskId}>
                  <div className="m-card-hd">
                    <span className="m-status-pill decision">
                      <span className="m-status-dot" style={{ background: "#e8a13a" }} />
                      {isArb ? "等你拍板" : "等验收"}
                    </span>
                    <h4 style={{ flex: 1 }}>{title(t)}</h4>
                    <span className="m-row-time" title={fullTime(t.updatedAt)}>
                      {proj?.name ? `${proj.name} · ` : ""}
                      {time(t.updatedAt)}
                    </span>
                  </div>
                  <p>{oneLiner}</p>
                  {isRejecting && (
                    <textarea
                      rows={2}
                      placeholder="说说需要修改的地方…"
                      value={fb}
                      onChange={(e) =>
                        setFeedbackMap((prev) => ({ ...prev, [t.taskId]: e.target.value }))
                      }
                      style={{
                        width: "100%",
                        padding: "9px 12px",
                        borderRadius: 10,
                        border: "1px solid var(--m-line-strong)",
                        background: "var(--m-main-bg)",
                        color: "var(--m-ink)",
                        fontSize: 13,
                      }}
                    />
                  )}
                  <div className="m-card-ft">
                    <div className="m-card-ft-actions" style={{ flexWrap: "wrap" }}>
                      {isArb ? (
                        <ArbitrationActions task={t} data={data} run={run} blocked={blocked} />
                      ) : !isRejecting ? (
                        <>
                          <button
                            type="button"
                            className="m-btn sm"
                            disabled={blocked}
                            onClick={() => actTask(t, false)}
                          >
                            验收通过
                          </button>
                          <button
                            type="button"
                            className="m-btn ghost sm"
                            disabled={blocked}
                            onClick={() => setRejectingId(t.taskId)}
                          >
                            提出修改
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="m-btn sm"
                            disabled={blocked || !fb.trim()}
                            onClick={() => actTask(t, true)}
                          >
                            打回重做
                          </button>
                          <button
                            type="button"
                            className="m-btn ghost sm"
                            onClick={() => setRejectingId("")}
                          >
                            取消
                          </button>
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      className="m-text-link brand"
                      onClick={() => onOpenTask(t.taskId)}
                    >
                      查看完整进展 →
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {proposals.length > 0 && (
        <section className="m-section" style={{ marginBottom: 0 }}>
          <div className="m-section-hd">
            <h4>讨论中待确认的提案</h4>
            <span>全部 {proposals.length}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {proposals.map(({ topic, msg }) => {
              const pTitle = msg.taskDraft?.title || msg.proposedTitle || topic.title;
              const pDesc = plainSummaryText(msg.taskDraft?.requirement || msg.content, 110);
              const path = "lobby/messages/" + urlId(topic.id) + "/" + urlId(msg.id);
              return (
                <article className="m-card" key={`${topic.id}:${msg.id}`}>
                  <div className="m-card-hd">
                    <span className="m-card-tag">讨论提案</span>
                    <h4 style={{ flex: 1 }}>{pTitle}</h4>
                    <span className="m-row-time" title={fullTime(msg.ts)}>
                      {time(msg.ts)}
                    </span>
                  </div>
                  {pDesc && <p>{pDesc}</p>}
                  <div className="m-card-ft">
                    <div className="m-card-ft-actions">
                      <button
                        type="button"
                        className="m-btn sm"
                        disabled={blocked}
                        onClick={() =>
                          create({
                            ...msg.taskDraft,
                            title: msg.taskDraft?.title || msg.proposedTitle,
                            requirement: msg.taskDraft?.requirement || msg.content,
                            mode: msg.taskDraft?.mode || msg.suggestedMode,
                            requiredTags: msg.taskDraft?.requiredTags || msg.proposedTags,
                            sourceLobby: { topicId: topic.id, messageId: msg.id },
                          })
                        }
                      >
                        确认并创建任务
                      </button>
                      <button
                        type="button"
                        className="m-btn ghost sm"
                        disabled={blocked}
                        onClick={() => void run(() => api(path + "/dismiss", {}), "已忽略")}
                      >
                        忽略
                      </button>
                    </div>
                    <button
                      type="button"
                      className="m-text-link brand"
                      onClick={() => onOpenTopic(topic.id)}
                    >
                      回到讨论 →
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

const LIST_WIDTH_KEY = "guse-list-width";
const LIST_WIDTH_DEFAULT = 288;
const LIST_WIDTH_MIN = 220;
const LIST_WIDTH_MAX = 520;

function getMaxListWidth(): number {
  if (typeof window === "undefined") return LIST_WIDTH_MAX;
  return Math.max(LIST_WIDTH_MIN, Math.min(LIST_WIDTH_MAX, window.innerWidth - 520));
}

function clampListWidth(width: number): number {
  return Math.round(Math.max(LIST_WIDTH_MIN, Math.min(getMaxListWidth(), width)));
}

function loadListWidth(): number {
  try {
    const raw = Number(localStorage.getItem(LIST_WIDTH_KEY));
    if (Number.isFinite(raw) && raw > 0) return clampListWidth(raw);
  } catch {
    // 忽略存储受限
  }
  return LIST_WIDTH_DEFAULT;
}

function saveListWidth(width: number): void {
  try {
    localStorage.setItem(LIST_WIDTH_KEY, String(width));
  } catch {
    // 忽略存储受限
  }
}

export function MiraApp({
  data,
  run,
  busy,
  openTaskModal,
  create,
  children,
}: {
  data: Data;
  run: Run;
  busy: boolean;
  openTaskModal: (id: string) => void;
  create: (draft: Draft) => void;
  children?: React.ReactNode;
}) {
  const [section, setSection] = useState<NavSection>(readInitialSection);
  const [listCollapsed, setListCollapsed] = useState(false);
  const [listWidth, setListWidth] = useState<number>(loadListWidth);
  const [resizingList, setResizingList] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;

  useEffect(() => {
    const onResize = () => {
      setListWidth((prev) => {
        const next = clampListWidth(prev);
        return next === prev ? prev : next;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const handleListResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startW: listWidthRef.current };
    setResizingList(true);
  };

  const handleListResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const next = clampListWidth(dragRef.current.startW + (e.clientX - dragRef.current.startX));
    setListWidth(next);
  };

  const handleListResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setResizingList(false);
    saveListWidth(listWidthRef.current);
  };

  const handleListResizeReset = () => {
    const next = clampListWidth(LIST_WIDTH_DEFAULT);
    setListWidth(next);
    saveListWidth(next);
  };

  const handleListResizeKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 32 : 16;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      const next = clampListWidth(listWidthRef.current - step);
      setListWidth(next);
      saveListWidth(next);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = clampListWidth(listWidthRef.current + step);
      setListWidth(next);
      saveListWidth(next);
    } else if (e.key === "Home") {
      e.preventDefault();
      handleListResizeReset();
    }
  };

  const [msgTab, setMsgTab] = useState<MsgTab>("all");
  const [msgSearch, setMsgSearch] = useState("");
  const [chatMode, setChatMode] = useState<"dm" | "topic">("dm");
  const [selectedBotId, setSelectedBotId] = useState("");
  const [selectedTopicId, setSelectedTopicId] = useState("");
  const [chatPrefill, setChatPrefill] = useState<{ text: string; nonce: number }>();

  const [taskGroup, setTaskGroup] = useState("待我决策");
  const [taskFilter, setTaskFilter] = useState("");
  const [taskSearch, setTaskSearch] = useState("");

  const [teamSub, setTeamSub] = useState<TeamSub>(readInitialTeamSub);
  const [selectedSquadId, setSelectedSquadId] = useState("");
  const [squadTab, setSquadTab] = useState<SquadTabId>("board");
  const [teamSearch, setTeamSearch] = useState("");
  const [marketSeg, setMarketSeg] = useState<MarketSeg>("intent");
  const [marketQuery, setMarketQuery] = useState("");
  const [marketFilter, setMarketFilter] = useState<"全部" | "已有" | "可添加">("全部");
  const [officeProjectId, setOfficeProjectId] = useState("");

  const [libSub, setLibSub] = useState<LibSub>("all");
  const [libSearch, setLibSearch] = useState("");
  const [libLayout, setLibLayout] = useState<"grid" | "list">("list");
  const [memoryAddOpen, setMemoryAddOpen] = useState(false);
  const [memoryScope, setMemoryScope] = useState<"team" | "project" | "bot">("team");

  const [plugSub, setPlugSub] = useState<PlugSub>("all");
  const [plugSearch, setPlugSearch] = useState("");

  const [drawer, setDrawer] = useState<DrawerPayload>(null);
  const [toolPop, setToolPop] = useState<ToolPop>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [meMenuOpen, setMeMenuOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdIndex, setCmdIndex] = useState(0);

  const [botFormTarget, setBotFormTarget] = useState<Bot | null | undefined>(undefined);
  const [envSetupOpen, setEnvSetupOpen] = useState(false);
  const [addingProject, setAddingProject] = useState("");
  const [editingProjectId, setEditingProjectId] = useState("");
  const [copyPath, setCopyPath] = useState("");
  const [publishOpen, setPublishOpen] = useState(false);

  const [themePref, setThemePref] = useState<ThemePref>(loadThemePref);
  const meRef = useRef<HTMLDivElement>(null);
  const toolAreaRef = useRef<HTMLDivElement>(null);
  const cmdDialogRef = useRef<HTMLDialogElement>(null);
  const cmdInputRef = useRef<HTMLInputElement>(null);

  const readOnly = data.backendMode === "go-only";
  const offline = !!data.failure || data.sync === "正在重连";
  const { engines: detectedEngines, checking: enginesChecking, refresh: refreshEngines } =
    useEngineDetection(section === "plugins");

  useEffect(() => {
    applyThemePref(themePref);
    if (themePref !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyThemePref("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themePref]);

  const goSection = useCallback((next: NavSection, subHash?: string) => {
    setSection(next);
    setDrawer(null);
    setToolPop(null);
    const hash = "#" + (subHash || next);
    if (location.hash !== hash) location.hash = hash;
  }, []);

  useEffect(() => {
    const onHash = () => {
      setSection(readInitialSection());
      setDrawer(null);
      setToolPop(null);
      if (location.hash === "#office") setTeamSub("office");
      if (location.hash === "#market") setTeamSub("market");
      if (location.hash === "#now") setTeamSub("now");
      if (location.hash === "#team") setTeamSub("squads");
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (section !== "team" || !data.ready || data.bots.length || data.backendMode !== "go-hybrid") return;
    api("bots?initialize=1", undefined, "GET").catch(() => {});
  }, [section, data.ready, data.bots.length, data.backendMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdQuery("");
        setCmdIndex(0);
        setToolPop(null);
        setCmdOpen((v) => !v);
        return;
      }
      if (e.key === "Escape") {
        if (toolPop) {
          setToolPop(null);
          return;
        }
        if (meMenuOpen) {
          setMeMenuOpen(false);
          return;
        }
        if (drawer && !document.querySelector("dialog[open]")) {
          setDrawer(null);
        }
      }
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (meMenuOpen && !meRef.current?.contains(target)) {
        setMeMenuOpen(false);
      }
      if (toolPop && !toolAreaRef.current?.contains(target)) {
        setToolPop(null);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
    };
  }, [meMenuOpen, toolPop, drawer]);

  useEffect(() => {
    const el = cmdDialogRef.current;
    if (!el) return;
    if (cmdOpen && !el.open) {
      el.showModal();
      requestAnimationFrame(() => cmdInputRef.current?.focus());
    } else if (!cmdOpen && el.open) {
      el.close();
    }
  }, [cmdOpen]);

  // ── 统一推导数据 ──
  const botsWithStatus = useMemo(() => {
    const order = { decision: 0, running: 1, blocked: 2, idle: 3, off: 4 } as const;
    return data.bots
      .map((bot) => {
        const status = getUnifiedBotStatus(bot, data.tasks);
        const sortTs = getBotSortTimestamp(bot, status, data.topics);
        return { bot, status, sortTs, displayTime: getBotDisplayTime(bot, status, data.topics) };
      })
      .sort((a, b) => {
        const od = order[a.status.tone] - order[b.status.tone];
        if (od !== 0) return od;
        return b.sortTs.localeCompare(a.sortTs);
      });
  }, [data.bots, data.tasks, data.topics]);

  const activeBotList = useMemo(
    () => botsWithStatus.filter((x) => x.bot.enabled),
    [botsWithStatus],
  );
  const decisionCount = useMemo(
    () => activeBotList.filter((x) => x.status.tone === "decision").length,
    [activeBotList],
  );
  const runningBotCount = useMemo(
    () => activeBotList.filter((x) => x.status.tone === "running").length,
    [activeBotList],
  );

  const activeTasks = useMemo(() => sortActiveTasks(data.tasks), [data.tasks]);
  const reviews = useMemo(() => activeTasks.filter(isDecisionTask), [activeTasks]);
  const proposalCount = useMemo(
    () => data.topics.reduce((n, t) => n + (t.messages?.filter(pendingProposal).length || 0), 0),
    [data.topics],
  );
  const approvalCount = reviews.length + proposalCount;

  const squads = useMemo(() => deriveSquads(data.bots), [data.bots]);
  const squadProjects = useMemo(
    () => loadRecord(SQUAD_PROJECTS_KEY),
    [data.projects.length, section],
  );
  const squadSummaries = useMemo(
    () => deriveSquadSummaries(squads, data.tasks, data.projects, squadProjects),
    [squads, data.tasks, data.projects, squadProjects],
  );
  const currentSquadSummary = useMemo(
    () =>
      squadSummaries.find((s) => s.squad.id === selectedSquadId) ||
      squadSummaries[0],
    [squadSummaries, selectedSquadId],
  );
  const artifacts = useMemo(() => extractLibraryArtifacts(data.tasks), [data.tasks]);
  const memories = data.memories?.memories || [];
  const packages = data.marketplace?.packages || [];

  const currentDmBot = useMemo(() => {
    if (selectedBotId) {
      const found = data.bots.find((b) => b.id === selectedBotId);
      if (found) return found;
    }
    return activeBotList[0]?.bot || data.bots[0];
  }, [selectedBotId, activeBotList, data.bots]);

  const openSettings = (tab: SettingsTab = "appearance") => {
    setSettingsTab(tab);
    setMeMenuOpen(false);
    setToolPop(null);
    setSettingsOpen(true);
  };

  const clearChatPrefill = useCallback(() => setChatPrefill(undefined), []);

  function openDmWithBot(bot: Bot, prefillText?: string) {
    setSelectedBotId(bot.id);
    setChatMode("dm");
    const matchedTopic = [...data.topics]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .find((tp) => tp.messages.some((m) => botMatchesMessage(bot, m)));
    if (matchedTopic) setSelectedTopicId(matchedTopic.id);
    goSection("msg");
    if (prefillText) {
      setChatPrefill({ text: prefillText, nonce: Date.now() });
    }
  }

  function dispatchToBot(bot: Bot) {
    const firstProj = data.projects[0];
    create({
      mode: "team-collab",
      targetBotId: bot.id,
      projectId: firstProj?.id,
      cwd: firstProj?.rootPath,
      title: `向 ${getBotDisplayTitle(bot).firstName} 派活`,
    });
  }

  async function importProjectPath(rootPath: string, folderName?: string) {
    const result = await api<{ project: Project; projects: Project[] }>(
      folderName === undefined ? "projects" : "projects/create",
      folderName === undefined ? { rootPath } : { parentPath: rootPath, folderName },
    );
    data.setProjects(result.projects);
    setAddingProject("");
  }

  function handleAddProject() {
    if (readOnly) return;
    void run(async () => {
      const result = await desktopFolder();
      if (result.fallback) setAddingProject(result.fallback);
      else if (result.rootPath) await importProjectPath(result.rootPath);
    });
  }

  async function handleOpenProject(p: Project) {
    try {
      const result = await desktopFolder(p.id);
      if (!result.fallback) return;
    } catch (e) {
      return run(async () => { throw e; });
    }
    if (!navigator.clipboard) return setCopyPath(p.rootPath);
    void run(
      () =>
        navigator.clipboard.writeText(p.rootPath).catch(() => {
          setCopyPath(p.rootPath);
          throw Error("无法自动复制，请手动复制目录路径。");
        }),
      "已复制项目目录路径",
    );
  }

  async function handleCreateTopic() {
    const r = await api<{ topic: { id: string } }>("lobby/topics", {});
    setSelectedTopicId(r.topic.id);
    setChatMode("topic");
    goSection("msg");
  }

  function openDecisions() {
    setTaskGroup("待我决策");
    setTaskFilter("");
    setDrawer(null);
    setToolPop(null);
    goSection("tasks");
  }

  // ── 全局搜索条目 ──
  const cmdItems = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    const hit = (s: string) => !q || s.toLowerCase().includes(q);
    const list: { id: string; group: string; label: string; meta?: string; onSelect: () => void }[] = [];

    for (const { bot, status } of botsWithStatus) {
      const disp = getBotDisplayTitle(bot);
      if (hit(`${bot.name} ${disp.displayName} ${bot.description} ${status.label}`)) {
        list.push({
          id: `bot:${bot.id}`,
          group: "AI 同事",
          label: disp.displayName,
          meta: status.label,
          onSelect: () => {
            openDmWithBot(bot);
            setDrawer({ kind: "bot", botId: bot.id });
          },
        });
      }
    }
    for (const t of [...data.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, q ? 20 : 6)) {
      if (hit(`${title(t)} ${t.requirement || ""}`)) {
        list.push({
          id: `task:${t.taskId}`,
          group: "任务",
          label: title(t),
          meta: taskShortStatus(t),
          onSelect: () => {
            goSection("tasks");
            setDrawer({ kind: "task", taskId: t.taskId });
          },
        });
      }
    }
    for (const tp of [...data.topics].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, q ? 12 : 5)) {
      if (hit(tp.title)) {
        list.push({
          id: `topic:${tp.id}`,
          group: "话题",
          label: tp.title,
          meta: `${tp.messages.length} 条消息`,
          onSelect: () => {
            setSelectedTopicId(tp.id);
            setChatMode("topic");
            goSection("msg");
          },
        });
      }
    }
    for (const item of [
      { id: "go:msg", label: "消息", onSelect: () => goSection("msg") },
      { id: "go:tasks", label: "任务 · 待我决策", onSelect: openDecisions },
      { id: "go:office", label: "办公室视图", onSelect: () => { setTeamSub("office"); goSection("team", "office"); } },
      { id: "go:market", label: "同事市场", onSelect: () => { setTeamSub("market"); goSection("team", "market"); } },
      { id: "go:lib", label: "资料库", onSelect: () => goSection("library") },
      { id: "go:plug", label: "插件", onSelect: () => goSection("plugins") },
      { id: "go:set", label: "打开设置", onSelect: () => openSettings("appearance") },
    ]) {
      if (hit(item.label)) list.push({ ...item, group: "快捷跳转" });
    }
    return list;
  }, [cmdQuery, botsWithStatus, data.tasks, data.topics]);

  const editedProject = data.projects.find((p) => p.id === editingProjectId);

  // ── 第二栏筛选数据 ──
  const filteredBots = useMemo(() => {
    const q = msgSearch.trim().toLowerCase();
    if (!q) return botsWithStatus;
    return botsWithStatus.filter(({ bot, status }) =>
      `${bot.name} ${getBotDisplayTitle(bot).displayName} ${status.sentence} ${getBotPersonaGuide(bot).tagline}`
        .toLowerCase()
        .includes(q),
    );
  }, [botsWithStatus, msgSearch]);

  const filteredTopics = useMemo(() => {
    const q = msgSearch.trim().toLowerCase();
    const sorted = [...data.topics].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (!q) return sorted;
    return sorted.filter((tp) =>
      `${tp.title} ${tp.messages.map((m) => m.content).join(" ")}`.toLowerCase().includes(q),
    );
  }, [data.topics, msgSearch]);

  const filteredTasksList = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return [...data.tasks]
      .filter((t) => {
        if (taskFilter && t.projectId !== taskFilter) return false;
        if (taskGroup === "待我决策" && t.status !== "IN_REVIEW") return false;
        if (taskGroup === "进行中" && !["RUNNING", "QUEUED", "PAUSED_INFRA"].includes(t.status)) return false;
        if (taskGroup === "已完成" && t.status !== "DONE") return false;
        if (q && !`${title(t)} ${t.requirement || ""}`.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data.tasks, taskFilter, taskGroup, taskSearch]);

  // 同事市场：过滤 + 按「想做的事」场景组合（对标图 3）
  const filteredMarketPackages = useMemo(() => {
    const q = `${teamSearch} ${marketQuery}`.trim().toLowerCase();
    return packages.filter((p) => {
      if (marketFilter === "已有" && !p.installedBotId) return false;
      if (marketFilter === "可添加" && !!p.installedBotId) return false;
      if (
        q &&
        !`${p.name} ${cleanPkgName(p.name)} ${p.summary} ${p.department} ${p.author} ${(p.useCases || []).join(" ")}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [packages, marketFilter, teamSearch, marketQuery]);

  const intentBundles = useMemo(() => {
    const intents = MARKET_INTENTS.filter((x): x is Exclude<MarketIntent, "全部"> => x !== "全部");
    return intents
      .map((intent) => {
        const list = filteredMarketPackages.filter((p) => classifyPackageIntent(p) === intent);
        return {
          intent,
          meta: MARKET_INTENT_META[intent],
          packages: list,
          uninstalled: list.filter((p) => !p.installedBotId),
          departments: [...new Set(list.map((p) => p.department).filter(Boolean))],
        };
      })
      .filter((b) => b.packages.length > 0);
  }, [filteredMarketPackages]);

  const filteredArtifacts = useMemo(() => {
    const q = libSearch.trim().toLowerCase();
    if (!q) return artifacts;
    return artifacts.filter((a) =>
      `${a.taskTitle} ${a.label} ${a.body}`.toLowerCase().includes(q),
    );
  }, [artifacts, libSearch]);

  const filteredMemories = useMemo(() => {
    const q = libSearch.trim().toLowerCase();
    return [...memories]
      .filter((m) => !q || `${m.content} ${m.tags.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [memories, libSearch]);

  const filteredSpaces = useMemo(() => {
    const q = libSearch.trim().toLowerCase();
    if (!q) return data.projects;
    return data.projects.filter((p) => `${p.name} ${p.rootPath}`.toLowerCase().includes(q));
  }, [data.projects, libSearch]);

  const connectorItems = useMemo(() => {
    const presets = data.acpPresets.length ? data.acpPresets : DEFAULT_ACP_PRESETS;
    const base = [
      {
        id: "pi-sdk",
        name: "内置引擎",
        desc: "默认使用你配置好的模型接口，开箱即用，无需安装本机工具。",
        available: data.health?.status !== "unhealthy",
        statusLabel: data.health?.status === "unhealthy" ? "待检查" : "已就绪",
        actionLabel: "配置",
      },
      ...presets.map((p) => {
        const det = detectedEngines.find((e) => e.id === p.id);
        return {
          id: p.id,
          name: p.label,
          desc: p.note || "连接本机已登录的命令行代理。",
          available: Boolean(det?.available),
          statusLabel: enginesChecking
            ? "检测中"
            : det?.available
              ? det.source === "local"
                ? "已安装"
                : det.source === "cache"
                  ? "已缓存"
                  : "可用"
              : "未就绪",
          actionLabel: det?.available ? "配置" : "连接",
        };
      }),
    ];
    const q = plugSearch.trim().toLowerCase();
    return q ? base.filter((x) => `${x.name} ${x.desc}`.toLowerCase().includes(q)) : base;
  }, [data.acpPresets, data.health?.status, detectedEngines, enginesChecking, plugSearch]);

  const extensionItems = useMemo(() => {
    const countWith = (fn: (b: Bot) => boolean) => data.bots.filter((b) => b.enabled && fn(b)).length;
    const items = [
      {
        id: "ext-read",
        name: "只读查阅",
        desc: "支持读取代码、搜索文件与目录结构，绝不改动你的项目文件。",
        countLabel: `${countWith((b) => b.tools.includes("read"))} 位同事可用`,
      },
      {
        id: "ext-edit",
        name: "代码编辑",
        desc: "允许在关联项目中修改与创建文件，仅对有写入权限的同事开放。",
        countLabel: `${countWith((b) => b.tools.some((t) => t === "edit" || t === "write"))} 位同事可用`,
      },
      {
        id: "ext-cmd",
        name: "命令检查",
        desc: "用于跑测试、类型检查与构建命令，帮助你提前发现改动问题。",
        countLabel: `${countWith((b) => b.tools.includes("bash"))} 位同事可用`,
      },
    ];
    const q = plugSearch.trim().toLowerCase();
    return q ? items.filter((x) => `${x.name} ${x.desc}`.toLowerCase().includes(q)) : items;
  }, [data.bots, plugSearch]);

  const filteredSkillPackages = useMemo(() => {
    const q = plugSearch.trim().toLowerCase();
    return q
      ? packages.filter((p) => `${p.name} ${cleanPkgName(p.name)} ${p.summary}`.toLowerCase().includes(q))
      : packages;
  }, [packages, plugSearch]);

  const expandBtn = listCollapsed ? (
    <button
      type="button"
      className="m-icon-btn"
      title="展开列表"
      aria-label="展开列表"
      onClick={() => setListCollapsed(false)}
    >
      <PanelLeftOpen />
    </button>
  ) : null;

  // ── 渲染第二栏内容 ──
  function renderSecondColumn() {
    if (section === "msg") {
      return (
        <>
          {/* 图 1 紧凑顶栏：全部 / 私信 / 话题 / + / 收起 */}
          <div className="m-msg-topbar">
            {(
              [
                { id: "all", label: "全部" },
                { id: "dm", label: "私信" },
                { id: "topic", label: "话题" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={msgTab === t.id}
                className={"m-tab" + (msgTab === t.id ? " on" : "")}
                onClick={() => {
                  setMsgTab(t.id);
                  setDrawer(null);
                }}
              >
                {t.label}
              </button>
            ))}
            <button
              type="button"
              className="m-icon-btn"
              title="发起新话题"
              aria-label="发起新话题"
              disabled={busy || readOnly}
              onClick={() => void run(handleCreateTopic)}
            >
              <Plus />
            </button>
            <button
              type="button"
              className="m-icon-btn"
              style={{ marginLeft: "auto" }}
              title="收起列表"
              aria-label="收起列表"
              onClick={() => setListCollapsed(true)}
            >
              <PanelLeftClose />
            </button>
          </div>
          <div className="m-search-wrap">
            <Search />
            <input
              type="search"
              placeholder="搜索消息 · Ctrl+K"
              value={msgSearch}
              onChange={(e) => setMsgSearch(e.target.value)}
            />
            {msgSearch && (
              <button type="button" className="m-search-clear" onClick={() => setMsgSearch("")}>
                <X size={13} />
              </button>
            )}
          </div>
          <div className="m-rows">
            {(msgTab === "all" || msgTab === "dm") && (
              <>
                {(() => {
                  const onlineRows = filteredBots.filter((x) => x.bot.enabled);
                  const offRows = filteredBots.filter((x) => !x.bot.enabled);
                  const renderBotRow = ({ bot, status, displayTime }: (typeof filteredBots)[number]) => {
                    const isOn = chatMode === "dm" && currentDmBot?.id === bot.id;
                    const disp = getBotDisplayTitle(bot);
                    const subText = bot.enabled
                      ? status.tone === "idle"
                        ? getBotPersonaGuide(bot).tagline
                        : status.sentence
                      : "已停用";
                    return (
                      <div
                        key={bot.id}
                        role="button"
                        tabIndex={0}
                        className={"m-row" + (isOn ? " on" : "")}
                        onClick={() => openDmWithBot(bot)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openDmWithBot(bot);
                          }
                        }}
                      >
                        <BotAvatar bot={bot} dotColor={status.dotColor} />
                        <div className="m-row-body">
                          <div className="m-row-top">
                            <span className="m-row-t">{disp.displayName}</span>
                            {displayTime && <span className="m-row-time">{displayTime}</span>}
                          </div>
                          <div className="m-row-s single">{subText}</div>
                        </div>
                        <div className="m-row-hover-ops">
                          <button
                            type="button"
                            className="m-icon-btn"
                            title="查看详情"
                            aria-label={`查看 ${disp.displayName} 详情`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDrawer({ kind: "bot", botId: bot.id });
                            }}
                          >
                            <ChevronRight size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  };
                  return (
                    <>
                      {onlineRows.map(renderBotRow)}
                      {msgTab === "dm" && offRows.length > 0 && (
                        <>
                          <div className="m-row-group-label">已停用（{offRows.length}）</div>
                          {offRows.map(renderBotRow)}
                        </>
                      )}
                    </>
                  );
                })()}
              </>
            )}

            {(msgTab === "all" || msgTab === "topic") && (
              <>
                {msgTab === "all" && filteredTopics.length > 0 && (
                  <div className="m-row-group-label">讨论话题</div>
                )}
                {filteredTopics.map((tp) => {
                  const lastMsg = tp.messages[tp.messages.length - 1];
                  const snippet = lastMsg
                    ? plainSummaryText(lastMsg.content, 52)
                    : "还没有消息，点进来开始聊";
                  const isOn =
                    chatMode === "topic" &&
                    (selectedTopicId || data.topics[0]?.id) === tp.id;
                  return (
                    <div
                      key={tp.id}
                      role="button"
                      tabIndex={0}
                      className={"m-row" + (isOn ? " on" : "")}
                      onClick={() => {
                        setSelectedTopicId(tp.id);
                        setChatMode("topic");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedTopicId(tp.id);
                          setChatMode("topic");
                        }
                      }}
                    >
                      <span className="m-row-icon neutral">
                        <MessageSquare />
                      </span>
                      <div className="m-row-body">
                        <div className="m-row-top">
                          <span className="m-row-t">{tp.title}</span>
                          <span className="m-row-time">{time(tp.updatedAt)}</span>
                        </div>
                        <div className="m-row-s single">{snippet}</div>
                      </div>
                      <div className="m-row-hover-ops">
                        <button
                          type="button"
                          className="m-icon-btn"
                          title="提炼为任务"
                          aria-label="提炼为任务"
                          disabled={busy || readOnly || !tp.messages.length}
                          onClick={(e) => {
                            e.stopPropagation();
                            void run(async () =>
                              create(
                                (
                                  await api<{ draft: Draft }>("lobby/distill-task", {
                                    topicId: tp.id,
                                  })
                                ).draft,
                              ),
                            );
                          }}
                        >
                          <ListPlus size={14} />
                        </button>
                        <button
                          type="button"
                          className="m-icon-btn"
                          title="删除话题"
                          aria-label="删除话题"
                          disabled={busy || readOnly}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm(`确定删除话题「${tp.title}」？`)) {
                              void run(
                                () => api("lobby/topics/" + urlId(tp.id), undefined, "DELETE"),
                                "已删除话题",
                              );
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </>
            )}

            {!filteredBots.length && !filteredTopics.length && (
              <div className="m-empty-box" style={{ padding: "28px 16px" }}>
                <p>没有找到匹配的同事或话题</p>
              </div>
            )}
          </div>
        </>
      );
    }

    if (section === "tasks") {
      const tabDefs = [
        { id: "待我决策", label: "待决策", count: approvalCount },
        { id: "进行中", label: "进行中", count: data.tasks.filter((t) => ["RUNNING", "QUEUED", "PAUSED_INFRA"].includes(t.status)).length },
        { id: "全部", label: "全部", count: data.tasks.length },
        { id: "已完成", label: "已完成", count: data.tasks.filter((t) => t.status === "DONE").length },
      ];
      return (
        <>
          <div className="m-list-hd">
            <div className="m-list-hd-col">
              <h2>任务</h2>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="m-btn sm"
                disabled={readOnly}
                onClick={() => create({ mode: "code-and-verify", projectId: data.projects[0]?.id, cwd: data.projects[0]?.rootPath })}
              >
                <Plus size={13} />
                新建
              </button>
              <button
                type="button"
                className="m-icon-btn"
                title="收起列表"
                aria-label="收起列表"
                onClick={() => setListCollapsed(true)}
              >
                <PanelLeftClose />
              </button>
            </div>
          </div>
          <div className="m-search-wrap">
            <Search />
            <input
              type="search"
              placeholder="搜索任务 · Ctrl+K"
              value={taskSearch}
              onChange={(e) => setTaskSearch(e.target.value)}
            />
          </div>
          <div className="m-tabs compact" role="tablist" aria-label="任务状态">
            {tabDefs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={taskGroup === t.id}
                className={"m-tab" + (taskGroup === t.id ? " on" : "")}
                onClick={() => {
                  setTaskGroup(t.id);
                  setDrawer(null);
                }}
              >
                {t.label}
                {t.count > 0 && <span className="m-tab-count">{t.count}</span>}
              </button>
            ))}
          </div>
          <div className="m-rows">
            {filteredTasksList.map((t) => {
              const proj = data.projects.find((p) => p.id === t.projectId);
              const tone = taskDotTone(t);
              const dot = tone === "decision" ? "#e8a13a" : tone === "running" ? "#1e9e5a" : "#9a9a9a";
              const isOn = drawer?.kind === "task" && drawer.taskId === t.taskId;
              return (
                <div
                  key={t.taskId}
                  role="button"
                  tabIndex={0}
                  className={"m-row" + (isOn ? " on" : "")}
                  onClick={() => setDrawer({ kind: "task", taskId: t.taskId })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDrawer({ kind: "task", taskId: t.taskId });
                    }
                  }}
                >
                  <span className="m-status-dot" style={{ background: dot, marginLeft: 4 }} />
                  <div className="m-row-body">
                    <div className="m-row-top">
                      <span className="m-row-t">{title(t)}</span>
                      <span className="m-row-time">{time(t.updatedAt)}</span>
                    </div>
                    <div className="m-row-s single">
                      {[proj?.name, taskShortStatus(t)].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div className="m-row-hover-ops">
                    <button
                      type="button"
                      className="m-icon-btn"
                      title="打开完整详情"
                      aria-label="打开完整详情"
                      onClick={(e) => {
                        e.stopPropagation();
                        openTaskModal(t.taskId);
                      }}
                    >
                      <ExternalLink size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
            {!filteredTasksList.length && (
              <div className="m-empty-box" style={{ padding: "28px 16px" }}>
                <p>{taskGroup === "待我决策" ? "暂无等你决策的任务" : "暂无匹配任务"}</p>
              </div>
            )}
          </div>
        </>
      );
    }

    if (section === "team") {
      return (
        <TeamListPane
          summaries={squadSummaries}
          selectedSquadId={currentSquadSummary?.squad.id || ""}
          teamSub={teamSub}
          teamSearch={teamSearch}
          onTeamSearch={setTeamSearch}
          onSelectSquad={(id) => {
            setSelectedSquadId(id);
            setTeamSub("squads");
            setSquadTab("board");
            setDrawer(null);
          }}
          onSelectSub={(sub) => {
            setTeamSub(sub);
            setDrawer(null);
          }}
          onCollapse={() => setListCollapsed(true)}
          onOpenBotDrawer={(botId) => setDrawer({ kind: "bot", botId })}
          onAddBot={() => setBotFormTarget(null)}
          onClickDecisions={openDecisions}
          data={data}
          reviews={reviews}
          proposalCount={proposalCount}
          decisionCount={decisionCount}
          runningBotCount={runningBotCount}
          botsWithStatus={botsWithStatus}
          offline={offline}
          readOnly={readOnly}
          drawerBotId={drawer?.kind === "bot" ? drawer.botId : undefined}
        />
      );
    }

    if (section === "library") {
      const items: { id: LibSub; label: string; sub: string; count: number; icon: typeof FileText }[] = [
        { id: "all", label: "全部资料", sub: "产物、记忆与项目目录", count: artifacts.length + memories.length + data.projects.length, icon: Grid2x2 },
        { id: "artifacts", label: "产物", sub: "评审、计划、用例与总结", count: artifacts.length, icon: FileText },
        { id: "memories", label: "文档与记忆", sub: "团队约定与长期经验", count: memories.length, icon: Sparkles },
        { id: "spaces", label: "对外链接与项目", sub: "本机目录与仓库地址", count: data.projects.length, icon: FolderGit2 },
      ];
      return (
        <>
          <div className="m-list-hd">
            <h2>资料库</h2>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <button
                type="button"
                className="m-btn sm"
                disabled={readOnly}
                onClick={() => setMemoryAddOpen(true)}
              >
                <Plus size={13} />
                新建
              </button>
              <button
                type="button"
                className="m-icon-btn"
                title="收起列表"
                aria-label="收起列表"
                onClick={() => setListCollapsed(true)}
              >
                <PanelLeftClose />
              </button>
            </div>
          </div>
          <div className="m-search-wrap">
            <Search />
            <input
              type="search"
              placeholder="搜索资料 · Ctrl+K"
              value={libSearch}
              onChange={(e) => setLibSearch(e.target.value)}
            />
          </div>
          <div className="m-rows">
            {items.map((it) => {
              const Icon = it.icon;
              return (
                <button
                  key={it.id}
                  type="button"
                  className={"m-row" + (libSub === it.id ? " on" : "")}
                  onClick={() => {
                    setLibSub(it.id);
                    setDrawer(null);
                  }}
                >
                  <span className="m-row-icon neutral">
                    <Icon />
                  </span>
                  <div className="m-row-body">
                    <div className="m-row-t">{it.label}</div>
                    <div className="m-row-s single">{it.sub}</div>
                  </div>
                  <span className="m-row-count">{it.count}</span>
                </button>
              );
            })}
          </div>
        </>
      );
    }

    // plugins（对标图 4：浅蓝选中 + 淡灰 Hover）
    const plugItems: { id: PlugSub; label: string; sub: string; count: number; icon: typeof Plug }[] = [
      { id: "all", label: "全部", sub: "连接器、技能与内置能力", count: connectorItems.length + filteredSkillPackages.length + extensionItems.length, icon: Grid2x2 },
      { id: "connectors", label: "连接器", sub: "本机引擎与外部代理", count: connectorItems.length, icon: Plug },
      { id: "skills", label: "技能", sub: "同事能力包与模板", count: filteredSkillPackages.length, icon: Puzzle },
      { id: "extensions", label: "扩展", sub: "内置工具与环境状态", count: extensionItems.length, icon: Wrench },
    ];
    return (
      <>
        <div className="m-list-hd">
          <h2>插件</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              type="button"
              className="m-btn ghost sm"
              onClick={refreshEngines}
            >
              检测
            </button>
            <button
              type="button"
              className="m-icon-btn"
              title="收起列表"
              aria-label="收起列表"
              onClick={() => setListCollapsed(true)}
            >
              <PanelLeftClose />
            </button>
          </div>
        </div>
        <div className="m-search-wrap">
          <Search />
          <input
            type="search"
            placeholder="搜索连接器或技能 · Ctrl+K"
            value={plugSearch}
            onChange={(e) => setPlugSearch(e.target.value)}
          />
        </div>
        <div className="m-rows">
          {plugItems.map((it) => {
            const Icon = it.icon;
            return (
              <button
                key={it.id}
                type="button"
                className={"m-row" + (plugSub === it.id ? " on" : "")}
                onClick={() => {
                  setPlugSub(it.id);
                  setDrawer(null);
                }}
              >
                <span className="m-row-icon neutral">
                  <Icon />
                </span>
                <div className="m-row-body">
                  <div className="m-row-t">{it.label}</div>
                  <div className="m-row-s single">{it.sub}</div>
                </div>
                <span className="m-row-count">{it.count}</span>
              </button>
            );
          })}
        </div>
      </>
    );
  }

  // ── 渲染第三栏主内容 ──
  function renderMainColumn() {
    if (section === "msg") {
      return (
        <MiraChat
          data={data}
          mode={chatMode}
          selectedBot={currentDmBot}
          topicId={selectedTopicId}
          onSelectTopic={setSelectedTopicId}
          prefill={chatPrefill}
          onClearPrefill={clearChatPrefill}
          openTask={openTaskModal}
          run={run}
          create={create}
          busy={busy}
          readOnly={readOnly}
          offline={offline}
          listCollapsed={listCollapsed}
          onExpandList={() => setListCollapsed(false)}
          onOpenBotDrawer={(b) => setDrawer({ kind: "bot", botId: b.id })}
        />
      );
    }

    if (section === "tasks") {
      const filteredReviews = reviews.filter((t) => !taskFilter || t.projectId === taskFilter);
      return (
        <>
          <header className="m-mhd">
            {expandBtn}
            <div className="m-mhd-title">
              <h3>{taskGroup}</h3>
            </div>
            <div className="m-mhd-right">
              <Select
                variant="field"
                ariaLabel="按项目筛选"
                value={taskFilter}
                onChange={setTaskFilter}
                options={[
                  { value: "", label: "全部项目" },
                  ...data.projects.map((p) => ({
                    value: p.id,
                    label: projectLabel(p, data.projects),
                  })),
                ]}
              />
            </div>
          </header>
          <div className="m-main-scroll m-embed-tasks">
            {taskGroup === "待我决策" ? (
              <MiraDecisions
                data={data}
                reviews={filteredReviews}
                topics={taskFilter ? [] : data.topics}
                busy={busy}
                readOnly={readOnly}
                run={run}
                create={create}
                onOpenTask={openTaskModal}
                onOpenTopic={(tpId) => {
                  setSelectedTopicId(tpId);
                  setChatMode("topic");
                  goSection("msg");
                }}
                onDispatchNew={() =>
                  create({
                    mode: "code-and-verify",
                    projectId: data.projects[0]?.id,
                    cwd: data.projects[0]?.rootPath,
                  })
                }
                onTalkTeam={() => goSection("msg")}
              />
            ) : (
              <Board
                data={data}
                group={taskGroup}
                select={setTaskGroup}
                projectFilter={taskFilter}
                setProjectFilter={setTaskFilter}
                count={filteredReviews.length + (taskFilter ? 0 : proposalCount)}
                query={taskSearch.trim().toLowerCase()}
                open={openTaskModal}
                decisions={null}
              />
            )}
          </div>
        </>
      );
    }

    if (section === "team") {
      if (teamSub === "squads") {
        if (!currentSquadSummary) {
          return (
            <>
              <header className="m-mhd">
                {expandBtn}
                <div className="m-mhd-title">
                  <h3>团队</h3>
                </div>
              </header>
              <div className="m-main-scroll">
                <div className="m-empty-box">
                  <h4>还没有启用的小队</h4>
                  <p>先添加一位 AI 同事，或去同事市场安装常用角色，团队会自动整理成小队并开启任务黑板。</p>
                  <div className="tb-empty-actions">
                    <button
                      type="button"
                      className="m-btn"
                      disabled={readOnly}
                      onClick={() => setBotFormTarget(null)}
                    >
                      添加 AI 同事
                    </button>
                    <button
                      type="button"
                      className="m-btn ghost"
                      onClick={() => setTeamSub("market")}
                    >
                      去同事市场看看
                    </button>
                  </div>
                </div>
              </div>
            </>
          );
        }
        return (
          <SquadBlackboardMain
            summary={currentSquadSummary}
            tab={squadTab}
            onTabChange={setSquadTab}
            data={data}
            run={run}
            busy={busy}
            readOnly={readOnly}
            offline={offline}
            selectedTaskId={drawer?.kind === "contract" ? drawer.taskId : ""}
            expandBtn={expandBtn}
            onPickContract={(taskId) =>
              setDrawer({
                kind: "contract",
                taskId,
                squadId: currentSquadSummary.squad.id,
              })
            }
            onOpenBotDrawer={(botId) => setDrawer({ kind: "bot", botId })}
            onOpenOffice={() => {
              setTeamSub("office");
              setDrawer(null);
            }}
            onPublishTask={() =>
              create({
                mode: currentSquadSummary.squad.defaultMode,
                projectId: currentSquadSummary.project?.id,
                cwd: currentSquadSummary.project?.rootPath,
                maxMembers: currentSquadSummary.squad.defaultBudget.maxMembers,
                maxRounds: currentSquadSummary.squad.defaultBudget.maxRounds,
              })
            }
            onOpenTaskModal={openTaskModal}
            onOpenMemoryAdd={() => setMemoryAddOpen(true)}
            onOpenConfigEngine={() => setEnvSetupOpen(true)}
            create={create}
            selectedTopicId={selectedTopicId}
            onSelectTopic={setSelectedTopicId}
          />
        );
      }
      const officeProject = data.projects.find((p) => p.id === officeProjectId);
      const officeBots = officeProject
        ? data.bots.filter((b) => officeProject.members.some((m) => m.botId === b.id))
        : data.bots;
      return (
        <>
          <header className="m-mhd">
            {expandBtn}
            <div className="m-mhd-title">
              <h3>
                {teamSub === "now"
                  ? "现在 · 谁在做什么"
                  : teamSub === "office"
                    ? "办公室视图"
                    : "同事市场"}
              </h3>
              {teamSub === "market" && (
                <div className="m-sub">按想做的事找，不用懂能力分类</div>
              )}
            </div>
            <div className="m-mhd-right">
              {teamSub === "office" && (
                <Select
                  variant="field"
                  ariaLabel="办公室范围"
                  value={officeProjectId}
                  onChange={setOfficeProjectId}
                  options={[
                    { value: "", label: "全部同事" },
                    ...data.projects.map((p) => ({
                      value: p.id,
                      label: projectLabel(p, data.projects),
                    })),
                  ]}
                />
              )}
              <button
                type="button"
                className="m-btn outline sm"
                disabled={readOnly}
                onClick={() => setEnvSetupOpen(true)}
              >
                配置引擎
              </button>
            </div>
          </header>

          <div className="m-main-scroll">
            {teamSub === "now" && (
              <>
                <p className="m-rule-note">
                  派活、跟进度可以直接找对应同事，或发到消息里一起讨论；遇到需要拍板的口径或验收节点，会统一汇总到「任务 · 待我决策」等你确认。
                </p>
                {!botsWithStatus.length ? (
                  <div className="m-empty-box">
                    <h4>还没有 AI 同事</h4>
                    <p>先添加一位同事，或从同事市场一键安装常用角色。</p>
                    <button
                      type="button"
                      className="m-btn"
                      disabled={readOnly}
                      onClick={() => setTeamSub("market")}
                    >
                      去同事市场看看
                    </button>
                  </div>
                ) : (
                  <div className="m-cards cols-3">
                    {botsWithStatus
                      .filter(({ bot }) => {
                        const q = teamSearch.trim().toLowerCase();
                        return !q || `${bot.name} ${getBotDisplayTitle(bot).displayName} ${bot.description}`.toLowerCase().includes(q);
                      })
                      .map(({ bot, status }) => {
                        const guide = getBotPersonaGuide(bot);
                        const disp = getBotDisplayTitle(bot);
                        return (
                          <article
                            key={bot.id}
                            className="m-card clickable"
                            onClick={() => setDrawer({ kind: "bot", botId: bot.id })}
                          >
                            <div className="m-card-hd">
                              <BotAvatar bot={bot} dotColor={status.dotColor} onMain />
                              <div className="m-card-hd-info">
                                <h4>{disp.displayName}</h4>
                                <div className="m-card-sub">
                                  {status.tone === "idle"
                                    ? guide.shortRole
                                    : `${guide.shortRole} · ${status.label}`}
                                </div>
                              </div>
                            </div>
                            <p>{status.tone === "idle" ? guide.whatIDo : status.sentence}</p>
                            <div className="m-card-ft">
                              <span>{engineLabel(bot.backend?.type, bot.backend?.preset)}</span>
                              <div className="m-card-ft-actions">
                                <button
                                  type="button"
                                  className="m-btn ghost sm"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openDmWithBot(bot);
                                  }}
                                >
                                  发消息
                                </button>
                                <button
                                  type="button"
                                  className="m-btn sm"
                                  disabled={readOnly || !bot.enabled}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    dispatchToBot(bot);
                                  }}
                                >
                                  派活
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                  </div>
                )}
              </>
            )}

            {teamSub === "office" && (
              <OfficeView
                key={officeProjectId || "all"}
                bots={officeBots}
                tasks={data.tasks}
                projectId={officeProject?.id}
                selectedBotId={drawer?.kind === "bot" ? drawer.botId : ""}
                onSelectBot={(botId) => setDrawer({ kind: "bot", botId })}
              />
            )}

            {/* 同事市场：精准对标图 3 的分段器 + 场景组合大卡片 */}
            {teamSub === "market" && (
              <>
                <div className="m-market-bar">
                  <div className="m-seg" role="tablist" aria-label="市场视图">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={marketSeg === "intent"}
                      className={marketSeg === "intent" ? "on" : ""}
                      onClick={() => setMarketSeg("intent")}
                    >
                      按想做的事 <small>{intentBundles.length}</small>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={marketSeg === "squads"}
                      className={marketSeg === "squads" ? "on" : ""}
                      onClick={() => setMarketSeg("squads")}
                    >
                      团队小队 <small>{squads.length}</small>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={marketSeg === "single"}
                      className={marketSeg === "single" ? "on" : ""}
                      onClick={() => setMarketSeg("single")}
                    >
                      单个同事 <small>{packages.length}</small>
                    </button>
                  </div>

                  <div className="m-market-tools">
                    <div className="m-inline-search">
                      <Search size={13} />
                      <input
                        type="search"
                        placeholder="搜索名称、能力、部门"
                        value={marketQuery}
                        onChange={(e) => setMarketQuery(e.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      className="m-btn outline sm"
                      disabled={readOnly}
                      onClick={() => setPublishOpen(true)}
                    >
                      发布我的同事
                    </button>
                  </div>
                </div>

                <div className="m-filter-row">
                  <div className="m-pills">
                    {(["全部", "已有", "可添加"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={"m-filter-pill" + (marketFilter === f ? " on" : "")}
                        onClick={() => setMarketFilter(f)}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <span className="m-market-hint">
                    没有找到想要的同事吗？
                    <button
                      type="button"
                      className="m-text-link brand"
                      disabled={readOnly}
                      onClick={() => setBotFormTarget(null)}
                    >
                      自己建一个
                    </button>
                  </span>
                </div>

                {marketSeg === "intent" && (
                  !intentBundles.length ? (
                    <div className="m-empty-box">
                      <h4>暂时没有匹配的场景组合</h4>
                      <p>清空筛选条件，或点击右上角自己创建一位专属同事。</p>
                      <button
                        type="button"
                        className="m-btn ghost sm"
                        onClick={() => {
                          setMarketFilter("全部");
                          setMarketQuery("");
                          setTeamSearch("");
                        }}
                      >
                        重置筛选
                      </button>
                    </div>
                  ) : (
                    <div className="m-cards">
                      {intentBundles.map((bundle) => {
                        const allAdded = bundle.uninstalled.length === 0;
                        const totalInstalls = bundle.packages.reduce(
                          (sum, p) => sum + (p.stats?.installCount || 0),
                          0,
                        );
                        const openBundleDrawer = () =>
                          setDrawer({
                            kind: "bundle",
                            title: bundle.meta.title,
                            starter: bundle.meta.starter,
                            uninstalledPackageIds: bundle.uninstalled.map((p) => p.packageId),
                            members: bundle.packages.map((pkg) => {
                              const instBot = pkg.installedBotId
                                ? data.bots.find((b) => b.id === pkg.installedBotId)
                                : undefined;
                              const guide = instBot ? getBotPersonaGuide(instBot) : undefined;
                              return {
                                id: pkg.packageId,
                                name: shortPkgLabel(pkg.name),
                                installedBot: instBot,
                                packageId: pkg.packageId,
                                avatarSrc: resolvePresetAvatarBySeed(pkg.name),
                                whatIDo: guide?.whatIDo || pkg.summary,
                                willAskBeforeStart:
                                  guide?.willAskBeforeStart ||
                                  "告诉我你想做的事和当前背景，有文档或目录也可以一起发我。",
                                samplePrompts:
                                  pkg.starterPrompts?.length
                                    ? pkg.starterPrompts.slice(0, 3)
                                    : guide?.samplePrompts || [
                                        `帮我用「${cleanPkgName(pkg.name)}」处理一件事`,
                                      ],
                              };
                            }),
                          });
                        return (
                          <article
                            className="m-bundle-card"
                            key={bundle.intent}
                            role="button"
                            tabIndex={0}
                            onClick={openBundleDrawer}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                openBundleDrawer();
                              }
                            }}
                          >
                            <div className="m-bundle-hd">
                              <h4>{bundle.meta.title}</h4>
                              <span className="m-bundle-count">{bundle.packages.length} 个同事</span>
                            </div>
                            <p className="m-bundle-sub">{bundle.meta.starter}</p>
                            <div className="m-bundle-members">
                              {bundle.packages.map((pkg) => {
                                const instBot = pkg.installedBotId
                                  ? data.bots.find((b) => b.id === pkg.installedBotId)
                                  : undefined;
                                const shortName = shortPkgLabel(pkg.name);
                                return (
                                  <div className="m-bundle-member" key={pkg.packageId}>
                                    {instBot ? (
                                      <BotAvatar bot={instBot} size="xs" onMain />
                                    ) : (
                                      <span className="m-av xs" aria-hidden="true">
                                        <span className="m-av-img-wrap">
                                          <img
                                            src={resolvePresetAvatarBySeed(pkg.name)}
                                            alt=""
                                            draggable={false}
                                          />
                                        </span>
                                      </span>
                                    )}
                                    <span className="m-bundle-member-name" title={cleanPkgName(pkg.name)}>
                                      {shortName}
                                    </span>
                                    <span className="m-bundle-member-line">
                                      <span className="m-bundle-member-desc" title={pkg.summary}>
                                        {plainSummaryText(pkg.summary, 28)}
                                      </span>
                                      {pkg.installedBotId && (
                                        <span className="m-bundle-have">已有</span>
                                      )}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                            <div className="m-bundle-ft">
                              <span>
                                {bundle.departments.slice(0, 2).join(" · ") || "官方"}
                                {totalInstalls > 0 ? ` · ${totalInstalls} 次安装` : ""}
                              </span>
                              {allAdded ? (
                                <span className="m-added-mark">
                                  <Check size={14} />
                                  已添加
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="m-btn m-bundle-cta"
                                  disabled={busy || readOnly}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void run(async () => {
                                      for (const pkg of bundle.uninstalled) {
                                        await api("marketplace/install", { packageId: pkg.packageId });
                                      }
                                    }, `已添加 ${bundle.uninstalled.length} 位同事到团队`);
                                  }}
                                >
                                  添加
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )
                )}

                {marketSeg === "squads" && (
                  <div className="m-cards">
                    {squads.map((sq) => {
                      const sqDesc = getSquadValueDesc(sq.id, sq.defaultMode);
                      const openSquadDrawer = () =>
                        setDrawer({
                          kind: "bundle",
                          title: sq.name,
                          starter: sqDesc,
                          uninstalledPackageIds: [],
                          members: sq.members.map((m) => {
                            const g = getBotPersonaGuide(m);
                            return {
                              id: m.id,
                              name: getBotDisplayTitle(m).firstName,
                              installedBot: m,
                              whatIDo: g.whatIDo,
                              willAskBeforeStart: g.willAskBeforeStart,
                              samplePrompts: g.samplePrompts,
                            };
                          }),
                        });
                      return (
                        <article
                          className="m-bundle-card m-squad-card"
                          key={sq.id}
                          role="button"
                          tabIndex={0}
                          onClick={openSquadDrawer}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openSquadDrawer();
                            }
                          }}
                        >
                          <div className="m-bundle-hd">
                            <h4>{sq.name}</h4>
                            <span className="m-bundle-count">{sq.members.length} 个同事</span>
                          </div>
                          <p className="m-bundle-sub">{sqDesc}</p>
                          <div className="m-bundle-members">
                            {sq.members.map((m) => {
                              const disp = getBotDisplayTitle(m);
                              const st = getUnifiedBotStatus(m, data.tasks);
                              return (
                                <div className="m-bundle-member" key={m.id}>
                                  <BotAvatar bot={m} size="xs" dotColor={st.dotColor} onMain />
                                  <span className="m-bundle-member-name">{disp.firstName}</span>
                                  <span className="m-bundle-member-line">
                                    <span className="m-bundle-member-desc">
                                      {getBotPersonaGuide(m).tagline}
                                    </span>
                                    {st.tone !== "idle" && (
                                      <span className="m-bundle-have">{st.label}</span>
                                    )}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {marketSeg === "single" && (
                  !filteredMarketPackages.length ? (
                    <div className="m-empty-box">
                      <h4>暂时没有匹配的同事包</h4>
                      <p>换个关键词试试，或自己新建一位同事。</p>
                    </div>
                  ) : (
                    <div className="m-cards">
                      {filteredMarketPackages.map((p) => {
                        const installed = Boolean(p.installedBotId);
                        const instBot = installed
                          ? data.bots.find((x) => x.id === p.installedBotId)
                          : undefined;
                        return (
                          <article className="m-card" key={p.packageId}>
                            <div className="m-card-hd">
                              {instBot ? (
                                <BotAvatar bot={instBot} size="sm" onMain />
                              ) : (
                                <span className="m-av sm" aria-hidden="true">
                                  <span className="m-av-img-wrap">
                                    <img
                                      src={resolvePresetAvatarBySeed(p.name)}
                                      alt=""
                                      draggable={false}
                                    />
                                  </span>
                                </span>
                              )}
                              <div className="m-card-hd-info">
                                <h4>{cleanPkgName(p.name)}</h4>
                                <div className="m-card-sub">
                                  {classifyPackageIntent(p)} · {p.department || "官方"}
                                </div>
                              </div>
                            </div>
                            <p>{plainSummaryText(p.summary, 68)}</p>
                            <div className="m-card-ft">
                              <span>v{p.latestVersion}</span>
                              {installed && p.hasUpdate ? (
                                <button
                                  type="button"
                                  className="m-btn sm"
                                  disabled={busy || readOnly}
                                  onClick={() =>
                                    void run(
                                      () =>
                                        api("marketplace/upgrade/" + urlId(p.installedBotId!), {}),
                                      "已升级",
                                    )
                                  }
                                >
                                  升级
                                </button>
                              ) : installed ? (
                                <button
                                  type="button"
                                  className="m-btn ghost sm"
                                  onClick={() => {
                                    if (instBot) setDrawer({ kind: "bot", botId: instBot.id });
                                  }}
                                >
                                  <Check size={13} />
                                  已添加
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="m-btn sm"
                                  disabled={busy || readOnly}
                                  onClick={() =>
                                    void run(
                                      () => api("marketplace/install", { packageId: p.packageId }),
                                      "已添加到团队",
                                    )
                                  }
                                >
                                  添加
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )
                )}
              </>
            )}
          </div>
        </>
      );
    }

    if (section === "library") {
      return (
        <>
          <header className="m-mhd">
            {expandBtn}
            <div className="m-mhd-title">
              <h3>
                {libSub === "all"
                  ? "资料库"
                  : libSub === "artifacts"
                    ? "交付产物"
                    : libSub === "memories"
                      ? "文档与记忆"
                      : "对外链接与项目"}
              </h3>
            </div>
            <div className="m-mhd-right">
              <button
                type="button"
                className="m-btn outline sm"
                disabled={readOnly}
                onClick={handleAddProject}
              >
                <FolderPlus size={13} />
                关联项目
              </button>
              <button
                type="button"
                className="m-icon-btn"
                title={libLayout === "grid" ? "切换为列表" : "切换为画廊"}
                aria-label="切换视图"
                onClick={() => setLibLayout((v) => (v === "grid" ? "list" : "grid"))}
              >
                {libLayout === "grid" ? <List /> : <LayoutGrid />}
              </button>
            </div>
          </header>

          <div className="m-main-scroll">
            {(libSub === "all" || libSub === "artifacts") && (
              <section className="m-section">
                <div className="m-section-hd">
                  <h4>交付产物</h4>
                  <span>全部 {filteredArtifacts.length}</span>
                </div>
                {!filteredArtifacts.length ? (
                  <div className="m-empty-box" style={{ padding: "24px 16px" }}>
                    <p>还没有交付产物，派发一个任务后，评审、计划和总结都会归档在这里。</p>
                  </div>
                ) : libLayout === "grid" ? (
                  <div className="m-cards cols-3">
                    {filteredArtifacts.slice(0, libSub === "all" ? 6 : 60).map((item) => (
                      <article
                        key={item.id}
                        className="m-card clickable"
                        onClick={() => setDrawer({ kind: "artifact", item })}
                      >
                        <div className="m-card-hd">
                          <span className="m-card-tag">{item.label}</span>
                          <span className="m-row-time" style={{ marginLeft: "auto" }}>
                            {time(item.updatedAt)}
                          </span>
                        </div>
                        <h4>{item.taskTitle}</h4>
                        <p>{plainSummaryText(item.body, 78)}</p>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="m-table-list">
                    {filteredArtifacts.slice(0, libSub === "all" ? 8 : 60).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="m-table-row"
                        onClick={() => setDrawer({ kind: "artifact", item })}
                      >
                        <span className="m-card-tag">{item.label}</span>
                        <span className="m-table-row-main">
                          <strong>{item.taskTitle}</strong>
                          <small>{plainSummaryText(item.body, 96)}</small>
                        </span>
                        <span className="m-row-time">{time(item.updatedAt)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {(libSub === "all" || libSub === "memories") && (
              <section className="m-section">
                <div className="m-section-hd">
                  <h4>文档与记忆</h4>
                  <span>全部 {filteredMemories.length}</span>
                </div>
                {!filteredMemories.length ? (
                  <div className="m-empty-box" style={{ padding: "24px 16px" }}>
                    <p>还没有记录长期约定，点左上「新建」把常用规范记下来。</p>
                    <button
                      type="button"
                      className="m-btn ghost sm"
                      disabled={readOnly}
                      onClick={() => setMemoryAddOpen(true)}
                    >
                      新建记忆
                    </button>
                  </div>
                ) : libLayout === "list" ? (
                  <div className="m-table-list">
                    {filteredMemories.slice(0, libSub === "all" ? 6 : 80).map((m) => {
                      const path = "memories/" + urlId(m.id);
                      const scopeLabel = m.scope === "team" ? "团队共享" : m.scope === "project" ? "项目专属" : "个人偏好";
                      return (
                        <div className="m-table-row" key={m.id} style={{ cursor: "default" }}>
                          <span className="m-card-tag">
                            {m.pinned ? "置顶 · " : ""}
                            {scopeLabel}
                          </span>
                          <span className="m-table-row-main">
                            <strong>{plainSummaryText(m.content, 68)}</strong>
                            <small>
                              {[
                                data.projects.find((p) => p.id === m.projectId)?.name || m.projectLabel || "全部",
                                m.tags.slice(0, 2).join(" · "),
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </small>
                          </span>
                          <div className="m-table-row-ops">
                            <button
                              type="button"
                              className="m-btn ghost sm"
                              disabled={busy || readOnly}
                              onClick={() =>
                                void run(
                                  () => api(path, { pinned: !m.pinned }, "PATCH"),
                                  m.pinned ? "已取消置顶" : "已置顶",
                                )
                              }
                            >
                              {m.pinned ? "取消置顶" : "置顶"}
                            </button>
                            <button
                              type="button"
                              className="m-btn danger-ghost sm"
                              disabled={busy || readOnly}
                              onClick={() => {
                                if (confirm("确定删除这条记忆？")) {
                                  void run(() => api(path, undefined, "DELETE"), "已删除");
                                }
                              }}
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="m-cards">
                    {filteredMemories.slice(0, libSub === "all" ? 6 : 80).map((m) => {
                      const path = "memories/" + urlId(m.id);
                      const scopeLabel = m.scope === "team" ? "团队共享" : m.scope === "project" ? "项目专属" : "个人偏好";
                      return (
                        <article className="m-card" key={m.id}>
                          <div className="m-card-hd">
                            <span className="m-card-tag">
                              {m.pinned ? "置顶 · " : ""}
                              {scopeLabel}
                            </span>
                            {m.tags.length > 0 && (
                              <span className="m-row-time" style={{ marginLeft: "auto" }}>
                                {m.tags.slice(0, 2).join(" · ")}
                              </span>
                            )}
                          </div>
                          <p style={{ WebkitLineClamp: 3 }}>{m.content}</p>
                          <div className="m-card-ft">
                            <span>{data.projects.find((p) => p.id === m.projectId)?.name || m.projectLabel || "全部"}</span>
                            <div className="m-card-ft-actions m-card-hover-actions">
                              <button
                                type="button"
                                className="m-btn ghost sm"
                                disabled={busy || readOnly}
                                onClick={() =>
                                  void run(
                                    () => api(path, { pinned: !m.pinned }, "PATCH"),
                                    m.pinned ? "已取消置顶" : "已置顶",
                                  )
                                }
                              >
                                <Pin size={12} />
                                {m.pinned ? "取消置顶" : "置顶"}
                              </button>
                              <button
                                type="button"
                                className="m-btn danger-ghost sm"
                                disabled={busy || readOnly}
                                onClick={() => {
                                  if (confirm("确定删除这条记忆？")) {
                                    void run(() => api(path, undefined, "DELETE"), "已删除");
                                  }
                                }}
                              >
                                删除
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {(libSub === "all" || libSub === "spaces") && (
              <section className="m-section">
                <div className="m-section-hd">
                  <h4>对外链接与项目</h4>
                  <span>全部 {filteredSpaces.length}</span>
                </div>
                {!filteredSpaces.length ? (
                  <div className="m-empty-box" style={{ padding: "24px 16px" }}>
                    <h4>这台电脑还没关联项目空间</h4>
                    <p>关联一个本机文件夹后，项目目录与仓库信息会集中收在这里。</p>
                    <button
                      type="button"
                      className="m-btn sm"
                      disabled={readOnly}
                      onClick={handleAddProject}
                    >
                      关联本地项目
                    </button>
                  </div>
                ) : libLayout === "list" ? (
                  <div className="m-table-list">
                    {filteredSpaces.map((p) => (
                      <div className="m-table-row" key={p.id} style={{ cursor: "default" }}>
                        <span className="m-row-icon neutral">
                          <FolderOpen />
                        </span>
                        <span className="m-table-row-main">
                          <strong>{p.name}</strong>
                          <small title={p.rootPath}>
                            {middleEllipsisPath(p.rootPath, 42)}
                            {p.git?.isGitRepo ? ` · ${p.git.branch || "默认分支"}` : ""}
                          </small>
                        </span>
                        <div className="m-table-row-ops">
                          <button
                            type="button"
                            className="m-btn ghost sm"
                            onClick={() => void handleOpenProject(p)}
                          >
                            打开目录
                          </button>
                          <button
                            type="button"
                            className="m-btn ghost sm"
                            disabled={readOnly}
                            onClick={() => setEditingProjectId(p.id)}
                          >
                            编辑
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="m-cards">
                    {filteredSpaces.map((p) => (
                      <article className="m-card" key={p.id}>
                        <div className="m-card-hd">
                          <span className="m-row-icon neutral">
                            <FolderOpen />
                          </span>
                          <div className="m-card-hd-info">
                            <h4>{p.name}</h4>
                            <div className="m-card-sub" title={p.rootPath}>
                              {middleEllipsisPath(p.rootPath, 34)}
                            </div>
                          </div>
                        </div>
                        <p>
                          {p.git?.isGitRepo
                            ? `仓库分支：${p.git.branch || "默认"}${p.git.remoteUrl ? ` · ${p.git.remoteUrl}` : ""}`
                            : "本地目录 · 未绑定远程仓库"}
                        </p>
                        <div className="m-card-ft">
                          <span>{p.members.length} 位成员</span>
                          <div className="m-card-ft-actions">
                            <button
                              type="button"
                              className="m-btn ghost sm"
                              onClick={() => void handleOpenProject(p)}
                            >
                              打开目录
                            </button>
                            <button
                              type="button"
                              className="m-btn ghost sm"
                              disabled={readOnly}
                              onClick={() => setEditingProjectId(p.id)}
                            >
                              编辑
                            </button>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        </>
      );
    }

    // plugins
    return (
      <>
        <header className="m-mhd">
          {expandBtn}
          <div className="m-mhd-title">
            <h3>
              {plugSub === "all"
                ? "插件"
                : plugSub === "connectors"
                  ? "连接器"
                  : plugSub === "skills"
                    ? "技能"
                    : "扩展"}
            </h3>
          </div>
          <div className="m-mhd-right">
            <button
              type="button"
              className="m-btn outline sm"
              disabled={enginesChecking}
              onClick={refreshEngines}
            >
              <RefreshCw size={13} className={enginesChecking ? "spin" : undefined} />
              {enginesChecking ? "检测中…" : "重新检测"}
            </button>
          </div>
        </header>

        <div className="m-main-scroll">
          {(plugSub === "all" || plugSub === "connectors") && (
            <section className="m-section">
              <div className="m-section-hd">
                <h4>连接器 · 执行引擎</h4>
                <span>全部 {connectorItems.length}</span>
              </div>
              <div className="m-cards cols-3">
                {connectorItems.map((c) => (
                  <article className="m-card" key={c.id}>
                    <div className="m-card-hd">
                      <h4 style={{ flex: 1 }}>{c.name}</h4>
                      <span className={"m-status-pill" + (c.available ? " running" : "")}>
                        {c.statusLabel}
                      </span>
                    </div>
                    <p>{c.desc}</p>
                    <div className="m-card-ft">
                      <span>{c.id === "pi-sdk" ? "内置" : "本机代理"}</span>
                      <button
                        type="button"
                        className={"m-btn sm " + (c.available ? "ghost" : "")}
                        disabled={readOnly}
                        onClick={() => setEnvSetupOpen(true)}
                      >
                        {c.actionLabel}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {(plugSub === "all" || plugSub === "skills") && (
            <section className="m-section">
              <div className="m-section-hd">
                <h4>技能 · 同事能力包</h4>
                <span>全部 {filteredSkillPackages.length}</span>
              </div>
              {!filteredSkillPackages.length ? (
                <div className="m-empty-box" style={{ padding: "24px 16px" }}>
                  <p>暂无匹配的技能包</p>
                </div>
              ) : (
                <div className="m-cards">
                  {filteredSkillPackages.map((p) => {
                    const installed = Boolean(p.installedBotId);
                    return (
                      <article className="m-card" key={p.packageId}>
                        <div className="m-card-hd">
                          <h4 style={{ flex: 1 }}>{cleanPkgName(p.name)}</h4>
                          <span className="m-card-tag">{classifyPackageIntent(p)}</span>
                        </div>
                        <p>{plainSummaryText(p.summary, 70)}</p>
                        <div className="m-card-ft">
                          <span>v{p.latestVersion} · {p.department || "官方"}</span>
                          {installed && p.hasUpdate ? (
                            <button
                              type="button"
                              className="m-btn sm"
                              disabled={busy || readOnly}
                              onClick={() =>
                                void run(
                                  () =>
                                    api("marketplace/upgrade/" + urlId(p.installedBotId!), {}),
                                  "已升级",
                                )
                              }
                            >
                              升级
                            </button>
                          ) : installed ? (
                            <span className="m-added-mark">
                              <Check size={13} />
                              已安装
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="m-btn sm"
                              disabled={busy || readOnly}
                              onClick={() =>
                                void run(
                                  () => api("marketplace/install", { packageId: p.packageId }),
                                  "已安装",
                                )
                              }
                            >
                              安装
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {(plugSub === "all" || plugSub === "extensions") && (
            <section className="m-section">
              <div className="m-section-hd">
                <h4>扩展 · 内置能力与环境检查</h4>
                <span>全部 {extensionItems.length}</span>
              </div>
              <div className="m-cards cols-3" style={{ marginBottom: 14 }}>
                {extensionItems.map((x) => (
                  <article className="m-card" key={x.id}>
                    <h4>{x.name}</h4>
                    <p>{x.desc}</p>
                    <div className="m-card-ft">
                      <span>{x.countLabel}</span>
                      <span className="m-status-pill running">内置</span>
                    </div>
                  </article>
                ))}
              </div>
              <DesktopDoctor />
            </section>
          )}
        </div>
      </>
    );
  }

  return (
    <div className={"m-shell" + (resizingList ? " is-resizing" : "")}>
      {/* 第一栏：54px 极简纯图标导航栏（对标实机图 1 / 图 4） */}
      <nav className="m-rail" aria-label="主导航">
        <div className="m-rail-drag" aria-hidden="true" />
        <button
          type="button"
          className="m-logo"
          title="Guse 工作台"
          aria-label="Guse 首页"
          onClick={() => goSection("msg")}
        >
          <GuseLogoMark />
        </button>

        <button
          type="button"
          className={"m-nav" + (section === "msg" ? " on" : "")}
          data-tip="消息"
          aria-label="消息"
          aria-current={section === "msg" ? "page" : undefined}
          onClick={() => goSection("msg")}
        >
          <NavMsgIcon />
          {decisionCount > 0 && <i className="m-nav-badge">{decisionCount}</i>}
        </button>
        <button
          type="button"
          className={"m-nav" + (section === "tasks" ? " on" : "")}
          data-tip="任务"
          aria-label="任务"
          aria-current={section === "tasks" ? "page" : undefined}
          onClick={() => goSection("tasks")}
        >
          <NavTaskIcon />
          {approvalCount > 0 && <i className="m-nav-badge">{approvalCount}</i>}
        </button>
        <button
          type="button"
          className={"m-nav" + (section === "team" ? " on" : "")}
          data-tip="团队"
          aria-label="团队"
          aria-current={section === "team" ? "page" : undefined}
          onClick={() => goSection("team")}
        >
          <NavTeamIcon />
        </button>
        <button
          type="button"
          className={"m-nav" + (section === "library" ? " on" : "")}
          data-tip="资料库"
          aria-label="资料库"
          aria-current={section === "library" ? "page" : undefined}
          onClick={() => goSection("library")}
        >
          <NavLibraryIcon />
        </button>
        <button
          type="button"
          className={"m-nav" + (section === "plugins" ? " on" : "")}
          data-tip="插件"
          aria-label="插件"
          aria-current={section === "plugins" ? "page" : undefined}
          onClick={() => goSection("plugins")}
        >
          <NavPluginIcon />
        </button>

        <div className="m-rail-sp" />

        <button
          type="button"
          className="m-nav"
          data-tip="设置"
          aria-label="设置"
          onClick={() => openSettings("appearance")}
        >
          <Settings />
        </button>

        <div className="m-me-wrap" ref={meRef}>
          <button
            type="button"
            className="m-me"
            aria-label="账号与空间菜单"
            aria-expanded={meMenuOpen}
            onClick={() => setMeMenuOpen((v) => !v)}
          >
            H
            <i className="m-me-dot" />
          </button>
          {meMenuOpen && (
            <div className="m-me-menu" role="menu">
              <div className="m-me-card">
                <span className="m-me">H</span>
                <div>
                  <strong>本机工作台</strong>
                  <small>{backendModeLabel(data.backendMode)} · {data.sync}</small>
                </div>
              </div>
              <div className="m-me-sep" />
              <button
                type="button"
                className="m-me-item"
                role="menuitem"
                onClick={() => openSettings("appearance")}
              >
                <Settings />
                <span>设置与外观</span>
              </button>
              <button
                type="button"
                className="m-me-item"
                role="menuitem"
                onClick={() => openSettings("models")}
              >
                <Cpu />
                <span>模型与引擎</span>
              </button>
              <button
                type="button"
                className="m-me-item"
                role="menuitem"
                onClick={() => openSettings("diagnostics")}
              >
                <Activity />
                <span>本机诊断</span>
                <span className="m-me-pill">{data.health?.status === "healthy" ? "正常" : "查看"}</span>
              </button>
              <div className="m-me-sep" />
              <button
                type="button"
                className="m-me-item"
                role="menuitem"
                onClick={() => {
                  setMeMenuOpen(false);
                  openDecisions();
                }}
              >
                <Inbox />
                <span>待我决策</span>
                <span className="m-me-pill">{approvalCount}</span>
              </button>
            </div>
          )}
        </div>
      </nav>

      {/* 第二栏：可收起、可拖拽调宽模块列表 */}
      <aside
        className={"m-list" + (listCollapsed ? " collapsed" : "")}
        aria-label="列表栏"
        style={
          listCollapsed
            ? undefined
            : ({ "--m-list-w": `${listWidth}px` } as React.CSSProperties)
        }
      >
        {renderSecondColumn()}
        {!listCollapsed && (
          <div
            className="m-list-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整列表栏宽度"
            aria-valuemin={LIST_WIDTH_MIN}
            aria-valuemax={getMaxListWidth()}
            aria-valuenow={listWidth}
            tabIndex={0}
            title="拖动调整宽度，双击恢复默认"
            onPointerDown={handleListResizeStart}
            onPointerMove={handleListResizeMove}
            onPointerUp={handleListResizeEnd}
            onPointerCancel={handleListResizeEnd}
            onDoubleClick={handleListResizeReset}
            onKeyDown={handleListResizeKey}
          />
        )}
      </aside>

      {/* 第三栏：主内容 */}
      <main className="m-main">{renderMainColumn()}</main>

      {/* 第四栏：右侧滑出详情抽屉 */}
      <MiraDrawer
        payload={drawer}
        data={data}
        run={run}
        busy={busy}
        readOnly={readOnly}
        approvalCount={approvalCount}
        onClose={() => setDrawer(null)}
        onDispatch={dispatchToBot}
        onGoDecisions={openDecisions}
        onAskBot={(b, prompt) => openDmWithBot(b, prompt)}
        onEditBot={(b) => setBotFormTarget(b)}
        onOpenTaskModal={openTaskModal}
        renderContract={(contractTask, sqId) => (
          <ContractDrawerBody
            task={contractTask}
            squad={squads.find((s) => s.id === sqId) || currentSquadSummary?.squad}
            data={data}
            run={run}
            busy={busy}
            readOnly={readOnly}
            onClose={() => setDrawer(null)}
            onOpenTaskModal={openTaskModal}
            onCreateTask={create}
          />
        )}
      />

      {/* 第五栏：44px 右侧工具微轨 + 贴右轻浮层（对标实机图 1 / 图 2 / 图 3） */}
      <div ref={toolAreaRef} style={{ display: "flex", flex: "none" }}>
        <aside className="m-toolrail" aria-label="快捷工具">
          <button
            type="button"
            className={"m-tool-btn" + (toolPop === "decisions" ? " on" : "")}
            data-tip="待我决策"
            aria-label="待我决策"
            onClick={() => setToolPop((v) => (v === "decisions" ? null : "decisions"))}
          >
            <Inbox />
            {approvalCount > 0 && <i className="m-tool-dot warn" />}
          </button>
          <button
            type="button"
            className={"m-tool-btn" + (toolPop === "quick" ? " on" : "")}
            data-tip="快速起步"
            aria-label="快速起步"
            onClick={() => setToolPop((v) => (v === "quick" ? null : "quick"))}
          >
            <LayoutGrid />
          </button>

          <div className="m-rail-sp" />

          <button
            type="button"
            className={"m-tool-btn" + (toolPop === "status" ? " on" : "")}
            data-tip="本机与引擎"
            aria-label="本机与引擎"
            onClick={() => setToolPop((v) => (v === "status" ? null : "status"))}
          >
            <Monitor />
            <i className={"m-tool-dot " + (offline || data.health?.status === "unhealthy" ? "warn" : "ok")} />
          </button>
          <button
            type="button"
            className={"m-tool-btn" + (toolPop === "help" ? " on" : "")}
            data-tip="快捷键与说明"
            aria-label="快捷键与说明"
            onClick={() => setToolPop((v) => (v === "help" ? null : "help"))}
          >
            <HelpCircle />
          </button>
        </aside>

        {/* 图 2 同款：快速起步贴右浮层 */}
        {toolPop === "quick" && (
          <div className="m-pop-card" role="dialog" aria-label="快速起步">
            <div className="m-pop-hd">
              <strong>快速起步</strong>
              <button
                type="button"
                className="m-icon-btn"
                title="引擎与环境设置"
                aria-label="引擎与环境设置"
                onClick={() => {
                  setToolPop(null);
                  setEnvSetupOpen(true);
                }}
              >
                <SlidersHorizontal size={15} />
              </button>
            </div>
            <div className="m-pop-body">
              <div className="m-pop-hero">
                <div className="m-pop-hero-ic">
                  <LayoutGrid size={22} />
                </div>
                <h4>交给 AI 团队一件事</h4>
              </div>
              <div className="m-pop-sec-label">常用场景</div>
              {QUICK_STARTS.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  className="m-quick-card"
                  disabled={readOnly}
                  onClick={() => {
                    setToolPop(null);
                    create({
                      mode: q.mode,
                      title: q.title,
                      requirement: q.prompt,
                      projectId: data.projects[0]?.id,
                      cwd: data.projects[0]?.rootPath,
                    });
                  }}
                >
                  <div className="m-quick-card-main">
                    <strong>{q.title}</strong>
                    <small>{q.desc}</small>
                  </div>
                  <ChevronRight size={15} />
                </button>
              ))}
              <div className="m-pop-foot">
                <button
                  type="button"
                  className="m-btn"
                  disabled={readOnly}
                  onClick={() => {
                    setToolPop(null);
                    create({
                      mode: "code-and-verify",
                      projectId: data.projects[0]?.id,
                      cwd: data.projects[0]?.rootPath,
                    });
                  }}
                >
                  <Plus size={14} />
                  新建任务
                </button>
                <div className="m-pop-foot-links">
                  <button
                    type="button"
                    className="m-text-link"
                    onClick={() => setToolPop("help")}
                  >
                    怎么用
                  </button>
                  <button
                    type="button"
                    className="m-text-link"
                    onClick={() => openSettings("models")}
                  >
                    引擎设置
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 待我决策快速预览浮层 */}
        {toolPop === "decisions" && (
          <div className="m-pop-card" role="dialog" aria-label="待我决策">
            <div className="m-pop-hd">
              <strong>待我决策（{approvalCount}）</strong>
              <button
                type="button"
                className="m-text-link brand"
                onClick={openDecisions}
              >
                去任务页 →
              </button>
            </div>
            <div className="m-pop-body">
              {!reviews.length ? (
                <div className="m-empty-box" style={{ padding: "24px 8px" }}>
                  <h4>全部处理完了</h4>
                  <p>当前没有等你验收或拍板的任务。</p>
                </div>
              ) : (
                reviews.slice(0, 6).map((t) => (
                  <button
                    key={t.taskId}
                    type="button"
                    className="m-quick-card"
                    onClick={() => {
                      setToolPop(null);
                      openTaskModal(t.taskId);
                    }}
                  >
                    <div className="m-quick-card-main">
                      <strong>{title(t)}</strong>
                      <small>{time(t.updatedAt)} · {taskShortStatus(t)}</small>
                    </div>
                    <ChevronRight size={15} />
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* 本机与引擎状态浮层 */}
        {toolPop === "status" && (
          <div className="m-pop-card bottom" role="dialog" aria-label="本机与引擎状态">
            <div className="m-pop-hd">
              <strong>本机与引擎</strong>
              <span className={"m-status-pill" + (offline ? " decision" : " running")}>
                {offline ? "连接异常" : data.sync}
              </span>
            </div>
            <div className="m-pop-body">
              <div className="m-set-item">
                <div>
                  <strong>{data.overview?.service?.model || data.overview?.service?.primaryModel || "内置引擎"}</strong>
                  <small>
                    {backendModeLabel(data.backendMode)} · 通道{healthLabel(data.health?.status)}
                  </small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>{activeBotList.length} 位在岗同事</strong>
                  <small>
                    {[
                      decisionCount > 0 ? `${decisionCount} 人等你决策` : "",
                      runningBotCount > 0 ? `${runningBotCount} 人工作中` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "都在岗，随时可以派活"}
                  </small>
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  type="button"
                  className="m-btn sm"
                  style={{ flex: 1 }}
                  onClick={() => openSettings("models")}
                >
                  配置引擎
                </button>
                <button
                  type="button"
                  className="m-btn ghost sm"
                  style={{ flex: 1 }}
                  onClick={() => openSettings("diagnostics")}
                >
                  系统诊断
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 快捷键与帮助浮层 */}
        {toolPop === "help" && (
          <div className="m-pop-card bottom" role="dialog" aria-label="快捷键与使用说明">
            <div className="m-pop-hd">
              <strong>使用提示与快捷键</strong>
              <button
                type="button"
                className="m-icon-btn"
                aria-label="关闭"
                onClick={() => setToolPop(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="m-pop-body">
              <div className="m-set-item">
                <div>
                  <strong>Ctrl + K</strong>
                  <small>随时搜索同事、任务、话题或快速切换页面</small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>Tab 一键填入</strong>
                  <small>输入框为空时按 Tab 直接填入推荐提问</small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>@ 邀请同事</strong>
                  <small>在对话里输入 @ 即可呼叫任意同事加入讨论</small>
                </div>
              </div>
              <div className="m-set-item">
                <div>
                  <strong>Esc 关闭浮层</strong>
                  <small>一键收起详情抽屉、搜索或设置弹框</small>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 设置大弹框 */}
      <MiraSettings
        open={settingsOpen}
        initialTab={settingsTab}
        data={data}
        themePref={themePref}
        onChangeTheme={setThemePref}
        onClose={() => setSettingsOpen(false)}
        onAddBot={() => setBotFormTarget(null)}
        onOpenEnvSetup={() => setEnvSetupOpen(true)}
        onAddProject={handleAddProject}
        onEditProject={(p) => setEditingProjectId(p.id)}
        onOpenProject={(p) => void handleOpenProject(p)}
        readOnly={readOnly}
        run={run}
      />

      {/* 全局搜索 Ctrl+K */}
      <dialog
        ref={cmdDialogRef}
        className="m-cmd-dialog"
        aria-label="全局搜索"
        onCancel={(e) => {
          e.preventDefault();
          setCmdOpen(false);
        }}
        onClick={(e) => {
          if (e.target === cmdDialogRef.current) setCmdOpen(false);
        }}
        {...({ closedby: "any" } as Record<string, unknown>)}
      >
        <div className="m-cmd-hd">
          <Search size={15} />
          <input
            ref={cmdInputRef}
            placeholder="搜索同事、任务、话题或去任何页面…"
            value={cmdQuery}
            onChange={(e) => {
              setCmdQuery(e.target.value);
              setCmdIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (cmdItems.length) setCmdIndex((i) => (i + 1) % cmdItems.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (cmdItems.length) setCmdIndex((i) => (i - 1 + cmdItems.length) % cmdItems.length);
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const picked = cmdItems[cmdIndex];
                if (picked) {
                  setCmdOpen(false);
                  picked.onSelect();
                }
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="m-cmd-list">
          {!cmdItems.length ? (
            <div className="m-empty-box" style={{ padding: "28px 16px" }}>
              <p>没有匹配的结果</p>
            </div>
          ) : (
            (["AI 同事", "任务", "话题", "快捷跳转"] as const).map((group) => {
              const items = cmdItems
                .map((it, idx) => ({ it, idx }))
                .filter((x) => x.it.group === group);
              if (!items.length) return null;
              return (
                <div className="m-cmd-group" key={group}>
                  <div className="m-cmd-group-title">{group}</div>
                  {items.map(({ it, idx }) => (
                    <button
                      key={it.id}
                      type="button"
                      className={"m-cmd-item" + (idx === cmdIndex ? " active" : "")}
                      onMouseEnter={() => setCmdIndex(idx)}
                      onClick={() => {
                        setCmdOpen(false);
                        it.onSelect();
                      }}
                    >
                      <span>{it.label}</span>
                      {it.meta && <small>{it.meta}</small>}
                    </button>
                  ))}
                </div>
              );
            })
          )}
        </div>
      </dialog>

      {/* 复用已有功能弹窗 */}
      {botFormTarget !== undefined && (
        <BotForm
          bot={botFormTarget || undefined}
          close={() => setBotFormTarget(undefined)}
          data={data}
          run={run}
          busy={busy}
        />
      )}

      {envSetupOpen && (
        <EnvSetupModal
          data={data}
          busy={busy}
          readOnly={readOnly}
          run={run}
          close={() => setEnvSetupOpen(false)}
        />
      )}

      {addingProject && (
        <ProjectForm
          create={addingProject === "create"}
          hint={addingProject === "create" ? "" : addingProject}
          run={run}
          busy={busy}
          submit={importProjectPath}
          close={() => setAddingProject("")}
        />
      )}

      {editedProject && (
        <ProjectEditor
          data={data}
          project={editedProject}
          busy={busy}
          run={run}
          close={() => setEditingProjectId("")}
          removed={() => {
            if (officeProjectId === editedProject.id) setOfficeProjectId("");
            setEditingProjectId("");
          }}
        />
      )}

      {copyPath && (
        <Modal title="复制项目路径" close={() => setCopyPath("")}>
          <p>请手动复制下面的目录路径：</p>
          <input
            className="w-full"
            readOnly
            autoFocus
            value={copyPath}
            onFocus={(e) => e.target.select()}
          />
        </Modal>
      )}

      {memoryAddOpen && (
        <Modal title="新建记忆" close={() => setMemoryAddOpen(false)}>
          <Form
            busy={busy}
            submit="保存"
            save={(f) =>
              run(async () => {
                await api("memories", {
                  ...Object.fromEntries(f),
                  scope: memoryScope,
                  kind: "static",
                  pinned: f.has("pinned"),
                  mode: "manual",
                });
                setMemoryAddOpen(false);
              }, "已保存记忆")
            }
          >
            <div className="form-field">
              <span className="form-label">范围</span>
              <Select
                variant="field"
                ariaLabel="记忆范围"
                value={memoryScope}
                onChange={(v) => setMemoryScope(v as "team" | "project" | "bot")}
                options={[
                  { value: "team", label: "团队共享" },
                  { value: "project", label: "项目专属" },
                  { value: "bot", label: "个人偏好" },
                ]}
              />
            </div>
            {memoryScope === "project" && (
              <label className="form-field">
                所属项目
                <select name="projectId" required defaultValue={data.projects[0]?.id || ""}>
                  <option value="">选择项目</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {memoryScope === "bot" && (
              <label className="form-field">
                AI 同事
                <select name="botId" required defaultValue={data.bots[0]?.id || ""}>
                  {data.bots.map((b) => (
                    <option key={b.id} value={b.id}>
                      {getBotDisplayTitle(b).displayName}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Field name="content" label="内容 *" required area={4} placeholder="写下希望团队长期记住的规则或口径…" />
            <Field name="tags" label="标签（可选）" placeholder="用逗号分隔" />
            <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="checkbox" name="pinned" /> 置顶显示，优先带入对话和派活
            </label>
          </Form>
        </Modal>
      )}

      {publishOpen && (
        <Modal title="发布我的同事" close={() => setPublishOpen(false)}>
          <Form
            busy={busy}
            submit="发布"
            save={(f) =>
              run(async () => {
                await api("marketplace/publish", {
                  ...Object.fromEntries(f),
                  includePersonalMemories: false,
                  useLlmSanitize: false,
                });
                setPublishOpen(false);
              }, "已发布到同事市场")
            }
          >
            <label className="form-field">
              选择同事
              <select name="botId" required defaultValue={data.bots[0]?.id || ""}>
                {data.bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {getBotDisplayTitle(b).displayName}
                  </option>
                ))}
              </select>
            </label>
            <Field name="changelog" label="这次更新了什么" area={3} placeholder="简单写一句话说明" />
          </Form>
        </Modal>
      )}

      {children}
    </div>
  );
}

export { removeProject, roles, Action, Check, Plus, BotIcon };
