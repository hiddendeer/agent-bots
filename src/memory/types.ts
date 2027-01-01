/**
 * 团队记忆系统统一类型定义与可插拔 Provider 接口
 * 融合设计：
 * - Supermemory：三层 Namespace（team / project / bot）、static/dynamic 双轨画像、
 *   UPDATES/EXTENDS 版本演进链（isLatest 审计保留）、临时上下文自动过期（forgetAfter）
 * - Mem0（Apache-2.0）：两阶段管道（Extract 原子事实抽取 -> Reconcile ADD/UPDATE/EXTEND/DELETE/NONE）
 */

export type MemoryScope = "team" | "project" | "bot";

export type MemoryKind = "static" | "dynamic" | "lesson";

export type MemorySource =
  | "task_approved"
  | "task_rejected"
  | "lobby_explicit"
  | "lobby_distill"
  | "manual";

export type MemoryReconcileAction = "ADD" | "UPDATE" | "EXTEND" | "DELETE" | "NONE";

export interface MemoryRecord {
  readonly projectId?: string;
  readonly id: string;
  readonly scope: MemoryScope;
  readonly namespace: string;
  projectLabel?: string;
  botId?: string;
  kind: MemoryKind;
  content: string;
  tags: string[];
  confidence: number;
  pinned: boolean;
  isLatest: boolean;
  forgotten?: boolean;
  /** Supermemory UPDATES 链：取代了哪条旧记忆 */
  supersedesId?: string;
  /** 被哪条新记忆取代 */
  supersededById?: string;
  /** Supermemory EXTENDS 链：补充完善了哪条记忆 */
  extendsId?: string;
  /** 动态记忆到期自动淡出时间（ISO 字符串） */
  forgetAfter?: string;
  readonly source: MemorySource;
  readonly sourceRef?: string;
  readonly sourceLabel?: string;
  /** 可选：配置外部 Embedding API 时缓存的向量 */
  embedding?: number[];
  readonly createdAt: string;
  updatedAt: string;
  lastRecalledAt?: string;
  recallCount: number;
}

export interface MemoryRecordView extends MemoryRecord {
  /** 若取代了旧记忆，附带旧结论摘要方便前端折叠溯源 */
  readonly supersedesContent?: string;
  /** 若补充了某条记忆，附带父记忆摘要 */
  readonly extendsContent?: string;
  /** 是否已过动态衰减有效期 */
  readonly expired: boolean;
}

export interface NamespaceProfile {
  readonly namespace: string;
  readonly staticFacts: MemoryRecord[];
  readonly dynamicFacts: MemoryRecord[];
  readonly lessons: MemoryRecord[];
  readonly updatedAt: string;
}

export interface MemorySearchOptions {
  readonly projectId?: string;
  readonly namespaces?: readonly string[];
  readonly scopes?: readonly MemoryScope[];
  readonly botId?: string;
  readonly limit?: number;
  readonly includeRelated?: boolean;
  readonly includeHistory?: boolean;
}

export interface MemorySearchHit {
  readonly record: MemoryRecord;
  readonly score: number;
  readonly related: MemoryRecord[];
}

export interface MemoryListFilter {
  readonly scope?: MemoryScope | "all";
  readonly namespace?: string;
  readonly botId?: string;
  readonly kind?: MemoryKind | "all";
  readonly query?: string;
  readonly includeHistory?: boolean;
}

export interface AddMemoryInput {
  readonly projectId?: string;
  readonly scope: MemoryScope;
  readonly namespace?: string;
  readonly projectLabel?: string;
  readonly botId?: string;
  readonly kind: MemoryKind;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly confidence?: number;
  readonly pinned?: boolean;
  readonly supersedesId?: string;
  readonly extendsId?: string;
  readonly forgetAfter?: string;
  readonly source: MemorySource;
  readonly sourceRef?: string;
  readonly sourceLabel?: string;
}

export interface MemoryActionOutcome {
  readonly action: MemoryReconcileAction;
  readonly record?: MemoryRecord;
  readonly targetId?: string;
  readonly reason?: string;
}

export interface MemoryIngestionResult {
  readonly actions: MemoryActionOutcome[];
  readonly skipped: boolean;
  readonly fallbackUsed?: boolean;
}

export interface MemorySnapshot {
  readonly provider: string;
  readonly embeddingEnabled: boolean;
  readonly totalActive: number;
  readonly totalHistory: number;
  readonly byScope: {
    readonly team: number;
    readonly project: number;
    readonly bot: number;
  };
  readonly projects: Array<{
    readonly namespace: string;
    readonly label: string;
    readonly count: number;
  }>;
  readonly memories: MemoryRecordView[];
}

/**
 * 可插拔记忆引擎接口：
 * 默认使用内置零依赖 LocalMemoryProvider；后续也可切换外部 Supermemory / Mem0 Adapter。
 */
export interface MemoryProvider {
  readonly name: string;
  list(filter?: MemoryListFilter): MemoryRecordView[];
  getProfile(namespace: string): NamespaceProfile;
  search(query: string, opts?: MemorySearchOptions): Promise<MemorySearchHit[]>;
  addRecord(input: AddMemoryInput): Promise<MemoryRecord>;
  updateRecord(id: string, patch: { content?: string; pinned?: boolean; tags?: string[]; kind?: MemoryKind }): MemoryRecord | undefined;
  forget(id: string): boolean;
  getSnapshot(filter?: MemoryListFilter): MemorySnapshot;
}
