import { type PiProgressEvent, type PiRunRequest, type PiRunResult, runPiTask } from "./pi-runner.ts";

/**
 * 一次性独立 Worker 进程入口（对应未来 Docker 容器的 ENTRYPOINT）：
 * - 从 stdin 读取完整的 JSON 请求
 * - 通过 stdout 输出纯净的单行 JSONL 协议帧（event / result / error）
 * - 任务结束立即退出，进程与临时会话状态随之销毁
 */
type WorkerWireMessage =
  | { readonly kind: "event"; readonly event: PiProgressEvent }
  | { readonly kind: "result"; readonly result: PiRunResult }
  | { readonly kind: "error"; readonly message: string };

function writeFrame(msg: WorkerWireMessage): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const raw = await readStdin();
  if (!raw.trim()) {
    throw new Error("Empty request payload on worker stdin.");
  }

  const payload = JSON.parse(raw) as Omit<PiRunRequest, "onEvent">;
  const result = await runPiTask({
    ...payload,
    onEvent: (event) => {
      writeFrame({ kind: "event", event });
    },
  });

  writeFrame({
    kind: "result",
    result: {
      ...result,
      workerPid: process.pid,
    },
  });
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  writeFrame({ kind: "error", message });
  process.exit(1);
});
