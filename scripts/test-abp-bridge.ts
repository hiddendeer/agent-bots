import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  readDesktopRuntimeState,
  resolveAbpContext,
} from "../src/mcp/abp-bridge.ts";

function writeStateFile(data: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "abp-bridge-test-"));
  const filePath = join(dir, "runtime-state.json");
  writeFileSync(filePath, JSON.stringify(data), "utf8");
  return filePath;
}

test("BUG-DT-01: alive desktop runtime-state overrides stale env ABP_HOME and DESKTOP_SHELL_URL", () => {
  const staleHome = join(tmpdir(), "stale-abp-home");
  const freshHome = join(tmpdir(), "fresh-abp-home");
  const statePath = writeStateFile({
    shellPid: 12345,
    shellUrl: "http://127.0.0.1:54321",
    abpHome: freshHome,
  });

  const desktopState = readDesktopRuntimeState({
    statePath,
    isAlive: (pid) => pid === 12345,
  });
  assert.ok(desktopState);
  const ctx = resolveAbpContext({
    env: {
      ABP_HOME: staleHome,
      DESKTOP_SHELL_URL: "http://127.0.0.1:11111",
    },
    desktopState,
  });
  assert.equal(ctx.abpHome, freshHome);
  assert.equal(ctx.shellUrl, "http://127.0.0.1:54321");
});

test("dead shellPid or missing shellPid ignores runtime-state and falls back to env ABP_HOME", () => {
  const envHome = join(tmpdir(), "env-abp-home");
  const deadStatePath = writeStateFile({
    shellPid: 99999,
    shellUrl: "http://127.0.0.1:54321",
    abpHome: join(tmpdir(), "dead-home"),
  });
  const missingPidPath = writeStateFile({
    shellUrl: "http://127.0.0.1:54321",
    abpHome: join(tmpdir(), "missing-pid-home"),
  });

  assert.equal(
    readDesktopRuntimeState({ statePath: deadStatePath, isAlive: () => false }),
    null,
  );
  assert.equal(
    readDesktopRuntimeState({ statePath: missingPidPath, isAlive: () => true }),
    null,
  );

  const ctx = resolveAbpContext({
    env: {
      ABP_HOME: envHome,
      DESKTOP_SHELL_URL: "http://127.0.0.1:22222",
    },
    desktopState: null,
  });
  assert.equal(ctx.abpHome, envHome);
  assert.equal(ctx.shellUrl, "http://127.0.0.1:22222");
});

test("missing runtime-state file falls back to env ABP_HOME", () => {
  const missingPath = join(tmpdir(), "does-not-exist-abp-state", "runtime-state.json");
  const envHome = join(tmpdir(), "fallback-home");

  const desktopState = readDesktopRuntimeState({ statePath: missingPath });
  assert.equal(desktopState, null);

  const ctx = resolveAbpContext({
    env: { ABP_HOME: envHome },
    desktopState,
  });
  assert.equal(ctx.abpHome, envHome);
  assert.equal(ctx.shellUrl, undefined);
});

test("non-loopback shellUrl is rejected from both state file and env", () => {
  const freshHome = join(tmpdir(), "safe-abp-home");
  const statePath = writeStateFile({
    shellPid: 12345,
    shellUrl: "http://192.168.1.10:9999",
    abpHome: freshHome,
  });

  const desktopState = readDesktopRuntimeState({
    statePath,
    isAlive: (pid) => pid === 12345,
  });
  assert.ok(desktopState);
  assert.equal(desktopState.shellUrl, undefined);

  const ctx = resolveAbpContext({
    env: {
      ABP_HOME: join(tmpdir(), "stale-home"),
      DESKTOP_SHELL_URL: "http://192.168.1.20:8888",
    },
    desktopState,
  });
  assert.equal(ctx.abpHome, freshHome);
  assert.equal(ctx.shellUrl, undefined);
});
