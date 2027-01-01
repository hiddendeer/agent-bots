import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_PRESETS } from "../src/blackboard/bot-store.ts";

// Standalone smoke test. Never install packages or call real models.
const root = mkdtempSync(join(tmpdir(), "Guse ACP "));
const windows = process.platform === "win32";
function install(name: string, dir = root) {
  const file = join(dir, name + (windows ? ".cmd" : ""));
  writeFileSync(file, windows ? "@echo 1.2.3\r\n" : "#!/bin/sh\necho 1.2.3\n", { mode: 0o755 });
  return file;
}
function backend(id: string) {
  return { ...ACP_PRESETS.find(p => p.id === id)!, type: "acp-stdio" as const, preset: id };
}

try {
  Object.assign(process.env, {
    PATH: root, USERPROFILE: root, HOME: root, APPDATA: root,
    LOCALAPPDATA: root, XDG_CACHE_HOME: root, LLM_API_KEY: "test",
  });
  const { detectEngines, resolveAcpLaunch } = await import("../src/engine/acp-engines.ts");
  const { loadConfig } = await import("../src/config/env.ts");
  const { callResilientLlm } = await import("../src/engine/llm-resilience.ts");
  delete process.env.LLM_API_KEY;
  assert.equal(loadConfig().llmApiKey, "");
  await assert.rejects(callResilientLlm({ instructions: "", input: "" }), /LLM_API_KEY/);
  process.env.LLM_API_KEY = "qa-placeholder-no-pi";
  assert.equal((await detectEngines()).find(e => e.id === "pi-sdk")?.available, false);
  install("npx");
  install("claude");
  const claude = backend("claude-acp");
  const cold = resolveAcpLaunch(claude);
  assert.equal(cold.timeout, 120_000);
  const cache = join(root, "Guse", "npm-cache");
  assert.equal(cold.env?.npm_config_cache, cache);
  assert.equal((await detectEngines()).find(e => e.id === claude.id)?.source, "cli");

  const folder = join(cache, "_npx", "test");
  const bin = join(folder, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(folder, "package.json"), JSON.stringify({
    dependencies: { "@agentclientprotocol/claude-agent-acp": "^0.100.0" },
  }));
  const cached = install("claude-agent-acp", bin);
  assert.equal(resolveAcpLaunch(claude).command, cached);
  const expected: Record<string, [string, string[]]> = {
    "codex-acp": ["codex-acp", []], "agy-acp": ["agy", ["acp"]],
    "claude-acp": ["claude-agent-acp", []], gemini: ["gemini", ["--acp"]],
    opencode: ["opencode", ["acp"]], "pi-acp": ["pi-acp", []],
  };
  for (const [id, [name, args]] of Object.entries(expected)) {
    const file = install(name);
    const launch = resolveAcpLaunch(backend(id));
    assert.equal(launch.command, file);
    assert.deepEqual(launch.args, args);
  }
  const all = await detectEngines();
  assert.equal(all.length, 7);
  for (const entry of all) {
    if (entry.id === "pi-sdk") continue;
    assert.ok(entry.available);
    assert.equal(resolveAcpLaunch({ type: "acp-stdio", preset: entry.id }).command, resolveAcpLaunch(backend(entry.id)).command);
    assert.equal(entry.source, "local");
    assert.ok("version" in entry && entry.version === "1.2.3", entry.id);
  }
  const shim = resolveAcpLaunch(backend("opencode")).command;
  writeFileSync(shim, windows
    ? `@"${process.execPath}" "scripts/mock-acp-agent.ts"\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "scripts/mock-acp-agent.ts"\n`);
  if (windows) process.env.PATH += ";" + join(process.env.SystemRoot!, "System32");
  const { probeAcpAgent } = await import("../src/engine/acp-runner.ts");
  const probe = await probeAcpAgent(backend("opencode"), process.cwd(), 5000);
  assert.ok(probe.ok, probe.error);
  const custom = resolveAcpLaunch({ ...claude, command: "manual", args: ["--test"] });
  assert.equal(custom.command, "manual");
  assert.deepEqual(custom.args, ["--test"]);
  console.log("PASS engine detection, local priority, cache, cold start and custom commands");
} finally {
  rmSync(root, { recursive: true, force: true });
}
