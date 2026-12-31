import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { type BotProfile, listBots } from "../blackboard/bot-store.ts";
import type { TaskType } from "../blackboard/state.ts";
import { loadConfig } from "../config/env.ts";
import { callResilientLlm, classifyError } from "../engine/llm-resilience.ts";
import {
  buildMemoryContextBlock,
  detectExplicitRememberIntent,
  ingestExplicitLobbyMemory,
} from "../memory/index.ts";
import { recordTelemetryEvent } from "../telemetry/index.ts";
import { getActiveTaskSummary } from "../mcp/task-store.ts";
import { type AgUiEvent } from "./ag-ui.ts";
import {
  appendLobbyMessage,
  createLobbyTopic,
  getLobbyTopic,
  listLobbyTopics,
  type LobbyMessage,
  type LobbyTopic,
} from "./lobby-store.ts";
import { extractMentionedBotIds, getBackendPersona } from "./personas.ts";
import { distillTopicToTask } from "./task-distiller.ts";

/**
 * 智能大厅（Lobby）协作群聊服务：
 * 1. 像真实微信/飞书团队群一样自然沟通——打招呼/闲聊会热情回应，不再弹冷冰冰的「能力缺口」红框；
 * 2. 支持输入框直接 @林溪 / @陆川 / @研发 / @产品，自动精准路由给对应数字员工；
 * 3. 支持员工之间自主 @ 转交与协作接力（如问 @陆川 产品设计问题，陆川会自然回复并 @林溪 接棒回答），
 *    最多连续接力 MAX_HANDOFF_HOPS=4 步防止死循环；
 * 4. 自动区分回复形态：日常闲聊/转交用轻量「聊天气泡」，真正给出可执行方案时才附带「转为任务」按钮。
 */

const MAX_HANDOFF_HOPS = 4;
const MAX_PEER_DIALOGUE_TURNS = 12;

const ZH_NUM_MAP: Record<string, number> = {
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十二: 12,
};

const PEER_DIALOGUE_CUE_REGEX =
  /(互相|互聊|对聊|来回|辩论|探讨|讨论|pk|对话|一起聊|打个招呼|你俩|你们俩|你们[23两三]个|聊聊|聊\s*(?:\d+|[两二三四五六七八九十]+)\s*[句轮回合次])/i;

function parsePeerDialoguePlan(
  userText: string,
  initialBots: readonly BotProfile[],
): { readonly isPeerDialogue: boolean; readonly targetTurns: number; readonly maxHops: number } {
  if (initialBots.length < 2) {
    return { isPeerDialogue: false, targetTurns: 0, maxHops: MAX_HANDOFF_HOPS };
  }
  if (!PEER_DIALOGUE_CUE_REGEX.test(userText)) {
    return { isPeerDialogue: false, targetTurns: 0, maxHops: Math.max(MAX_HANDOFF_HOPS, initialBots.length + 1) };
  }

  let requested = 4;
  const numMatch = userText.match(/(?:聊|说|讨论|探讨|辩论|对聊|来回|互动)?\s*(\d+|十二|[两二三四五六七八九十])\s*(句|轮|回合|次)/);
  if (numMatch) {
    const rawNum = numMatch[1];
    const unit = numMatch[2];
    const n = /^\d+$/.test(rawNum) ? Number.parseInt(rawNum, 10) : (ZH_NUM_MAP[rawNum] ?? 4);
    if (Number.isFinite(n) && n > 0) {
      // 「聊 3 轮」按参与人数折算为总发言条数；「聊 10 句」直接对应 10 条独立发言
      requested = unit === "轮" || unit === "回合" ? n * initialBots.length : n;
    }
  }

  const targetTurns = Math.max(2, Math.min(MAX_PEER_DIALOGUE_TURNS, requested));
  return {
    isPeerDialogue: true,
    targetTurns,
    maxHops: targetTurns,
  };
}

export interface LobbyTypingState {
  readonly topicId: string;
  readonly botId?: string;
  readonly label: string;
}

export interface LobbyUpdatePayload {
  readonly topics: LobbyTopic[];
  readonly typing: LobbyTypingState | null;
}

const lobbyBus = new EventEmitter();
lobbyBus.setMaxListeners(100);
let currentTyping: LobbyTypingState | null = null;

function nowIso(): string {
  return new Date().toISOString();
}

export function emitUpdate(typing: LobbyTypingState | null = currentTyping): void {
  currentTyping = typing;
  lobbyBus.emit("update", {
    topics: listLobbyTopics(),
    typing,
  } satisfies LobbyUpdatePayload);
}

export function subscribeLobbyEvents(listener: (payload: LobbyUpdatePayload) => void): () => void {
  lobbyBus.on("update", listener);
  return () => lobbyBus.off("update", listener);
}

export function getLobbySnapshot(): LobbyUpdatePayload {
  return {
    topics: listLobbyTopics(),
    typing: currentTyping,
  };
}

function extractOutputText(responseJson: Record<string, unknown>): string {
  if (typeof responseJson.output_text === "string" && responseJson.output_text.trim()) {
    return responseJson.output_text;
  }
  const output = responseJson.output;
  if (Array.isArray(output)) {
    for (const item of output) {
      if (item && typeof item === "object") {
        const content = (item as { content?: unknown }).content;
        if (Array.isArray(content)) {
          for (const part of content) {
            if (part && typeof part === "object") {
              const text = (part as { text?: unknown }).text;
              if (typeof text === "string" && text.trim()) {
                return text;
              }
            }
          }
        }
      }
    }
  }
  const choices = responseJson.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const msg = (choices[0] as { message?: { content?: unknown } }).message;
    if (typeof msg?.content === "string") return msg.content;
  }
  return "";
}

function parseJsonObject(text: string): Record<string, unknown> {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("响应不含合法 JSON");
  }
  return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
}

async function callLobbyLlm(
  instructions: string,
  input: string,
  timeoutMs = 28_000,
): Promise<string> {
  const cfg = loadConfig();
  const res = await callResilientLlm({
    instructions,
    input,
    timeoutMs,
    thinkingLevelOverride: cfg.dispatcherThinkingLevel,
  });
  return res.text.trim();
}

function buildRosterLines(bots: readonly BotProfile[], excludeId?: string): string {
  return bots
    .filter((b) => b.id !== excludeId)
    .map((b, idx) => {
      const p = getBackendPersona(b);
      return `${idx + 1}. id="${b.id}" | 名字="${p.displayName}" | 职务="${p.jobTitle}" | 擅长="${b.description}" | 不擅长="${b.antiScope}"`;
    })
    .join("\n");
}

function buildContextText(messages: readonly LobbyMessage[]): string {
  return messages
    .slice(-14)
    .filter((m) => m.role !== "system")
    .map((m) => {
      const speaker = m.role === "user" ? "用户" : m.authorName;
      const body = m.kind === "proposal" && m.summary ? `${m.summary}（方案：${m.proposedTitle || ""}）` : m.content;
      return `${speaker}：${body.slice(0, 260)}`;
    })
    .join("\n");
}

async function pickInitialResponders(
  userText: string,
  recentContext: string,
  onlineBots: readonly BotProfile[],
): Promise<BotProfile[]> {
  if (onlineBots.length === 0) return [];

  const instructions = [
    "你是团队群聊「大厅」的智能接待调度器。用户刚发了一条消息，请从当前在线员工里挑出最适合回应的 1–2 位。",
    "",
    "重要原则：",
    "1. **绝对不要拒绝回应！** 即使用户只是说「大家好」「有人在吗」「陪我聊聊」「今天好累」，也要挑 1–2 位友好活跃的在线员工热情自然地接话（绝对不允许返回空数组）。",
    "2. 如果是专业问题或想法，挑最对口的 1–2 位；如果是跨角色大想法，挑最核心的 1 位先回应（TA 会视情况自己 @ 其他同事接力）。",
    "3. 只输出纯 JSON：",
    '{ "selectedBotIds": ["id1"] }',
  ].join("\n");

  const input = [
    recentContext ? `## 最近聊天\n${recentContext}\n` : "",
    `## 用户刚刚说\n${userText}`,
    "",
    `## 当前在线员工\n${buildRosterLines(onlineBots)}`,
  ].join("\n");

  try {
    const raw = await callLobbyLlm(instructions, input, 10_000);
    const parsed = parseJsonObject(raw);
    const botMap = new Map(onlineBots.map((b) => [b.id, b]));
    const picked = Array.isArray(parsed.selectedBotIds)
      ? parsed.selectedBotIds
          .filter((id): id is string => typeof id === "string" && botMap.has(id))
          .slice(0, 2)
          .map((id) => botMap.get(id)!)
      : [];
    if (picked.length > 0) return picked;
  } catch {
    // 兜底挑选第 1 位在线员工
  }
  return [onlineBots[0]];
}

const VALID_MODES = new Set<TaskType>([
  "team-collab",
  "rd-pipeline",
  "prd-review",
  "review",
  "code-and-verify",
]);

function mapRoleDefaultMode(role: BotProfile["role"]): TaskType {
  switch (role) {
    case "prd-reviewer": return "prd-review";
    case "reviewer": return "review";
    case "coder":
    case "verifier": return "code-and-verify";
    case "rd-planner":
    case "qa-designer": return "rd-pipeline";
    default: return "team-collab";
  }
}

interface TurnGenerationResult {
  readonly message: LobbyMessage;
  readonly handoffToBotId: string | null;
}

async function callLobbyLlmStream(
  instructions: string,
  input: string,
  onTextDelta: (delta: string) => void,
  signal?: AbortSignal,
  timeoutMs = 35_000,
): Promise<string> {
  const cfg = loadConfig();
  const res = await callResilientLlm({
    instructions,
    input,
    stream: true,
    onTextDelta,
    signal,
    timeoutMs,
    thinkingLevelOverride: cfg.dispatcherThinkingLevel,
  });
  return res.text.trim();
}

async function generateEmployeeTurn(params: {
  bot: BotProfile;
  allOnlineBots: readonly BotProfile[];
  participants?: readonly BotProfile[];
  peerDialogueMode?: boolean;
  turnIndex?: number;
  targetTurns?: number;
  canHandoff: boolean;
  userText: string;
  recentContext: string;
  handoffFromName?: string;
  handoffNote?: string;
  messageId?: string;
  onStreamDelta?: (delta: string) => void;
  signal?: AbortSignal;
}): Promise<TurnGenerationResult> {
  const {
    bot,
    allOnlineBots,
    participants = [],
    peerDialogueMode = false,
    turnIndex = 1,
    targetTurns = 0,
    canHandoff,
    userText,
    recentContext,
    handoffFromName,
    handoffNote,
    messageId,
    onStreamDelta,
    signal,
  } = params;
  const startedAt = Date.now();
  const persona = getBackendPersona(bot);
  const stableMsgId = messageId || `msg-${randomUUID().slice(0, 8)}`;

  // 允许真实来回对话（A -> B -> A -> B），只禁止自己 @ 自己
  const handoffCandidates = canHandoff
    ? allOnlineBots.filter((b) => b.id !== bot.id)
    : [];

  const peerPartners = participants.filter((b) => b.id !== bot.id);
  const nextSuggestedPartner = peerPartners.length > 0
    ? peerPartners[(Math.max(0, turnIndex - 1)) % peerPartners.length]
    : undefined;
  const nextPartnerPersona = nextSuggestedPartner ? getBackendPersona(nextSuggestedPartner) : undefined;

  const peerDialogueSection = peerDialogueMode
    ? [
        "## 真实多同事对话模式（严格遵守）",
        `- 本场对话正在由真实独立的 AI同事轮流发言，当前参与同事：${participants.map((b) => `${getBackendPersona(b).displayName}（${getBackendPersona(b).jobTitle}）`).join("、")}。`,
        `- **现在是第 ${turnIndex} / ${targetTurns} 句，只轮到你「${persona.displayName}」发这 1 条消息！**`,
        turnIndex < targetTurns
          ? `- 请紧扣上一位同事刚说的话直接回应（可以补充观点、提出不同角度或抛一个尖锐追问），像真实微信/飞书群一样精炼自然（40–110 字），在句尾自然 @${nextPartnerPersona?.displayName ?? "对方"} 并把 handoffToBotId 设为 "${nextSuggestedPartner?.id ?? ""}" 把话筒递给 TA。`
          : `- 这是本场讨论的最后一句（第 ${targetTurns} / ${targetTurns} 句），请结合前面所有同事的观点做一句干练有温度的收尾总结，不再 @ 任何人（handoffToBotId 填 null）。`,
      ].join("\n")
    : "";

  const handoffSection =
    handoffCandidates.length > 0
      ? [
          "## 同事花名册（他们都是独立在线的真实 AI同事，你想接力或对话时直接 @TA 并填 handoffToBotId）",
          buildRosterLines(handoffCandidates),
          "",
          "转交示例：",
          "- 用户问研发（陆川）「产品/交互/页面怎么设计」→ 陆川先简短回应（说明自己主要负责实现），同时设置 kind=\"handoff\"、handoffToBotId=\"bot-prd-reviewer\"，正文里自然带上「@林溪」。",
          "- 多人讨论中你想回应或反问某位同事 → 直接在正文 @TA 并在 handoffToBotId 填 TA 的 id，真正的 TA 会在下一条亲自接话。",
          "- 如果不需要其他同事接话，handoffToBotId 填 null。",
        ].join("\n")
      : "## 当前轮次说明\n本轮不再继续转交，请直接自然收尾回答（handoffToBotId 填 null）。";

  // 自动召回团队共识 + 相关项目记忆 + 该 AI同事个人偏好与教训
  const memCtx = await buildMemoryContextBlock({
    query: `${userText} ${recentContext.slice(-220)}`,
    botId: bot.id,
    maxChars: 600,
    touchRecall: true,
  }).catch(() => ({ text: "", recalledIds: [] }));

  const instructions = [
    `你是团队里的 AI同事「${persona.displayName}」（${persona.jobTitle}）。`,
    `你的说话风格：${persona.style}`,
    `你的专业擅长：${bot.description}`,
    bot.antiScope ? `你的边界（非你强项可以轻松转交给更对口的同事）：${bot.antiScope}` : "",
    memCtx.text
      ? `\n## 团队记忆与你的个人经验（请自然遵守并融入回答，不必生硬复述标题）\n${memCtx.text}`
      : "",
    "",
    "重要要求：",
    `0. **【身份唯一性铁律·绝对红线】你只能以「${persona.displayName}」自己的第一人称说你这一条消息！绝对禁止一人分饰多角、绝对禁止替其他同事写台词、绝对禁止输出「1. ${persona.displayName}：… 2. 某某：…」这类自问自答的剧本！** 即使用户说「你们俩互相聊 10 句」，你也只能说你自己这一句，然后 @ 对方，让系统唤醒真正的对方来回你。`,
    "1. **像真实同事在群里聊天一样自然说话！** 遇到「大家好」「有人吗」「聊聊」等问候闲聊，要温暖亲切地回应（kind=\"chat\"），绝不要板着脸拒人千里，也绝不要说「请新建陪伴 Bot」这类机械话。",
    "2. **保持讨论清爽，不要乱发「任务方案卡」**（非常关键！）：",
    '   - `"chat"`（**默认优先使用**）：无论问候、闲聊、解答疑问、给设计建议、列测试要点还是粗估排期，只要用户在和你探讨/提问，**一律使用 `kind="chat"`** 自然回复（可以分短要点、干货清晰、精炼易读，但不要主动塞入 `proposal` 卡片打扰用户！）。',
    '   - `"handoff"`：发现问题更适合某位同事来答，或在多人讨论中把话筒递给某位同事接下一句（正文自然带 `@同事名字`，并填写 `handoffToBotId`）。',
    '   - 除非用户非常明确要求“直接生成一张方案卡”，否则**绝不要使用 `"proposal"`**——当用户认可讨论结论时，大厅管理员会统一把大家的内容综合成唯一一张任务供用户拍板。',
    "3. 如果确实遇到所有同事都完全做不了的外部硬技能执行任务（比如剪辑 4K 视频），用温暖口语说「这块咱们团队暂时没配专人呢，你可以去『AI同事』那边添加一位专长同事~」。",
    "4. **只输出纯 JSON，不要额外文本**：",
    "{",
    '  "kind": "chat" | "handoff",',
    '  "text": "你自己的自然回复正文（只代表你自己这一句，不要替别人发言）",',
    '  "handoffToBotId": "要 @ 转交或接下一句的同事 botId，不需要时填 null"',
    "}",
    "",
    peerDialogueSection,
    handoffSection,
  ]
    .filter(Boolean)
    .join("\n");

  const input = [
    recentContext ? `## 最近群聊记录（包含其他同事刚才真实说的话）\n${recentContext}\n` : "",
    `## 用户发起的话题\n${userText}\n`,
    handoffFromName
      ? `## 接棒提示\n同事「${handoffFromName}」刚刚在群里直接跟你说：${handoffNote ? `「${handoffNote.slice(0, 180)}」` : "请你接话"}。请直接以「${persona.displayName}」的身份回应 TA（别重复对方说过的话，更不要替对方写下一句）。`
      : peerDialogueMode
        ? `## 开场提示\n现在由你「${persona.displayName}」先抛出第一个观点（只说你自己的第 1 句），然后自然 @${nextPartnerPersona?.displayName ?? "同伴"} 请 TA 接话。`
        : "",
  ].join("\n");

  try {
    let streamedAny = false;
    const raw = onStreamDelta
      ? await callLobbyLlmStream(
          instructions,
          input,
          (delta) => {
            streamedAny = true;
            onStreamDelta(delta);
          },
          signal,
          15_000,
        )
      : await callLobbyLlm(instructions, input, 15_000);
    const parsed = parseJsonObject(raw);
    const rawKind = typeof parsed.kind === "string" ? parsed.kind : "chat";
    const text =
      typeof parsed.text === "string" && parsed.text.trim()
        ? parsed.text.trim()
        : "嗨，我在呢！有什么想一起探讨的随时说~";
    if (onStreamDelta && !streamedAny && text) {
      onStreamDelta(text);
    }

    // 优先使用显式 handoffToBotId；若正文中自然 @ 了某位真实同事而模型漏填该字段，也自动解析接棒！
    let candidateHandoff =
      canHandoff &&
      typeof parsed.handoffToBotId === "string" &&
      handoffCandidates.some((b) => b.id === parsed.handoffToBotId)
        ? parsed.handoffToBotId
        : null;

    if (!candidateHandoff && canHandoff) {
      const mentionedInReply = extractMentionedBotIds(text, handoffCandidates);
      if (mentionedInReply.length > 0) {
        candidateHandoff = mentionedInReply[0];
      }
    }

    const handoffTarget = candidateHandoff
      ? handoffCandidates.find((b) => b.id === candidateHandoff)
      : undefined;
    const handoffToName = handoffTarget ? getBackendPersona(handoffTarget).displayName : undefined;

    const kind: "chat" | "handoff" | "proposal" =
      rawKind === "proposal"
        ? "proposal"
        : candidateHandoff
          ? "handoff"
          : "chat";

    const rawMode = typeof parsed.suggestedMode === "string" ? parsed.suggestedMode : "";
    const suggestedMode: TaskType = VALID_MODES.has(rawMode as TaskType)
      ? (rawMode as TaskType)
      : mapRoleDefaultMode(bot.role);
    const tags = Array.isArray(parsed.proposedTags)
      ? parsed.proposedTags.filter((t): t is string => typeof t === "string" && Boolean(t.trim())).slice(0, 3)
      : [];

    const message: LobbyMessage = {
      id: stableMsgId,
      role: "bot",
      ts: nowIso(),
      authorId: bot.id,
      authorName: persona.displayName,
      authorRole: bot.role,
      backendType: bot.backend?.type ?? "pi-sdk",
      kind,
      content: text,
      handoffToBotId: candidateHandoff ?? undefined,
      handoffToName,
      isProposal: kind === "proposal",
      proposedTitle:
        kind === "proposal"
          ? (typeof parsed.proposedTitle === "string" && parsed.proposedTitle.trim()
              ? parsed.proposedTitle.trim().slice(0, 40)
              : userText.replace(/\s+/g, " ").trim().slice(0, 22))
          : undefined,
      summary:
        kind === "proposal" && typeof parsed.summary === "string" && parsed.summary.trim()
          ? parsed.summary.trim()
          : undefined,
      suggestedMode: kind === "proposal" ? suggestedMode : undefined,
      proposedTags: kind === "proposal" ? tags : undefined,
      durationMs: Date.now() - startedAt,
    };

    return { message, handoffToBotId: candidateHandoff };
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    const cls = classifyError(err);
    const friendlyText =
      cls.category === "quota_exceeded" || cls.category === "rate_limit"
        ? "我这边脑子暂时转不动啦（主备模型额度都紧张了），等通道缓过来马上接着陪你聊~"
        : cls.isInfra
          ? "刚刚网络和模型通道有点小波动，稍等我缓几秒，再叫我一次就行~"
          : "哎呀，刚才走神了一下，你再跟我说一遍试试~";
    return {
      message: {
        id: stableMsgId,
        role: "bot",
        ts: nowIso(),
        authorId: bot.id,
        authorName: persona.displayName,
        authorRole: bot.role,
        backendType: bot.backend?.type ?? "pi-sdk",
        kind: "chat",
        content: friendlyText,
        durationMs: Date.now() - startedAt,
      },
      handoffToBotId: null,
    };
  }
}

const APPROVAL_CUE_REGEX =
  /(可以|认可|没问题|不错|赞同|同意|挺好|很好|就这样|就这么定|按这个|照这个|综合一下|整理成|生成任务|转成?任务|立项|开始做|安排|拍板|落成任务|\bok\b|\bgo\b|行吧?|好吧?|好的?)/i;

/**
 * 结合上下文判断用户是不是在「认可刚才的讨论并准备汇总成一个任务」：
 * - 先过轻量正则（没出现任何认可/立项语义直接跳过，避免无谓延迟）；
 * - 再用 1 次快 LLM 结合最近群聊判断是否真的要综合成待确认任务（防止把“可以，再帮我改改xx”误判成直接立项！）。
 */
async function detectUserApprovalIntent(
  userText: string,
  recentMessages: readonly LobbyMessage[],
  signal?: AbortSignal,
): Promise<boolean> {
  const botTurns = recentMessages.filter((m) => m.role === "bot" && m.kind !== "task_confirm");
  if (botTurns.length < 1) return false;
  if (!APPROVAL_CUE_REGEX.test(userText)) return false;

  const recentContext = buildContextText(recentMessages.slice(-8));
  const instructions = [
    "你是团队群聊「大厅」的意图判断器。请判断用户最新这句话是不是在：**认可刚才的讨论方案/结论，或者明确希望把刚才的讨论综合整理成一个任务**。",
    "",
    "判定标准：",
    "- 返回 `true`：如「可以」「就这么定」「不错，认可」「没问题，按这个来」「行，综合成一个任务吧」「好，帮我整理立项」。",
    "- 返回 `false`：如「好的，我再补充一个新约束…」「可以，那怎么测试呢？」「你好呀」「不错，那排期要多久？」「可以，帮我改一下第2点」（本质还在提问、追问或修改，还没拍板收口）。",
    "- 只输出纯 JSON：`{ \"isApproval\": true | false }`",
  ].join("\n");

  const input = [
    `## 最近讨论\n${recentContext}`,
    "",
    `## 用户最新发言\n${userText}`,
  ].join("\n");

  try {
    if (signal?.aborted) return false;
    const raw = await callLobbyLlm(instructions, input, 12_000);
    const parsed = parseJsonObject(raw);
    return parsed.isApproval === true;
  } catch {
    return false;
  }
}

export async function runLobbyAgUiStream(input: {
  topicId?: string;
  content: string;
  mentionedBotIds?: string[];
  quoteText?: string;
  signal?: AbortSignal;
  emit: (event: AgUiEvent) => void;
}): Promise<void> {
  const cleanContent = input.content.trim();
  if (!cleanContent) {
    input.emit({ type: "RUN_ERROR", message: "请输入你想说的话。", timestamp: Date.now() });
    return;
  }

  let topic = input.topicId ? getLobbyTopic(input.topicId) : listLobbyTopics()[0];
  if (!topic) {
    topic = createLobbyTopic(cleanContent.slice(0, 22));
  }

  const runId = `run-${randomUUID().slice(0, 8)}`;
  const enabledBots = listBots({ includeDisabled: false });
  const parsedFromText = extractMentionedBotIds(cleanContent, enabledBots);
  const mergedMentions = [...new Set([...(input.mentionedBotIds ?? []), ...parsedFromText])].filter(
    (id) => enabledBots.some((b) => b.id === id),
  );

  input.emit({ type: "RUN_STARTED", threadId: topic.id, runId, timestamp: Date.now() });

  // 1. 立即保存用户消息并推送最新快照
  const userMsg: LobbyMessage = {
    id: `msg-${randomUUID().slice(0, 8)}`,
    role: "user",
    ts: nowIso(),
    authorId: "user",
    authorName: "我",
    content: input.quoteText ? `> ${input.quoteText.slice(0, 80)}\n${cleanContent}` : cleanContent,
    targetBotIds: mergedMentions.length > 0 ? mergedMentions : undefined,
  };
  topic = appendLobbyMessage(topic.id, userMsg);
  input.emit({
    type: "STATE_SNAPSHOT",
    snapshot: { topic, topics: listLobbyTopics() },
    timestamp: Date.now(),
  });
  emitUpdate(null);

  const targetTopicId = topic.id;
  try {
    // -1. 检测用户是否在大厅下达了显式「记住 / 规范 / 遗忘」指令（若命中则立即提炼裁决并给出极轻提示）
    if (detectExplicitRememberIntent(cleanContent)) {
      const memRes = await ingestExplicitLobbyMemory({
        text: cleanContent,
        topicId: targetTopicId,
        topicTitle: topic.title,
        mentionedBotIds: mergedMentions,
      }).catch(() => ({ actions: [], skipped: true }));

      const effective = memRes.actions.filter((a) => a.action !== "NONE");
      if (effective.length > 0 && !input.signal?.aborted) {
        const summaryParts = effective.slice(0, 2).map((a) => {
          if (a.action === "DELETE") return "已遗忘旧规范";
          if (a.action === "UPDATE") return `已更新规范：${a.record?.content ?? ""}`;
          if (a.action === "EXTEND") return `已补充记忆：${a.record?.content ?? ""}`;
          return `已记住：${a.record?.content ?? ""}`;
        });
        appendLobbyMessage(targetTopicId, {
          id: `msg-${randomUUID().slice(0, 8)}`,
          role: "system",
          ts: nowIso(),
          authorId: "memory-engine",
          authorName: "团队记忆",
          content: `✦ ${summaryParts.join("；")}`,
        });
        input.emit({
          type: "STATE_SNAPSHOT",
          snapshot: { topic: getLobbyTopic(targetTopicId), topics: listLobbyTopics() },
          timestamp: Date.now(),
        });
        emitUpdate(null);
      }
    }

    // 0. 检查用户是否是在「认可刚才的讨论 / 希望汇总成一个任务」
    const priorMessages = (getLobbyTopic(targetTopicId)?.messages ?? []).filter(
      (m) => m.id !== userMsg.id,
    );
    if (mergedMentions.length === 0) {
      const isApproval = await detectUserApprovalIntent(cleanContent, priorMessages, input.signal);
      if (input.signal?.aborted) {
        input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
        return;
      }
      if (isApproval) {
        input.emit({ type: "STEP_STARTED", stepName: "distilling", timestamp: Date.now() });
        input.emit({
          type: "CUSTOM",
          name: "lobby_typing",
          value: { topicId: targetTopicId, label: "收到认可！大厅管理员正在综合讨论生成任务…" },
          timestamp: Date.now(),
        });
        const draft = await distillTopicToTask({ topicId: targetTopicId });
        input.emit({ type: "STEP_FINISHED", stepName: "distilling", timestamp: Date.now() });
        if (input.signal?.aborted) {
          input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
          return;
        }
        const confirmMsg: LobbyMessage = {
          id: `msg-${randomUUID().slice(0, 8)}`,
          role: "bot",
          ts: nowIso(),
          authorId: "lobby-admin",
          authorName: "大厅管理员",
          kind: "task_confirm",
          content: draft.summaryNote,
          isProposal: true,
          proposedTitle: draft.title,
          summary: draft.summaryNote,
          suggestedMode: draft.mode,
          proposedTags: draft.requiredTags,
          taskDraft: {
            title: draft.title,
            mode: draft.mode,
            maxMembers: draft.maxMembers,
            maxRounds: draft.maxRounds,
            requiredTags: draft.requiredTags,
            requirement: draft.requirement,
            acceptanceCriteria: draft.acceptanceCriteria,
            filteredNoiseCount: draft.filteredNoiseCount,
            summaryNote: draft.summaryNote,
          },
        };
        appendLobbyMessage(targetTopicId, confirmMsg);
        input.emit({
          type: "CUSTOM",
          name: "lobby_message_final",
          value: {
            topicId: targetTopicId,
            message: confirmMsg,
            topics: listLobbyTopics(),
          },
          timestamp: Date.now(),
        });
        emitUpdate(null);
        input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
        return;
      }
    }

    const { activeByBot } = getActiveTaskSummary();
    const onlineIdleBots = enabledBots.filter((b) => !activeByBot.has(b.id));
    const pool = onlineIdleBots.length > 0 ? onlineIdleBots : enabledBots;
    const botMap = new Map(enabledBots.map((b) => [b.id, b]));

    const initialBots: BotProfile[] = [];
    if (mergedMentions.length > 0) {
      for (const id of mergedMentions.slice(0, 3)) {
        const b = botMap.get(id);
        if (b) initialBots.push(b);
      }
    } else {
      input.emit({ type: "STEP_STARTED", stepName: "routing", timestamp: Date.now() });
      input.emit({
        type: "CUSTOM",
        name: "lobby_typing",
        value: { topicId: targetTopicId, label: "正在呼叫合适的同事…" },
        timestamp: Date.now(),
      });
      const picked = await pickInitialResponders(
        cleanContent,
        buildContextText(getLobbyTopic(targetTopicId)?.messages ?? []),
        pool,
      );
      input.emit({ type: "STEP_FINISHED", stepName: "routing", timestamp: Date.now() });
      for (const b of picked) initialBots.push(b);
    }

    if (input.signal?.aborted) {
      input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
      return;
    }

    if (initialBots.length === 0) {
      appendLobbyMessage(targetTopicId, {
        id: `msg-${randomUUID().slice(0, 8)}`,
        role: "system",
        ts: nowIso(),
        authorId: "lobby-admin",
        authorName: "大厅",
        content: "当前没有在岗的 AI同事，请先去「AI同事」唤醒至少一位同事~",
      });
      emitUpdate(null);
      input.emit({
        type: "STATE_SNAPSHOT",
        snapshot: { topic: getLobbyTopic(targetTopicId), topics: listLobbyTopics() },
        timestamp: Date.now(),
      });
      input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
      return;
    }

    const dialoguePlan = parsePeerDialoguePlan(cleanContent, initialBots);
    const queue: Array<{ bot: BotProfile; handoffFromName?: string; handoffNote?: string }> =
      dialoguePlan.isPeerDialogue
        ? [{ bot: initialBots[0] }]
        : initialBots.map((b) => ({ bot: b }));

    let lastSpeakerId: string | null = null;
    let hops = 0;

    while (queue.length > 0 && hops < dialoguePlan.maxHops) {
      if (input.signal?.aborted) break;
      const current = queue.shift()!;
      if (current.bot.id === lastSpeakerId) continue;
      lastSpeakerId = current.bot.id;
      hops += 1;

      const persona = getBackendPersona(current.bot);
      const messageId = `msg-${randomUUID().slice(0, 8)}`;

      input.emit({
        type: "TEXT_MESSAGE_START",
        messageId,
        role: "assistant",
        timestamp: Date.now(),
        metadata: {
          topicId: targetTopicId,
          authorId: current.bot.id,
          authorName: persona.displayName,
          authorRole: current.bot.role,
          backendType: current.bot.backend?.type ?? "pi-sdk",
          handoffFromName: current.handoffFromName,
        },
      });

      const latestMessages = getLobbyTopic(targetTopicId)?.messages ?? [];
      const turn = await generateEmployeeTurn({
        bot: current.bot,
        allOnlineBots: enabledBots,
        participants: initialBots,
        peerDialogueMode: dialoguePlan.isPeerDialogue,
        turnIndex: hops,
        targetTurns: dialoguePlan.targetTurns,
        canHandoff: hops < dialoguePlan.maxHops,
        userText: cleanContent,
        recentContext: buildContextText(latestMessages),
        handoffFromName: current.handoffFromName,
        handoffNote: current.handoffNote,
        messageId,
        signal: input.signal,
        onStreamDelta: (delta) => {
          input.emit({
            type: "TEXT_MESSAGE_CONTENT",
            messageId,
            delta,
            timestamp: Date.now(),
          });
        },
      });

      // 避免空内容或已取消的情况下写入脏消息
      if (input.signal?.aborted) {
        break;
      }
      input.emit({ type: "TEXT_MESSAGE_END", messageId, timestamp: Date.now() });
      // 注意：先推 AG-UI final 再广播全局 lobby_update，避免并发窗口里出现重复气泡闪烁
      appendLobbyMessage(targetTopicId, turn.message);
      recordTelemetryEvent({
        botId: current.bot.id,
        botName: persona.displayName,
        eventType: "lobby_assist",
        durationMs: turn.message.durationMs,
        note: turn.handoffToBotId ? "大厅协作并转交同事" : "大厅协作回复",
      });
      input.emit({
        type: "CUSTOM",
        name: "lobby_message_final",
        value: {
          topicId: targetTopicId,
          message: turn.message,
          topics: listLobbyTopics(),
        },
        timestamp: Date.now(),
      });
      emitUpdate(null);

      // 决定下一位真实接棒的 AI同事：
      // 1) 优先尊重刚才发言里 @ / handoffToBotId 指定的真实同事；
      // 2) 若处于多轮互聊模式且未达目标句数，自动把话筒轮转给下一位参与同事，确保真实来回对话不中断！
      if (hops < dialoguePlan.maxHops) {
        let nextBot: BotProfile | undefined;
        if (turn.handoffToBotId && turn.handoffToBotId !== current.bot.id) {
          nextBot = botMap.get(turn.handoffToBotId);
        } else if (dialoguePlan.isPeerDialogue && queue.length === 0) {
          const curIdx = initialBots.findIndex((b) => b.id === current.bot.id);
          nextBot = initialBots[(curIdx + 1) % initialBots.length];
        }
        if (nextBot && nextBot.id !== current.bot.id) {
          queue.push({
            bot: nextBot,
            handoffFromName: persona.displayName,
            handoffNote: turn.message.content,
          });
        }
      }
    }

    input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
  } catch (err) {
    if (input.signal?.aborted) {
      input.emit({ type: "RUN_FINISHED", threadId: targetTopicId, runId, timestamp: Date.now() });
      return;
    }
    input.emit({
      type: "RUN_ERROR",
      message: err instanceof Error ? err.message : String(err),
      timestamp: Date.now(),
    });
  }
}

export async function postIdeaToLobby(input: {
  topicId?: string;
  content: string;
  mentionedBotIds?: string[];
}): Promise<LobbyTopic> {
  const cleanContent = input.content.trim();
  if (!cleanContent) {
    throw new Error("请输入你想说的话。");
  }

  let topic = input.topicId ? getLobbyTopic(input.topicId) : listLobbyTopics()[0];
  if (!topic) {
    topic = createLobbyTopic(cleanContent.slice(0, 22));
  }

  const enabledBots = listBots({ includeDisabled: false });
  const parsedFromText = extractMentionedBotIds(cleanContent, enabledBots);
  const mergedMentions = [...new Set([...(input.mentionedBotIds ?? []), ...parsedFromText])].filter(
    (id) => enabledBots.some((b) => b.id === id),
  );

  // 1. 立即写入用户消息并广播 SSE
  const userMsg: LobbyMessage = {
    id: `msg-${randomUUID().slice(0, 8)}`,
    role: "user",
    ts: nowIso(),
    authorId: "user",
    authorName: "我",
    content: cleanContent,
    targetBotIds: mergedMentions.length > 0 ? mergedMentions : undefined,
  };
  topic = appendLobbyMessage(topic.id, userMsg);
  emitUpdate({ topicId: topic.id, label: "大家正在看消息…" });

  // 2. 异步执行群聊路由 + 员工自主 @ 转交接力（最多 MAX_HANDOFF_HOPS 步）
  const targetTopicId = topic.id;
  void (async () => {
    try {
      const { activeByBot } = getActiveTaskSummary();
      const onlineIdleBots = enabledBots.filter((b) => !activeByBot.has(b.id));
      const pool = onlineIdleBots.length > 0 ? onlineIdleBots : enabledBots;
      const botMap = new Map(enabledBots.map((b) => [b.id, b]));

      const initialBots: BotProfile[] = [];
      if (mergedMentions.length > 0) {
        for (const id of mergedMentions.slice(0, 3)) {
          const b = botMap.get(id);
          if (b) initialBots.push(b);
        }
      } else {
        const picked = await pickInitialResponders(
          cleanContent,
          buildContextText(getLobbyTopic(targetTopicId)?.messages ?? []),
          pool,
        );
        for (const b of picked) initialBots.push(b);
      }

      if (initialBots.length === 0) {
        appendLobbyMessage(targetTopicId, {
          id: `msg-${randomUUID().slice(0, 8)}`,
          role: "system",
          ts: nowIso(),
          authorId: "lobby-admin",
          authorName: "大厅",
          content: "当前没有在岗的 AI同事，请先去「AI同事」唤醒至少一位同事~",
        });
        emitUpdate(null);
        return;
      }

      const dialoguePlan = parsePeerDialoguePlan(cleanContent, initialBots);
      const queue: Array<{ bot: BotProfile; handoffFromName?: string; handoffNote?: string }> =
        dialoguePlan.isPeerDialogue
          ? [{ bot: initialBots[0] }]
          : initialBots.map((b) => ({ bot: b }));

      let lastSpeakerId: string | null = null;
      let hops = 0;

      while (queue.length > 0 && hops < dialoguePlan.maxHops) {
        const current = queue.shift()!;
        if (current.bot.id === lastSpeakerId) continue;
        lastSpeakerId = current.bot.id;
        hops += 1;

        const persona = getBackendPersona(current.bot);
        emitUpdate({
          topicId: targetTopicId,
          botId: current.bot.id,
          label: `${persona.displayName} 正在输入…`,
        });

        const latestMessages = getLobbyTopic(targetTopicId)?.messages ?? [];
        const turn = await generateEmployeeTurn({
          bot: current.bot,
          allOnlineBots: enabledBots,
          participants: initialBots,
          peerDialogueMode: dialoguePlan.isPeerDialogue,
          turnIndex: hops,
          targetTurns: dialoguePlan.targetTurns,
          canHandoff: hops < dialoguePlan.maxHops,
          userText: cleanContent,
          recentContext: buildContextText(latestMessages),
          handoffFromName: current.handoffFromName,
          handoffNote: current.handoffNote,
        });

        appendLobbyMessage(targetTopicId, turn.message);

        if (hops < dialoguePlan.maxHops) {
          let nextBot: BotProfile | undefined;
          if (turn.handoffToBotId && turn.handoffToBotId !== current.bot.id) {
            nextBot = botMap.get(turn.handoffToBotId);
          } else if (dialoguePlan.isPeerDialogue && queue.length === 0) {
            const curIdx = initialBots.findIndex((b) => b.id === current.bot.id);
            nextBot = initialBots[(curIdx + 1) % initialBots.length];
          }
          if (nextBot && nextBot.id !== current.bot.id) {
            queue.push({
              bot: nextBot,
              handoffFromName: persona.displayName,
              handoffNote: turn.message.content,
            });
          }
        }
      }

      emitUpdate(null);
    } catch (err) {
      appendLobbyMessage(targetTopicId, {
        id: `msg-${randomUUID().slice(0, 8)}`,
        role: "system",
        ts: nowIso(),
        authorId: "lobby-admin",
        authorName: "大厅",
        content: `消息发送异常：${err instanceof Error ? err.message : String(err)}`,
      });
      emitUpdate(null);
    }
  })();

  return topic;
}
