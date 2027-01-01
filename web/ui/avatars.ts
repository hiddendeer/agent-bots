import type { BotRole } from "../../src/blackboard/bot-store";
import type { LobbyMessage } from "../../src/lobby/lobby-store";
import type { Bot } from "./data";

export interface PresetAvatar {
  readonly id: string;
  readonly label: string;
  readonly src: string;
}

export const PRESET_AVATARS: readonly PresetAvatar[] = [
  { id: "avatar-01", label: "研发拆解（蓝西装）", src: "/avatars/avatar-01.webp" },
  { id: "avatar-02", label: "研发工程师（卫衣）", src: "/avatars/avatar-02.webp" },
  { id: "avatar-03", label: "QA 测试（清单）", src: "/avatars/avatar-03.webp" },
  { id: "avatar-04", label: "产品评审（数据分析）", src: "/avatars/avatar-04.webp" },
  { id: "avatar-05", label: "运维 / 仓库", src: "/avatars/avatar-05.webp" },
  { id: "avatar-06", label: "UI 设计师", src: "/avatars/avatar-06.webp" },
  { id: "avatar-07", label: "项目经理", src: "/avatars/avatar-07.webp" },
  { id: "avatar-08", label: "协作顾问（米白）", src: "/avatars/avatar-08.webp" },
  { id: "avatar-09", label: "AI 助理", src: "/avatars/avatar-09.webp" },
  { id: "avatar-10", label: "业务分析师", src: "/avatars/avatar-10.webp" },
  { id: "avatar-11", label: "方案架构师", src: "/avatars/avatar-11.webp" },
  { id: "avatar-12", label: "客服支持", src: "/avatars/avatar-12.webp" },
  { id: "avatar-13", label: "合规审计师", src: "/avatars/avatar-13.webp" },
  { id: "avatar-14", label: "代码审查官", src: "/avatars/avatar-14.webp" },
  { id: "avatar-15", label: "专项顾问（暖粉）", src: "/avatars/avatar-15.webp" },
  { id: "avatar-16", label: "后端架构师", src: "/avatars/avatar-16.webp" },
  { id: "avatar-17", label: "验收验证官", src: "/avatars/avatar-17.webp" },
  { id: "avatar-18", label: "项目总监", src: "/avatars/avatar-18.webp" },
] as const;

export const PRESET_AVATAR_MAP: Record<string, string> = Object.fromEntries(
  PRESET_AVATARS.map((a) => [a.id, a.src]),
);

const ROLE_DEFAULT_AVATAR: Record<BotRole, string> = {
  "prd-reviewer": "avatar-04",
  "rd-planner": "avatar-01",
  "qa-designer": "avatar-03",
  reviewer: "avatar-14",
  coder: "avatar-02",
  verifier: "avatar-17",
  specialist: "avatar-08",
};

export function defaultAvatarForRole(role: BotRole): string {
  return ROLE_DEFAULT_AVATAR[role] || "avatar-08";
}

function hashSeed(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function resolveBotAvatarId(
  bot: Pick<Bot, "id" | "name" | "role"> & { avatar?: string },
): string {
  if (bot.avatar && PRESET_AVATAR_MAP[bot.avatar]) return bot.avatar;

  const sig = `${bot.id} ${bot.name}`.toLowerCase();
  if (/security|安全|合规|审计/.test(sig)) return "avatar-13";
  if (/git|仓库|运维|devops|infra/.test(sig)) return "avatar-05";
  if (/食谱|厨|生活|美食|创意|recipe/.test(sig)) return "avatar-15";
  if (/设计|ui|ux|design/.test(sig)) return "avatar-06";
  if (/客服|支持|运营|support/.test(sig)) return "avatar-12";
  if (/项目|pm/.test(sig) && bot.role === "specialist") return "avatar-07";

  return defaultAvatarForRole(bot.role);
}

export function resolveBotAvatarUrl(
  bot: Pick<Bot, "id" | "name" | "role"> & { avatar?: string },
): string {
  return PRESET_AVATAR_MAP[resolveBotAvatarId(bot)] || "/avatars/avatar-08.webp";
}

export function resolvePresetAvatarBySeed(seed: string): string {
  const idx = hashSeed(seed || "guse") % PRESET_AVATARS.length;
  return PRESET_AVATARS[idx].src;
}

export function resolveLobbyAuthorAvatarUrl(
  msg: Pick<LobbyMessage, "role" | "authorId" | "authorName" | "authorRole">,
  bots: readonly Bot[],
): string | undefined {
  if (msg.role === "user" || msg.role === "system") return undefined;
  if (/大厅管理|系统/.test(msg.authorName)) return undefined;
  const matched =
    bots.find((b) => b.id === msg.authorId) ||
    bots.find((b) => b.name === msg.authorName);
  if (matched) return resolveBotAvatarUrl(matched);
  if (msg.authorRole) {
    return PRESET_AVATAR_MAP[defaultAvatarForRole(msg.authorRole)] || "/avatars/avatar-08.webp";
  }
  return resolvePresetAvatarBySeed(msg.authorName || msg.authorId);
}
