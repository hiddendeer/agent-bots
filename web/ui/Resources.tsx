import { useState } from "react";
import { Plus, Pin, Activity } from "lucide-react";
import {
  type Data,
  type Bot,
  type Run,
  modes,
  api,
  time,
  title,
  urlId,
} from "./data";
import { Action, Avatar, Empty, Field, Form, Modal, Tabs, field } from "./kit";

type Props = {
  data: Data;
  query: string;
  run: Run;
  busy: boolean;
  open: (id: string) => void;
};
const roles = {
  specialist: "专项协作",
  "prd-reviewer": "PRD 评审",
  "rd-planner": "研发拆解",
  "qa-designer": "QA 测试",
  reviewer: "代码审查",
  coder: "编码实现",
  verifier: "验收验证",
};
const scopeNames = { team: "团队", project: "项目", bot: "个人" };
function match(q: string, ...items: unknown[]) {
  return items.join(" ").toLowerCase().includes(q);
}
function BotSelect({ data }: { data: Data }) {
  return (
    <label>
      AI 同事
      <select required name="botId">
        {data.bots.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}
function BotForm({
  bot: b,
  close,
  data,
  run,
  busy,
}: { bot?: Bot; close: () => void } & Pick<Props, "data" | "run" | "busy">) {
  const [engine, set] = useState(b?.backend?.type || "pi-sdk");
  const [preset, select] = useState(b?.backend?.preset || "custom");
  const spec = data.acpPresets.find((p) => p.id === preset);
  function backend(f: FormData) {
    return engine === "acp-stdio"
      ? {
          type: engine,
          preset,
          command: field(f, "command"),
          args: field(f, "args").split(/\s+/).filter(Boolean),
          cwd: field(f, "cwd"),
          permissionMode: "auto_approve",
        }
      : { type: engine, remoteUrl: field(f, "remoteUrl") };
  }
  return (
    <Modal title={b ? "编辑 AI 同事" : "添加 AI 同事"} close={close}>
      <Form
        busy={busy}
        save={(f) =>
          run(async () => {
            const id = b?.id || field(f, "id");
            if (!b && data.bots.some((x) => x.id === id))
              throw Error("同事 ID 已存在");
            await api(
              b ? "bots/" + urlId(id) : "bots",
              {
                ...Object.fromEntries(f),
                id,
                supportedTaskTypes: f.getAll("type"),
                tools: f.getAll("tool"),
                maxConcurrency: Number(f.get("maxConcurrency")),
                priority: Number(f.get("priority")),
                backend: backend(f),
              },
              b ? "PATCH" : "POST",
            );
            close();
          }, "已保存")
        }
      >
        {!b && (
          <Field
            name="id"
            label="同事 ID"
            required
            placeholder="英文、数字或短横线"
          />
        )}
        <Field name="name" label="姓名" required value={b?.name} />
        <label>
          职责
          <select name="role" defaultValue={b?.role}>
            {Object.entries(roles).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <Field
          name="description"
          label="能力简介"
          value={b?.description}
          area={3}
        />
        <Field name="antiScope" label="能力边界" value={b?.antiScope} />
        <Field name="tags" label="标签" value={b?.tags.join(", ")} />
        <fieldset>
          任务类型
          <div className="flex flex-wrap gap-3">
            {Object.entries(modes).map(([k, v]) => (
              <label key={k}>
                <input
                  type="checkbox"
                  name="type"
                  value={k}
                  defaultChecked={
                    b
                      ? b.supportedTaskTypes.some((x) => x === k)
                      : k === "team-collab"
                  }
                />{" "}
                {v}
              </label>
            ))}
          </div>
        </fieldset>
        <Field
          name="systemPrompt"
          label="角色提示词"
          area={4}
          value={b?.systemPrompt}
        />
        <details>
          <summary>执行引擎与权限</summary>
          <div className="grid grid-cols-2 gap-3">
            <Field
              type="number"
              name="maxConcurrency"
              label="并发量"
              value={b?.maxConcurrency ?? 2}
            />
            <Field
              type="number"
              name="priority"
              label="优先级"
              value={b?.priority ?? 100}
            />
          </div>
          <div className="flex gap-3 flex-wrap">
            {["read", "grep", "find", "ls", "edit", "write", "bash"].map(
              (s, i) => (
                <label key={s}>
                  <input
                    type="checkbox"
                    name="tool"
                    value={s}
                    defaultChecked={b ? b.tools.includes(s) : i < 4}
                  />{" "}
                  {s}
                </label>
              ),
            )}
          </div>
          <label>
            引擎
            <select
              value={engine}
              onChange={(e) => set(e.target.value as typeof engine)}
            >
              <option value="pi-sdk">Pi SDK</option>
              <option value="acp-stdio">ACP stdio</option>
              <option value="pi-remote">Pi Remote</option>
            </select>
          </label>
          {engine === "pi-remote" && (
            <Field
              name="remoteUrl"
              label="服务地址"
              value={b?.backend?.remoteUrl}
            />
          )}
          {engine === "acp-stdio" && (
            <div key={preset}>
              <label>
                预设
                <select value={preset} onChange={(e) => select(e.target.value)}>
                  <option value="custom">自定义</option>
                  {data.acpPresets
                    .filter((p) => p.id !== "custom")
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                </select>
              </label>
              <Field
                name="command"
                label="命令"
                value={
                  preset === b?.backend?.preset
                    ? b.backend?.command
                    : (spec?.command ?? b?.backend?.command)
                }
              />
              <Field
                name="args"
                label="参数"
                value={(preset === b?.backend?.preset
                  ? b.backend?.args
                  : (spec?.args ?? b?.backend?.args)
                )?.join(" ")}
              />
              <Field name="cwd" label="工作目录" value={b?.backend?.cwd} />
              <p className="warning">
                ACP 将在本机运行命令并自动批准操作，请仅使用可信配置。
              </p>
              <button
                type="button"
                className="link"
                onClick={(e) => {
                  const f = new FormData(e.currentTarget.form!);
                  void run(
                    () =>
                      api("acp/probe", {
                        ...backend(f),
                        args: field(f, "args"),
                      }),
                    "连接成功",
                  );
                }}
              >
                测试连接
              </button>
            </div>
          )}
        </details>
      </Form>
    </Modal>
  );
}
export function Team({ data, query, run, busy }: Props) {
  const [edit, set] = useState<Bot | null>();
  const bots = data.bots.filter((b) =>
    match(query, b.name, b.id, b.tags, b.description),
  );
  return (
    <>
      <div className="heading">
        <h1>AI 同事</h1>
        <Action primary icon={<Plus size={16} />} onClick={() => set(null)}>
          添加同事
        </Action>
      </div>
      <div className="cards">
        {bots.map((b) => {
          const path = "bots/" + urlId(b.id);
          return (
            <article className="sheet" key={b.id}>
              <div className="flex items-center gap-3">
                <Avatar name={b.name} large />
                <div>
                  <h3>{b.name}</h3>
                  <small>
                    {roles[b.role]} · {b.enabled ? "已启用" : "已停用"}
                  </small>
                </div>
              </div>
              <p>{b.description}</p>
              <small>{b.tags.join(" · ")}</small>
              <details>
                <summary>
                  信用 {b.creditScore} · 已完成 {b.stats.completed}
                </summary>
                <p>
                  擅长任务　
                  {b.supportedTaskTypes.map((k) => modes[k]).join("、")}
                </p>
                <p>{b.antiScope}</p>
                <p>
                  {b.backend?.type} · {b.tools.join(" / ")}
                </p>
                <div className="actions">
                  <button
                    className="link"
                    onClick={() => {
                      if (confirm("确认恢复该同事信用？"))
                        void run(() => api(path + "/recover", {}), "已恢复");
                    }}
                  >
                    恢复信用
                  </button>
                  {!b.builtin && (
                    <button
                      className="danger"
                      onClick={() => {
                        if (confirm("确定删除同事 " + b.name + "？"))
                          void run(
                            () => api(path, undefined, "DELETE"),
                            "已删除",
                          );
                      }}
                    >
                      删除
                    </button>
                  )}
                </div>
              </details>
              <div className="actions">
                <Action
                  onClick={() =>
                    run(
                      () => api(path, { enabled: !b.enabled }, "PATCH"),
                      "状态已更新",
                    )
                  }
                >
                  {b.enabled ? "停用" : "启用"}
                </Action>
                <Action onClick={() => set(b)}>编辑</Action>
              </div>
            </article>
          );
        })}
      </div>
      {!bots.length && <Empty />}
      {edit !== undefined && (
        <BotForm
          bot={edit || undefined}
          close={() => set(undefined)}
          data={data}
          busy={busy}
          run={run}
        />
      )}
    </>
  );
}
export function Memory({ data, query, run, busy }: Props) {
  const [tab, change] = useState("全部"),
    [adding, add] = useState(false),
    [scope, select] = useState("team");
  const list =
    data.memories?.memories
      .filter(
        (m) =>
          (tab === "全部" || scopeNames[m.scope] === tab) &&
          match(query, m.content, m.tags, m.projectLabel, m.botId),
      )
      .sort((a, b) => Number(b.pinned) - Number(a.pinned)) || [];
  return (
    <>
      <div className="heading">
        <h1>团队记忆</h1>
        <Action primary icon={<Plus size={16} />} onClick={() => add(true)}>
          新增记忆
        </Action>
      </div>
      <Tabs
        items={["全部", ...Object.values(scopeNames)]}
        active={tab}
        change={change}
      />
      <div className="cards">
        {list.map((m) => {
          const path = "memories/" + urlId(m.id);
          return (
            <article className="sheet" key={m.id}>
              <h3>
                {m.pinned && <Pin size={15} />} {scopeNames[m.scope]} ·{" "}
                {m.projectLabel || m.botId || "共享记忆"}
              </h3>
              <p>{m.content}</p>
              <small>{m.tags.join(" · ")}</small>
              <div className="actions">
                <button
                  className="danger"
                  onClick={() => {
                    if (confirm("确认删除记忆？"))
                      void run(() => api(path, undefined, "DELETE"), "已删除");
                  }}
                >
                  删除
                </button>
                <Action
                  onClick={() =>
                    run(
                      () => api(path, { pinned: !m.pinned }, "PATCH"),
                      "已更新",
                    )
                  }
                >
                  {m.pinned ? "取消置顶" : "置顶"}
                </Action>
              </div>
            </article>
          );
        })}
      </div>
      {!list.length && <Empty>暂无记忆</Empty>}
      {adding && (
        <Modal title="新增记忆" close={() => add(false)}>
          <Form
            busy={busy}
            save={(f) =>
              run(async () => {
                await api("memories", {
                  ...Object.fromEntries(f),
                  scope,
                  pinned: f.has("pinned"),
                  mode: f.has("extract") ? "extract" : "manual",
                });
                add(false);
              }, "记忆已保存")
            }
          >
            <label>
              范围
              <select value={scope} onChange={(e) => select(e.target.value)}>
                {Object.entries(scopeNames).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {scope === "bot" && <BotSelect data={data} />}
            {scope === "project" && (
              <Field name="projectLabel" required label="项目名称" />
            )}
            <label>
              类型
              <select name="kind">
                <option value="static">长期偏好</option>
                <option value="dynamic">动态信息</option>
                <option value="lesson">经验教训</option>
              </select>
            </label>
            <Field name="content" label="内容" required area={6} />
            <Field name="tags" label="标签" />
            <label>
              <input type="checkbox" name="pinned" /> 置顶
            </label>
            <label>
              <input type="checkbox" name="extract" /> 自动提炼合并
            </label>
          </Form>
        </Modal>
      )}
    </>
  );
}
export function Market({ data, query, run, busy }: Props) {
  const [adding, add] = useState(false),
    [tab, change] = useState("全部同事");
  const list =
    data.marketplace?.packages.filter(
      (p) =>
        match(query, p.name, p.summary, p.department) &&
        (tab === "全部同事" || !!p.installedBotId),
    ) || [];
  const prs =
    data.marketplace?.experiencePrs.filter((p) =>
      match(query, p.packageName, p.summary),
    ) || [];
  return (
    <>
      <div className="heading">
        <h1>同事市场</h1>
        <Action primary onClick={() => add(true)}>
          打包发布
        </Action>
      </div>
      <Tabs
        items={["全部同事", "已安装", "经验提案"]}
        active={tab}
        change={change}
      />
      {tab === "经验提案" ? (
        <div className="cards">
          {prs.map((p) => (
            <article className="sheet" key={p.prId}>
              <h3>
                {p.packageName} · {p.status}
              </h3>
              <p>{p.summary}</p>
              {p.items.map((x) => (
                <p key={x.rawMemoryId}>{x.sanitizedContent}</p>
              ))}
              {p.status === "pending" && (
                <div className="actions">
                  {["reject", "merge"].map((d) => (
                    <Action
                      key={d}
                      onClick={() => {
                        if (confirm("确认处理该提案？"))
                          void run(
                            () =>
                              api(
                                "marketplace/experience-prs/" +
                                  urlId(p.prId) +
                                  "/review",
                                { decision: d },
                              ),
                            "提案已处理",
                          );
                      }}
                    >
                      {d === "reject" ? "驳回" : "合入并发布新版"}
                    </Action>
                  ))}
                </div>
              )}
            </article>
          ))}
          {!prs.length && <Empty />}
        </div>
      ) : (
        <div className="cards">
          {list.map((p) => {
            const id = urlId(p.packageId),
              bot = p.installedBotId;
            return (
              <article className="sheet" key={id}>
                <div className="flex gap-3 items-center">
                  <Avatar name={p.name} large />
                  <h3>{p.name}</h3>
                </div>
                <small>
                  {p.department} · {p.author} · v{p.latestVersion}
                </small>
                <p>{p.summary}</p>
                <small>{p.useCases?.join(" · ")}</small>
                <details>
                  <summary>版本记录</summary>
                  {p.versions.map((v) => (
                    <p key={v.version}>
                      {v.version}　{v.changelog}
                    </p>
                  ))}
                </details>
                <div className="actions">
                  {bot ? (
                    <>
                      <button
                        className="link"
                        onClick={() =>
                          run(async () => {
                            const { bundle } = await api<{
                              bundle: { packageId: string; version: string };
                            }>(
                              "marketplace/export/" + urlId(bot),
                              undefined,
                              "GET",
                            );
                            const link = document.createElement("a");
                            link.href = URL.createObjectURL(
                              new Blob([JSON.stringify(bundle, null, 2)], {
                                type: "application/json",
                              }),
                            );
                            link.download =
                              bundle.packageId +
                              "-v" +
                              bundle.version +
                              ".colleague.json";
                            link.click();
                            setTimeout(
                              () => URL.revokeObjectURL(link.href),
                              1000,
                            );
                          })
                        }
                      >
                        导出
                      </button>
                      <button
                        className="link"
                        onClick={() => {
                          if (confirm("确认提炼并提交脱敏经验提案？"))
                            void run(
                              () =>
                                api("marketplace/experience-prs", {
                                  botId: bot,
                                  useLlmSanitize: true,
                                }),
                              "提案已提交",
                            );
                        }}
                      >
                        提交经验
                      </button>
                      {p.hasUpdate ? (
                        <Action
                          onClick={() =>
                            run(
                              () =>
                                api("marketplace/upgrade/" + urlId(bot), {}),
                              "已升级",
                            )
                          }
                        >
                          升级
                        </Action>
                      ) : (
                        <small>已安装</small>
                      )}
                    </>
                  ) : (
                    <Action
                      primary
                      onClick={() =>
                        run(
                          () =>
                            api("marketplace/install", {
                              packageId: p.packageId,
                            }),
                          "已安装",
                        )
                      }
                    >
                      安装同事
                    </Action>
                  )}
                </div>
              </article>
            );
          })}
          {!list.length && <Empty />}
        </div>
      )}
      {adding && (
        <Modal title="打包发布 AI 同事" close={() => add(false)}>
          <Form
            busy={busy}
            submit="发布"
            save={(f) =>
              run(async () => {
                await api("marketplace/publish", {
                  ...Object.fromEntries(f),
                  includePersonalMemories: f.has("personal"),
                  useLlmSanitize: false,
                });
                add(false);
              }, "已发布")
            }
          >
            <BotSelect data={data} />
            <Field name="department" label="部门" required />
            <Field name="author" label="作者" required />
            <Field name="changelog" label="更新说明" area={3} />
            <label>
              <input name="personal" type="checkbox" />{" "}
              包含个人记忆，请先确认内容可共享
            </label>
          </Form>
        </Modal>
      )}
    </>
  );
}
export function Stream({ data, query, open, run }: Props) {
  const events = data.tasks
    .flatMap((t) => (t.steps || []).map((step) => ({ step, t })))
    .filter(({ step, t }) => match(query, step.title, title(t), step.botId))
    .sort((a, b) => b.step.ts.localeCompare(a.step.ts));
  return (
    <>
      <div className="heading">
        <h1>执行动态</h1>
        <Action
          onClick={() => {
            if (confirm("探测成功后会自动恢复暂停的任务，确定继续？"))
              void run(() => api("health/probe", {}), "探测已完成");
          }}
        >
          探测服务
        </Action>
      </div>
      <div className="sheet">
        {events.slice(0, 200).map(({ step: s, t }) => (
          <button
            className="event"
            key={t.taskId + s.id}
            onClick={() => open(t.taskId)}
          >
            <Activity
              size={18}
              color={s.status === "error" ? "#d34545" : "#6f6f76"}
            />
            <span className="min-w-0">
              <strong>{s.title}</strong>
              <small className="block truncate">
                {title(t)} · {s.botId || "系统"}
              </small>
            </span>
            <time>{time(s.ts)}</time>
          </button>
        ))}
        {!events.length && <Empty />}
      </div>
    </>
  );
}
