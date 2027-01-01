import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config/env.ts";
import type {
  AddMemoryInput,
  MemoryListFilter,
  MemoryProvider,
  MemoryRecord,
  MemoryRecordView,
  MemoryScope,
  MemorySearchHit,
  MemorySearchOptions,
  MemorySnapshot,
  NamespaceProfile,
} from "./types.ts";

/**
 * 原生零依赖团队记忆存储与中文混合检索引擎：
 * - 持久化至 `.runtime/memories.json`，零外部服务依赖，兼容桌面端打包；
 * - 中文二元/三元词元 + 英文词项 BM25 打分 + 标签/项目加成 + EXTENDS 关系链展开 + 时间衰减；
 * - 若配置了可选 Embedding 环境变量（MEMORY_EMBEDDING_URL + MEMORY_EMBEDDING_API_KEY），
 *   自动叠加余弦向量相似度形成双路混合召回，未配置则纯本地毫秒级运行。
 */

const memoryBus = new EventEmitter();
memoryBus.setMaxListeners(100);

let cache: MemoryRecord[] | null = null;
let lastStorePath: string | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

function getStorePath(): string {
  const override = process.env.MEMORY_STORE_PATH?.trim();
  if (override) return override;
  const cfg = loadConfig();
  return join(cfg.projectRoot, ".runtime", "memories.json");
}

function ensureLoaded(): MemoryRecord[] {
  const path = getStorePath();
  if (cache && lastStorePath === path) return cache;
  lastStorePath = path;

  if (existsSync(path)) {
    try {
      const raw = readFileSync(path, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        cache = parsed.filter(
          (item): item is MemoryRecord =>
            Boolean(item && typeof item === "object" && typeof (item as MemoryRecord).id === "string"),
        );
        return cache;
      }
    } catch {
      // 损坏文件回退为空数组
    }
  }
  cache = [];
  return cache;
}

function persist(): void {
  const path = getStorePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(ensureLoaded(), null, 2), "utf8");
}

export function resetMemoryStoreCache(): void {
  cache = null;
  lastStorePath = null;
}

export function subscribeMemoryEvents(listener: (snapshot: MemorySnapshot) => void): () => void {
  memoryBus.on("update", listener);
  return () => memoryBus.off("update", listener);
}

function emitMemoryUpdate(): void {
  memoryBus.emit("update", localMemoryProvider.getSnapshot());
}

// ===== Namespace 规范化 =====

export function teamNamespace(): string {
  return "team:global";
}

export function botNamespace(botId: string): string {
  return `bot:${botId.trim()}`;
}

export function slugifyProject(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\u4e00-\u9fa5_-]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 32) || "general";
}

export function projectNamespace(labelOrSlug: string): string {
  const raw = labelOrSlug.trim();
  if (raw.startsWith("project:")) return raw;
  return `project:${slugifyProject(raw)}`;
}

export function resolveNamespace(input: {
  scope: MemoryScope;
  namespace?: string;
  projectId?: string;
  projectLabel?: string;
  botId?: string;
}): string {
  if (input.scope === "project" && input.projectId) return "project:" + input.projectId;
  if (input.namespace?.trim()) return input.namespace.trim();
  if (input.scope === "team") return teamNamespace();
  if (input.scope === "bot" && input.botId?.trim()) return botNamespace(input.botId);
  if (input.scope === "project" && input.projectLabel?.trim()) {
    return projectNamespace(input.projectLabel);
  }
  return teamNamespace();
}

export function isMemoryExpired(record: MemoryRecord, nowMs = Date.now()): boolean {
  if (record.pinned) return false;
  if (!record.forgetAfter) return false;
  const ts = Date.parse(record.forgetAfter);
  return Number.isFinite(ts) && ts <= nowMs;
}

export function isMemoryActive(record: MemoryRecord, nowMs = Date.now()): boolean {
  return record.isLatest && !record.forgotten && !isMemoryExpired(record, nowMs);
}

// ===== 中文 + 英文轻量词元化 & BM25 混合打分 =====

const STOP_CHARS = new Set([
  "的", "了", "在", "是", "我", "有", "和", "就", "不", "人", "都", "一", "上", "也", "很",
  "到", "说", "要", "去", "你", "会", "着", "看", "好", "这", "那", "呢", "吧", "吗", "啊",
  "嗯", "呀", "哦", "被", "把", "给", "对", "与", "及", "等", "以", "为", "之", "中", "大",
]);

export function tokenizeForSearch(text: string): string[] {
  const raw = String(text ?? "").toLowerCase();
  const tokens: string[] = [];

  // 1. 英文/数字词项（如 ota、pdf、snake_case、v2）
  const asciiMatches = raw.match(/[a-z0-9_+-]{2,}/g) ?? [];
  for (const word of asciiMatches) {
    tokens.push(word);
  }

  // 2. 中文连续片段拆 2-gram / 3-gram（兼顾召回与精度）
  const zhRuns = raw.match(/[\u4e00-\u9fa5]+/g) ?? [];
  for (const run of zhRuns) {
    if (run.length === 1) {
      if (!STOP_CHARS.has(run)) tokens.push(run);
      continue;
    }
    if (run.length <= 4) {
      tokens.push(run);
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const bi = run.slice(i, i + 2);
      if (!STOP_CHARS.has(bi[0]) || !STOP_CHARS.has(bi[1])) {
        tokens.push(bi);
      }
      if (i < run.length - 2) {
        tokens.push(run.slice(i, i + 3));
      }
    }
  }

  return tokens;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function isEmbeddingConfigured(): boolean {
  return Boolean(
    process.env.MEMORY_EMBEDDING_URL?.trim() &&
      process.env.MEMORY_EMBEDDING_API_KEY?.trim() &&
      process.env.MEMORY_EMBEDDING_MODEL?.trim(),
  );
}

async function computeOptionalEmbedding(text: string): Promise<number[] | undefined> {
  if (!isEmbeddingConfigured()) return undefined;
  const baseUrl = process.env.MEMORY_EMBEDDING_URL!.trim().replace(/\/+$/, "");
  const apiKey = process.env.MEMORY_EMBEDDING_API_KEY!.trim();
  const model = process.env.MEMORY_EMBEDDING_MODEL!.trim();
  const endpoint = baseUrl.endsWith("/embeddings") ? baseUrl : `${baseUrl}/embeddings`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: text.slice(0, 1500) }),
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const vec = json.data?.[0]?.embedding;
    return Array.isArray(vec) && vec.length > 0 ? vec : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function toRecordView(record: MemoryRecord, byId: ReadonlyMap<string, MemoryRecord>, nowMs: number): MemoryRecordView {
  const prev = record.supersedesId ? byId.get(record.supersedesId) : undefined;
  const parent = record.extendsId ? byId.get(record.extendsId) : undefined;
  return {
    ...record,
    tags: [...record.tags],
    supersedesContent: prev?.content,
    extendsContent: parent?.content,
    expired: isMemoryExpired(record, nowMs),
  };
}

// ===== 核心存储操作 =====

export function getMemoryById(id: string): MemoryRecord | undefined {
  return ensureLoaded().find((r) => r.id === id);
}

export async function addMemoryRecord(input: AddMemoryInput): Promise<MemoryRecord> {
  const all = ensureLoaded();
  const now = nowIso();
  const namespace = resolveNamespace(input);
  const content = input.content.trim();
  if (!content) {
    throw new Error("记忆内容不能为空");
  }

  const embedding = await computeOptionalEmbedding(content);
  const record: MemoryRecord = {
    id: `mem-${randomUUID().slice(0, 8)}`,
    scope: input.scope,
    namespace,
    projectId: input.projectId,
    projectLabel: input.projectLabel?.trim() || undefined,
    botId: input.botId?.trim() || undefined,
    kind: input.kind,
    content,
    tags: [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))].slice(0, 8),
    confidence: Math.max(0.1, Math.min(1, input.confidence ?? 0.9)),
    pinned: Boolean(input.pinned),
    isLatest: true,
    supersedesId: input.supersedesId,
    extendsId: input.extendsId,
    forgetAfter: input.forgetAfter,
    source: input.source,
    sourceRef: input.sourceRef,
    sourceLabel: input.sourceLabel,
    embedding,
    createdAt: now,
    updatedAt: now,
    recallCount: 0,
  };

  // Supermemory UPDATES 语义：若取代旧记忆，将旧记忆标为 isLatest=false 但保留用于审计溯源
  if (input.supersedesId) {
    const oldRec = all.find((r) => r.id === input.supersedesId);
    if (oldRec && oldRec.namespace === namespace && oldRec.projectId === input.projectId) {
      oldRec.isLatest = false;
      oldRec.supersededById = record.id;
      oldRec.updatedAt = now;
      if (!record.projectLabel && oldRec.projectLabel) {
        record.projectLabel = oldRec.projectLabel;
      }
      if (!record.botId && oldRec.botId) {
        record.botId = oldRec.botId;
      }
    }
  }

  all.unshift(record);
  persist();
  emitMemoryUpdate();
  return { ...record, tags: [...record.tags] };
}

export function patchMemoryRecord(
  id: string,
  patch: { content?: string; pinned?: boolean; tags?: string[]; kind?: MemoryRecord["kind"] },
): MemoryRecord | undefined {
  const all = ensureLoaded();
  const target = all.find((r) => r.id === id);
  if (!target) return undefined;

  if (typeof patch.content === "string" && patch.content.trim()) {
    target.content = patch.content.trim();
  }
  if (typeof patch.pinned === "boolean") {
    target.pinned = patch.pinned;
  }
  if (Array.isArray(patch.tags)) {
    target.tags = [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 8);
  }
  if (patch.kind) {
    target.kind = patch.kind;
  }
  target.updatedAt = nowIso();
  persist();
  emitMemoryUpdate();
  return { ...target, tags: [...target.tags] };
}

export function forgetMemoryRecord(id: string): boolean {
  const all = ensureLoaded();
  const target = all.find((r) => r.id === id);
  if (!target) return false;
  target.forgotten = true;
  target.isLatest = false;
  target.updatedAt = nowIso();
  persist();
  emitMemoryUpdate();
  return true;
}

export function hardDeleteMemoryRecord(id: string): boolean {
  const all = ensureLoaded();
  const idx = all.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  all.splice(idx, 1);
  persist();
  emitMemoryUpdate();
  return true;
}

export function listActiveByNamespace(namespace: string, limit = 30): MemoryRecord[] {
  const nowMs = Date.now();
  return ensureLoaded()
    .filter((r) => r.namespace === namespace && isMemoryActive(r, nowMs))
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    })
    .slice(0, limit);
}

export function getNamespaceProfile(namespace: string): NamespaceProfile {
  const active = listActiveByNamespace(namespace, 60);
  const staticFacts = active.filter((r) => r.kind === "static").slice(0, 12);
  const dynamicFacts = active.filter((r) => r.kind === "dynamic").slice(0, 8);
  const lessons = active.filter((r) => r.kind === "lesson").slice(0, 8);
  return {
    namespace,
    staticFacts,
    dynamicFacts,
    lessons,
    updatedAt: active[0]?.updatedAt ?? nowIso(),
  };
}

function visibleTo(record: MemoryRecord, opts: MemorySearchOptions): boolean {
  if (record.projectId && record.projectId !== opts.projectId) return false;
  if (record.scope === "project") {
    return !!opts.projectId && record.projectId === opts.projectId && record.namespace === "project:" + opts.projectId;
  }
  if (record.scope === "bot") {
    return !!opts.botId && record.botId === opts.botId && record.namespace === botNamespace(opts.botId);
  }
  return record.scope === "team" && record.namespace === teamNamespace();
}

export async function searchMemories(
  query: string,
  opts: MemorySearchOptions = {},
): Promise<MemorySearchHit[]> {
  const nowMs = Date.now();
  const all = ensureLoaded();
  const limit = opts.limit ?? 8;
  const includeRelated = opts.includeRelated !== false;
  const includeHistory = Boolean(opts.includeHistory);

  const candidates = all.filter((r) => {
    if (!visibleTo(r, opts)) return false;
    if (!includeHistory && !isMemoryActive(r, nowMs)) return false;
    if (includeHistory && r.forgotten) return false;
    if (opts.namespaces && opts.namespaces.length > 0 && !opts.namespaces.includes(r.namespace)) {
      return false;
    }
    if (opts.scopes && opts.scopes.length > 0 && !opts.scopes.includes(r.scope)) {
      return false;
    }
    if (opts.botId && r.scope === "bot" && r.botId !== opts.botId) {
      return false;
    }
    return true;
  });

  if (candidates.length === 0) return [];

  const qClean = query.trim().toLowerCase();
  if (!qClean) {
    return candidates.slice(0, limit).map((record) => ({
      record,
      score: record.pinned ? 1.5 : 1,
      related: [],
    }));
  }

  const qTokens = tokenizeForSearch(qClean);
  const qTokenSet = new Set(qTokens);
  const queryVec = await computeOptionalEmbedding(qClean);

  // 计算语料文档频率（DF）用于轻量 BM25 加权
  const docTokensList = candidates.map((r) => {
    const searchable = `${r.content} ${r.tags.join(" ")} ${r.projectLabel ?? ""}`;
    return tokenizeForSearch(searchable);
  });
  const df = new Map<string, number>();
  for (const toks of docTokensList) {
    const unique = new Set(toks);
    for (const t of unique) {
      if (qTokenSet.has(t)) {
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }
  }
  const N = candidates.length;
  const avgLen =
    docTokensList.reduce((sum, toks) => sum + toks.length, 0) / Math.max(1, N);

  const scored: Array<{ record: MemoryRecord; score: number }> = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const r = candidates[i];
    const toks = docTokensList[i];
    const tfMap = new Map<string, number>();
    for (const t of toks) {
      if (qTokenSet.has(t)) tfMap.set(t, (tfMap.get(t) ?? 0) + 1);
    }

    let bm25 = 0;
    const k1 = 1.2;
    const b = 0.75;
    for (const [term, tf] of tfMap.entries()) {
      const docFreq = df.get(term) ?? 1;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      bm25 += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * toks.length) / Math.max(1, avgLen)));
    }

    // 精确子串与标签命中加成
    let bonus = 0;
    const contentLower = r.content.toLowerCase();
    if (qClean.length >= 2 && contentLower.includes(qClean)) {
      bonus += 2.5;
    }
    for (const tag of r.tags) {
      if (tag.length >= 2 && qClean.includes(tag.toLowerCase())) {
        bonus += 1.6;
      }
    }
    if (r.projectLabel && r.projectLabel.length >= 2 && qClean.includes(r.projectLabel.toLowerCase())) {
      bonus += 2.0;
    }

    // 可选向量余弦混合得分
    let vecScore = 0;
    if (queryVec && r.embedding) {
      vecScore = Math.max(0, cosineSimilarity(queryVec, r.embedding)) * 4.5;
    }

    const baseRelevance = bm25 + bonus + vecScore;
    if (baseRelevance <= 0.05) continue;

    // 记忆新鲜度与类型权重（Supermemory 风格：static/lesson 稳定，dynamic 随天数轻衰减）
    const ageDays = Math.max(0, (nowMs - Date.parse(r.updatedAt)) / 86_400_000);
    const decay =
      r.pinned || r.kind === "static"
        ? 1.0
        : r.kind === "lesson"
          ? 1.08
          : Math.exp(-ageDays / 21);
    const pinBoost = r.pinned ? 1.2 : 1.0;

    scored.push({
      record: r,
      score: Number((baseRelevance * decay * pinBoost * r.confidence).toFixed(3)),
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, limit);

  const activeById = new Map(
    candidates.filter((r) => isMemoryActive(r, nowMs)).map((r) => [r.id, r]),
  );

  return top.map((hit) => {
    const related: MemoryRecord[] = [];
    if (includeRelated) {
      // 双向展开 EXTENDS 关系链
      if (hit.record.extendsId) {
        const parent = activeById.get(hit.record.extendsId);
        if (parent) related.push(parent);
      }
      for (const candidate of activeById.values()) {
        if (candidate.extendsId === hit.record.id && candidate.id !== hit.record.id) {
          related.push(candidate);
        }
      }
    }
    return {
      record: hit.record,
      score: hit.score,
      related: related.slice(0, 3),
    };
  });
}

/**
 * 为大厅发言 / 智能派单 / AI同事执行构建克制的「记忆上下文注入块」：
 * - 自动拼装：① 团队长期规范（static）+ ② 当前 AI同事的个人教训与偏好（bot:<id>）+ ③ 与当前主题最相关的检索记忆与 EXTENDS 补充；
 * - 严格控字数（默认 <= 700 字），并递增被召回条目的 recallCount。
 */
export async function buildMemoryContextBlock(params: {
  projectId?: string;
  query: string;
  botId?: string;
  maxChars?: number;
  touchRecall?: boolean;
}): Promise<{ text: string; recalledIds: string[] }> {
  const maxChars = params.maxChars ?? 700;
  const teamProfile = getNamespaceProfile(teamNamespace());
  const botProfile = params.botId ? getNamespaceProfile(botNamespace(params.botId)) : null;

  const hits = await searchMemories(params.query, {
    limit: 6,
    includeRelated: true,
    botId: params.botId,
    projectId: params.projectId,
  });

  const usedIds = new Set<string>();
  const lines: string[] = [];

  const pushSection = (header: string, items: readonly MemoryRecord[], maxItems: number): void => {
    const picked: MemoryRecord[] = [];
    for (const item of items) {
      if (!visibleTo(item, params) || usedIds.has(item.id)) continue;
      usedIds.add(item.id);
      picked.push(item);
      if (picked.length >= maxItems) break;
    }
    if (picked.length === 0) return;
    lines.push(header);
    for (const item of picked) {
      const prefix = item.projectLabel ? `[${item.projectLabel}] ` : "";
      lines.push(`- ${prefix}${item.content}`);
    }
  };

  // 1. 团队长期规范（优先置顶与最新 static）
  pushSection("【团队共识与长期规范】", teamProfile.staticFacts, 4);

  // 2. 该 AI同事的个人踩坑教训与偏好（被打回后沉淀的关键经验）
  if (botProfile) {
    const botItems = [...botProfile.lessons, ...botProfile.staticFacts];
    pushSection("【你的个人经验与历史教训（务必遵守，避免重犯）】", botItems, 4);
  }

  // 3. 与当前问题/任务高度相关的动态与项目记忆（含 EXTENDS 细节）
  const relevantItems: MemoryRecord[] = [];
  for (const hit of hits) {
    relevantItems.push(hit.record);
    for (const rel of hit.related) {
      relevantItems.push(rel);
    }
  }
  pushSection("【当前相关历史记忆】", relevantItems, 5);

  if (lines.length === 0) {
    return { text: "", recalledIds: [] };
  }

  let text = lines.join("\n");
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars - 1)}…`;
  }

  const recalledIds = [...usedIds];
  if (params.touchRecall !== false && recalledIds.length > 0) {
    const all = ensureLoaded();
    const now = nowIso();
    let changed = false;
    for (const r of all) {
      if (usedIds.has(r.id)) {
        r.recallCount = (r.recallCount ?? 0) + 1;
        r.lastRecalledAt = now;
        changed = true;
      }
    }
    if (changed) {
      persist();
    }
  }

  return { text, recalledIds };
}

// ===== 默认本地 MemoryProvider 实现 =====

export const localMemoryProvider: MemoryProvider = {
  name: "local-hybrid",

  list(filter: MemoryListFilter = {}): MemoryRecordView[] {
    const nowMs = Date.now();
    const all = ensureLoaded();
    const byId = new Map(all.map((r) => [r.id, r]));
    const q = (filter.query ?? "").trim().toLowerCase();

    return all
      .filter((r) => {
        if (r.forgotten) return false;
        if (!filter.includeHistory && !isMemoryActive(r, nowMs)) return false;
        if (filter.scope && filter.scope !== "all" && r.scope !== filter.scope) return false;
        if (filter.namespace && r.namespace !== filter.namespace) return false;
        if (filter.botId && r.botId !== filter.botId) return false;
        if (filter.kind && filter.kind !== "all" && r.kind !== filter.kind) return false;
        if (q) {
          const hay = `${r.content} ${r.tags.join(" ")} ${r.projectLabel ?? ""} ${r.namespace}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.isLatest !== b.isLatest) return a.isLatest ? -1 : 1;
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .map((r) => toRecordView(r, byId, nowMs));
  },

  getProfile(namespace: string): NamespaceProfile {
    return getNamespaceProfile(namespace);
  },

  search(query: string, opts?: MemorySearchOptions): Promise<MemorySearchHit[]> {
    return searchMemories(query, opts);
  },

  addRecord(input: AddMemoryInput): Promise<MemoryRecord> {
    return addMemoryRecord(input);
  },

  updateRecord(id, patch): MemoryRecord | undefined {
    return patchMemoryRecord(id, patch);
  },

  forget(id: string): boolean {
    return forgetMemoryRecord(id);
  },

  getSnapshot(filter?: MemoryListFilter): MemorySnapshot {
    const nowMs = Date.now();
    const all = ensureLoaded();
    const active = all.filter((r) => isMemoryActive(r, nowMs));
    const historyCount = all.filter((r) => !r.forgotten && !isMemoryActive(r, nowMs)).length;

    const projectMap = new Map<string, { namespace: string; label: string; count: number }>();
    let teamCount = 0;
    let projectCount = 0;
    let botCount = 0;

    for (const r of active) {
      if (r.scope === "team") teamCount += 1;
      else if (r.scope === "bot") botCount += 1;
      else if (r.scope === "project") {
        projectCount += 1;
        const existing = projectMap.get(r.namespace);
        if (existing) {
          existing.count += 1;
        } else {
          projectMap.set(r.namespace, {
            namespace: r.namespace,
            label: r.projectLabel || r.namespace.replace(/^project:/, ""),
            count: 1,
          });
        }
      }
    }

    return {
      provider: "local-hybrid",
      embeddingEnabled: isEmbeddingConfigured(),
      totalActive: active.length,
      totalHistory: historyCount,
      byScope: { team: teamCount, project: projectCount, bot: botCount },
      projects: [...projectMap.values()].sort((a, b) => b.count - a.count),
      memories: this.list(filter),
    };
  },
};
