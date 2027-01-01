import { modes, taskStatusLabel, type Bot, type Task } from "./data";

export interface Squad {
  id: string;
  name: string;
  shortName: string;
  defaultMode: keyof typeof modes;
  defaultBudget: { maxMembers: number; maxRounds: number };
  members: Bot[];
}

export type DotTone = "decision" | "running" | "queued" | "done" | "error";

export const SQUAD_PROJECTS_KEY = "pi-workbench-squad-projects";
export const PROJECT_REPOS_KEY = "pi-workbench-project-repos";

interface SquadSpec {
  id: string;
  name: string;
  shortName: string;
  roles: readonly string[];
  defaultMode: keyof typeof modes;
  minMembers: number;
  rounds: number;
  fallback?: boolean;
}

const SQUAD_SPECS: readonly SquadSpec[] = [
  {
    id: "squad-prd-rd-qa",
    name: "产研测小队",
    shortName: "产研测",
    roles: ["prd-reviewer", "rd-planner", "qa-designer"],
    defaultMode: "rd-pipeline",
    minMembers: 3,
    rounds: 6,
  },
  {
    id: "squad-dev-verify",
    name: "研发交付小队",
    shortName: "研发交付",
    roles: ["coder", "verifier"],
    defaultMode: "code-and-verify",
    minMembers: 2,
    rounds: 6,
  },
  {
    id: "squad-code-audit",
    name: "代码审查小队",
    shortName: "代码审查",
    roles: ["reviewer"],
    defaultMode: "review",
    minMembers: 2,
    rounds: 4,
  },
  {
    id: "squad-specialists",
    name: "专项协作小队",
    shortName: "专项协作",
    roles: ["specialist"],
    defaultMode: "team-collab",
    minMembers: 2,
    rounds: 6,
    fallback: true,
  },
];

export function deriveSquads(bots: Bot[]): Squad[] {
  const enabled = bots.filter((b) => b.enabled);
  const assigned = new Set<string>();
  const groups = new Map<string, Bot[]>();

  for (const spec of SQUAD_SPECS) {
    if (spec.fallback) continue;
    const members = enabled.filter((b) => {
      if (assigned.has(b.id) || !spec.roles.includes(b.role)) return false;
      assigned.add(b.id);
      return true;
    });
    groups.set(spec.id, members);
  }

  for (const spec of SQUAD_SPECS) {
    if (!spec.fallback) continue;
    const members = enabled.filter((b) => !assigned.has(b.id));
    for (const b of members) assigned.add(b.id);
    groups.set(spec.id, members);
  }

  return SQUAD_SPECS.map((spec) => {
    const members = groups.get(spec.id) || [];
    return {
      id: spec.id,
      name: spec.name,
      shortName: spec.shortName,
      defaultMode: spec.defaultMode,
      defaultBudget: {
        maxMembers: Math.max(spec.minMembers, members.length),
        maxRounds: spec.rounds,
      },
      members,
    };
  }).filter((squad) => squad.members.length >= 1);
}

const MODE_FALLBACK_SQUAD: Record<keyof typeof modes, string> = {
  "prd-review": "squad-prd-rd-qa",
  "rd-pipeline": "squad-prd-rd-qa",
  "team-collab": "squad-prd-rd-qa",
  "code-and-verify": "squad-dev-verify",
  review: "squad-code-audit",
};

export function inferTaskSquad(task: Task, squads: Squad[]): Squad | undefined {
  if (!squads.length) return undefined;
  const ids = [
    task.leadBotId,
    task.activeBotId,
    task.assignedBotId,
    ...(task.teamMembers || []),
    ...(task.steps || []).map((s) => s.botId),
  ].filter((id): id is string => !!id);
  const uniqueIds = new Set(ids);

  let best: Squad | undefined;
  let bestCount = 0;
  for (const squad of squads) {
    let hits = 0;
    for (const m of squad.members) {
      if (uniqueIds.has(m.id)) hits++;
    }
    if (hits > bestCount) {
      best = squad;
      bestCount = hits;
    }
  }
  if (best) return best;

  const fallbackId = MODE_FALLBACK_SQUAD[task.mode];
  return squads.find((s) => s.id === fallbackId) || squads[0];
}

export const isDecisionTask = (t: Task) => t.status === "IN_REVIEW";

export const isRunningTask = (t: Task) =>
  t.status === "RUNNING" ||
  t.status === "QUEUED" ||
  t.status === "PAUSED_INFRA";

const runningWeight = (t: Task) => {
  if (t.status === "RUNNING") return 0;
  if (t.status === "QUEUED") return 1;
  return 2;
};

export function sortRunningTasks(tasks: Task[]): Task[] {
  return tasks
    .filter(isRunningTask)
    .sort((a, b) => {
      const diff = runningWeight(a) - runningWeight(b);
      if (diff !== 0) return diff;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export const isActiveTask = (t: Task) =>
  t.status === "IN_REVIEW" || isRunningTask(t);

const activeWeight = (t: Task) => {
  if (t.status === "IN_REVIEW") return 0;
  if (t.status === "RUNNING") return 1;
  return 2;
};

export function sortActiveTasks(tasks: Task[]): Task[] {
  return tasks
    .filter(isActiveTask)
    .sort((a, b) => {
      const diff = activeWeight(a) - activeWeight(b);
      if (diff !== 0) return diff;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
}

export function taskDotTone(t: Task): DotTone {
  switch (t.status) {
    case "IN_REVIEW":
      return "decision";
    case "RUNNING":
      return "running";
    case "QUEUED":
    case "PAUSED_INFRA":
      return "queued";
    case "DONE":
      return "done";
    case "FAILED":
    case "ABORTED":
      return "error";
  }
}

export function taskShortStatus(t: Task): string {
  return taskStatusLabel(t);
}

const ACP_PRESET_LABELS: Record<string, string> = {
  "codex-acp": "Codex CLI",
  "agy-acp": "Antigravity",
  "claude-acp": "Claude Code",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  "pi-acp": "Pi CLI",
  mock: "Mock 演练",
  custom: "自定义 ACP",
};

export function engineLabel(type?: string, preset?: string): string {
  const t = type || "pi-sdk";
  if (t === "acp-stdio") {
    if (preset && ACP_PRESET_LABELS[preset]) return ACP_PRESET_LABELS[preset];
    return preset && preset !== "custom" ? preset : "本地 ACP";
  }
  if (t === "pi-remote") return "远程引擎";
  return "内置引擎";
}

export function summarizeBotTools(tools: string[]): string {
  const labels: string[] = [];
  if (tools.some((x) => x === "edit" || x === "write")) {
    labels.push("文件编辑");
  }
  if (tools.some((x) => x === "bash")) {
    labels.push("命令执行");
  }
  if (!labels.length || tools.some((x) => ["read", "grep", "find", "ls"].includes(x))) {
    labels.unshift("只读查看");
  }
  return [...new Set(labels)].join("、");
}

export function summarizeSquadEnginesShort(
  squad: Squad | undefined,
): string {
  const engines = [
    ...new Set(
      (squad?.members || []).map((b) =>
        engineLabel(b.backend?.type, b.backend?.preset),
      ),
    ),
  ];
  return engines.length ? engines.join(" · ") : "内置引擎";
}

export function summarizeSquadEngines(
  squad: Squad | undefined,
  service?: { model?: string; primaryModel?: string },
): string {
  const engines = [
    ...new Set(
      (squad?.members || []).map((b) =>
        engineLabel(b.backend?.type, b.backend?.preset),
      ),
    ),
  ];
  const label = engines.length ? engines.join(" · ") : "内置引擎";
  const rawModel = (service?.model || service?.primaryModel || "").trim();
  const model = rawModel && rawModel !== "/" ? rawModel : "";
  return model ? `${label} · ${model}` : label;
}

export function summarizeWorkspacePulse(
  tasks: Task[],
  bots: Bot[],
  approvalCount: number,
): string {
  const enabledIds = new Set(bots.filter((b) => b.enabled).map((b) => b.id));
  const runningBots = new Set(
    tasks
      .filter((t) => t.status === "RUNNING")
      .map((t) => t.activeBotId || t.assignedBotId)
      .filter((id): id is string => !!id && enabledIds.has(id)),
  );
  const runningCount = tasks.filter((t) => t.status === "RUNNING").length;
  const pausedCount = tasks.filter((t) => t.status === "PAUSED_INFRA").length;
  const parts: string[] = [];
  if (runningBots.size > 0) {
    parts.push(`${runningBots.size} 位同事执行中`);
  } else if (runningCount > 0) {
    parts.push(`${runningCount} 项任务执行中`);
  } else {
    parts.push("全部同事空闲");
  }
  if (pausedCount > 0) parts.push(`${pausedCount} 项已暂停`);
  if (approvalCount > 0) {
    parts.push(`${approvalCount} 项等你决策`);
  } else if (runningCount === 0 && pausedCount === 0) {
    return "全部同事空闲，暂无待处理事项";
  }
  return parts.join(" · ");
}

export function projectName(dir?: string): string {
  return dir?.split(/[\\/]/).filter(Boolean).pop() || "未指定";
}

export function loadRecord(key: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function saveRecord(key: string, map: Record<string, string>): void {
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // 隐私模式或存储受限时忽略持久化失败
  }
}

export function humanizeIssue(raw?: string): string {
  const s = (raw || "").trim();
  if (!s) return "";
  if (
    /没有启用的\s*Bot|匹配能力标签|能力标签|no enabled bot/i.test(s)
  ) {
    return "当前没有启用的同事匹配该任务需求，建议在「AI 同事」中启用或新增对应角色，或调整需求后重试";
  }
  if (/无人认领|unassigned|no candidate/i.test(s)) {
    return "当前暂无合适同事接单，可手动指派或补充团队角色";
  }
  if (/interrupted|aborted|中断/i.test(s)) {
    return "执行已中断，可查看执行明细确认进展后重新派发";
  }
  if (/timeout|超时/i.test(s)) {
    return "执行超时已暂停，建议确认通道状态后重试";
  }
  if (/502|ECONNREFUSED|连接失败/i.test(s)) {
    return "服务连接暂时异常，请确认通道恢复后重试";
  }
  return s
    .replace(/\s*\[[^\]]+\]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isArbitrationTask(t: Task): boolean {
  return (
    t.status === "IN_REVIEW" &&
    (t.currentStage === "needs_arbitration" || !!t.breakerReason?.trim())
  );
}

export function summarizeTaskOneLiner(
  t: Task,
  actorName: string,
  squadName?: string,
): string {
  const who = actorName || squadName || "团队";
  if (t.status === "IN_REVIEW") {
    if (isArbitrationTask(t)) {
      return (
        humanizeIssue(t.breakerReason || t.error || t.pausedReason) ||
        "任务已暂停，等你决定直接通过或打回重做"
      );
    }
    return `${who} 已完成阶段产出，等你核对验收通过或提出修改`;
  }
  if (t.status === "RUNNING") {
    return `${who} 正在执行（${modes[t.mode]}），实时同步进展中`;
  }
  if (t.status === "QUEUED") {
    return `任务已入队，等待 ${squadName || "小队"} 空闲同事认领`;
  }
  if (t.status === "PAUSED_INFRA") {
    return (
      humanizeIssue(t.pausedReason || t.error) ||
      "通道波动已暂停，恢复后自动继续"
    );
  }
  if (t.status === "DONE") {
    return `${squadName || who} 已完成交付并验收通过`;
  }
  return (
    humanizeIssue(t.error || t.breakerReason) ||
    (t.status === "ABORTED" ? "任务已中止" : "执行失败，可查看明细后重试")
  );
}

export function isPseudoWorkSummary(t: Task): boolean {
  const summary = (t.workSummary || "").trim();
  if (!summary) return true;
  const reasons = [t.breakerReason, t.error, t.pausedReason]
    .map((x) => (x || "").trim())
    .filter(Boolean);
  if (reasons.some((r) => r === summary)) return true;
  if (
    t.currentStage === "needs_arbitration" &&
    /没有启用的\s*Bot|匹配能力标签|无人认领/i.test(summary)
  ) {
    return true;
  }
  return false;
}

export function summarizeSquadStatus(
  squad: Squad,
  allSquads: Squad[],
  tasks: Task[],
  formatTime: (s: string) => string,
): { summary: string; activeTasks: Task[]; latestDone?: Task } {
  const ownTasks = tasks.filter((t) => inferTaskSquad(t, allSquads)?.id === squad.id);
  const active = sortActiveTasks(ownTasks);
  const runningIds = new Set(
    ownTasks
      .filter((t) => t.status === "RUNNING")
      .map((t) => t.activeBotId || t.assignedBotId)
      .filter((id): id is string => !!id),
  );
  const busyCount = squad.members.filter((m) => runningIds.has(m.id)).length;
  const done = ownTasks
    .filter((t) => t.status === "DONE")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const latestDone = done[0];
  const memberPart =
    busyCount > 0
      ? `${busyCount}/${squad.members.length} 位成员执行中`
      : latestDone
        ? `${squad.members.length} 位成员全部空闲`
        : `${squad.members.length} 位成员已就绪`;
  const pendingPart = active.length > 0 ? ` · ${active.length} 项待处理` : "";
  const deliveryPart = latestDone
    ? ` · 累计交付 ${done.length} 项，最近完成于 ${formatTime(latestDone.updatedAt)}`
    : " · 暂无历史交付，可直接派发首个目标";
  return {
    summary: `${memberPart}${pendingPart}${deliveryPart}`,
    activeTasks: active,
    latestDone,
  };
}

function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  return code > 0x7f ? 2 : 1;
}

function visualWidth(str: string): number {
  let w = 0;
  for (const ch of str) w += charWidth(ch);
  return w;
}

function truncateTailByWidth(str: string, maxCols: number): string {
  let w = 0;
  let out = "";
  for (const ch of str) {
    const cw = charWidth(ch);
    if (w + cw > maxCols) break;
    out += ch;
    w += cw;
  }
  return out;
}

export function botShortName(name: string): string {
  let s = (name || "").trim();
  if (!s) return "助手";
  const stripped = s.replace(/\s*(?:bot|助手)$/i, "").trim();
  if (stripped.length >= 2) s = stripped;
  const parts = s.split(/[与及和、/]/);
  if (parts.length > 1 && s.length > 6 && parts[0].trim().length >= 3) {
    s = parts[0].trim();
  }
  s = s
    .replace(/测试用例拆解/g, "测试")
    .replace(/任务拆解/g, "拆解")
    .replace(/安全合规/g, "安全")
    .replace(/审计官/g, "审计")
    .replace(/仓库管理/g, "仓库")
    .replace(/^(?:只读|独立)(?=.{4,})/, "")
    .replace(/\s+/g, " ")
    .trim();
  return s || name.trim();
}

export function avatarToneIndex(name: string): number {
  const s = (name || "").trim();
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return hash % 5;
}

export function middleEllipsisPath(rawPath?: string, maxCols = 24): string {
  const clean = (rawPath || "").trim();
  if (!clean) return "未指定";
  if (visualWidth(clean) <= maxCols) return clean;
  const sep = clean.includes("\\") ? "\\" : "/";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length >= 2) {
    const hasLeadingSlash = clean.startsWith("/");
    const head = hasLeadingSlash ? "/" + parts[0] : parts[0];
    const tail = parts[parts.length - 1];
    const candidate = `${head}${sep}…${sep}${tail}`;
    if (visualWidth(candidate) <= maxCols + 2) return candidate;
    if (visualWidth(tail) <= maxCols - 2) return `…${sep}${tail}`;
  }
  const budget = Math.max(8, maxCols - 1);
  const headCols = Math.ceil(budget * 0.45);
  const tailCols = Math.floor(budget * 0.55);
  const head = truncateTailByWidth(clean, headCols);
  const reversed = [...clean].reverse().join("");
  const tailRev = truncateTailByWidth(reversed, tailCols);
  const tail = [...tailRev].reverse().join("");
  return `${head}…${tail}`;
}
