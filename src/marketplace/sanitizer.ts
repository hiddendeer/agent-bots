import { loadConfig } from "../config/env.ts";
import { callResilientLlm } from "../engine/llm-resilience.ts";

/**
 * 经验回流脱敏体检器（Experience Sanitizer）：
 * 1. 第一层：确定性正则强制抹除本机绝对路径、API Key/Token、IP/内网地址、邮箱手机号（永不漏网）；
 * 2. 第二层（可选）：轻量 LLM 将具体业务/客户特例泛化为可跨团队复用的行业通用经验条目。
 */

export interface SanitizedResult {
  readonly sanitizedContent: string;
  readonly redactions: string[];
}

interface RedactionRule {
  readonly label: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

const REDACTION_RULES: readonly RedactionRule[] = [
  {
    label: "API密钥/Token",
    pattern: /\b(sk-[a-zA-Z0-9_-]{12,}|sm_[a-zA-Z0-9_-]{10,}|ghp_[a-zA-Z0-9]{16,}|Bearer\s+[a-zA-Z0-9._-]{16,})\b/gi,
    replacement: "[已脱敏密钥]",
  },
  {
    label: "长凭据串",
    pattern: /\b[a-f0-9]{24,}\.[a-zA-Z0-9_-]{8,}\b/g,
    replacement: "[已脱敏凭据]",
  },
  {
    label: "Windows本机路径",
    pattern: /[A-Za-z]:\\[^\s"'，。；;）)]+/g,
    replacement: "[项目路径]",
  },
  {
    label: "Unix本机路径",
    pattern: /\/(?:Users|home|root|var\/www|opt)\/[^\s"'，。；;）)]+/g,
    replacement: "[项目路径]",
  },
  {
    label: "内网URL/地址",
    pattern: /https?:\/\/[^\s"'，。；;）)]+/gi,
    replacement: "[服务端点]",
  },
  {
    label: "IP地址",
    pattern: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{2,5})?\b/g,
    replacement: "[主机地址]",
  },
  {
    label: "邮箱地址",
    pattern: /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g,
    replacement: "[联系人邮箱]",
  },
  {
    label: "手机号",
    pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    replacement: "[手机号]",
  },
];

export function deterministicSanitize(raw: string): SanitizedResult {
  let out = raw.trim();
  const redactions = new Set<string>();

  for (const rule of REDACTION_RULES) {
    if (rule.pattern.test(out)) {
      redactions.add(rule.label);
      out = out.replace(rule.pattern, rule.replacement);
    }
    rule.pattern.lastIndex = 0;
  }

  // 压缩连续空白
  out = out.replace(/\s+/g, " ").trim();
  return {
    sanitizedContent: out,
    redactions: [...redactions],
  };
}

export async function sanitizeMemoryForPlatform(
  raw: string,
  options: { useLlmGeneralize?: boolean } = {},
): Promise<SanitizedResult> {
  const firstPass = deterministicSanitize(raw);
  if (!options.useLlmGeneralize || firstPass.sanitizedContent.length < 12) {
    return firstPass;
  }

  try {
    const cfg = loadConfig();
    const res = await callResilientLlm({
      instructions: [
        "你是企业 AI中台的「经验脱敏与泛化器」。",
        "将输入的一条本地踩坑教训或经验规范，改写为**适合全公司其他同事复用的通用经验**：",
        "1. 去掉任何残留的具体客户名称、人名、内部代号、具体目录名；",
        "2. 保留核心技术/业务规范与避坑要点，精炼在 15–90 字的完整中文句子；",
        "3. 只输出改写后的纯文本一句话，不要加引号或前后解释。",
      ].join("\n"),
      input: firstPass.sanitizedContent,
      timeoutMs: 12_000,
      thinkingLevelOverride: cfg.dispatcherThinkingLevel,
    });
    const cleaned = deterministicSanitize(res.text.replace(/^["'「『]|["'」』]$/g, "").trim());
    if (cleaned.sanitizedContent.length >= 8 && cleaned.sanitizedContent.length <= 180) {
      const mergedRedactions = [...new Set([...firstPass.redactions, ...cleaned.redactions])];
      if (cleaned.sanitizedContent !== firstPass.sanitizedContent) {
        mergedRedactions.push("语义泛化脱敏");
      }
      return {
        sanitizedContent: cleaned.sanitizedContent,
        redactions: mergedRedactions,
      };
    }
  } catch {
    // 降级为确定性脱敏结果，确保永不阻塞
  }

  return firstPass;
}
