import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Activity,
  AlertCircle,
  ArrowUp,
  AtSign,
  Brain,
  Briefcase,
  Check,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  Cpu,
  Ellipsis,
  FileText,
  FolderOpen,
  Gauge,
  GitBranch,
  Inbox,
  Layers,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  Mic,
  PanelLeft,
  PanelRight,
  Paperclip,
  Plus,
  Search,
  ShieldCheck,
  SquareTerminal,
  Store,
  UserRound,
  Users,
  X,
} from "lucide-react";
import {
  api,
  backendModeLabel,
  fullTime,
  healthLabel,
  modes,
  statuses,
  stepStatusLabel,
  time,
  title,
  urlId,
  type Data,
  type Draft,
  type Run,
  type Task,
} from "./data";
import { DesktopDoctor } from "./DesktopDoctor";
import { Avatar, FaceAvatarImg, Modal, Select } from "./kit";
import { PRESET_AVATAR_MAP, resolveBotAvatarUrl } from "./avatars";
import { Board } from "./Tasks";
import { MainChat } from "./Lobby";
import { BotForm, Market, Memory, roles as botRoleLabels, Stream, Team } from "./Resources";
import {
  botPermissionInfo,
  extractBotLiveSnippet,
  resolveBotOfficeStatus,
} from "./OfficeView";
import { EnvSetupModal } from "./EnvSetupModal";
import {
  PROJECT_REPOS_KEY,
  SQUAD_PROJECTS_KEY,
  avatarToneIndex,
  botShortName,
  deriveSquads,
  humanizeIssue,
  inferTaskSquad,
  isArbitrationTask,
  isDecisionTask,
  isPseudoWorkSummary,
  loadRecord,
  middleEllipsisPath,
  projectName,
  saveRecord,
  sortActiveTasks,
  sortRunningTasks,
  summarizeSquadEngines,
  summarizeSquadEnginesShort,
  summarizeSquadStatus,
  summarizeTaskOneLiner,
  summarizeWorkspacePulse,
  taskDotTone,
  taskShortStatus,
  type Squad,
} from "./squads";

export type View = "desk" | "tasks" | "stream" | "team" | "memory" | "market";
type CenterMode = "chat" | "goal" | "task" | "approvals";

const Markdown = lazy(() => import("./Markdown"));
type ThreadProps = {
  data: Data;
  run: Run;
  busy: boolean;
  open: (id: string) => void;
};
type Props = ThreadProps & {
  view: View;
  navigate: (view: View) => void;
  create: (draft: Draft) => void;
  children?: React.ReactNode;
};
type Room = Data["topics"][number];
const viewTitles: Record<Exclude<View, "desk">, string> = {
  tasks: "任务中心",
  stream: "执行动态",
  team: "AI 同事",
  memory: "团队记忆",
  market: "同事市场",
};
const CUSTOM_DIR_VALUE = "__custom__";
const LEFT_WIDTH_KEY = "pi-workbench-left-width";
const RIGHT_COLLAPSED_KEY = "pi-workbench-right-collapsed";
const DEFAULT_LEFT_WIDTH = 256;
const MIN_LEFT_WIDTH = 200;
const MAX_LEFT_WIDTH = 360;

const clampLeftWidth = (w: number) =>
  Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, Math.round(w)));

function loadLeftWidth(): number {
  try {
    const raw = localStorage.getItem(LEFT_WIDTH_KEY);
    if (!raw) return DEFAULT_LEFT_WIDTH;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clampLeftWidth(parsed) : DEFAULT_LEFT_WIDTH;
  } catch {
    return DEFAULT_LEFT_WIDTH;
  }
}

function saveLeftWidth(w: number) {
  try {
    localStorage.setItem(LEFT_WIDTH_KEY, String(clampLeftWidth(w)));
  } catch {
    // 忽略受限环境写入失败
  }
}

const pending = (m: Room["messages"][number]) =>
  !m.linkedTaskId && !m.draftDismissed && (m.taskDraft || m.isProposal);
const documents = (t: Task) => {
  const realSummary = isPseudoWorkSummary(t) ? "" : t.workSummary;
  return [
    ["产品评审", t.prdReport],
    ["研发计划", t.rdPlan],
    ["测试用例", t.qaTestcases],
    ["交付总结", realSummary],
    ["验证反馈", t.verifyFeedback || ""],
  ].filter(
    ([, body], i, all) =>
      body?.trim() && all.findIndex((d) => d[1] === body) === i,
  );
};
const key = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
const isToday = (s: string) => {
  const d = new Date(s);
  return (
    !Number.isNaN(d.getTime()) && d.toDateString() === new Date().toDateString()
  );
};
const shortClock = (s: string) => {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
};

function taskFeedIcon(t: Task) {
  if (t.status === "IN_REVIEW") return <Clock3 />;
  if (t.status === "RUNNING") return <LoaderCircle />;
  if (t.status === "DONE") return <Check />;
  if (t.status === "FAILED" || t.status === "ABORTED") return <AlertCircle />;
  return <FileText />;
}

function MemberAvatarItem({
  bot,
  busyTask,
  onClick,
  showHint,
  showDot = false,
}: {
  bot: Data["bots"][number];
  busyTask?: Task;
  onClick: () => void;
  showHint?: string;
  showDot?: boolean;
}) {
  const dotClass = !bot.enabled ? "off" : busyTask ? "busy" : "";
  const statusText = !bot.enabled
    ? "已停用"
    : busyTask
      ? statuses[busyTask.status]
      : "空闲";
  return (
    <button
      type="button"
      className="d-av"
      title={showHint || `${bot.name} · ${statusText}`}
      onClick={onClick}
    >
      <span
        className={`d-face avatar-t${avatarToneIndex(bot.name)}`}
        aria-hidden="true"
      >
        <FaceAvatarImg
          src={resolveBotAvatarUrl(bot)}
          fallback={bot.name.trim().slice(0, 1) || "?"}
        />
        {showDot && (
          <i className={"d-st" + (dotClass ? " " + dotClass : "")} />
        )}
      </span>
      <span className="d-av-name">{botShortName(bot.name)}</span>
    </button>
  );
}

function ActivityRow({
  icon,
  title: itemTitle,
  subtitle,
  meta,
  metaTitle,
  tooltip,
  active,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  meta?: string;
  metaTitle?: string;
  tooltip?: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={"d-feed-item" + (active ? " on" : "")}
      title={tooltip || [itemTitle, subtitle, meta].filter(Boolean).join(" · ")}
      onClick={onClick}
    >
      <span className="d-feed-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="d-feed-main">
        <span className="d-feed-title">{itemTitle}</span>
        {subtitle && <span className="d-feed-sub">{subtitle}</span>}
      </span>
      {meta && (
        <span className="d-feed-time" title={metaTitle}>
          {meta}
        </span>
      )}
    </button>
  );
}
const examples = [
  ["prd-review", "评审一份需求文档：列出风险、缺口与可验收标准"],
  ["code-and-verify", "修完一个 Bug：说明现象、复现步骤与预期结果，并独立验收"],
  ["rd-pipeline", "把需求拆成开发任务和测试用例"],
] as const;

type CmdEntry = {
  id: string;
  group: "小队" | "任务与历史" | "讨论话题" | "快捷入口";
  label: string;
  meta?: string;
  tone?: string;
  disabled?: boolean;
  onSelect: () => void;
};

function Thread({
  task: t,
  data,
  squads,
  busy,
  run,
  readDoc,
}: ThreadProps & {
  task: Task;
  squads: Squad[];
  readDoc: (doc: string[]) => void;
}) {
  const [feedback, setFeedback] = useState<string>();
  const steps = t.steps || [];
  const last = steps.at(-1);
  const botId = t.activeBotId || last?.botId || t.assignedBotId;
  const actorName = data.bots.find((b) => b.id === botId)?.name || "";
  const sq = inferTaskSquad(t, squads);
  const subject = actorName || sq?.name || "团队";
  const arbitration = isArbitrationTask(t);
  const ready = t.status === "IN_REVIEW";
  const blocked = data.backendMode === "go-only" || busy;
  const docs = documents(t);
  const oneLiner = summarizeTaskOneLiner(t, actorName, sq?.name);
  const rawIssue = t.breakerReason || t.error || t.pausedReason;
  const reqText = (t.requirement || "").replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  const recentSteps = steps.slice(-2).reverse();
  const latestDocPreview = docs.length
    ? String(docs[0][1] || "")
        .replace(/^#+\s*/gm, "")
        .replace(/[*_`~>|]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140)
    : "";
  const botName = (id?: string) =>
    id ? data.bots.find((b) => b.id === id)?.name || id : "";
  const path = "tasks/" + urlId(t.taskId) + "/";
  const act = (reject: boolean) =>
    run(
      async () => {
        if (reject && !feedback?.trim()) throw Error("请填写修改意见");
        await api(
          path + (reject ? "reject" : "approve"),
          reject ? { feedback: feedback?.trim() } : { note: "人工确认通过" },
        );
        setFeedback(undefined);
      },
      reject
        ? "已打回重做 · 已记下本次教训，下次同类任务自动带上"
        : "验收通过 · 已为对应同事沉淀本次成功经验",
    );

  return (
    <div className="d-narrative">
      <section className="d-status-banner" aria-label="当前状态">
        <div className="d-status-head">
          <span className={"d-dot " + taskDotTone(t)} />
          <strong>{subject}</strong>
          <span className="d-status-pill">{taskShortStatus(t)}</span>
          <time
            className="d-meta"
            dateTime={t.updatedAt}
            title={fullTime(t.updatedAt)}
          >
            {time(t.updatedAt)}
          </time>
        </div>
        {!ready && (
          <>
            <p className="d-status-summary">{oneLiner}</p>
            {reqText && (
              <p className="d-req-quote">
                <span>
                  目标：{reqText.slice(0, 110)}
                  {reqText.length > 110 ? "…" : ""}
                </span>
                {reqText.length > 110 && (
                  <button
                    type="button"
                    className="d-link"
                    onClick={() => readDoc(["完整目标", t.requirement!])}
                  >
                    展开全文
                  </button>
                )}
              </p>
            )}
          </>
        )}
      </section>

      {ready && (
        <section className="d-decision-box" aria-label="待你决策">
          <div className="d-decision-head">
            <strong>{arbitration ? "需要你的决定" : "等你验收"}</strong>
            <small>
              {arbitration
                ? "执行已暂停，请先查看前因后再拍板"
                : "请对照以下重点与验收标准确认是否通过"}
            </small>
          </div>

          <dl className="d-decision-facts">
            <dt>{arbitration ? "卡住原因" : "当前进展"}</dt>
            <dd className={arbitration ? "d-fact-warn" : ""}>
              {oneLiner}
            </dd>

            {reqText && (
              <>
                <dt>任务前因</dt>
                <dd>
                  {reqText.slice(0, 120)}
                  {reqText.length > 120 ? "…" : ""}
                  {reqText.length > 120 && (
                    <button
                      type="button"
                      className="d-fact-link"
                      onClick={() => readDoc(["完整目标", t.requirement!])}
                    >
                      查看完整目标
                    </button>
                  )}
                </dd>
              </>
            )}

            <dt>阶段产出</dt>
            <dd>
              {docs.length > 0 ? (
                <div className="d-decision-docs">
                  {docs.map(([label, body]) => (
                    <button
                      key={String(label)}
                      type="button"
                      className="d-doc-inline"
                      onClick={() => readDoc([String(label), String(body)])}
                    >
                      <FileText size={13} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <span className="d-fact-muted">
                  暂无产出文档{arbitration ? "（任务尚未完成执行）" : ""}
                </span>
              )}
              {latestDocPreview && (
                <p className="d-fact-preview">
                  重点摘录：{latestDocPreview}
                  {String(docs[0][1] || "").length > 140 ? "…" : ""}
                </p>
              )}
            </dd>

            {recentSteps.length > 0 && (
              <>
                <dt>最近动态</dt>
                <dd>
                  <ul className="d-fact-steps">
                    {recentSteps.map((s) => (
                      <li key={s.id}>
                        <time dateTime={s.ts} title={fullTime(s.ts)}>
                          {time(s.ts)}
                        </time>
                        <span>
                          {s.botId ? `${botName(s.botId)} · ` : ""}
                          {s.title.replace(/人工仲裁/g, "人工决定")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
          </dl>

          {!!t.acceptanceCriteria?.length && (
            <div className="d-criteria-wrap">
              <div className="d-criteria-title">
                验收标准（{t.acceptanceCriteria.length} 条）
              </div>
              <ul className="d-criteria-list">
                {t.acceptanceCriteria.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {feedback !== undefined && (
            <textarea
              className="d-feedback-input"
              rows={2}
              aria-label="修改意见"
              placeholder="说明需要修改的地方"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          )}
          <div className="d-actions">
            {feedback === undefined ? (
              <>
                <button
                  type="button"
                  className="d-primary"
                  disabled={blocked}
                  onClick={() => act(false)}
                >
                  <Check size={14} />
                  验收通过
                </button>
                <button
                  type="button"
                  disabled={blocked}
                  onClick={() => setFeedback("")}
                >
                  提出修改
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="d-primary"
                  disabled={blocked || !feedback.trim()}
                  onClick={() => act(true)}
                >
                  打回重做
                </button>
                <button
                  type="button"
                  onClick={() => setFeedback(undefined)}
                >
                  取消
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {(t.mode === "rd-pipeline" ||
        t.mode === "code-and-verify" ||
        !!t.teamMessages?.length ||
        (t.streamPreview && t.status === "RUNNING")) && (
        <section className="d-task-timeline" aria-label="进展与产出">
          {t.mode === "rd-pipeline" && (
            <div className="d-steps">
              {["产品", "研发", "测试"].map((s, i) => (
                <span
                  key={s}
                  className={
                    [t.prdReport, t.rdPlan, t.qaTestcases][i] ? "complete" : ""
                  }
                >
                  {i + 1}　{s}
                </span>
              ))}
            </div>
          )}
          {t.mode === "code-and-verify" && (
            <div className="d-steps">
              {["编码实现", "独立验收"].map((s, i) => (
                <span
                  key={s}
                  className={[t.workSummary, t.verifyFeedback][i] ? "complete" : ""}
                >
                  {i + 1}　{s}
                </span>
              ))}
            </div>
          )}
          {!!t.teamMessages?.length && (
            <div className="handoff-chain" aria-label="接力交接记录">
              <div className="handoff-chain-title">
                交接记录（{t.teamMessages.length} 次 · 上下文自动延续）
              </div>
              <div className="handoff-chain-list">
                {t.teamMessages.map((m, i) => {
                  const targetName = m.toBotId
                    ? botName(m.toBotId)
                    : m.action === "complete"
                      ? "交付待验收"
                      : m.action === "escalate"
                        ? "等你决策"
                        : "";
                  const actionTag =
                    m.action === "complete"
                      ? "收口交付"
                      : m.action === "escalate"
                        ? "申请决策"
                        : "交接";
                  return (
                    <div key={`ho-${i}`} className="handoff-chain-row">
                      <span className="handoff-from">{m.fromBotName}</span>
                      <span className="handoff-arrow" aria-hidden="true">→</span>
                      <span className="handoff-to">{targetName || "下一环节"}</span>
                      <span className={`handoff-tag ${m.action || "handoff"}`}>
                        {actionTag}
                      </span>
                      {m.message && (
                        <span className="handoff-msg" title={m.message}>
                          {m.message}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {t.teamMessages?.map((m, i) => {
            const msgBot = data.bots.find(
              (b) => b.id === m.fromBotId || b.name === m.fromBotName,
            );
            return (
              <div key={i} className="d-reply">
                <div className="d-reply-head">
                  <Avatar
                    name={m.fromBotName}
                    src={msgBot ? resolveBotAvatarUrl(msgBot) : undefined}
                  />
                  <strong>{m.fromBotName}</strong>
                  <time
                    className="d-meta"
                    dateTime={m.ts}
                    title={fullTime(m.ts)}
                  >
                    {time(m.ts)}
                  </time>
                </div>
                <Suspense fallback={<p>{m.content || m.message}</p>}>
                  <Markdown text={m.content || m.message || ""} />
                </Suspense>
              </div>
            );
          })}
          {t.streamPreview && t.status === "RUNNING" && (
            <div className="d-reply">
              <Suspense fallback={<p>{t.streamPreview}</p>}>
                <Markdown text={t.streamPreview} />
              </Suspense>
            </div>
          )}
        </section>
      )}

      {(steps.length > 0 || !!rawIssue || !!t.requiredTags?.length) && (
        <details className="d-tech-details">
          <summary>查看执行明细（{steps.length} 条）</summary>
          {rawIssue && (
            <p className="d-tech-line">
              原始诊断：{rawIssue}
            </p>
          )}
          {!!t.requiredTags?.length && (
            <p className="d-tech-line">
              需求标签：{t.requiredTags.join(" / ")}
            </p>
          )}
          {steps.map((s) => (
            <p key={s.id} className="d-tech-line">
              {time(s.ts)} · {s.botId ? `${botName(s.botId)} · ` : ""}
              {s.title} · {stepStatusLabel(s.status)}
              {s.detail ? `\n${s.detail}` : ""}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}

function ApprovalQueue({
  reviews,
  topics,
  bots,
  squads,
  busy,
  readOnly,
  run,
  create,
  onOpenTask,
  onOpenTopic,
  onShowLeft,
  onShowRight,
}: {
  reviews: Task[];
  topics: Room[];
  bots: Data["bots"];
  squads: Squad[];
  busy: boolean;
  readOnly: boolean;
  run: Run;
  create: (draft: Draft) => void;
  onOpenTask: (t: Task) => void;
  onOpenTopic: (topicId: string) => void;
  onShowLeft: () => void;
  onShowRight: () => void;
}) {
  const [rejectingId, setRejectingId] = useState("");
  const [feedbackMap, setFeedbackMap] = useState<Record<string, string>>({});
  const pendingProposals = useMemo(
    () =>
      topics.flatMap((topic) =>
        (topic.messages || [])
          .filter(pending)
          .map((msg) => ({ topic, msg })),
      ),
    [topics],
  );
  const totalCount = reviews.length + pendingProposals.length;
  const blocked = readOnly || busy;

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
      reject
        ? "已打回重做 · 已记下本次教训，下次同类任务自动带上"
        : "验收通过 · 已为对应同事沉淀本次成功经验",
    );
  }

  return (
    <>
      <div className="d-top">
        <button
          type="button"
          className="d-menu"
          aria-label="导航"
          onClick={onShowLeft}
        >
          <PanelLeft size={16} />
        </button>
        <strong>待我决策</strong>
        <small className="d-top-sub">
          {totalCount > 0 ? `${totalCount} 项待拍板` : "全部已处理"}
        </small>
        <div className="d-top-spacer" aria-hidden="true" />
        <div className="d-top-actions">
          <button
            type="button"
            className="d-info"
            aria-label="决策概览"
            onClick={onShowRight}
          >
            <PanelRight size={16} />
          </button>
        </div>
      </div>
      <div className="d-feed">
        <div className="d-inner d-approvals-inner">
          {readOnly && (
            <p className="d-readonly-note">
              只读预览 · 请切换混合模式后执行通过、打回或建单操作
            </p>
          )}
          {totalCount === 0 ? (
            <div className="d-approvals-empty">所有待决策事项已处理完毕</div>
          ) : (
            <>
              <section className="d-approval-sec" aria-label="待验收与待决定任务">
                <div className="d-approval-sec-head">
                  <strong>待验收 / 待决定任务</strong>
                  <span>{reviews.length}</span>
                </div>
                {reviews.length === 0 ? (
                  <p className="d-rsec-empty">暂无待拍板任务</p>
                ) : (
                  <div className="d-approval-list">
                  {reviews.map((t) => {
                    const sq = inferTaskSquad(t, squads);
                    const last = t.steps?.at(-1);
                    const actorId = t.activeBotId || last?.botId || t.assignedBotId;
                    const actorName = bots.find((b) => b.id === actorId)?.name || "";
                    const oneLiner = summarizeTaskOneLiner(t, actorName, sq?.name);
                    const isRejecting = rejectingId === t.taskId;
                    const fb = feedbackMap[t.taskId] || "";
                    return (
                      <article key={t.taskId} className="d-approval-item">
                        <div className="d-approval-top">
                          <div className="d-approval-head">
                            <span className={"d-dot " + taskDotTone(t)} />
                            <strong>{title(t)}</strong>
                            <span className="d-status-pill">{taskShortStatus(t)}</span>
                          </div>
                          <div className="d-approval-source">
                            {sq?.shortName ? `${sq.shortName} · ` : ""}
                            <time dateTime={t.updatedAt} title={fullTime(t.updatedAt)}>
                              {time(t.updatedAt)}
                            </time>
                          </div>
                        </div>
                        <p className="d-approval-summary" title={oneLiner}>
                          {oneLiner}
                        </p>
                        {!!t.acceptanceCriteria?.length && (
                          <div className="d-approval-folds">
                            <details className="d-approval-criteria">
                              <summary>
                                <ChevronRight className="d-fold-arrow" />
                                <span>
                                  验收标准（{t.acceptanceCriteria.length} 条）
                                </span>
                              </summary>
                              <ul className="d-criteria-list">
                                {t.acceptanceCriteria.map((c, i) => (
                                  <li key={i}>{c}</li>
                                ))}
                              </ul>
                            </details>
                          </div>
                        )}
                        {isRejecting && (
                          <textarea
                            className="d-feedback-input"
                            rows={2}
                            aria-label="修改意见"
                            placeholder="说明需要修改的地方"
                            value={fb}
                            onChange={(e) =>
                              setFeedbackMap((prev) => ({
                                ...prev,
                                [t.taskId]: e.target.value,
                              }))
                            }
                          />
                        )}
                        <div className="d-approval-actions">
                          {!isRejecting ? (
                            <>
                              <button
                                type="button"
                                className="d-primary"
                                disabled={blocked}
                                onClick={() => actTask(t, false)}
                              >
                                <Check size={14} />
                                验收通过
                              </button>
                              <button
                                type="button"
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
                                className="d-primary"
                                disabled={blocked || !fb.trim()}
                                onClick={() => actTask(t, true)}
                              >
                                打回重做
                              </button>
                              <button
                                type="button"
                                onClick={() => setRejectingId("")}
                              >
                                取消
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="d-approval-link"
                            onClick={() => onOpenTask(t)}
                          >
                            查看完整进展
                            <ChevronRight size={13} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  </div>
                )}
              </section>

              <section className="d-approval-sec" aria-label="待确认讨论提案">
                <div className="d-approval-sec-head">
                  <strong>待确认讨论提案</strong>
                  <span>{pendingProposals.length}</span>
                </div>
                {pendingProposals.length === 0 ? (
                  <p className="d-rsec-empty">暂无待确认提案</p>
                ) : (
                  <div className="d-approval-list">
                  {pendingProposals.map(({ topic, msg }) => {
                    const pTitle =
                      msg.taskDraft?.title || msg.proposedTitle || topic.title;
                    const snippet = (msg.taskDraft?.requirement || msg.content || "")
                      .replace(/^#+\s*/gm, "")
                      .replace(/[*_`~>|]+/g, " ")
                      .replace(/-{3,}/g, " ")
                      .replace(/\s+/g, " ")
                      .trim();
                    const path =
                      "lobby/messages/" + urlId(topic.id) + "/" + urlId(msg.id);
                    return (
                      <article key={`${topic.id}:${msg.id}`} className="d-approval-item">
                        <div className="d-approval-top">
                          <div className="d-approval-head">
                            <span className="d-dot decision" />
                            <strong>{pTitle}</strong>
                            <span className="d-status-pill">待确认</span>
                          </div>
                          <div className="d-approval-source">
                            来自「{topic.title}」 ·{" "}
                            <time dateTime={msg.ts} title={fullTime(msg.ts)}>
                              {time(msg.ts)}
                            </time>
                          </div>
                        </div>
                        {snippet && (
                          <div className="d-approval-folds">
                            <details className="d-approval-fold">
                              <summary>
                                <ChevronRight className="d-fold-arrow" />
                                <span>提案说明</span>
                              </summary>
                              <p className="d-approval-desc">{snippet}</p>
                            </details>
                          </div>
                        )}
                        <div className="d-approval-actions">
                          <button
                            type="button"
                            className="d-primary"
                            disabled={blocked}
                            onClick={() =>
                              create({
                                ...msg.taskDraft,
                                title:
                                  msg.taskDraft?.title || msg.proposedTitle,
                                requirement:
                                  msg.taskDraft?.requirement || msg.content,
                                mode:
                                  msg.taskDraft?.mode || msg.suggestedMode,
                                requiredTags:
                                  msg.taskDraft?.requiredTags ||
                                  msg.proposedTags,
                                sourceLobby: {
                                  topicId: topic.id,
                                  messageId: msg.id,
                                },
                              })
                            }
                          >
                            确认并编辑任务
                          </button>
                          <button
                            type="button"
                            disabled={blocked}
                            onClick={() =>
                              void run(() => api(path + "/dismiss", {}), "已忽略提案")
                            }
                          >
                            忽略
                          </button>
                          <button
                            type="button"
                            className="d-approval-link"
                            onClick={() => onOpenTopic(topic.id)}
                          >
                            查看原讨论
                            <ChevronRight size={13} />
                          </button>
                        </div>
                      </article>
                    );
                  })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function Desk(props: Props) {
  const { data, busy, run, open, view, navigate, create } = props;
  const { tasks, topics, bots } = data;
  const enabled = bots.filter((b) => b.enabled);
  const squads = deriveSquads(bots);
  const activeTasks = sortActiveTasks(tasks);
  const running = sortRunningTasks(tasks);
  const reviews = activeTasks.filter(isDecisionTask);
  const proposalCount = topics.reduce(
    (n, r) => n + (r.messages?.filter(pending).length || 0),
    0,
  );
  const doneCount = tasks.filter((t) => t.status === "DONE").length;
  const approvalCount = reviews.length + proposalCount;
  const arbitrationCount = reviews.filter(isArbitrationTask).length;
  const acceptCount = reviews.length - arbitrationCount;
  const memoryList = data.memories?.memories || [];
  const memoryCount = memoryList.length;
  const marketPackages = data.marketplace?.packages || [];
  const marketPrs = data.marketplace?.experiencePrs || [];
  const marketUpdates = marketPackages.filter((p) => p.hasUpdate).length;
  const marketPendingPrs = marketPrs.filter((p) => p.status === "pending").length;
  const marketAttentionCount = marketUpdates + marketPendingPrs;
  const workspacePulse = summarizeWorkspacePulse(tasks, bots, approvalCount);
  const hasHealthIssue =
    (!!data.health && data.health.status !== "healthy") ||
    !!data.failure ||
    data.sync === "正在重连";

  const [, setClockTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setClockTick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const [centerMode, setCenterMode] = useState<CenterMode>("chat");
  const [selectedTaskId, setSelectedTaskId] = useState<string>();
  const [selectedTopicId, setSelectedTopicId] = useState<string>("");
  const [selectedSquadId, setSelectedSquadId] = useState("");
  const [selectedOfficeBotId, setSelectedOfficeBotId] = useState("");
  const [teamViewMode, setTeamViewMode] = useState<"office" | "cards">(() => {
    try {
      return localStorage.getItem("pi-workbench-team-view") === "cards"
        ? "cards"
        : "office";
    } catch {
      return "office";
    }
  });
  const [draftMention, setDraftMention] = useState<{
    name: string;
    nonce: number;
  }>();
  const [botCreateOpen, setBotCreateOpen] = useState(false);
  const [envSetupOpen, setEnvSetupOpen] = useState(false);

  const [leftWidth, setLeftWidth] = useState<number>(loadLeftWidth);
  const [draggingLeft, setDraggingLeft] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(RIGHT_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleRightCollapsed = () => {
    setRightCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RIGHT_COLLAPSED_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  };

  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdIndex, setCmdIndex] = useState(0);

  const [squadProjects, setSquadProjects] = useState<Record<string, string>>(
    () => loadRecord(SQUAD_PROJECTS_KEY),
  );
  const [projectRepos, setProjectRepos] = useState<Record<string, string>>(
    () => loadRecord(PROJECT_REPOS_KEY),
  );
  const [customDirOpen, setCustomDirOpen] = useState(false);
  const [customDirInput, setCustomDirInput] = useState("");
  const [repoEditOpen, setRepoEditOpen] = useState(false);
  const [repoInput, setRepoInput] = useState("");
  const [timelineExpanded, setTimelineExpanded] = useState(false);

  const [panel, show] = useState("");
  const [options, setOptions] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const [text, edit] = useState("");
  const [mode, choose] = useState<string>("rd-pipeline");
  const [bot, assign] = useState("");
  const [engine, engineSet] = useState("");
  const [file, attach] = useState<{ name: string; body: string }>();
  const [error, warn] = useState("");
  const [cli, showCli] = useState(false);
  const [doc, readDoc] = useState<string[]>();
  const [reading, loading] = useState(false);
  const request = useRef({ body: "", id: "" });
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const cmdInput = useRef<HTMLInputElement>(null);
  const cmdListRef = useRef<HTMLDivElement>(null);
  const leftWidthRef = useRef(leftWidth);
  leftWidthRef.current = leftWidth;

  const task =
    centerMode === "task" && selectedTaskId
      ? tasks.find((t) => t.taskId === selectedTaskId)
      : undefined;
  const taskDocs = useMemo(() => (task ? documents(task) : []), [task]);
  const taskOtherRunning = useMemo(() => {
    if (!task) return [];
    const sq = inferTaskSquad(task, squads);
    return running.filter(
      (t) =>
        t.taskId !== task.taskId &&
        (!sq || inferTaskSquad(t, squads)?.id === sq.id),
    );
  }, [task, running, squads]);
  const activeSquad: Squad | undefined =
    squads.find((s) => s.id === selectedSquadId) ||
    (task ? inferTaskSquad(task, squads) : undefined) ||
    squads[0];
  const squadRecentTasks = useMemo(() => {
    if (!activeSquad) return [];
    return tasks
      .filter((t) => inferTaskSquad(t, squads)?.id === activeSquad.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5);
  }, [activeSquad, tasks, squads]);
  const currentTopic = topics.find((t) => t.id === selectedTopicId) || topics[0];

  const todayTasks = tasks
    .filter((t) => isToday(t.updatedAt) || isToday(t.createdAt))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const visibleTodayTasks = timelineExpanded
    ? todayTasks
    : todayTasks.slice(0, 5);

  const projectOptions = [
    ...new Set(
      [
        ...Object.values(squadProjects),
        data.overview?.service?.projectRoot,
        ...tasks.map((t) => t.workspaceDir),
      ].filter((p): p is string => !!p?.trim()),
    ),
  ];
  const currentProjectDir = activeSquad
    ? squadProjects[activeSquad.id] ||
      (task && inferTaskSquad(task, squads)?.id === activeSquad.id
        ? task.workspaceDir
        : "") ||
      data.overview?.service?.projectRoot ||
      ""
    : task?.workspaceDir || data.overview?.service?.projectRoot || "";
  const repoKey = currentProjectDir || activeSquad?.id || "default";
  const repoValue = projectRepos[repoKey] || "";
  const engineSummary = summarizeSquadEngines(
    activeSquad,
    data.overview?.service,
  );
  const budgetText = task?.teamBudget
    ? `最多 ${task.teamBudget.maxMembers} 人 · ${task.teamBudget.maxRounds} 轮`
    : activeSquad
      ? `最多 ${activeSquad.defaultBudget.maxMembers} 人 · ${activeSquad.defaultBudget.maxRounds} 轮`
      : "未配置";

  const squadStatus = activeSquad
    ? summarizeSquadStatus(activeSquad, squads, tasks, time)
    : undefined;

  const topicRelatedTasks = useMemo(() => {
    if (!currentTopic) return [];
    const linkedIds = [
      ...new Set(
        (currentTopic.messages || [])
          .map((m) => m.linkedTaskId)
          .filter((id): id is string => !!id),
      ),
    ];
    return linkedIds
      .map((id) => tasks.find((t) => t.taskId === id))
      .filter((t): t is Task => !!t);
  }, [currentTopic, tasks]);

  const topicPendingProposals = useMemo(
    () => (currentTopic?.messages || []).filter(pending),
    [currentTopic],
  );

  const chatColleagues = useMemo(() => {
    const namesInTopic = new Set(
      (currentTopic?.messages || []).map((m) => m.authorName),
    );
    return [...enabled].sort(
      (a, b) => Number(namesInTopic.has(b.name)) - Number(namesInTopic.has(a.name)),
    );
  }, [currentTopic, enabled]);

  const offline = !!data.failure || data.sync === "正在重连";
  const person = enabled.find((b) => b.id === bot);
  const mentions = enabled.filter(
    (b) => b.id === bot || text.includes("@" + b.name),
  );
  const chat = mentions.length > 0;
  const engines = [...new Set(enabled.map((b) => b.backend?.type || "pi-sdk"))];
  const readOnly = data.backendMode === "go-only";
  const isDesk = view === "desk";
  const subCommon = { data, run, busy, query: "", open };

  const clearDraftMention = useCallback(() => setDraftMention(undefined), []);

  useEffect(() => {
    setCustomDirOpen(false);
    setRepoEditOpen(false);
  }, [activeSquad?.id, currentProjectDir]);

  useEffect(() => {
    setOptions(false);
    readDoc(undefined);
  }, [view]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = text ? `${Math.max(36, Math.min(el.scrollHeight, 132))}px` : "36px";
  }, [text, centerMode]);

  useEffect(() => {
    function onHash() {
      if (location.hash === "#lobby") {
        setCenterMode("chat");
      }
    }
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (isDesk && centerMode === "task" && feed.current) {
      feed.current.scrollTop = 0;
    }
  }, [task?.taskId, isDesk, centerMode]);

  useEffect(() => {
    if (cmdOpen) {
      setCmdIndex(0);
      requestAnimationFrame(() => cmdInput.current?.focus());
    }
  }, [cmdOpen]);

  useEffect(() => {
    if (!cmdOpen) return;
    cmdListRef.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [cmdIndex, cmdOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        setCmdOpen((openNow) => {
          if (!openNow) setCmdQuery("");
          return !openNow;
        });
        return;
      }
      if (e.key === "Escape") {
        if (cmdOpen) {
          e.preventDefault();
          setCmdOpen(false);
          return;
        }
        if (document.querySelector("dialog[open]")) return;
        show("");
        setOptions(false);
        setCustomDirOpen(false);
        setRepoEditOpen(false);
      }
    };
    function outside(e: PointerEvent | MouseEvent) {
      const target = e.target as Element | null;
      if (target?.closest?.('[data-ui-select-menu="true"]')) return;
      if (!tools.current?.contains(target as Node)) setOptions(false);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("mousedown", outside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("mousedown", outside);
    };
  }, [cmdOpen]);

  function startResizeLeft(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidthRef.current;
    let latestW = startW;
    setDraggingLeft(true);
    const onMove = (ev: PointerEvent) => {
      latestW = clampLeftWidth(startW + (ev.clientX - startX));
      setLeftWidth(latestW);
    };
    const onEnd = () => {
      setDraggingLeft(false);
      saveLeftWidth(latestW);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function resetLeftWidth() {
    setLeftWidth(DEFAULT_LEFT_WIDTH);
    saveLeftWidth(DEFAULT_LEFT_WIDTH);
  }

  function onResizeKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const delta = e.key === "ArrowLeft" ? -12 : 12;
      const next = clampLeftWidth(leftWidth + delta);
      setLeftWidth(next);
      saveLeftWidth(next);
    } else if (e.key === "Home") {
      e.preventDefault();
      setLeftWidth(MIN_LEFT_WIDTH);
      saveLeftWidth(MIN_LEFT_WIDTH);
    } else if (e.key === "End") {
      e.preventDefault();
      setLeftWidth(MAX_LEFT_WIDTH);
      saveLeftWidth(MAX_LEFT_WIDTH);
    }
  }

  function updateSquadProject(squadId: string, dir: string) {
    const trimmed = dir.trim();
    const next = { ...squadProjects };
    if (trimmed) next[squadId] = trimmed;
    else delete next[squadId];
    setSquadProjects(next);
    saveRecord(SQUAD_PROJECTS_KEY, next);
    void run(async () => {}, trimmed ? `已切换项目：${projectName(trimmed)}` : "已清除关联项目");
  }

  function updateProjectRepo(targetKey: string, url: string) {
    const trimmed = url.trim();
    const next = { ...projectRepos };
    if (trimmed) next[targetKey] = trimmed;
    else delete next[targetKey];
    setProjectRepos(next);
    saveRecord(PROJECT_REPOS_KEY, next);
    void run(async () => {}, trimmed ? "已保存仓库备注" : "已清除仓库备注");
  }

  function openMainChat(topicId?: string) {
    if (view !== "desk") navigate("desk");
    if (topicId !== undefined) setSelectedTopicId(topicId);
    setCenterMode("chat");
    show("");
  }

  function openApprovals() {
    if (view !== "desk") navigate("desk");
    setCenterMode("approvals");
    show("");
  }

  function visitTask(t: Task) {
    if (view !== "desk") navigate("desk");
    setSelectedTaskId(t.taskId);
    setCenterMode("task");
    const sq = inferTaskSquad(t, squads);
    if (sq) setSelectedSquadId(sq.id);
    show("");
    warn("");
    assign("");
    engineSet("");
  }

  function startNewGoal(squad?: Squad) {
    const target = squad || activeSquad;
    const targetDir = target
      ? squadProjects[target.id] || data.overview?.service?.projectRoot || ""
      : data.overview?.service?.projectRoot || "";
    show("");
    create({
      mode: target?.defaultMode || "team-collab",
      cwd: targetDir || undefined,
    });
  }

  function selectSquad(squad: Squad) {
    if (view !== "desk") navigate("desk");
    setSelectedSquadId(squad.id);
    choose(squad.defaultMode);
    setSelectedTaskId("");
    setCenterMode("goal");
    show("");
    warn("");
    assign("");
    engineSet("");
    requestAnimationFrame(() => input.current?.focus());
  }

  function squadDotTone(squad: Squad): string {
    const own = activeTasks.filter(
      (t) => inferTaskSquad(t, squads)?.id === squad.id,
    );
    if (own.some((t) => t.status === "IN_REVIEW")) return "decision";
    if (own.some((t) => t.status === "RUNNING")) return "running";
    if (own.length > 0) return "queued";
    return "";
  }

  async function add(f?: File) {
    if (!f) return;
    attach(undefined);
    warn("");
    if (
      !f.size ||
      f.size > 32768 ||
      !/\.(txt|md|csv|json|log|diff)$/i.test(f.name)
    ) {
      warn("请选择非空文本附件，最多 32 KB");
      return;
    }
    loading(true);
    try {
      const body = new TextDecoder("utf-8", { fatal: true }).decode(
        await f.arrayBuffer(),
      );
      if (!body.trim() || /[\x00-\x08\x0e-\x1f]/.test(body)) throw Error();
      attach({ name: f.name, body });
    } catch {
      warn("附件必须为有效 UTF-8 文本");
    } finally {
      loading(false);
    }
  }

  function send() {
    if (!text.trim() || busy || reading || readOnly || !data.ready || offline)
      return;
    const requirement =
      text.trim() + (file ? "\n\n附件 " + file.name + "\n" + file.body : "");
    const dispatch = chat;
    const body = dispatch
      ? {
          topicId: undefined,
          content: requirement,
          mentionedBotIds: mentions.map((b) => b.id),
        }
      : {
          requirement,
          title: text.trim().split("\n")[0].slice(0, 48),
          mode,
          requireReview: true,
          cwd: currentProjectDir || undefined,
        };
    const serial = JSON.stringify(body);
    if (serial !== request.current.body)
      request.current = { body: serial, id: key() };
    void run(
      async () => {
        if (dispatch) {
          const r = await api<{ topic: Room }>("lobby/messages", body);
          edit("");
          attach(undefined);
          assign("");
          request.current = { body: "", id: "" };
          openMainChat(r.topic.id);
        } else {
          const r = await api<{ task: Task }>("tasks", {
            ...body,
            idempotencyKey: request.current.id,
          });
          edit("");
          attach(undefined);
          request.current = { body: "", id: "" };
          visitTask(r.task);
        }
      },
      dispatch ? "消息已发送至主聊天" : "任务已创建",
    );
  }

  function saveCustomDir() {
    if (!activeSquad) return;
    const trimmed = customDirInput.trim();
    if (!trimmed) return;
    updateSquadProject(activeSquad.id, trimmed);
    setCustomDirOpen(false);
    setCustomDirInput("");
  }

  function saveRepo() {
    updateProjectRepo(repoKey, repoInput);
    setRepoEditOpen(false);
  }

  const cmdItems = useMemo<CmdEntry[]>(() => {
    const q = cmdQuery.trim().toLowerCase();
    const matchText = (s: string) => !q || s.toLowerCase().includes(q);
    const entries: CmdEntry[] = [];

    for (const s of squads) {
      if (
        matchText(
          [s.name, s.shortName, ...s.members.map((m) => m.name)].join(" "),
        )
      ) {
        entries.push({
          id: `squad:${s.id}`,
          group: "小队",
          label: s.name,
          meta: `${s.members.length} 位成员`,
          tone: squadDotTone(s) || "queued",
          onSelect: () => selectSquad(s),
        });
      }
    }

    const sortedTasks = [...tasks].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    const taskHits = sortedTasks.filter((t) => {
      const sq = inferTaskSquad(t, squads);
      return matchText(
        [
          title(t),
          t.taskId,
          t.requirement || "",
          sq?.name || "",
          taskShortStatus(t),
        ].join(" "),
      );
    });
    for (const t of q ? taskHits : taskHits.slice(0, 8)) {
      const sq = inferTaskSquad(t, squads);
      entries.push({
        id: `task:${t.taskId}`,
        group: "任务与历史",
        label: title(t),
        meta: [sq?.shortName, taskShortStatus(t)].filter(Boolean).join(" · "),
        tone: taskDotTone(t),
        onSelect: () => visitTask(t),
      });
    }

    const topicHits = [...topics]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .filter((r) =>
        matchText([r.title, ...r.messages.map((m) => m.content)].join(" ")),
      );
    for (const r of q ? topicHits : topicHits.slice(0, 6)) {
      entries.push({
        id: `topic:${r.id}`,
        group: "讨论话题",
        label: r.title,
        meta: `${r.messages.length} 条消息`,
        onSelect: () => openMainChat(r.id),
      });
    }

    const shortcuts: Omit<CmdEntry, "group">[] = [
      {
        id: "act:new-goal",
        label: "新建任务",
        meta: readOnly ? "只读模式不可用" : "打开创建表单",
        disabled: readOnly,
        onSelect: () => startNewGoal(),
      },
      {
        id: "act:main-chat",
        label: "主聊天",
        meta: "讨论想法与提炼任务",
        onSelect: () => openMainChat(),
      },
      {
        id: "act:approvals",
        label: "待我决策",
        meta: `${approvalCount} 项待拍板`,
        onSelect: () => openApprovals(),
      },
      {
        id: "act:tasks",
        label: "任务中心",
        meta: `${tasks.length} 条任务`,
        onSelect: () => {
          show("");
          navigate("tasks");
        },
      },
      {
        id: "act:team",
        label: "AI 同事",
        meta: `${bots.length} 人`,
        onSelect: () => {
          show("");
          navigate("team");
        },
      },
      {
        id: "act:memory",
        label: "团队记忆",
        meta: `${memoryCount} 条`,
        onSelect: () => {
          show("");
          navigate("memory");
        },
      },
      {
        id: "act:market",
        label: "同事市场",
        meta: `${marketPackages.length} 个`,
        onSelect: () => {
          show("");
          navigate("market");
        },
      },
      {
        id: "act:stream",
        label: "执行动态",
        meta: "查看时间线",
        onSelect: () => {
          show("");
          navigate("stream");
        },
      },
      {
        id: "act:new-bot",
        label: "添加 AI 同事",
        meta: readOnly ? "只读模式不可用" : "极简创建",
        disabled: readOnly,
        onSelect: () => setBotCreateOpen(true),
      },
      {
        id: "act:cli",
        label: "系统诊断",
        meta: "环境检查与 CLI 状态",
        onSelect: () => showCli(true),
      },
    ];
    for (const sc of shortcuts) {
      if (matchText(`${sc.label} ${sc.meta || ""}`)) {
        entries.push({ ...sc, group: "快捷入口" });
      }
    }
    return entries;
  }, [
    cmdQuery,
    squads,
    tasks,
    topics,
    bots.length,
    memoryCount,
    marketPackages.length,
    readOnly,
    approvalCount,
    activeSquad,
    view,
  ]);

  const activeCmdIndex = cmdItems.length
    ? Math.min(cmdIndex, cmdItems.length - 1)
    : 0;

  function runCmd(entry: CmdEntry) {
    if (entry.disabled) return;
    setCmdOpen(false);
    entry.onSelect();
  }

  const selectedOfficeBot =
    view === "team" && teamViewMode === "office" && selectedOfficeBotId
      ? data.bots.find((b) => b.id === selectedOfficeBotId)
      : undefined;
  const selectedOfficeStatus = selectedOfficeBot
    ? resolveBotOfficeStatus(selectedOfficeBot, tasks)
    : undefined;
  const officeWorkingCount = useMemo(
    () =>
      enabled.filter((b) => resolveBotOfficeStatus(b, tasks).state === "work")
        .length,
    [enabled, tasks],
  );
  const todayDoneCount = useMemo(
    () => todayTasks.filter((t) => t.status === "DONE").length,
    [todayTasks],
  );

  function handleSelectOfficeBot(botId: string) {
    setSelectedOfficeBotId(botId);
    if (rightCollapsed) {
      setRightCollapsed(false);
      try {
        localStorage.setItem(RIGHT_COLLAPSED_KEY, "0");
      } catch {}
    }
  }

  function handleTeamViewMode(next: "office" | "cards") {
    setTeamViewMode(next);
    if (next === "cards") setSelectedOfficeBotId("");
    try {
      localStorage.setItem("pi-workbench-team-view", next);
    } catch {}
  }

  function applyProjectDirToAllSquads(dir: string) {
    const trimmed = dir.trim();
    if (!trimmed) return;
    const next = { ...squadProjects };
    for (const s of squads) next[s.id] = trimmed;
    setSquadProjects(next);
    saveRecord(SQUAD_PROJECTS_KEY, next);
  }

  function startQuickScenario(scenario: "prd-review" | "code-and-verify") {
    const targetDir =
      squadProjects[activeSquad?.id || ""] ||
      data.overview?.service?.projectRoot ||
      "";
    if (scenario === "prd-review") {
      create({
        title: "PRD 需求文档评审",
        mode: "prd-review",
        requirement:
          "请评审以下需求文档，重点输出：\n1. 业务闭环与逻辑缺口\n2. 边界异常与风险点\n3. 可验收 Checklist\n\n（请粘贴需求内容或填写文档路径）",
        cwd: targetDir || undefined,
      });
    } else {
      create({
        title: "修复 Bug 并独立验收",
        mode: "code-and-verify",
        requirement:
          "Bug 现象：\n复现步骤：\n预期结果：\n\n请定位原因完成最小修复，并由独立验收同事核对验证结果。",
        cwd: targetDir || undefined,
      });
    }
  }

  function assignBotTask(targetBot: Data["bots"][number]) {
    const targetSquad =
      squads.find((s) => s.members.some((m) => m.id === targetBot.id)) ||
      squads[0];
    if (targetSquad) {
      selectSquad(targetSquad);
      assign(targetBot.id);
    } else {
      startNewGoal();
    }
  }

  const rightTitle =
    view === "tasks"
      ? "任务概览"
      : view === "team"
        ? selectedOfficeBot
          ? "同事详情"
          : "团队概览"
        : view === "memory"
          ? "记忆概览"
          : view === "market"
            ? "市场概览"
            : view === "stream"
              ? "运行状态"
              : centerMode === "approvals"
                ? "决策概览"
                : centerMode === "chat"
                  ? "讨论上下文"
                  : centerMode === "task"
                    ? "任务详情"
                    : activeSquad?.name || "小队配置";

  return (
    <div
      className={
        "desk" +
        (rightCollapsed ? " right-collapsed" : "") +
        (panel ? " " + panel : "") +
        (draggingLeft ? " resizing" : "")
      }
      style={{ "--left-w": `${leftWidth}px` } as CSSProperties}
    >
      {panel && (
        <button
          aria-label="收起面板"
          className="d-cover"
          onClick={() => show("")}
        />
      )}
      <div className="d-left">
        <div className="d-left-drag">
          <span className="d-brand-mark" data-brand-mark="G" aria-hidden="true">
            <svg className="d-brand-svg" viewBox="0 0 256 256">
              <rect
                x="14.75"
                y="14.75"
                width="226.50"
                height="226.50"
                rx="51.25"
                fill="#EEF1F5"
                stroke="#D6DCE5"
                strokeWidth="5.5"
              />
              <path
                d="M 178.43 88.60 A 64 64 0 1 0 191.50 120.00 L 129 120 L 129 142 L 166.54 142.00 A 41 41 0 1 1 160.31 102.76 Z"
                fill="#2D3748"
              />
            </svg>
          </span>
          <span className="d-brand">Guse</span>
        </div>
        <div className="d-lobby-avatar-wrap">
          <button
            type="button"
            className={"d-lobby-avatar" + (view === "team" ? " active" : "")}
            aria-label="AI 同事办公室"
            aria-current={view === "team" ? "page" : undefined}
            title="AI 同事（办公室视图）"
            onClick={() => {
              show("");
              navigate("team");
            }}
          >
            <FaceAvatarImg
              src={PRESET_AVATAR_MAP["avatar-09"]}
              fallback="G"
            />
          </button>
        </div>
        <button
          type="button"
          className="d-new"
          disabled={readOnly}
          title={readOnly ? "只读模式下暂不可新建任务" : "打开新建任务表单"}
          onClick={() => startNewGoal()}
        >
          <Plus />
          新建任务
        </button>
        <div className="d-scroll">
          <a
            href="#team"
            className={view === "team" ? "on" : ""}
            aria-current={view === "team" ? "page" : undefined}
            title={`已启用 ${enabled.length} / 共 ${bots.length} 位同事`}
            onClick={(e) => {
              e.preventDefault();
              show("");
              navigate("team");
            }}
          >
            <UserRound />
            AI 同事
            {data.ready && enabled.length > 0 && (
              <i className="d-squad-count">{enabled.length}人</i>
            )}
          </a>
          <a
            href="#tasks"
            className={view === "tasks" ? "on" : ""}
            aria-current={view === "tasks" ? "page" : undefined}
            title={`全部 ${tasks.length} 条：进行中 ${running.length} · 待验收 ${reviews.length} · 已完成 ${doneCount}`}
            onClick={(e) => {
              e.preventDefault();
              show("");
              navigate("tasks");
            }}
          >
            <ListChecks />
            任务中心
          </a>
          <button
            type="button"
            className={isDesk && centerMode === "approvals" ? "on" : ""}
            aria-current={
              isDesk && centerMode === "approvals" ? "page" : undefined
            }
            title={`${approvalCount} 项待确认（${reviews.length} 个待审任务 + ${proposalCount} 条讨论提案）`}
            onClick={openApprovals}
          >
            <ClipboardCheck />
            待我决策
            {approvalCount > 0 && (
              <i
                className="d-badge-warn"
                title={`${approvalCount} 项待确认（${reviews.length} 个待审任务 + ${proposalCount} 条讨论提案）`}
              >
                {approvalCount}
              </i>
            )}
          </button>
          <details className="d-group" open>
            <summary>
              <Users />
              团队小队
              <ChevronRight className="d-group-arrow" />
            </summary>
            <div className="d-group-list">
              {!squads.length && (
                <a
                  href="#team"
                  title="前往 AI 同事启用成员"
                  onClick={(e) => {
                    e.preventDefault();
                    show("");
                    navigate("team");
                  }}
                >
                  <Plus />
                  管理同事
                </a>
              )}
              {squads.map((s) => {
                const tone = squadDotTone(s);
                const proj = squadProjects[s.id]
                  ? projectName(squadProjects[s.id])
                  : projectName(data.overview?.service?.projectRoot);
                const ownRunningCount = running.filter(
                  (t) => inferTaskSquad(t, squads)?.id === s.id,
                ).length;
                const isSelected =
                  isDesk &&
                  centerMode === "goal" &&
                  activeSquad?.id === s.id;
                return (
                  <button
                    type="button"
                    key={s.id}
                    className={"d-squad-item" + (isSelected ? " on" : "")}
                    onClick={() => selectSquad(s)}
                    title={`${s.name} · ${s.members.length}人（${s.members.map((m) => m.name).join("、")}）\n项目：${proj}${ownRunningCount ? ` · 进行中 ${ownRunningCount}` : ""}`}
                  >
                    <span className={"d-dot" + (tone ? " " + tone : "")} />
                    <span>{s.name}</span>
                    <i className="d-squad-count">{s.members.length}人</i>
                  </button>
                );
              })}
            </div>
          </details>
          <h4>
            正在执行
            {running.length > 0 && (
              <i title={`${running.length} 项运行中/排队中/通道暂停任务`}>
                {running.length}
              </i>
            )}
          </h4>
          {running.length > 0 ? (
            <>
              {running.map((t) => {
                const sq = inferTaskSquad(t, squads);
                const tone = taskDotTone(t);
                const statusLabel = taskShortStatus(t);
                const isSelected =
                  isDesk && centerMode === "task" && task?.taskId === t.taskId;
                return (
                  <button
                    type="button"
                    key={t.taskId}
                    title={`${title(t)}\n${sq?.name || "未归组"} · ${statusLabel}`}
                    className={"d-exec-item" + (isSelected ? " on" : "")}
                    onClick={() => visitTask(t)}
                  >
                    <span className={"d-dot " + tone} />
                    <span>{title(t)}</span>
                    <small>{sq?.shortName || statusLabel}</small>
                  </button>
                );
              })}
            </>
          ) : (
            <p className="d-exec-empty-line">当前无运行中任务</p>
          )}
          <h4>知识沉淀</h4>
          <a
            href="#memory"
            className={view === "memory" ? "on" : ""}
            aria-current={view === "memory" ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              show("");
              navigate("memory");
            }}
          >
            <Brain />
            团队记忆
            {memoryCount > 0 && <i>{memoryCount}</i>}
          </a>
          <details
            className="d-group d-phase2"
            open={
              (isDesk && centerMode === "chat") ||
              view === "market" ||
              view === "stream"
            }
          >
            <summary title="二阶段能力：大厅闲聊、同事市场、执行动态">
              <Ellipsis />
              更多（二阶段）
              <ChevronRight className="d-group-arrow" />
            </summary>
            <div className="d-group-list">
              <button
                type="button"
                className={isDesk && centerMode === "chat" ? "on" : ""}
                aria-current={
                  isDesk && centerMode === "chat" ? "page" : undefined
                }
                onClick={() => openMainChat()}
              >
                <MessageSquare />
                大厅闲聊
              </button>
              <a
                href="#market"
                className={view === "market" ? "on" : ""}
                aria-current={view === "market" ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  show("");
                  navigate("market");
                }}
              >
                <Store />
                同事市场
                {marketAttentionCount > 0 && (
                  <i
                    className="d-badge-warn"
                    title={`可更新 ${marketUpdates} · 待审提案 ${marketPendingPrs}`}
                  >
                    {marketAttentionCount}
                  </i>
                )}
              </a>
              <a
                href="#stream"
                className={view === "stream" ? "on" : ""}
                aria-current={view === "stream" ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  show("");
                  navigate("stream");
                }}
              >
                <Activity />
                执行动态
              </a>
            </div>
          </details>
        </div>
        <button
          type="button"
          className="d-sys-bar"
          title="打开系统诊断"
          onClick={() => showCli(true)}
        >
          <span
            className={"d-dot " + (hasHealthIssue ? "decision" : "done")}
          />
          <span>{hasHealthIssue ? "环境需检查" : "系统正常"}</span>
          <SquareTerminal />
        </button>
        <div
          className="d-left-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整左侧栏宽度"
          aria-valuemin={MIN_LEFT_WIDTH}
          aria-valuemax={MAX_LEFT_WIDTH}
          aria-valuenow={leftWidth}
          tabIndex={0}
          data-dragging={draggingLeft ? "true" : undefined}
          onPointerDown={startResizeLeft}
          onDoubleClick={resetLeftWidth}
          onKeyDown={onResizeKeyDown}
        />
      </div>

      <div className="d-center">
        {isDesk && centerMode === "chat" ? (
          <MainChat
            data={data}
            activeSquad={activeSquad}
            topicId={selectedTopicId}
            onSelectTopic={setSelectedTopicId}
            draftMention={draftMention}
            onClearDraftMention={clearDraftMention}
            open={open}
            run={run}
            create={create}
            busy={busy}
            readOnly={readOnly}
            offline={offline}
            onShowLeft={() => show("left")}
            onShowRight={() => show("right")}
          />
        ) : isDesk && centerMode === "approvals" ? (
          <ApprovalQueue
            reviews={reviews}
            topics={topics}
            bots={bots}
            squads={squads}
            busy={busy}
            readOnly={readOnly}
            run={run}
            create={create}
            onOpenTask={visitTask}
            onOpenTopic={openMainChat}
            onShowLeft={() => show("left")}
            onShowRight={() => show("right")}
          />
        ) : isDesk ? (
          <>
            <div className="d-top">
              <button
                type="button"
                className="d-menu"
                aria-label="导航"
                onClick={() => show("left")}
              >
                <PanelLeft size={16} />
              </button>
              {task ? (
                <>
                  <span className={"d-dot " + taskDotTone(task)} />
                  <strong>{title(task)}</strong>
                </>
              ) : (
                <>
                  <strong>{activeSquad?.name || "新建目标"}</strong>
                  <small className="d-top-sub">
                    {currentProjectDir ? projectName(currentProjectDir) : "未指定项目"}
                  </small>
                </>
              )}
              <div className="d-top-spacer" aria-hidden="true" />
              <div className="d-top-actions">
                {task && (
                  <button
                    type="button"
                    className="d-link"
                    onClick={() => open(task.taskId)}
                  >
                    <FileText />
                    产物与详情
                  </button>
                )}
                <button
                  type="button"
                  className="d-info"
                  aria-label="小队与任务面板"
                  onClick={() => show("right")}
                >
                  <PanelRight size={16} />
                </button>
              </div>
            </div>
            <div className="d-feed" ref={feed}>
              <div className="d-inner">
                {data.ready && task && (
                  <Thread
                    data={data}
                    squads={squads}
                    run={run}
                    busy={busy}
                    open={open}
                    readDoc={readDoc}
                    task={task}
                    key={task.taskId}
                  />
                )}
                {(!data.ready || !task) && (
                  <div className="d-empty">
                    <h1>
                      {activeSquad
                        ? `向「${activeSquad.name}」派发新目标`
                        : "写下目标，或 @ 一位同事开始讨论"}
                    </h1>
                    {squadStatus && (
                      <p className="d-empty-status">{squadStatus.summary}</p>
                    )}
                    {squadStatus &&
                      (squadStatus.activeTasks[0] || squadStatus.latestDone) && (
                        <button
                          type="button"
                          className="d-empty-recent"
                          onClick={() =>
                            visitTask(
                              squadStatus.activeTasks[0] ||
                                squadStatus.latestDone!,
                            )
                          }
                        >
                          <span
                            className={
                              "d-dot " +
                              taskDotTone(
                                squadStatus.activeTasks[0] ||
                                  squadStatus.latestDone!,
                              )
                            }
                          />
                          <span>
                            {squadStatus.activeTasks[0] ? "待处理：" : "最近完成："}
                            {title(
                              squadStatus.activeTasks[0] ||
                                squadStatus.latestDone!,
                            )}
                          </span>
                          <ChevronRight size={14} />
                        </button>
                      )}
                    {activeSquad && (
                      <div className="d-avatars" aria-label="小队成员">
                        {activeSquad.members.map((m) => {
                          const busyTask = running.find(
                            (t) => (t.activeBotId || t.assignedBotId) === m.id,
                          );
                          return (
                            <MemberAvatarItem
                              key={m.id}
                              bot={m}
                              busyTask={busyTask}
                              showHint={`${m.name} · ${busyTask ? statuses[busyTask.status] : "空闲"}`}
                              onClick={() => {
                                if (busyTask) {
                                  visitTask(busyTask);
                                } else {
                                  openMainChat();
                                  setDraftMention({
                                    name: m.name,
                                    nonce: Date.now(),
                                  });
                                }
                              }}
                            />
                          );
                        })}
                      </div>
                    )}
                    <div className="d-empty-examples">
                      {examples.map(([id, s]) => (
                        <button
                          type="button"
                          className="d-empty-example"
                          key={id}
                          disabled={busy}
                          onClick={() => {
                            if (
                              text.trim() &&
                              !examples.some(([, v]) => v === text) &&
                              !confirm("用示例替换当前草稿？")
                            )
                              return;
                            setSelectedTaskId("");
                            setCenterMode("goal");
                            choose(id);
                            edit(s);
                            input.current?.focus();
                          }}
                        >
                          {s}
                          <ChevronRight />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="d-pad">
              <div className="d-inner">
                {offline && (
                  <div className="d-offline" role="alert">
                    {data.failure === "请求失败 502"
                      ? "Guse 暂时未连接"
                      : data.failure || "正在恢复连接"}
                    <button onClick={data.reconnect}>重新连接</button>
                  </div>
                )}
                {readOnly && <p>只读预览 · 请切换混合模式后发送或决策</p>}
                {error && <p role="alert">{error}</p>}
                {file && (
                  <button onClick={() => attach(undefined)}>
                    {file.name} · 正文随消息发送
                    <X />
                  </button>
                )}
                {person && (
                  <button onClick={() => assign("")}>
                    @{person.name} · 发送至主聊天 <X />
                  </button>
                )}
                <div className="d-box" ref={tools}>
                  <textarea
                    ref={input}
                    rows={1}
                    disabled={busy}
                    value={text}
                    onChange={(e) => edit(e.target.value)}
                    placeholder={
                      person
                        ? `给 @${person.name} 发消息（将转入主聊天）…`
                        : activeSquad
                          ? `向${activeSquad.name}描述新目标，或 @ 同事发起讨论`
                          : "描述新目标，或 @ 同事发起讨论"
                    }
                    onKeyDown={(e) => {
                      if (
                        e.key === "Enter" &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing
                      ) {
                        e.preventDefault();
                        send();
                      }
                    }}
                  />
                  <div className="d-box-bar">
                    <div className="d-box-left">
                      <button
                        type="button"
                        className="d-box-icon"
                        aria-label="添加附件或更多选项"
                        aria-expanded={options}
                        title="添加附件或更多选项"
                        onClick={() => setOptions(!options)}
                      >
                        <Plus size={18} />
                      </button>
                      <Select
                        variant="icon"
                        className="d-mention-select"
                        ariaLabel="点名同事"
                        icon={<AtSign size={17} />}
                        disabled={!enabled.length || readOnly}
                        align="start"
                        value={bot}
                        onChange={assign}
                        options={[
                          { value: "", label: "自动分配" },
                          ...enabled
                            .filter(
                              (b) =>
                                !engine ||
                                (b.backend?.type || "pi-sdk") === engine,
                            )
                            .map((b) => ({
                              value: b.id,
                              label: b.name,
                            })),
                        ]}
                      />
                    </div>
                    <div className="d-box-right">
                      <button
                        type="button"
                        className="d-box-icon d-voice-btn"
                        aria-label="语音输入"
                        title="语音输入（即将支持）"
                        onClick={() =>
                          void run(async () => {}, "语音输入即将支持")
                        }
                      >
                        <Mic size={17} />
                      </button>
                      <button
                        type="button"
                        className="d-send"
                        aria-label="发送"
                        title={
                          busy
                            ? "正在提交，请稍候"
                            : chat
                              ? "发送至主聊天 · Enter 发送，Shift + Enter 换行"
                              : [
                                  activeSquad?.name,
                                  modes[mode as keyof typeof modes],
                                  currentProjectDir
                                    ? projectName(currentProjectDir)
                                    : "",
                                  "Enter 发送，Shift + Enter 换行",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                        }
                        disabled={
                          !text.trim() ||
                          reading ||
                          busy ||
                          readOnly ||
                          !data.ready ||
                          offline
                        }
                        onClick={send}
                      >
                        {busy ? (
                          <LoaderCircle size={16} className="spin" />
                        ) : (
                          <ArrowUp size={17} />
                        )}
                      </button>
                    </div>
                  </div>
                  {options && (
                    <div className="d-options">
                      <label className="d-opt-file">
                        <Paperclip size={15} />
                        <span>添加文本附件（≤ 32 KB）</span>
                        <input
                          type="file"
                          aria-label="文本附件"
                          disabled={readOnly || !data.ready || reading || busy}
                          accept=".txt,.md,.csv,.json,.log,.diff"
                          onChange={(e) => {
                            setOptions(false);
                            void add(e.target.files?.[0]);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      <div className="d-opt-row">
                        <span>引擎</span>
                        <Select
                          variant="field"
                          className="d-opt-select"
                          ariaLabel="引擎筛选"
                          align="start"
                          value={engine}
                          onChange={(val) => {
                            engineSet(val);
                            assign(
                              enabled.find(
                                (b) =>
                                  (b.backend?.type || "pi-sdk") === val,
                              )?.id || "",
                            );
                          }}
                          options={[
                            { value: "", label: "全部引擎" },
                            ...engines.map((s) => ({
                              value: s,
                              label:
                                s === "acp-stdio"
                                  ? "本机代理"
                                  : s === "pi-remote"
                                    ? "远程服务"
                                    : "内置引擎",
                            })),
                          ]}
                        />
                      </div>
                      {!chat && (
                        <div className="d-opt-row">
                          <span>任务模式</span>
                          <Select
                            variant="field"
                            className="d-opt-select"
                            ariaLabel="任务模式"
                            align="start"
                            value={mode}
                            onChange={choose}
                            options={Object.entries(modes).map(([id, s]) => ({
                              value: id,
                              label: s,
                            }))}
                          />
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setOptions(false);
                          create({
                            mode: mode as keyof typeof modes,
                            cwd: currentProjectDir || undefined,
                            requirement: text.trim() || undefined,
                          });
                        }}
                      >
                        <FileText size={15} />
                        打开完整建单表单
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="d-subtop">
              <button
                className="d-menu"
                aria-label="导航"
                onClick={() => show("left")}
              >
                <PanelLeft size={16} />
              </button>
              <strong>{viewTitles[view]}</strong>
              <button
                type="button"
                className="d-info d-subtop-info"
                aria-label="上下文面板"
                onClick={() => show("right")}
              >
                <PanelRight size={16} />
              </button>
            </div>
            <div className="d-subview" key={view}>
              <div
                className={
                  "d-subview-inner" +
                  (view === "tasks" || view === "team" ? " wide" : "")
                }
              >
                {data.health && data.health.status !== "healthy" && (
                  <p className="warning">
                    {data.health.bannerText || "模型通道波动，正在自动恢复。"}{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        void run(() => api("health/probe", {}), "已完成通道检测")
                      }
                    >
                      重连探测
                    </button>
                  </p>
                )}
                {data.sync === "正在重连" && (
                  <p className="warning">
                    与 Guse 服务的连接已中断，正在自动重连。
                  </p>
                )}
                {data.failure ? (
                  <p className="warning" role="alert">
                    {data.failure}{" "}
                    <button className="link" onClick={data.reconnect}>
                      重新连接
                    </button>
                  </p>
                ) : (
                  !data.ready &&
                  data.sync !== "正在重连" && (
                    <p role="status">正在读取 Guse 数据…</p>
                  )
                )}
                {data.ready && (
                  <>
                    {readOnly && (
                      <p className="warning" role="status">
                        只读预览 · 当前显示只读快照，编辑任务请切换到混合模式。{" "}
                        <button
                          type="button"
                          className="link"
                          onClick={() => showCli(true)}
                        >
                          系统诊断
                        </button>
                      </p>
                    )}
                    {view === "tasks" && <Board {...subCommon} />}
                    {view === "stream" && <Stream {...subCommon} />}
                    {view === "team" && (
                      <Team
                        {...subCommon}
                        viewMode={teamViewMode}
                        onViewModeChange={handleTeamViewMode}
                        selectedBotId={selectedOfficeBotId}
                        onSelectBot={handleSelectOfficeBot}
                        onOpenEnvSetup={() => setEnvSetupOpen(true)}
                        onQuickStart={readOnly ? undefined : startQuickScenario}
                      />
                    )}
                    {view === "memory" && <Memory {...subCommon} />}
                    {view === "market" && <Market {...subCommon} />}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="d-right">
        <div className="d-right-drag" aria-hidden="true" />
        <div className="d-right-head">
          <span>{rightTitle}</span>
          <small>{data.sync}</small>
          <button
            type="button"
            className="d-right-collapse"
            aria-label="收起右栏"
            title="收起右栏"
            onClick={toggleRightCollapsed}
          >
            <PanelRight size={16} />
          </button>
        </div>
        {data.ready && <DesktopDoctor compact hideWhenHealthy />}

        {view === "desk" && centerMode === "chat" ? (
          <>
            <section className="d-rsec" aria-label="此刻动态">
              <div className="d-rsec-head">
                <span>此刻动态</span>
              </div>
              <p className="d-workspace-pulse">{workspacePulse}</p>
              {approvalCount > 0 && (
                <button
                  type="button"
                  className="d-rsec-cta"
                  onClick={openApprovals}
                >
                  去待我决策（{approvalCount}）
                  <ChevronRight size={13} />
                </button>
              )}
            </section>

            <section className="d-rsec" aria-label="讨论成员">
              <div className="d-rsec-head">
                <span>讨论成员</span>
                <small>{chatColleagues.length}人</small>
              </div>
              <div className="d-avatars sm">
                {chatColleagues.map((m) => {
                  const busyTask = running.find(
                    (t) => (t.activeBotId || t.assignedBotId) === m.id,
                  );
                  return (
                    <MemberAvatarItem
                      key={m.id}
                      bot={m}
                      busyTask={busyTask}
                      showDot
                      showHint={`在主聊天中 @${m.name}（${busyTask ? statuses[busyTask.status] : "空闲"}）`}
                      onClick={() =>
                        setDraftMention({ name: m.name, nonce: Date.now() })
                      }
                    />
                  );
                })}
              </div>
            </section>

            <section className="d-rsec" aria-label="本讨论关联">
              <div className="d-rsec-head">
                <span>本讨论关联</span>
                <small>
                  {topicRelatedTasks.length + topicPendingProposals.length}
                </small>
              </div>
              {topicRelatedTasks.length > 0 ||
              topicPendingProposals.length > 0 ? (
                <div className="d-feed-list">
                  {topicRelatedTasks.map((t) => {
                    const sq = inferTaskSquad(t, squads);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.shortName, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        tooltip={`${title(t)} · ${sq?.name || "未归组"} · ${taskShortStatus(t)}`}
                        onClick={() => visitTask(t)}
                      />
                    );
                  })}
                  {topicPendingProposals.map((m) => {
                    const pTitle =
                      m.taskDraft?.title || m.proposedTitle || "待确认提案";
                    return (
                      <ActivityRow
                        key={m.id}
                        icon={<Inbox />}
                        title={pTitle}
                        subtitle="待确认提案"
                        meta={time(m.ts)}
                        metaTitle={fullTime(m.ts)}
                        tooltip={`${pTitle} · 待确认`}
                        onClick={openApprovals}
                      />
                    );
                  })}
                </div>
              ) : (
                <p className="d-rsec-empty">
                  暂无关联任务，可点顶栏「提炼任务」
                </p>
              )}
            </section>
          </>
        ) : view === "desk" && centerMode === "approvals" ? (
          <>
            <section className="d-rsec" aria-label="待决策拆解">
              <div className="d-rsec-head">
                <span>待决策拆解</span>
                <i>{approvalCount}</i>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Clock3 />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">待验收</span>
                    <span className="d-cfg-val">{acceptCount} 项任务</span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <AlertCircle />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">待决策</span>
                    <span className="d-cfg-val">{arbitrationCount} 项任务</span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Inbox />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">待确认</span>
                    <span className="d-cfg-val">{proposalCount} 条提案</span>
                  </div>
                </div>
              </div>
              <details className="d-rule-fold">
                <summary>
                  <span>决策规则</span>
                  <ChevronRight className="d-rule-arrow" />
                </summary>
                <p className="d-rsec-note">
                  验收通过即结束任务并记入信用加分；提出修改会带意见打回重做。
                </p>
              </details>
            </section>
            <section className="d-rsec" aria-label="正在执行速览">
              <div className="d-rsec-head">
                <span>正在执行</span>
                {running.length > 0 && <i>{running.length}</i>}
              </div>
              {running.length > 0 ? (
                <div className="d-feed-list">
                  {running.slice(0, 5).map((t) => {
                    const sq = inferTaskSquad(t, squads);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.shortName, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        onClick={() => visitTask(t)}
                      />
                    );
                  })}
                </div>
              ) : (
                <p className="d-rsec-empty">当前无运行中任务</p>
              )}
            </section>
          </>
        ) : view === "desk" && centerMode === "task" && task ? (
          <>
            <section className="d-rsec" aria-label="任务概况">
              <div className="d-rsec-head">
                <span>任务概况</span>
                <small>{taskShortStatus(task)}</small>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <UserRound />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">负责人</span>
                    <span className="d-cfg-val">
                      {data.bots.find(
                        (b) =>
                          b.id ===
                          (task.activeBotId ||
                            task.assignedBotId ||
                            task.leadBotId),
                      )?.name ||
                        activeSquad?.name ||
                        "待分配"}
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Layers />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">任务类型</span>
                    <span className="d-cfg-val">{modes[task.mode]}</span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Users />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">所属小队</span>
                    <span className="d-cfg-val">
                      {activeSquad?.name || "未归组"}
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <FolderOpen />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">工作目录</span>
                    <span
                      className={
                        "d-cfg-val d-mono" +
                        (!task.workspaceDir ? " muted" : "")
                      }
                      title={task.workspaceDir || "未指定"}
                    >
                      {middleEllipsisPath(task.workspaceDir)}
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Gauge />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">执行预算</span>
                    <span className="d-cfg-val">{budgetText}</span>
                  </div>
                </div>
              </div>
            </section>
            <section className="d-rsec" aria-label="交付产物">
              <div className="d-rsec-head">
                <span>交付产物</span>
                <i>{taskDocs.length}</i>
              </div>
              {taskDocs.length > 0 ? (
                <div className="d-feed-list">
                  {taskDocs.map((d) => (
                    <ActivityRow
                      key={d[0]}
                      icon={<FileText />}
                      title={d[0]}
                      subtitle={`${d[1].length} 字`}
                      onClick={() => readDoc(d)}
                    />
                  ))}
                </div>
              ) : (
                <p className="d-rsec-empty">暂无交付产物</p>
              )}
            </section>
            <section className="d-rsec" aria-label="同小队其他任务">
              <div className="d-rsec-head">
                <span>同小队进行中</span>
                <i>{taskOtherRunning.length}</i>
              </div>
              {taskOtherRunning.length > 0 ? (
                <div className="d-feed-list">
                  {taskOtherRunning.slice(0, 5).map((t) => (
                    <ActivityRow
                      key={t.taskId}
                      icon={taskFeedIcon(t)}
                      title={title(t)}
                      subtitle={taskShortStatus(t)}
                      meta={time(t.updatedAt)}
                      metaTitle={fullTime(t.updatedAt)}
                      onClick={() => visitTask(t)}
                    />
                  ))}
                </div>
              ) : (
                <p className="d-rsec-empty">无其他进行中任务</p>
              )}
            </section>
          </>
        ) : view === "tasks" ? (
          <section className="d-rsec" aria-label="此刻动态">
            <div className="d-rsec-head">
              <span>此刻动态</span>
            </div>
            <p className="d-workspace-pulse">{workspacePulse}</p>
            {approvalCount > 0 && (
              <button
                type="button"
                className="d-rsec-cta"
                onClick={openApprovals}
              >
                去待我决策（{approvalCount}）
                <ChevronRight size={13} />
              </button>
            )}
          </section>
        ) : view === "team" ? (
          selectedOfficeBot && selectedOfficeStatus ? (
            <>
              <section className="d-rsec" aria-label="同事详情">
                <div className="office-detail-head">
                  <div className="office-detail-avatar">
                    <img
                      src={resolveBotAvatarUrl(selectedOfficeBot)}
                      alt={selectedOfficeBot.name}
                    />
                  </div>
                  <div className="office-detail-title">
                    <strong title={selectedOfficeBot.name}>
                      {selectedOfficeBot.name}
                    </strong>
                    <div className="office-detail-role">
                      <span>{botRoleLabels[selectedOfficeBot.role]}</span>
                      <span
                        className={`office-state-pill ${selectedOfficeStatus.state}`}
                      >
                        {selectedOfficeStatus.label}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="office-detail-kv">
                  <div className="office-detail-row">
                    <span className="office-detail-label">当前任务</span>
                    {selectedOfficeStatus.task ? (
                      <button
                        type="button"
                        className="office-detail-task-btn"
                        title={selectedOfficeStatus.taskText}
                        onClick={() => visitTask(selectedOfficeStatus.task!)}
                      >
                        {selectedOfficeStatus.taskText}
                      </button>
                    ) : (
                      <span className="office-detail-value">
                        {selectedOfficeStatus.taskText}
                      </span>
                    )}
                  </div>
                  <div className="office-detail-row">
                    <span className="office-detail-label">权限边界</span>
                    <span
                      className={
                        "office-perm-badge " +
                        (botPermissionInfo(selectedOfficeBot).writable
                          ? "rw"
                          : "ro")
                      }
                    >
                      {botPermissionInfo(selectedOfficeBot).label}
                    </span>
                  </div>
                  {selectedOfficeStatus.state === "work" &&
                    extractBotLiveSnippet(selectedOfficeStatus) && (
                      <div className="office-detail-row">
                        <span className="office-detail-label">实时进展</span>
                        <span className="office-live-snippet">
                          {extractBotLiveSnippet(selectedOfficeStatus)}
                        </span>
                      </div>
                    )}
                  <div className="office-detail-row">
                    <span className="office-detail-label">信用</span>
                    <span className="office-detail-value">
                      {selectedOfficeBot.creditScore} 分 · 已完成{" "}
                      {selectedOfficeBot.stats.completed} 项
                      {selectedOfficeBot.creditScore >= 100 ? " · 近期稳定" : ""}
                    </span>
                  </div>
                </div>

                <p className="office-detail-desc">
                  {selectedOfficeBot.description}
                </p>

                <p className="office-detail-note">
                  {selectedOfficeStatus.disabled
                    ? "该同事已停用，可在卡片视图中重新启用。"
                    : selectedOfficeStatus.isDecision
                      ? "正在等你决策。"
                      : selectedOfficeStatus.state === "wait"
                        ? "通道暂停，可打开任务查看详情。"
                        : selectedOfficeStatus.state === "work"
                          ? "正在干活，完成后进待我决策。"
                          : "空闲，可直接派活。"}
                </p>

                <div className="office-detail-actions">
                  <button
                    type="button"
                    className="office-btn-primary"
                    disabled={selectedOfficeStatus.disabled}
                    title={
                      selectedOfficeStatus.disabled
                        ? "已停用，请先在卡片视图启用"
                        : `给 ${selectedOfficeBot.name} 派活`
                    }
                    onClick={() => assignBotTask(selectedOfficeBot)}
                  >
                    派活
                  </button>
                  {selectedOfficeStatus.isDecision && (
                    <button
                      type="button"
                      className="office-btn-secondary"
                      onClick={openApprovals}
                    >
                      去待我决策
                    </button>
                  )}
                  {selectedOfficeStatus.state === "wait" &&
                    !selectedOfficeStatus.isDecision &&
                    selectedOfficeStatus.task && (
                      <button
                        type="button"
                        className="office-btn-secondary"
                        onClick={() => visitTask(selectedOfficeStatus.task!)}
                      >
                        查看任务
                      </button>
                    )}
                </div>
              </section>
              <section className="d-rsec" aria-label="返回概览">
                <button
                  type="button"
                  className="d-rsec-link"
                  onClick={() => setSelectedOfficeBotId("")}
                >
                  返回团队概览
                </button>
              </section>
            </>
          ) : (
          <>
            <section className="d-rsec" aria-label="在岗概览">
              <div className="office-overview-kv">
                <span>
                  <strong>{enabled.length}</strong> 位同事在岗
                </span>
                <span>
                  <strong>{officeWorkingCount}</strong> 位正在工作
                </span>
                <span>
                  <strong>{approvalCount}</strong> 项等你决策
                </span>
                <span>
                  今日进展 <strong>{todayDoneCount}</strong> 项已完成
                </span>
              </div>
              {teamViewMode === "office" && (
                <p className="office-overview-hint">
                  点办公室里任意一位同事，这里显示岗位、当前任务与信用。
                </p>
              )}
              {approvalCount > 0 && (
                <button
                  type="button"
                  className="d-rsec-cta"
                  onClick={openApprovals}
                >
                  去待我决策（{approvalCount}）
                  <ChevronRight size={13} />
                </button>
              )}
            </section>
            <section className="d-rsec" aria-label="小队分布">
              <div className="d-rsec-head">
                <span>小队分布</span>
                <small>{squads.length} 个</small>
              </div>
              <div className="d-feed-list">
                {squads.map((s) => {
                  const ownBusy = running.filter(
                    (t) => inferTaskSquad(t, squads)?.id === s.id,
                  ).length;
                  return (
                    <ActivityRow
                      key={s.id}
                      icon={<Users />}
                      title={s.name}
                      subtitle={`${s.members.length} 位成员${ownBusy ? ` · 忙 ${ownBusy}` : ""}`}
                      onClick={() => selectSquad(s)}
                    />
                  );
                })}
              </div>
            </section>
            <section className="d-rsec" aria-label="信用规则">
              <details className="d-rule-fold">
                <summary>
                  <span>信用说明</span>
                  <ChevronRight className="d-rule-arrow" />
                </summary>
                <p className="d-rsec-note">
                  初始 100 分。验收通过加分，连续失败扣分并降低自动派单权重。
                </p>
              </details>
            </section>
          </>
          )
        ) : view === "memory" ? (
          <>
            <section className="d-rsec" aria-label="记忆分布">
              <div className="d-rsec-head">
                <span>记忆分布</span>
                <i>{memoryCount}</i>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Users />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">团队共享</span>
                    <span className="d-cfg-val">
                      {memoryList.filter((m) => m.scope === "team").length} 条
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <FolderOpen />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">项目专属</span>
                    <span className="d-cfg-val">
                      {memoryList.filter((m) => m.scope === "project").length}{" "}
                      条
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <UserRound />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">个人偏好</span>
                    <span className="d-cfg-val">
                      {memoryList.filter((m) => m.scope === "bot").length} 条
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Brain />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">已置顶</span>
                    <span className="d-cfg-val">
                      {memoryList.filter((m) => m.pinned).length} 条
                    </span>
                  </div>
                </div>
              </div>
            </section>
            <section className="d-rsec" aria-label="使用说明">
              <details className="d-rule-fold">
                <summary>
                  <span>使用说明</span>
                  <ChevronRight className="d-rule-arrow" />
                </summary>
                <p className="d-rsec-note">
                  置顶记忆会在派单与讨论时优先作为长期约定注入上下文。
                </p>
              </details>
            </section>
          </>
        ) : view === "market" ? (
          <>
            <section className="d-rsec" aria-label="市场概览">
              <div className="d-rsec-head">
                <span>市场概览</span>
                <i>{marketPackages.length}</i>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Check />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">已安装</span>
                    <span className="d-cfg-val">
                      {marketPackages.filter((p) => !!p.installedBotId).length}{" "}
                      个
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Layers />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">可更新</span>
                    <span className="d-cfg-val">{marketUpdates} 个</span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Inbox />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">待审提案</span>
                    <span className="d-cfg-val">{marketPendingPrs} 条</span>
                  </div>
                </div>
              </div>
            </section>
            <section className="d-rsec" aria-label="使用说明">
              <details className="d-rule-fold">
                <summary>
                  <span>使用说明</span>
                  <ChevronRight className="d-rule-arrow" />
                </summary>
                <p className="d-rsec-note">
                  可将本地调试好的同事打包导出，或从团队包一键安装复用。
                </p>
              </details>
            </section>
          </>
        ) : view === "stream" ? (
          <>
            <section className="d-rsec" aria-label="服务状态">
              <div className="d-rsec-head">
                <span>服务状态</span>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <ShieldCheck />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">运行模式</span>
                    <span className="d-cfg-val">
                      {backendModeLabel(data.backendMode)}
                    </span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Activity />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">数据连接</span>
                    <span className="d-cfg-val">{data.sync}</span>
                  </div>
                </div>
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Cpu />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">模型通道</span>
                    <span className="d-cfg-val">
                      {healthLabel(data.health?.status)}
                    </span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="d-rsec-cta"
                onClick={() => showCli(true)}
              >
                打开系统诊断
                <ChevronRight size={13} />
              </button>
            </section>
            <section className="d-rsec" aria-label="正在执行">
              <div className="d-rsec-head">
                <span>正在执行</span>
                {running.length > 0 && <i>{running.length}</i>}
              </div>
              {running.length > 0 ? (
                <div className="d-feed-list">
                  {running.slice(0, 6).map((t) => {
                    const sq = inferTaskSquad(t, squads);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.shortName, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        onClick={() => visitTask(t)}
                      />
                    );
                  })}
                </div>
              ) : (
                <p className="d-rsec-empty">当前无运行中任务</p>
              )}
            </section>
          </>
        ) : (
          <>
            <section className="d-rsec" aria-label="小队配置">
              <div className="d-rsec-head">
                <span>小队配置</span>
                <small>
                  {activeSquad ? `${activeSquad.members.length}人` : "未配置"}
                </small>
              </div>
              <div className="d-rgroup">
                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Briefcase />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">关联项目</span>
                    <Select
                      variant="ghost"
                      className="d-kv-picker"
                      ariaLabel="小队关联项目"
                      value={currentProjectDir}
                      disabled={!activeSquad}
                      maxMenuWidth={280}
                      onChange={(val) => {
                        if (val === CUSTOM_DIR_VALUE) {
                          setCustomDirInput(currentProjectDir);
                          setCustomDirOpen(true);
                        } else if (activeSquad) {
                          updateSquadProject(activeSquad.id, val);
                          setCustomDirOpen(false);
                        }
                      }}
                      options={[
                        ...(!projectOptions.length
                          ? [{ value: "", label: "未指定" }]
                          : []),
                        ...projectOptions.map((p) => ({
                          value: p,
                          label: projectName(p),
                          title: p,
                        })),
                        {
                          value: CUSTOM_DIR_VALUE,
                          label: "+ 指定目录…",
                          dividerBefore: true,
                        },
                      ]}
                    />
                    {customDirOpen && (
                      <div className="d-inline-edit">
                        <input
                          className="d-inline-input"
                          aria-label="自定义项目目录"
                          placeholder="输入本机项目路径"
                          value={customDirInput}
                          onChange={(e) => setCustomDirInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              saveCustomDir();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="d-inline-btn"
                          onClick={saveCustomDir}
                        >
                          确定
                        </button>
                        <button
                          type="button"
                          className="d-inline-btn muted"
                          onClick={() => setCustomDirOpen(false)}
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <GitBranch />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">GitLab</span>
                    <div className="d-cfg-repo">
                      <span
                        className={"d-cfg-val" + (!repoValue ? " muted" : "")}
                        title={repoValue || "暂未绑定仓库地址"}
                      >
                        {repoValue || "未绑定，点击备注"}
                      </span>
                      <button
                        type="button"
                        className="d-kv-edit-btn"
                        aria-label={repoValue ? "修改仓库备注" : "备注仓库地址"}
                        onClick={() => {
                          setRepoInput(repoValue);
                          setRepoEditOpen((v) => !v);
                        }}
                      >
                        <ChevronRight className="d-cfg-chev" />
                      </button>
                    </div>
                    {repoEditOpen && (
                      <div className="d-inline-edit">
                        <input
                          className="d-inline-input"
                          aria-label="GitLab 仓库备注"
                          placeholder="仅本地备注仓库地址"
                          value={repoInput}
                          onChange={(e) => setRepoInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              saveRepo();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="d-inline-btn"
                          onClick={saveRepo}
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          className="d-inline-btn muted"
                          onClick={() => setRepoEditOpen(false)}
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <FolderOpen />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">工作目录</span>
                    <span
                      className={
                        "d-cfg-val d-mono" +
                        (!currentProjectDir ? " muted" : "")
                      }
                      title={currentProjectDir || "未指定"}
                    >
                      {middleEllipsisPath(currentProjectDir)}
                    </span>
                  </div>
                </div>

                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Cpu />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">执行引擎</span>
                    <span className="d-cfg-val" title={engineSummary}>
                      {summarizeSquadEnginesShort(activeSquad)}
                    </span>
                  </div>
                </div>

                <div className="d-cfg-row">
                  <span className="d-cfg-ic" aria-hidden="true">
                    <Gauge />
                  </span>
                  <div className="d-cfg-body">
                    <span className="d-cfg-label">执行预算</span>
                    <span className="d-cfg-val">{budgetText}</span>
                  </div>
                </div>
              </div>
            </section>

            <section className="d-rsec" aria-label="小队成员">
              <div className="d-rsec-head">
                <span>成员</span>
                <small>
                  {activeSquad ? `${activeSquad.members.length}人` : "0人"}
                </small>
              </div>
              <div className="d-avatars sm">
                {activeSquad?.members.map((m) => {
                  const busyTask = running.find(
                    (t) => (t.activeBotId || t.assignedBotId) === m.id,
                  );
                  return (
                    <MemberAvatarItem
                      key={m.id}
                      bot={m}
                      busyTask={busyTask}
                      showDot
                      showHint={`${m.name} · ${busyTask ? statuses[busyTask.status] : "空闲"}`}
                      onClick={() => {
                        if (busyTask) {
                          visitTask(busyTask);
                        } else {
                          openMainChat();
                          setDraftMention({
                            name: m.name,
                            nonce: Date.now(),
                          });
                        }
                      }}
                    />
                  );
                })}
              </div>
            </section>

            <section className="d-rsec" aria-label="小队最近动态">
              <div className="d-rsec-head">
                <span>小队最近动态</span>
                <i>{squadRecentTasks.length}</i>
              </div>
              {squadRecentTasks.length > 0 ? (
                <div className="d-feed-list">
                  {squadRecentTasks.map((t) => (
                    <ActivityRow
                      key={t.taskId}
                      icon={taskFeedIcon(t)}
                      title={title(t)}
                      subtitle={taskShortStatus(t)}
                      meta={time(t.updatedAt)}
                      metaTitle={fullTime(t.updatedAt)}
                      onClick={() => visitTask(t)}
                    />
                  ))}
                </div>
              ) : (
                <p className="d-rsec-empty">暂无小队动态</p>
              )}
            </section>
          </>
        )}

        {(view === "tasks" || (view === "desk" && centerMode === "chat")) && (
          <section className="d-rsec" aria-label="今日进展">
            <div className="d-rsec-head">
              <span>今日进展</span>
              <i>{todayTasks.length}</i>
            </div>
            {todayTasks.length > 0 ? (
              <>
                <div className="d-feed-list">
                  {visibleTodayTasks.map((t) => {
                    const sq = inferTaskSquad(t, squads);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.shortName, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        active={task?.taskId === t.taskId}
                        tooltip={`${title(t)} · ${sq?.name || "未归组"} · ${taskShortStatus(t)}`}
                        onClick={() => visitTask(t)}
                      />
                    );
                  })}
                </div>
                {todayTasks.length > 5 && (
                  <button
                    type="button"
                    className="d-tl-toggle"
                    onClick={() => setTimelineExpanded((v) => !v)}
                  >
                    {timelineExpanded
                      ? "收起"
                      : `展开全部 ${todayTasks.length} 条`}
                  </button>
                )}
              </>
            ) : (
              <p className="d-rsec-empty">
                今日暂无记录 ·{" "}
                <button
                  type="button"
                  className="d-rsec-link"
                  onClick={() => {
                    show("");
                    navigate("tasks");
                  }}
                >
                  任务中心
                </button>
              </p>
            )}
          </section>
        )}
      </div>

      {props.children}

      {cmdOpen && (
        <div
          className="d-cmd-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setCmdOpen(false);
          }}
        >
          <div
            className="d-cmd"
            role="dialog"
            aria-modal="true"
            aria-label="全局搜索"
          >
            <div className="d-cmd-head">
              <Search size={15} />
              <input
                id="desk-search"
                ref={cmdInput}
                aria-label="搜索"
                placeholder="搜索小队、任务历史、讨论话题或快捷入口…"
                value={cmdQuery}
                onChange={(e) => {
                  setCmdQuery(e.target.value);
                  setCmdIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (cmdItems.length) {
                      setCmdIndex((i) => (i + 1) % cmdItems.length);
                    }
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    if (cmdItems.length) {
                      setCmdIndex(
                        (i) => (i - 1 + cmdItems.length) % cmdItems.length,
                      );
                    }
                  } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const picked = cmdItems[activeCmdIndex];
                    if (picked) runCmd(picked);
                  }
                }}
              />
              {cmdQuery && (
                <button
                  type="button"
                  className="d-cmd-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setCmdQuery("");
                    setCmdIndex(0);
                    cmdInput.current?.focus();
                  }}
                >
                  <X size={14} />
                </button>
              )}
              <kbd className="d-cmd-esc">Esc</kbd>
            </div>
            <div className="d-cmd-list" ref={cmdListRef}>
              {!cmdItems.length ? (
                <div className="d-cmd-empty">没有匹配的结果</div>
              ) : (
                (["小队", "任务与历史", "讨论话题", "快捷入口"] as const).map(
                  (group) => {
                    const grouped = cmdItems
                      .map((item, idx) => ({ item, idx }))
                      .filter((x) => x.item.group === group);
                    if (!grouped.length) return null;
                    return (
                      <div key={group} className="d-cmd-group">
                        <div className="d-cmd-group-title">{group}</div>
                        {grouped.map(({ item, idx }) => (
                          <button
                            type="button"
                            key={item.id}
                            data-active={idx === activeCmdIndex ? "true" : undefined}
                            disabled={item.disabled}
                            className={
                              "d-cmd-item" +
                              (idx === activeCmdIndex ? " active" : "")
                            }
                            onMouseEnter={() => setCmdIndex(idx)}
                            onClick={() => runCmd(item)}
                          >
                            {item.tone ? (
                              <span className={"d-dot " + item.tone} />
                            ) : (
                              <ChevronRight size={13} />
                            )}
                            <span className="d-cmd-label">{item.label}</span>
                            {item.meta && (
                              <small className="d-cmd-meta">{item.meta}</small>
                            )}
                          </button>
                        ))}
                      </div>
                    );
                  },
                )
              )}
            </div>
          </div>
        </div>
      )}

      {botCreateOpen && (
        <BotForm
          close={() => setBotCreateOpen(false)}
          data={data}
          run={run}
          busy={busy}
        />
      )}

      {envSetupOpen && (
        <EnvSetupModal
          data={data}
          currentProjectDir={currentProjectDir}
          busy={busy}
          readOnly={readOnly}
          run={run}
          onSaveProjectDir={applyProjectDirToAllSquads}
          close={() => setEnvSetupOpen(false)}
        />
      )}

      {doc && (
        <Modal title={doc[0]} wide close={() => readDoc(undefined)}>
          <Suspense fallback="读取中">
            <Markdown text={doc[1]} />
          </Suspense>
        </Modal>
      )}

      {cli && (
        <Modal title="系统诊断" wide close={() => showCli(false)}>
          <div className="d-diag-summary">
            <span>模式：{backendModeLabel(data.backendMode)}</span>
            <span>连接：{data.sync}</span>
            <span>通道：{healthLabel(data.health?.status)}</span>
          </div>
          <DesktopDoctor />
          <details className="form-advanced">
            <summary>开发者 CLI 与接口命令</summary>
            <p>
              同一工作台接口的 curl
              模板。使用本机已授权配置，替换端口和请求文件。写入命令会实际执行操作。
            </p>
            <pre className="d-cli">
              {[
                "abp doctor --json",
                "abp run --engine agy-acp --probe init --mode readonly --timeout 30 --json",
                ...[
                  "tasks",
                  "lobby/messages",
                  ...(task?.status === "IN_REVIEW"
                    ? ["approve", "reject"].map(
                        (a) => "tasks/" + urlId(task.taskId) + "/" + a,
                      )
                    : []),
                ].map(
                  (path) =>
                    "curl --config local.conf --json @request.json " +
                    location.origin +
                    "/api/" +
                    path,
                ),
                ...(task
                  ? [
                      "curl --config local.conf " +
                        location.origin +
                        "/api/tasks/" +
                        urlId(task.taskId),
                    ]
                  : []),
              ].join("\n\n")}
            </pre>
            <p>
              建单填写 requirement、mode；提案建单另填 sourceLobby，团队消息填写
              content，验收通过填写 note，打回填写 feedback。
            </p>
          </details>
        </Modal>
      )}
    </div>
  );
}
