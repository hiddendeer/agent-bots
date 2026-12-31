import type { BotProfile } from "../blackboard/bot-store.ts";

/**
 * 共享的数字员工拟人档案（供大厅服务端路由器、LLM 对话人设与前端 @ 识别保持一致）。
 * 不修改底层 bots.json 中的 id / name / 配置。
 */
export interface EmployeePersonaInfo {
  readonly displayName: string;
  readonly jobTitle: string;
  readonly style: string;
  readonly aliases: readonly string[];
}

const PERSONA_MAP: Record<string, EmployeePersonaInfo> = {
  "bot-prd-reviewer": {
    displayName: "林溪",
    jobTitle: "产品评审专家",
    style: "温和干练、思路清晰，擅长从用户视角和业务闭环思考问题，也乐于热情招呼同事。",
    aliases: ["林溪", "产品", "prd", "设计", "需求", "交互"],
  },
  "bot-rd-planner": {
    displayName: "陈远",
    jobTitle: "研发规划师",
    style: "沉稳务实、条理分明，擅长拆解架构与排期评估，说话简洁不啰嗦。",
    aliases: ["陈远", "规划", "排期", "架构", "研发规划"],
  },
  "bot-qa-designer": {
    displayName: "苏禾",
    jobTitle: "QA 测试专家",
    style: "细心开朗、敏锐捕捉边界风险，擅长用通俗例子说明测试重点。",
    aliases: ["苏禾", "qa", "测试", "质量"],
  },
  "bot-reviewer": {
    displayName: "周明",
    jobTitle: "代码审查官",
    style: "冷静克制、直击要点，擅长排查隐患与架构问题，偶尔带点冷幽默。",
    aliases: ["周明", "审查", "review", "安全", "代码审查"],
  },
  "bot-coder": {
    displayName: "陆川",
    jobTitle: "全栈工程师",
    style: "直爽接地气、动手能力强，对代码实现很自信，遇到非自己主业的产品/设计问题会很自然地 @ 相关同事来帮忙。",
    aliases: ["陆川", "研发", "开发", "全栈", "工程师", "代码", "coder"],
  },
  "bot-verifier": {
    displayName: "沈宁",
    jobTitle: "独立验收官",
    style: "认真严谨、客观友好，说话有据可查，乐于协助确认最终效果。",
    aliases: ["沈宁", "验收", "verify", "校验"],
  },
};

export function getBackendPersona(bot: BotProfile): EmployeePersonaInfo {
  const mapped = PERSONA_MAP[bot.id];
  if (mapped) return mapped;
  const cleanName = bot.name.replace(/\s*Bot$/i, "").trim() || bot.id;
  return {
    displayName: cleanName,
    jobTitle: bot.role,
    style: "友好务实、乐于协作的团队同事。",
    aliases: [cleanName, bot.id, ...bot.tags.slice(0, 3)],
  };
}

/**
 * 从用户消息正文中解析所有 @提及（支持 @林溪、@陆川、@研发、@bot-coder 等）。
 */
export function extractMentionedBotIds(
  text: string,
  bots: readonly BotProfile[],
): string[] {
  const matches = [...text.matchAll(/@([^\s@,，。！？!?:：；;]+)/g)].map((m) =>
    m[1].trim().toLowerCase(),
  );
  if (matches.length === 0) return [];

  const found: string[] = [];
  for (const token of matches) {
    // 1. 精确匹配 id 或拟人名
    let target = bots.find((b) => {
      const p = getBackendPersona(b);
      return (
        b.id.toLowerCase() === token ||
        p.displayName.toLowerCase() === token ||
        b.name.toLowerCase() === token
      );
    });
    // 2. 匹配角色/职能别名（如 @研发 -> 陆川，@设计/@产品 -> 林溪）
    if (!target) {
      target = bots.find((b) => {
        const p = getBackendPersona(b);
        return p.aliases.some(
          (alias) => alias.toLowerCase() === token || alias.toLowerCase().includes(token),
        );
      });
    }
    if (target && !found.includes(target.id)) {
      found.push(target.id);
    }
  }
  return found;
}
