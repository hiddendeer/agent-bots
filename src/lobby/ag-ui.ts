/**
 * AG-UI (Agent-User Interaction Protocol) v1 事件定义与增量解析辅助：
 * 参考官方规范 https://docs.ag-ui.com / https://github.com/ag-ui-protocol/ag-ui
 *
 * 标准事件序列：
 * RUN_STARTED -> STEP_STARTED -> TEXT_MESSAGE_START -> TEXT_MESSAGE_CONTENT* -> TEXT_MESSAGE_END -> STEP_FINISHED -> CUSTOM* -> RUN_FINISHED | RUN_ERROR
 */

export type AgUiEvent =
  | { type: "RUN_STARTED"; threadId: string; runId: string; timestamp: number }
  | { type: "RUN_FINISHED"; threadId: string; runId: string; timestamp: number }
  | { type: "RUN_ERROR"; message: string; timestamp: number }
  | { type: "STEP_STARTED"; stepName: string; timestamp: number }
  | { type: "STEP_FINISHED"; stepName: string; timestamp: number }
  | { type: "STATE_SNAPSHOT"; snapshot: Record<string, unknown>; timestamp: number }
  | {
      type: "TEXT_MESSAGE_START";
      messageId: string;
      role: "assistant";
      timestamp: number;
      metadata?: Record<string, unknown>;
    }
  | { type: "TEXT_MESSAGE_CONTENT"; messageId: string; delta: string; timestamp: number }
  | { type: "TEXT_MESSAGE_END"; messageId: string; timestamp: number }
  | { type: "CUSTOM"; name: string; value: Record<string, unknown>; timestamp: number };

/**
 * 从模型流式输出的 JSON 对象中实时提取 `"text": "..."` 字段的已解码增量文本：
 * - 绝不把 JSON 花括号/键名泄漏到用户聊天气泡里；
 * - 正确处理 `\"`、`\\`、`\n`、`\t`、`\uXXXX` 等转义序列；
 * - 字段结束后自动停止，后续字段（handoffToBotId / proposedTags 等）静默收集完成。
 */
export class JsonTextFieldStreamer {
  private rawBuffer = "";
  private phase: "seeking" | "streaming" | "done" = "seeking";
  private cursor = 0;

  push(chunk: string): string {
    this.rawBuffer += chunk;
    if (this.phase === "done") return "";

    if (this.phase === "seeking") {
      const match = this.rawBuffer.match(/"text"\s*:\s*"/);
      if (!match || match.index === undefined) {
        return "";
      }
      this.cursor = match.index + match[0].length;
      this.phase = "streaming";
    }

    let emitted = "";
    while (this.cursor < this.rawBuffer.length) {
      const ch = this.rawBuffer[this.cursor];
      if (ch === '"') {
        this.phase = "done";
        this.cursor += 1;
        break;
      }
      if (ch === "\\") {
        if (this.cursor + 1 >= this.rawBuffer.length) {
          break; // 等待下一个 chunk 补全转义符
        }
        const next = this.rawBuffer[this.cursor + 1];
        if (next === "n") emitted += "\n";
        else if (next === "r") emitted += "\r";
        else if (next === "t") emitted += "\t";
        else if (next === '"' || next === "\\" || next === "/") emitted += next;
        else if (next === "u") {
          if (this.cursor + 6 > this.rawBuffer.length) {
            break; // 等待完整 \uXXXX
          }
          const hex = this.rawBuffer.slice(this.cursor + 2, this.cursor + 6);
          const code = Number.parseInt(hex, 16);
          if (!Number.isNaN(code)) {
            emitted += String.fromCharCode(code);
          }
          this.cursor += 6;
          continue;
        } else {
          emitted += next;
        }
        this.cursor += 2;
        continue;
      }
      emitted += ch;
      this.cursor += 1;
    }

    return emitted;
  }

  get fullRaw(): string {
    return this.rawBuffer;
  }
}
