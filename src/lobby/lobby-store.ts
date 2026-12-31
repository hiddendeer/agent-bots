import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotBackendType, BotRole } from "../blackboard/bot-store.ts";
import type { TaskType } from "../blackboard/state.ts";
import { loadConfig } from "../config/env.ts";

export interface LobbyMessage {
  readonly id: string;
  readonly role: "user" | "bot" | "system";
  readonly ts: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly authorRole?: BotRole;
  readonly backendType?: BotBackendType;
  readonly content: string;
  /** 回复形态：chat（自然群聊气泡）/ handoff（转交同事接力）/ proposal（旧方案卡）/ task_confirm（管理员综合待确认任务卡） */
  readonly kind?: "chat" | "handoff" | "proposal" | "task_confirm";
  /** task_confirm 携带的完整去噪任务草稿 */
  readonly taskDraft?: {
    readonly title: string;
    readonly mode: TaskType;
    readonly maxMembers: number;
    readonly maxRounds: number;
    readonly requiredTags: string[];
    readonly requirement: string;
    readonly acceptanceCriteria: string[];
    readonly filteredNoiseCount: number;
    readonly summaryNote: string;
  };
  draftDismissed?: boolean;
  /** handoff 目标同事 botId 与展示名 */
  readonly handoffToBotId?: string;
  readonly handoffToName?: string;
  /** 若为 Bot 方案，附带可一键转任务的精炼字段 */
  readonly isProposal?: boolean;
  readonly proposedTitle?: string;
  readonly summary?: string;
  readonly suggestedMode?: TaskType;
  readonly proposedTags?: string[];
  readonly missingCapabilities?: string[];
  readonly durationMs?: number;
  readonly targetBotIds?: string[];
  linkedTaskId?: string;
}

export interface LobbyTopic {
  readonly id: string;
  title: string;
  readonly createdAt: string;
  updatedAt: string;
  readonly messages: LobbyMessage[];
}

const DEFAULT_WELCOME_TOPIC_ID = "topic-welcome";
let cache: LobbyTopic[] | null = null;

function storePath(): string {
  const cfg = loadConfig();
  return join(cfg.projectRoot, ".runtime", "lobby.json");
}

function nowIso(): string {
  return new Date().toISOString();
}

function ensureDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function saveTopics(topics: LobbyTopic[]): void {
  const path = storePath();
  ensureDir(path);
  const temp = path + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(topics, null, 2), "utf8");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function seedTopic(): LobbyTopic {
  const ts = nowIso();
  return {
    id: DEFAULT_WELCOME_TOPIC_ID,
    title: "新想法讨论",
    createdAt: ts,
    updatedAt: ts,
    messages: [
      {
        id: `msg-${randomUUID().slice(0, 8)}`,
        role: "system",
        ts,
        authorId: "lobby-admin",
        authorName: "大厅引导",
        content: "说出你的想法或问题，空闲且相关的 Bot 会自动出方案；也可以点某条方案一键转为任务上看板。",
      },
    ],
  };
}

function ensureLoaded(): LobbyTopic[] {
  if (cache) return cache;
  const path = storePath();
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        cache = parsed as LobbyTopic[];
        return cache;
      }
    } catch {
      // ignore corrupted file and reseed
    }
  }
  cache = [seedTopic()];
  saveTopics(cache);
  return cache;
}

export function listLobbyTopics(): LobbyTopic[] {
  const topics = ensureLoaded();
  return [...topics].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getLobbyTopic(topicId: string): LobbyTopic | undefined {
  return ensureLoaded().find((t) => t.id === topicId);
}

export function createLobbyTopic(title?: string): LobbyTopic {
  const topics = ensureLoaded();
  const ts = nowIso();
  const topic: LobbyTopic = {
    id: `topic-${randomUUID().slice(0, 8)}`,
    title: title?.trim().slice(0, 48) || "新想法讨论",
    createdAt: ts,
    updatedAt: ts,
    messages: [],
  };
  topics.unshift(topic);
  saveTopics(topics);
  return topic;
}

export function deleteLobbyTopic(topicId: string): boolean {
  const topics = ensureLoaded();
  const idx = topics.findIndex((t) => t.id === topicId);
  if (idx === -1) return false;
  topics.splice(idx, 1);
  if (topics.length === 0) {
    topics.push(seedTopic());
  }
  saveTopics(topics);
  return true;
}

export function appendLobbyMessage(topicId: string, message: LobbyMessage): LobbyTopic {
  const topics = ensureLoaded();
  let topic = topics.find((t) => t.id === topicId);
  if (!topic) {
    topic = createLobbyTopic(message.content.slice(0, 22));
  }
  // 第一条用户消息自动命名默认标题
  const hasUserMsg = topic.messages.some((m) => m.role === "user");
  if (!hasUserMsg && message.role === "user" && (topic.title === "新想法讨论" || !topic.title.trim())) {
    const clean = message.content.replace(/\s+/g, " ").trim();
    topic.title = clean.length > 22 ? `${clean.slice(0, 22)}…` : clean;
  }
  topic.messages.push(message);
  topic.updatedAt = nowIso();
  saveTopics(topics);
  return topic;
}

export function linkLobbyMessageToTask(topicId: string, messageId: string, taskId: string): LobbyTopic | undefined {
  const topics = ensureLoaded();
  const topic = topics.find((t) => t.id === topicId);
  if (!topic) return undefined;
  const msg = topic.messages.find((m) => m.id === messageId);
  if (!msg) return undefined;
  const updatedAt = nowIso();
  const messages = topic.messages.map((m) => m === msg ? { ...m, linkedTaskId: taskId } : m);
  saveTopics(topics.map((t) => t === topic ? { ...topic, messages, updatedAt } : t));
  msg.linkedTaskId = taskId;
  topic.updatedAt = updatedAt;
  return topic;
}

export function dismissLobbyTaskConfirm(topicId: string, messageId: string): LobbyTopic | undefined {
  const topics = ensureLoaded();
  const topic = topics.find((t) => t.id === topicId);
  if (!topic) return undefined;
  const msg = topic.messages.find((m) => m.id === messageId);
  if (msg) {
    msg.draftDismissed = true;
    topic.updatedAt = nowIso();
    saveTopics(topics);
  }
  return topic;
}
