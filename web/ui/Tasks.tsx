import { useState } from "react";
import {
  List,
  Columns3,
  SlidersHorizontal,
  Layers3,
  Clock3,
  CircleCheckBig,
  Loader,
  FileText,
  Users,
  Workflow,
  Code2,
  GitPullRequest,
  ChevronRight,
  ChevronLeft,
  ArrowUpDown,
  Plus,
} from "lucide-react";
import {
  api,
  modes,
  time,
  title,
  type Task,
  type Data,
  type Draft,
  type Run,
} from "./data";
import {
  Action,
  Avatar,
  Empty,
  Field,
  Form,
  Modal,
  Status,
  Tabs,
  field,
  Markdown,
} from "./kit";

const kinds = {
  "team-collab": Users,
  "prd-review": FileText,
  "rd-pipeline": Workflow,
  "code-and-verify": Code2,
  review: GitPullRequest,
};
const groups: Record<string, string[]> = {
  待处理: ["QUEUED"],
  执行中: ["RUNNING", "PAUSED_INFRA"],
  待验收: ["IN_REVIEW"],
  已完成: ["DONE"],
  异常: ["FAILED", "ABORTED"],
};
const metrics = [
  ["全部任务", Layers3, "#5169eb"],
  ["执行中", Loader, "#3187e8"],
  ["待验收", Clock3, "#e49427"],
  ["已完成", CircleCheckBig, "#1aad87"],
] as const;
function Members({ task: t, data }: { task: Task; data: Data }) {
  const ids = t.teamMembers?.length
    ? t.teamMembers
    : [
        t.activeBotId ||
          t.assignedBotId ||
          t.steps?.find((step) => step.botId)?.botId,
      ].filter((id): id is string => !!id);
  return (
    <span className="flex items-center min-w-0">
      {ids.slice(0, 3).map((id) => (
        <Avatar
          key={id}
          name={data.bots.find((b) => b.id === id)?.name || id}
        />
      ))}
      {ids.length > 3 && <small>+{ids.length - 3}</small>}
      {ids.length === 1 && (
        <span className="ml-2 truncate">
          {data.bots.find((b) => b.id === ids[0])?.name || ids[0]}
        </span>
      )}
      {!ids.length && (t.status === "QUEUED" ? "待分配" : "—")}
    </span>
  );
}
export function Board({
  data,
  query,
  open,
  create,
}: {
  data: Data;
  query: string;
  open: (id: string) => void;
  create: () => void;
}) {
  const [group, select] = useState("全部任务"),
    [mode, filter] = useState(""),
    [asc, sort] = useState(false),
    [page, jump] = useState(0);
  const [kanban, layout] = useState(
    localStorage.getItem("pi-workbench-layout") === "kanban",
  );
  const match = (t: Task, g: string) =>
    !groups[g] || groups[g].includes(t.status);
  const filtered = data.tasks
    .filter(
      (t) =>
        match(t, group) &&
        (!mode || mode === t.mode) &&
        [title(t), t.taskId, t.requirement, modes[t.mode]]
          .join(" ")
          .toLowerCase()
          .includes(query),
    )
    .sort((a, b) => (asc ? 1 : -1) * a.updatedAt.localeCompare(b.updatedAt));
  const last = Math.max(0, Math.ceil(filtered.length / 10) - 1),
    current = Math.min(page, last);
  function choose(g: string) {
    select(g);
    jump(0);
  }
  function toggle(on: boolean) {
    layout(on);
    localStorage.setItem("pi-workbench-layout", on ? "kanban" : "list");
  }
  function row(t: Task) {
    const Icon = kinds[t.mode];
    return (
      <button key={t.taskId} className="task" onClick={() => open(t.taskId)}>
        <span className="flex gap-3 items-center min-w-0">
          <span className={"kind " + t.mode}>
            <Icon size={18} />
          </span>
          <strong className="truncate">{title(t)}</strong>
        </span>
        <span className="mode">{modes[t.mode]}</span>
        <Members task={t} data={data} />
        <Status task={t} />
        <time>{time(t.updatedAt)}</time>
        <ChevronRight size={16} />
      </button>
    );
  }
  return (
    <>
      <div className="heading">
        <h1>任务中心</h1>
        <Action primary icon={<Plus size={18} />} onClick={create}>
          新建任务
        </Action>
      </div>
      <div className="metrics">
        {metrics.map(([name, Icon, color], i) => (
          <button
            key={name}
            onClick={() => choose(group === name ? "全部任务" : name)}
            style={{ "--tone": color } as React.CSSProperties}
          >
            <span>
              <Icon size={17} />
              {name}
            </span>
            <b>{data.tasks.filter((t) => match(t, name)).length}</b>
            <svg viewBox="0 0 140 74" aria-hidden="true">
              {Array.from({ length: 13 }, (_, k) => (
                <path
                  key={k}
                  d={`M0 ${70 + k} Q36 ${60 - k * 4} 69 ${46 + i * 5 + k * 1.6} T148 ${3 + k * 3 + i * 2}`}
                />
              ))}
            </svg>
          </button>
        ))}
      </div>
      <div className="toolbar">
        <Tabs
          items={["全部任务", ...Object.keys(groups)]}
          active={group}
          change={choose}
        />
        <div className="flex items-center gap-3">
          <label className="filter">
            <SlidersHorizontal size={15} />
            <select
              aria-label="任务类型"
              value={mode}
              onChange={(e) => {
                filter(e.target.value);
                jump(0);
              }}
            >
              <option value="">全部类型</option>
              {Object.entries(modes).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <div className="switch">
            {[List, Columns3].map((Icon, i) => (
              <button
                key={i}
                aria-label={i ? "看板视图" : "列表视图"}
                aria-pressed={kanban === !!i}
                onClick={() => toggle(!!i)}
              >
                <Icon size={17} />
              </button>
            ))}
          </div>
        </div>
      </div>
      {!filtered.length ? (
        <Empty>
          {data.sync !== "实时同步中"
            ? data.sync
            : query || mode || group !== "全部任务"
              ? "没有符合条件的任务"
              : "暂无任务，点击「新建任务」开始"}
        </Empty>
      ) : kanban ? (
        <div className="kanban">
          {Object.keys(groups)
            .filter((g) => g === group || group === "全部任务")
            .map((g) => {
              const list = filtered.filter((t) => match(t, g));
              return (
                <section key={g}>
                  <h3>
                    {g} · {list.length}
                  </h3>
                  {list.map(row)}
                  {!list.length && <Empty>暂无任务</Empty>}
                </section>
              );
            })}
        </div>
      ) : (
        <div className="sheet">
          <div className="task labels">
            <span>任务名称</span>
            <span>任务类型</span>
            <span>协作成员</span>
            <span>状态</span>
            <button
              className="flex gap-1 items-center"
              onClick={() => sort(!asc)}
            >
              更新时间 <ArrowUpDown size={13} />
            </button>
          </div>
          {filtered.slice(current * 10, current * 10 + 10).map(row)}
          <footer>
            共 {filtered.length} 条任务
            <div className="flex gap-2 items-center">
              <button
                aria-label="上一页"
                disabled={!current}
                onClick={() => jump(current - 1)}
              >
                <ChevronLeft />
              </button>
              {current + 1} / {last + 1}
              <button
                aria-label="下一页"
                disabled={current === last}
                onClick={() => jump(current + 1)}
              >
                <ChevronRight />
              </button>
            </div>
          </footer>
        </div>
      )}
    </>
  );
}

export function Create({
  draft,
  close,
  open,
  run,
  busy,
}: {
  draft: Draft;
  close: () => void;
  open: (id: string) => void;
  run: Run;
  busy: boolean;
}) {
  const [created, set] = useState("");
  const [mode, choose] = useState<string>(draft.mode || "team-collab");
  async function save(f: FormData) {
    let id = created;
    if (!id) {
      const result = await api<{ task: Task }>("tasks", {
        title: field(f, "title"),
        mode,
        requirement: field(f, "requirement"),
        requiredTags: field(f, "tags"),
        maxMembers: Number(f.get("members")),
        maxRounds: Number(f.get("rounds")),
        cwd: field(f, "cwd"),
        requireReview: f.has("review"),
        acceptanceCriteria: field(f, "criteria").split(/\r?\n/).filter(Boolean),
      });
      id = result.task.taskId;
      set(id);
    }
    if (draft.link) await api(draft.link, { taskId: id });
    close();
    open(id);
  }
  return (
    <Modal title={created ? "任务已创建" : "新建任务"} close={close}>
      <Form
        busy={busy}
        save={(f) => run(() => save(f))}
        submit={created ? "重试关联" : "创建任务"}
      >
        {created ? (
          <p>任务 {created} 已创建，等待关联原讨论。重试只会关联已有任务。</p>
        ) : (
          <>
            <Field
              name="title"
              label="任务名称"
              value={draft.title}
              placeholder="给任务起个名字"
            />
            <label>
              任务类型
              <select value={mode} onChange={(e) => choose(e.target.value)}>
                {Object.entries(modes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <Field
              name="requirement"
              label="任务需求 *"
              area={5}
              required
              value={draft.requirement}
              placeholder="描述目标、背景与预期交付物"
            />
            <Field
              name="criteria"
              label="验收标准"
              area={2}
              value={draft.acceptanceCriteria?.join("\n")}
              placeholder="每行一条"
            />
            <details open={!!draft.requiredTags?.length}>
              <summary>高级设置</summary>
              <Field
                name="tags"
                label="能力标签"
                value={draft.requiredTags?.join(", ")}
              />
              <div className="grid grid-cols-2 gap-3">
                <Field
                  name="members"
                  label="最大成员数"
                  type="number"
                  value={draft.maxMembers || 4}
                />
                <Field
                  name="rounds"
                  label="最大轮次"
                  type="number"
                  value={draft.maxRounds || 6}
                />
              </div>
              <Field name="cwd" label="工作目录" />
            </details>
            <label>
              <input type="checkbox" name="review" defaultChecked />{" "}
              交付前需要人工验收
            </label>
          </>
        )}
      </Form>
    </Modal>
  );
}

export function Detail({
  task: t,
  close,
  run,
  busy,
}: {
  task: Task;
  close: () => void;
  run: Run;
  busy: boolean;
}) {
  const [tab, change] = useState("交付结果"),
    [reject, set] = useState(false);
  const path = "tasks/" + encodeURIComponent(t.taskId);
  function act(action: string, body?: unknown) {
    return run(async () => {
      await api(
        path + (action ? "/" + action : ""),
        body,
        action ? "POST" : "DELETE",
      );
      set(false);
      if (!action) close();
    }, "操作成功");
  }
  const results = [
    ["工作总结", t.workSummary],
    ["评审报告", t.prdReport],
    ["研发计划", t.rdPlan],
    ["测试用例", t.qaTestcases],
    ["验证结果", t.verifyFeedback],
    ["实时输出", !t.workSummary && t.streamPreview],
  ].filter((x) => x[1]);
  const active = ["RUNNING", "QUEUED", "PAUSED_INFRA"].includes(t.status);
  return (
    <Modal wide title={title(t)} close={close}>
      <div className="flex flex-wrap gap-3 items-center mb-5">
        <Status task={t} />
        {modes[t.mode]}
        <small>
          {t.taskId} · {time(t.updatedAt)}
        </small>
      </div>
      {(t.error || t.pausedReason || t.breakerReason) && (
        <p className="warning">
          {t.error || t.pausedReason || t.breakerReason}
        </p>
      )}
      <Tabs
        items={["交付结果", "协作过程", "执行步骤", "任务信息"]}
        active={tab}
        change={change}
      />
      <div className="report">
        {tab === "交付结果" &&
          (results.length ? (
            results.map(([k, v]) => (
              <article key={String(k)}>
                <h3>{k}</h3>
                <Markdown text={String(v)} />
              </article>
            ))
          ) : (
            <Empty>{t.currentStage || "暂无交付结果"}</Empty>
          ))}
        {tab === "协作过程" &&
          (t.teamMessages?.length ? (
            t.teamMessages.map((m, i) => (
              <article key={i}>
                <h3>
                  {m.fromBotName} · 第 {m.round} 轮
                </h3>
                <p>{m.content || m.message}</p>
              </article>
            ))
          ) : (
            <Empty />
          ))}
        {tab === "执行步骤" &&
          (t.steps?.length ? (
            t.steps.map((step) => (
              <article key={step.id}>
                <small>
                  {time(step.ts)} · {step.status}
                </small>
                <h3>{step.title}</h3>
                <p>{step.detail}</p>
              </article>
            ))
          ) : (
            <Empty />
          ))}
        {tab === "任务信息" && (
          <>
            <h3>需求</h3>
            <p>{t.requirement}</p>
            <h3>验收标准</h3>
            <p>{t.acceptanceCriteria?.join("\n") || "未设置"}</p>
            <p>{t.reviewNote}</p>
            <h3>工作目录</h3>
            <p>{t.workspaceDir}</p>
            <p>{t.artifactDir}</p>
            {t.contract && (
              <details>
                <summary>任务合同</summary>
                <pre>{JSON.stringify(t.contract, null, 2)}</pre>
              </details>
            )}
            <details>
              <summary>审计记录</summary>
              <p>{t.auditLog.join("\n")}</p>
            </details>
          </>
        )}
      </div>
      {reject ? (
        <Form
          busy={busy}
          submit="确认打回"
          save={(f) => act("reject", { feedback: field(f, "note") })}
        >
          <Field name="note" area={2} required label="修改意见" />
        </Form>
      ) : (
        <div className="actions">
          {active ? (
            <Action
              onClick={() => {
                if (confirm("确定中止此任务？")) void act("abort");
              }}
            >
              中止任务
            </Action>
          ) : t.status === "IN_REVIEW" ? (
            <>
              <Action onClick={() => set(true)}>打回重做</Action>
              <Action
                primary
                onClick={() => act("approve", { note: "人工确认通过" })}
              >
                验收通过
              </Action>
            </>
          ) : (
            <>
              <Action
                onClick={() => {
                  if (confirm("确定删除这条任务记录？")) void act("");
                }}
              >
                删除任务
              </Action>
              <Action
                primary
                onClick={() => {
                  if (confirm("确认重新执行任务？")) void act("rerun");
                }}
              >
                重新执行
              </Action>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
