import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Copy, Ellipsis, Pencil } from "lucide-react";
import { api, checkResponse, type Bot, type Data, type Project, type ProjectMember, type Run, type Task } from "./data";
import { Modal, FaceAvatarImg } from "./kit";
import { resolveBotAvatarUrl } from "./avatars";
import { DEFAULT_ACP_PRESETS, roles } from "./Resources";
import { extractBotLiveSnippet, resolveBotOfficeStatus } from "./OfficeView";
import { projectLabel, summarizeWorkspacePulse, loadRecord, SQUAD_PROJECTS_KEY, PROJECT_REPOS_KEY } from "./squads";

const migrated = "pi-workbench-projects-migrated";
export function legacyRoots(root?: string, projects: Project[] = []) {
  try {
    if (localStorage.getItem(migrated)) return [];
    const key = (dir: string) => dir.trim().replace(/\\/g, "/").replace(/(?:\/\.?)+$/, "").toLowerCase();
    const app = key(root || "");
    const dirs = [...Object.values(loadRecord(SQUAD_PROJECTS_KEY)), ...Object.keys(loadRecord(PROJECT_REPOS_KEY))];
    const seen = new Set([app, ...projects.map(p => key(p.rootPath))]);
    return dirs.filter(dir => {
      if (typeof dir !== "string" || !/^(?:[a-z]:[\\/]|\/)/i.test(dir)) return false;
      const path = key(dir);
      if (!path || seen.has(path) || /(^|\/)runtime-mirror$/.test(path)) return false;
      seen.add(path);
      return true;
    });
  } catch { return []; }
}
export function finishMigration() {
  try { localStorage.setItem(migrated, "1"); } catch { /* storage disabled */ }
}

export function ProjectMenu({ label, disabled, children }: {
  label: string; disabled?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const menu = panel.current!;
    const box = button.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, box.right - menu.offsetWidth)) + "px";
    menu.style.top = Math.max(8, box.bottom + 5 + menu.offsetHeight <= innerHeight
      ? box.bottom + 5 : box.top - menu.offsetHeight - 5) + "px";
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const close = () => setOpen(false);
    const outside = (e: Event) => {
      if (!menu.contains(e.target as Node) && !button.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);
  return <>
    <button ref={trigger} type="button" className="p-more" aria-label={label} title={label}
      aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      <Ellipsis/>
    </button>
    {open && createPortal(<div ref={panel} className="p-menu" role="menu" aria-label={label}
      onClick={e => { if ((e.target as Element).closest("button")) setOpen(false); }}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation(); setOpen(false); trigger.current?.focus();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(index + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
        }
      }}>{children}</div>, document.body)}
  </>;
}

export async function desktopFolder(projectId?: string) {
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const webview = (window as Window & { chrome?: { webview?: unknown } }).chrome?.webview;
  const status = local && !!webview && await api<{ backendMode: string; auth: { mode: string } }>(
    "auth/status", undefined, "GET",
  ).catch(() => undefined);
  if (!status || status.backendMode !== "go-hybrid" || status.auth?.mode !== "strict") {
    return { fallback: "当前环境无法打开桌面文件夹选择器，请输入服务所在电脑上的目录。" };
  }
  const path = projectId ? encodeURIComponent(projectId) + "/open-folder" : "pick-folder";
  const response = await fetch("/api/projects/" + path, {
    method: "POST", headers: { "X-Guse-Desktop": "webview" },
  });
  if (response.status === 403) return { fallback: "当前会话无权打开文件夹选择器，请手动输入本机目录。" };
  await checkResponse(response);
  return await response.json() as { rootPath?: string; fallback?: string };
}

export function ProjectForm({ create, hint, busy, run, submit, close }: {
  create: boolean; hint: string; busy: boolean; run: Run;
  submit: (dir: string, name?: string) => Promise<void>; close: () => void;
}) {
  const [dir, setDir] = useState("");
  const [note, setNote] = useState(hint);
  const [error, setError] = useState("");
  const pick = () => void run(async () => {
    try {
      setError("");
      const result = await desktopFolder();
      if (result.fallback) setNote(result.fallback);
      if (result.rootPath) setDir(result.rootPath);
    } catch (e) { setError((e as Error).message); }
  });
  return <Modal title={create ? "新建本地项目" : "关联本地项目"} close={close}>
    <form className="p-edit p-folder" onChange={() => setError("")} onSubmit={e => {
      e.preventDefault();
      const name = create ? String(new FormData(e.currentTarget).get("name")) : undefined;
      void run(async () => {
        try { await submit(dir, name); }
        catch (e) { setError((e as Error).message); }
      });
    }}>
      {note && <small>{note}</small>}
      <label>{create ? "父目录" : "本机绝对目录"}
        <input autoFocus name="dir" required placeholder="请输入本机绝对路径" value={dir} onChange={e => setDir(e.target.value)}/>
        {create && <button type="button" disabled={busy} onClick={pick}>选择目录</button>}
      </label>
      {create && <>
        <label>文件夹名<input name="name" required maxLength={255} placeholder="例如 my-app"/></label>
        <small>将在父目录下创建一个新文件夹并初始化项目团队。不会覆盖已有文件或文件夹。</small>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="button" onClick={close}>取消</button>
        <button className="primary" disabled={busy}>{create ? "创建项目" : "关联项目"}</button></div>
    </form>
  </Modal>;
}

export function removeProject(project: Project, data: Data, run: Run, removed: () => void) {
  if (!confirm(`移除「${project.name}」的关联？\n${project.rootPath}\n本地文件和历史任务将保留。`)) return;
  void run(async () => {
    const result = await api<{ projects: Project[] }>("projects/" + project.id, undefined, "DELETE");
    data.setProjects(result.projects);
    removed();
  }, "已解除关联，保留本地文件和历史任务");
}

export function Growth({ data, bot }: { data: Data; bot: Bot }) {
  const metric = data.telemetry?.leaderboard?.find(m => m.botId === bot.id);
  // Go reads the persisted events directly. Mirror the telemetry store until Node takes over.
  const events = data.telemetry?.events?.filter(e => e.botId === bot.id) || [];
  const baseline = (count: number, type: string) => Math.max(0, (count || 0) - events.filter(e => e.eventType === type).length);
  const xp = metric?.growth.xp ?? Math.max(0, Math.round(
    events.reduce((sum, e) => sum + (e.xpDelta || 0), 0) +
    baseline(bot.stats?.approved, "contract_fulfilled") * 30 +
    baseline(bot.stats?.rejected, "contract_rejected") * 6 +
    (data.memories?.memories.filter(m => m.scope === "bot" && m.botId === bot.id)
      .reduce((sum, m) => sum + 12 + 4 * (m.recallCount || 0), 0) || 0) +
    Math.max(0, (bot.creditScore - 100) * 2)));
  return <span className="p-growth">{metric?.growth.code || "L" + [0,60,180,400,800].filter(t => xp >= t).length} · {xp} EXP
    {bot.creditScore < 90 && <em>{bot.creditScore < 70 ? " 受限" : " 观察"}</em>}</span>;
}

export function OfficeRosterPanel({ data, selected, clear, enter, add }: {
  data: Data; selected: string; clear: () => void; enter: (project: Project) => void; add: () => void;
}) {
  const bot = data.bots.find(b => b.id === selected && b.enabled);
  const teams = data.projects.filter(p => !bot || p.members.some(m => m.botId === bot.id));
  return <section className="d-rsec">
    {bot ? <>
      <button className="d-rsec-link" onClick={clear}>‹ 返回团队概览</button>
      <div className="p-person">
        <FaceAvatarImg src={resolveBotAvatarUrl(bot)} fallback={bot.name[0]} />
        <span><strong>{bot.name}</strong><small>{roles[bot.role]} · {resolveBotOfficeStatus(bot, data.tasks).label}</small>
          <Growth data={data} bot={bot}/></span>
      </div>
      <p>{bot.description}</p>
      <p>信用 {bot.creditScore} 分 · 已完成 {bot.stats.completed} 项</p>
    </> : <p>点击楼层中的同事，查看能力、信用和成长记录。</p>}
    <div className="d-rsec-head">{bot ? "选择所属项目后派活" : "项目办公室"}</div>
    {teams.map(p => <button className="d-rsec-link" key={p.id} title={p.rootPath}
      onClick={() => enter(p)}>{projectLabel(p, data.projects)}</button>)}
    {!data.projects.length ? <button className="d-rsec-cta" disabled={data.backendMode === "go-only"} onClick={add}>关联本地项目</button>
      : !teams.length && <p>该同事还未加入项目，请选择项目并编辑团队。</p>}
  </section>;
}

export function ProjectPanel({ project, data, edit, select, selected, assign, history, memory, visit, run }: {
  project: Project; data: Data; edit: () => void; select: (id: string) => void;
  selected: string; assign: (bot: Bot) => void; history: () => void; memory: () => void;
  visit: (task: Task) => void; run: Run;
}) {
  const tasks = data.tasks.filter(t => t.projectId === project.id);
  const count = (...states: string[]) => tasks.filter(t => states.includes(t.status)).length;
  const team = data.bots.filter(b => project.members.some(m => m.botId === b.id));
  const locked = data.backendMode === "go-only";
  const person = data.bots.find(b => b.id === selected && project.members.some(m => m.botId === b.id));
  const status = person && resolveBotOfficeStatus(person, data.tasks, project.id);
  const member = project.members.find(m => m.botId === person?.id);
  const engine = member?.acpOverride ?? person?.backend;
  const identity = (bot: Bot, member: ProjectMember) => {
    const state = resolveBotOfficeStatus(bot, data.tasks, project.id);
    return <>
      <FaceAvatarImg src={resolveBotAvatarUrl(bot)} fallback={bot.name[0]} />
      <span><strong>{bot.name}</strong><small>{project.leadBotId === bot.id ? "优先领队 · " : member.reserve ? "候补 · " : ""}{member.roleInProject || roles[bot.role]} · {member.permission === "read-write" ? "可写" : "只读"} · {state.bubble || state.label}</small>
      <Growth data={data} bot={bot} /></span>
    </>;
  };
  if (person && status && member) return <section className="d-rsec">
    <button className="d-rsec-link" onClick={() => select("")}>‹ 返回项目概览</button>
    <div className="p-person">{identity(person, member)}</div>
    <p>{person.description}</p>
    <p>{project.name} · {engine?.type === "acp-stdio" ? engine.preset || "本地 ACP" : "Pi SDK"}</p>
    <p>信用 {person.creditScore} 分 · 已完成 {person.stats.completed} 项</p>
    {status.task ? <button className="d-rsec-link" onClick={() => visit(status.task!)}>
      {status.isDecision ? "去决策" : "查看任务"} · {status.taskText}</button> : <p>{status.taskText}</p>}
    {status.state === "work" && extractBotLiveSnippet(status) &&
      <p className="office-live-snippet">实时进展 · {extractBotLiveSnippet(status)}</p>}
    <button className="d-rsec-cta" disabled={locked || !person.enabled || project.directoryUnavailable} onClick={() => assign(person)}>向 TA 派活</button>
  </section>;
  const editLink = <button className="d-rsec-link" disabled={locked} onClick={edit}><Pencil size={12}/> 编辑</button>;
  return <>
    <section className="d-rsec p-overview">
      <div className="d-rsec-head">项目概览{editLink}</div>
      <strong>{project.name}</strong>
      <button className="p-path" disabled={!project.rootPath} title="复制目录" onClick={() => void run(() => navigator.clipboard.writeText(project.rootPath), "已复制目录")}>
        {project.rootPath || "项目目录缺失"} <Copy size={13}/>
      </button>
      <p>{project.git?.isGitRepo ? "Git · " + (project.git.branch || "未检出分支") : "未关联 Git"}</p>
      {project.git?.remoteUrl && <p>{project.git.remoteUrl}</p>}
      <p>负责人 · {project.ownerName || "未设置"}</p>
    </section>
    <section className="d-rsec">
      <div className="d-rsec-head">项目团队{editLink}</div>
      <p>{summarizeWorkspacePulse(data.tasks, team, count("IN_REVIEW"), project.id)}</p>
      {project.members.map(m => {
        const bot = data.bots.find(b => b.id === m.botId);
        return bot && <button key={bot.id} className="p-person" onClick={() => select(bot.id)}>{identity(bot,m)}</button>;
      })}
      {!project.members.length && <p>暂无成员，请编辑项目团队</p>}
    </section>
    <section className="d-rsec">
      <div className="d-rsec-head">项目动态</div>
      <div className="p-counts">
        <span>正在执行 <b>{count("RUNNING","PAUSED_INFRA","QUEUED")}</b></span>
        <span>等待决策 <b>{count("IN_REVIEW")}</b></span>
        <span>累计完成 <b>{count("DONE")}</b></span>
        <span>沉淀经验 <b>{data.memories?.memories.filter(m => m.projectId === project.id).length || 0}</b></span>
      </div>
    </section>
    <section className="d-rsec">
      <div className="d-rsec-head">快捷入口</div>
      <button className="d-rsec-link" onClick={memory}>项目知识</button>
      <button className="d-rsec-link" onClick={history}>协作记录</button>
    </section>
  </>;
}

export function ProjectEditor({ data, project, run, busy, close, removed }: {
  data: Data; project: Project; run: Run; busy: boolean; close: () => void; removed: () => void;
}) {
  const [members, set] = useState(project.members);
  const [lead, setLead] = useState(project.leadBotId || "");
  const leaders = data.bots.filter(b => b.enabled && b.creditScore >= 90 && b.supportedTaskTypes.includes("team-collab")
    && members.some(m => m.botId === b.id && !m.reserve));
  const leadBotId = leaders.some(b => b.id === lead) ? lead : "";
  const presets = data.acpPresets.length ? data.acpPresets : DEFAULT_ACP_PRESETS;
  const patch = (id: string, value: Partial<ProjectMember>) => set(ms => ms.map(m => m.botId === id ? {...m, ...value} : m));
  const apply = (info: FormData) => void run(async () => {
    const result = await api<{projects: Project[]}>("projects/" + project.id,
      {name:info.get("name"), ownerName:info.get("owner"), leadBotId, members}, "PATCH");
    data.setProjects(result.projects);
    close();
  }, "项目已保存");
  return <Modal title="编辑项目" wide close={close}>
    <form className="p-edit" onSubmit={e => {e.preventDefault();apply(new FormData(e.currentTarget));}}>
      <label>项目名称<input name="name" required defaultValue={project.name}/></label>
      <label>负责人<input name="owner" defaultValue={project.ownerName}/></label>
      <small>{project.rootPath}</small>
      <h3>项目团队</h3>
      <label>协作优先领队
        <select value={leadBotId} onChange={e => setLead(e.target.value)}>
          <option value="">自动选择</option>
          {leaders.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <small>自由协作优先安排合适的常驻成员，缺少相应能力时可调用项目内候补。指定派活和权限限制优先。</small>
      {data.bots.map(bot => {
        const member = members.find(m => m.botId === bot.id);
        return <div key={bot.id} className="p-row">
          <label><input type="checkbox" checked={!!member} disabled={!member && !bot.enabled}
            onChange={() => set(member ? members.filter(m => m !== member) : [...members, {botId:bot.id,permission:"read-only"}])}/>
            {bot.name}{!bot.enabled && "（停用）"}</label>
          {member && <>
            <select aria-label={bot.name+"权限"} value={member.permission} onChange={e => patch(bot.id,{permission:e.target.value as ProjectMember["permission"]})}>
              <option value="read-only">只读</option><option value="read-write">可写</option>
            </select>
            <select aria-label={bot.name+"项目引擎"} value={member.acpOverride?.preset || member.acpOverride?.type || ""}
              onChange={e => patch(bot.id,{acpOverride:!e.target.value ? undefined : e.target.value === "pi-sdk" ?
                {type:"pi-sdk"} : {type:"acp-stdio",preset:e.target.value}})}>
              <option value="">沿用全局引擎</option><option value="pi-sdk">Pi SDK</option>
              {presets.map(p => <option value={p.id} key={p.id}>{p.label}</option>)}
            </select>
            <div className="p-assignment">
              <input aria-label={bot.name+"项目职责"} maxLength={120} placeholder="项目职责（可选）"
                value={member.roleInProject || ""} onChange={e => patch(bot.id,{roleInProject:e.target.value})}/>
              <label><input type="checkbox" aria-label={bot.name+"候补"} checked={!!member.reserve}
                onChange={e => patch(bot.id,{reserve:e.target.checked})}/>候补</label>
            </div>
          </>}
        </div>;
      })}
      <small>只读任务仅开放 Pi 读取工具。通用 ACP 无法强制只读，请为只读角色选择 Pi SDK。</small>
      <div className="actions">
        <button type="button" className="danger mr-auto" disabled={busy} onClick={() => {
          removeProject(project, data, run, () => { removed(); close(); });
        }}>移除关联</button>
        <button disabled={busy} className="primary" type="submit">保存项目</button>
      </div>
    </form>
  </Modal>;
}
