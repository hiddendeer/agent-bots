import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export type AbpEngineId = "mock" | "agy-acp" | "codex-acp";
export type AbpProbeKind = "init" | "read" | "local-status";

export interface AbpDoctorEntry {
  readonly id: string;
  readonly command?: string;
  readonly path?: string;
  readonly version?: string;
  readonly inPath?: boolean;
  readonly source?: string;
  readonly available: boolean;
  readonly required?: boolean;
  readonly readonly?: boolean;
  readonly capabilities?: readonly string[];
  readonly error?: string;
  readonly fix?: string;
  readonly minVersion?: string;
  readonly meetsMinVersion?: boolean;
  readonly status?: string;
  readonly effective?: string;
  readonly scopes?: Record<string, string>;
  readonly registryKey?: string;
}

export interface AbpDoctorPayload {
  readonly code: number;
  readonly os?: string;
  readonly arch?: string;
  readonly daemon?: string;
  readonly engines?: readonly AbpDoctorEntry[];
  readonly tools?: readonly AbpDoctorEntry[];
  readonly environment?: Record<string, AbpDoctorEntry>;
  readonly missing?: readonly string[];
  readonly summary?: {
    readonly ready: boolean;
    readonly requiredMissing: readonly string[];
    readonly optionalMissing: readonly string[];
  };
  readonly guide?: string;
}

export interface AbpSummaryCard {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly version: string;
  readonly inPath: boolean;
  readonly required: boolean;
  readonly error: string;
  readonly fix: string;
  readonly path: string;
}

export interface DesktopRuntimeStateFile {
  readonly updatedAt?: string;
  readonly shellUrl?: string;
  readonly shellPid?: number;
  readonly abpHome?: string;
  readonly workbenchPort?: number;
  readonly workbenchMode?: string;
  readonly abpDaemonMode?: string;
}

const VALID_ENGINE_PROBES: Record<AbpEngineId, readonly AbpProbeKind[]> = {
  mock: ["read", "init"],
  "agy-acp": ["init", "read"],
  "codex-acp": ["init", "local-status"],
};

const TASK_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function resolveAbpBinary(): { bin: string; error?: string; fix?: string } {
  const override = process.env.ABP_BIN?.trim();
  if (override) {
    if (existsSync(override)) {
      return { bin: override };
    }
    return {
      bin: override,
      error: "abp_override_not_found",
      fix: "Check ABP_BIN points to an existing abp executable, or unset ABP_BIN to resolve abp from PATH.",
    };
  }
  return { bin: "abp" };
}

function getDesktopStateFilePath(): string {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA?.trim() || join(homedir(), "AppData", "Local");
    return join(base, "pi-workbench-desktop", "runtime-state.json");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Caches", "pi-workbench-desktop", "runtime-state.json");
  }
  const xdg = process.env.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache");
  return join(xdg, "pi-workbench-desktop", "runtime-state.json");
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:") return false;
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

export function readDesktopRuntimeState(options?: {
  statePath?: string;
  isAlive?: (pid: number) => boolean;
}): DesktopRuntimeStateFile | null {
  const statePath = options?.statePath ?? getDesktopStateFilePath();
  const checkAlive = options?.isAlive ?? isPidAlive;
  if (!existsSync(statePath)) return null;
  try {
    const raw = readFileSync(statePath, "utf8");
    const parsed = JSON.parse(raw) as DesktopRuntimeStateFile;
    if (typeof parsed.shellPid !== "number" || !checkAlive(parsed.shellPid)) {
      return null;
    }
    const validShellUrl = parsed.shellUrl && isLoopbackUrl(parsed.shellUrl)
      ? parsed.shellUrl.trim()
      : undefined;
    return {
      ...parsed,
      shellUrl: validShellUrl,
    };
  } catch {
    return null;
  }
}

export function resolveAbpContext(options?: {
  env?: NodeJS.ProcessEnv;
  desktopState?: DesktopRuntimeStateFile | null;
}): { abpHome?: string; shellUrl?: string; desktopState: DesktopRuntimeStateFile | null } {
  const env = options?.env ?? process.env;
  const envHome = env.ABP_HOME?.trim();
  const envShellUrl = env.DESKTOP_SHELL_URL?.trim();
  const desktopState = options?.desktopState !== undefined
    ? options.desktopState
    : readDesktopRuntimeState();
  const validEnvShellUrl = envShellUrl && isLoopbackUrl(envShellUrl) ? envShellUrl : undefined;
  const validStateShellUrl = desktopState?.shellUrl && isLoopbackUrl(desktopState.shellUrl)
    ? desktopState.shellUrl.trim()
    : undefined;
  return {
    abpHome: desktopState?.abpHome?.trim() || envHome || undefined,
    shellUrl: validStateShellUrl || validEnvShellUrl || undefined,
    desktopState,
  };
}

interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly spawnError?: string;
}

function execAbp(args: readonly string[], options?: { timeoutMs?: number; abpHome?: string }): Promise<ExecResult> {
  const resolved = resolveAbpBinary();
  if (resolved.error) {
    return Promise.resolve({
      exitCode: 10,
      stdout: "",
      stderr: resolved.error,
      spawnError: resolved.fix ?? resolved.error,
    });
  }
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options?.abpHome) {
    env.ABP_HOME = options.abpHome;
  }
  return new Promise((resolvePromise) => {
    execFile(
      resolved.bin,
      [...args],
      {
        env,
        timeout: options?.timeoutMs ?? 15_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolvePromise({ exitCode: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
          return;
        }
        const anyErr = err as NodeJS.ErrnoException & { code?: number | string };
        if (typeof anyErr.code === "number") {
          resolvePromise({
            exitCode: anyErr.code,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
          });
          return;
        }
        resolvePromise({
          exitCode: 10,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          spawnError: err.message,
        });
      },
    );
  });
}

function tryParseJson<T>(raw: string): T | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function buildSummaryCards(doctor: AbpDoctorPayload | null): AbpSummaryCard[] {
  const engines = doctor?.engines ?? [];
  const tools = doctor?.tools ?? [];
  const env = doctor?.environment ?? {};
  const findEntry = (list: readonly AbpDoctorEntry[], id: string) => list.find((item) => item.id === id);

  const specs: Array<{ id: string; label: string; entry?: AbpDoctorEntry; defaultRequired: boolean }> = [
    { id: "go", label: "Go", entry: findEntry(tools, "go"), defaultRequired: true },
    { id: "codex-acp", label: "codex-acp", entry: findEntry(engines, "codex-acp"), defaultRequired: true },
    { id: "agy-acp", label: "agy", entry: findEntry(engines, "agy-acp"), defaultRequired: true },
    { id: "bun", label: "Bun", entry: env.bun, defaultRequired: false },
    { id: "node", label: "Node.js", entry: env.node, defaultRequired: true },
    { id: "webview2", label: "WebView2", entry: env.webview2, defaultRequired: false },
  ];

  return specs.map(({ id, label, entry, defaultRequired }) => ({
    id,
    label,
    available: Boolean(entry?.available),
    version: entry?.version ?? "",
    inPath: Boolean(entry?.inPath ?? (id === "webview2" ? entry?.available : false)),
    required: entry?.required ?? defaultRequired,
    error: entry?.error ?? (entry ? "" : "not_reported"),
    fix: entry?.fix ?? "",
    path: entry?.path ?? "",
  }));
}

export async function runAbpDoctor() {
  const cli = "abp doctor --json";
  const checkedAt = new Date().toISOString();
  const res = await execAbp(["doctor", "--json"], { timeoutMs: 15_000 });
  const doctor = tryParseJson<AbpDoctorPayload>(res.stdout);
  const ok = res.exitCode === 0 && doctor !== null;
  const error = ok
    ? ""
    : res.spawnError || (doctor === null ? "invalid_doctor_json" : `exit_${res.exitCode}`);
  const fix = ok
    ? ""
    : "Ensure abp is built and on User PATH (or set ABP_BIN), then run: abp doctor --json";
  return {
    cli,
    exitCode: res.exitCode,
    checkedAt,
    ok,
    doctor,
    summaryCards: buildSummaryCards(doctor),
    error,
    fix,
  };
}

export async function runAbpEngineList() {
  const cli = "abp engine list --json";
  const checkedAt = new Date().toISOString();
  const res = await execAbp(["engine", "list", "--json"], { timeoutMs: 15_000 });
  const result = tryParseJson<AbpDoctorPayload>(res.stdout);
  const ok = res.exitCode === 0 && result !== null;
  const error = ok
    ? ""
    : res.spawnError || (result === null ? "invalid_engine_list_json" : `exit_${res.exitCode}`);
  const fix = ok
    ? ""
    : "Ensure abp is built and on User PATH (or set ABP_BIN), then run: abp engine list --json";
  return {
    cli,
    exitCode: res.exitCode,
    checkedAt,
    ok,
    result,
    error,
    fix,
  };
}

function tcpProbe(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePromise(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function fetchShellStatus(shellUrl: string): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const url = shellUrl.replace(/\/+$/, "") + "/api/shell/status";
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) return null;
    return (await resp.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getAbpRuntimeStatus(workbenchInfo: { host: string; port: number; url: string }) {
  const ctx = resolveAbpContext();
  const cliEquivalents = {
    doctor: "abp doctor --json",
    engines: "abp engine list --json",
    daemon: "abp daemon",
    workbench: "node src/mcp/server.ts",
    probeMock: `abp run --engine mock --probe read --mode readonly --cwd ${tmpdir()} --timeout 30 --json`,
    probeAgyInit: `abp run --engine agy-acp --probe init --mode readonly --cwd ${tmpdir()} --timeout 30 --json`,
    statusTemplate: "abp status <TASK_ID> --json",
  };

  if (ctx.shellUrl) {
    const shell = await fetchShellStatus(ctx.shellUrl);
    if (shell) {
      return {
        mode: "desktop-shell",
        shellUrl: ctx.shellUrl,
        workbench: shell.workbench ?? {
          state: "running",
          mode: "external",
          port: workbenchInfo.port,
          url: workbenchInfo.url,
          pid: process.pid,
          cli: cliEquivalents.workbench,
        },
        abpDaemon: shell.abpDaemon ?? {
          state: "unknown",
          mode: "none",
          abpHome: ctx.abpHome ?? "",
          cli: cliEquivalents.daemon,
        },
        logs: shell.logs ?? {},
        cliEquivalents,
      };
    }
  }

  let daemonState: "running" | "stopped" | "missing" = "stopped";
  let daemonPort = 0;
  let daemonFix = "Set ABP_HOME to a fresh directory and run: abp daemon";
  if (ctx.abpHome) {
    const endpointPath = join(ctx.abpHome, "endpoint.json");
    if (existsSync(endpointPath)) {
      try {
        const parsed = JSON.parse(readFileSync(endpointPath, "utf8")) as { Port?: number; port?: number };
        const port = Number(parsed.Port ?? parsed.port ?? 0);
        if (Number.isInteger(port) && port > 0 && port < 65536) {
          const alive = await tcpProbe("127.0.0.1", port);
          if (alive) {
            daemonState = "running";
            daemonPort = port;
            daemonFix = "";
          }
        }
      } catch {
        daemonState = "stopped";
      }
    }
  } else {
    daemonState = "missing";
  }

  return {
    mode: "standalone",
    shellUrl: "",
    workbench: {
      state: "running",
      mode: "external",
      port: workbenchInfo.port,
      url: workbenchInfo.url,
      pid: process.pid,
      owned: false,
      cli: cliEquivalents.workbench,
      fix: "",
    },
    abpDaemon: {
      state: daemonState,
      mode: daemonState === "running" ? "reused" : "none",
      port: daemonPort,
      abpHome: ctx.abpHome ?? "",
      owned: false,
      cli: cliEquivalents.daemon,
      fix: daemonFix,
    },
    logs: {},
    cliEquivalents,
  };
}

export interface ReadonlyProbeInput {
  readonly engine?: unknown;
  readonly probe?: unknown;
  readonly timeout?: unknown;
}

export class AbpValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AbpValidationError";
  }
}

export async function runAbpReadonlyProbe(input: ReadonlyProbeInput) {
  const engineRaw = input.engine === undefined ? "mock" : String(input.engine).trim();
  if (!(engineRaw in VALID_ENGINE_PROBES)) {
    throw new AbpValidationError(
      `Unsupported engine "${engineRaw}". Expected one of: ${Object.keys(VALID_ENGINE_PROBES).join(", ")}`,
    );
  }
  const engine = engineRaw as AbpEngineId;
  const allowedProbes = VALID_ENGINE_PROBES[engine];
  const probeRaw = input.probe === undefined ? allowedProbes[0] : String(input.probe).trim();
  if (!allowedProbes.includes(probeRaw as AbpProbeKind)) {
    throw new AbpValidationError(
      `Unsupported probe "${probeRaw}" for engine "${engine}". Allowed: ${allowedProbes.join(", ")}`,
    );
  }
  const probe = probeRaw as AbpProbeKind;

  const rawTimeout = input.timeout === undefined ? 30 : Number(input.timeout);
  const timeout = Number.isFinite(rawTimeout)
    ? Math.max(5, Math.min(60, Math.round(rawTimeout)))
    : 30;

  const cwd = tmpdir();
  const args = [
    "run",
    "--engine",
    engine,
    "--probe",
    probe,
    "--mode",
    "readonly",
    "--cwd",
    cwd,
    "--timeout",
    String(timeout),
    "--json",
  ];
  const cli = ["abp", ...args].join(" ");
  const ctx = resolveAbpContext();
  const started = Date.now();
  const res = await execAbp(args, {
    timeoutMs: (timeout + 10) * 1000,
    abpHome: ctx.abpHome,
  });
  const durationMs = Date.now() - started;
  const parsed = tryParseJson<Record<string, unknown>>(res.stdout);
  const ok = res.exitCode === 0;
  const fix = ok
    ? ""
    : res.exitCode === 10
      ? "Ensure abp daemon is running with matching ABP_HOME (or launch via the desktop shell) and run: abp doctor --json"
      : `Inspect result and retry in CLI: ${cli}`;
  return {
    cli,
    engine,
    probe,
    timeout,
    exitCode: res.exitCode,
    durationMs,
    ok,
    result: parsed,
    stderr: res.stderr.trim() || res.spawnError || "",
    fix,
  };
}

export async function getAbpTaskStatus(taskId: string) {
  if (!TASK_ID_RE.test(taskId)) {
    throw new AbpValidationError("Invalid taskId format");
  }
  const args = ["status", taskId, "--json"];
  const cli = `abp status ${taskId} --json`;
  const ctx = resolveAbpContext();
  const res = await execAbp(args, { timeoutMs: 10_000, abpHome: ctx.abpHome });
  const parsed = tryParseJson<Record<string, unknown>>(res.stdout);
  return {
    cli,
    taskId,
    exitCode: res.exitCode,
    ok: res.exitCode === 0,
    result: parsed,
    stderr: res.stderr.trim() || res.spawnError || "",
  };
}
