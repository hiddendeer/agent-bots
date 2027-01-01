import type { CSSProperties, KeyboardEvent } from "react";
import { title, type Bot, type Task } from "./data";
import { botShortName } from "./squads";

export type OfficeState = "work" | "wait" | "idle";

export interface BotOfficeStatus {
  state: OfficeState;
  label: string;
  taskText: string;
  bubble: string;
  task?: Task;
  isDecision: boolean;
  disabled: boolean;
}

const WORKING_BUBBLE_BY_ROLE: Record<Bot["role"], string> = {
  "prd-reviewer": "评审中",
  "rd-planner": "拆解中",
  "qa-designer": "编写用例",
  reviewer: "审查中",
  coder: "编码中",
  verifier: "验收中",
  specialist: "工作中",
};

function sortByUpdatedDesc(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function directOwnerMatch(t: Task, botId: string): boolean {
  return t.activeBotId === botId || t.assignedBotId === botId;
}

function teamFallbackMatch(t: Task, botId: string): boolean {
  if (t.leadBotId === botId) return true;
  if (!t.activeBotId && !t.assignedBotId && t.teamMembers?.includes(botId)) {
    return true;
  }
  return false;
}

export function resolveBotOfficeStatus(
  bot: Bot,
  tasks: Task[],
): BotOfficeStatus {
  if (!bot.enabled) {
    return {
      state: "idle",
      label: "已停用",
      taskText: "已停用",
      bubble: "",
      isDecision: false,
      disabled: true,
    };
  }

  const ordered = sortByUpdatedDesc(tasks);
  const direct = ordered.filter((t) => directOwnerMatch(t, bot.id));
  const fallback = ordered.filter((t) => teamFallbackMatch(t, bot.id));

  const pick = (
    list: Task[],
    status: Task["status"],
  ): Task | undefined => list.find((t) => t.status === status);

  const running = pick(direct, "RUNNING") || pick(fallback, "RUNNING");
  if (running) {
    return {
      state: "work",
      label: "工作中",
      taskText: title(running),
      bubble: WORKING_BUBBLE_BY_ROLE[bot.role] || "工作中",
      task: running,
      isDecision: false,
      disabled: false,
    };
  }

  const reviewing = pick(direct, "IN_REVIEW") || pick(fallback, "IN_REVIEW");
  if (reviewing) {
    return {
      state: "wait",
      label: "等你决策",
      taskText: title(reviewing),
      bubble: "等你决策",
      task: reviewing,
      isDecision: true,
      disabled: false,
    };
  }

  const paused =
    pick(direct, "PAUSED_INFRA") || pick(fallback, "PAUSED_INFRA");
  if (paused) {
    return {
      state: "wait",
      label: "通道暂停",
      taskText: title(paused),
      bubble: "通道暂停",
      task: paused,
      isDecision: false,
      disabled: false,
    };
  }

  const queued = pick(direct, "QUEUED") || pick(fallback, "QUEUED");
  if (queued) {
    return {
      state: "work",
      label: "排队中",
      taskText: title(queued),
      bubble: "排队中",
      task: queued,
      isDecision: false,
      disabled: false,
    };
  }

  return {
    state: "idle",
    label: "空闲",
    taskText: "空闲",
    bubble: "",
    isDecision: false,
    disabled: false,
  };
}

interface FloorSpec {
  id: string;
  floorLabel: string;
  title: string;
  roles: readonly Bot["role"][];
  allowWalker?: boolean;
  fallback?: boolean;
}

const FLOOR_SPECS: readonly FloorSpec[] = [
  {
    id: "2f",
    floorLabel: "2F",
    title: "产研测小队",
    roles: ["prd-reviewer", "rd-planner", "qa-designer"],
  },
  {
    id: "3f",
    floorLabel: "3F",
    title: "研发交付 · 代码审查小队",
    roles: ["coder", "reviewer", "verifier"],
    allowWalker: true,
  },
  {
    id: "1f",
    floorLabel: "1F",
    title: "专项协作 · 大厅",
    roles: ["specialist"],
    fallback: true,
  },
];

interface OfficeFloor {
  spec: FloorSpec;
  bots: Bot[];
}

export function deriveOfficeFloors(bots: Bot[]): OfficeFloor[] {
  const assigned = new Set<string>();
  const map = new Map<string, Bot[]>();

  for (const spec of FLOOR_SPECS) {
    if (spec.fallback) continue;
    const members = bots
      .filter((b) => {
        if (assigned.has(b.id) || !spec.roles.includes(b.role)) return false;
        assigned.add(b.id);
        return true;
      })
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return spec.roles.indexOf(a.role) - spec.roles.indexOf(b.role);
      });
    map.set(spec.id, members);
  }

  for (const spec of FLOOR_SPECS) {
    if (!spec.fallback) continue;
    const members = bots
      .filter((b) => !assigned.has(b.id))
      .sort((a, b) => {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        const score = (x: Bot) =>
          /食谱|厨|recipe/.test(`${x.id} ${x.name}`.toLowerCase()) ? 2 : /git|仓库/.test(`${x.id} ${x.name}`.toLowerCase()) ? 1 : 0;
        return score(a) - score(b);
      });
    for (const b of members) assigned.add(b.id);
    map.set(spec.id, members);
  }

  return FLOOR_SPECS.map((spec) => ({
    spec,
    bots: map.get(spec.id) || [],
  })).filter((f) => f.bots.length > 0);
}

interface CharacterStyle {
  shirt: string;
  pants: string;
  shoes: string;
  skin: string;
  hair: string;
  female: boolean;
  skirt?: boolean;
}

const KNOWN_STYLES: Record<string, CharacterStyle> = {
  "bot-prd-reviewer": {
    shirt: "#7a9cc6",
    pants: "#475569",
    shoes: "#4d3832",
    skin: "#f2c9a4",
    hair: "#3a2e28",
    female: true,
    skirt: true,
  },
  "bot-rd-planner": {
    shirt: "#5b8a72",
    pants: "#3e4c59",
    shoes: "#36322f",
    skin: "#e8b48c",
    hair: "#262626",
    female: false,
  },
  "bot-qa-designer": {
    shirt: "#c48a9e",
    pants: "#5c4a56",
    shoes: "#59413b",
    skin: "#f6d3b3",
    hair: "#5a3a2a",
    female: true,
    skirt: true,
  },
  "bot-coder": {
    shirt: "#4a6fa5",
    pants: "#374151",
    shoes: "#2b2f36",
    skin: "#e8b48c",
    hair: "#262626",
    female: false,
  },
  "bot-reviewer": {
    shirt: "#8a7ab8",
    pants: "#444c5e",
    shoes: "#38353c",
    skin: "#f2c9a4",
    hair: "#3a2e28",
    female: false,
  },
  "bot-verifier": {
    shirt: "#b8895b",
    pants: "#46515e",
    shoes: "#4f3a2c",
    skin: "#f6d3b3",
    hair: "#5a3a2a",
    female: false,
  },
  "bot-security-auditor": {
    shirt: "#6b8e8e",
    pants: "#3b444f",
    shoes: "#2f3237",
    skin: "#e8b48c",
    hair: "#2a2a2a",
    female: false,
  },
  "bot-git": {
    shirt: "#7d8aa0",
    pants: "#3f4654",
    shoes: "#333338",
    skin: "#f2c9a4",
    hair: "#3a2e28",
    female: false,
  },
  "bot-shipu": {
    shirt: "#c49a6c",
    pants: "#6b5442",
    shoes: "#5a4232",
    skin: "#f6d3b3",
    hair: "#7a4a2a",
    female: true,
    skirt: true,
  },
};

const PALETTE_POOL: readonly CharacterStyle[] = [
  { shirt: "#7a9cc6", pants: "#434f5e", shoes: "#353338", skin: "#f2c9a4", hair: "#3a2e28", female: false },
  { shirt: "#5b8a72", pants: "#3d4852", shoes: "#3c322c", skin: "#e8b48c", hair: "#262626", female: false },
  { shirt: "#c48a9e", pants: "#574854", shoes: "#5a413b", skin: "#f6d3b3", hair: "#5a3a2a", female: true, skirt: true },
  { shirt: "#8a7ab8", pants: "#434a5c", shoes: "#3b353c", skin: "#f2c9a4", hair: "#3a2e28", female: true, skirt: true },
  { shirt: "#6b8e8e", pants: "#3b464f", shoes: "#323438", skin: "#e8b48c", hair: "#2a2a2a", female: false },
  { shirt: "#b8895b", pants: "#47505c", shoes: "#4d382a", skin: "#f6d3b3", hair: "#61412d", female: false },
];

function characterStyle(bot: Bot): CharacterStyle {
  if (KNOWN_STYLES[bot.id]) return KNOWN_STYLES[bot.id];
  let h = 0;
  for (let i = 0; i < bot.id.length; i++) {
    h = (h * 31 + bot.id.charCodeAt(i)) >>> 0;
  }
  const picked = PALETTE_POOL[h % PALETTE_POOL.length];
  if (/女|林溪|qa|食谱|设计/i.test(bot.name)) {
    return { ...picked, female: true };
  }
  return picked;
}

function truncateText(str: string, maxCols: number): string {
  let w = 0;
  let out = "";
  for (const ch of str) {
    const code = ch.codePointAt(0) ?? 0;
    const cw = code > 0x7f ? 2 : 1;
    if (w + cw > maxCols) return out + "…";
    out += ch;
    w += cw;
  }
  return str;
}

function displayLabel(bot: Bot): string {
  const s = botShortName(bot.name);
  return truncateText(s, 14);
}

function dotColor(state: OfficeState): string {
  if (state === "work") return "#2e7d4f";
  if (state === "wait") return "#e8a13a";
  return "#c4c4c4";
}

function handleKey(e: KeyboardEvent<SVGGElement>, fn: () => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
}

function SeatedPerson({
  bot,
  status,
  x,
  y,
  selected,
  onSelect,
}: {
  bot: Bot;
  status: BotOfficeStatus;
  x: number;
  y: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const st = characterStyle(bot);
  const dot = dotColor(status.state);
  const nameLabel = displayLabel(bot);
  const taskLabel = truncateText(status.taskText, 18);
  const isWork = status.state === "work";
  const isWait = status.state === "wait";
  const screenFill = isWork ? "#cfe4fa" : isWait ? "#fbe8c5" : "#66788a";
  const lineStroke = isWork ? "#7aa8d8" : "#d9a043";
  const bubbleFill = isWait ? "#e8a13a" : "#1a73e8";
  const bubbleWidth = status.bubble.length >= 4 ? 76 : 64;
  const cls = [
    "office-person",
    isWork ? "is-working" : "",
    isWait ? "is-waiting" : "",
    selected ? "is-selected" : "",
    status.disabled ? "is-disabled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <g
      className={cls}
      role="button"
      tabIndex={0}
      aria-label={`${bot.name}，${status.label}${status.task ? `，当前任务：${status.taskText}` : ""}`}
      aria-pressed={selected}
      transform={`translate(${x},${y})`}
      onClick={onSelect}
      onKeyDown={(e) => handleKey(e, onSelect)}
    >
      <title>
        {bot.name} · {status.label}
        {status.task ? ` · ${status.taskText}` : ""} · 信用 {bot.creditScore}
      </title>

      {/* 选中高亮光环 */}
      <ellipse
        className="office-select-ring"
        cx="0"
        cy="54"
        rx="51"
        ry="8.5"
        fill="rgba(26, 115, 232, 0.08)"
        stroke="#1a73e8"
        strokeWidth="1.8"
      />

      {/* 地面阴影 */}
      <ellipse cx="0" cy="54" rx="42" ry="6.5" fill="rgba(0,0,0,0.08)" />

      {/* 办公椅靠背与底座（位于人物身后） */}
      <rect x="-18" y="-1" width="36" height="27" rx="8" fill="#5e6b7c" />
      <rect x="-15" y="2" width="30" height="20" rx="6" fill="#6f7d8f" />
      <rect x="-2.5" y="42" width="5" height="9" fill="#475569" />
      <path d="M-13 51 L13 51" stroke="#475569" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="-13" cy="52.5" r="2.2" fill="#2f3742" />
      <circle cx="13" cy="52.5" r="2.2" fill="#2f3742" />

      {/* 办公桌桌腿 */}
      <rect x="-46" y="28" width="6.5" height="26" rx="1.5" fill="#c9bda9" />
      <rect x="39.5" y="28" width="6.5" height="26" rx="1.5" fill="#c9bda9" />

      {/* 桌下坐姿双腿 + 脚/鞋（清晰可见） */}
      {st.skirt ? (
        <g aria-hidden="true">
          {/* 裙摆 */}
          <path d="M-15 28 L15 28 L18 39 L-18 39 Z" fill={st.pants} />
          <path d="M-15 28 L15 28 L14 31 L-14 31 Z" fill="rgba(255,255,255,0.12)" />
          {/* 双小腿 */}
          <rect x="-11" y="37" width="6.5" height="14" rx="3" fill={st.skin} />
          <rect x="4.5" y="37" width="6.5" height="14" rx="3" fill={st.skin} />
          {/* 白色袜口 */}
          <rect x="-11.3" y="47" width="7.1" height="3.2" rx="1" fill="#f8fafc" />
          <rect x="4.2" y="47" width="7.1" height="3.2" rx="1" fill="#f8fafc" />
        </g>
      ) : (
        <g aria-hidden="true">
          {/* 坐姿裤腿（微开自然） */}
          <path d="M-14 27 L-3 27 L-5 51 L-12.5 51 Z" fill={st.pants} />
          <path d="M3 27 L14 27 L12.5 51 L5 51 Z" fill={st.pants} />
          {/* 膝盖高光 */}
          <ellipse cx="-8.5" cy="31.5" rx="4.2" ry="2.2" fill="rgba(255,255,255,0.14)" />
          <ellipse cx="8.5" cy="31.5" rx="4.2" ry="2.2" fill="rgba(255,255,255,0.14)" />
        </g>
      )}
      {/* 左右双鞋 */}
      <g aria-hidden="true">
        <ellipse cx="-9.5" cy="52.5" rx="6" ry="3.2" fill={st.shoes} />
        <path d="M-14.5 53.8 Q-9.5 55.2 -4.5 53.8" stroke="rgba(255,255,255,0.45)" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        <ellipse cx="9.5" cy="52.5" rx="6" ry="3.2" fill={st.shoes} />
        <path d="M4.5 53.8 Q9.5 55.2 14.5 53.8" stroke="rgba(255,255,255,0.45)" strokeWidth="1.2" fill="none" strokeLinecap="round" />
      </g>

      {/* 上半身躯干（自然圆肩） */}
      <path
        d="M-16 23 Q-17 10 -12 6 Q-6 3.5 0 3.5 Q6 3.5 12 6 Q17 10 16 23 Z"
        fill={st.shirt}
      />
      <path
        d="M-16 23 Q-17 10 -12 6 Q-6 3.5 0 3.5 L0 23 Z"
        fill="rgba(255,255,255,0.14)"
      />
      {/* 领口 / 衬衫细节 */}
      <path d="M-6 4.5 L0 13.5 L6 4.5 L3 3.5 L-3 3.5 Z" fill="#fff" opacity="0.94" />
      <circle cx="0" cy="17" r="1.1" fill="rgba(255,255,255,0.65)" />

      {/* 办公桌面（位于大腿上方，手放在桌沿上） */}
      <rect x="-50" y="20" width="100" height="8.5" rx="3.8" fill="#e0d5c3" />
      <rect x="-50" y="20" width="100" height="3" rx="2" fill="#f1e9da" />
      <rect x="-50" y="27" width="100" height="1.8" rx="1" fill="#cbbda7" opacity="0.7" />

      {/* 桌面便签本与小键盘 */}
      <rect
        x="-43"
        y="12.5"
        width="15"
        height="7.5"
        rx="1.5"
        fill="#fffdf8"
        stroke="#e3ddd2"
      />
      <path d="M-40 15.2 h9 M-40 17.8 h6" stroke="#d4cdc0" strokeWidth="1.1" />
      <rect
        x="-14"
        y="19.5"
        width="28"
        height="4.2"
        rx="1.4"
        fill="#eef1f4"
        stroke="#cfd6de"
        strokeWidth="0.9"
      />
      <path d="M-10.5 21.6 h21" stroke="#b0b9c4" strokeWidth="1.1" strokeDasharray="2 1.8" />

      {/* 侧放显示器 */}
      <rect
        x="30"
        y="8"
        width="13"
        height="12"
        rx="2"
        fill="#fff"
        stroke="#e3ddd2"
      />
      <path d="M33 12 h7 M33 16 h5" stroke="#c9c2b4" strokeWidth="1.6" />
      <rect x="26" y="-18" width="40" height="27" rx="4" fill="#2f3a45" />
      <rect x="29" y="-15" width="34" height="21" rx="2" fill={screenFill} />
      {(isWork || isWait) && (
        <path
          d="M33 -10 h20 M33 -5 h26 M33 0 h14"
          stroke={lineStroke}
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      )}
      <rect x="42" y="9" width="8" height="7" fill="#2f3a45" />

      {/* 双臂 + 手肘弯折 + 拟人双手（含拇指，搭在桌沿/键盘上） */}
      <g transform="translate(-13,9)">
        <g className="office-arm">
          <path
            d="M0 0 Q-9 5 -6 11 L2 13"
            fill="none"
            stroke={st.shirt}
            strokeWidth="6.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M-6 11 L2 13"
            fill="none"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          {/* 左手掌与拇指 */}
          <ellipse cx="4.5" cy="13.2" rx="4.2" ry="3.1" fill={st.skin} />
          <ellipse cx="6.2" cy="11.4" rx="1.6" ry="1.1" transform="rotate(-25 6.2 11.4)" fill={st.skin} />
        </g>
      </g>
      <g transform="translate(13,9)">
        <g
          className={isWait ? "office-arm-right" : "office-arm"}
          style={isWork ? { animationDelay: "0.21s" } : undefined}
        >
          {isWait ? (
            <>
              <path
                d="M0 0 Q6.5 4.5 7 0.5 L7 -6"
                fill="none"
                stroke={st.shirt}
                strokeWidth="6.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* 轻抬右手示意等你决策（位于脸与显示器之间） */}
              <ellipse cx="7" cy="-8.5" rx="3.2" ry="3.8" fill={st.skin} />
              <ellipse cx="4.3" cy="-8" rx="1.2" ry="2.1" transform="rotate(-22 4.3 -8)" fill={st.skin} />
            </>
          ) : (
            <>
              <path
                d="M0 0 Q9 5 6 11 L-2 13"
                fill="none"
                stroke={st.shirt}
                strokeWidth="6.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* 右手掌与拇指 */}
              <ellipse cx="-4.5" cy="13.2" rx="4.2" ry="3.1" fill={st.skin} />
              <ellipse cx="-6.2" cy="11.4" rx="1.6" ry="1.1" transform="rotate(25 -6.2 11.4)" fill={st.skin} />
            </>
          )}
        </g>
      </g>

      {/* 脖子与手绘脸部（不贴头像图） */}
      <rect x="-4" y="-4" width="8" height="9" rx="3" fill={st.skin} />
      {st.female ? (
        <path
          d="M-16.8 -12 Q-17.8 -29.5 0 -30.5 Q17.8 -29.5 16.8 -12 L15.6 1.5 Q14.5 3.5 12.2 2.5 L12.2 -10 L-12.2 -10 L-12.2 2.5 Q-14.5 3.5 -15.6 1.5 Z"
          fill={st.hair}
        />
      ) : (
        <>
          <ellipse cx="-13.6" cy="-11" rx="2.4" ry="3.2" fill={st.skin} />
          <ellipse cx="13.6" cy="-11" rx="2.4" ry="3.2" fill={st.skin} />
        </>
      )}
      <ellipse cx="0" cy="-13" rx="14" ry="15" fill={st.skin} />
      <ellipse cx="-8" cy="-6" rx="3.4" ry="2.2" fill="#f2a48f" opacity="0.52" />
      <ellipse cx="8" cy="-6" rx="3.4" ry="2.2" fill="#f2a48f" opacity="0.52" />
      {st.female ? (
        <path
          d="M-14.5 -12 Q-15.5 -28 0 -29.5 Q15.5 -28 14.5 -12 Q12.8 -17.5 8 -19 Q2 -16 -3.5 -19 Q-10.5 -18.5 -14.5 -12 Z"
          fill={st.hair}
        />
      ) : (
        <path
          d="M-14.4 -13 Q-15.5 -28 0 -29.5 Q15.5 -28 14.4 -13 Q12.5 -17.5 7.5 -19.5 Q1.5 -16.5 -4 -19.5 Q-10.5 -18.5 -14.4 -13 Z"
          fill={st.hair}
        />
      )}
      <path
        d="M-8 -14.2 Q-5 -15.6 -2 -14.2 M2 -14.2 Q5 -15.6 8 -14.2"
        stroke={st.hair}
        strokeWidth="1.35"
        fill="none"
        strokeLinecap="round"
      />
      <ellipse cx="-5" cy="-10" rx="1.8" ry="2.3" fill="#2b2b2b" />
      <ellipse cx="5" cy="-10" rx="1.8" ry="2.3" fill="#2b2b2b" />
      <circle cx="-4.3" cy="-10.8" r="0.7" fill="#fff" />
      <circle cx="5.7" cy="-10.8" r="0.7" fill="#fff" />
      <path
        d="M-3.8 -1.8 Q0 1.4 3.8 -1.8"
        stroke="#b5654d"
        strokeWidth="1.6"
        fill="none"
        strokeLinecap="round"
      />

      {/* 状态点：绿呼吸=工作，黄呼吸=等决策，灰=空闲 */}
      <circle
        className={isWork || isWait ? "office-pdot-pulse" : undefined}
        cx="14"
        cy="-28"
        r="5.5"
        fill={dot}
        stroke="#fff"
        strokeWidth="2"
      />

      {/* 头顶气泡 */}
      {status.bubble && (
        <g className="office-bub">
          <rect
            x={-bubbleWidth / 2}
            y="-60"
            width={bubbleWidth}
            height="23"
            rx="11.5"
            fill={bubbleFill}
          />
          <path d="M-4 -37 L2 -37 L-1 -31 Z" fill={bubbleFill} />
          <text
            x="0"
            y="-44.5"
            textAnchor="middle"
            fontSize="11.5"
            fontWeight="500"
            fill="#fff"
          >
            {status.bubble}
          </text>
        </g>
      )}

      {/* 脚下名字 + 当前真实任务 */}
      <text
        x="0"
        y="76"
        textAnchor="middle"
        fontSize="13"
        fontWeight="600"
        fill="#333"
      >
        {nameLabel}
      </text>
      <text
        x="0"
        y="92"
        textAnchor="middle"
        fontSize="11"
        fill={status.state === "wait" ? "#b87414" : status.state === "work" ? "#2e7d4f" : "#9a9a9a"}
      >
        {taskLabel}
      </text>
    </g>
  );
}

function WalkerPerson({
  bot,
  status,
  x,
  y,
  walkDist,
  selected,
  onSelect,
}: {
  bot: Bot;
  status: BotOfficeStatus;
  x: number;
  y: number;
  walkDist: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const st = characterStyle(bot);
  const dot = dotColor(status.state);
  const nameLabel = displayLabel(bot);
  const style = { "--walk-dist": `${walkDist}px` } as CSSProperties;
  return (
    <g className="office-walker" style={style}>
      <g
        className={`office-person${selected ? " is-selected" : ""}`}
        role="button"
        tabIndex={0}
        aria-label={`${bot.name}，${status.label}（巡逻走动中）`}
        aria-pressed={selected}
        transform={`translate(${x},${y})`}
        onClick={onSelect}
        onKeyDown={(e) => handleKey(e, onSelect)}
      >
        <title>
          {bot.name} · {status.label} · 信用 {bot.creditScore}
        </title>

        <ellipse
          className="office-select-ring"
          cx="0"
          cy="44"
          rx="27"
          ry="7.5"
          fill="rgba(26, 115, 232, 0.08)"
          stroke="#1a73e8"
          strokeWidth="1.8"
        />

        <ellipse cx="0" cy="44" rx="20" ry="4.8" fill="rgba(0,0,0,0.07)" />

        <g className="office-walker-body">
          {/* 左腿 + 左鞋（与右腿明显分开） */}
          <g transform="translate(-6,18)">
            <g className="office-leg">
              <path
                d="M0 0 L0 21"
                stroke={st.pants}
                strokeWidth="7"
                strokeLinecap="round"
              />
              <ellipse cx="-1" cy="23.5" rx="5.2" ry="2.9" fill={st.shoes} />
              <path d="M-5.2 24.8 Q-1 26 3.2 24.8" stroke="rgba(255,255,255,0.45)" strokeWidth="1.1" fill="none" strokeLinecap="round" />
            </g>
          </g>
          {/* 右腿 + 右鞋（反相迈步） */}
          <g transform="translate(6,18)">
            <g className="office-leg" style={{ animationDelay: "0.45s" }}>
              <path
                d="M0 0 L0 21"
                stroke={st.pants}
                strokeWidth="7"
                strokeLinecap="round"
              />
              <ellipse cx="1" cy="23.5" rx="5.2" ry="2.9" fill={st.shoes} />
              <path d="M-3.2 24.8 Q1 26 5.2 24.8" stroke="rgba(255,255,255,0.45)" strokeWidth="1.1" fill="none" strokeLinecap="round" />
            </g>
          </g>

          {/* 躯干 + 衬衫领口 */}
          <path
            d="M-12.5 21 Q-13 0 -10 -5 Q-5 -8 0 -8 Q5 -8 10 -5 Q13 0 12.5 21 Z"
            fill={st.shirt}
          />
          <path
            d="M-12.5 21 Q-13 0 -10 -5 Q-5 -8 0 -8 L0 21 Z"
            fill="rgba(255,255,255,0.14)"
          />
          <path d="M-5 -6.5 L0 2.5 L5 -6.5 Z" fill="#fff" opacity="0.92" />

          {/* 左臂 + 手（自然摆臂） */}
          <g transform="translate(-11.5,-3)">
            <g className="office-walker-arm">
              <path
                d="M0 0 Q-5 9 -4 18"
                fill="none"
                stroke={st.shirt}
                strokeWidth="6.2"
                strokeLinecap="round"
              />
              <ellipse cx="-4" cy="20.5" rx="3.3" ry="3.2" fill={st.skin} />
              <ellipse cx="-1.8" cy="19.6" rx="1.2" ry="1.8" transform="rotate(20 -1.8 19.6)" fill={st.skin} />
            </g>
          </g>

          {/* 右臂 + 手 + 巡检记录板 */}
          <g transform="translate(11.5,-3)">
            <g className="office-walker-arm" style={{ animationDelay: "0.45s" }}>
              <path
                d="M0 0 Q5 8 4 17"
                fill="none"
                stroke={st.shirt}
                strokeWidth="6.2"
                strokeLinecap="round"
              />
              {/* 小记录板 */}
              <rect x="2" y="13" width="9" height="12" rx="1.5" fill="#fffdf8" stroke="#c9bda9" strokeWidth="1" transform="rotate(-12 6 19)" />
              <path d="M4.2 17 h4.5 M4.2 20 h3.2" stroke="#8a96a3" strokeWidth="1.1" transform="rotate(-12 6 19)" />
              <ellipse cx="4" cy="19.5" rx="3.3" ry="3.2" fill={st.skin} />
            </g>
          </g>

          {/* 脖子、耳朵、头、手绘发型与脸 */}
          <rect x="-3.5" y="-11" width="7" height="7" rx="2.5" fill={st.skin} />
          <ellipse cx="-12.6" cy="-17.5" rx="2.1" ry="2.8" fill={st.skin} />
          <ellipse cx="12.6" cy="-17.5" rx="2.1" ry="2.8" fill={st.skin} />
          <ellipse cx="0" cy="-19" rx="13" ry="13.5" fill={st.skin} />
          <ellipse cx="-7.5" cy="-14" rx="2.8" ry="1.8" fill="#f2a48f" opacity="0.5" />
          <ellipse cx="7.5" cy="-14" rx="2.8" ry="1.8" fill="#f2a48f" opacity="0.5" />
          <path
            d="M-13.2 -19.5 Q-14.2 -32.8 0 -34 Q14.2 -32.8 13.2 -19.5 Q11.5 -23.5 6.8 -25 Q1.5 -22 -4 -25 Q-9.5 -24 -13.2 -19.5 Z"
            fill={st.hair}
          />
          <circle cx="-4.5" cy="-17" r="1.65" fill="#2b2b2b" />
          <circle cx="4.5" cy="-17" r="1.65" fill="#2b2b2b" />
          <circle cx="-3.9" cy="-17.8" r="0.6" fill="#fff" />
          <circle cx="5.1" cy="-17.8" r="0.6" fill="#fff" />
          <path
            d="M-3.5 -10.5 Q0 -7.8 3.5 -10.5"
            stroke="#b5654d"
            strokeWidth="1.5"
            fill="none"
            strokeLinecap="round"
          />
          <circle
            cx="12"
            cy="-31"
            r="5"
            fill={dot}
            stroke="#fff"
            strokeWidth="2"
          />
        </g>
        <text
          x="0"
          y="64"
          textAnchor="middle"
          fontSize="12.5"
          fontWeight="600"
          fill="#333"
        >
          {nameLabel}
        </text>
        <text x="0" y="80" textAnchor="middle" fontSize="11" fill="#9a9a9a">
          {status.taskText}
        </text>
      </g>
    </g>
  );
}

export function extractBotLiveSnippet(status: BotOfficeStatus): string {
  const t = status.task;
  if (!t) return "";
  if (t.streamPreview?.trim()) {
    const lines = t.streamPreview
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\s`]+/, "").trim())
      .filter(Boolean);
    const last = lines.at(-1);
    if (last) return last.length > 72 ? last.slice(0, 72) + "…" : last;
  }
  const latestStep = t.steps?.at(-1);
  if (latestStep?.title?.trim()) {
    return latestStep.title.trim();
  }
  return "";
}

export function botPermissionInfo(bot: Bot): {
  writable: boolean;
  label: string;
} {
  const hasEdit = bot.tools.some((t) => t === "edit" || t === "write");
  const hasBash = bot.tools.some((t) => t === "bash");
  if (hasEdit) return { writable: true, label: "可改代码" };
  if (hasBash) return { writable: true, label: "可跑检查命令" };
  return { writable: false, label: "只读 · 不改代码" };
}

export function OfficeView({
  bots,
  tasks,
  selectedBotId,
  onSelectBot,
}: {
  bots: Bot[];
  tasks: Task[];
  selectedBotId?: string;
  onSelectBot?: (botId: string) => void;
}) {
  // 办公室只显示已启用同事（已停用同事可在卡片视图重新启用）
  const activeBots = bots.filter((b) => b.enabled);
  const floors = deriveOfficeFloors(activeBots);
  const statusMap = new Map<string, BotOfficeStatus>(
    activeBots.map((b) => [b.id, resolveBotOfficeStatus(b, tasks)]),
  );

  return (
    <div className="office-floors">
      {floors.map(({ spec, bots: members }) => {
        // 3F 可保留一位空闲验收同事在走廊走动巡逻；有真实任务时自动回工位
        let walkerBot: Bot | undefined;
        if (spec.allowWalker && members.length >= 2) {
          const candidate = members.find(
            (b) =>
              b.enabled &&
              b.role === "verifier" &&
              statusMap.get(b.id)?.state === "idle",
          );
          if (candidate) walkerBot = candidate;
        }
        const seated = walkerBot
          ? members.filter((b) => b.id !== walkerBot!.id)
          : members;

        const hasWalker = !!walkerBot;
        const maxPerRow = hasWalker ? 3 : 4;
        const rows: Bot[][] = [];
        for (let i = 0; i < seated.length; i += maxPerRow) {
          rows.push(seated.slice(i, i + maxPerRow));
        }
        if (rows.length === 0 && walkerBot) rows.push([]);

        const viewW = 820;
        const rowHeight = 192;
        const svgH = Math.max(204, rows.length * rowHeight + 12);
        const plantX = viewW - 44;

        let workCount = 0;
        let waitCount = 0;
        for (const m of members) {
          const st = statusMap.get(m.id)?.state;
          if (st === "work") workCount++;
          else if (st === "wait") waitCount++;
        }

        const metaParts = [`${members.length} 人`];
        if (workCount > 0) metaParts.push(`${workCount} 人工作中`);
        if (waitCount > 0) metaParts.push(`${waitCount} 人等你决策`);

        return (
          <section className="office-floor" key={spec.id} aria-label={`${spec.floorLabel} ${spec.title}`}>
            <div className="office-floor-head">
              <h2 className="office-floor-title">
                <span className="office-floor-badge">{spec.floorLabel}</span>
                {spec.title}
              </h2>
              <span className="office-floor-meta">{metaParts.join(" · ")}</span>
            </div>
            <svg
              className="office-floor-svg"
              viewBox={`0 0 ${viewW} ${svgH}`}
              width="100%"
            >
              {/* 地板 */}
              {rows.map((_, ri) => (
                <rect
                  key={ri}
                  x="0"
                  y={ri * rowHeight + 140}
                  width={viewW}
                  height={ri === rows.length - 1 ? svgH - (ri * rowHeight + 140) : 64}
                  fill="#efe9df"
                />
              ))}

              {/* 窗户 */}
              <g aria-hidden="true">
                <rect
                  x="22"
                  y="18"
                  width="112"
                  height="86"
                  rx="6"
                  fill="#e3eef9"
                  stroke="#cfe0f2"
                />
                <line x1="78" y1="18" x2="78" y2="104" stroke="#cfe0f2" />
                <line x1="22" y1="61" x2="134" y2="61" stroke="#cfe0f2" />
              </g>

              {/* 绿植 */}
              <g aria-hidden="true">
                <circle cx={plantX} cy={svgH - 96} r="17" fill="#8fbf8f" />
                <circle cx={plantX - 10} cy={svgH - 88} r="11" fill="#7eb07e" />
                <circle cx={plantX + 9} cy={svgH - 89} r="10" fill="#9dca9d" />
                <rect
                  x={plantX - 12}
                  y={svgH - 84}
                  width="24"
                  height="24"
                  rx="3"
                  fill="#c49a6c"
                />
              </g>

              {/* 坐工位的同事 */}
              {rows.map((rowBots, ri) => {
                const count = rowBots.length;
                const y = ri * rowHeight + 76;
                const areaLeft = ri === 0 ? 155 : 55;
                const areaRight = hasWalker && ri === 0 ? 595 : viewW - 112;
                const span = areaRight - areaLeft;
                return rowBots.map((bot, ci) => {
                  let x: number;
                  if (count === 1) {
                    x = (areaLeft + areaRight) / 2;
                  } else if (count === 2 && !hasWalker) {
                    x = areaLeft + span * (ci === 0 ? 0.28 : 0.72);
                  } else {
                    const pad = count === 2 ? 75 : 52;
                    const step = (span - pad * 2) / (count - 1);
                    x = areaLeft + pad + ci * step;
                  }
                  const status =
                    statusMap.get(bot.id) ||
                    resolveBotOfficeStatus(bot, tasks);
                  return (
                    <SeatedPerson
                      key={bot.id}
                      bot={bot}
                      status={status}
                      x={Math.round(x)}
                      y={y}
                      selected={selectedBotId === bot.id}
                      onSelect={() => onSelectBot?.(bot.id)}
                    />
                  );
                });
              })}

              {/* 巡逻走动的同事（空闲时） */}
              {walkerBot && (
                <WalkerPerson
                  bot={walkerBot}
                  status={
                    statusMap.get(walkerBot.id) ||
                    resolveBotOfficeStatus(walkerBot, tasks)
                  }
                  x={668}
                  y={88}
                  walkDist={54}
                  selected={selectedBotId === walkerBot.id}
                  onSelect={() => onSelectBot?.(walkerBot!.id)}
                />
              )}
            </svg>
          </section>
        );
      })}
    </div>
  );
}
