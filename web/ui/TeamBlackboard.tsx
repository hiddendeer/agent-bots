import { useMemo, useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Monitor,
  PanelLeftClose,
  Plus,
  Search,
  ShieldCheck,
  Store,
  Users,
  Zap,
} from "lucide-react";
import {
  api,
  fullTime,
  modes,
  time,
  title,
  urlId,
  type Bot,
  type Data,
  type Draft,
  type Run,
  type Task,
} from "./data";
import {
  BOARD_COLUMNS,
  CONTRACT_STEPS,
  classifyBoardColumn,
  deriveBotPassRate,
  deriveContractStage,
  deriveDeliveryCriteria,
  deriveDispatchReason,
  deriveMatchCandidates,
  deriveSquadAdminStatus,
  getCreditTierPlain,
  getTaskOwnerBot,
  humanizeDispatchText,
  type SquadSummary,
} from "./blackboard";
import { BotAvatar } from "./MiraDrawer";
import { MiraChat } from "./MiraChat";
import {
  getBotDisplayTitle,
  getBotPersonaGuide,
  getUnifiedBotStatus,
  plainSummaryText,
} from "./personas";
import { isArbitrationTask, type Squad } from "./squads";
import { ArbitrationActions } from "./Tasks";

export type SquadTabId = "board" | "chat" | "members" | "ledger";

const SQUAD_ROLE_DESC: Record<string, string> = {
  "squad-prd-rd-qa": "PRD 评审到 QA 用例",
  "squad-dev-verify": "编码实现与独立验收",
  "squad-code-audit": "合并前只读审查与把关",
  "squad-specialists": "专项讨论与协作支持",
};

function getSquadSubline(summary: SquadSummary): string {
  const roleDesc = SQUAD_ROLE_DESC[summary.squad.id] || `${modes[summary.squad.defaultMode]}协作`;
  if (summary.projectName) {
    return `${summary.projectName} · ${roleDesc}`;
  }
  return roleDesc;
}

function getSquadBadge(summary: SquadSummary): { text: string; tone: "warn" | "active" } | null {
  if (summary.decisionCount > 0) {
    return { text: `${summary.decisionCount} 待拍板`, tone: "warn" };
  }
  const working = summary.activeCount + summary.pendingCount;
  if (working > 0) {
    return { text: `${working} 件在干`, tone: "active" };
  }
  return null;
}

export function TeamListPane({
  summaries,
  selectedSquadId,
  teamSub,
  teamSearch,
  onTeamSearch,
  onSelectSquad,
  onSelectSub,
  onCollapse,
  onOpenBotDrawer,
  onAddBot,
  onClickDecisions,
  data,
  reviews,
  proposalCount,
  decisionCount,
  runningBotCount,
  botsWithStatus,
  offline,
  readOnly,
  drawerBotId,
}: {
  summaries: SquadSummary[];
  selectedSquadId: string;
  teamSub: "squads" | "now" | "market" | "office";
  teamSearch: string;
  onTeamSearch: (v: string) => void;
  onSelectSquad: (id: string) => void;
  onSelectSub: (sub: "squads" | "now" | "market" | "office") => void;
  onCollapse: () => void;
  onOpenBotDrawer: (botId: string) => void;
  onAddBot: () => void;
  onClickDecisions: () => void;
  data: Data;
  reviews: Task[];
  proposalCount: number;
  decisionCount: number;
  runningBotCount: number;
  botsWithStatus: { bot: Bot; status: ReturnType<typeof getUnifiedBotStatus> }[];
  offline: boolean;
  readOnly: boolean;
  drawerBotId?: string;
}) {
  const [moreOpen, setMoreOpen] = useState(teamSub !== "squads");
  const [rosterOpen, setRosterOpen] = useState(false);

  const q = teamSearch.trim().toLowerCase();
  const visibleSquads = summaries.filter((s) => {
    if (!q) return true;
    const membersText = s.squad.members
      .map((m) => `${m.name} ${getBotDisplayTitle(m).displayName}`)
      .join(" ");
    return `${s.squad.name} ${s.projectName} ${membersText}`.toLowerCase().includes(q);
  });

  const visibleRoster = botsWithStatus.filter(({ bot }) => {
    if (!q) return true;
    return `${bot.name} ${getBotDisplayTitle(bot).displayName} ${bot.description}`
      .toLowerCase()
      .includes(q);
  });

  const totalPendingDecisions = reviews.length + proposalCount;
  const firstReview = reviews[0];
  const decisionSummary = firstReview
    ? `${title(firstReview)}${firstReview.updatedAt ? ` · ${time(firstReview.updatedAt)}更新` : ""}`
    : proposalCount > 0
      ? `对话中有 ${proposalCount} 项待确认提议，等你拍板。`
      : "所有任务与提议都已处理完毕，可以发布新任务到黑板。";

  const extraItems: { id: "now" | "market" | "office"; title: string; sub: string; icon: typeof Zap; badge?: number }[] = [
    {
      id: "now",
      title: "现在 · 谁在做什么",
      sub: decisionCount > 0 ? `${decisionCount} 人等你拍板` : runningBotCount > 0 ? `${runningBotCount} 人执行中` : "全员状态总览",
      icon: Zap,
      badge: decisionCount || undefined,
    },
    {
      id: "market",
      title: "同事市场",
      sub: "按想做的事找人",
      icon: Store,
    },
    {
      id: "office",
      title: "办公室视图",
      sub: "工位实时看板",
      icon: Monitor,
    },
  ];

  const activeBotCount = botsWithStatus.filter((x) => x.bot.enabled).length;

  return (
    <>
      <div className="m-list-hd">
        <div className="m-list-hd-col">
          <h2>我的团队</h2>
          <span className="m-space-badge">
            <i className={"m-space-dot" + (offline ? " warn" : "")} />
            本机{offline ? " · 离线" : ""}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button
            type="button"
            className="m-btn ghost sm"
            title="添加 AI 同事到团队"
            disabled={readOnly}
            onClick={onAddBot}
          >
            <Plus size={13} />
            同事
          </button>
          <button
            type="button"
            className="m-icon-btn"
            title="收起列表"
            aria-label="收起列表"
            onClick={onCollapse}
          >
            <PanelLeftClose />
          </button>
        </div>
      </div>

      <p className="tb-list-cap">团队是长期资产，项目挂在小队上</p>

      <div className="m-search-wrap">
        <Search />
        <input
          type="search"
          placeholder="搜索小队、项目或成员"
          value={teamSearch}
          onChange={(e) => onTeamSearch(e.target.value)}
        />
      </div>

      <div className="m-rows tb-list-scroll">
        {visibleSquads.map((summary) => {
          const isOn = teamSub === "squads" && selectedSquadId === summary.squad.id;
          const badge = getSquadBadge(summary);
          return (
            <button
              key={summary.squad.id}
              type="button"
              className={"tb-squad-item" + (isOn ? " on" : "")}
              onClick={() => onSelectSquad(summary.squad.id)}
            >
              <div className="tb-squad-t">
                <span className="tb-squad-name">{summary.squad.name}</span>
                {badge && (
                  <span className={"tb-squad-cnt" + (badge.tone === "warn" ? " warn" : "")}>
                    {badge.text}
                  </span>
                )}
              </div>
              <div className="tb-squad-s">{getSquadSubline(summary)}</div>
              <div className="tb-squad-meta">
                <div className="tb-avatar-stack">
                  {summary.squad.members.slice(0, 5).map((m) => {
                    const st = getUnifiedBotStatus(m, data.tasks);
                    return (
                      <span
                        key={m.id}
                        className="tb-stack-av"
                        title={`${getBotDisplayTitle(m).displayName} · ${st.label}`}
                      >
                        <BotAvatar bot={m} size="xs" dotColor={st.dotColor} onMain />
                      </span>
                    );
                  })}
                  <span
                    className="tb-stack-av tb-admin-av"
                    title="黑板管理员 · 派活 · 监管 · 不干预执行"
                  >
                    <span className="m-av xs tb-admin-chip" aria-hidden="true">
                      <ShieldCheck size={13} />
                      <i
                        className="m-av-dot"
                        style={{ background: deriveSquadAdminStatus(summary).dotColor }}
                      />
                    </span>
                  </span>
                </div>
                <span className="tb-squad-count">{summary.deliveredCount} 已交付</span>
              </div>
            </button>
          );
        })}

        {!visibleSquads.length && (
          <div className="tb-list-empty">
            <p>没有匹配的小队</p>
            {teamSearch ? (
              <button
                type="button"
                className="m-btn ghost sm"
                onClick={() => onTeamSearch("")}
              >
                清除搜索
              </button>
            ) : (
              <button
                type="button"
                className="m-btn sm"
                disabled={readOnly}
                onClick={onAddBot}
              >
                添加第一位 AI 同事
              </button>
            )}
          </div>
        )}

        <div className="m-row-group-hd">
          <button
            type="button"
            className="m-row-group-toggle"
            onClick={() => setMoreOpen((v) => !v)}
          >
            {moreOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>更多视图</span>
          </button>
        </div>

        {(moreOpen || teamSub !== "squads") &&
          extraItems.map((it) => {
            const Icon = it.icon;
            return (
              <button
                key={it.id}
                type="button"
                className={"m-row" + (teamSub === it.id ? " on" : "")}
                onClick={() => onSelectSub(it.id)}
              >
                <span className="m-row-icon">
                  <Icon />
                </span>
                <div className="m-row-body">
                  <div className="m-row-t">{it.title}</div>
                  <div className="m-row-s single">{it.sub}</div>
                </div>
                {it.badge ? <span className="m-row-count warn">{it.badge}</span> : null}
              </button>
            );
          })}

        <div className="m-row-group-hd">
          <button
            type="button"
            className="m-row-group-toggle"
            onClick={() => setRosterOpen((v) => !v)}
          >
            {rosterOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>AI 同事 {activeBotCount}</span>
          </button>
          <button
            type="button"
            className="m-icon-btn"
            title="添加 AI 同事"
            aria-label="添加 AI 同事"
            disabled={readOnly}
            onClick={onAddBot}
          >
            <Plus size={14} />
          </button>
        </div>

        {(rosterOpen || !!q) &&
          visibleRoster.map(({ bot, status }) => {
            const disp = getBotDisplayTitle(bot);
            return (
              <button
                key={bot.id}
                type="button"
                className={"m-row" + (drawerBotId === bot.id ? " on" : "")}
                onClick={() => onOpenBotDrawer(bot.id)}
              >
                <BotAvatar bot={bot} dotColor={status.dotColor} />
                <div className="m-row-body">
                  <div className="m-row-t">{disp.displayName}</div>
                  <div className="m-row-s single">
                    {status.tone === "idle" ? getBotPersonaGuide(bot).tagline : status.sentence}
                  </div>
                </div>
              </button>
            );
          })}
      </div>

      {/* 常驻「待我决策」提示卡 */}
      <button
        type="button"
        className={"tb-decide-card" + (totalPendingDecisions > 0 ? " has-items" : "")}
        onClick={onClickDecisions}
      >
        <div className="tb-decide-hd">
          <Users size={13} aria-hidden="true" style={{ display: "none" }} />
          <b>待我决策 · {totalPendingDecisions}</b>
          <span>{totalPendingDecisions > 0 ? "立即处理 ›" : "查看 ›"}</span>
        </div>
        <p>{decisionSummary}</p>
      </button>
    </>
  );
}

export function SquadBlackboardMain({
  summary,
  tab,
  onTabChange,
  data,
  run,
  busy,
  readOnly,
  offline,
  selectedTaskId,
  expandBtn,
  onPickContract,
  onOpenBotDrawer,
  onOpenOffice,
  onPublishTask,
  onOpenTaskModal,
  onOpenMemoryAdd,
  onOpenConfigEngine,
  create,
  selectedTopicId,
  onSelectTopic,
}: {
  summary: SquadSummary;
  tab: SquadTabId;
  onTabChange: (tab: SquadTabId) => void;
  data: Data;
  run: Run;
  busy: boolean;
  readOnly: boolean;
  offline: boolean;
  selectedTaskId: string;
  expandBtn: React.ReactNode;
  onPickContract: (taskId: string) => void;
  onOpenBotDrawer: (botId: string) => void;
  onOpenOffice: () => void;
  onPublishTask: () => void;
  onOpenTaskModal: (taskId: string) => void;
  onOpenMemoryAdd: () => void;
  onOpenConfigEngine: () => void;
  create: (d: Draft) => void;
  selectedTopicId: string;
  onSelectTopic: (id: string) => void;
}) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [ledgerScope, setLedgerScope] = useState<"squad" | "all">("squad");
  const [adminTipOpen, setAdminTipOpen] = useState(false);

  const { squad } = summary;
  const adminStatus = deriveSquadAdminStatus(summary);

  const statsLineParts = [
    summary.projectName ? `关联项目：${summary.projectName}` : "",
    "黑板管理员在岗",
    `本周交付 ${summary.weekDeliveredCount} 件`,
    summary.passRate !== null ? `历史一次通过率 ${summary.passRate}%` : "尚无验收样本",
  ].filter(Boolean);

  const buckets = useMemo(() => {
    const map: Record<"pending" | "active" | "decision" | "delivered" | "archived", Task[]> = {
      pending: [],
      active: [],
      decision: [],
      delivered: [],
      archived: [],
    };
    const sorted = [...summary.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const t of sorted) {
      map[classifyBoardColumn(t)].push(t);
    }
    return map;
  }, [summary.tasks]);

  const squadTopicId = useMemo(() => {
    if (selectedTopicId && data.topics.some((tp) => tp.id === selectedTopicId)) {
      return selectedTopicId;
    }
    const memberIds = new Set(squad.members.map((m) => m.id));
    const matched = [...data.topics]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .find((tp) => tp.messages.some((m) => m.authorId && memberIds.has(m.authorId)));
    return matched?.id || data.topics[0]?.id || "";
  }, [selectedTopicId, data.topics, squad.members]);

  const squadTaskIds = useMemo(() => new Set(summary.tasks.map((t) => t.taskId)), [summary.tasks]);
  const squadBotIds = useMemo(() => new Set(squad.members.map((m) => m.id)), [squad.members]);

  const ledgerMemories = useMemo(() => {
    const all = data.memories?.memories || [];
    if (ledgerScope === "all") return all;
    return all.filter((m) => {
      if (m.botId && squadBotIds.has(m.botId)) return true;
      if (m.sourceRef && squadTaskIds.has(m.sourceRef)) return true;
      if (m.scope === "team") return true;
      return false;
    });
  }, [data.memories?.memories, ledgerScope, squadBotIds, squadTaskIds]);

  const settlements = useMemo(() => {
    const list: {
      ts: string;
      taskId: string;
      taskTitle: string;
      contractId: string;
      botName: string;
      delta: number;
      reason: string;
    }[] = [];
    for (const t of summary.tasks) {
      if (!t.contract?.settlements?.length) continue;
      for (const s of t.contract.settlements) {
        const bot = data.bots.find((b) => b.id === s.botId);
        list.push({
          ts: s.ts,
          taskId: t.taskId,
          taskTitle: title(t),
          contractId: t.contract.contractId,
          botName: bot ? getBotDisplayTitle(bot).displayName : s.botName,
          delta: s.delta,
          reason: humanizeDispatchText(s.reason),
        });
      }
    }
    return list.sort((a, b) => b.ts.localeCompare(a.ts));
  }, [summary.tasks, data.bots]);

  const tabs: { id: SquadTabId; label: string; badge?: number }[] = [
    { id: "board", label: "任务黑板", badge: summary.tasks.length || undefined },
    { id: "chat", label: "小队对话" },
    { id: "members", label: "成员与成长", badge: squad.members.length },
    { id: "ledger", label: "经验账本", badge: ledgerMemories.length || undefined },
  ];

  return (
    <>
      <header className="m-mhd tb-mhd">
        {expandBtn}
        <div className="m-mhd-title">
          <h3>{squad.name}</h3>
          <div className="m-sub">{statsLineParts.join(" · ")}</div>
        </div>
        <div className="m-mhd-right">
          <button
            type="button"
            className="m-btn ghost sm"
            onClick={onOpenOffice}
          >
            办公室视图
          </button>
          <button
            type="button"
            className="m-btn sm"
            disabled={readOnly}
            onClick={onPublishTask}
          >
            发布任务到黑板
          </button>
        </div>
      </header>

      {/* 顶部成员条：小队成员 + 黑板管理员并列 */}
      <div className="tb-members-bar" role="region" aria-label="小队成员与状态">
        {squad.members.map((m) => {
          const st = getUnifiedBotStatus(m, data.tasks);
          const disp = getBotDisplayTitle(m);
          const guide = getBotPersonaGuide(m);
          return (
            <button
              key={m.id}
              type="button"
              className="tb-member-pill"
              onClick={() => onOpenBotDrawer(m.id)}
              title={`${disp.displayName} · 信用 ${m.creditScore}（${getCreditTierPlain(m.creditScore)}）`}
            >
              <BotAvatar bot={m} size="sm" dotColor={st.dotColor} onMain />
              <div className="tb-member-info">
                <div className="tb-member-name">{disp.firstName}</div>
                <div className="tb-member-role">
                  {guide.shortRole} · {getCreditTierPlain(m.creditScore)}
                </div>
              </div>
              <span className={"tb-member-st tone-" + st.tone}>{st.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          className="tb-member-pill is-admin"
          onClick={() => setAdminTipOpen((v) => !v)}
          title="查看黑板管理员职责说明"
        >
          <span className="m-av sm tb-admin-chip" aria-hidden="true">
            <ShieldCheck size={16} />
            <i className="m-av-dot" style={{ background: adminStatus.dotColor }} />
          </span>
          <div className="tb-member-info">
            <div className="tb-member-name">黑板管理员</div>
            <div className="tb-member-role">派活 · 监管 · 不干预执行</div>
          </div>
          <span className="tb-member-st" style={{ color: adminStatus.dotColor }}>
            {adminStatus.label}
          </span>
        </button>
      </div>

      {adminTipOpen && (
        <div className="tb-admin-note">
          <span>
            <strong>黑板管理员只负责三件事：</strong>按能力/空闲/信用/预算推荐派活、盯着风险与验收节点、把需要拍板的事项挂到「待我决策」。它不干预执行过程，也不搞硬门禁——你可以随时点名覆盖推荐结果。
          </span>
          <button
            type="button"
            className="m-btn ghost sm"
            onClick={() => setAdminTipOpen(false)}
          >
            知道了
          </button>
        </div>
      )}

      {/* 页签栏 */}
      <div className="tb-tabs" role="tablist" aria-label="小队视图">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={"tb-tab" + (tab === item.id ? " on" : "")}
            onClick={() => onTabChange(item.id)}
          >
            <span>{item.label}</span>
            {item.badge !== undefined && <small>{item.badge}</small>}
          </button>
        ))}
      </div>

      {tab === "board" && (
        <div className="tb-board-scroll">
          <div className="tb-board" role="region" aria-label="任务黑板四列">
            {BOARD_COLUMNS.map((col) => {
              const list = buckets[col.id];
              return (
                <section key={col.id} className="tb-col" aria-label={col.label}>
                  <header className="tb-col-hd">
                    <i className="tb-col-dot" style={{ background: col.dotColor }} />
                    <span>{col.label}</span>
                    <small>{list.length}</small>
                  </header>

                  <div className="tb-col-cards">
                    {list.map((t) => {
                      const owner = getTaskOwnerBot(t, data.bots);
                      const stage = deriveContractStage(t);
                      const isSel = selectedTaskId === t.taskId;
                      return (
                        <button
                          key={t.taskId}
                          type="button"
                          className={"tb-card" + (isSel ? " on" : "")}
                          onClick={() => onPickContract(t.taskId)}
                        >
                          <div className="tb-card-title">{title(t)}</div>
                          <div className="tb-card-meta">
                            {owner ? (
                              <>
                                <BotAvatar bot={owner} size="xs" onMain />
                                <span className="truncate">
                                  {getBotDisplayTitle(owner).firstName} 负责
                                </span>
                              </>
                            ) : (
                              <span>尚未授标</span>
                            )}
                            <span className="tb-card-time" title={fullTime(t.updatedAt)}>
                              {time(t.updatedAt)}
                            </span>
                          </div>
                          <span className={"tb-stage tone-" + stage.tone}>
                            {stage.label}
                          </span>
                          {stage.barPct > 0 && stage.barPct < 100 && (
                            <div className="tb-bar" aria-hidden="true">
                              <i
                                style={{ width: `${stage.barPct}%` }}
                                className={"tone-" + stage.tone}
                              />
                            </div>
                          )}
                          {stage.barPct === 100 && (
                            <div className="tb-bar" aria-hidden="true">
                              <i style={{ width: "100%" }} className="tone-done" />
                            </div>
                          )}
                        </button>
                      );
                    })}

                    {col.id === "pending" ? (
                      <button
                        type="button"
                        className="tb-newtask"
                        disabled={readOnly}
                        onClick={onPublishTask}
                      >
                        <strong>+ 发布{summary.tasks.length ? "" : "第一个"}任务到黑板</strong>
                        <span>管理员按能力匹配，也可直接点名</span>
                      </button>
                    ) : (
                      !list.length && (
                        <div className="tb-col-empty">{col.emptyHint}</div>
                      )
                    )}
                  </div>
                </section>
              );
            })}
          </div>

          {buckets.archived.length > 0 && (
            <div className="tb-archived">
              <button
                type="button"
                className="tb-archived-toggle"
                onClick={() => setArchivedOpen((v) => !v)}
              >
                {archivedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>已中止 / 失败的任务（{buckets.archived.length}）</span>
              </button>
              {archivedOpen && (
                <div className="tb-archived-list">
                  {buckets.archived.map((t) => {
                    const owner = getTaskOwnerBot(t, data.bots);
                    const stage = deriveContractStage(t);
                    return (
                      <button
                        key={t.taskId}
                        type="button"
                        className={"tb-archived-row" + (selectedTaskId === t.taskId ? " on" : "")}
                        onClick={() => onPickContract(t.taskId)}
                      >
                        <span className="truncate">{title(t)}</span>
                        <span className={"tb-stage tone-" + stage.tone}>{stage.label}</span>
                        <small>{owner ? getBotDisplayTitle(owner).firstName : "未指派"}</small>
                        <small title={fullTime(t.updatedAt)}>{time(t.updatedAt)}</small>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "chat" && (
        <div className="tb-chat-wrap">
          {squadTopicId ? (
            <MiraChat
              data={data}
              mode="topic"
              topicId={squadTopicId}
              onSelectTopic={onSelectTopic}
              onClearPrefill={() => {}}
              openTask={onOpenTaskModal}
              run={run}
              create={create}
              busy={busy}
              readOnly={readOnly}
              offline={offline}
              listCollapsed={false}
              onExpandList={() => {}}
              onOpenBotDrawer={(b) => onOpenBotDrawer(b.id)}
            />
          ) : (
            <div className="m-empty-box" style={{ margin: "40px auto" }}>
              <h4>还没有小队对话</h4>
              <p>先发起一个话题，小队成员会在黑板旁协作沟通。</p>
              <button type="button" className="m-btn" onClick={onPublishTask}>
                发布第一个任务到黑板
              </button>
            </div>
          )}
        </div>
      )}

      {tab === "members" && (
        <div className="m-main-scroll">
          <div className="tb-sec-hd">
            <div>
              <h4>成员与成长</h4>
              <p>信用分与一次通过率来自真实任务验收结算；点击成员查看完整简介与派活入口。</p>
            </div>
            <button type="button" className="m-btn ghost sm" disabled={readOnly} onClick={onOpenConfigEngine}>
              配置引擎
            </button>
          </div>
          <div className="m-cards cols-2">
            {squad.members.map((m) => {
              const st = getUnifiedBotStatus(m, data.tasks);
              const disp = getBotDisplayTitle(m);
              const guide = getBotPersonaGuide(m);
              const pr = deriveBotPassRate(m);
              const tier = getCreditTierPlain(m.creditScore);
              const recentLedger = (m.creditLedger || []).slice(0, 3);
              return (
                <article
                  key={m.id}
                  className="m-card clickable tb-member-card"
                  onClick={() => onOpenBotDrawer(m.id)}
                >
                  <div className="m-card-hd">
                    <BotAvatar bot={m} dotColor={st.dotColor} onMain />
                    <div className="m-card-hd-info">
                      <h4>{disp.displayName}</h4>
                      <div className="m-card-sub">
                        {guide.shortRole} · {st.label}
                      </div>
                    </div>
                    <div className="tb-credit-badge">
                      <b>{m.creditScore}</b>
                      <span>信用 · {tier}</span>
                    </div>
                  </div>
                  <div className="tb-kpi-row">
                    <span>已完成 <strong>{m.stats?.completed || 0}</strong></span>
                    <span>通过 <strong>{pr.approved}</strong></span>
                    <span>打回 <strong>{pr.rejected}</strong></span>
                    <span>
                      一次通过率{" "}
                      <strong>{pr.rate !== null ? `${pr.rate}%` : "暂无样本"}</strong>
                    </span>
                  </div>
                  {!!m.tags?.length && (
                    <div className="tb-tag-row">
                      {m.tags.slice(0, 5).map((tag) => (
                        <span key={tag} className="m-card-tag">{tag}</span>
                      ))}
                    </div>
                  )}
                  {m.antiScope && (
                    <p className="tb-anti">不接：{humanizeDispatchText(m.antiScope)}</p>
                  )}
                  {recentLedger.length > 0 && (
                    <div className="tb-mini-ledger">
                      <div className="tb-mini-ledger-hd">近期信用变动</div>
                      {recentLedger.map((entry) => (
                        <div key={entry.id} className="tb-mini-ledger-row">
                          <span className="truncate">{entry.taskTitle || humanizeDispatchText(entry.reason)}</span>
                          <b className={entry.delta >= 0 ? "pos" : "neg"}>
                            {entry.delta >= 0 ? "+" : ""}
                            {entry.delta}
                          </b>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}

      {tab === "ledger" && (
        <div className="m-main-scroll">
          <div className="tb-sec-hd">
            <div>
              <h4>经验账本</h4>
              <p>汇总验收沉淀的长期经验与合同信用结算流水；复用到现有资料库记忆，不另建账本。</p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div className="m-seg" role="tablist" aria-label="经验范围">
                <button
                  type="button"
                  role="tab"
                  aria-selected={ledgerScope === "squad"}
                  className={ledgerScope === "squad" ? "on" : ""}
                  onClick={() => setLedgerScope("squad")}
                >
                  本小队
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ledgerScope === "all"}
                  className={ledgerScope === "all" ? "on" : ""}
                  onClick={() => setLedgerScope("all")}
                >
                  全部经验
                </button>
              </div>
              <button
                type="button"
                className="m-btn sm"
                disabled={readOnly}
                onClick={onOpenMemoryAdd}
              >
                <Plus size={13} />
                沉淀经验
              </button>
            </div>
          </div>

          {settlements.length > 0 && (
            <section className="tb-ledger-sec">
              <h5>合同结算记录（{settlements.length}）</h5>
              <div className="tb-ledger-list">
                {settlements.slice(0, 12).map((s, idx) => (
                  <button
                    key={`${s.taskId}-${idx}`}
                    type="button"
                    className="tb-ledger-item"
                    onClick={() => onPickContract(s.taskId)}
                  >
                    <div className="tb-ledger-main">
                      <strong>{s.taskTitle}</strong>
                      <span>{s.contractId} · {s.botName} · {s.reason}</span>
                    </div>
                    <div className="tb-ledger-right">
                      <b className={s.delta >= 0 ? "pos" : "neg"}>
                        {s.delta >= 0 ? "+" : ""}
                        {s.delta}
                      </b>
                      <small title={fullTime(s.ts)}>{time(s.ts)}</small>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="tb-ledger-sec">
            <h5>沉淀经验与共识（{ledgerMemories.length}）</h5>
            {ledgerMemories.length > 0 ? (
              <div className="tb-ledger-list">
                {ledgerMemories.slice(0, 40).map((m) => (
                  <div key={m.id} className="tb-ledger-item static">
                    <div className="tb-ledger-main">
                      <strong>{plainSummaryText(m.content, 160)}</strong>
                      <span>
                        {[
                          m.scope === "team" ? "团队共识" : m.scope === "project" ? "项目经验" : "成员经验",
                          m.sourceLabel,
                          m.tags?.length ? m.tags.slice(0, 3).join(" · ") : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <small title={fullTime(m.createdAt)}>{time(m.createdAt)}</small>
                  </div>
                ))}
              </div>
            ) : (
              <div className="m-empty-box">
                <h4>本小队还没有沉淀经验</h4>
                <p>任务验收通过或打回后会自动提取经验，也可以先手动记下团队共识。</p>
                <div className="tb-empty-actions">
                  <button
                    type="button"
                    className="m-btn"
                    disabled={readOnly}
                    onClick={onOpenMemoryAdd}
                  >
                    记录第一条经验
                  </button>
                  <button
                    type="button"
                    className="m-btn ghost"
                    onClick={() => setLedgerScope("all")}
                  >
                    查看全部团队经验
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}

export function ContractDrawerBody({
  task,
  squad,
  data,
  run,
  busy,
  readOnly,
  onClose,
  onOpenTaskModal,
  onCreateTask,
}: {
  task: Task;
  squad?: Squad;
  data: Data;
  run: Run;
  busy: boolean;
  readOnly: boolean;
  onClose: () => void;
  onOpenTaskModal: (taskId: string) => void;
  onCreateTask?: (d: Draft) => void;
}) {
  const [rejectOpen, setRejectOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideBotId, setOverrideBotId] = useState("");

  const stage = deriveContractStage(task);
  const owner = getTaskOwnerBot(task, data.bots);
  const reason = deriveDispatchReason(task, data.bots);
  const squadBots = squad?.members || data.bots.filter((b) => b.enabled);
  const matchPanel = deriveMatchCandidates(task, squadBots, data.bots, data.tasks);
  const criteria = deriveDeliveryCriteria(task);
  const isArb = isArbitrationTask(task);
  const contractCode = task.contract?.contractId || task.taskId.replace(/^mcp-/, "").slice(0, 8).toUpperCase();
  const path = "tasks/" + urlId(task.taskId);

  const eligibleOverrideBots = data.bots.filter((b) => b.enabled);

  function act(action: string, body?: unknown, msg = "操作成功") {
    return run(async () => {
      await api(path + "/" + action, body, "POST");
      setRejectOpen(false);
      setFeedback("");
    }, msg);
  }

  function handleOverrideDispatch(botId: string) {
    if (!onCreateTask || !botId) return;
    const target = data.bots.find((b) => b.id === botId);
    onCreateTask({
      mode: task.mode,
      targetBotId: botId,
      title: title(task),
      requirement: task.effectiveRequirement || task.requirement || title(task),
      acceptanceCriteria: criteria.items.length ? criteria.items : undefined,
      projectId: task.projectId,
      cwd: task.workspaceDir,
    });
    setOverrideOpen(false);
    setOverrideBotId("");
    if (target) {
      // 保留抽屉打开以便用户对照
    }
  }

  return (
    <div className="tb-contract">
      <div className="m-drawer-top">
        <div className="tb-contract-k">黑板合同 · {contractCode}</div>
        <button type="button" className="m-btn ghost sm" onClick={onClose}>
          关闭
        </button>
      </div>

      <h3>{title(task)}</h3>
      <p className="m-drawer-status-line" title={fullTime(task.updatedAt)}>
        {owner ? `${getBotDisplayTitle(owner).displayName} 负责` : "等待授标"} · {stage.label}
      </p>

      {/* 五步合同进度 */}
      <section className="tb-c-sec">
        <h5>合同进度</h5>
        <div className="tb-flow" role="list" aria-label="合同进度">
          {CONTRACT_STEPS.map((step, i) => {
            const cls =
              i < stage.stepIndex
                ? "done"
                : i === stage.stepIndex
                  ? "now"
                  : "";
            return (
              <div key={step} className={"tb-step " + cls} role="listitem">
                <div className="tb-step-p">{i < stage.stepIndex ? "✓" : i + 1}</div>
                <div className="tb-step-l">{step}</div>
              </div>
            );
          })}
        </div>
        <p className="tb-c-note">{stage.progressText}</p>
      </section>

      {/* 为什么这样派 */}
      <section className="tb-c-sec">
        <div className="tb-c-sec-hd">
          <h5>为什么这样派</h5>
          <span className="tb-src-pill">{reason.sourceLabel}</span>
        </div>
        <div className="tb-why">{reason.text}</div>
      </section>

      {/* 成员匹配 */}
      <section className="tb-c-sec">
        <div className="tb-c-sec-hd">
          <h5>成员匹配（能力 · 空闲 · 信用 · 预算）</h5>
        </div>
        {matchPanel.budget && (
          <div className="tb-budget-line">
            沟通预算：最多 {matchPanel.budget.maxMembers} 人 · 最多 {matchPanel.budget.maxRounds} 轮
          </div>
        )}
        <div className="tb-bids">
          {matchPanel.rows.map((row) => (
            <div key={row.botId} className={"tb-bid" + (row.isWinner ? " win" : "")}>
              {row.bot ? (
                <BotAvatar bot={row.bot} size="sm" onMain />
              ) : (
                <span className="m-av sm" aria-hidden="true">
                  {row.name.slice(0, 1)}
                </span>
              )}
              <div className="tb-bid-body">
                <div className="tb-bid-n">
                  <span>{row.name}</span>
                  {row.isWinner && <span className="tb-win-tag">中标</span>}
                </div>
                <div className="tb-bid-r">{row.roleLine}</div>
                {row.tagsSummary && <div className="tb-bid-tags">{row.tagsSummary}</div>}
              </div>
              <div className="tb-bid-score">
                <b>{row.scoreText}</b>
                <span>{row.scoreLabel}</span>
              </div>
            </div>
          ))}
        </div>
        <p className="tb-c-note">{matchPanel.note}</p>

        {!isArb && onCreateTask && !readOnly && (
          <div className="tb-override">
            {!overrideOpen ? (
              <button
                type="button"
                className="m-link"
                onClick={() => {
                  setOverrideOpen(true);
                  setOverrideBotId(owner?.id || eligibleOverrideBots[0]?.id || "");
                }}
              >
                不想按推荐派？我来点名覆盖
              </button>
            ) : (
              <div className="tb-override-box">
                <label className="tb-override-label">点名成员（以新任务预填，由你确认发布）</label>
                <div className="tb-override-row">
                  <select
                    aria-label="选择点名成员"
                    value={overrideBotId}
                    onChange={(e) => setOverrideBotId(e.target.value)}
                  >
                    {eligibleOverrideBots.map((b) => (
                      <option key={b.id} value={b.id}>
                        {getBotDisplayTitle(b).displayName}（信用 {b.creditScore}）
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="m-btn sm"
                    disabled={!overrideBotId}
                    onClick={() => handleOverrideDispatch(overrideBotId)}
                  >
                    点名发布
                  </button>
                  <button
                    type="button"
                    className="m-btn ghost sm"
                    onClick={() => setOverrideOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 交付标准 */}
      <section className="tb-c-sec">
        <div className="tb-c-sec-hd">
          <h5>交付标准（验收按此打回）</h5>
          {criteria.source !== "none" && (
            <span className="tb-src-pill">
              {criteria.source === "contract" ? "合同约定" : "任务标准"}
            </span>
          )}
        </div>
        {criteria.items.length > 0 ? (
          <ul className="tb-std">
            {criteria.items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        ) : (
          <div className="tb-std-empty">
            <AlertCircle size={14} aria-hidden="true" />
            <span>发布时未填写交付标准。可打开完整详情核对需求，或点名重新发布时补充。</span>
          </div>
        )}
      </section>

      {/* 操作区：按状态精确对应后端支持的操作 */}
      <section className="tb-c-actions">
        {task.status === "IN_REVIEW" && isArb && (
          <ArbitrationActions
            task={task}
            data={data}
            run={run}
            blocked={busy || readOnly}
          />
        )}

        {task.status === "IN_REVIEW" && !isArb && (
          <>
            {rejectOpen && (
              <div className="tb-reject-box">
                <textarea
                  rows={2}
                  placeholder="对照交付标准说明要改的地方"
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                />
                <div className="tb-act-row">
                  <button
                    type="button"
                    className="m-btn"
                    disabled={busy || readOnly || !feedback.trim()}
                    onClick={() => void act("reject", { feedback: feedback.trim() }, "已打回重做")}
                  >
                    确认打回
                  </button>
                  <button
                    type="button"
                    className="m-btn ghost"
                    onClick={() => setRejectOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
            {!rejectOpen && (
              <div className="tb-act-row">
                <button
                  type="button"
                  className="m-btn"
                  disabled={busy || readOnly}
                  onClick={() => void act("approve", { note: "人工验收通过" }, "已通过验收")}
                >
                  通过验收
                </button>
                <button
                  type="button"
                  className="m-btn ghost"
                  disabled={busy || readOnly}
                  onClick={() => setRejectOpen(true)}
                >
                  打回重做
                </button>
              </div>
            )}
          </>
        )}

        {task.status === "QUEUED" && (
          <div className="tb-act-row">
            <button
              type="button"
              className="m-btn"
              onClick={() => onOpenTaskModal(task.taskId)}
            >
              查看完整详情
            </button>
            <button
              type="button"
              className="m-btn ghost"
              disabled={busy || readOnly}
              onClick={() => {
                if (confirm("确定终止此任务？")) void act("abort", undefined, "已终止任务");
              }}
            >
              终止任务
            </button>
          </div>
        )}

        {task.status === "RUNNING" && (
          <div className="tb-act-row">
            <button
              type="button"
              className="m-btn"
              onClick={() => onOpenTaskModal(task.taskId)}
            >
              查看执行过程
            </button>
            <button
              type="button"
              className="m-btn ghost"
              disabled={busy || readOnly}
              onClick={() => {
                if (confirm("确定终止此任务？")) void act("abort", undefined, "已终止任务");
              }}
            >
              终止任务
            </button>
          </div>
        )}

        {task.status === "PAUSED_INFRA" && (
          <div className="tb-act-row">
            <button
              type="button"
              className="m-btn"
              disabled={busy || readOnly}
              onClick={() => void act("rerun", undefined, "已重新运行")}
            >
              重新运行
            </button>
            <button
              type="button"
              className="m-btn ghost"
              disabled={busy || readOnly}
              onClick={() => {
                if (confirm("确定终止此任务？")) void act("abort", undefined, "已终止任务");
              }}
            >
              终止任务
            </button>
          </div>
        )}

        {task.status === "DONE" && (
          <div className="tb-act-row">
            <button
              type="button"
              className="m-btn"
              onClick={() => onOpenTaskModal(task.taskId)}
            >
              查看交付物
            </button>
            <button
              type="button"
              className="m-btn ghost"
              disabled={busy || readOnly}
              onClick={() => void act("rerun", undefined, "已发起再次运行")}
            >
              再次运行
            </button>
          </div>
        )}

        {(task.status === "FAILED" || task.status === "ABORTED") && (
          <div className="tb-act-row">
            <button
              type="button"
              className="m-btn"
              disabled={busy || readOnly}
              onClick={() => void act("rerun", undefined, "已重新运行")}
            >
              重新运行
            </button>
            <button
              type="button"
              className="m-btn ghost"
              onClick={() => onOpenTaskModal(task.taskId)}
            >
              查看完整详情
            </button>
          </div>
        )}

        {task.status !== "QUEUED" && task.status !== "DONE" && task.status !== "FAILED" && task.status !== "ABORTED" && (
          <button
            type="button"
            className="m-link tb-full-link"
            onClick={() => onOpenTaskModal(task.taskId)}
          >
            打开完整任务详情与执行日志
          </button>
        )}
      </section>
    </div>
  );
}
