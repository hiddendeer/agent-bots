import { canImplement, leadRole, requestsImplementation, authorizesDefaults, QuestionLimitError } from "../blackboard/task-policy.ts";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  eligibleMember,
  EnginePermissionError,
  resolveBotAccess,
  scoreAndSelectBot,
  type BotRole,
  adjustBotCreditWeighted,
  type BotProfile,
  type CreditEventKind,
  listBots,
  type WeightedSettlementItem,
} from "../blackboard/bot-store.ts";
import {
  appendContractSettlements,
  type ContractParty,
  createTaskContract,
  type TaskContract,
  updateContractStatus,
} from "../blackboard/contract.ts";
import type { AdminDispatchDecision } from "../blackboard/admin-dispatcher.ts";
import type { TeamBudget, TeamMessage } from "../blackboard/state.ts";
import { pathKey, projectForPath, requireProject, listProjects, type ProjectRecord } from "../blackboard/project-store.ts";
import { loadConfig } from "../config/env.ts";
import {
  classifyError,
  startHealthRecoveryLoop,
  subscribeSystemHealth,
} from "../engine/llm-resilience.ts";
import { type MatchTraceEntry, runWithExecutionContext } from "../engine/task-context.ts";
import { createBlackboardWorkflow } from "../graph/workflow.ts";
import { getLobbyTopic, linkLobbyMessageToTask, type LobbyTopic } from "../lobby/lobby-store.ts";
import { ingestApprovedTaskMemory, ingestRejectedTaskLesson } from "../memory/index.ts";
import { recordTelemetryEvent } from "../telemetry/index.ts";

export type McpTaskMode =
  | "prd-review"
  | "rd-pipeline"
  | "review"
  | "code-and-verify"
  | "team-collab";

export type McpTaskStatus =
  | "QUEUED"
  | "RUNNING"
  | "PAUSED_INFRA"
  | "IN_REVIEW"
  | "DONE"
  | "FAILED"
  | "ABORTED";

export type TaskStepKind =
  | "stage"
  | "match"
  | "worker_start"
  | "worker_exit"
  | "tool"
  | "handoff"
  | "review"
  | "error";

export interface TaskStepRecord {
  readonly id: string;
  readonly kind: TaskStepKind;
  readonly ts: string;
  readonly botId?: string;
  readonly title: string;
  readonly detail?: string;
  status: "running" | "done" | "error";
  durationMs?: number;
}

export interface McpTaskRecord {
  readonly taskId: string;
  readonly idempotencyKey?: string;
  title?: string;
  readonly mode: McpTaskMode;
  status: McpTaskStatus;
  currentStage: string;
  assignedBotId: string;
  activeBotId?: string;
  activePid?: number;
  readonly createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  projectId?: string;
  targetBotId?: string;
  effectiveRequirement?: string;
  revisionHistory?: { at: string; action: string; previous: string; feedback: string; question?: string; targetBotId?: string }[];
  questions?: Record<string, number>;
  queueReason?: string;
  workspaceDir: string;
  readonly artifactDir: string;
  requirement?: string;
  requiredTags?: string[];
  teamBudget?: TeamBudget;
  teamMembers?: string[];
  leadBotId?: string;
  adminDispatch?: AdminDispatchDecision;
  contract?: TaskContract;
  teamMessages?: TeamMessage[];
  matchTrace?: MatchTraceEntry[];
  breakerReason?: string;
  pausedReason?: string;
  autoResumeCount?: number;
  acceptanceCriteria?: string[];
  requireReview?: boolean;
  reviewNote?: string;
  attempt?: number;
  verifyVerdict?: string;
  verifyFeedback?: string;
  prdReport: string;
  rdPlan: string;
  qaTestcases: string;
  workSummary: string;
  streamPreview?: string;
  steps?: TaskStepRecord[];
  auditLog: string[];
  error?: string;
}

export type WorkbenchEvent =
  | { readonly type: "projects_update"; readonly projects: ProjectRecord[] }
  | { readonly type: "task_update"; readonly task: McpTaskRecord }
  | { readonly type: "task_deleted"; readonly taskId: string }
  | { readonly type: "bots_update"; readonly bots: BotProfile[] }
  | {
      readonly type: "text_delta";
      readonly taskId: string;
      readonly botId: string;
      readonly preview: string;
    };

const eventBus = new EventEmitter();
eventBus.setMaxListeners(100);

const taskStore = new Map<string, McpTaskRecord>();
const activeControllers = new Map<string, AbortController>();
let storeLoaded = false;

const MAX_STEPS = 160;
const MAX_STREAM_PREVIEW_CHARS = 1200;

function ensureStoreLoaded(): void {
  if (storeLoaded) return;
  storeLoaded = true;

  const { mcpTasksDir } = loadConfig();
  if (!existsSync(mcpTasksDir)) return;

  const projects = listProjects();
  for (const file of readdirSync(mcpTasksDir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = readFileSync(join(mcpTasksDir, file), "utf8");
      const record = JSON.parse(raw) as McpTaskRecord;
      if (record.taskId) {
        if (!record.projectId && record.workspaceDir) record.projectId = projectForPath(record.workspaceDir, projects)?.id;
        if (!Array.isArray(record.steps)) record.steps = [];
        if (!Array.isArray(record.teamMembers)) record.teamMembers = [];
        if (!Array.isArray(record.teamMessages)) record.teamMessages = [];
        if (!Array.isArray(record.matchTrace)) record.matchTrace = [];
        if (!Array.isArray(record.requiredTags)) record.requiredTags = [];
        if (!record.title || record.title === record.taskId) {
          const fallbackSource = record.requirement || record.prdReport || record.workSummary || "";
          const extracted = fallbackSource
            .split(/\r?\n/)
            .map((line) =>
              line
                .replace(/^#+\s*/, "")
                .replace(/^\*\*【[^】]+】/, "")
                .replace(/\*\*$/, "")
                .trim(),
            )
            .find((line) => line.length > 0);
          if (extracted) {
            record.title = extracted.slice(0, 60);
          }
        }
        if (record.status === "RUNNING" || record.status === "QUEUED") {
          record.status = "ABORTED";
          record.queueReason = undefined;
          record.currentStage = "interrupted";
          record.activePid = undefined;
          record.activeBotId = undefined;
          record.error = record.error ?? "服务重启，任务执行被中断，可点击重新运行。";
          record.updatedAt = nowIso();
        }
        taskStore.set(record.taskId, record);
      }
    } catch {
      // 跳过损坏的历史记录文件
    }
  }
}

function cloneRecord(record: McpTaskRecord): McpTaskRecord {
  return {
    ...record,
    revisionHistory: record.revisionHistory?.map(r => ({ ...r })),
    questions: record.questions && { ...record.questions },
    requiredTags: record.requiredTags ? [...record.requiredTags] : [],
    teamMembers: record.teamMembers ? [...record.teamMembers] : [],
    contract: record.contract
      ? {
          ...record.contract,
          parties: record.contract.parties.map((p) => ({ ...p })),
          acceptanceCriteria: [...record.contract.acceptanceCriteria],
          budget: { ...record.contract.budget },
          terms: [...record.contract.terms],
          settlements: record.contract.settlements.map((s) => ({ ...s })),
        }
      : undefined,
    teamMessages: record.teamMessages ? record.teamMessages.map((m) => ({ ...m })) : [],
    matchTrace: record.matchTrace
      ? record.matchTrace.map((e) => ({
          ...e,
          requiredTags: [...e.requiredTags],
          candidates: e.candidates.map((c) => ({ ...c, matchedTags: [...c.matchedTags] })),
        }))
      : [],
    acceptanceCriteria: record.acceptanceCriteria ? [...record.acceptanceCriteria] : undefined,
    steps: record.steps ? record.steps.map((s) => ({ ...s })) : [],
    auditLog: [...record.auditLog],
  };
}

function emitTaskUpdate(record: McpTaskRecord): void {
  eventBus.emit("event", { type: "task_update", task: cloneRecord(record) } satisfies WorkbenchEvent);
}

export function emitBotsUpdate(): void {
  eventBus.emit("event", {
    type: "bots_update",
    bots: listBots({ includeDisabled: true }),
  } satisfies WorkbenchEvent);
}

export function subscribeWorkbenchEvents(listener: (event: WorkbenchEvent) => void): () => void {
  eventBus.on("event", listener);
  return () => {
    eventBus.off("event", listener);
  };
}

async function persistTask(record: McpTaskRecord): Promise<void> {
  const { mcpTasksDir } = loadConfig();
  await mkdir(mcpTasksDir, { recursive: true });
  const target = join(mcpTasksDir, `${record.taskId}.json`);
  await writeFile(target, JSON.stringify(record, null, 2), "utf8");
}

function nowIso(): string {
  return new Date().toISOString();
}

function deriveTitle(explicitTitle: string | undefined, requirement: string, mode: McpTaskMode): string {
  if (explicitTitle?.trim()) return explicitTitle.trim().slice(0, 80);
  const firstMeaningful = requirement
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, "").replace(/^\*+|\*+$/g, "").trim())
    .find((line) => line.length > 0);
  if (firstMeaningful) return firstMeaningful.slice(0, 60);
  return `未命名任务 (${mode})`;
}

function collectInvolvedBots(record: McpTaskRecord): string[] {
  const set = new Set<string>();
  if (record.assignedBotId) set.add(record.assignedBotId);
  for (const m of record.teamMembers ?? []) {
    if (m) set.add(m);
  }
  for (const line of record.auditLog ?? []) {
    const match = line.match(/\]\s+(bot-[a-z0-9_-]+):/i);
    if (match?.[1]) set.add(match[1]);
  }
  return [...set];
}

function pushStep(record: McpTaskRecord, step: Omit<TaskStepRecord, "id" | "ts">): TaskStepRecord {
  if (!record.steps) record.steps = [];
  const item: TaskStepRecord = {
    id: `step-${randomUUID().slice(0, 6)}`,
    ts: nowIso(),
    ...step,
  };
  record.steps.push(item);
  if (record.steps.length > MAX_STEPS) {
    record.steps.splice(0, record.steps.length - MAX_STEPS);
  }
  return item;
}

export interface SubmitTaskInput {
  readonly idempotencyKey?: string;
  readonly sourceLobby?: { topicId: string; messageId: string };
  readonly title?: string;
  readonly mode: McpTaskMode;
  readonly requirement: string;
  readonly requiredTags?: string[];
  readonly teamBudget?: Partial<TeamBudget>;
  readonly acceptanceCriteria?: string[];
  readonly requireReview?: boolean;
  readonly projectId?: string;
  readonly targetBotId?: string;
  readonly cwd?: string;
}

/**
 * 将任务立即写入黑板并返回 QUEUED 记录（<100ms），
 * 实际 LangGraph + 0 Token 定标 + 隔离 Worker 在后台异步执行并实时推送 SSE。
 */
export async function submitBlackboardTask(input: SubmitTaskInput): Promise<McpTaskRecord> {
  return submitTaskOnce(input).task;
}

export class LobbyMessageNotFound extends Error {}

export interface SubmitTaskResult {
  task: McpTaskRecord;
  deduplicated: boolean;
  topic?: LobbyTopic;
}

// 单进程内从校验到关联完成之间不能 await，否则并发请求可能同时通过查重。
export function submitTaskOnce(input: SubmitTaskInput): SubmitTaskResult {
  ensureStoreLoaded();
  const cfg = loadConfig();
  const cwd = input.cwd?.trim() ? resolve(input.cwd.trim()) : cfg.projectRoot;
  const project = input.projectId !== undefined ? requireProject(input.projectId) : projectForPath(cwd);
  const source = input.sourceLobby;
  const topic = source && getLobbyTopic(source.topicId);
  const message = topic?.messages.find((m) => m.id === source?.messageId);
  if (source && !message) throw new LobbyMessageNotFound("未找到对应大厅消息");
  const idempotencyKey = input.idempotencyKey?.trim() || undefined;
  function reuse(record: McpTaskRecord): SubmitTaskResult {
    if (input.projectId !== undefined && record.projectId !== project?.id) {
      throw new Error("该建单请求已关联其他项目，请检查任务归属");
    }
    return { task: cloneRecord(record), deduplicated: true, topic };
  }
  if (idempotencyKey) {
    for (const record of taskStore.values()) {
      if (record.idempotencyKey === idempotencyKey) {
        return reuse(record);
      }
    }
  }
  const linked = message?.linkedTaskId && taskStore.get(message.linkedTaskId);
  if (linked) return reuse(linked);

  const taskId = `mcp-${randomUUID().slice(0, 8)}`;
  const now = nowIso();
  validateTeam(project, input.mode, input.targetBotId, input.requirement);
  const workspaceDir = project?.rootPath ?? cwd;
  const artifactDir = join(cfg.artifactsRoot, taskId);
  let requiredTags = (input.requiredTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  // 兼容历史确认卡：仅在原样提交且没有在岗 Bot 支持这些标签时移除自动建议。
  const suggested = message?.taskDraft?.requiredTags ?? message?.proposedTags;
  if (requiredTags.length && suggested?.length === requiredTags.length &&
      suggested.every((tag, i) => tag.trim().toLowerCase() === requiredTags[i]) &&
      !listBots().some((bot) => bot.supportedTaskTypes.includes(input.mode) &&
        bot.tags.some((tag) => requiredTags.includes(tag.toLowerCase())))) {
    requiredTags = [];
  }
  const teamBudget: TeamBudget = {
    maxRounds: Math.max(1, Math.min(12, Number(input.teamBudget?.maxRounds) || 6)),
    maxMembers: Math.max(1, Math.min(8, Number(input.teamBudget?.maxMembers) || 4)),
  };

  const record: McpTaskRecord = {
    taskId,
    idempotencyKey,
    title: deriveTitle(input.title, input.requirement, input.mode),
    mode: input.mode,
    status: "QUEUED",
    currentStage: "queued",
    assignedBotId: "",
    createdAt: now,
    updatedAt: now,
    projectId: project?.id,
    targetBotId: input.targetBotId,
    workspaceDir,
    artifactDir,
    requirement: input.requirement,
    effectiveRequirement: input.requirement,
    requiredTags,
    teamBudget,
    teamMembers: [],
    teamMessages: [],
    matchTrace: [],
    breakerReason: "",
    acceptanceCriteria: input.acceptanceCriteria?.filter((s) => s.trim().length > 0) ?? [],
    requireReview: input.requireReview !== false,
    attempt: 0,
    prdReport: "",
    rdPlan: "",
    qaTestcases: "",
    workSummary: "",
    streamPreview: "",
    steps: [
      {
        id: `step-${randomUUID().slice(0, 6)}`,
        kind: "stage",
        ts: now,
        title: "任务已发布到黑板",
        detail: `模式: ${input.mode}${requiredTags.length > 0 ? ` · 标签: [${requiredTags.join(", ")}]` : ""}${input.mode === "team-collab" ? ` · 预算: ${teamBudget.maxRounds}轮/${teamBudget.maxMembers}队友` : ""}`,
        status: "done",
      },
    ],
    auditLog: [`[${now}] workbench: task=${taskId} mode=${input.mode} tags=[${requiredTags.join(",")}] queued`],
  };

  mkdirSync(cfg.mcpTasksDir, { recursive: true });
  const path = join(cfg.mcpTasksDir, taskId + ".json");
  writeFileSync(path, JSON.stringify(record, null, 2), { flag: "wx" });
  try {
    if (source && !linkLobbyMessageToTask(source.topicId, source.messageId, taskId)) {
      throw new LobbyMessageNotFound("未找到对应大厅消息");
    }
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  }
  taskStore.set(taskId, record);
  emitTaskUpdate(record);

  void scheduleTask(record, input.requirement);
  return { task: cloneRecord(record), deduplicated: false, topic };
}

function buildSettlementItems(record: McpTaskRecord): WeightedSettlementItem[] {
  if (record.contract && record.contract.parties.length > 0) {
    return record.contract.parties.map((p) => ({ botId: p.botId, role: p.role }));
  }
  const involved = collectInvolvedBots(record);
  if (involved.length === 0) return [];
  if (involved.length === 1) return [{ botId: involved[0], role: "solo" }];
  const lead = record.leadBotId || record.assignedBotId || involved[0];
  return involved.map((botId) => ({
    botId,
    role: botId === lead ? "lead" : "member",
  }));
}

function settleRecordCredit(
  record: McpTaskRecord,
  event: CreditEventKind,
  note?: string,
): string {
  const items = buildSettlementItems(record);
  if (items.length === 0) return "";
  const results = adjustBotCreditWeighted(items, event, {
    contractId: record.contract?.contractId,
    taskId: record.taskId,
    taskTitle: record.title || record.taskId,
    note,
  });
  if (results.length > 0) {
    appendContractSettlements(
      record.contract,
      results.map((r) => ({
        ts: r.ts,
        botId: r.botId,
        botName: r.botName,
        role: r.role,
        event: r.event,
        delta: r.delta,
        balanceAfter: r.balanceAfter,
        reason: r.reason,
        revision: record.contract?.revision ?? 1,
      })),
    );
    emitBotsUpdate();
    const durationMs = Math.max(
      0,
      Date.now() - (Date.parse(record.createdAt) || Date.now()),
    );
    const telType =
      event === "approved"
        ? "contract_fulfilled"
        : event === "rejected"
          ? "contract_rejected"
          : "contract_breached";
    for (const r of results) {
      recordTelemetryEvent({
        botId: r.botId,
        botName: r.botName,
        eventType: telType,
        approved: event === "approved",
        isLead: r.role === "lead",
        durationMs,
        creditDelta: r.delta,
        taskId: record.taskId,
        note: `${record.title || record.taskId} · ${r.reason}`,
      });
    }
  }
  return results
    .map((r) => `${r.botName}(${r.role === "lead" ? "领队" : r.role === "solo" ? "独立" : "队员"} ${r.delta >= 0 ? "+" : ""}${r.delta}→${r.balanceAfter})`)
    .join("、");
}

function ensureContractFromDispatch(record: McpTaskRecord, decision: AdminDispatchDecision): void {
  if (decision.status !== "matched" || decision.team.length === 0) return;
  const botMap = new Map(listBots({ includeDisabled: true }).map((b) => [b.id, b]));
  const isTeam = decision.team.length > 1;
  const parties: ContractParty[] = decision.team.map((m) => ({
    botId: m.botId,
    botName: m.botName,
    role: !isTeam ? "solo" : m.isLead ? "lead" : "member",
    duty: m.roleInTeam,
    signedCreditScore: botMap.get(m.botId)?.creditScore ?? 100,
  }));
  record.contract = createTaskContract({
    taskId: record.taskId,
    parties,
    leadBotId: decision.leadBotId,
    scopeSummary: record.effectiveRequirement || record.requirement || record.title || record.taskId,
    acceptanceCriteria: record.acceptanceCriteria ?? [],
    maxRounds: record.teamBudget?.maxRounds ?? 6,
    maxMembers: record.teamBudget?.maxMembers ?? 4,
  });
  updateContractStatus(record.contract, "ACTIVE");
}

function ensureContractFromMatch(record: McpTaskRecord, botId: string, stage: string): void {
  if (!botId) return;
  const botMap = new Map(listBots({ includeDisabled: true }).map((b) => [b.id, b]));
  const bot = botMap.get(botId);
  if (!record.contract) {
    record.contract = createTaskContract({
      taskId: record.taskId,
      parties: [
        {
          botId,
          botName: bot?.name ?? botId,
          role: "solo",
          duty: `${stage} 独立承接`,
          signedCreditScore: bot?.creditScore ?? 100,
        },
      ],
      leadBotId: botId,
      scopeSummary: record.effectiveRequirement || record.requirement || record.title || record.taskId,
      acceptanceCriteria: record.acceptanceCriteria ?? [],
      maxRounds: record.teamBudget?.maxRounds ?? 4,
      maxMembers: record.teamBudget?.maxMembers ?? 1,
    });
    updateContractStatus(record.contract, "ACTIVE");
    return;
  }
  if (!record.contract.parties.some((p) => p.botId === botId)) {
    const first = record.contract.parties[0];
    if (first && first.role === "solo") {
      record.contract.parties[0] = { ...first, role: "lead" };
    }
    record.contract.parties.push({
      botId,
      botName: bot?.name ?? botId,
      role: "member",
      duty: `${stage} 协作承接`,
      signedCreditScore: bot?.creditScore ?? 100,
    });
    record.contract.updatedAt = nowIso();
  }
}

function allowsWrites(project: ProjectRecord | undefined, mode: McpTaskMode) {
  return mode === "code-and-verify" ||
    (mode === "team-collab" && (!project || project.members.some(m => m.permission === "read-write")));
}

function validateTeam(project: ProjectRecord | undefined, mode: McpTaskMode, target: string | undefined, requirement: string, reworkLead?: string) {
  if (target && !project) throw new Error("请先选择项目");
  const build = mode === "team-collab" && requestsImplementation(requirement);
  const members = listBots().filter(b => eligibleMember(b, project) && b.supportedTaskTypes.includes(mode) &&
    (!build || canImplement(b, project)));
  const canLead = (b: BotProfile) => b.creditScore >= 90 || (b.id === reworkLead && b.creditScore >= 70);
  if (build && !members.some(canLead)) {
    throw new Error("本项目缺少有文件写入工具的可写同事，请在「项目团队 → 编辑」加入代码实现同事并授予可写权限。");
  }
  if (target && !members.some(b => b.id === target && canLead(b) && (!leadRole(mode) || b.role === leadRole(mode)))) {
    throw new Error("指定同事不在当前项目、权限不足或无法主导协作");
  }
  const write = allowsWrites(project, mode);
  if (mode === "team-collab") {
    // The admin can select any eligible member unless the user named a solo lead.
    for (const bot of members) {
      if (bot.creditScore >= 70 && (!target || bot.id === target)) resolveBotAccess(bot, project, write);
    }
    return;
  }
  const roles: Record<typeof mode, BotRole[]> = {
    "code-and-verify": ["coder", "verifier"],
    review: ["reviewer"],
    "prd-review": ["prd-reviewer"],
    "rd-pipeline": ["prd-reviewer", "rd-planner", "qa-designer"],
  };
  for (const role of roles[mode]) {
    // Match selectBotForRole in each workflow node, including downstream verification.
    const chosen = target && role === leadRole(mode) ? members.find(b => b.id === target) :
      scoreAndSelectBot({ project, role, taskType: mode }).chosen;
    if (role === "coder" && !members.some(b => b.role === role && canLead(b))) {
      throw new Error("本项目无可写研发同事，请在右侧「项目团队 → 编辑」添加或授权可写同事");
    }
    if (role === "verifier" && !chosen) {
      throw new Error("请在右侧「项目团队 → 编辑」添加独立验收同事");
    }
    if (chosen) resolveBotAccess(chosen, project, write);
  }
}

export function publishProjects() {
  ensureStoreLoaded();
  const projects = listProjects(true);
  for (const task of taskStore.values()) {
    if (!task.projectId && task.workspaceDir) {
      task.projectId = projectForPath(task.workspaceDir, projects)?.id;
      if (task.projectId) emitTaskUpdate(task);
    }
  }
  eventBus.emit("event", { type: "projects_update", projects } satisfies WorkbenchEvent);
}

function disputedLead(record: McpTaskRecord) {
  return record.reviewNote && record.verifyVerdict === "REJECT" ? record.contract?.leadBotId ?? undefined : undefined;
}

function resolveTaskProject(record: McpTaskRecord) {
  const project = record.projectId ? requireProject(record.projectId) : projectForPath(record.workspaceDir);
  validateTeam(project, record.mode, record.targetBotId, record.effectiveRequirement || record.requirement || "", disputedLead(record));
  if (project) {
    record.projectId = project.id;
    record.workspaceDir = project.rootPath;
  }
  return project;
}

// Claim both identities: legacy cwd submissions and a re-linked project can share one directory.
const writers = new Map<string, Promise<void>>();
const queued = new Map<string, Promise<void>>();
async function scheduleTask(record: McpTaskRecord, requirement: string, feedback?: string) {
  if (record.status !== "QUEUED" || taskStore.get(record.taskId) !== record) return;
  const keys: string[] = [];
  let gate: Promise<void> | undefined;
  let release: (() => void) | undefined;
  try {
    let project = resolveTaskProject(record);
    const write = allowsWrites(project, record.mode);
    if (write) {
      keys.push("path:" + pathKey(record.workspaceDir));
      if (project) keys.push("project:" + project.id);
      const ahead = new Set(keys.map(k => writers.get(k)).filter(Boolean));
      gate = new Promise<void>(done => { release = done; });
      queued.set(record.taskId, gate);
      for (const key of keys) writers.set(key, gate);
      if (ahead.size) {
        record.queueReason = "等待同项目前序写任务完成";
        record.currentStage = "queued";
        record.updatedAt = nowIso();
        emitTaskUpdate(record);
        await Promise.all([...ahead, persistTask(record).catch(console.error)]);
        if (record.status !== "QUEUED" || taskStore.get(record.taskId) !== record || queued.get(record.taskId) !== gate) return;
        project = resolveTaskProject(record);
      }
    }
    record.queueReason = undefined;
    await runTaskInBackground(record, requirement, feedback, project, write);
  } catch (error) {
    if (taskStore.get(record.taskId) !== record) return;
    record.status = "FAILED";
    record.currentStage = "failed";
    record.queueReason = undefined;
    record.error = error instanceof Error ? error.message : String(error);
    record.updatedAt = record.finishedAt = nowIso();
    emitTaskUpdate(record);
    await persistTask(record).catch(console.error);
  } finally {
    for (const key of keys) if (writers.get(key) === gate) writers.delete(key);
    if (queued.get(record.taskId) === gate) queued.delete(record.taskId);
    release?.();
  }
}

async function runTaskInBackground(
  record: McpTaskRecord,
  requirement: string,
  extraFeedback: string | undefined,
  project: ProjectRecord | undefined,
  allowWrite: boolean,
): Promise<void> {
  const cfg = loadConfig();
  const controller = new AbortController();
  activeControllers.set(record.taskId, controller);

  record.status = "RUNNING";
  record.currentStage = "router";
  record.error = undefined;
  record.breakerReason = "";
  record.finishedAt = undefined;
  record.streamPreview = "";
  record.teamMembers = [];
  record.leadBotId = "";
  record.adminDispatch = undefined;
  if (record.contract) {
    updateContractStatus(record.contract, "ACTIVE", { bumpRevision: Boolean(extraFeedback) });
  }
  record.teamMessages = [];
  record.matchTrace = [];
  record.updatedAt = nowIso();
  // 收尾写盘期间，轮询仍读到运行态。释放执行权、更新状态和通知订阅者之间不让出事件循环。
  async function publishFinalState(snapshot: McpTaskRecord): Promise<void> {
    if (activeControllers.get(record.taskId) !== controller) return;
    await persistTask(snapshot);
    if (activeControllers.get(record.taskId) !== controller) return;
    activeControllers.delete(record.taskId);
    Object.assign(record, snapshot);
    emitTaskUpdate(record);
  }

  let streamBuffer = "";
  let lastPreviewEmit = 0;

  const effectiveRequirement = extraFeedback
    ? `${requirement}\n\n---\n\n### 上轮人工验收打回意见（请逐条修正）\n${extraFeedback}`
    : requirement;

  try {
    await persistTask(record);
    emitTaskUpdate(record);
    await runWithExecutionContext(
      {
        taskId: record.taskId,
        project,
        allowWrite,
        implementation: record.mode === "team-collab" && requestsImplementation(effectiveRequirement),
        useDefaults: authorizesDefaults(effectiveRequirement),
        questions: record.questions,
        onQuestion: (stepKey, question) => {
          record.breakerReason = question;
          record.questions ??= {};
          record.questions[stepKey] = (record.questions[stepKey] ?? 0) + 1;
          updateContractStatus(record.contract, "PAUSED");
        },
        reworkLead: disputedLead(record),
        targetBotId: record.targetBotId,
        signal: controller.signal,
        onDispatch: (decision) => {
          record.adminDispatch = decision;
          record.leadBotId = decision.leadBotId ?? "";
          record.teamMembers = decision.team.map((m) => m.botId);
          record.assignedBotId = decision.leadBotId ?? "";
          if (decision.status === "matched") {
            ensureContractFromDispatch(record, decision);
          }
          pushStep(record, {
            kind: decision.status === "insufficient" ? "error" : "match",
            botId: decision.leadBotId ?? undefined,
            title:
              decision.status === "insufficient"
                ? `黑板管理员拦截：能力缺口（拒绝硬凑）`
                : `黑板管理员组队完成 → 👑 ${decision.leadBotId}`,
            detail:
              decision.status === "insufficient"
                ? `${decision.reason}｜建议新建: ${decision.missingCapabilities.join("、")}`
                : `${decision.source === "admin-llm" ? `LLM ${decision.durationMs}ms` : "降级规则兜底"}｜小队: ${decision.team.map((m) => `${m.isLead ? "👑" : ""}${m.botId}(${m.roleInTeam})`).join("、")}｜${decision.reason}`,
            status: decision.status === "insufficient" ? "error" : "done",
            durationMs: decision.durationMs,
          });
          record.updatedAt = nowIso();
          emitTaskUpdate(record);
        },
        onMatch: (entry) => {
          if (!record.matchTrace) record.matchTrace = [];
          record.matchTrace.push(entry);
          if (entry.chosenBotId) {
            ensureContractFromMatch(record, entry.chosenBotId, entry.stage);
          }
          pushStep(record, {
            kind: "match",
            botId: entry.chosenBotId ?? undefined,
            title: entry.chosenBotId
              ? `0 Token 定标 → ${entry.chosenBotId}`
              : "无人认领（无匹配候选）",
            detail: entry.reason,
            status: entry.chosenBotId ? "done" : "error",
          });
          record.updatedAt = nowIso();
          emitTaskUpdate(record);
        },
        onTeamMessage: (msg, members) => {
          if (!record.teamMessages) record.teamMessages = [];
          record.teamMessages.push(msg);
          record.teamMembers = [...members];
          record.currentStage = msg.action === "breaker" ? "breaker" : `round-${msg.round}`;
          pushStep(record, {
            kind: msg.action === "breaker" ? "error" : "handoff",
            botId: msg.fromBotId,
            title:
              msg.action === "invite"
                ? `第 ${msg.round} 轮 · ${msg.fromBotId} → @${msg.toBotId ?? "auto"}`
                : msg.action === "complete"
                  ? `第 ${msg.round} 轮 · ${msg.fromBotId} 宣布交付`
                  : msg.action === "escalate"
                    ? `第 ${msg.round} 轮 · ${msg.fromBotId} 申请人工决定`
                    : `第 ${msg.round} 轮 · 触发熔断`,
            detail: msg.message,
            status: msg.action === "breaker" || msg.action === "escalate" ? "error" : "done",
            durationMs: msg.durationMs,
          });
          record.updatedAt = nowIso();
          emitTaskUpdate(record);
        },
        onBreaker: (reason) => {
          record.breakerReason = reason;
          if (record.contract && record.contract.parties.length > 0) {
            updateContractStatus(record.contract, "BREACHED", { settled: true });
            const summary = settleRecordCredit(record, "breaker", reason.slice(0, 40));
            pushStep(record, {
              kind: "error",
              title: "合同违约结算（触发熔断）",
              detail: summary || reason,
              status: "error",
            });
          }
        },
        onWorkerStart: (botId, pid) => {
          record.activeBotId = botId;
          record.activePid = pid;
          record.assignedBotId = botId;
          record.updatedAt = nowIso();
          streamBuffer = "";
          record.streamPreview = "";
          pushStep(record, {
            kind: "worker_start",
            botId,
            title: `拉起隔离 Worker (${botId})`,
            detail: `PID ${pid}`,
            status: "running",
          });
          emitTaskUpdate(record);
        },
        onWorkerExit: (botId, pid) => {
          if (record.activePid === pid) {
            record.activePid = undefined;
            record.activeBotId = undefined;
          }
          const openWorkerStep = [...(record.steps ?? [])]
            .reverse()
            .find((s) => s.kind === "worker_start" && s.botId === botId && s.status === "running");
          if (openWorkerStep) {
            openWorkerStep.status = controller.signal.aborted ? "error" : "done";
          }
          record.updatedAt = nowIso();
          emitTaskUpdate(record);
        },
        onEvent: (botId, event) => {
          if (event.type === "tool_start") {
            pushStep(record, {
              kind: "tool",
              botId,
              title: `调用工具: ${event.toolName}`,
              status: "running",
            });
            record.updatedAt = nowIso();
            emitTaskUpdate(record);
          } else if (event.type === "tool_end") {
            const target = [...(record.steps ?? [])]
              .reverse()
              .find(
                (s) =>
                  s.kind === "tool" &&
                  s.botId === botId &&
                  s.title === `调用工具: ${event.toolName}` &&
                  s.status === "running",
              );
            if (target) {
              target.status = event.isError ? "error" : "done";
              target.durationMs = Math.max(0, Date.now() - Date.parse(target.ts));
            }
            record.updatedAt = nowIso();
            emitTaskUpdate(record);
          } else if (event.type === "text_delta") {
            streamBuffer = (streamBuffer + event.delta).slice(-MAX_STREAM_PREVIEW_CHARS);
            record.streamPreview = streamBuffer;
            const nowMs = Date.now();
            if (nowMs - lastPreviewEmit > 160) {
              lastPreviewEmit = nowMs;
              eventBus.emit("event", {
                type: "text_delta",
                taskId: record.taskId,
                botId,
                preview: streamBuffer,
              } satisfies WorkbenchEvent);
            }
          }
        },
      },
      async () => {
        const workflow = createBlackboardWorkflow();
        const stream = await workflow.stream(
          {
            taskId: record.taskId,
            taskType: record.mode,
            workspaceDir: record.workspaceDir,
            artifactDir: record.artifactDir,
            requirement: effectiveRequirement,
            requiredTags: record.requiredTags ?? [],
            teamBudget: record.teamBudget ?? { maxRounds: 6, maxMembers: 4 },
            acceptanceCriteria:
              record.acceptanceCriteria && record.acceptanceCriteria.length > 0
                ? record.acceptanceCriteria
                : record.mode === "review"
                  ? ["基于实际读取的文件给出结论", "不修改任何文件"]
                  : record.mode === "code-and-verify"
                    ? ["完整实现需求", "运行必要检查确保无语法或类型错误"]
                    : [],
            maxRetries: cfg.maxVerifyRetries,
            auditLog: [],
          },
          { configurable: { thread_id: record.taskId } },
        );

        for await (const step of stream) {
          for (const [nodeName, update] of Object.entries(step)) {
            const patch = update as Record<string, unknown>;
            record.currentStage = nodeName;
            record.updatedAt = nowIso();

            if (typeof patch.assignedBotId === "string" && patch.assignedBotId) {
              record.assignedBotId = patch.assignedBotId;
            }
            if (typeof patch.attempt === "number") {
              record.attempt = patch.attempt;
            }
            if (typeof patch.verifyVerdict === "string") {
              record.verifyVerdict = patch.verifyVerdict;
            }
            if (typeof patch.verifyFeedback === "string") {
              record.verifyFeedback = patch.verifyFeedback;
            }
            if (typeof patch.breakerReason === "string" && patch.breakerReason) {
              record.breakerReason = patch.breakerReason;
            }
            if (Array.isArray(patch.teamMembers) && patch.teamMembers.length > 0) {
              record.teamMembers = patch.teamMembers.filter((v): v is string => typeof v === "string");
            }
            if (typeof patch.leadBotId === "string" && patch.leadBotId) {
              record.leadBotId = patch.leadBotId;
            }
            if (typeof patch.prdReport === "string" && patch.prdReport) {
              record.prdReport = patch.prdReport;
            }
            if (typeof patch.rdPlan === "string" && patch.rdPlan) {
              record.rdPlan = patch.rdPlan;
            }
            if (typeof patch.qaTestcases === "string" && patch.qaTestcases) {
              record.qaTestcases = patch.qaTestcases;
            }
            if (typeof patch.workSummary === "string" && patch.workSummary) {
              record.workSummary = patch.workSummary;
            }
            if (Array.isArray(patch.auditLog)) {
              for (const entry of patch.auditLog) {
                if (typeof entry === "string") {
                  record.auditLog.push(entry);
                }
              }
            }

            pushStep(record, {
              kind: "stage",
              botId: record.assignedBotId || undefined,
              title: `节点完成: ${nodeName}`,
              detail:
                nodeName === "verifier" && record.verifyVerdict
                  ? `验收结论: ${record.verifyVerdict}`
                  : undefined,
              status: "done",
            });

            await persistTask(record);
            emitTaskUpdate(record);
          }
        }
      },
    );

    if (controller.signal.aborted) {
      throw new Error("任务已人工中止");
    }

    const snapshot = cloneRecord(record);
    const finished = nowIso();
    snapshot.activePid = undefined;
    snapshot.activeBotId = undefined;
    snapshot.streamPreview = "";
    snapshot.updatedAt = finished;
    snapshot.finishedAt = finished;

    // 仅异常/熔断/待签字才进 Needs You（IN_REVIEW）
    if (snapshot.breakerReason) {
      snapshot.status = "IN_REVIEW";
      snapshot.currentStage = "needs_arbitration";
      if (snapshot.contract && snapshot.contract.status !== "BREACHED") {
        updateContractStatus(snapshot.contract, "PAUSED");
      }
      pushStep(snapshot, {
        kind: "review",
        title: "已冻结并置顶待处理（等待人工决定）",
        detail: snapshot.breakerReason,
        status: "error",
      });
      snapshot.auditLog.push(`[${finished}] workbench: frozen for arbitration (${snapshot.breakerReason})`);
    } else if (snapshot.requireReview) {
      snapshot.status = "IN_REVIEW";
      snapshot.currentStage = "in_review";
      updateContractStatus(snapshot.contract, "SUBMITTED");
      pushStep(snapshot, {
        kind: "review",
        title: "已提交待验收（合同进入待确认）",
        detail: "请审阅交付结果后选择「通过」或「打回」。",
        status: "running",
      });
      snapshot.auditLog.push(`[${finished}] workbench: awaiting human review`);
    } else {
      snapshot.status = "DONE";
      snapshot.currentStage = "done";
      updateContractStatus(snapshot.contract, "FULFILLED", { settled: true });
      const summary = settleRecordCredit(snapshot, "approved", "自动验收结清");
      if (summary) {
        snapshot.auditLog.push(`[${finished}] contract FULFILLED -> ${summary}`);
      }
    }

    await publishFinalState(snapshot);
  } catch (err) {
    const snapshot = cloneRecord(record);
    const finished = nowIso();
    const message = err instanceof Error ? err.message : String(err);
    snapshot.activePid = undefined;
    snapshot.activeBotId = undefined;
    snapshot.streamPreview = "";
    snapshot.updatedAt = finished;
    snapshot.finishedAt = finished;

    if (controller.signal.aborted) {
      snapshot.status = "ABORTED";
      snapshot.currentStage = "aborted";
      snapshot.error = "已人工中止执行";
      updateContractStatus(snapshot.contract, "VOIDED", { settled: true });
      pushStep(snapshot, {
        kind: "error",
        title: "任务已人工中止（合同已终止）",
        detail: message,
        status: "error",
      });
      snapshot.auditLog.push(`[${finished}] aborted by user`);
    } else if (err instanceof EnginePermissionError || err instanceof QuestionLimitError) {
      snapshot.status = "FAILED";
      snapshot.currentStage = "failed";
      snapshot.error = message;
      updateContractStatus(snapshot.contract, "VOIDED", { settled: true });
      pushStep(snapshot, { kind: "error", title: err instanceof QuestionLimitError ? "达到追问上限（免扣信用分）" : "引擎与权限冲突（免扣信用分）", detail: message, status: "error" });
      snapshot.auditLog.push(`[${finished}] 配置冲突（免扣信用分）: ${message}`);
    } else {
      const cls = classifyError(err);
      if (cls.isInfra) {
        // 基础设施/模型额度/网络/ACP 启动故障：绝不误扣 AI同事信用分，自动挂起等待通道恢复后自动续跑
        snapshot.status = "PAUSED_INFRA";
        snapshot.currentStage = "paused_infra";
        snapshot.pausedReason = cls.humanReason;
        snapshot.error = undefined;
        snapshot.finishedAt = undefined;
        updateContractStatus(snapshot.contract, "PAUSED");
        pushStep(snapshot, {
          kind: "stage",
          title: `已自动暂停等待恢复（免扣信用分 · ${cls.humanReason}）`,
          detail: "检测到模型额度/网络或本地环境异常，不计 AI同事违约；系统将在通道恢复后自动续跑。",
          status: "running",
        });
        snapshot.auditLog.push(`[${finished}] paused_infra (no credit penalty): ${cls.category} - ${cls.humanReason}`);
      } else {
        snapshot.status = "FAILED";
        snapshot.currentStage = "failed";
        snapshot.error = message;
        updateContractStatus(snapshot.contract, "BREACHED", { settled: true });
        const summary = settleRecordCredit(snapshot, "failed", message.slice(0, 40));
        pushStep(snapshot, {
          kind: "error",
          title: "任务执行失败（合同违约结算）",
          detail: summary ? `${message}｜${summary}` : message,
          status: "error",
        });
        snapshot.auditLog.push(`[${finished}] error: ${message}${summary ? ` | ${summary}` : ""}`);
      }
    }

    await publishFinalState(snapshot);
  } finally {
    if (activeControllers.get(record.taskId) === controller) {
      activeControllers.delete(record.taskId);
    }
  }
}

export async function abortBlackboardTask(taskId: string): Promise<McpTaskRecord | undefined> {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return undefined;

  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
    return cloneRecord(record);
  }

  if (record.status === "RUNNING" || record.status === "QUEUED" || record.status === "PAUSED_INFRA" || isArbitration(record)) {
    updateContractStatus(record.contract, "VOIDED", { settled: true });
    record.status = "ABORTED";
    record.finishedAt = nowIso();
    record.queueReason = undefined;
    record.currentStage = "aborted";
    record.activePid = undefined;
    record.activeBotId = undefined;
    record.error = "已人工中止";
    record.updatedAt = nowIso();
    await persistTask(record);
    emitTaskUpdate(record);
  }
  return cloneRecord(record);
}

function isArbitration(record: McpTaskRecord) {
  return record.status === "IN_REVIEW" && (record.currentStage === "needs_arbitration" || !!record.breakerReason);
}

function reviseGoal(previous: string, feedback: string) {
  // A replacement supersedes the old objective. Ordinary clarifications retain prior constraints.
  const replacement = feedback.match(/^(?:那就|那|现在)?(?:不(?:要|用)?(?:写|做|开发).+?[，,。；;]|(?:改为|改成|换成|换为|改做|改写成)[:：]?)(.+)$/s);
  const next = replacement?.[1]?.trim();
  if (!next) return [previous, feedback].filter(Boolean).join("\n");
  // Preserve the build intent when the replacement is just a noun, e.g. “改成雪花算法”.
  return requestsImplementation(previous) && !requestsImplementation(next) && /脚本|文件|算法|函数|代码|程序/.test(next)
    ? "实现" + next : next;
}

export async function resolveArbitration(
  taskId: string, action: "clarify" | "reassign" | "skip", input: { feedback: string; targetBotId: string },
) {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return;
  if (!isArbitration(record) || activeControllers.has(taskId)) throw new Error("仅待决定的任务可以补充、改派或跳过。");
  if (action === "clarify" && !input.feedback) throw new Error("请填写补充说明");
  if (action === "reassign" && !input.targetBotId) throw new Error("请选择改派同事");
  const project = record.projectId ? requireProject(record.projectId) : projectForPath(record.workspaceDir);
  const previous = record.effectiveRequirement || record.requirement || record.title || "";
  const feedback = action === "skip" ? "跳过本次请示，按默认方案继续并标注假设。" : input.feedback;
  const goal = feedback ? reviseGoal(previous, feedback) : previous;
  const changedGoal = !goal.startsWith(previous);
  let targetBotId = action === "reassign" ? input.targetBotId : changedGoal ? undefined : record.targetBotId;
  if (action === "skip") {
    // Skip the blocked handoff. Prefer a different eligible executor, otherwise bypass the
    // unanswered question with defaults when there is only one executor for the role.
    const blocked = record.teamMessages?.at(-1)?.fromBotId || record.assignedBotId;
    targetBotId = project ? scoreAndSelectBot({
      project, role: leadRole(record.mode), taskType: record.mode, requireLeadEligible: true,
      implementation: record.mode === "team-collab" && requestsImplementation(goal),
      excludeBotIds: new Set([blocked]),
    }).chosen?.id : undefined;
  }
  validateTeam(project, record.mode, targetBotId, goal);
  const now = nowIso();
  (record.revisionHistory ??= []).push({ at: now, action, previous, feedback, question: record.breakerReason, targetBotId });
  record.effectiveRequirement = goal;
  record.targetBotId = targetBotId;
  if (changedGoal || action !== "clarify" || authorizesDefaults(feedback)) record.requiredTags = [];
  if (changedGoal) {
    record.title = deriveTitle(undefined, goal, record.mode);
    record.acceptanceCriteria = [];
  }
  if (record.contract) record.contract = {
    ...record.contract, scopeSummary: goal, acceptanceCriteria: record.acceptanceCriteria ?? [],
  };
  record.status = "QUEUED";
  record.currentStage = "queued";
  record.breakerReason = record.error = record.finishedAt = undefined;
  record.assignedBotId = targetBotId || "";
  record.workSummary = record.prdReport = record.qaTestcases = record.rdPlan = "";
  record.verifyVerdict = "PENDING";
  record.updatedAt = now;
  const label = action === "skip" ? "已跳过阻塞步骤，继续执行" : action === "reassign" ? "已改派" : "已补充说明，继续执行";
  pushStep(record, { kind: "review", title: label, detail: feedback, status: "done" });
  record.auditLog.push(`[${now}] ${label}（免扣信用分）`);
  await persistTask(record);
  emitTaskUpdate(record);
  void scheduleTask(record, goal);
  return cloneRecord(record);
}

function assertReviewable(record: McpTaskRecord): void {
  if (isArbitration(record)) throw new Error("任务正在等待决定，请补充说明、改派、跳过或终止。");
  if (record.status !== "IN_REVIEW" || activeControllers.has(record.taskId)) {
    throw new Error("仅待验收且已停止执行的任务可以通过或打回。");
  }
}

export async function approveBlackboardTask(
  taskId: string,
  note?: string,
): Promise<McpTaskRecord | undefined> {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return undefined;

  assertReviewable(record);
  const now = nowIso();
  record.status = "DONE";
  record.currentStage = "done";
  record.verifyVerdict = "PASS";
  record.reviewNote = note?.trim() || "人工验收通过";
  record.updatedAt = now;
  record.finishedAt = record.finishedAt ?? now;

  updateContractStatus(record.contract, "FULFILLED", { settled: true });
  const summary = settleRecordCredit(record, "approved", record.reviewNote);

  pushStep(record, {
    kind: "review",
    title: "验收通过 · 合同已履约结清",
    detail: `${record.reviewNote}${summary ? ` · ${summary}` : ""}`,
    status: "done",
  });
  record.auditLog.push(`[${now}] review: APPROVED (${record.reviewNote}) ${summary}`);

  await persistTask(record);
  emitTaskUpdate(record);
  const snapshot = cloneRecord(record);
  void ingestApprovedTaskMemory(snapshot).catch(() => {});
  return snapshot;
}

export async function rejectBlackboardTask(
  taskId: string,
  feedback: string,
): Promise<McpTaskRecord | undefined> {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return undefined;
  assertReviewable(record);

  const baseRequirement = record.effectiveRequirement || record.requirement?.trim() || record.title || "";
  if (!baseRequirement) {
    throw new Error("该历史任务未保存原始需求正文，无法直接打回重做，请重新发布新任务。");
  }

  resolveTaskProject(record);
  updateContractStatus(record.contract, "DISPUTED", { bumpRevision: true });
  const summary = settleRecordCredit(record, "rejected", feedback.trim().slice(0, 30));

  const now = nowIso();
  record.attempt = (record.attempt ?? 0) + 1;
  // 在首次异步写盘前退出待验收状态，避免并发请求重复结算。
  record.status = "QUEUED";
  record.currentStage = "queued";
  record.finishedAt = undefined;
  record.verifyVerdict = "REJECT";
  record.reviewNote = feedback.trim();
  record.error = undefined;
  record.breakerReason = "";
  record.updatedAt = now;
  pushStep(record, {
    kind: "review",
    title: `打回重签（第 ${record.attempt} 次 · 领队 -12 / 队员 -8）`,
    detail: `${feedback.trim()}${summary ? ` · ${summary}` : ""}`,
    status: "error",
  });
  record.auditLog.push(`[${now}] review: REJECTED ${summary} rerun attempt=${record.attempt}`);

  await persistTask(record);
  emitTaskUpdate(record);

  const snapshot = cloneRecord(record);
  void ingestRejectedTaskLesson(snapshot, feedback.trim()).catch(() => {});
  void scheduleTask(record, baseRequirement, feedback.trim());
  return snapshot;
}

export async function rerunBlackboardTask(taskId: string): Promise<McpTaskRecord | undefined> {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return undefined;
  if (isArbitration(record)) throw new Error("请先处理待决定事项");
  if (record.status === "QUEUED" || activeControllers.has(taskId)) {
    throw new Error("任务正在执行中，无法重复启动。");
  }
  const baseRequirement = record.effectiveRequirement || record.requirement?.trim() || record.title || "";
  if (!baseRequirement) {
    throw new Error("该历史任务未保存原始需求正文，无法直接重跑。");
  }

  resolveTaskProject(record);
  const now = nowIso();
  record.status = "QUEUED";
  record.currentStage = "queued";
  record.finishedAt = undefined;
  record.attempt = (record.attempt ?? 0) + 1;
  record.error = undefined;
  record.breakerReason = "";
  record.updatedAt = now;
  pushStep(record, {
    kind: "stage",
    title: `手动重新运行（第 ${record.attempt} 次）`,
    status: "running",
  });
  record.auditLog.push(`[${now}] workbench: manual rerun attempt=${record.attempt}`);
  await persistTask(record);
  emitTaskUpdate(record);

  void scheduleTask(record, baseRequirement);
  return cloneRecord(record);
}

export async function deleteBlackboardTask(taskId: string): Promise<boolean> {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  if (!record) return false;

  const controller = activeControllers.get(taskId);
  if (controller) {
    controller.abort();
    activeControllers.delete(taskId);
  }

  taskStore.delete(taskId);
  const { mcpTasksDir } = loadConfig();
  await rm(join(mcpTasksDir, `${taskId}.json`), { force: true });
  eventBus.emit("event", { type: "task_deleted", taskId } satisfies WorkbenchEvent);
  return true;
}

export function getBlackboardTask(taskId: string): McpTaskRecord | undefined {
  ensureStoreLoaded();
  const record = taskStore.get(taskId);
  return record ? cloneRecord(record) : undefined;
}

export function listBlackboardTasks(limit = 50): McpTaskRecord[] {
  ensureStoreLoaded();
  return [...taskStore.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map(cloneRecord);
}

export function getActiveTaskSummary(): {
  activeByBot: Map<string, { taskId: string; pid?: number; title?: string }>;
  runningCount: number;
  pausedInfraCount: number;
  inReviewCount: number;
  doneCount: number;
  failedCount: number;
} {
  ensureStoreLoaded();
  const activeByBot = new Map<string, { taskId: string; pid?: number; title?: string }>();
  let runningCount = 0;
  let pausedInfraCount = 0;
  let inReviewCount = 0;
  let doneCount = 0;
  let failedCount = 0;

  for (const record of taskStore.values()) {
    if (record.status === "RUNNING" || record.status === "QUEUED") {
      runningCount += 1;
      const botKey = record.activeBotId || record.assignedBotId;
      if (botKey) {
        activeByBot.set(botKey, {
          taskId: record.taskId,
          pid: record.activePid,
          title: record.title,
        });
      }
    } else if (record.status === "PAUSED_INFRA") {
      pausedInfraCount += 1;
    } else if (record.status === "IN_REVIEW") {
      inReviewCount += 1;
    } else if (record.status === "DONE") {
      doneCount += 1;
    } else if (record.status === "FAILED" || record.status === "ABORTED") {
      failedCount += 1;
    }
  }

  return { activeByBot, runningCount, pausedInfraCount, inReviewCount, doneCount, failedCount };
}

/**
 * 自动续跑因模型额度/网络波动挂起的任务（无需人工点击重跑，最多自动尝试 3 次）：
 */
let autoResumeBound = false;
export function initInfraAutoResume(): void {
  if (autoResumeBound) return;
  autoResumeBound = true;
  startHealthRecoveryLoop();
  subscribeSystemHealth((health) => {
    if (health.status === "unavailable") return;
    void resumePausedInfraTasks(`通道已恢复（当前使用 ${health.activeModelLabel}）`);
  });
}

export async function resumePausedInfraTasks(reason?: string): Promise<string[]> {
  ensureStoreLoaded();
  const resumedIds: string[] = [];
  for (const record of taskStore.values()) {
    if (record.status !== "PAUSED_INFRA") continue;
    if (activeControllers.has(record.taskId)) continue;
    const count = record.autoResumeCount ?? 0;
    if (count >= 3) continue;
    const baseReq = record.effectiveRequirement || record.requirement?.trim() || record.title || "";
    if (!baseReq) continue;

    record.status = "QUEUED";
    record.currentStage = "queued";
    record.autoResumeCount = count + 1;
    record.pausedReason = undefined;
    record.error = undefined;
    record.updatedAt = nowIso();
    pushStep(record, {
      kind: "stage",
      title: `通道恢复，自动续跑任务（第 ${record.autoResumeCount} 次）`,
      detail: reason || "主备模型通道已恢复健康",
      status: "running",
    });
    record.auditLog.push(`[${record.updatedAt}] auto_resume #${record.autoResumeCount}: ${reason ?? "channel_recovered"}`);
    await persistTask(record);
    emitTaskUpdate(record);
    resumedIds.push(record.taskId);
    void scheduleTask(record, baseReq);
  }
  return resumedIds;
}
