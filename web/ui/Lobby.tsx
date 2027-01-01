import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronRight,
  Copy,
  Ellipsis,
  ListPlus,
  Mic,
  PanelLeft,
  PanelRight,
  Plus,
  Reply,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  checkResponse,
  fullTime,
  time,
  title,
  urlId,
  type Data,
  type Draft,
  type Run,
} from "./data";
import { Avatar, FaceAvatarImg, Markdown, Select } from "./kit";
import {
  avatarToneIndex,
  botShortName,
  type Squad,
} from "./squads";
import {
  resolveBotAvatarUrl,
  resolveLobbyAuthorAvatarUrl,
} from "./avatars";

const chatExamples = [
  "帮我评估一个新功能的实现方案和风险",
  "梳理当前团队成员分工与适合的任务类型",
  "把这段想法讨论清楚，稍后提炼成任务",
] as const;

export function MainChat({
  data,
  activeSquad,
  topicId,
  onSelectTopic,
  draftMention,
  onClearDraftMention,
  open,
  run,
  create,
  busy,
  readOnly,
  offline,
  onShowLeft,
  onShowRight,
}: {
  data: Data;
  activeSquad?: Squad;
  topicId: string;
  onSelectTopic: (id: string) => void;
  draftMention?: { name: string; nonce: number };
  onClearDraftMention: () => void;
  open: (id: string) => void;
  run: Run;
  create: (d: Draft) => void;
  busy: boolean;
  readOnly: boolean;
  offline: boolean;
  onShowLeft: () => void;
  onShowRight: () => void;
}) {
  const [text, write] = useState("");
  const [quote, cite] = useState("");
  const [live, stream] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLDivElement>(null);

  const topics = data.topics;
  const topic = topics.find((t) => t.id === topicId) || topics[0];
  const bots = data.bots.filter((b) => b.enabled);
  const mention = text.match(/@([^@\s]*)$/)?.[1];
  const blocked = busy || readOnly || !data.ready || offline;

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [topic?.id, topic?.messages.length, live]);

  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = text
      ? `${Math.max(28, Math.min(el.scrollHeight, 140))}px`
      : "28px";
  }, [text]);

  useEffect(() => {
    if (!menuOpen && !plusOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setPlusOpen(false);
      }
    };
    const onOutside = (e: PointerEvent | MouseEvent) => {
      const target = e.target as Node;
      if (menuOpen && !menuRef.current?.contains(target)) setMenuOpen(false);
      if (plusOpen && !plusRef.current?.contains(target)) setPlusOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onOutside);
    window.addEventListener("mousedown", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onOutside);
      window.removeEventListener("mousedown", onOutside);
    };
  }, [menuOpen, plusOpen]);

  useEffect(() => {
    if (!draftMention) return;
    const token = `@${draftMention.name} `;
    write((prev) =>
      prev.includes(`@${draftMention.name}`)
        ? prev
        : prev
          ? `${prev.trimEnd()} ${token}`
          : token,
    );
    onClearDraftMention();
    requestAnimationFrame(() => input.current?.focus());
  }, [draftMention, onClearDraftMention]);

  async function copyMessage(id: string, content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? "" : cur)), 1500);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  }

  function selectTopic(id: string) {
    abort.current?.abort();
    onSelectTopic(id);
    cite("");
    write("");
    stream("");
    setMenuOpen(false);
  }

  async function createTopic() {
    const r = await api<{ topic: { id: string } }>("lobby/topics", {});
    selectTopic(r.topic.id);
    requestAnimationFrame(() => input.current?.focus());
  }

  async function send() {
    if (!text.trim() || abort.current || blocked) return;
    const controller = new AbortController();
    abort.current = controller;
    stream("正在呼叫同事…");
    try {
      let targetTopicId = topic?.id;
      if (!targetTopicId) {
        const created = await api<{ topic: { id: string } }>("lobby/topics", {});
        targetTopicId = created.topic.id;
        onSelectTopic(targetTopicId);
      }
      const res = await fetch("/api/lobby/ag-ui", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          threadId: targetTopicId,
          content: text.trim(),
          mentionedBotIds: bots
            .filter((b) => text.includes("@" + b.name))
            .map((b) => b.id),
          quoteText: quote,
        }),
        signal: controller.signal,
      });
      await checkResponse(res);
      if (!res.body) throw Error("未收到消息流");
      write("");
      cite("");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (buffer + value).split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice(5));
          if (event.type === "RUN_ERROR")
            throw Error(event.message || "讨论中断");
          if (event.type === "TEXT_MESSAGE_START") stream("");
          if (event.type === "TEXT_MESSAGE_CONTENT")
            stream((s) => s + event.delta);
          if (event.name === "lobby_typing")
            stream(event.value?.label || "正在思考…");
          if (event.name === "lobby_message_final") stream("");
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) throw e;
    } finally {
      stream("");
      abort.current = null;
    }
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
        <Select
          variant="ghost"
          className="d-topic-picker"
          ariaLabel="切换讨论话题"
          placeholder="新讨论"
          value={topic?.id || ""}
          disabled={busy}
          maxMenuWidth={360}
          options={[
            ...(topics.length
              ? topics.map((t) => ({
                  value: t.id,
                  label: t.title,
                  title: t.title,
                }))
              : [{ value: "", label: "新讨论" }]),
            {
              value: "__new_topic__",
              label: "+ 开启新讨论",
              dividerBefore: true,
              disabled: blocked,
            },
          ]}
          onChange={(val) => {
            if (val === "__new_topic__") {
              void run(createTopic);
            } else {
              selectTopic(val);
            }
          }}
        />
        <button
          type="button"
          className="d-top-icon-btn"
          aria-label="新讨论"
          title="开启新讨论"
          disabled={blocked}
          onClick={() => void run(createTopic)}
        >
          <Plus size={15} />
        </button>
        <div className="d-top-spacer" aria-hidden="true" />
        <div className="d-top-actions">
          <button
            type="button"
            className="d-top-btn"
            disabled={busy || readOnly || !topic?.messages.length}
            onClick={() => {
              if (!topic) return;
              void run(async () =>
                create(
                  (
                    await api<{ draft: Draft }>("lobby/distill-task", {
                      topicId: topic.id,
                    })
                  ).draft,
                ),
              );
            }}
          >
            提炼任务
          </button>
          {topic && (
            <div className="d-top-menu-wrap" ref={menuRef}>
              <button
                type="button"
                className="d-top-btn d-top-more"
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <Ellipsis size={15} />
              </button>
              {menuOpen && (
                <div className="d-top-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    disabled={busy || readOnly}
                    onClick={() => {
                      setMenuOpen(false);
                      if (confirm("确定删除当前讨论？"))
                        void run(async () => {
                          await api(
                            "lobby/topics/" + urlId(topic.id),
                            undefined,
                            "DELETE",
                          );
                          selectTopic("");
                        });
                    }}
                  >
                    <Trash2 size={14} />
                    删除当前讨论
                  </button>
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            className="d-info"
            aria-label="上下文面板"
            onClick={onShowRight}
          >
            <PanelRight size={16} />
          </button>
        </div>
      </div>

      <div className="d-feed">
        <div className="d-inner">
          {topic && topic.messages.length > 0 ? (
            <div className="d-chat-stream">
              {topic.messages.map((m, idx) => {
                const path =
                  "lobby/messages/" + urlId(topic.id) + "/" + urlId(m.id);
                const isUser = m.role === "user";
                const isSystem =
                  m.role === "system" || /大厅管理|系统/.test(m.authorName);
                const prev = idx > 0 ? topic.messages[idx - 1] : undefined;
                const sameGroup =
                  prev &&
                  !isSystem &&
                  prev.role === m.role &&
                  prev.authorName === m.authorName &&
                  !/大厅管理|系统/.test(prev.authorName);
                const hasProposal =
                  !m.draftDismissed && (m.taskDraft || m.isProposal);
                const linkedTask = m.linkedTaskId
                  ? data.tasks.find((x) => x.taskId === m.linkedTaskId)
                  : undefined;

                if (isSystem) {
                  return (
                    <article
                      className={
                        "d-chat-msg is-system" +
                        (hasProposal ? " has-proposal" : "")
                      }
                      key={m.id}
                    >
                      <div className="d-chat-sys-pill" title={fullTime(m.ts)}>
                        <span>{m.content}</span>
                        {linkedTask || m.linkedTaskId ? (
                          <button
                            type="button"
                            className="d-chat-sys-link"
                            onClick={() => open(m.linkedTaskId!)}
                          >
                            查看任务 · {linkedTask ? title(linkedTask) : m.linkedTaskId}
                          </button>
                        ) : null}
                      </div>
                      {!m.linkedTaskId && hasProposal && (
                        <div className="d-actions d-chat-sys-actions">
                          <button
                            type="button"
                            className="d-primary"
                            disabled={busy || readOnly}
                            onClick={() =>
                              create({
                                ...m.taskDraft,
                                title: m.taskDraft?.title || m.proposedTitle,
                                requirement:
                                  m.taskDraft?.requirement || m.content,
                                mode: m.taskDraft?.mode || m.suggestedMode,
                                requiredTags:
                                  m.taskDraft?.requiredTags || m.proposedTags,
                                sourceLobby: {
                                  topicId: topic.id,
                                  messageId: m.id,
                                },
                              })
                            }
                          >
                            确认并编辑任务
                          </button>
                          <button
                            type="button"
                            disabled={busy || readOnly}
                            onClick={() =>
                              void run(() => api(path + "/dismiss", {}))
                            }
                          >
                            忽略
                          </button>
                        </div>
                      )}
                    </article>
                  );
                }

                const actionsBar = (
                  <div className="d-chat-actions" aria-label="消息操作">
                    <button
                      type="button"
                      className="d-chat-act-btn"
                      aria-label="复制"
                      title={copiedId === m.id ? "已复制" : "复制"}
                      onClick={() => void copyMessage(m.id, m.content)}
                    >
                      {copiedId === m.id ? (
                        <Check size={14} className="d-chat-copied" />
                      ) : (
                        <Copy size={14} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="d-chat-act-btn"
                      aria-label="引用"
                      title="引用回复"
                      onClick={() => {
                        cite(m.content);
                        input.current?.focus();
                      }}
                    >
                      <Reply size={14} />
                    </button>
                  </div>
                );

                return (
                  <article
                    className={
                      "d-chat-msg " +
                      (isUser ? "is-user" : "is-bot") +
                      (sameGroup ? " is-grouped" : "")
                    }
                    key={m.id}
                  >
                    {!isUser && !sameGroup && (
                      <div className="d-chat-sender">
                        <Avatar
                          name={m.authorName}
                          src={resolveLobbyAuthorAvatarUrl(m, data.bots)}
                        />
                        <strong>{m.authorName}</strong>
                        <time
                          className="d-meta"
                          dateTime={m.ts}
                          title={fullTime(m.ts)}
                        >
                          {time(m.ts)}
                        </time>
                      </div>
                    )}
                    <div className="d-chat-row">
                      {isUser && actionsBar}
                      <div
                        className="d-chat-bubble"
                        title={isUser ? fullTime(m.ts) : undefined}
                      >
                        <Markdown text={m.content} />
                      </div>
                      {!isUser && actionsBar}
                    </div>
                    {m.linkedTaskId ? (
                      <button
                        type="button"
                        className="d-link d-chat-linked"
                        onClick={() => open(m.linkedTaskId!)}
                      >
                        查看任务 ·{" "}
                        {linkedTask ? title(linkedTask) : m.linkedTaskId}
                      </button>
                    ) : (
                      hasProposal && (
                        <div className="d-actions d-chat-proposal">
                          <button
                            type="button"
                            className="d-primary"
                            disabled={busy || readOnly}
                            onClick={() =>
                              create({
                                ...m.taskDraft,
                                title: m.taskDraft?.title || m.proposedTitle,
                                requirement:
                                  m.taskDraft?.requirement || m.content,
                                mode: m.taskDraft?.mode || m.suggestedMode,
                                requiredTags:
                                  m.taskDraft?.requiredTags || m.proposedTags,
                                sourceLobby: {
                                  topicId: topic.id,
                                  messageId: m.id,
                                },
                              })
                            }
                          >
                            确认并编辑任务
                          </button>
                          <button
                            type="button"
                            disabled={busy || readOnly}
                            onClick={() =>
                              void run(() => api(path + "/dismiss", {}))
                            }
                          >
                            忽略
                          </button>
                        </div>
                      )
                    )}
                  </article>
                );
              })}
              {live && (
                <div className="d-chat-msg is-bot d-chat-live">
                  <div className="d-chat-row">
                    <div className="d-chat-bubble">
                      <Markdown text={live} />
                    </div>
                  </div>
                </div>
              )}
              <div ref={end} />
            </div>
          ) : (
            <div className="d-empty">
              <h1>
                {activeSquad
                  ? `与「${activeSquad.name}」开始讨论`
                  : "讨论想法、了解团队，或随时提炼成任务"}
              </h1>
              {activeSquad && (
                <div className="d-avatars" aria-label="小队成员">
                  {activeSquad.members.map((m) => {
                    const isBusy = data.tasks.some(
                      (t) =>
                        t.status === "RUNNING" &&
                        (t.activeBotId || t.assignedBotId) === m.id,
                    );
                    return (
                      <button
                        type="button"
                        key={m.id}
                        className="d-av"
                        title={`${m.name} · ${!m.enabled ? "已停用" : isBusy ? "执行中" : "空闲"}（点击 @）`}
                        onClick={() => {
                          write((prev) =>
                            prev.includes(`@${m.name}`)
                              ? prev
                              : prev
                                ? `${prev.trimEnd()} @${m.name} `
                                : `@${m.name} `,
                          );
                          input.current?.focus();
                        }}
                      >
                        <span
                          className={`d-face avatar-t${avatarToneIndex(m.name)}`}
                          aria-hidden="true"
                        >
                          <FaceAvatarImg
                            src={resolveBotAvatarUrl(m)}
                            fallback={m.name.trim().slice(0, 1) || "?"}
                          />
                        </span>
                        <span className="d-av-name">{botShortName(m.name)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="d-empty-examples">
                {chatExamples.map((s) => (
                  <button
                    type="button"
                    className="d-empty-example"
                    key={s}
                    disabled={busy}
                    onClick={() => {
                      write(s);
                      input.current?.focus();
                    }}
                  >
                    {s}
                    <ChevronRight />
                  </button>
                ))}
              </div>
              {live && (
                <div className="d-chat-live">
                  <Markdown text={live} />
                </div>
              )}
              <div ref={end} />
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
              <button type="button" onClick={data.reconnect}>
                重新连接
              </button>
            </div>
          )}
          {readOnly && <p>只读预览 · 请切换混合模式后发起讨论</p>}
          {quote && (
            <button
              type="button"
              className="d-chat-quote"
              onClick={() => cite("")}
            >
              <X size={13} />
              <span>引用：{quote.slice(0, 64)}</span>
            </button>
          )}
          {mention !== undefined && (
            <div className="d-chat-mentions">
              {bots
                .filter((b) => b.name.includes(mention))
                .map((b) => (
                  <button
                    type="button"
                    className="d-link"
                    key={b.id}
                    onClick={() => {
                      write(
                        text.slice(0, -mention.length - 1) +
                          "@" +
                          b.name +
                          " ",
                      );
                      input.current?.focus();
                    }}
                  >
                    @{b.name}
                  </button>
                ))}
            </div>
          )}
          <div className="d-box" ref={plusRef}>
            <textarea
              ref={input}
              rows={1}
              aria-label="讨论内容"
              disabled={busy}
              value={text}
              placeholder="输入想法，@ 邀请同事讨论，稍后可一键提炼任务"
              onChange={(e) => write(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  !e.shiftKey
                ) {
                  e.preventDefault();
                  void run(send);
                }
              }}
            />
            <div className="d-box-bar">
              <div className="d-box-left">
                <button
                  type="button"
                  className="d-box-icon"
                  aria-label="更多操作"
                  aria-expanded={plusOpen}
                  title="新建讨论或提炼任务"
                  onClick={() => setPlusOpen((v) => !v)}
                >
                  <Plus size={18} />
                </button>
                <button
                  type="button"
                  className="d-box-icon"
                  aria-label="邀请同事"
                  title="插入 @ 邀请同事"
                  disabled={blocked}
                  onClick={() => {
                    write((prev) => prev + "@");
                    input.current?.focus();
                  }}
                >
                  <AtSign size={17} />
                </button>
              </div>
              <div className="d-box-right">
                <button
                  type="button"
                  className="d-box-icon d-voice-btn"
                  aria-label="语音输入"
                  title="语音输入（即将支持）"
                  onClick={() => void run(async () => {}, "语音输入即将支持")}
                >
                  <Mic size={17} />
                </button>
                {abort.current ? (
                  <button
                    type="button"
                    className="d-send"
                    aria-label="停止"
                    title="停止回复"
                    onClick={() => abort.current?.abort()}
                  >
                    <Square size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="d-send"
                    aria-label="发送"
                    title="Enter 发送，Shift + Enter 换行"
                    disabled={!text.trim() || blocked}
                    onClick={() => void run(send)}
                  >
                    <ArrowUp size={17} />
                  </button>
                )}
              </div>
            </div>
            {plusOpen && (
              <div className="d-options d-options-compact">
                <button
                  type="button"
                  disabled={blocked}
                  onClick={() => {
                    setPlusOpen(false);
                    void run(createTopic);
                  }}
                >
                  <Plus size={15} />
                  开启新讨论
                </button>
                <button
                  type="button"
                  disabled={busy || readOnly || !topic?.messages.length}
                  onClick={() => {
                    setPlusOpen(false);
                    if (!topic) return;
                    void run(async () =>
                      create(
                        (
                          await api<{ draft: Draft }>("lobby/distill-task", {
                            topicId: topic.id,
                          })
                        ).draft,
                      ),
                    );
                  }}
                >
                  <ListPlus size={15} />
                  从当前讨论提炼任务
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
