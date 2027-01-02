import { lazy, Suspense, useEffect, useState } from "react";
import { api, fullTime, modes, time, title, urlId, type Bot, type Data, type Run, type Task } from "./data";
import { FaceAvatarImg } from "./kit";
import { resolveBotAvatarUrl, resolvePresetAvatarBySeed } from "./avatars";
import {
  botPermissionPlainText,
  getBotDisplayTitle,
  getBotPersonaGuide,
  getUnifiedBotStatus,
  type LibraryArtifactItem,
} from "./personas";
import { avatarToneIndex, engineLabel, humanizeIssue, isArbitrationTask } from "./squads";

const Markdown = lazy(() => import("./Markdown"));

export interface DrawerBundleMember {
  id: string;
  name: string;
  installedBot?: Bot;
  packageId?: string;
  avatarSrc?: string;
  whatIDo: string;
  willAskBeforeStart: string;
  samplePrompts: string[];
}

export type DrawerPayload =
  | { kind: "bot"; botId: string }
  | { kind: "artifact"; item: LibraryArtifactItem }
  | { kind: "task"; taskId: string }
  | { kind: "contract"; taskId: string; squadId?: string }
  | {
      kind: "bundle";
      title: string;
      starter: string;
      members: DrawerBundleMember[];
      uninstalledPackageIds: string[];
    }
  | null;

const AVATAR_GRADIENTS = [
  "linear-gradient(135deg,#a8c3e0,#6d94c4)",
  "linear-gradient(135deg,#93bda6,#55806a)",
  "linear-gradient(135deg,#dbb3c2,#b87d94)",
  "linear-gradient(135deg,#87a6cc,#4a6fa5)",
  "linear-gradient(135deg,#b3a6d6,#7d6cae)",
];

export function BotAvatar({
  bot,
  size = "md",
  dotColor,
  onMain = false,
}: {
  bot: Bot;
  size?: "xs" | "sm" | "md" | "lg";
  dotColor?: string;
  onMain?: boolean;
}) {
  const tone = avatarToneIndex(bot.name);
  const cls = [
    "m-av",
    size === "xs" ? "xs" : size === "sm" ? "sm" : size === "lg" ? "lg" : "",
    onMain ? "on-main" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <span
      className={cls}
      style={{ background: AVATAR_GRADIENTS[tone] }}
      aria-hidden="true"
    >
      <span className="m-av-img-wrap">
        <FaceAvatarImg
          src={resolveBotAvatarUrl(bot)}
          fallback={bot.name.trim().slice(0, 1) || "A"}
        />
      </span>
      {dotColor && <i className="m-av-dot" style={{ background: dotColor }} />}
    </span>
  );
}

export function MiraDrawer({
  payload,
  data,
  run,
  busy,
  readOnly,
  approvalCount,
  onClose,
  onDispatch,
  onGoDecisions,
  onAskBot,
  onEditBot,
  onOpenTaskModal,
  renderContract,
}: {
  payload: DrawerPayload;
  data: Data;
  run: Run;
  busy: boolean;
  readOnly: boolean;
  approvalCount: number;
  onClose: () => void;
  onDispatch: (bot: Bot) => void;
  onGoDecisions: () => void;
  onAskBot: (bot: Bot, prompt?: string) => void;
  onEditBot: (bot: Bot) => void;
  onOpenTaskModal: (taskId: string) => void;
  renderContract?: (task: Task, squadId?: string) => React.ReactNode;
}) {
  const isOpen = !!payload;
  const [bundleTabIdx, setBundleTabIdx] = useState(0);
  useEffect(() => {
    setBundleTabIdx(0);
  }, [payload?.kind === "bundle" ? payload.title : ""]);
  const bot =
    payload?.kind === "bot"
      ? data.bots.find((b) => b.id === payload.botId)
      : undefined;
  const task =
    payload?.kind === "task" || payload?.kind === "contract"
      ? data.tasks.find((t) => t.taskId === payload.taskId)
      : undefined;

  return (
    <aside
      className={"m-drawer" + (isOpen ? " open" : "")}
      aria-label="详情抽屉"
      aria-hidden={!isOpen}
    >
      <div className="m-drawer-in">
        {payload?.kind === "bot" && bot && (() => {
          const st = getUnifiedBotStatus(bot, data.tasks);
          const guide = getBotPersonaGuide(bot);
          const eng = engineLabel(bot.backend?.type, bot.backend?.preset);
          const path = "bots/" + urlId(bot.id);
          return (
            <>
              <div className="m-drawer-top">
                <BotAvatar bot={bot} size="lg" dotColor={st.dotColor} onMain />
                <button
                  type="button"
                  className="m-btn ghost sm"
                  onClick={onClose}
                >
                  关闭
                </button>
              </div>
              <h3>{getBotDisplayTitle(bot).displayName}</h3>
              <p className="m-drawer-status-line">
                <span
                  className="m-status-dot"
                  style={{ background: st.dotColor, marginRight: 6 }}
                />
                {st.tone === "idle" ? guide.tagline : st.sentence}
              </p>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                <span className="m-card-tag">{guide.shortRole}</span>
                <span className="m-card-tag">{botPermissionPlainText(bot)}</span>
                <span className="m-card-tag">{eng}</span>
              </div>

              <h4>负责什么</h4>
              <p>{guide.whatIDo}</p>

              <h4>开工前会问</h4>
              <p>{guide.willAskBeforeStart}</p>

              <h4>可以这样问它</h4>
              <div className="m-drawer-prompts">
                {guide.samplePrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="m-drawer-prompt"
                    onClick={() => onAskBot(bot, prompt)}
                  >
                    「{prompt}」
                  </button>
                ))}
              </div>

              <div className="m-drawer-actions">
                <button
                  type="button"
                  className="m-btn"
                  disabled={readOnly || !bot.enabled}
                  onClick={() => onDispatch(bot)}
                >
                  派活
                </button>
                <button
                  type="button"
                  className="m-btn ghost"
                  onClick={onGoDecisions}
                >
                  去待我决策{approvalCount > 0 ? `（${approvalCount}）` : ""}
                </button>
              </div>

              {st.office.task && (
                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="m-text-link"
                    onClick={() => onOpenTaskModal(st.office.task!.taskId)}
                  >
                    查看当前任务：{title(st.office.task)} →
                  </button>
                </div>
              )}

              <div className="m-drawer-foot-links">
                <button
                  type="button"
                  className="m-text-link"
                  onClick={() => onAskBot(bot)}
                >
                  发消息
                </button>
                <button
                  type="button"
                  className="m-text-link"
                  disabled={readOnly}
                  onClick={() => onEditBot(bot)}
                >
                  编辑设置
                </button>
                <button
                  type="button"
                  className="m-text-link"
                  disabled={busy || readOnly}
                  onClick={() =>
                    void run(
                      () => api(path, { enabled: !bot.enabled }, "PATCH"),
                      bot.enabled ? "已停用该同事" : "已启用该同事",
                    )
                  }
                >
                  {bot.enabled ? "停用" : "启用"}
                </button>
                {!bot.builtin && (
                  <button
                    type="button"
                    className="m-text-link"
                    style={{ color: "var(--m-danger)", marginLeft: "auto" }}
                    disabled={busy || readOnly}
                    onClick={() => {
                      if (confirm(`确定移除同事「${bot.name}」吗？`)) {
                        void run(async () => {
                          await api(path, undefined, "DELETE");
                          onClose();
                        }, "已移除同事");
                      }
                    }}
                  >
                    删除
                  </button>
                )}
              </div>
              <p style={{ marginTop: 12, fontSize: 12, color: "var(--m-weak)" }}>
                已完成 {bot.stats.completed} 项交付
              </p>
            </>
          );
        })()}

        {payload?.kind === "artifact" && (
          <>
            <div className="m-drawer-top">
              <div>
                <span className="m-card-tag">{payload.item.label}</span>
              </div>
              <button
                type="button"
                className="m-btn ghost sm"
                onClick={onClose}
              >
                关闭
              </button>
            </div>
            <h3>{payload.item.taskTitle}</h3>
            <p className="m-drawer-status-line" title={fullTime(payload.item.updatedAt)}>
              更新于 {time(payload.item.updatedAt)} · {payload.item.body.length} 字
            </p>
            <h4>内容预览</h4>
            <div className="m-drawer-md">
              <Suspense fallback={<p>正在排版…</p>}>
                <Markdown text={payload.item.body} />
              </Suspense>
            </div>
            <div className="m-drawer-actions">
              <button
                type="button"
                className="m-btn"
                onClick={() => onOpenTaskModal(payload.item.taskId)}
              >
                查看所属任务
              </button>
              <button
                type="button"
                className="m-btn ghost"
                onClick={() =>
                  void run(
                    () => navigator.clipboard.writeText(payload.item.body),
                    "已复制内容",
                  )
                }
              >
                复制全文
              </button>
            </div>
          </>
        )}

        {payload?.kind === "contract" && task && renderContract?.(task, payload.squadId)}

        {payload?.kind === "task" && task && (() => {
          const isArb = isArbitrationTask(task);
          const owner = data.bots.find(
            (b) => b.id === (task.activeBotId || task.assignedBotId || task.leadBotId),
          );
          const proj = data.projects.find((p) => p.id === task.projectId);
          const issue = humanizeIssue(task.breakerReason || task.error || task.pausedReason);
          return (
            <>
              <div className="m-drawer-top">
                <span
                  className={
                    "m-status-pill" +
                    (task.status === "IN_REVIEW"
                      ? " decision"
                      : task.status === "RUNNING"
                        ? " running"
                        : "")
                  }
                >
                  {isArb ? "等你拍板" : task.status === "IN_REVIEW" ? "等决策" : task.status === "RUNNING" ? "执行中" : task.status === "DONE" ? "已完成" : task.status === "QUEUED" ? "排队中" : "已结束"}
                </span>
                <button
                  type="button"
                  className="m-btn ghost sm"
                  onClick={onClose}
                >
                  关闭
                </button>
              </div>
              <h3>{title(task)}</h3>
              <p className="m-drawer-status-line" title={fullTime(task.updatedAt)}>
                {[proj?.name, owner?.name, modes[task.mode], time(task.updatedAt)]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {issue && (
                <>
                  <h4>需要留意</h4>
                  <p>{issue}</p>
                </>
              )}
              <h4>目标说明</h4>
              <p>{(task.effectiveRequirement || task.requirement || "未填写详细描述").slice(0, 320)}</p>
              {!!task.acceptanceCriteria?.length && (
                <>
                  <h4>验收清单</h4>
                  <div className="m-drawer-md">
                    <ul>
                      {task.acceptanceCriteria.slice(0, 6).map((c, i) => (
                        <li key={i}>{c}</li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
              <div className="m-drawer-actions">
                <button
                  type="button"
                  className="m-btn"
                  onClick={() => onOpenTaskModal(task.taskId)}
                >
                  打开完整详情
                </button>
                {task.status === "IN_REVIEW" && (
                  <button
                    type="button"
                    className="m-btn ghost"
                    onClick={onGoDecisions}
                  >
                    去待我决策
                  </button>
                )}
              </div>
            </>
          );
        })()}

        {payload?.kind === "bundle" && payload.members.length > 0 && (() => {
          const safeIdx = Math.min(bundleTabIdx, payload.members.length - 1);
          const cur = payload.members[safeIdx];
          return (
            <>
              <div className="m-drawer-top">
                <div>
                  <span className="m-bundle-count">{payload.members.length} 个同事</span>
                </div>
                <button
                  type="button"
                  className="m-btn ghost sm"
                  onClick={onClose}
                >
                  关闭
                </button>
              </div>
              <h3>{payload.title}</h3>
              <p className="m-drawer-status-line">{payload.starter}</p>

              <div className="m-drawer-tabs" role="tablist" aria-label="成员切换">
                {payload.members.map((m, i) => (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={i === safeIdx}
                    className={"m-drawer-tab" + (i === safeIdx ? " on" : "")}
                    onClick={() => setBundleTabIdx(i)}
                  >
                    {m.installedBot ? (
                      <BotAvatar bot={m.installedBot} size="xs" onMain />
                    ) : (
                      <span className="m-av xs" aria-hidden="true">
                        <span className="m-av-img-wrap">
                          <img
                            src={m.avatarSrc || resolvePresetAvatarBySeed(m.name)}
                            alt=""
                            draggable={false}
                          />
                        </span>
                      </span>
                    )}
                    <span>{m.name}</span>
                  </button>
                ))}
              </div>

              <h4>负责什么</h4>
              <p>{cur.whatIDo}</p>

              <h4>开工前会问</h4>
              <p>{cur.willAskBeforeStart}</p>

              <h4>可以这样问它</h4>
              <div className="m-drawer-prompts">
                {cur.samplePrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="m-drawer-prompt"
                    onClick={() => {
                      if (cur.installedBot) {
                        onAskBot(cur.installedBot, prompt);
                      }
                    }}
                  >
                    「{prompt}」
                  </button>
                ))}
              </div>

              <div className="m-drawer-actions">
                {payload.uninstalledPackageIds.length > 0 ? (
                  <button
                    type="button"
                    className="m-btn"
                    disabled={busy || readOnly}
                    onClick={() =>
                      void run(async () => {
                        for (const pid of payload.uninstalledPackageIds) {
                          await api("marketplace/install", { packageId: pid });
                        }
                        onClose();
                      }, `已添加 ${payload.uninstalledPackageIds.length} 位同事到团队`)
                    }
                  >
                    添加未安装同事（{payload.uninstalledPackageIds.length}）
                  </button>
                ) : cur.installedBot ? (
                  <button
                    type="button"
                    className="m-btn"
                    disabled={readOnly || !cur.installedBot.enabled}
                    onClick={() => onDispatch(cur.installedBot!)}
                  >
                    向 {cur.name} 派活
                  </button>
                ) : null}
                <button
                  type="button"
                  className="m-btn ghost"
                  onClick={onClose}
                >
                  取消
                </button>
              </div>
            </>
          );
        })()}
      </div>
    </aside>
  );
}
