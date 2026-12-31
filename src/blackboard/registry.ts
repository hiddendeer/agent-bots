import {
  type BotProfile,
  type BotRole,
  listBots,
  scoreAndSelectBot,
} from "./bot-store.ts";
import type { TaskType } from "./state.ts";

export type { BotRole };

/**
 * Bot 能力卡兼容类型（由持久化 bot-store.ts 驱动）。
 */
export interface BotCapability {
  readonly id: string;
  readonly name: string;
  readonly role: BotRole;
  readonly enabled: boolean;
  readonly tags: readonly string[];
  readonly supportedTaskTypes: readonly TaskType[];
  readonly skills: readonly string[];
  readonly inlineSkillFiles: readonly string[];
  readonly tools: readonly string[];
  readonly systemPrompt: string;
  readonly priority: number;
  readonly maxConcurrency: number;
  readonly creditScore: number;
}

function toCapability(bot: BotProfile): BotCapability {
  return bot;
}

export function getBotRegistry(): BotCapability[] {
  return listBots({ includeDisabled: true }).map(toCapability);
}

/**
 * 确定性合同网认领（0 Token 过滤 + 信用分/权重/空闲度综合评分定标）。
 */
export function selectBotForRole(role: BotRole, taskType: TaskType): BotCapability {
  const result = scoreAndSelectBot({ role, taskType });
  if (!result.chosen) {
    throw new Error(result.reason || `No bot available for role="${role}" and taskType="${taskType}".`);
  }
  return toCapability(result.chosen);
}
