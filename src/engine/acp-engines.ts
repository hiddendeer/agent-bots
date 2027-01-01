import { getSystemHealthSnapshot, hasModelKey } from "./llm-resilience.ts";
import { execFile } from "node:child_process";
import { existsSync, accessSync, constants, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { ACP_PRESETS, type BotBackendConfig } from "../blackboard/bot-store.ts";

const windows = process.platform === "win32";
const home = homedir();
const cache = join(windows ? process.env.LOCALAPPDATA || join(home, "AppData", "Local")
  : process.env.XDG_CACHE_HOME || join(home, ".cache"), "Guse", "npm-cache");

interface Engine {
  id: string;
  bin: string;
  cli?: string;
  args?: string[];
}

const engines: Engine[] = [
  { id: "codex-acp", bin: "codex-acp", cli: "codex" },
  { id: "agy-acp", bin: "agy", args: ["acp"] },
  { id: "claude-acp", bin: "claude-agent-acp", cli: "claude" },
  { id: "gemini", bin: "gemini", args: ["--acp"] },
  { id: "opencode", bin: "opencode", args: ["acp"] },
  { id: "pi-acp", bin: "pi-acp", cli: "pi" },
];

function findBin(name: string, dirs: string[]) {
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue;
    for (const ext of windows ? [".exe", ".cmd", ".bat"] : [""]) {
      const file = join(dir, name + ext);
      if ((ext === ".cmd" || ext === ".bat") && /[%!"&|<>^]/.test(file)) continue;
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch { /* Try the next installation. */ }
    }
  }
}

function searchDirs() {
  return [
    ...(process.env.PATH || "").split(delimiter).map(d => d.replace(/^"|"$/g, "")),
    join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, ".opencode", "bin"),
    join(home, ".claude", "local"),
    ...(windows ? [join(process.env.APPDATA || "", "npm"),
      join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links")]
      : ["/usr/local/bin", "/opt/homebrew/bin"]),
  ];
}

// Only reuse an npx installation belonging to this preset and package range.
function cachedBin(bin: string, args: string[]) {
  const spec = args.find(a => a.startsWith("--package="))?.slice(10);
  if (!spec) return;
  const split = spec.lastIndexOf("@");
  const name = split > 0 ? spec.slice(0, split) : spec;
  const root = join(cache, "_npx");
  let dirs: string[];
  try { dirs = readdirSync(root); } catch { return; }
  for (const dir of dirs) {
    try {
      const folder = join(root, dir);
      const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
      const range = pkg.dependencies?.[name];
      if (!range || (split > 0 && range !== spec.slice(split + 1))) continue;
      const file = findBin(bin, [join(folder, "node_modules", ".bin")]);
      if (file) return file;
    } catch { /* Incomplete download. */ }
  }
}

function inspect(engine: Engine) {
  const preset = ACP_PRESETS.find(p => p.id === engine.id)!;
  const dirs = searchDirs();
  const local = findBin(engine.bin, dirs);
  const adapter = local || cachedBin(engine.bin, preset.args);
  const cli = engine.cli && findBin(engine.cli, dirs);
  const npx = preset.command === "npx" && findBin("npx", dirs);
  return { preset, adapter, cli, npx, cached: !!adapter && !local };
}

function version(file: string) {
  return new Promise<string | undefined>(resolve => {
    const shell = windows && /\.(cmd|bat)$/i.test(file);
    execFile(shell ? process.env.ComSpec || "cmd.exe" : file,
      shell ? ["/d", "/c", file, "--version"] : ["--version"],
      { windowsHide: true, timeout: 3000, maxBuffer: 8192 },
      (err, stdout) => resolve(err ? undefined : stdout.match(/\b\d+\.\d+\.\d+\b/)?.[0]));
  });
}

export async function detectEngines() {
  const entries = await Promise.all(engines.map(async engine => {
    const { preset, adapter, cli, npx, cached } = inspect(engine);
    const file = adapter || cli;
    return {
      id: engine.id,
      command: adapter ? engine.bin : preset.command,
      args: adapter ? engine.args || [] : preset.args,
      source: adapter ? cached ? "cache" : "local" : cli ? "cli" : npx ? "download" : "missing",
      available: !!(adapter || npx),
      version: file ? await version(file) : undefined,
    };
  }));
  const configured = hasModelKey(process.env.LLM_API_KEY) && getSystemHealthSnapshot().primary.lastCategory !== "auth_error";
  return [...entries, { id: "pi-sdk", source: "builtin", available: configured, command: "", args: [] }];
}

export function resolveAcpLaunch(backend: BotBackendConfig) {
  const presetDefaults = backend.command?.trim() ? undefined : ACP_PRESETS.find(p => p.id === backend.preset);
  const command = backend.command?.trim() || presetDefaults?.command || "";
  const args = presetDefaults?.args ?? backend.args ?? [];
  const original = { command, args, env: backend.env, timeout: command === "npx" ? 120_000 : 20_000 };
  const engine = engines.find(e => e.id === backend.preset);
  if (!engine) return original;
  const { preset, adapter, cli, npx } = inspect(engine);
  const sameArgs = (expected: string[]) => args.length === expected.length && args.every((a, i) => a === expected[i]);
  // Old saved npx defaults should also pick up newly installed adapters.
  const defaults = command === preset.command && (sameArgs(preset.args) ||
    (engine.id === "pi-acp" && sameArgs(preset.args.filter(a => a !== "-y"))));
  if (!defaults && !(command === engine.bin && sameArgs(engine.args || []))) return original;

  const env = { ...backend.env };
  if (cli) {
    env.PATH = dirname(cli) + delimiter + (env.PATH ?? process.env.PATH ?? "");
    if (engine.id === "claude-acp" && !env.CLAUDE_CODE_EXECUTABLE && !process.env.CLAUDE_CODE_EXECUTABLE) {
      if (!windows || /\.exe$/i.test(cli)) env.CLAUDE_CODE_EXECUTABLE = cli;
    }
  }
  if (adapter) return { command: adapter, args: engine.args || [], env, timeout: 20_000 };
  if (preset.command !== "npx" || !npx) {
    throw new Error(`未找到本机 ${preset.command}，请安装后重新检测或指定启动命令。`);
  }
  // Avoid cmd.exe consuming npm semver carets on Windows.
  const script = join(dirname(npx), "node_modules", "npm", "bin", "npx-cli.js");
  const useNode = windows && existsSync(script);
  return {
    command: useNode ? process.execPath : npx,
    args: useNode ? [script, ...preset.args] : preset.args,
    timeout: 120_000,
    env: { npm_config_cache: cache, npm_config_prefer_offline: "true", ...env },
  };
}
