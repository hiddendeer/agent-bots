import { useState, type CSSProperties } from "react";
import {
  FileText,
  Users,
  Workflow,
  Code2,
  GitPullRequest,
  ChevronRight,
  ChevronLeft,
  ArrowUpDown,
  List,
  Columns3,
  SlidersHorizontal,
} from "lucide-react";
import {
  api,
  fullTime,
  modes,
  stepStatusLabel,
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
  Select,
  Status,
  Tabs,
  field,
  Markdown,
} from "./kit";
import { botShortName, humanizeIssue, isPseudoWorkSummary } from "./squads";
import { resolveBotAvatarUrl } from "./avatars";

const kinds = {
  "team-collab": Users,
  "prd-review": FileText,
  "rd-pipeline": Workflow,
  "code-and-verify": Code2,
  review: GitPullRequest,
};
const groups: Record<string, string[]> = {
  进行中: ["RUNNING", "QUEUED", "PAUSED_INFRA"],
  待验收: ["IN_REVIEW"],
  已完成: ["DONE"],
  异常: ["FAILED", "ABORTED"],
};
function taskMemberIds(t: Task): string[] {
  const raw = t.teamMembers?.length
    ? t.teamMembers
    : [
        t.activeBotId ||
          t.assignedBotId ||
          t.steps?.find((step) => step.botId)?.botId,
      ].filter((id): id is string => !!id);
  return [...new Set(raw)];
}
function Members({ task: t, data }: { task: Task; data: Data }) {
  const ids = taskMemberIds(t);
  return (
    <span className="flex items-center min-w-0">
      {ids.slice(0, 3).map((id) => {
        const bot = data.bots.find((b) => b.id === id);
        return (
          <Avatar
            key={id}
            name={bot?.name || id}
            src={bot ? resolveBotAvatarUrl(bot) : undefined}
          />
        );
      })}
      {ids.length > 3 && <small>+{ids.length - 3}</small>}
      {ids.length === 1 && (() => {
        const fullName = data.bots.find((b) => b.id === ids[0])?.name || ids[0];
        return (
          <span className="ml-2 truncate" title={fullName}>
            {botShortName(fullName)}
          </span>
        );
      })()}
      {!ids.length && (t.status === "QUEUED" ? "待分配" : "未认领")}
    </span>
  );
}
export function Board({
  data,
  query,
  open,
}: {
  data: Data;
  query: string;
  open: (id: string) => void;
}) {
  const [group, select] = useState("全部"),
    [mode, filter] = useState(""),
    [asc, sort] = useState(false),
    [page, jump] = useState(0),
    [showEmptyCols, setShowEmptyCols] = useState(false);
  const [kanban, layout] = useState(
    localStorage.getItem("pi-workbench-layout") !== "list",
  );
  const match = (t: Task, g: string) =>
    !groups[g] || groups[g].includes(t.status);
  const baseTasks = data.tasks.filter(
    (t) =>
      (!mode || mode === t.mode) &&
      [title(t), t.taskId, t.requirement, modes[t.mode]]
        .join(" ")
        .toLowerCase()
        .includes(query),
  );
  const filtered = baseTasks
    .filter((t) => match(t, group))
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
          <strong className="truncate" title={title(t)}>
            {title(t)}
          </strong>
        </span>
        <span className="mode">{modes[t.mode]}</span>
        <Members task={t} data={data} />
        <Status task={t} />
        <time dateTime={t.updatedAt} title={fullTime(t.updatedAt)}>
          {time(t.updatedAt)}
        </time>
        <ChevronRight size={16} />
      </button>
    );
  }
  function kanbanCard(t: Task) {
    const ids = taskMemberIds(t);
    const names = ids.map((id) => data.bots.find((b) => b.id === id)?.name || id);
    const metaText = names.length
      ? names.slice(0, 2).join("、") +
        (names.length > 2 ? ` +${names.length - 2}` : "")
      : `${modes[t.mode]} · ${t.status === "QUEUED" ? "待分配" : "未认领"}`;
    return (
      <button
        key={t.taskId}
        className="task k-card"
        onClick={() => open(t.taskId)}
      >
        <strong className="k-title" title={title(t)}>
          {title(t)}
        </strong>
        <span className="k-meta" title={metaText}>
          {metaText}
        </span>
        <div className="k-foot">
          <Status task={t} />
          <time dateTime={t.updatedAt} title={fullTime(t.updatedAt)}>
            {time(t.updatedAt)}
          </time>
        </div>
      </button>
    );
  }
  const allGroupNames = Object.keys(groups);
  const selectedCols =
    group === "全部" ? allGroupNames : allGroupNames.filter((g) => g === group);
  const colBuckets = selectedCols.map((g) => ({
    name: g,
    list: filtered.filter((t) => match(t, g)),
  }));
  const nonEmptyCols = colBuckets.filter((c) => c.list.length > 0);
  const emptyCols = colBuckets.filter((c) => c.list.length === 0);
  const visibleCols =
    group === "全部" && !showEmptyCols && nonEmptyCols.length > 0
      ? nonEmptyCols
      : colBuckets;
  const tabNames = ["全部", ...allGroupNames];
  return (
    <>
      <div className="heading">
        <h1>任务中心</h1>
      </div>
      <div className="toolbar">
        <div className="tabs" role="tablist" aria-label="任务状态筛选">
          {tabNames.map((name) => {
            const count =
              name === "全部"
                ? baseTasks.length
                : baseTasks.filter((t) => match(t, name)).length;
            return (
              <button
                key={name}
                type="button"
                aria-pressed={group === name}
                onClick={() => choose(name)}
              >
                {name}
                <small>{count}</small>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-3">
          <Select
            variant="field"
            className="filter-select"
            ariaLabel="任务类型"
            icon={<SlidersHorizontal size={14} />}
            value={mode}
            onChange={(next) => {
              filter(next);
              jump(0);
            }}
            options={[
              { value: "", label: "全部类型" },
              ...Object.entries(modes).map(([k, v]) => ({ value: k, label: v })),
            ]}
          />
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
            : query || mode || group !== "全部"
              ? "没有符合条件的任务"
              : "暂无任务，可在左侧点击「新建任务」开始"}
        </Empty>
      ) : kanban ? (
        <>
          {group === "全部" && emptyCols.length > 0 && (
            <div className="kanban-empty-bar">
              <span>
                {showEmptyCols
                  ? "已显示全部列"
                  : `已隐藏空列：${emptyCols.map((c) => `${c.name} 0`).join(" · ")}`}
              </span>
              <button
                type="button"
                className="kanban-empty-toggle"
                onClick={() => setShowEmptyCols((v) => !v)}
              >
                {showEmptyCols ? "隐藏空列" : "显示空列"}
              </button>
            </div>
          )}
          <div
            className="kanban"
            style={
              { "--kanban-cols": visibleCols.length } as CSSProperties
            }
          >
            {visibleCols.map(({ name: g, list }) => (
              <section key={g}>
                <h3>
                  {g} · {list.length}
                </h3>
                {list.map(kanbanCard)}
                {!list.length && <Empty>暂无任务</Empty>}
              </section>
            ))}
          </div>
        </>
      ) : (
        <div className="sheet task-sheet">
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
          <div className={"task-rows" + (last > 0 ? " paged" : "")}>
            {filtered.slice(current * 10, current * 10 + 10).map(row)}
          </div>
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
  // 同一弹窗的网络重试复用键，重新打开手动建单时生成新键。
  const [idempotencyKey] = useState(() =>
    draft.sourceLobby
      ? `lobby:${draft.sourceLobby.topicId}:${draft.sourceLobby.messageId}`
      : crypto.getRandomValues(new Uint32Array(4)).join("-"),
  );
  const [mode, choose] = useState<string>(draft.mode || "team-collab");
  async function save(f: FormData) {
    const result = await api<{ task: Task }>("tasks", {
      idempotencyKey,
      sourceLobby: draft.sourceLobby,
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
    close();
    open(result.task.taskId);
  }
  return (
    <Modal title="新建任务" close={close}>
      <Form busy={busy} save={(f) => run(() => save(f))} submit="创建任务">
        <Field
          name="title"
          label="任务名称"
          value={draft.title}
          placeholder="给任务起个名字"
        />
        <div className="form-field">
          <span className="form-label">任务类型</span>
          <Select
            variant="field"
            ariaLabel="任务类型"
            value={mode}
            onChange={choose}
            options={Object.entries(modes).map(([k, v]) => ({
              value: k,
              label: v,
            }))}
          />
        </div>
        <Field
          name="requirement"
          label="任务需求 *"
          area={4}
          required
          value={draft.requirement}
          placeholder="描述目标、背景与预期交付物"
        />
        <details
          className="form-advanced"
          open={
            !!draft.requiredTags?.length || !!draft.acceptanceCriteria?.length
          }
        >
          <summary>高级设置</summary>
          <Field
            name="criteria"
            label="验收标准"
            area={2}
            value={draft.acceptanceCriteria?.join("\n")}
            placeholder="每行一条"
          />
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
          <Field name="cwd" label="工作目录" value={draft.cwd} />
          <label>
            <input type="checkbox" name="review" defaultChecked />{" "}
            交付前需要人工验收
          </label>
        </details>
      </Form>
    </Modal>
  );
}

export function Detail({
  task: t,
  data,
  close,
  run,
  busy,
}: {
  task: Task;
  data: Data;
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
  const realSummary = !isPseudoWorkSummary(t) ? t.workSummary : "";
  const results = [
    ["工作总结", realSummary],
    ["评审报告", t.prdReport],
    ["研发计划", t.rdPlan],
    ["测试用例", t.qaTestcases],
    ["验证结果", t.verifyFeedback],
    ["实时输出", !realSummary && t.streamPreview],
  ].filter((x) => x[1]);
  const active = ["RUNNING", "QUEUED", "PAUSED_INFRA"].includes(t.status);
  const issueText = humanizeIssue(t.error || t.pausedReason || t.breakerReason);
  const botName = (id?: string) =>
    id ? data.bots.find((b) => b.id === id)?.name || id : "系统";
  return (
    <Modal wide title={title(t)} close={close}>
      <div className="flex flex-wrap gap-3 items-center mb-5">
        <Status task={t} />
        {modes[t.mode]}
        <time dateTime={t.updatedAt} title={fullTime(t.updatedAt)}>
          {time(t.updatedAt)}
        </time>
      </div>
      {issueText && <p className="warning">{issueText}</p>}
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
            <Empty>暂无交付结果</Empty>
          ))}
        {tab === "协作过程" &&
          (t.teamMessages?.length ? (
            t.teamMessages.map((m, i) => {
              const bot = data.bots.find(
                (b) => b.id === m.fromBotId || b.name === m.fromBotName,
              );
              return (
                <article key={i}>
                  <h3 className="flex items-center gap-2">
                    <Avatar
                      name={m.fromBotName}
                      src={bot ? resolveBotAvatarUrl(bot) : undefined}
                    />
                    <span>
                      {m.fromBotName} · 第 {m.round} 轮
                    </span>
                  </h3>
                  <Markdown text={m.content || m.message || ""} />
                </article>
              );
            })
          ) : (
            <Empty>暂无协作讨论</Empty>
          ))}
        {tab === "执行步骤" &&
          (t.steps?.length ? (
            t.steps.map((step) => (
              <article key={step.id}>
                <small>
                  <time dateTime={step.ts} title={fullTime(step.ts)}>
                    {time(step.ts)}
                  </time>{" "}
                  · {botName(step.botId)} · {stepStatusLabel(step.status)}
                </small>
                <h3>{step.title}</h3>
                {step.detail && <p>{step.detail}</p>}
              </article>
            ))
          ) : (
            <Empty>暂无执行步骤</Empty>
          ))}
        {tab === "任务信息" && (
          <>
            <h3>需求</h3>
            <p>{t.requirement}</p>
            <details className="detail-tech-fold">
              <summary>
                验收标准
                {t.acceptanceCriteria?.length
                  ? `（${t.acceptanceCriteria.length} 条）`
                  : ""}
              </summary>
              <p>{t.acceptanceCriteria?.join("\n") || "未设置"}</p>
            </details>
            {t.reviewNote && <p>{t.reviewNote}</p>}
            <details className="detail-tech-fold">
              <summary>技术与审计明细</summary>
              <p>任务编号：{t.taskId}</p>
              {t.workspaceDir && <p>工作目录：{t.workspaceDir}</p>}
              {t.artifactDir && <p>产物目录：{t.artifactDir}</p>}
              {t.contract && (
                <pre>{JSON.stringify(t.contract, null, 2)}</pre>
              )}
              {!!t.auditLog.length && <p>{t.auditLog.join("\n")}</p>}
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
              className="danger"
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
                className="danger"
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
