import {
  addMemoryRecord,
  botNamespace,
  buildMemoryContextBlock,
  forgetMemoryRecord,
  getMemoryById,
  getNamespaceProfile,
  hardDeleteMemoryRecord,
  isEmbeddingConfigured,
  listActiveByNamespace,
  localMemoryProvider,
  patchMemoryRecord,
  projectNamespace,
  resetMemoryStoreCache,
  searchMemories,
  subscribeMemoryEvents,
  teamNamespace,
} from "./memory-store.ts";
import {
  detectExplicitRememberIntent,
  extractAndReconcileMemory,
  ingestApprovedTaskMemory,
  ingestDistilledTaskMemory,
  ingestExplicitLobbyMemory,
  ingestRejectedTaskLesson,
} from "./memory-extractor.ts";
import type { MemoryProvider } from "./types.ts";

/**
 * 获取当前生效的记忆引擎：
 * 默认返回零依赖原生 LocalMemoryProvider（融合 Supermemory 数据模型 + Mem0 裁决闭环）。
 * 预留外部 Provider 切换口（如后续需外接 Supermemory Local/Cloud 或 Mem0 服务，可在此挂载 Adapter）。
 */
export function getActiveMemoryProvider(): MemoryProvider {
  return localMemoryProvider;
}

export {
  addMemoryRecord,
  botNamespace,
  buildMemoryContextBlock,
  detectExplicitRememberIntent,
  extractAndReconcileMemory,
  forgetMemoryRecord,
  getMemoryById,
  getNamespaceProfile,
  hardDeleteMemoryRecord,
  ingestApprovedTaskMemory,
  ingestDistilledTaskMemory,
  ingestExplicitLobbyMemory,
  ingestRejectedTaskLesson,
  isEmbeddingConfigured,
  listActiveByNamespace,
  localMemoryProvider,
  patchMemoryRecord,
  projectNamespace,
  resetMemoryStoreCache,
  searchMemories,
  subscribeMemoryEvents,
  teamNamespace,
};

export type * from "./types.ts";
