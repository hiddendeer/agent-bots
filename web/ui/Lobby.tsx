import { useEffect, useRef, useState } from "react";
import { Plus, Send, Trash2, Quote, X } from "lucide-react";
import { type Data, type Draft, type Run, api, checkResponse, time, urlId } from "./data";
import { Action, Avatar, Empty, Markdown } from "./kit";

export function Lobby({
  data,
  query,
  open,
  run,
  create,
  busy,
}: {
  data: Data;
  query: string;
  open: (id: string) => void;
  run: Run;
  create: (d: Draft) => void;
  busy: boolean;
}) {
  const [active, pick] = useState(""),
    [text, write] = useState(""),
    [quote, cite] = useState(""),
    [live, stream] = useState("");
  const abort = useRef<AbortController | null>(null),
    end = useRef<HTMLDivElement>(null);
  const topics = data.topics.filter(
    (t) =>
      !query ||
      [t.title, ...t.messages.map((m) => m.content)]
        .join(" ")
        .toLowerCase()
        .includes(query),
  );
  const topic = topics.find((t) => t.id === active) || topics[0];
  const bots = data.bots.filter((b) => b.enabled);
  const mention = text.match(/@([^@\s]*)$/)?.[1];
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [topic?.id, topic?.messages.length, live]);
  useEffect(() => () => abort.current?.abort(), []);
  function choose(id: string) {
    pick(id);
    cite("");
    write("");
  }
  async function send() {
    if (!topic || !text.trim() || abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    stream("正在呼叫同事…");
    try {
      const res = await fetch("/api/lobby/ag-ui", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          threadId: topic.id,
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
      <div className="heading">
        <h1>想法大厅</h1>
        <Action
          primary
          icon={<Plus size={16} />}
          isDisabled={busy}
          onClick={() =>
            run(async () => {
              const r = await api<{ topic: { id: string } }>(
                "lobby/topics",
                {},
              );
              choose(r.topic.id);
            })
          }
        >
          新建讨论
        </Action>
      </div>
      <div className="chat sheet">
        <section>
          {topics.map((t) => (
            <button
              key={t.id}
              disabled={busy}
              aria-pressed={t.id === topic?.id}
              onClick={() => choose(t.id)}
            >
              {t.title}
              <small>{time(t.updatedAt)}</small>
            </button>
          ))}
        </section>
        {!topic ? (
          <Empty>
            {query ? "没有匹配的讨论" : "新建讨论，和 AI 同事聊聊想法"}
          </Empty>
        ) : (
          <div className="conversation">
            <div className="flex items-center gap-3 border-b pb-3">
              <strong className="truncate flex-1">{topic.title}</strong>
              <Action
                isDisabled={busy || !topic.messages.length}
                onClick={() =>
                  run(async () =>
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
                提炼任务
              </Action>
              <button
                className="icon danger"
                disabled={busy}
                aria-label="删除讨论"
                title="删除讨论"
                onClick={() => {
                  if (confirm("确定删除该讨论？"))
                    void run(async () => {
                      await api(
                        "lobby/topics/" + urlId(topic.id),
                        undefined,
                        "DELETE",
                      );
                      choose("");
                    });
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
            <div className="messages">
              {topic.messages.map((m) => {
                const path =
                  "lobby/messages/" + urlId(topic.id) + "/" + urlId(m.id);
                return (
                  <article key={m.id}>
                    <div className="flex items-center gap-2 mb-2">
                      <Avatar name={m.authorName} />
                      <strong>{m.authorName}</strong>
                      <small>{time(m.ts)}</small>
                      <button
                        className="icon"
                        aria-label="引用"
                        onClick={() => cite(m.content)}
                      >
                        <Quote size={14} />
                      </button>
                    </div>
                    <Markdown text={m.content} />
                    {m.linkedTaskId ? (
                      <button
                        className="link"
                        onClick={() => open(m.linkedTaskId!)}
                      >
                        查看任务 · {m.linkedTaskId}
                      </button>
                    ) : (
                      !m.draftDismissed &&
                      (m.taskDraft || m.isProposal) && (
                        <div className="actions">
                          <Action
                            onClick={() =>
                              run(() => api(path + "/dismiss", {}))
                            }
                          >
                            忽略
                          </Action>
                          <Action
                            primary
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
                          </Action>
                        </div>
                      )
                    )}
                  </article>
                );
              })}
              {!topic.messages.length && (
                <Empty>输入需求，用 @ 邀请 AI 同事</Empty>
              )}
              {live && <Markdown text={live} />}
              <div ref={end} />
            </div>
            <div className="composer">
              {quote && (
                <button className="flex gap-1" onClick={() => cite("")}>
                  <X size={15} />
                  {quote.slice(0, 48)}
                </button>
              )}
              {mention !== undefined && (
                <div className="flex flex-wrap gap-2">
                  {bots
                    .filter((b) => b.name.includes(mention))
                    .map((b) => (
                      <button
                        className="link"
                        key={b.id}
                        onClick={() =>
                          write(
                            text.slice(0, -mention.length - 1) +
                              "@" +
                              b.name +
                              " ",
                          )
                        }
                      >
                        {b.name}
                      </button>
                    ))}
                </div>
              )}
              <textarea
                aria-label="讨论内容"
                placeholder="输入想法，@ 邀请同事，Enter 发送"
                value={text}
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
              <div className="flex justify-between">
                <button
                  className="icon"
                  aria-label="邀请同事"
                  onClick={() => write(text + "@")}
                >
                  @
                </button>
                {abort.current ? (
                  <Action onClick={() => abort.current?.abort()}>停止</Action>
                ) : (
                  <Action
                    primary
                    icon={<Send size={15} />}
                    isDisabled={!text.trim() || busy}
                    onClick={() => run(send)}
                  >
                    发送
                  </Action>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
