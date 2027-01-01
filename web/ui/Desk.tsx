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
  Building2,
  Briefcase,
  Check,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  Cpu,
  Ellipsis,
  FileText,
  FolderOpen,
  FolderPlus,
  Folder,
  Import,
  Pencil,
  Unlink,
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
import type { Project } from "./data";
import { OfficeRosterPanel, ProjectPanel, ProjectEditor, ProjectMenu, ProjectForm, desktopFolder, removeProject, legacyRoots, finishMigration } from "./Projects";
import { OfficeView, OfficeTabs, resolveBotOfficeStatus } from "./OfficeView";
import { Avatar, FaceAvatarImg, Modal, Select } from "./kit";
import { PRESET_AVATAR_MAP, resolveBotAvatarUrl } from "./avatars";
import { ArbitrationActions, Board } from "./Tasks";
import { MainChat } from "./Lobby";
import { BotForm, Market, Memory, Stream, Team } from "./Resources";
import { EnvSetupModal } from "./EnvSetupModal";
import {
  avatarToneIndex,
  botShortName,
  deriveSquads,
  humanizeIssue,
  hasWriter,
  projectLabel,
  defaultProject,
  roster,
  readableStep,
  acceptancePreview,
  inferTaskSquad,
  isArbitrationTask,
  isDecisionTask,
  isPseudoWorkSummary,
  middleEllipsisPath,
  projectName,
  sortActiveTasks,
  sortRunningTasks,
  summarizeTaskOneLiner,
  summarizeWorkspacePulse,
  taskDotTone,
  taskShortStatus,
} from "./squads";

export type View = "office" | "desk" | "tasks" | "stream" | "team" | "memory" | "market";
type CenterMode = "chat" | "goal" | "task";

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
  office: "办公室",
  memory: "团队记忆",
  market: "同事市场",
};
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
  ["team-collab", "自由协作：共同完成一个目标"],
] as const;

type CmdEntry = {
  id: string;
  group: "项目" | "任务与历史" | "讨论话题" | "快捷入口";
  label: string;
  path?: string;
  meta?: string;
  tone?: string;
  disabled?: boolean;
  onSelect: () => void;
};

function Thread({
  task: t,
  data,
  busy,
  run,
  readDoc,
}: ThreadProps & {
  task: Task;
  readDoc: (doc: string[]) => void;
}) {
  const [feedback, setFeedback] = useState<string>();
  const steps = t.steps || [];
  const last = steps.at(-1);
  const botId = t.activeBotId || last?.botId || t.assignedBotId;
  const actorName = data.bots.find((b) => b.id === botId)?.name || "";
  const sq = data.projects.find(p => p.id === t.projectId);
  const subject = actorName || sq?.name || "团队";
  const arbitration = isArbitrationTask(t);
  const ready = t.status === "IN_REVIEW";
  const blocked = data.backendMode === "go-only" || busy;
  const docs = arbitration ? [] : documents(t);
  const oneLiner = summarizeTaskOneLiner(t, actorName, sq?.name);
  const rawIssue = t.breakerReason || t.error || t.pausedReason;
  const reqText = (t.effectiveRequirement || t.requirement || "").replace(/^#+\s*/gm, "").replace(/\s+/g, " ").trim();
  const recentSteps = steps.slice(-2).reverse();
  const latestDocPreview = acceptancePreview(t);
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
                    onClick={() => readDoc(["完整目标", t.effectiveRequirement || t.requirement!])}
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
                      onClick={() => readDoc(["完整目标", t.effectiveRequirement || t.requirement!])}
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
                  重点摘录：{latestDocPreview.slice(0, 140)}
                  {latestDocPreview.length > 140 ? "…" : ""}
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
                          {readableStep(s).title}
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
            {arbitration ? <ArbitrationActions task={t} data={data} run={run} blocked={blocked} /> : feedback === undefined ? (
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
                      {m.message && m.action !== "escalate" && m.action !== "breaker" && (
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
            if (m.action === "escalate" || m.action === "breaker" || (ready && m.action === "complete")) return null;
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
          {rawIssue && !arbitration && (
            <p className="d-tech-line">
              原因：{humanizeIssue(rawIssue)}
            </p>
          )}
          {!!t.requiredTags?.length && (
            <p className="d-tech-line">
              需求标签：{t.requiredTags.join(" / ")}
            </p>
          )}
          {steps.map((s) => {
            const { title, detail } = readableStep(s);
            return <p key={s.id} className="d-tech-line">
              {time(s.ts)} · {s.botId ? `${botName(s.botId)} · ` : ""}
              {title} · {stepStatusLabel(s.status)}
              {detail && detail !== rawIssue && `\n${detail}`}
            </p>;
          })}
        </details>
      )}
    </div>
  );
}

function ApprovalQueue({
  data,
  reviews,
  topics,
  bots,
  projects,
  busy,
  readOnly,
  run,
  create,
  onOpenTask,
  onOpenTopic,
}: {
  data: Data;
  reviews: Task[];
  topics: Room[];
  bots: Data["bots"];
  projects: Project[];
  busy: boolean;
  readOnly: boolean;
  run: Run;
  create: (draft: Draft) => void;
  onOpenTask: (t: Task) => void;
  onOpenTopic: (topicId: string) => void;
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
                    const sq = projects.find(p => p.id === t.projectId);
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
                            {sq?.name || "未归属历史任务"} ·{" "}
                            <time dateTime={t.updatedAt} title={fullTime(t.updatedAt)}>
                              {time(t.updatedAt)}
                            </time>
                          </div>
                        </div>
                        {!title(t).includes(oneLiner) && <p className="d-approval-summary">{oneLiner}</p>}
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
                          {isArbitrationTask(t) ? <ArbitrationActions task={t} data={data} run={run} blocked={blocked} /> : !isRejecting ? (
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
                        {snippet && snippet !== pTitle && (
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
  const { data, busy, run, open, view, navigate } = props;
  const { tasks, topics, bots, projects } = data;
  const [projectId, setProjectId] = useState("");
  const project = projects.find(p => p.id === projectId) || defaultProject(projects, bots) || projects[0];
  const office = view === "office";
  const [allStaff, setAllStaff] = useState(false);
  const officeProject = allStaff ? undefined : project;
  const [adding, setAdding] = useState("");
  const [editing, setEditing] = useState("");
  const editedProject = projects.find(p => p.id === editing);
  const [collapsed, setCollapsed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [copyPath, setCopyPath] = useState("");
  const [taskGroup, setTaskGroup] = useState("全部");
  const [taskFilter, setTaskFilter] = useState("");
  const [memoryProject, setMemoryProject] = useState("");
  const members = bots.filter(b => project?.members.some(m => m.botId === b.id));
  const projectBots = members.filter(b => b.enabled);
  const projectTasks = tasks.filter(t => project && t.projectId === project.id);
  const filteredReviews = tasks.filter(t => isDecisionTask(t) && (!taskFilter || t.projectId === taskFilter));
  const [legacy, setLegacy] = useState<string[]>([]);
  useEffect(() => {
    if (data.ready && data.backendMode !== "go-only") {
      setLegacy(legacyRoots(data.overview?.service?.projectRoot, projects));
    }
  }, [data.ready, projects, data.backendMode, data.overview?.service?.projectRoot]);
  function create(draft: Draft) {
    if (!project) { addProject(); return; }
    props.create({ ...draft, projectId: project.id, cwd: project.rootPath });
  }
  const enabled = bots.filter((b) => b.enabled);
  const staff = roster(bots);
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

  const [centerMode, setCenterMode] = useState<CenterMode>(location.hash === "#lobby" ? "chat" : "goal");
  const [selectedTaskId, setSelectedTaskId] = useState<string>();
  const [selectedTopicId, setSelectedTopicId] = useState<string>("");
  const [selectedOfficeBotId, setSelectedOfficeBotId] = useState("");
  const [rosterError, setRosterError] = useState("");
  useEffect(() => {
    if ((view !== "office" && view !== "team") || !data.ready || bots.length || data.backendMode !== "go-hybrid") return;
    // A fresh Go snapshot has no bots.json. Initialize only on entering the office.
    let active = true;
    setRosterError("");
    api("bots?initialize=1", undefined, "GET").catch(e => {
      if (active) setRosterError(e.message);
    });
    return () => { active = false; };
  }, [view, data.ready, data.backendMode, bots.length]);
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

  const [timelineExpanded, setTimelineExpanded] = useState(false);

  const [panel, show] = useState("");
  const [options, setOptions] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const [text, edit] = useState("");
  const [mode, choose] = useState<string>("code-and-verify");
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
    return running.filter(t => t.taskId !== task.taskId && t.projectId === task.projectId);
  }, [task, running]);
  const activeSquad = task ? inferTaskSquad(task, squads) : undefined;
  const currentTopic = topics.find((t) => t.id === selectedTopicId) || topics[0];

  const todayTasks = tasks
    .filter((t) => isToday(t.updatedAt) || isToday(t.createdAt))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const visibleTodayTasks = timelineExpanded
    ? todayTasks
    : todayTasks.slice(0, 5);

  const currentProjectDir = project?.rootPath || "";
  const budgetText = task?.teamBudget
    ? `最多 ${task.teamBudget.maxMembers} 人 · ${task.teamBudget.maxRounds} 轮`
    : activeSquad
      ? `最多 ${activeSquad.defaultBudget.maxMembers} 人 · ${activeSquad.defaultBudget.maxRounds} 轮`
      : "未配置";

  const squadStatus = project ? {
    summary: summarizeWorkspacePulse(tasks, projectBots, projectTasks.filter(isDecisionTask).length, project?.id),
    activeTasks: sortActiveTasks(projectTasks),
    latestDone: projectTasks.find(t => t.status === "DONE"),
  } : undefined;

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
  const person = projectBots.find(b => b.id === bot);
  const engines = [...new Set(projectBots.map(b => b.backend?.type || "pi-sdk"))];
  const readOnly = data.backendMode === "go-only";
  const isDesk = view === "desk";
  const subCommon = { data, run, busy, query: "", open };

  const clearDraftMention = useCallback(() => setDraftMention(undefined), []);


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
      if (location.hash === "#lobby") setCenterMode("chat");
      else if (location.hash === "#desk") setCenterMode(m => m === "chat" ? "goal" : m);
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

  function openMainChat(topicId?: string) {
    if (location.hash !== "#lobby") location.hash = "#lobby";
    if (topicId !== undefined) setSelectedTopicId(topicId);
    setCenterMode("chat");
    show("");
  }

  function openApprovals() {
    setTaskGroup("待我决策");
    setTaskFilter("");
    show("");
    navigate("tasks");
  }
  function taskCenter() {
    setTaskFilter("");
    setTaskGroup(approvalCount ? "待我决策" : "全部");
    show("");
    navigate("tasks");
  }

  function visitTask(t: Task) {
    navigate("desk");
    setSelectedTaskId(t.taskId);
    setCenterMode("task");
    setAllStaff(false);
    setSelectedOfficeBotId("");
    setProjectId(t.projectId || "");
    show("");
    warn("");
    assign("");
    engineSet("");
  }

  function startNewGoal() {
    show("");
    create({ mode: "code-and-verify" });
  }

  async function importPath(rootPath: string, folderName?: string) {
    const result = await api<{project: Project; projects: Project[]}>(
      folderName === undefined ? "projects" : "projects/create",
      folderName === undefined ? { rootPath } : { parentPath: rootPath, folderName },
    );
    data.setProjects(result.projects);
    if (legacy.length && !legacyRoots(data.overview?.service?.projectRoot, result.projects).length) finishMigration();
    setAdding("");
    setImporting(false);
    setCollapsed(false);
    selectProject(result.project, office);
  }

  function addProject() {
    if (readOnly) return;
    void run(async () => {
      const result = await desktopFolder();
      if (result.fallback) setAdding(result.fallback);
      else if (result.rootPath) await importPath(result.rootPath);
    });
  }

  async function openProject(p: Project) {
    try {
      const result = await desktopFolder(p.id);
      if (!result.fallback) return;
    } catch (error) {
      return run(async () => { throw error; });
    }
    if (!navigator.clipboard) return setCopyPath(p.rootPath);
    void run(() => navigator.clipboard.writeText(p.rootPath).catch(() => {
      setCopyPath(p.rootPath);
      throw Error("无法自动复制，请手动复制项目路径。");
    }), "当前环境无法打开资源管理器，已复制项目路径");
  }

  function projectRemoved(id: string) {
    if (project?.id !== id) return;
    setProjectId("");
    setSelectedOfficeBotId("");
    setAllStaff(false);
    edit("");
    attach(undefined);
  }

  function openOffice() {
    setAllStaff(false);
    setSelectedOfficeBotId("");
    show("");
    navigate("office");
  }

  function selectProject(p: Project, inOffice = false) {
    navigate(inOffice ? "office" : "desk");
    setProjectId(p.id);
    setAllStaff(false);
    setSelectedOfficeBotId("");
    if (p.id !== project?.id || centerMode !== "goal") {
      edit("");
      attach(undefined);
      choose(p.defaultMode || "code-and-verify");
      assign("");
      engineSet("");
    }
    setSelectedTaskId("");
    setCenterMode("goal");
    show("");
    warn("");
    if (!inOffice) requestAnimationFrame(() => input.current?.focus());
  }

  function projectTone(p: Project) {
    const own = activeTasks.filter(t => t.projectId === p.id);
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
    if (task && !projects.some(p => p.id === task.projectId)) { warn("历史任务未关联项目，请从左侧选择项目后派活"); return; }
    if (!project) { addProject(); return; }
    if (project.directoryUnavailable) { warn("项目目录不可用，请检查原路径或重新关联项目"); return; }
    const body = {
      requirement, title: text.trim().split("\n")[0].slice(0, 48),
      mode: person ? "team-collab" : mode, targetBotId: person?.id,
      projectId: project.id, requireReview: true, cwd: project.rootPath,
    };
    const serial = JSON.stringify(body);
    if (serial !== request.current.body)
      request.current = { body: serial, id: key() };
    void run(
      async () => {
        const r = await api<{ task: Task }>("tasks", { ...body, idempotencyKey: request.current.id });
        edit("");
        attach(undefined);
        request.current = { body: "", id: "" };
        visitTask(r.task);
      },
      "任务已创建",
    );
  }


  const cmdItems = useMemo<CmdEntry[]>(() => {
    const q = cmdQuery.trim().toLowerCase();
    const matchText = (s: string) => !q || s.toLowerCase().includes(q);
    const entries: CmdEntry[] = [];

    for (const p of projects) {
      if (matchText(p.name + " " + p.rootPath)) {
        entries.push({ id: "project:" + p.id, group: "项目", label: projectLabel(p, projects), path: p.rootPath,
          meta: p.members.length + " 位成员", tone: projectTone(p) || "queued", onSelect: () => selectProject(p) });
      }
    }

    const sortedTasks = [...tasks].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
    const taskHits = sortedTasks.filter((t) => {
      const sq = projects.find(p => p.id === t.projectId);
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
      const sq = projects.find(p => p.id === t.projectId);
      entries.push({
        id: `task:${t.taskId}`,
        group: "任务与历史",
        label: title(t),
        meta: [sq?.name, taskShortStatus(t)].filter(Boolean).join(" · "),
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
          taskCenter();
        },
      },
      {
        id: "act:office",
        label: "办公室",
        meta: "查看同事和派活",
        onSelect: openOffice,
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
    projects, projectId, squads,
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

  const todayDoneCount = useMemo(
    () => todayTasks.filter((t) => t.status === "DONE").length,
    [todayTasks],
  );

  function handleSelectOfficeBot(botId: string) {
    setSelectedOfficeBotId(botId);
    if (botId && window.matchMedia("(max-width: 1100px)").matches) show("right");
    if (rightCollapsed) {
      setRightCollapsed(false);
      try {
        localStorage.setItem(RIGHT_COLLAPSED_KEY, "0");
      } catch {}
    }
  }

  function assignBotTask(targetBot: Data["bots"][number]) {
    show("");
    create({ mode: "team-collab", targetBotId: targetBot.id, title: "向 " + targetBot.name + " 派活" });
  }

  const rightTitle =
    office ? selectedOfficeBotId ? "同事详情" : officeProject ? "项目详情" : "团队概览"
    : view === "tasks"
      ? "任务概览"
      : view === "team"
        ? "团队概览"
        : view === "memory"
          ? "记忆概览"
          : view === "market"
            ? "市场概览"
            : view === "stream"
              ? "运行状态"
              : centerMode === "chat"
                  ? "讨论上下文"
                  : centerMode === "task"
                    ? "任务详情"
                    : selectedOfficeBotId ? "同事详情" : "项目详情";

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
            className={"d-lobby-avatar" + (office ? " active" : "")}
            aria-label="AI 同事办公室"
            aria-current={office ? "page" : undefined}
            title="AI 同事办公室"
            onClick={openOffice}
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
          <a href="#lobby" className={isDesk && centerMode === "chat" ? "on" : ""}
            onClick={(e) => { e.preventDefault(); openMainChat(); }}>
            <MessageSquare />团队对话
          </a>
          <a href="#office" className={office ? "on" : ""} aria-current={office ? "page" : undefined}
            onClick={e => { e.preventDefault(); openOffice(); }}>
            <Building2 />办公室
          </a>
          <a
            href="#team"
            className={view === "team" ? "on" : ""}
            aria-current={view === "team" ? "page" : undefined}
            title={staff.label + " · " + staff.hint}
            onClick={(e) => {
              e.preventDefault();
              show("");
              navigate("team");
            }}
          >
            <UserRound />
            AI 同事
            {data.ready && (
              <i className="d-squad-count">{staff.count} 在岗{staff.disabled ? ` · ${staff.disabled} 停用` : ""}</i>
            )}
          </a>
          <a
            href="#tasks"
            className={view === "tasks" ? "on" : ""}
            aria-current={view === "tasks" ? "page" : undefined}
            title={`全部 ${tasks.length} 条：进行中 ${running.length} · 待验收 ${reviews.length} · 已完成 ${doneCount}`}
            onClick={(e) => {
              e.preventDefault();
              taskCenter();
            }}
          >
            <ListChecks />
            任务中心
            {approvalCount > 0 && <i className="d-badge-warn" title={reviews.length+" 个待验收任务 · "+proposalCount+" 条提案"}>{approvalCount}</i>}
          </a>
          <div className="d-group">
            <div className="p-group-head">
              <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
                <ChevronRight className="p-arrow"/><Folder/>项目
              </button>
              <ProjectMenu label="项目操作菜单" disabled={readOnly || busy}>
                <button role="menuitem" onClick={addProject}><FolderOpen/><span>关联本地项目<small>选择已有本机文件夹</small></span></button>
                <button role="menuitem" onClick={() => setAdding("create")}><FolderPlus/><span>新建本地项目<small>创建新文件夹并初始化</small></span></button>
                {legacy.length > 0 && <><hr/><button role="menuitem" onClick={() => setImporting(true)}>
                  <Import/><span>导入历史目录<small>查看可关联的历史项目目录</small></span>
                </button></>}
              </ProjectMenu>
            </div>
            {!collapsed && <div className="d-group-list">
              {data.ready && !projects.length && <small className="p-empty">暂无项目</small>}
              {projects.map(p => {
                const pending = reviews.filter(t => t.projectId === p.id).length;
                const active = running.filter(t => t.projectId === p.id).length;
                return <div key={p.id} className={"p-project-row" + ((office ? officeProject?.id === p.id : isDesk && centerMode === "goal" && p.id === project?.id) ? " on" : "")}>
                  <button className="d-squad-item" onClick={() => selectProject(p, office)} title={p.rootPath}>
                    <span className={"d-dot " + projectTone(p)} /><span>{projectLabel(p, projects)}</span>
                    {pending > 0 && <i className="d-badge-warn" title="待决策">{pending}</i>}
                    {active > 0 && <i className="d-squad-count" title="进行中">{active}</i>}
                  </button>
                  <ProjectMenu label={p.name + " 项目操作"} disabled={busy}>
                    <button role="menuitem" disabled={readOnly} onClick={() => setEditing(p.id)}><Pencil/>编辑项目与团队</button>
                    <button role="menuitem" onClick={() => void openProject(p)}><FolderOpen/>打开目录</button>
                    <hr/>
                    <button role="menuitem" className="p-danger" disabled={readOnly} onClick={() =>
                      removeProject(p, data, run, () => projectRemoved(p.id))}><Unlink/>移除关联</button>
                  </ProjectMenu>
                </div>;
              })}
            </div>}
          </div>
          {running.length > 0 && <>
            <h4>正在执行 <i title="运行、排队和暂停中的任务">{running.length}</i></h4>
              {running.map((t) => {
                const owner = projects.find(p => p.id === t.projectId);
                const tone = taskDotTone(t);
                const statusLabel = taskShortStatus(t);
                const isSelected =
                  isDesk && centerMode === "task" && task?.taskId === t.taskId;
                return (
                  <button
                    type="button"
                    key={t.taskId}
                    title={`${title(t)}\n${owner?.name || "未归属"} · ${t.queueReason || statusLabel}`}
                    className={"d-exec-item" + (isSelected ? " on" : "")}
                    onClick={() => visitTask(t)}
                  >
                    <span className={"d-dot " + tone} />
                    <span>{title(t)}</span>
                    <small>{owner?.name.slice(0, 8) || "未归属"}</small>
                  </button>
                );
              })}
          </>}
          <h4>知识沉淀</h4>
          <a
            href="#memory"
            className={view === "memory" ? "on" : ""}
            aria-current={view === "memory" ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              show("");
              setMemoryProject(""); navigate("memory");
            }}
          >
            <Brain />
            团队记忆
            {memoryCount > 0 && <i>{memoryCount}</i>}
          </a>
          <details
            className="d-group d-phase2"
            open={
              view === "market" ||
              view === "stream"
            }
          >
            <summary title="同事市场、执行动态">
              <Ellipsis />
              更多
              <ChevronRight className="d-group-arrow" />
            </summary>
            <div className="d-group-list">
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
                  <strong title={project?.rootPath}>{project ? projectLabel(project, projects) : "添加项目"}</strong>
                  {project && <div className="team-view-toggle">
                    <button className="on" aria-pressed="true">派活</button>
                    <button onClick={openOffice}>办公室</button>
                  </div>}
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
                  aria-label="项目与任务面板"
                  onClick={() => show("right")}
                >
                  <PanelRight size={16} />
                </button>
              </div>
            </div>
            {!task && !project ? <section className="d-empty p-first">
              <h1>添加第一个项目</h1>
              <p className="d-empty-status">{readOnly ? "当前为只读预览，请切换至混合模式后添加项目。" : "选择本机项目目录，为项目分配同事、发布任务并验收成果。"}</p>
              <button className="d-primary" disabled={busy || readOnly} onClick={addProject}>＋ 添加项目</button>
              <button className="link" type="button" onClick={openOffice}>先看看办公室</button>
            </section>
            : <>
            <div className="d-feed" ref={feed}>
              <div className="d-inner">
                {data.ready && task && (
                  <Thread
                    data={data}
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
                      向「{project?.name}」派发新目标
                    </h1>
                    {project?.directoryUnavailable ? <p className="warning">项目目录不可用，请检查原路径或重新关联项目。</p>
                      : project && !hasWriter(project, bots) && <p className="warning">暂无可执行编码的同事。请加入可写同事后再派发改码任务。
                      <button type="button" className="d-link" disabled={readOnly} onClick={() => setEditing(project.id)}>编辑团队</button></p>}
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
                    {project && (
                      <div className="d-avatars" aria-label="项目成员">
                        {projectBots.map((m) => {
                          const { task: busyTask, bubble, label } = resolveBotOfficeStatus(m, tasks, project.id);
                          return (
                            <MemberAvatarItem
                              key={m.id}
                              bot={m}
                              busyTask={busyTask}
                              showHint={`${m.name} · ${bubble || label}`}
                              onClick={() => busyTask ? visitTask(busyTask) : handleSelectOfficeBot(m.id)}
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
                            assign("");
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
                    @{person.name} · 指定主责 <X />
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
                      person ? "向 " + person.name + " 派活…" : "向「" + (project?.name || "项目") + "」描述新目标…"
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
                        disabled={!projectBots.length || readOnly}
                        align="start"
                        value={bot}
                        onChange={assign}
                        options={[
                          { value: "", label: "自动分配" },
                          ...projectBots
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
                            : [
                                  project?.name,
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
                              projectBots.find(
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
                      {!person && (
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
                            mode: person ? "team-collab" : mode as keyof typeof modes,
                            targetBotId: person?.id,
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
            </>}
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
                  (view === "tasks" || view === "team" || office ? " wide" : "")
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
                    {view === "tasks" && <Board {...subCommon} group={taskGroup} select={setTaskGroup}
                      projectFilter={taskFilter} setProjectFilter={setTaskFilter}
                      count={filteredReviews.length + (taskFilter ? 0 : proposalCount)}
                      decisions={<ApprovalQueue data={data} reviews={filteredReviews} topics={taskFilter ? [] : topics}
                        bots={bots} projects={projects} busy={busy} readOnly={readOnly} run={run} create={create}
                        onOpenTask={visitTask} onOpenTopic={openMainChat} />} />}
                    {view === "stream" && <Stream {...subCommon} />}
                    {office && <>
                      <div className="heading office-heading">
                        <h1>办公室</h1>
                        <OfficeTabs office toggle={() => navigate("team")} />
                      </div>
                      <div className="office-tools">
                        <select aria-label="办公室范围" value={officeProject?.id || ""} onChange={e => {
                          const next = projects.find(p => p.id === e.target.value);
                          if (next) selectProject(next, true);
                          else { setAllStaff(true); setSelectedOfficeBotId(""); }
                        }}>
                          <option value="">全部同事</option>
                          {projects.map(p => <option key={p.id} value={p.id}>{projectLabel(p, projects)}</option>)}
                        </select>
                        {officeProject ? <>
                          <button className="office-qs-pill" disabled={officeProject.directoryUnavailable} onClick={() => selectProject(officeProject)}>派活</button>
                          <button className="office-qs-pill" disabled={readOnly} onClick={() => setEditing(officeProject.id)}>编辑团队</button>
                        </> : !projects.length && <>
                          <button className="office-qs-pill" disabled={busy || readOnly} onClick={addProject}><FolderOpen/>关联本地项目</button>
                          <button className="office-qs-pill" disabled={busy || readOnly} onClick={() => setAdding("create")}><FolderPlus/>新建本地项目</button>
                        </>}
                        <button className="office-qs-pill" disabled={readOnly} onClick={() => setEnvSetupOpen(true)}>环境</button>
                      </div>
                      <p className="office-guide">{officeProject?.directoryUnavailable ? "项目目录不可用，请检查原路径或重新关联项目。" : officeProject
                        ? "点击同事查看进展或向 TA 派活。切换项目可查看不同团队。"
                        : projects.length ? "选择一个项目进入团队办公室，或点击同事查看可派活的项目。"
                        : readOnly ? "切换到混合模式后可以关联本地项目和派活。"
                        : "这里展示全部在岗同事。关联或新建项目后，就可以组队和派活。"}</p>
                      {!bots.length && <p role="status">{rosterError || (readOnly ? "暂无同事快照，请在混合模式中初始化团队。" : "正在加载同事…")}</p>}
                      {!!bots.length && !(officeProject ? projectBots : enabled).length &&
                        <p className="warning">暂无在岗同事，请在卡片视图启用同事或编辑项目团队。</p>}
                      <OfficeView key={officeProject?.id || "all"} bots={officeProject ? members : bots} tasks={tasks}
                        projectId={officeProject?.id} selectedBotId={selectedOfficeBotId} onSelectBot={handleSelectOfficeBot}/>
                    </>}
                    {view === "team" && rosterError && !bots.length && <p role="alert">{rosterError}</p>}
                    {view === "team" && (
                      <Team
                        {...subCommon}
                        onOffice={openOffice}
                        onOpenEnvSetup={() => setEnvSetupOpen(true)}
                      />
                    )}
                    {view === "memory" && <Memory {...subCommon} initialProject={memoryProject} />}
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
                  去待我决策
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
                  const { task: busyTask, label } = resolveBotOfficeStatus(m, tasks);
                  return (
                    <MemberAvatarItem
                      key={m.id}
                      bot={m}
                      busyTask={busyTask}
                      showDot
                      showHint={`在主聊天中 @${m.name}（${label}）`}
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
                    const sq = projects.find(p => p.id === t.projectId);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.name, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        tooltip={`${title(t)} · ${sq?.name || "未归属历史任务"} · ${taskShortStatus(t)}`}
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
                        bots.find(b => b.id === task.contract?.leadBotId)?.name ||
                        projects.find(p => p.id === task.projectId)?.name ||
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
                    <span className="d-cfg-label">所属项目</span>
                    <span className="d-cfg-val">
                      {projects.find(p => p.id === task.projectId)?.name || "未归属历史任务"}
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
            <section className="d-rsec" aria-label="同项目其他任务">
              <div className="d-rsec-head">
                <span>同项目进行中</span>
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
              <span>{taskGroup === "待我决策" ? "处理提示" : "此刻动态"}</span>
            </div>
            <p className="d-workspace-pulse">{taskGroup === "待我决策" ? "请逐项查看交付结果或回复同事的请示。" : workspacePulse}</p>
            {taskGroup !== "待我决策" && approvalCount > 0 && (
              <button
                type="button"
                className="d-rsec-cta"
                onClick={openApprovals}
              >
                去待我决策
                <ChevronRight size={13} />
              </button>
            )}
          </section>
        ) : view === "team" ? (
          <>
            <section className="d-rsec" aria-label="在岗概览">
              <div className="office-overview-kv">
                <span title={staff.hint}>{staff.label}</span>
                <span>{workspacePulse}</span>
                <span>
                  今日进展 <strong>{todayDoneCount}</strong> 项已完成
                </span>
              </div>
              {approvalCount > 0 && (
                <button
                  type="button"
                  className="d-rsec-cta"
                  onClick={openApprovals}
                >
                  去待我决策
                  <ChevronRight size={13} />
                </button>
              )}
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
                    const sq = projects.find(p => p.id === t.projectId);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.name, taskShortStatus(t)]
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
        ) : office && !officeProject ? (
          <OfficeRosterPanel data={data} selected={selectedOfficeBotId} clear={() => setSelectedOfficeBotId("")}
            enter={p => { selectProject(p, true); setSelectedOfficeBotId(selectedOfficeBotId); }}
            add={addProject} />
        ) : project ? (
          <ProjectPanel data={data} project={project} edit={() => setEditing(project.id)} run={run}
            selected={selectedOfficeBotId} select={handleSelectOfficeBot} assign={assignBotTask} visit={visitTask}
            history={() => {setTaskFilter(project.id);setTaskGroup("全部");navigate("tasks");}}
            memory={() => {setMemoryProject(project.id);navigate("memory");}} />
        ) : <p className="d-rsec-empty">请从左侧添加项目</p>}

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
                    const sq = projects.find(p => p.id === t.projectId);
                    return (
                      <ActivityRow
                        key={t.taskId}
                        icon={taskFeedIcon(t)}
                        title={title(t)}
                        subtitle={[sq?.name, taskShortStatus(t)]
                          .filter(Boolean)
                          .join(" · ")}
                        meta={time(t.updatedAt)}
                        metaTitle={fullTime(t.updatedAt)}
                        active={task?.taskId === t.taskId}
                        tooltip={`${title(t)} · ${sq?.name || "未归属历史任务"} · ${taskShortStatus(t)}`}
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
                    taskCenter();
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
                placeholder="搜索项目、任务历史、讨论话题或快捷入口…"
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
                (["项目", "任务与历史", "讨论话题", "快捷入口"] as const).map(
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
                            title={item.path}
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

      {adding && <ProjectForm create={adding === "create"} hint={adding === "create" ? "" : adding}
        run={run} busy={busy} submit={importPath} close={() => setAdding("")}/>}
      {copyPath && <Modal title="复制项目路径" close={() => setCopyPath("")}>
        <p>无法自动复制，请手动复制项目路径。</p>
        <input className="w-full" readOnly autoFocus value={copyPath} onFocus={e => e.target.select()}/>
      </Modal>}
      {importing && <Modal title="导入历史目录" close={() => setImporting(false)}>
        <div className="p-legacy">
          {legacy.map(dir => <button key={dir} disabled={busy} title={dir}
            onClick={() => void run(() => importPath(dir))}>{dir}</button>)}
          <div className="actions">
            <button disabled={busy} onClick={() => { finishMigration(); setLegacy([]); setImporting(false); }}>跳过导入</button>
            {legacy.length > 1 && <button className="primary" disabled={busy} onClick={() => void run(async () => {
              const failed: string[] = [];
              for (const dir of legacy) {
                try { await importPath(dir); } catch { failed.push(dir); }
              }
              if (failed.length) throw Error("无法导入目录 " + failed.join("、"));
            })}>全部导入</button>}
          </div>
        </div>
      </Modal>}
      {editedProject && <ProjectEditor data={data} project={editedProject} busy={busy} run={run}
        close={() => setEditing("")} removed={() => projectRemoved(editedProject.id)} />}
      {envSetupOpen && (
        <EnvSetupModal
          data={data}
          busy={busy}
          readOnly={readOnly}
          run={run}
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
