import { loadConfig } from "../config/env.ts";
import { authorizesDefaults } from "../blackboard/task-policy.ts";
import { callResilientLlm } from "../engine/llm-resilience.ts";
import type { DistilledTaskDraft } from "../lobby/task-distiller.ts";
import type { McpTaskRecord } from "../mcp/task-store.ts";
import {
  addMemoryRecord,
  botNamespace,
  forgetMemoryRecord,
  listActiveByNamespace,
  projectNamespace,
  resolveNamespace,
  searchMemories,
  teamNamespace,
} from "./memory-store.ts";
import type {
  MemoryActionOutcome,
  MemoryIngestionResult,
  MemoryKind,
  MemoryReconcileAction,
  MemoryRecord,
  MemoryScope,
  MemorySource,
} from "./types.ts";

/**
 * Mem0 + Supermemory 混合两阶段提炼与裁决引擎：
 * 1. Extract（原子事实抽取）：过滤闲聊/客套话，提炼精炼中文原子事实，并归类到 team / project / bot 与 static / dynamic / lesson；
 * 2. Reconcile（版本与冲突裁决）：对比同一 Namespace 下已有记忆，决策 ADD / UPDATE / EXTEND / DELETE / NONE；
 *    - UPDATE 采用 Supermemory 语义：写入新记录并链接 supersedesId，旧记录置 isLatest=false 保留历史审计；
 *    - EXTEND 保留旧记录并建立 extendsId 补充链；
 * 3. 容灾兜底：若模型暂不可用，显式「记住」与任务「打回教训」会走确定性降级直接入库，绝不丢记忆。
 */

interface ExtractedFact {
  readonly content: string;
  readonly scope: MemoryScope;
  readonly kind: MemoryKind;
  readonly projectLabel?: string;
  readonly botId?: string;
  readonly tags: string[];
  readonly ttlDays?: number;
}

interface ReconcileDecision {
  readonly action: MemoryReconcileAction;
  readonly content?: string;
  readonly targetId?: string;
  readonly reason?: string;
  readonly tags?: string[];
  readonly kind?: MemoryKind;
  readonly ttlDays?: number;
}

function parseJsonObject(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("记忆提炼响应不含合法 JSON");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

function computeForgetAfter(kind: MemoryKind, ttlDays?: number): string | undefined {
  if (kind !== "dynamic") return undefined;
  const days = typeof ttlDays === "number" && ttlDays > 0 && ttlDays <= 180 ? ttlDays : 30;
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/**
 * 快速判定用户在大厅的发言是否包含显式「记住 / 规范 / 遗忘」指令：
 * 无相关意图时直接 0ms 返回 false，绝不给普通闲聊增加额外延迟。
 */
const EXPLICIT_REMEMBER_REGEX =
  /(请?记住|帮我记一下|记下来|以后统一|以后都|以后所有|立个规矩|注意以后|定个规范|约定一下|不要忘了|别忘了|记住以后|以后评审|以后写代码|以后测试|忘掉之前|作废之前|改一下之前|不再需要之前)/;

export function detectExplicitRememberIntent(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 4) return false;
  return EXPLICIT_REMEMBER_REGEX.test(clean);
}

async function runExtractStage(params: {
  rawText: string;
  source: MemorySource;
  defaultScope: MemoryScope;
  defaultKind: MemoryKind;
  defaultProjectLabel?: string;
  defaultBotId?: string;
  lockScope?: boolean;
}): Promise<ExtractedFact[]> {
  const cfg = loadConfig();
  const instructions = [
    "你是团队记忆系统的「原子事实抽取器（结合 Mem0 + Supermemory 模型）」。",
    "任务：从输入内容中提炼值得跨会话长期保留的**精炼中文原子事实**，彻底过滤客套、寒暄、重复废话与无关细节。",
    "",
    "分类规则：",
    '- `scope`: `"team"`（全局团队规范/通用偏好/长期约定）| `"project"`（特定项目或业务线的方案定稿/术语/约束）| `"bot"`（针对某个 AI同事的个人教训或工作偏好）',
    '- `kind`: `"static"`（长期稳定规范/结论/偏好，不过期）| `"dynamic"`（近期正在推进的阶段性上下文，默认 30 天衰减）| `"lesson"`（被打回/纠正产生的踩坑教训）',
    "- 每条 `content` 必须是独立完整的一句中文（15–90 字），不能包含「上面提到的」「这个方案」等指代不明的话。",
    "- 如果输入纯属闲聊或没有任何值得沉淀的事实，返回 `{ \"facts\": [] }`。",
    "- 最多提炼 4 条最核心的原子事实。",
    "",
    "只输出纯 JSON：",
    "{",
    '  "facts": [',
    "    {",
    '      "content": "独立完整的中文原子事实",',
    '      "scope": "team" | "project" | "bot",',
    '      "kind": "static" | "dynamic" | "lesson",',
    '      "projectLabel": "scope=project 时的简短项目名（如 储能电站OTA），否则 null",',
    '      "tags": ["关键词1", "关键词2"],',
    '      "ttlDays": 30',
    "    }",
    "  ]",
    "}",
  ].join("\n");

  const input = [
    `## 来源类型：${params.source}`,
    `## 默认归属：scope=${params.defaultScope}, kind=${params.defaultKind}${params.defaultProjectLabel ? `, project=${params.defaultProjectLabel}` : ""}${params.defaultBotId ? `, botId=${params.defaultBotId}` : ""}`,
    "",
    "## 待提炼内容",
    params.rawText.slice(0, 3500),
  ].join("\n");

  const res = await callResilientLlm({
    instructions,
    input,
    timeoutMs: 22_000,
    thinkingLevelOverride: cfg.dispatcherThinkingLevel,
  });

  const parsed = parseJsonObject(res.text);
  const rawFacts = Array.isArray(parsed.facts) ? parsed.facts : [];
  const validScopes = new Set<MemoryScope>(["team", "project", "bot"]);
  const validKinds = new Set<MemoryKind>(["static", "dynamic", "lesson"]);

  const facts: ExtractedFact[] = [];
  for (const item of rawFacts) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const content = typeof obj.content === "string" ? obj.content.trim() : "";
    if (content.length < 4) continue;

    const scope: MemoryScope = params.lockScope
      ? params.defaultScope
      : validScopes.has(obj.scope as MemoryScope)
        ? (obj.scope as MemoryScope)
        : params.defaultScope;
    const kind: MemoryKind = validKinds.has(obj.kind as MemoryKind)
      ? (obj.kind as MemoryKind)
      : params.defaultKind;
    const projectLabel =
      scope === "project"
        ? (params.lockScope && params.defaultProjectLabel) ||
          (typeof obj.projectLabel === "string" && obj.projectLabel.trim()) ||
          params.defaultProjectLabel ||
          "未分类项目"
        : undefined;
    const tags = Array.isArray(obj.tags)
      ? obj.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0).slice(0, 6)
      : [];
    const ttlDays = typeof obj.ttlDays === "number" ? obj.ttlDays : undefined;

    facts.push({
      content: content.slice(0, 180),
      scope,
      kind,
      projectLabel,
      botId: scope === "bot" ? params.defaultBotId : undefined,
      tags,
      ttlDays,
    });
    if (facts.length >= 4) break;
  }

  return facts;
}

async function runReconcileStage(params: {
  namespace: string;
  existing: readonly MemoryRecord[];
  newFacts: readonly ExtractedFact[];
}): Promise<ReconcileDecision[]> {
  // 若该 Namespace 下尚无历史记忆，直接全部 ADD，省去一次 LLM 调用！
  if (params.existing.length === 0) {
    return params.newFacts.map((f) => ({
      action: "ADD",
      content: f.content,
      tags: f.tags,
      kind: f.kind,
      ttlDays: f.ttlDays,
      reason: "该分类下尚无相关记忆，直接新增",
    }));
  }

  const cfg = loadConfig();
  const instructions = [
    "你是团队记忆裁决器（融合 Mem0 ADD/UPDATE/DELETE/NONE 与 Supermemory UPDATES/EXTENDS 版本链）。",
    "对比【已有记忆】和【新提炼事实】，为每条新事实决定唯一动作：",
    '- `ADD`：全新信息，与已有记忆无重复、无冲突，直接新增。',
    '- `UPDATE`：新事实**推翻、修改或取代**了某条旧记忆（例如“原定不做断点续传”改为“必须支持断点续传”，或规范变更）。必须填写 `targetId` 为被取代旧记忆的 id，并给出完整清晰的更新后 `content`。',
    '- `EXTEND`：新事实在不推翻旧记忆的前提下**补充了重要细节或边界条件**。填写 `targetId` 为父记忆 id，`content` 写补充的新事实。',
    '- `DELETE`：新事实明确要求废除/遗忘某条旧记忆。填写 `targetId`。',
    '- `NONE`：已有记忆已经完整表达了相同意思，无需重复入库。',
    "",
    "重要规则：targetId 必须严格来自下方【已有记忆】中的 id，绝不能编造。",
    "只输出纯 JSON：",
    "{",
    '  "decisions": [',
    "    {",
    '      "action": "ADD" | "UPDATE" | "EXTEND" | "DELETE" | "NONE",',
    '      "targetId": "已有记忆 id 或 null",',
    '      "content": "ADD/UPDATE/EXTEND 时要保存的完整中文记忆内容",',
    '      "reason": "10字以内简述裁决理由"',
    "    }",
    "  ]",
    "}",
  ].join("\n");

  const existingLines = params.existing
    .map((m) => `- id="${m.id}" | 类型=${m.kind} | 置顶=${m.pinned ? "是" : "否"} | 内容="${m.content}"`)
    .join("\n");
  const newLines = params.newFacts
    .map((f, idx) => `${idx + 1}. [${f.kind}] ${f.content}`)
    .join("\n");

  const res = await callResilientLlm({
    instructions,
    input: `## 已有记忆（namespace=${params.namespace}）\n${existingLines}\n\n## 新提炼事实\n${newLines}`,
    timeoutMs: 22_000,
    thinkingLevelOverride: cfg.dispatcherThinkingLevel,
  });

  const parsed = parseJsonObject(res.text);
  const rawList = Array.isArray(parsed.decisions) ? parsed.decisions : [];
  const validActions = new Set<MemoryReconcileAction>(["ADD", "UPDATE", "EXTEND", "DELETE", "NONE"]);
  const existingIdSet = new Set(params.existing.map((m) => m.id));

  const decisions: ReconcileDecision[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const action: MemoryReconcileAction = validActions.has(obj.action as MemoryReconcileAction)
      ? (obj.action as MemoryReconcileAction)
      : "ADD";
    const targetId =
      typeof obj.targetId === "string" && existingIdSet.has(obj.targetId)
        ? obj.targetId
        : undefined;
    const fallbackFact = params.newFacts[i] ?? params.newFacts[0];
    const content =
      typeof obj.content === "string" && obj.content.trim()
        ? obj.content.trim().slice(0, 200)
        : fallbackFact?.content;

    decisions.push({
      action,
      targetId,
      content,
      reason: typeof obj.reason === "string" ? obj.reason.trim().slice(0, 60) : undefined,
      tags: fallbackFact?.tags,
      kind: fallbackFact?.kind,
      ttlDays: fallbackFact?.ttlDays,
    });
  }

  return decisions;
}

/**
 * 通用两阶段提炼与入库入口（支持显式指令、任务验收、打回教训、立项共识）
 */
export async function extractAndReconcileMemory(params: {
  projectId?: string;
  rawText: string;
  source: MemorySource;
  sourceRef?: string;
  sourceLabel?: string;
  defaultScope: MemoryScope;
  defaultKind: MemoryKind;
  defaultProjectLabel?: string;
  defaultBotId?: string;
  lockScope?: boolean;
  allowDeterministicFallback?: boolean;
  explicitOverridePinned?: boolean;
}): Promise<MemoryIngestionResult> {
  const cleanRaw = params.rawText.trim();
  if (!cleanRaw) return { actions: [], skipped: true };

  try {
    const facts = await runExtractStage({
      rawText: cleanRaw,
      source: params.source,
      defaultScope: params.defaultScope,
      defaultKind: params.defaultKind,
      defaultProjectLabel: params.defaultProjectLabel,
      defaultBotId: params.defaultBotId,
      lockScope: params.lockScope,
    });

    if (facts.length === 0) {
      return { actions: [], skipped: true };
    }

    // 按目标 Namespace 分组做 Reconcile 裁决
    const byNs = new Map<string, ExtractedFact[]>();
    for (const fact of facts) {
      const ns = resolveNamespace({
        scope: fact.scope,
        projectId: params.projectId,
        projectLabel: fact.projectLabel,
        botId: fact.botId ?? params.defaultBotId,
      });
      const list = byNs.get(ns) ?? [];
      list.push(fact);
      byNs.set(ns, list);
    }

    const outcomes: MemoryActionOutcome[] = [];

    for (const [namespace, nsFacts] of byNs.entries()) {
      // Reconciliation may only update, extend or forget records in this exact partition.
      const matches = await searchMemories(nsFacts.map(f => f.content).join(" "), {
        namespaces: [namespace], projectId: params.projectId, botId: params.defaultBotId,
        limit: 6, includeRelated: false,
      });
      const existingMap = new Map<string, MemoryRecord>();
      for (const rec of [...matches.map(m => m.record), ...listActiveByNamespace(namespace, 6)]) {
        if (rec.projectId === params.projectId) existingMap.set(rec.id, rec);
      }
      const existing = [...existingMap.values()].slice(0, 10);

      const decisions = await runReconcileStage({
        namespace,
        existing,
        newFacts: nsFacts,
      });

      const firstFact = nsFacts[0];
      for (const d of decisions) {
        if (d.action === "NONE") {
          outcomes.push({ action: "NONE", targetId: d.targetId, reason: d.reason });
          continue;
        }

        const targetRecord = d.targetId ? existingMap.get(d.targetId) : undefined;

        if (d.action === "DELETE" && targetRecord) {
          if (targetRecord.pinned && !params.explicitOverridePinned) {
            outcomes.push({ action: "NONE", targetId: targetRecord.id, reason: "已置顶锁定，跳过自动删除" });
            continue;
          }
          forgetMemoryRecord(targetRecord.id);
          outcomes.push({ action: "DELETE", targetId: targetRecord.id, reason: d.reason });
          continue;
        }

        if (!d.content) continue;
        const kind = d.kind ?? firstFact.kind;
        const scope = firstFact.scope;
        const forgetAfter = computeForgetAfter(kind, d.ttlDays);

        if (d.action === "UPDATE" && targetRecord) {
          // 若旧条目已置顶且非用户显式覆盖，降级为 EXTEND 避免误覆核心规范
          if (targetRecord.pinned && !params.explicitOverridePinned) {
            const extRec = await addMemoryRecord({
              projectId: params.projectId,
              scope,
              namespace,
              projectLabel: firstFact.projectLabel ?? targetRecord.projectLabel,
              botId: firstFact.botId ?? targetRecord.botId ?? params.defaultBotId,
              kind,
              content: d.content,
              tags: d.tags ?? firstFact.tags,
              extendsId: targetRecord.id,
              forgetAfter,
              source: params.source,
              sourceRef: params.sourceRef,
              sourceLabel: params.sourceLabel,
            });
            outcomes.push({ action: "EXTEND", record: extRec, targetId: targetRecord.id, reason: "旧记忆已置顶，改为补充关联" });
          } else {
            const newRec = await addMemoryRecord({
              projectId: params.projectId,
              scope,
              namespace,
              projectLabel: firstFact.projectLabel ?? targetRecord.projectLabel,
              botId: firstFact.botId ?? targetRecord.botId ?? params.defaultBotId,
              kind,
              content: d.content,
              tags: d.tags ?? firstFact.tags,
              supersedesId: targetRecord.id,
              forgetAfter,
              source: params.source,
              sourceRef: params.sourceRef,
              sourceLabel: params.sourceLabel,
            });
            outcomes.push({ action: "UPDATE", record: newRec, targetId: targetRecord.id, reason: d.reason });
          }
          continue;
        }

        if (d.action === "EXTEND" && targetRecord) {
          const extRec = await addMemoryRecord({
            projectId: params.projectId,
            scope,
            namespace,
            projectLabel: firstFact.projectLabel ?? targetRecord.projectLabel,
            botId: firstFact.botId ?? targetRecord.botId ?? params.defaultBotId,
            kind,
            content: d.content,
            tags: d.tags ?? firstFact.tags,
            extendsId: targetRecord.id,
            forgetAfter,
            source: params.source,
            sourceRef: params.sourceRef,
            sourceLabel: params.sourceLabel,
          });
          outcomes.push({ action: "EXTEND", record: extRec, targetId: targetRecord.id, reason: d.reason });
          continue;
        }

        // ADD
        const added = await addMemoryRecord({
          projectId: params.projectId,
          scope,
          namespace,
          projectLabel: firstFact.projectLabel,
          botId: firstFact.botId ?? params.defaultBotId,
          kind,
          content: d.content,
          tags: d.tags ?? firstFact.tags,
          forgetAfter,
          source: params.source,
          sourceRef: params.sourceRef,
          sourceLabel: params.sourceLabel,
        });
        outcomes.push({ action: "ADD", record: added, reason: d.reason });
      }
    }

    return { actions: outcomes, skipped: outcomes.every((o) => o.action === "NONE") };
  } catch (err) {
    console.warn(`[memory] LLM 提炼/裁决失败: ${err instanceof Error ? err.message : String(err)}`);
    // 确定性降级：显式“记住”和任务打回意见绝不因模型抖动丢失
    if (params.allowDeterministicFallback) {
      const cleaned = cleanRaw
        .replace(/^(请?记住|帮我记一下|记下来)[：:，,\s]*/, "")
        .trim()
        .slice(0, 160);
      if (cleaned.length >= 4) {
        const rec = await addMemoryRecord({
          projectId: params.projectId,
          scope: params.defaultScope,
          namespace: resolveNamespace({
            scope: params.defaultScope,
            projectId: params.projectId,
            projectLabel: params.defaultProjectLabel,
            botId: params.defaultBotId,
          }),
          projectLabel: params.defaultProjectLabel,
          botId: params.defaultBotId,
          kind: params.defaultKind,
          content: cleaned,
          source: params.source,
          sourceRef: params.sourceRef,
          sourceLabel: params.sourceLabel,
        });
        return {
          actions: [{ action: "ADD", record: rec, reason: "降级规则直接入库" }],
          skipped: false,
          fallbackUsed: true,
        };
      }
    }
    return { actions: [], skipped: true, fallbackUsed: true };
  }
}

// ===== 4 大高价值自动沉淀闭环钩子 =====

/** 闭环 1：大厅中用户显式说出「记住 / 规范 / 作废」时即时提炼入库 */
export async function ingestExplicitLobbyMemory(params: {
  text: string;
  topicId: string;
  topicTitle?: string;
  mentionedBotIds?: readonly string[];
}): Promise<MemoryIngestionResult> {
  const targetBotId = params.mentionedBotIds?.length === 1 ? params.mentionedBotIds[0] : undefined;
  return extractAndReconcileMemory({
    rawText: params.text,
    source: "lobby_explicit",
    sourceRef: params.topicId,
    sourceLabel: params.topicTitle ? `想法大厅 · ${params.topicTitle.slice(0, 18)}` : "想法大厅指令",
    defaultScope: targetBotId ? "bot" : "team",
    defaultKind: "static",
    defaultBotId: targetBotId,
    allowDeterministicFallback: true,
    explicitOverridePinned: true,
  });
}

/** 闭环 2：任务验收通过（DONE）后异步提炼团队/项目定稿结论 */
export async function ingestApprovedTaskMemory(task: McpTaskRecord): Promise<MemoryIngestionResult> {
  const deliverable = [
    task.workSummary,
    task.prdReport,
    task.rdPlan,
    task.qaTestcases,
  ]
    .filter((s) => s && s.trim().length > 0)
    .map((s) => s.slice(0, 900))
    .join("\n\n");

  if (!deliverable.trim()) return { actions: [], skipped: true };

  const rawText = [
    `已验收通过的任务：${task.title || task.taskId}`,
    task.reviewNote ? `验收人确认意见：${task.reviewNote}` : "",
    `核心交付结论：\n${deliverable}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return extractAndReconcileMemory({
    rawText,
    source: "task_approved",
    sourceRef: task.taskId,
    sourceLabel: `验收通过 · ${(task.title || task.taskId).slice(0, 20)}`,
    defaultScope: task.projectId ? "project" : "team",
    defaultKind: "static",
    projectId: task.projectId,
    lockScope: true,
    allowDeterministicFallback: false,
  });
}

/** 闭环 3：任务被打回重做（REJECT）后，把教训直接沉淀进对应领队与执行者的个人记忆 */
export async function ingestRejectedTaskLesson(
  task: McpTaskRecord,
  feedback: string,
): Promise<MemoryIngestionResult> {
  const cleanFeedback = feedback.trim();
  const logistics = /补充|提供|缺少|索取|发给|还要|需要/.test(cleanFeedback) &&
    /资料|材料|附件|文档|需求信息|需求说明/.test(cleanFeedback) &&
    !/漏洞|错误|失败|漏掉|缺陷|用例|修复|校验|超时|回归/.test(cleanFeedback);
  const delegation = authorizesDefaults(cleanFeedback) && !/错误|缺陷|修复|失败|漏掉|校验|超时|回归/.test(cleanFeedback);
  if (!cleanFeedback || logistics || delegation) return { actions: [], skipped: true };

  const botIds = new Set<string>();
  if (task.leadBotId) botIds.add(task.leadBotId);
  if (task.assignedBotId) botIds.add(task.assignedBotId);
  for (const m of task.teamMembers ?? []) {
    if (m) botIds.add(m);
  }
  const targetBots = [...botIds].slice(0, 3);
  if (targetBots.length === 0) return { actions: [], skipped: true };

  const allActions: MemoryActionOutcome[] = [];
  const rawText = `任务「${task.title || task.taskId}」被验收人打回重做，必须吸取的修改意见与教训：${cleanFeedback}`;

  for (const botId of targetBots) {
    const res = await extractAndReconcileMemory({
      rawText,
      source: "task_rejected",
      sourceRef: task.taskId,
      sourceLabel: `打回教训 · ${(task.title || task.taskId).slice(0, 18)}`,
      defaultScope: "bot",
      lockScope: true,
      projectId: task.projectId,
      defaultKind: "lesson",
      defaultBotId: botId,
      allowDeterministicFallback: true,
    });
    allActions.push(...res.actions);
  }

  return {
    actions: allActions,
    skipped: allActions.every((a) => a.action === "NONE"),
  };
}

/** 闭环 4：大厅确认立项时，将综合出的清晰共识沉淀进对应项目记忆 */
export async function ingestDistilledTaskMemory(
  draft: Pick<DistilledTaskDraft, "title" | "summaryNote" | "acceptanceCriteria" | "requirement">,
  topicId: string,
  projectId?: string,
): Promise<MemoryIngestionResult> {
  const rawText = [
    `在大厅达成共识并立项的需求：${draft.title}`,
    draft.summaryNote ? `摘要：${draft.summaryNote}` : "",
    draft.acceptanceCriteria.length > 0
      ? `关键验收标准：\n${draft.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`
      : "",
    `需求核心：${draft.requirement.slice(0, 600)}`,
  ]
    .filter(Boolean)
    .join("\n");

  return extractAndReconcileMemory({
    rawText,
    source: "lobby_distill",
    sourceRef: topicId,
    sourceLabel: `大厅立项 · ${draft.title.slice(0, 18)}`,
    defaultScope: projectId ? "project" : "team",
    defaultKind: "dynamic",
    projectId,
    lockScope: true,
    allowDeterministicFallback: false,
  });
}

export { botNamespace, projectNamespace, teamNamespace };
