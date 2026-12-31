import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessByStdio } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const desktopDir = join(repoRoot, "desktop");
const abpdBin = join(desktopDir, process.platform === "win32" ? "abpd.exe" : "abpd");
const evidenceOutDir =
  process.env.QA_S1_OUT_DIR || join(tmpdir(), "agent-bots-s1-evidence");

interface DaemonHandle {
  child: ChildProcessByStdio<null, Readable, Readable>;
  url: string;
  port: number;
  pid: number;
  stateDir: string;
  token: string;
  stop: () => Promise<void>;
  logs: () => string;
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("failed to allocate ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolvePort(port));
    });
  });
}

function readAuthToken(stateDir: string): string {
  const raw = readFileSync(join(stateDir, "auth.json"), "utf8");
  const parsed = JSON.parse(raw) as { token?: string };
  assert.ok(parsed.token && parsed.token.length >= 32, "auth.json must contain token");
  return parsed.token;
}

function isPidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForExit(child: ChildProcessByStdio<null, Readable, Readable>, timeoutMs = 6000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await Promise.race([
    new Promise<void>((resolveExit) => child.once("exit", () => resolveExit())),
    delay(timeoutMs),
  ]);
}

async function startAbpd(opts: {
  backend: "go-only" | "go-hybrid";
  authMode: "strict" | "compat";
  stateDir: string;
  host?: string;
  port?: number;
  idleTimeout?: string;
  env?: Record<string, string>;
}): Promise<DaemonHandle> {
  const port = opts.port ?? (await getFreePort());
  const args = [
    "serve",
    "--host",
    opts.host ?? "127.0.0.1",
    "--port",
    String(port),
    "--backend",
    opts.backend,
    "--auth-mode",
    opts.authMode,
    "--project-root",
    repoRoot,
    "--state-dir",
    opts.stateDir,
  ];
  if (opts.idleTimeout) {
    args.push("--node-idle-timeout", opts.idleTimeout);
  }
  const child = spawn(abpdBin, args, {
    cwd: repoRoot,
    env: { ...process.env, ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buf = "";
  let allOut = "";
  child.stderr.on("data", (chunk: Buffer) => {
    allOut += chunk.toString("utf8");
  });

  const readyInfo = await new Promise<{ url: string; pid: number }>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      child.kill();
      rejectReady(new Error(`abpd serve startup timeout. logs:\n${allOut}`));
    }, 20_000);

    const tryParse = () => {
      const startIdx = buf.indexOf("{");
      if (startIdx < 0) return false;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = startIdx; i < buf.length; i++) {
        const ch = buf[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            const snippet = buf.slice(startIdx, i + 1);
            try {
              const obj = JSON.parse(snippet) as { ready?: boolean; url?: string; pid?: number };
              if (obj.ready && obj.url) {
                clearTimeout(timer);
                resolveReady({ url: obj.url, pid: obj.pid ?? child.pid ?? 0 });
                return true;
              }
            } catch {
              // ignore incomplete/non-matching JSON
            }
          }
        }
      }
      return false;
    };

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      buf += text;
      allOut += text;
      tryParse();
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectReady(new Error(`abpd exited early with code=${code}. logs:\n${allOut}`));
    });
  });

  const token = readAuthToken(opts.stateDir);
  return {
    child,
    url: readyInfo.url,
    port,
    pid: readyInfo.pid,
    stateDir: opts.stateDir,
    token,
    logs: () => allOut,
    stop: async () => {
      try {
        child.kill();
      } catch {
        // already exited
      }
      await waitForExit(child, 5000);
    },
  };
}

function runAbpdCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(abpdBin, args, {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function makeTempStateDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function walkFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
      walkFiles(full, exts, out);
    } else if (entry.isFile()) {
      const dot = entry.name.lastIndexOf(".");
      if (dot >= 0 && exts.has(entry.name.slice(dot).toLowerCase())) {
        out.push(full);
      }
    }
  }
  return out;
}

test("TC-S1-01: strict auth, bearer/api-key, ticket bootstrap cookie, replay/origin/redirect guards", async () => {
  const stateDir = makeTempStateDir("qa-s1-01-");
  const daemon = await startAbpd({ backend: "go-only", authMode: "strict", stateDir });
  try {
    // auth status CLI never leaks raw token
    const cliStatus = runAbpdCli(["auth", "status", "--state-dir", stateDir, "--json"]);
    assert.equal(cliStatus.status, 0, `auth status failed: ${cliStatus.stdout} ${cliStatus.stderr}`);
    assert.equal(
      cliStatus.stdout.includes(daemon.token),
      false,
      "abpd auth status must never expose raw token",
    );
    const parsedStatus = JSON.parse(cliStatus.stdout) as {
      auth?: { mode?: string; loopbackOnly?: boolean; tokenFingerprint?: string };
    };
    assert.equal(parsedStatus.auth?.mode, "strict");
    assert.equal(parsedStatus.auth?.loopbackOnly, true);
    assert.ok(parsedStatus.auth?.tokenFingerprint);

    // Unauthenticated protected routes -> 401 AUTH_REQUIRED
    for (const path of ["/api/overview", "/api/abp/doctor", "/api/events", "/mcp"]) {
      const res = await fetch(daemon.url + path, {
        method: path === "/mcp" ? "POST" : "GET",
      });
      assert.equal(res.status, 401, `${path} without auth must return 401, got ${res.status}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, "AUTH_REQUIRED");
      assert.equal(JSON.stringify(body).includes(daemon.token), false);
    }

    // Wrong bearer -> 401
    const wrongRes = await fetch(daemon.url + "/api/overview", {
      headers: { Authorization: "Bearer invalid-token-value" },
    });
    assert.equal(wrongRes.status, 401);

    // Valid Bearer & X-API-Key -> 200
    const bearerRes = await fetch(daemon.url + "/api/overview", {
      headers: { Authorization: `Bearer ${daemon.token}` },
    });
    assert.equal(bearerRes.status, 200);
    const apiKeyRes = await fetch(daemon.url + "/api/overview", {
      headers: { "X-API-Key": daemon.token },
    });
    assert.equal(apiKeyRes.status, 200);

    // Cross-site Origin & Sec-Fetch-Site -> 403 AUTH_ORIGIN_FORBIDDEN even with valid Bearer
    const originRes = await fetch(daemon.url + "/api/overview", {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        Origin: "https://evil.example",
      },
    });
    assert.equal(originRes.status, 403);
    const originBody = (await originRes.json()) as { code?: string };
    assert.equal(originBody.code, "AUTH_ORIGIN_FORBIDDEN");

    const fetchSiteRes = await fetch(daemon.url + "/api/overview", {
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    assert.equal(fetchSiteRes.status, 403);

    // Ticket issuance sanitizes backslash open-redirect (BUG-S1-05)
    const ticketEvilRes = await fetch(daemon.url + "/api/auth/ticket", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${daemon.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ redirectTo: "/\\evil.com" }),
    });
    assert.equal(ticketEvilRes.status, 200);
    const ticketEvil = (await ticketEvilRes.json()) as { ticket: string; redirectTo: string };
    assert.equal(ticketEvil.redirectTo, "/", "backslash redirectTo must sanitize to /");

    // Ticket exchange -> 302 with HttpOnly SameSite=Strict cookie + security headers
    const bootRes = await fetch(
      `${daemon.url}/api/auth/bootstrap?ticket=${encodeURIComponent(ticketEvil.ticket)}`,
      { redirect: "manual" },
    );
    assert.equal(bootRes.status, 302);
    assert.equal(bootRes.headers.get("location"), "/");
    assert.equal(bootRes.headers.get("referrer-policy"), "no-referrer");
    assert.ok(bootRes.headers.get("cache-control")?.includes("no-store"));
    const setCookie = bootRes.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /abp_session=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookiePair = setCookie.split(";")[0];

    // Cookie grants access to overview and SSE
    const cookieOverview = await fetch(daemon.url + "/api/overview", {
      headers: { Cookie: cookiePair },
    });
    assert.equal(cookieOverview.status, 200);

    const sseCtrl = new AbortController();
    const cookieSse = await fetch(daemon.url + "/api/events", {
      headers: { Cookie: cookiePair, Accept: "text/event-stream" },
      signal: sseCtrl.signal,
    });
    assert.equal(cookieSse.status, 200);
    assert.match(cookieSse.headers.get("content-type") ?? "", /text\/event-stream/);
    sseCtrl.abort();

    // Replay consumed ticket -> 401 AUTH_TICKET_INVALID
    const replayRes = await fetch(
      `${daemon.url}/api/auth/bootstrap?ticket=${encodeURIComponent(ticketEvil.ticket)}`,
      { redirect: "manual" },
    );
    assert.equal(replayRes.status, 401);
    const replayBody = (await replayRes.json()) as { code?: string };
    assert.equal(replayBody.code, "AUTH_TICKET_INVALID");

    // Unauthenticated POST /api/auth/ticket -> 401
    const unauthTicketRes = await fetch(daemon.url + "/api/auth/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirectTo: "/" }),
    });
    assert.equal(unauthTicketRes.status, 401);
  } finally {
    await daemon.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("TC-S1-02: compat rollback forbids non-loopback and blocks cross-site origin", async () => {
  const stateDir = makeTempStateDir("qa-s1-02-");
  try {
    // Non-loopback compat MUST refuse to start (exit 10, AUTH_COMPAT_NON_LOOPBACK)
    const refused = runAbpdCli([
      "serve",
      "--auth-mode",
      "compat",
      "--host",
      "0.0.0.0",
      "--port",
      "0",
      "--state-dir",
      stateDir,
    ]);
    assert.equal(refused.status, 10, `expected exit 10, got ${refused.status}: ${refused.stdout}`);
    assert.match(refused.stdout + refused.stderr, /AUTH_COMPAT_NON_LOOPBACK/);

    // Loopback compat allows unauthenticated local access, STILL rejects cross-site Origin
    const daemon = await startAbpd({ backend: "go-only", authMode: "compat", stateDir });
    try {
      const localRes = await fetch(daemon.url + "/api/overview");
      assert.equal(localRes.status, 200);

      const crossRes = await fetch(daemon.url + "/api/overview", {
        headers: { Origin: "http://192.168.1.99:8787" },
      });
      assert.equal(crossRes.status, 403);
    } finally {
      await daemon.stop();
    }
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("TC-S1-03: go-only mode returns 503 NODE_BACKEND_DISABLED, doctor matches CLI, real readonly probes pass", async () => {
  const stateDir = makeTempStateDir("qa-s1-03-");
  const daemon = await startAbpd({ backend: "go-only", authMode: "strict", stateDir });
  try {
    const authHeader = { Authorization: `Bearer ${daemon.token}` };

    // Unmigrated write & MCP routes -> 503 NODE_BACKEND_DISABLED
    for (const [path, payload] of [
      ["/api/tasks", { requirement: "go-only degrade test" }],
      ["/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" }],
    ] as const) {
      const res = await fetch(daemon.url + path, {
        method: "POST",
        headers: { ...authHeader, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 503, `${path} in go-only must return 503`);
      const body = (await res.json()) as {
        code?: string;
        backendMode?: string;
        recoverable?: boolean;
        cli?: string;
      };
      assert.equal(body.code, "NODE_BACKEND_DISABLED");
      assert.equal(body.backendMode, "go-only");
      assert.equal(body.recoverable, true);
      assert.ok(body.cli && body.cli.includes("go-hybrid"));
    }

    // Doctor matches `abp doctor --json` summary cards
    const docApiRes = await fetch(daemon.url + "/api/abp/doctor", { headers: authHeader });
    assert.equal(docApiRes.status, 200);
    const docApi = (await docApiRes.json()) as {
      ok: boolean;
      exitCode: number;
      summaryCards: Array<{ id: string; available: boolean; version: string }>;
    };
    const docCliRaw = spawnSync("abp", ["doctor", "--json"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(docApi.exitCode, docCliRaw.status ?? 0);
    assert.equal(docApi.summaryCards.length, 6);

    // Real readonly probes: mock/read and agy-acp/init
    for (const probeReq of [
      { engine: "mock", probe: "read", timeout: 20 },
      { engine: "agy-acp", probe: "init", timeout: 30 },
    ]) {
      const probeRes = await fetch(daemon.url + "/api/abp/probe", {
        method: "POST",
        headers: { ...authHeader, "Content-Type": "application/json" },
        body: JSON.stringify(probeReq),
      });
      assert.equal(probeRes.status, 200);
      const body = (await probeRes.json()) as {
        ok: boolean;
        exitCode: number;
        result?: { taskId?: string; state?: string };
      };
      assert.equal(body.ok, true, `probe ${probeReq.engine}/${probeReq.probe} failed: ${JSON.stringify(body)}`);
      assert.equal(body.exitCode, 0);
      assert.ok(body.result?.taskId, "probe must produce taskId");
    }

    // SSE first frame carries snapshot (backendMode=go-only) and runtime_mode
    const sseCtrl = new AbortController();
    const sseRes = await fetch(daemon.url + "/api/events", {
      headers: { ...authHeader, Accept: "text/event-stream" },
      signal: sseCtrl.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.pipeThrough(new TextDecoderStream()).getReader();
    let sseText = "";
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !sseText.includes("event: runtime_mode")) {
      const { value, done } = await reader.read();
      if (done) break;
      sseText += value;
    }
    sseCtrl.abort();
    assert.match(sseText, /event: snapshot/);
    assert.match(sseText, /"backendMode":"go-only"/);
    assert.match(sseText, /event: runtime_mode/);
  } finally {
    await daemon.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("TC-S1-04 & TC-S1-05: concurrent atomic writes, crash recovery, and P3 task get flag ordering", async () => {
  const stateDir = makeTempStateDir("qa-s1-0405-");
  const tasksDir = join(stateDir, "tasks");
  mkdirSync(tasksDir, { recursive: true });
  const now = new Date().toISOString();

  // Seed DONE + 3 orphaned non-terminal records + 1 corrupted file
  const seeds = [
    { taskId: "seed-done", state: "DONE", exitCode: 0 },
    { taskId: "seed-running", state: "RUNNING", exitCode: -1 },
    { taskId: "seed-queued", state: "QUEUED", exitCode: -1 },
    { taskId: "seed-waiting", state: "WAITING_APPROVAL", exitCode: -1 },
  ];
  for (const s of seeds) {
    writeFileSync(
      join(tasksDir, `${s.taskId}.json`),
      JSON.stringify({
        taskId: s.taskId,
        engine: "mock",
        probe: "read",
        mode: "readonly",
        state: s.state,
        exitCode: s.exitCode,
        createdAt: now,
        updatedAt: now,
      }),
      "utf8",
    );
  }
  writeFileSync(join(tasksDir, "corrupt.json"), "{not-valid-json", "utf8");

  let daemon = await startAbpd({ backend: "go-only", authMode: "strict", stateDir });
  try {
    // Check seeded non-terminal converged on startup
    const recoveredAfterBoot = runAbpdCli(["task", "get", "seed-running", "--state-dir", stateDir, "--json"]);
    assert.equal(recoveredAfterBoot.status, 0, "P3: task get <id> --state-dir <dir> --json must work");
    const bootRec = JSON.parse(recoveredAfterBoot.stdout) as {
      task: { state: string; recovered: boolean; exitCode: number };
      events: Array<{ type: string }>;
    };
    assert.equal(bootRec.task.state, "ABORTED");
    assert.equal(bootRec.task.recovered, true);
    assert.equal(bootRec.task.exitCode, 50);
    assert.ok(bootRec.events.some((e) => e.type === "task.recovered"));

    // TC-S1-05: 5-way concurrent burst respects abp daemon's 2-slot cap (slots := make(chan struct{}, 2)),
    // producing zero crashes, zero corrupted JSON, and clean busy backpressure for excess calls.
    const probes = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(daemon.url + "/api/abp/probe", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${daemon.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ engine: "mock", probe: "read", timeout: 20 }),
        }).then(async (r) => ({
          status: r.status,
          body: (await r.json()) as {
            ok: boolean;
            exitCode: number;
            stderr?: string;
            result?: { taskId?: string; error?: string };
          },
        })),
      ),
    );
    const probeTaskIds: string[] = [];
    let busyCount = 0;
    for (const p of probes) {
      assert.equal(p.status, 200);
      if (p.body.ok) {
        assert.equal(p.body.exitCode, 0);
        assert.ok(p.body.result?.taskId);
        probeTaskIds.push(p.body.result.taskId);
      } else {
        assert.equal(p.body.exitCode, 10, `unexpected probe failure: ${JSON.stringify(p.body)}`);
        assert.match(
          `${p.body.stderr ?? ""} ${p.body.result?.error ?? ""}`,
          /busy/i,
          `non-ok concurrent probe must be clean busy backpressure: ${JSON.stringify(p.body)}`,
        );
        busyCount++;
      }
    }
    assert.ok(probeTaskIds.length >= 2, `at least 2 concurrent slots must succeed, got ${probeTaskIds.length}`);
    assert.equal(probeTaskIds.length + busyCount, 5);

    // Additional 2-way concurrent batch confirms repeated atomic writes and rename stability.
    const batch2 = await Promise.all(
      Array.from({ length: 2 }, () =>
        fetch(daemon.url + "/api/abp/probe", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${daemon.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ engine: "mock", probe: "read", timeout: 20 }),
        }).then(async (r) => ({
          status: r.status,
          body: (await r.json()) as { ok: boolean; result?: { taskId?: string } },
        })),
      ),
    );
    for (const p of batch2) {
      assert.equal(p.status, 200);
      assert.equal(p.body.ok, true);
      assert.ok(p.body.result?.taskId);
      probeTaskIds.push(p.body.result.taskId);
    }
    assert.equal(new Set(probeTaskIds).size, probeTaskIds.length, "concurrent probes must produce distinct taskIds");

    // Re-plant a live-like WAITING_APPROVAL task, hard-kill daemon, then restart and verify recovery
    writeFileSync(
      join(tasksDir, "crash-waiting.json"),
      JSON.stringify({
        taskId: "crash-waiting",
        engine: "mock",
        probe: "read",
        mode: "readonly",
        state: "WAITING_APPROVAL",
        exitCode: -1,
        createdAt: now,
        updatedAt: now,
      }),
      "utf8",
    );
    daemon.child.kill();
    await waitForExit(daemon.child, 5000);

    // Restart on same stateDir
    daemon = await startAbpd({ backend: "go-only", authMode: "strict", stateDir });

    // Every single persisted file (except intentional corrupt.json) must be valid JSON
    for (const name of readdirSync(tasksDir)) {
      if (name === "corrupt.json" || !name.endsWith(".json")) continue;
      assert.doesNotThrow(
        () => JSON.parse(readFileSync(join(tasksDir, name), "utf8")),
        `file ${name} must be valid JSON`,
      );
    }

    // Done + 5 concurrent probe tasks remain intact
    const doneGet = runAbpdCli(["task", "get", "seed-done", "--state-dir", stateDir, "--json"]);
    assert.equal(doneGet.status, 0);
    assert.equal((JSON.parse(doneGet.stdout) as { task: { state: string } }).task.state, "DONE");

    for (const id of probeTaskIds) {
      const r = runAbpdCli(["task", "get", id, "--state-dir", stateDir, "--json"]);
      assert.equal(r.status, 0, `probe task ${id} missing after restart`);
      const parsed = JSON.parse(r.stdout) as { task: { state: string }; events: unknown[] };
      assert.equal(parsed.task.state, "DONE");
      assert.ok(parsed.events.length > 0, `probe task ${id} must retain JSONL events`);
    }

    // All non-terminal tasks converged to ABORTED
    for (const id of ["seed-running", "seed-queued", "seed-waiting", "crash-waiting"]) {
      const r = runAbpdCli(["task", "get", id, "--state-dir", stateDir, "--json"]);
      assert.equal(r.status, 0);
      const parsed = JSON.parse(r.stdout) as {
        task: { state: string; recovered: boolean; exitCode: number };
        events: Array<{ type: string }>;
      };
      assert.equal(parsed.task.state, "ABORTED", `${id} must converge to ABORTED`);
      assert.equal(parsed.task.recovered, true);
      assert.equal(parsed.task.exitCode, 50);
      assert.ok(parsed.events.some((e) => e.type === "task.recovered"));
    }
  } finally {
    await daemon.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("TC-S1-06: go-hybrid singleflight lazy start, BUG-S1-01 SSE handover, and idle reap", async () => {
  const stateDir = makeTempStateDir("qa-s1-06-");
  const daemon = await startAbpd({
    backend: "go-hybrid",
    authMode: "strict",
    stateDir,
    idleTimeout: "4s",
  });
  let spawnedNodePid = 0;
  try {
    const authHeader = { Authorization: `Bearer ${daemon.token}` };

    // Idle startup keeps nodeUpstream idle & starts=0
    const h0 = (await (await fetch(daemon.url + "/health")).json()) as {
      nodeUpstream: { state: string; starts: number; pid: number };
    };
    assert.equal(h0.nodeUpstream.state, "idle");
    assert.equal(h0.nodeUpstream.starts, 0);
    assert.equal(h0.nodeUpstream.pid, 0);

    // Open read-only SSE stream BEFORE waking Node
    const sseCtrl = new AbortController();
    const sseRes = await fetch(daemon.url + "/api/events", {
      headers: { ...authHeader, Accept: "text/event-stream" },
      signal: sseCtrl.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.pipeThrough(new TextDecoderStream()).getReader();
    let sseBuf = "";
    const readUntil = async (marker: string, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !sseBuf.includes(marker)) {
        const res = await Promise.race([
          reader.read(),
          delay(Math.max(100, deadline - Date.now())).then(() => ({ value: "", done: true })),
        ]);
        sseBuf += res.value ?? "";
        if (res.done) break;
      }
    };
    await readUntil('"nodeRunning":false', 5000);
    assert.match(sseBuf, /"nodeRunning":false/);

    // Fire 3 concurrent readonly Node-proxied calls -> singleflight MUST start Node once
    const searchCalls = await Promise.all(
      Array.from({ length: 3 }, (_, i) =>
        fetch(daemon.url + "/api/memories/search", {
          method: "POST",
          headers: { ...authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ query: `qa-s1-${i}`, limit: 3 }),
        }).then((r) => r.status),
      ),
    );
    assert.deepEqual(searchCalls, [200, 200, 200]);

    const h1 = (await (await fetch(daemon.url + "/health")).json()) as {
      nodeUpstream: { state: string; starts: number; pid: number };
    };
    assert.equal(h1.nodeUpstream.state, "running");
    assert.equal(h1.nodeUpstream.starts, 1, "singleflight must start exactly 1 Node upstream");
    assert.ok(h1.nodeUpstream.pid > 0);
    spawnedNodePid = h1.nodeUpstream.pid;

    // BUG-S1-01: original readonly SSE stream MUST receive retry: 300 + reconnect:true and close
    await readUntil('"reconnect":true', 5000);
    assert.match(sseBuf, /retry:\s*300/);
    assert.match(sseBuf, /"nodeRunning":true/);
    assert.match(sseBuf, /"reconnect":true/);
    sseCtrl.abort();

    // Wait past idle timeout (4s + reaper tick margin) and confirm clean reap with zero orphan node
    const reapDeadline = Date.now() + 12_000;
    let reaped = false;
    while (Date.now() < reapDeadline) {
      await delay(500);
      const h = (await (await fetch(daemon.url + "/health")).json()) as {
        nodeUpstream: { state: string; idleReaps: number; pid: number };
      };
      if (h.nodeUpstream.state === "idle" && h.nodeUpstream.idleReaps >= 1 && h.nodeUpstream.pid === 0) {
        reaped = true;
        break;
      }
    }
    assert.equal(reaped, true, "lazy Node upstream must be reaped after idle timeout");
    await delay(300);
    assert.equal(isPidAlive(spawnedNodePid), false, `reaped Node pid ${spawnedNodePid} must not remain alive`);
  } finally {
    await daemon.stop();
    if (spawnedNodePid > 0 && isPidAlive(spawnedNodePid)) {
      try {
        process.kill(spawnedNodePid);
      } catch {
        // ignore
      }
    }
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("TC-S1-08: darwin cross-compilation and secret/path/brand sanitize scan", () => {
  const darwinDir = join(evidenceOutDir, "darwin-build");
  mkdirSync(darwinDir, { recursive: true });

  const targets = [
    { goarch: "arm64", pkg: "./cmd/abpd", out: join(darwinDir, "abpd-darwin-arm64") },
    { goarch: "amd64", pkg: "./cmd/abpd", out: join(darwinDir, "abpd-darwin-amd64") },
    { goarch: "arm64", pkg: ".", out: join(darwinDir, "desktop-darwin-arm64") },
  ];
  for (const t of targets) {
    const res = spawnSync("go", ["build", "-o", t.out, t.pkg], {
      cwd: desktopDir,
      env: { ...process.env, GOOS: "darwin", GOARCH: t.goarch, CGO_ENABLED: "0" },
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(res.status, 0, `darwin/${t.goarch} ${t.pkg} failed: ${res.stderr}`);
    assert.ok(statSync(t.out).size > 1_000_000, `${t.out} unexpectedly small`);
  }

  // Sanitize scan across modified/added code paths
  const scanRoots = [
    join(desktopDir, "internal", "auth"),
    join(desktopDir, "internal", "taskstore"),
    join(desktopDir, "internal", "controlplane"),
    join(desktopDir, "internal", "shellserver"),
    join(desktopDir, "cmd", "abpd"),
    join(repoRoot, "web", "ui"),
  ];
  const scanFiles = [join(desktopDir, "main.go"), join(repoRoot, "src", "mcp", "server.ts")];
  const exts = new Set([".go", ".ts", ".tsx", ".css", ".html"]);
  for (const root of scanRoots) {
    walkFiles(root, exts, scanFiles);
  }
  const patterns: Array<[string, RegExp]> = [
    ["local-user-path", /[A-Za-z]:\\Users\\|\/Users\/[A-Za-z0-9._-]+\//],
    ["local-file-uri", /file:\/\/\/[A-Za-z]:/i],
    ["hardcoded-api-key", /\bsk-[A-Za-z0-9]{20,}\b/],
    ["muse-brand-leak", /\bMuse\b|muse\.ai|muse-logo/i],
  ];
  const hits: string[] = [];
  for (const file of scanFiles) {
    const content = readFileSync(file, "utf8");
    for (const [label, re] of patterns) {
      if (re.test(content)) {
        hits.push(`${label}: ${file}`);
      }
    }
  }
  assert.deepEqual(hits, [], `sanitize scan found hits:\n${hits.join("\n")}`);
});
