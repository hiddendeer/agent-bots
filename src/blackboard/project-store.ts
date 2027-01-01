import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { loadConfig } from "../config/env.ts";
import { ACP_PRESETS, listBots, type BotBackendConfig } from "./bot-store.ts";

export interface ProjectMember {
  botId: string;
  roleInProject?: string;
  reserve?: boolean;
  permission: "read-only" | "read-write";
  acpOverride?: BotBackendConfig;
}
export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  isEmpty?: boolean;
  directoryUnavailable?: boolean;
  git: { isGitRepo: boolean; repoRoot?: string; branch?: string; remoteUrl?: string };
  ownerName?: string;
  leadBotId?: string;
  members: ProjectMember[];
  defaultMode?: string;
  createdAt: string;
  updatedAt: string;
}

const file = () => join(loadConfig().projectRoot, ".runtime", "projects.json");

// Reads support both schemas. Keep stored records separate so editing another
// project never persists inferred permissions, paths or inspection results.
type StoredProject = ProjectRecord & { cwd?: string; owner?: string; lead?: string; branch?: string; repo?: string };

function readStored(): StoredProject[] {
  const path = file();
  if (!existsSync(path)) return [];
  const records = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(records)) throw new Error("项目存储格式异常，请检查 projects.json");
  return records;
}

function localPath(path: string) {
  return !!path && isAbsolute(path) && !path.includes("\0") &&
    (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path));
}

function normalize(p: StoredProject): ProjectRecord {
  const rootPath = p.rootPath?.trim() ? p.rootPath : p.cwd || "";
  return {
    ...p, rootPath, name: p.name || basename(rootPath) || "未命名项目",
    git: p.git ?? { isGitRepo: !!(p.branch || p.repo), branch: p.branch },
    ownerName: p.ownerName ?? p.owner,
    leadBotId: p.leadBotId ?? p.lead,
    members: (p.members ?? []).map((m: ProjectMember & { duty?: string }) => ({
      ...m, roleInProject: m.roleInProject ?? m.duty,
      permission: m.permission === "read-write" ? "read-write" : "read-only",
    })),
  };
}

export function listProjects(inspectDirectories = false): ProjectRecord[] {
  const records = readStored().map(normalize);
  if (inspectDirectories) {
    for (const project of records) {
      try {
        const root = checkDirectory(project.rootPath);
        if (comparisonKey(root) !== comparisonKey(resolve(project.rootPath))) throw new Error("项目目录已变化");
        project.isEmpty = !readdirSync(root).some(name => name !== ".git");
      } catch {
        project.isEmpty = true;
        project.directoryUnavailable = true;
      }
    }
  }
  return records;
}

// Commit synchronously after any asynchronous probe, so concurrent requests cannot lose updates.
function save(records: ProjectRecord[]) {
  const path = file();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(records, null, 2), { flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function comparisonKey(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

export function pathKey(path: string): string {
  let key = resolve(path);
  try { key = realpathSync.native(key); } catch { /* offline historical workspace */ }
  return comparisonKey(key);
}

export function projectForPath(path: string, records = listProjects()) {
  if (!localPath(path)) return;
  const key = pathKey(path);
  return records.find(p => localPath(p.rootPath) && pathKey(p.rootPath) === key);
}

export function requireProject(id: string) {
  const project = listProjects().find(p => p.id === id);
  if (!project) throw new Error("项目不存在或已解除关联，请重新选择项目");
  if (comparisonKey(checkDirectory(project.rootPath)) !== comparisonKey(resolve(project.rootPath))) throw new Error("项目目录已变化");
  return project;
}

function checkDirectory(input: string): string {
  if (!localPath(input)) {
    throw new Error("请输入本机绝对目录路径");
  }
  try {
    const root = realpathSync.native(resolve(input));
    if (statSync(root).isDirectory()) {
      accessSync(root, constants.R_OK | constants.X_OK);
      return root;
    }
  } catch { /* present one actionable error */ }
  throw new Error("目录不存在或没有访问权限");
}

const exec = promisify(execFile);
async function probe(root: string): Promise<ProjectRecord["git"]> {
  const git = (...args: string[]) => exec("git", ["-C", root, ...args], {
    windowsHide: true, timeout: 3500, maxBuffer: 65536,
  }).then(r => r.stdout.trim() || undefined).catch(() => undefined);
  const top = await git("rev-parse", "--show-toplevel");
  if (!top) return { isGitRepo: false };
  const [branch, remote] = await Promise.all([
    git("symbolic-ref", "--short", "HEAD"), git("config", "--get", "remote.origin.url"),
  ]);
  return {
    isGitRepo: true, repoRoot: resolve(top), branch: branch ?? await git("rev-parse", "--short", "HEAD"),
    remoteUrl: remote?.replace(/(https?:\/\/)[^/]*@/i, "$1").split(/[?#]/)[0],
  };
}

export async function createProject(parentPath: string, folderName: string) {
  if (!folderName || folderName !== folderName.trim() || folderName.length > 255 ||
      /[<>:"/\\|?*\u0000-\u001f]|\.$/.test(folderName) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(folderName.split(".")[0].trimEnd())) {
    throw new Error("请输入单一合法文件夹名称，不能包含路径、保留名、非法字符或末尾的点和空格");
  }
  if (parentPath.split(/[\\/]/).includes("..")) throw new Error("父目录不能包含上级路径，请输入本机绝对目录");
  const parent = checkDirectory(parentPath.trim());
  const child = join(parent, folderName);
  if (dirname(child) !== parent) throw new Error("文件夹名称不能包含路径");
  if (projectForPath(child)) throw new Error("此目录已关联，请更换文件夹名称");
  try {
    // A single non-recursive mkdir is exclusive even across concurrent requests.
    mkdirSync(child);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error("同名文件或目录已存在，请更换文件夹名称");
    throw new Error("无法创建文件夹，请检查父目录写入权限和路径长度");
  }
  try {
    if (comparisonKey(checkDirectory(child)) !== comparisonKey(child)) throw new Error("目录已变化");
    return await addProject(child);
  } catch {
    // Never delete a directory that another process may already have populated.
    throw new Error("文件夹已创建，但初始化失败。请检查目录后使用「关联本地项目」重试。");
  }
}

export async function addProject(input: string) {
  const rootPath = checkDirectory(input.trim());
  const existing = projectForPath(rootPath);
  if (existing) return existing;
  const git = await probe(rootPath);
  if (comparisonKey(checkDirectory(rootPath)) !== comparisonKey(rootPath)) throw new Error("项目目录已变化");
  const records = readStored();
  const duplicate = projectForPath(rootPath, records.map(normalize));
  if (duplicate) return duplicate;
  const now = new Date().toISOString();
  const project: ProjectRecord = {
    id: randomUUID(), rootPath, name: basename(rootPath) || parse(rootPath).root, git,
    createdAt: now, updatedAt: now,
    members: listBots().map(bot => ({
      botId: bot.id,
      permission: bot.tools.some(t => ["edit", "write", "bash"].includes(t)) ? "read-write" : "read-only",
    })),
  };
  save([...records, project]);
  return project;
}

function validateMembers(raw: unknown, previous: ProjectMember[]): ProjectMember[] {
  if (!Array.isArray(raw)) throw new Error("团队格式错误");
  const bots = new Set([...listBots().map(b => b.id), ...previous.map(m => m.botId)]);
  const seen = new Set<string>();
  return raw.map(({ botId, permission, roleInProject, reserve, acpOverride }) => {
    if (!bots.has(botId) || seen.has(botId) || !["read-only", "read-write"].includes(permission)) {
      throw new Error("项目成员无效、重复或缺少权限");
    }
    seen.add(botId);
    if (roleInProject != null && (typeof roleInProject !== "string" || roleInProject.length > 120)) {
      throw new Error("项目职责应为 120 字以内的文字");
    }
    const member: ProjectMember = { botId, permission, roleInProject: roleInProject?.trim() || undefined };
    if (reserve === true) member.reserve = true;
    if (acpOverride) {
      const preset = ACP_PRESETS.find(p => p.id === acpOverride.preset);
      if (acpOverride.type === "pi-sdk") member.acpOverride = { type: "pi-sdk" };
      else if (acpOverride.type === "acp-stdio" && preset) {
        member.acpOverride = { type: "acp-stdio", preset: preset.id };
      } else throw new Error("请选择有效的 ACP 引擎预设");
    }
    return member;
  });
}

export function changeProject(id: string, patch: Record<string, unknown> | null) {
  const records = readStored();
  const project = records.find(p => p.id === id);
  if (!project) throw new Error("项目不存在");
  if (!patch) {
    save(records.filter(p => p !== project));
    return;
  }
  if (typeof patch.name === "string") {
    if (!patch.name.trim()) throw new Error("项目名不能为空");
    project.name = patch.name.trim();
  }
  if (typeof patch.ownerName === "string") project.ownerName = patch.ownerName.trim();
  if (patch.members !== undefined) project.members = validateMembers(patch.members, project.members ?? []);
  const members = project.members ?? [];
  if (patch.leadBotId !== undefined) {
    if (typeof patch.leadBotId !== "string" || (patch.leadBotId &&
        !members.some(m => m.botId === patch.leadBotId && !m.reserve))) {
      throw new Error("优先领队必须是项目常驻成员");
    }
    project.leadBotId = patch.leadBotId || undefined;
  } else if (!members.some(m => m.botId === project.leadBotId && !m.reserve)) {
    project.leadBotId = undefined;
  }
  project.updatedAt = new Date().toISOString();
  save(records);
  return normalize(project);
}
