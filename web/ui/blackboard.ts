import type { Bot, Project, Task } from "./data";
import { getBotDisplayTitle, getBotPersonaGuide, getUnifiedBotStatus } from "./personas";
import { inferTaskSquad, isArbitrationTask, type Squad } from "./squads";

export type BoardColumnId = "pending" | "active" | "decision" | "delivered" | "archived";

export interface BoardColumnMeta {
  id: Exclude<BoardColumnId, "archived">;
  label: string;
  dotColor: string;
  emptyHint: string;
}

export const BOARD_COLUMNS: readonly BoardColumnMeta[] = [
  { id: "pending", label: "待派活", dotColor: "#c9c6bf", emptyHint: "当前没有待派活的任务" },
  { id: "active", label: "执行中", dotColor: "#2563eb", emptyHint: "当前没有执行中的任务" },
  { id: "decision", label: "等你拍板", dotColor: "#e8a13a", emptyHint: "暂时没有等你拍板的事项" },
  { id: "delivered", label: "已交付", dotColor: "#1b7e48", emptyHint: "还没有已交付的任务" },
];

export const CONTRACT_STEPS = ["发布", "匹配", "授标", "执行", "验收"] as const;

export function classifyBoardColumn(task: Task): BoardColumnId {
  switch (task.status) {
    case "QUEUED":
      return "pending";
    case "RUNNING":
    case "PAUSED_INFRA":
      return "active";
    case "IN_REVIEW":
      return "decision";
    case "DONE":
      return "delivered";
    case "FAILED":
    case "ABORTED":
      return "archived";
  }
}

export function getCreditTierPlain(score: number): string {
  if (score >= 110) return "金牌";
  if (score >= 90) return "良好";
  if (score >= 70) return "观察期";
  return "限单";
}

export function deriveBotPassRate(bot: Bot): { rate: number | null; approved: number; rejected: number } {
  const approved = bot.stats?.approved || 0;
  const rejected = bot.stats?.rejected || 0;
  const total = approved + rejected;
  return {
    rate: total > 0 ? Math.round((approved / total) * 100) : null,
    approved,
    rejected,
  };
}

export interface ContractStageInfo {
  /** 0..5；5 表示五步全部打勾完成，其余值为当前进行中步骤索引 */
  stepIndex: number;
  label: string;
  tone: "default" | "warn" | "done" | "error";
  progressText: string;
  /** 仅用于展示步骤完成度（按五步阶段或真实步骤数推导），绝不编造虚假业务百分比 */
  barPct: number;
}

export function deriveContractStage(task: Task): ContractStageInfo {
  const hasDispatch = !!(task.adminDispatch || task.matchTrace?.length);
  const doneSteps = (task.steps || []).filter((s) => s.status === "done").length;
  const totalSteps = (task.steps || []).length;

  switch (task.status) {
    case "QUEUED":
      if (hasDispatch) {
        return {
          stepIndex: 2,
          label: "已匹配 · 等待授标",
          tone: "default",
          progressText: "匹配已完成，等待确认授标",
          barPct: 40,
        };
      }
      return {
        stepIndex: 1,
        label: "已发布 · 等待匹配",
        tone: "default",
        progressText: "等待黑板管理员匹配成员",
        barPct: 20,
      };
    case "RUNNING":
      return {
        stepIndex: 3,
        label: totalSteps > 0 ? `已授标 · 执行中（${doneSteps} 步）` : "已授标 · 执行中",
        tone: "default",
        progressText: totalSteps > 0 ? `已完成 ${doneSteps} 步，正在执行` : "成员正在执行中",
        barPct: 60,
      };
    case "PAUSED_INFRA":
      return {
        stepIndex: 3,
        label: "阻塞 · 通道暂停",
        tone: "warn",
        progressText: "外部通道异常暂停，不计违约",
        barPct: 60,
      };
    case "IN_REVIEW":
      if (isArbitrationTask(task)) {
        return {
          stepIndex: 3,
          label: "挂起 · 等你拍板",
          tone: "warn",
          progressText: "成员发起请示或遇到分歧，等你拍板",
          barPct: 65,
        };
      }
      return {
        stepIndex: 4,
        label: "待验收 · 等你拍板",
        tone: "warn",
        progressText: "已提交交付物，按交付标准等你验收",
        barPct: 80,
      };
    case "DONE": {
      const settled = (task.contract?.settlements?.length || 0) > 0;
      return {
        stepIndex: 5,
        label: settled ? "已验收 · 经验已结算" : "已交付 · 已验收",
        tone: "done",
        progressText: settled ? "已通过验收并完成信用结算" : "已通过验收并归档交付物",
        barPct: 100,
      };
    }
    case "FAILED":
      return {
        stepIndex: 3,
        label: "执行失败 · 待处理",
        tone: "error",
        progressText: "执行中断或失败，可重新运行",
        barPct: 60,
      };
    case "ABORTED":
      return {
        stepIndex: 3,
        label: "已中止",
        tone: "default",
        progressText: "任务已人工中止或被服务重启中断",
        barPct: 0,
      };
  }
}

export function getTaskOwnerBot(task: Task, bots: readonly Bot[]): Bot | undefined {
  const id = task.activeBotId || task.assignedBotId || task.leadBotId || task.teamMembers?.[0];
  if (!id) return undefined;
  return bots.find((b) => b.id === id);
}

export function humanizeDispatchText(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/\brule\s*fallback\b/gi, "规则匹配")
    .replace(/规则兜底选中\s*/g, "按能力与空闲优先匹配给 ")
    .replace(/\bbot-[a-z0-9-]+\b/gi, (m) => m)
    .replace(/\s*Bot(?=\s|[,，。]|$)/g, " 同事")
    .replace(/合同网协议/g, "任务黑板")
    .replace(/状态机/g, "流程进度")
    .replace(/\brouter\b/gi, "黑板管理员")
    .replace(/taskType\s*=\s*"?[\w-]+"?/gi, "任务场景")
    .replace(/\s+/g, " ")
    .trim();
}

export interface DispatchReasonInfo {
  text: string;
  source: "admin" | "match" | "derived";
  sourceLabel: string;
}

export function deriveDispatchReason(task: Task, bots: readonly Bot[]): DispatchReasonInfo {
  const replaceBotIds = (text: string) => {
    let out = text;
    for (const b of bots) {
      out = out.split(b.id).join(getBotDisplayTitle(b).displayName);
    }
    return out;
  };

  if (task.adminDispatch?.reason?.trim()) {
    const clean = replaceBotIds(humanizeDispatchText(task.adminDispatch.reason));
    const isAdmin = task.adminDispatch.source === "admin-llm";
    return {
      text: clean,
      source: "admin",
      sourceLabel: isAdmin ? "黑板管理员派活记录" : "规则兜底派活记录",
    };
  }

  const lastTrace = task.matchTrace?.length ? task.matchTrace[task.matchTrace.length - 1] : undefined;
  if (lastTrace) {
    const chosen = bots.find((b) => b.id === lastTrace.chosenBotId);
    const chosenCand = lastTrace.candidates?.find((c) => c.botId === lastTrace.chosenBotId);
    if (chosen && chosenCand) {
      const parts: string[] = [];
      if (chosenCand.matchedTags.length) {
        parts.push(`命中能力标签「${chosenCand.matchedTags.slice(0, 3).join("、")}」`);
      }
      parts.push(chosenCand.busyCount === 0 ? "当时空闲可接单" : `当时手上 ${chosenCand.busyCount} 件任务`);
      parts.push(`信用 ${chosen.creditScore} 分（${getCreditTierPlain(chosen.creditScore)}）`);
      const pr = deriveBotPassRate(chosen);
      if (pr.rate !== null) parts.push(`历史一次通过率 ${pr.rate}%`);
      return {
        text: `派给 ${getBotDisplayTitle(chosen).displayName}：${parts.join("，")}。`,
        source: "match",
        sourceLabel: "真实规则匹配记录",
      };
    }
    if (lastTrace.reason?.trim()) {
      return {
        text: replaceBotIds(humanizeDispatchText(lastTrace.reason)),
        source: "match",
        sourceLabel: "规则匹配记录",
      };
    }
  }

  if (task.status === "QUEUED") {
    return {
      text: "任务刚上黑板，等待黑板管理员按能力、空闲、信用与沟通预算匹配合适成员；你也可以直接点名。",
      source: "derived",
      sourceLabel: "由任务状态推导",
    };
  }

  const owner = getTaskOwnerBot(task, bots);
  if (owner) {
    const disp = getBotDisplayTitle(owner);
    const tags = owner.tags?.slice(0, 3).join("、");
    const pr = deriveBotPassRate(owner);
    const details = [
      tags ? `擅长 ${tags}` : getBotPersonaGuide(owner).shortRole,
      `信用 ${owner.creditScore} 分（${getCreditTierPlain(owner.creditScore)}）`,
      pr.rate !== null ? `历史一次通过率 ${pr.rate}%` : "暂无历史验收样本",
    ];
    return {
      text: `当前由 ${disp.displayName} 负责：${details.join(" · ")}。`,
      source: "derived",
      sourceLabel: "由现有成员信息推导（原任务无派活理由记录）",
    };
  }

  return {
    text: "该任务尚未指定负责人，可根据交付标准点名一位成员承接。",
    source: "derived",
    sourceLabel: "由任务状态推导",
  };
}

export interface MatchCandidateRow {
  botId: string;
  bot?: Bot;
  name: string;
  roleLine: string;
  isWinner: boolean;
  scoreText: string;
  scoreLabel: string;
  tagsSummary: string;
}

export interface MatchPanelInfo {
  rows: MatchCandidateRow[];
  hasRealScores: boolean;
  note: string;
  budget: { maxRounds: number; maxMembers: number } | null;
}

export function deriveMatchCandidates(
  task: Task,
  squadBots: readonly Bot[],
  allBots: readonly Bot[],
  tasks: readonly Task[],
): MatchPanelInfo {
  const budget = task.contract?.budget || task.teamBudget || null;
  const lastTrace = task.matchTrace?.length ? task.matchTrace[task.matchTrace.length - 1] : undefined;

  if (lastTrace?.candidates?.length) {
    const sorted = [...lastTrace.candidates].sort((a, b) => b.totalScore - a.totalScore);
    const rows: MatchCandidateRow[] = sorted.map((c) => {
      const bot = allBots.find((b) => b.id === c.botId);
      const disp = bot ? getBotDisplayTitle(bot) : { displayName: c.botName };
      const st = bot ? getUnifiedBotStatus(bot, tasks) : undefined;
      const pr = bot ? deriveBotPassRate(bot) : null;
      const roleBits = [
        bot ? getBotPersonaGuide(bot).shortRole : "成员",
        c.busyCount === 0 ? "当时空闲" : `当时忙 ${c.busyCount} 件`,
        st ? `现${st.label}` : "",
        bot ? `信用 ${bot.creditScore}` : "",
        pr?.rate !== null && pr?.rate !== undefined ? `通过率 ${pr.rate}%` : "",
      ].filter(Boolean);
      return {
        botId: c.botId,
        bot,
        name: disp.displayName,
        roleLine: roleBits.join(" · "),
        isWinner: c.botId === lastTrace.chosenBotId || c.botId === task.assignedBotId || c.botId === task.leadBotId,
        scoreText: String(c.totalScore),
        scoreLabel: "规则匹配分",
        tagsSummary: c.matchedTags.length
          ? `命中：${c.matchedTags.slice(0, 4).join("、")}`
          : bot?.tags?.length
            ? `能力：${bot.tags.slice(0, 3).join("、")}`
            : "",
      };
    });
    return {
      rows,
      hasRealScores: true,
      note: "匹配分来自任务真实规则匹配记录（含标签、信用、优先级与空闲加权）。",
      budget,
    };
  }

  const assignedIds = new Set<string>([
    ...(task.adminDispatch?.team?.map((m) => m.botId) || []),
    ...(task.contract?.parties?.map((p) => p.botId) || []),
    ...(task.teamMembers || []),
    ...(task.leadBotId ? [task.leadBotId] : []),
    ...(task.assignedBotId ? [task.assignedBotId] : []),
  ]);

  const pool = new Map<string, Bot>();
  for (const id of assignedIds) {
    const found = allBots.find((b) => b.id === id);
    if (found) pool.set(found.id, found);
  }
  for (const b of squadBots) {
    if (!pool.has(b.id)) pool.set(b.id, b);
  }

  const rows: MatchCandidateRow[] = [...pool.values()]
    .map((bot) => {
      const disp = getBotDisplayTitle(bot);
      const st = getUnifiedBotStatus(bot, tasks);
      const pr = deriveBotPassRate(bot);
      const isWinner =
        bot.id === task.leadBotId ||
        bot.id === task.assignedBotId ||
        !!task.adminDispatch?.team?.some((m) => m.botId === bot.id) ||
        !!task.contract?.parties?.some((p) => p.botId === bot.id);
      const duty = task.adminDispatch?.team?.find((m) => m.botId === bot.id)?.roleInTeam;
      const roleBits = [
        duty || getBotPersonaGuide(bot).shortRole,
        st.label,
        pr.rate !== null ? `通过率 ${pr.rate}%` : "无验收样本",
      ];
      return {
        botId: bot.id,
        bot,
        name: disp.displayName,
        roleLine: roleBits.join(" · "),
        isWinner,
        scoreText: String(bot.creditScore),
        scoreLabel: `信用 · ${getCreditTierPlain(bot.creditScore)}`,
        tagsSummary: bot.tags?.length ? `标签：${bot.tags.slice(0, 3).join("、")}` : "",
      };
    })
    .sort((a, b) => Number(b.isWinner) - Number(a.isWinner) || (b.bot?.creditScore || 0) - (a.bot?.creditScore || 0));

  return {
    rows,
    hasRealScores: false,
    note: task.adminDispatch
      ? "智能派活未返回数值打分，此处展示真实信用分、状态与历史通过率。"
      : "该任务未记录候选打分，此处展示现有成员信用分、状态与历史通过率。",
    budget,
  };
}

export interface DeliveryCriteriaInfo {
  items: string[];
  source: "contract" | "task" | "none";
}

export function deriveDeliveryCriteria(task: Task): DeliveryCriteriaInfo {
  if (task.contract?.acceptanceCriteria?.length) {
    return { items: [...task.contract.acceptanceCriteria], source: "contract" };
  }
  if (task.acceptanceCriteria?.length) {
    return { items: [...task.acceptanceCriteria], source: "task" };
  }
  return { items: [], source: "none" };
}

export interface SquadSummary {
  squad: Squad;
  tasks: Task[];
  pendingCount: number;
  activeCount: number;
  decisionCount: number;
  deliveredCount: number;
  archivedCount: number;
  blockedCount: number;
  inFlightCount: number;
  weekDeliveredCount: number;
  passRate: number | null;
  project?: Project;
  projectName: string;
}

export function deriveSquadSummaries(
  squads: readonly Squad[],
  tasks: readonly Task[],
  projects: readonly Project[],
  squadProjects: Record<string, string>,
): SquadSummary[] {
  const weekAgo = Date.now() - 7 * 86_400_000;
  return squads.map((squad) => {
    const sqTasks = tasks.filter((t) => inferTaskSquad(t, squads as Squad[])?.id === squad.id);
    let pendingCount = 0;
    let activeCount = 0;
    let decisionCount = 0;
    let deliveredCount = 0;
    let archivedCount = 0;
    let blockedCount = 0;
    let weekDeliveredCount = 0;
    const projectHits = new Map<string, number>();

    for (const t of sqTasks) {
      const col = classifyBoardColumn(t);
      if (col === "pending") pendingCount++;
      else if (col === "active") activeCount++;
      else if (col === "decision") decisionCount++;
      else if (col === "delivered") {
        deliveredCount++;
        const ts = new Date(t.finishedAt || t.updatedAt).getTime();
        if (!Number.isNaN(ts) && ts >= weekAgo) weekDeliveredCount++;
      } else {
        archivedCount++;
      }
      if (t.status === "PAUSED_INFRA") blockedCount++;
      if (t.projectId) {
        projectHits.set(t.projectId, (projectHits.get(t.projectId) || 0) + 1);
      }
    }

    let approved = 0;
    let rejected = 0;
    for (const m of squad.members) {
      approved += m.stats?.approved || 0;
      rejected += m.stats?.rejected || 0;
    }
    const passRate = approved + rejected > 0 ? Math.round((approved / (approved + rejected)) * 100) : null;

    const boundProjectId = squadProjects[squad.id];
    let project = boundProjectId ? projects.find((p) => p.id === boundProjectId) : undefined;
    if (!project && projectHits.size > 0) {
      const topId = [...projectHits.entries()].sort((a, b) => b[1] - a[1])[0][0];
      project = projects.find((p) => p.id === topId);
    }

    return {
      squad,
      tasks: sqTasks,
      pendingCount,
      activeCount,
      decisionCount,
      deliveredCount,
      archivedCount,
      blockedCount,
      inFlightCount: pendingCount + activeCount + decisionCount,
      weekDeliveredCount,
      passRate,
      project,
      projectName: project?.name || "",
    };
  });
}

export function deriveSquadAdminStatus(summary: SquadSummary): {
  label: string;
  dotColor: string;
} {
  if (summary.decisionCount > 0) {
    return { label: "等你拍板", dotColor: "#e8a13a" };
  }
  if (summary.blockedCount > 0) {
    return { label: "盯阻塞", dotColor: "#d93025" };
  }
  if (summary.pendingCount > 0) {
    return { label: "匹配中", dotColor: "#2563eb" };
  }
  if (summary.activeCount > 0) {
    return { label: "监管中", dotColor: "#1e9e5a" };
  }
  return { label: "巡视中", dotColor: "#9a9a9a" };
}
