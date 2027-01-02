import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  AtSign,
  Check,
  Copy,
  Info,
  ListPlus,
  Mic,
  PanelLeftOpen,
  Plus,
  Reply,
  Smile,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  api,
  checkResponse,
  fullTime,
  title,
  urlId,
  type Bot,
  type Data,
  type Draft,
  type Run,
} from "./data";
import { BotAvatar } from "./MiraDrawer";
import {
  botMatchesMessage,
  getBotDisplayTitle,
  getBotPersonaGuide,
  getUnifiedBotStatus,
} from "./personas";

const Markdown = lazy(() => import("./Markdown"));

const TOPIC_EXAMPLES = [
  "评审一份需求文档，列出风险和验收标准",
  "帮我评估一个新功能的实现方案",
  "梳理当前团队分工与排期建议",
];

function formatDateBadge(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const dayStart = (dt: Date) =>
    new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function MiraChat({
  data,
  mode,
  selectedBot,
  topicId,
  onSelectTopic,
  prefill,
  onClearPrefill,
  openTask,
  run,
  create,
  busy,
  readOnly,
  offline,
  listCollapsed,
  onExpandList,
  onOpenBotDrawer,
}: {
  data: Data;
  mode: "dm" | "topic";
  selectedBot?: Bot;
  topicId: string;
  onSelectTopic: (id: string) => void;
  prefill?: { text: string; nonce: number };
  onClearPrefill: () => void;
  openTask: (taskId: string) => void;
  run: Run;
  create: (d: Draft) => void;
  busy: boolean;
  readOnly: boolean;
  offline: boolean;
  listCollapsed: boolean;
  onExpandList: () => void;
  onOpenBotDrawer: (bot: Bot) => void;
}) {
  const [text, setText] = useState("");
  const [quote, setQuote] = useState("");
  const [live, setLive] = useState("");
  const [sending, setSending] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [suggestionIdx, setSuggestionIdx] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerAreaRef = useRef<HTMLDivElement>(null);

  const topic = data.topics.find((t) => t.id === topicId) || data.topics[0];
  const bots = data.bots.filter((b) => b.enabled);
  const mentionQuery = text.match(/@([^@\s]*)$/)?.[1];
  const blocked = busy || readOnly || !data.ready || offline;

  // 私信模式下仅展示与该同事直接相关的消息，绝不混入发给其他同事的消息
  const messages = (() => {
    const raw = topic?.messages || [];
    if (mode !== "dm" || !selectedBot) return raw;
    const isThisBotReply = (m: (typeof raw)[number]) =>
      m.role !== "user" && m.role !== "system" && botMatchesMessage(selectedBot, m);
    return raw.filter((m, idx) => {
      if (isThisBotReply(m)) return true;
      if (m.role === "user") {
        if (botMatchesMessage(selectedBot, m)) return true;
        const hasAnyMention = /@[^\s@]+/.test(m.content || "");
        if (!hasAnyMention) {
          for (let j = idx + 1; j < raw.length; j++) {
            if (raw[j].role === "user") break;
            if (isThisBotReply(raw[j])) return true;
          }
        }
      }
      return false;
    });
  })();

  const selectedDisplay = selectedBot ? getBotDisplayTitle(selectedBot) : undefined;
  const promptSuggestions =
    mode === "dm" && selectedBot
      ? getBotPersonaGuide(selectedBot).samplePrompts
      : TOPIC_EXAMPLES;
  const activeSuggestion =
    promptSuggestions[suggestionIdx % promptSuggestions.length] || promptSuggestions[0];

  const headerTitle =
    mode === "dm" && selectedDisplay
      ? selectedDisplay.displayName
      : topic?.title || "新讨论";
  const headerSub =
    mode === "dm" && selectedBot
      ? getBotPersonaGuide(selectedBot).tagline
      : "输入想法，@ 邀请同事一起讨论，聊定后可一键提炼任务";
  const headerRight = offline
    ? "连接已断开"
    : data.health?.status === "unhealthy"
      ? "通道异常"
      : data.health?.status === "degraded"
        ? "通道波动"
        : "";

  useEffect(() => {
    setSuggestionIdx(0);
  }, [selectedBot?.id, mode, topic?.id]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [topic?.id, selectedBot?.id, messages.length, live]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = text
      ? `${Math.max(26, Math.min(el.scrollHeight, 140))}px`
      : "26px";
  }, [text]);

  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    onClearPrefill();
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [prefill, onClearPrefill]);

  useEffect(() => {
    if (!plusOpen && !promptsOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!composerAreaRef.current?.contains(e.target as Node)) {
        setPlusOpen(false);
        setPromptsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPlusOpen(false);
        setPromptsOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [plusOpen, promptsOpen]);

  async function copyMsg(id: string, content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? "" : cur)), 1500);
    } catch {
      // 忽略权限限制
    }
  }

  async function createNewTopic() {
    const r = await api<{ topic: { id: string } }>("lobby/topics", {});
    onSelectTopic(r.topic.id);
    setQuote("");
    setText("");
    setLive("");
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function acceptSuggestion() {
    if (!activeSuggestion) return;
    setText(activeSuggestion);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(activeSuggestion.length, activeSuggestion.length);
      }
    });
  }

  async function send() {
    const trimmed = text.trim();
    if (!trimmed || abortRef.current || blocked) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setSending(true);
    setLive(
      mode === "dm" && selectedDisplay
        ? `正在呼叫 ${selectedDisplay.firstName}…`
        : "正在呼叫同事…",
    );
    try {
      let targetTopicId = topic?.id;
      if (!targetTopicId) {
        const created = await api<{ topic: { id: string } }>("lobby/topics", {});
        targetTopicId = created.topic.id;
        onSelectTopic(targetTopicId);
      }

      const finalContent =
        mode === "dm" &&
        selectedBot &&
        !trimmed.includes("@" + selectedBot.name) &&
        !(selectedDisplay && trimmed.includes("@" + selectedDisplay.firstName))
          ? `@${selectedDisplay?.firstName || selectedBot.name} ${trimmed}`
          : trimmed;
      const mentionedBotIds = [
        ...new Set([
          ...(mode === "dm" && selectedBot ? [selectedBot.id] : []),
          ...bots
            .filter((b) => {
              const d = getBotDisplayTitle(b);
              return (
                finalContent.includes("@" + b.name) ||
                finalContent.includes("@" + d.firstName)
              );
            })
            .map((b) => b.id),
        ]),
      ];

      const res = await fetch("/api/lobby/ag-ui", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          threadId: targetTopicId,
          content: finalContent,
          mentionedBotIds,
          quoteText: quote,
        }),
        signal: controller.signal,
      });
      await checkResponse(res);
      if (!res.body) throw Error("未收到消息流");
      setText("");
      setQuote("");
      setSuggestionIdx((i) => i + 1);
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
          if (event.type === "RUN_ERROR") throw Error(event.message || "对话中断");
          if (event.type === "TEXT_MESSAGE_START") setLive("");
          if (event.type === "TEXT_MESSAGE_CONTENT") setLive((s) => s + event.delta);
          if (event.name === "lobby_typing") setLive(event.value?.label || "正在思考…");
          if (event.name === "lobby_message_final") setLive("");
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) throw e;
    } finally {
      setLive("");
      setSending(false);
      abortRef.current = null;
    }
  }

  const dmStatus =
    mode === "dm" && selectedBot
      ? getUnifiedBotStatus(selectedBot, data.tasks)
      : undefined;

  return (
    <>
      <header className="m-mhd">
        {listCollapsed && (
          <button
            type="button"
            className="m-icon-btn"
            title="展开列表"
            aria-label="展开列表"
            onClick={onExpandList}
          >
            <PanelLeftOpen />
          </button>
        )}
        <div className="m-mhd-title">
          <h3>
            {mode === "dm" && selectedBot && dmStatus && (
              <span
                className="m-status-dot"
                style={{ background: dmStatus.dotColor }}
                title={dmStatus.label}
              />
            )}
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                cursor: mode === "dm" && selectedBot ? "pointer" : "default",
              }}
              onClick={() => {
                if (mode === "dm" && selectedBot) onOpenBotDrawer(selectedBot);
              }}
            >
              {headerTitle}
            </span>
          </h3>
          <div className="m-sub">{headerSub}</div>
        </div>
        <div className="m-mhd-right">
          {headerRight && (
            <span className="m-mhd-meta" style={{ color: "var(--m-warn-ink)" }}>
              {headerRight}
            </span>
          )}
          {topic && topic.messages.length > 0 && mode === "topic" && (
            <button
              type="button"
              className="m-btn ghost sm"
              disabled={busy || readOnly}
              onClick={() =>
                void run(async () =>
                  create(
                    (
                      await api<{ draft: Draft }>("lobby/distill-task", {
                        topicId: topic.id,
                      })
                    ).draft,
                  ),
                )
              }
            >
              <ListPlus size={13} />
              提炼任务
            </button>
          )}
          {mode === "dm" && selectedBot && (
            <button
              type="button"
              className="m-btn ghost sm"
              title="查看同事详情"
              onClick={() => onOpenBotDrawer(selectedBot)}
            >
              <Info size={13} />
              详情
            </button>
          )}
          {mode === "topic" && topic && (
            <button
              type="button"
              className="m-icon-btn"
              title="删除当前话题"
              aria-label="删除当前话题"
              disabled={busy || readOnly}
              onClick={() => {
                if (confirm("确定删除这个话题？")) {
                  void run(async () => {
                    await api("lobby/topics/" + urlId(topic.id), undefined, "DELETE");
                    onSelectTopic("");
                  }, "已删除话题");
                }
              }}
            >
              <Trash2 />
            </button>
          )}
        </div>
      </header>

      {(offline || readOnly) && (
        <div className="m-notice-bar" role="status">
          <span>
            {offline
              ? data.failure || "连接已断开，正在尝试恢复。"
              : "当前为只读预览，切换至完整读写模式后可发送消息和派活。"}
          </span>
          {offline && (
            <button type="button" onClick={data.reconnect}>
              重新连接
            </button>
          )}
        </div>
      )}

      <div className="m-chat-scroll">
        <div className="m-chat-inner">
          {messages.length > 0 ? (
            messages.map((m, idx) => {
              const path = "lobby/messages/" + urlId(topic!.id) + "/" + urlId(m.id);
              const isUser = m.role === "user";
              const isSystem = m.role === "system" || /大厅管理|系统/.test(m.authorName);
              const hasProposal = !m.draftDismissed && (m.taskDraft || m.isProposal);
              const linkedTask = m.linkedTaskId
                ? data.tasks.find((x) => x.taskId === m.linkedTaskId)
                : undefined;

              const dateBadge = formatDateBadge(m.ts);
              const prevDateBadge = idx > 0 ? formatDateBadge(messages[idx - 1].ts) : "";
              const showDate = dateBadge && dateBadge !== prevDateBadge;

              if (isSystem) {
                return (
                  <div key={m.id}>
                    {showDate && (
                      <div className="m-date-sep">
                        <span>{dateBadge}</span>
                      </div>
                    )}
                    <div className="m-tl-msg sys">
                      <div className="m-msg-sys-pill" title={fullTime(m.ts)}>
                        <span>{m.content}</span>
                        {m.linkedTaskId && (
                          <button
                            type="button"
                            className="m-text-link brand"
                            onClick={() => openTask(m.linkedTaskId!)}
                          >
                            查看任务 · {linkedTask ? title(linkedTask) : m.linkedTaskId}
                          </button>
                        )}
                      </div>
                    </div>
                    {!m.linkedTaskId && hasProposal && (
                      <div className="m-proposal-bar" style={{ justifyContent: "center" }}>
                        <button
                          type="button"
                          className="m-btn sm"
                          disabled={busy || readOnly}
                          onClick={() =>
                            create({
                              ...m.taskDraft,
                              title: m.taskDraft?.title || m.proposedTitle,
                              requirement: m.taskDraft?.requirement || m.content,
                              mode: m.taskDraft?.mode || m.suggestedMode,
                              requiredTags: m.taskDraft?.requiredTags || m.proposedTags,
                              sourceLobby: { topicId: topic!.id, messageId: m.id },
                            })
                          }
                        >
                          确认并创建任务
                        </button>
                        <button
                          type="button"
                          className="m-btn ghost sm"
                          disabled={busy || readOnly}
                          onClick={() => void run(() => api(path + "/dismiss", {}))}
                        >
                          忽略
                        </button>
                      </div>
                    )}
                  </div>
                );
              }

              const authorBot = !isUser
                ? data.bots.find((b) => b.id === m.authorId) ||
                  data.bots.find((b) => b.name === m.authorName) ||
                  (mode === "dm" ? selectedBot : undefined)
                : undefined;
              const authorLabel = isUser
                ? "你"
                : authorBot
                  ? getBotDisplayTitle(authorBot).displayName
                  : m.authorName;

              return (
                <div key={m.id}>
                  {showDate && (
                    <div className="m-date-sep">
                      <span>{dateBadge}</span>
                    </div>
                  )}
                  <div className={"m-tl-msg" + (isUser ? " me" : "")}>
                    <div className="m-tl-av">
                      {isUser ? (
                        <span className="m-tl-user-av" aria-hidden="true">
                          H
                          <i />
                        </span>
                      ) : authorBot ? (
                        <BotAvatar bot={authorBot} size="sm" onMain />
                      ) : (
                        <span className="m-av sm" aria-hidden="true">
                          {authorLabel.slice(0, 1)}
                        </span>
                      )}
                    </div>
                    <div className="m-tl-col">
                      <div className="m-tl-head">
                        <strong>{authorLabel}</strong>
                        <time dateTime={m.ts} title={fullTime(m.ts)}>
                          {formatClock(m.ts)}
                        </time>
                      </div>
                      <div className="m-tl-row">
                        <div className="m-bub">
                          {!isUser &&
                            idx > 0 &&
                            messages[idx - 1]?.role === "user" && (
                              <div className="m-bub-quote">
                                你　{messages[idx - 1].content.replace(/\s+/g, " ").slice(0, 64)}
                                {messages[idx - 1].content.length > 64 ? "…" : ""}
                              </div>
                            )}
                          <Suspense fallback={<p>{m.content}</p>}>
                            <Markdown text={m.content} />
                          </Suspense>
                        </div>
                        <div className="m-msg-ops" aria-label="消息操作">
                          <button
                            type="button"
                            className="m-icon-btn"
                            title={copiedId === m.id ? "已复制" : "复制"}
                            aria-label="复制"
                            onClick={() => void copyMsg(m.id, m.content)}
                          >
                            {copiedId === m.id ? <Check size={13} /> : <Copy size={13} />}
                          </button>
                          <button
                            type="button"
                            className="m-icon-btn"
                            title="引用回复"
                            aria-label="引用"
                            onClick={() => {
                              setQuote(m.content);
                              inputRef.current?.focus();
                            }}
                          >
                            <Reply size={13} />
                          </button>
                        </div>
                      </div>
                      {m.linkedTaskId ? (
                        <button
                          type="button"
                          className="m-text-link brand"
                          style={{ marginTop: 6 }}
                          onClick={() => openTask(m.linkedTaskId!)}
                        >
                          查看任务 · {linkedTask ? title(linkedTask) : m.linkedTaskId} →
                        </button>
                      ) : hasProposal ? (
                        <div className="m-proposal-bar">
                          <button
                            type="button"
                            className="m-btn sm"
                            disabled={busy || readOnly}
                            onClick={() =>
                              create({
                                ...m.taskDraft,
                                title: m.taskDraft?.title || m.proposedTitle,
                                requirement: m.taskDraft?.requirement || m.content,
                                mode: m.taskDraft?.mode || m.suggestedMode,
                                requiredTags: m.taskDraft?.requiredTags || m.proposedTags,
                                sourceLobby: { topicId: topic!.id, messageId: m.id },
                              })
                            }
                          >
                            确认并创建任务
                          </button>
                          <button
                            type="button"
                            className="m-btn ghost sm"
                            disabled={busy || readOnly}
                            onClick={() => void run(() => api(path + "/dismiss", {}))}
                          >
                            忽略
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          ) : (
            <div className="m-chat-empty">
              {mode === "dm" && selectedBot && (
                <BotAvatar
                  bot={selectedBot}
                  size="lg"
                  dotColor={dmStatus?.dotColor}
                  onMain
                />
              )}
              <h4>
                {mode === "dm" && selectedDisplay
                  ? `和 ${selectedDisplay.firstName} 直接聊聊`
                  : "开始一个新话题"}
              </h4>
              <p>
                {mode === "dm" && selectedBot
                  ? getBotPersonaGuide(selectedBot).whatIDo
                  : "把想法说清楚，或 @ 你想叫来的同事。聊定后点右上角就能提炼成任务。"}
              </p>
              {mode === "dm" && selectedBot && dmStatus?.office.task && (
                <button
                  type="button"
                  className="m-btn ghost sm"
                  style={{ marginTop: 4 }}
                  onClick={() => openTask(dmStatus.office.task!.taskId)}
                >
                  {dmStatus.sentence} →
                </button>
              )}
            </div>
          )}

          {live && (
            <div className="m-tl-msg">
              <div className="m-tl-av">
                {mode === "dm" && selectedBot ? (
                  <BotAvatar bot={selectedBot} size="sm" onMain />
                ) : (
                  <span className="m-av sm" aria-hidden="true">
                    G
                  </span>
                )}
              </div>
              <div className="m-tl-col">
                <div className="m-tl-head">
                  <strong>
                    {mode === "dm" && selectedDisplay
                      ? selectedDisplay.displayName
                      : "正在回复"}
                  </strong>
                </div>
                <div className="m-bub">
                  <Suspense fallback={<p>{live}</p>}>
                    <Markdown text={live} />
                  </Suspense>
                </div>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      {/* 底部输入框（图 1 同款：极简边框 + Tab 智能建议补全 + 钴蓝发送键） */}
      <div className="m-composer-wrap" ref={composerAreaRef}>
        {mentionQuery !== undefined && (
          <div className="m-mention-pop" role="listbox" aria-label="提及同事">
            {bots
              .filter((b) => {
                const d = getBotDisplayTitle(b);
                return `${b.name} ${d.displayName}`
                  .toLowerCase()
                  .includes(mentionQuery.toLowerCase());
              })
              .map((b) => {
                const d = getBotDisplayTitle(b);
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="m-btn ghost sm"
                    onClick={() => {
                      setText(
                        text.slice(0, -mentionQuery.length - 1) +
                          "@" +
                          d.firstName +
                          " ",
                      );
                      inputRef.current?.focus();
                    }}
                  >
                    @{d.displayName}
                  </button>
                );
              })}
          </div>
        )}
        {promptsOpen && (
          <div className="m-plus-menu" role="menu" style={{ minWidth: 240 }}>
            <div className="m-row-group-label" style={{ padding: "4px 10px 4px" }}>
              可以这样问它
            </div>
            {promptSuggestions.map((s) => (
              <button
                key={s}
                type="button"
                className="m-me-item"
                role="menuitem"
                onClick={() => {
                  setPromptsOpen(false);
                  setText(s);
                  inputRef.current?.focus();
                }}
              >
                <span>{s}</span>
              </button>
            ))}
          </div>
        )}
        {plusOpen && (
          <div className="m-plus-menu" role="menu">
            <button
              type="button"
              className="m-me-item"
              role="menuitem"
              disabled={blocked}
              onClick={() => {
                setPlusOpen(false);
                void run(createNewTopic);
              }}
            >
              <Plus />
              <span>开启新话题</span>
            </button>
            <button
              type="button"
              className="m-me-item"
              role="menuitem"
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
              <ListPlus />
              <span>从对话提炼任务</span>
            </button>
          </div>
        )}
        <div className="m-composer">
          {quote && (
            <button
              type="button"
              className="m-quote-pill"
              onClick={() => setQuote("")}
              title="点击取消引用"
            >
              <X size={12} />
              <span>引用：{quote.slice(0, 56)}</span>
            </button>
          )}
          <div className="m-composer-input-row">
            {!text && (
              <div className="m-composer-ghost" aria-hidden="true">
                <span className="m-composer-ghost-text">{activeSuggestion}</span>
                <button
                  type="button"
                  tabIndex={-1}
                  className="m-tab-kbd"
                  title="按 Tab 填入建议"
                  onClick={acceptSuggestion}
                >
                  Tab
                </button>
              </div>
            )}
            <textarea
              ref={inputRef}
              rows={1}
              aria-label="发送消息"
              disabled={busy}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab" && !text && activeSuggestion) {
                  e.preventDefault();
                  acceptSuggestion();
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void run(send);
                }
              }}
            />
          </div>
          <div className="m-composer-tools">
            <button
              type="button"
              className="m-icon-btn"
              title="常用问法"
              aria-label="常用问法"
              aria-expanded={promptsOpen}
              onClick={() => {
                setPlusOpen(false);
                setPromptsOpen((v) => !v);
              }}
            >
              <Smile />
            </button>
            <button
              type="button"
              className="m-icon-btn"
              title="提及同事"
              aria-label="提及同事"
              disabled={blocked}
              onClick={() => {
                setText((prev) => prev + "@");
                inputRef.current?.focus();
              }}
            >
              <AtSign />
            </button>
            <button
              type="button"
              className="m-icon-btn"
              title="更多操作"
              aria-label="更多操作"
              aria-expanded={plusOpen}
              onClick={() => {
                setPromptsOpen(false);
                setPlusOpen((v) => !v);
              }}
            >
              <Plus />
            </button>

            <div className="m-composer-tools-right">
              <button
                type="button"
                className="m-icon-btn"
                title="语音输入（即将支持）"
                aria-label="语音输入"
                onClick={() => void run(async () => {}, "语音输入即将支持")}
              >
                <Mic />
              </button>
              {sending ? (
                <button
                  type="button"
                  className="m-send"
                  aria-label="停止回复"
                  title="停止回复"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Square size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="m-send"
                  aria-label="发送"
                  title="Enter 发送，Shift + Enter 换行"
                  disabled={!text.trim() || blocked}
                  onClick={() => void run(send)}
                >
                  <ArrowUp />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
