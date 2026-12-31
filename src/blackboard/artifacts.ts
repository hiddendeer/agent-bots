import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * 将黑板阶段性产物落盘为 Markdown 文件，方便人工审阅、飞书发送路径引用与审计留档。
 */
export async function writeBlackboardArtifact(
  artifactDir: string,
  filename: string,
  content: string,
): Promise<string> {
  await mkdir(artifactDir, { recursive: true });
  const targetPath = join(artifactDir, filename);
  await writeFile(targetPath, content, "utf8");
  return targetPath;
}
