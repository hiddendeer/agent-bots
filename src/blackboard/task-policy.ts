import type { BotProfile } from "./bot-store.ts";
import type { ProjectRecord } from "./project-store.ts";

export function canImplement(bot: BotProfile, project?: ProjectRecord) {
  return bot.enabled && bot.tools.some(tool => tool === "edit" || tool === "write") &&
    (!project || project.members.some(m => m.botId === bot.id && m.permission === "read-write"));
}

// Free-form collaboration requests do not have an explicit build stage in the graph.
export function requestsImplementation(text: string): boolean {
  const request = text.trim();
  const action = /(?:写|实现|做|开发|修改|修复|新建|创建|生成|保存|添加|重构|改动|新增|构建|改为|改成)/;
  const artifact = /代码|脚本|爬虫|算法|函数|程序|接口|应用|网页|文件|组件|模块|插件|工具|服务|项目|游戏|bug|\.[a-z0-9]{1,6}\b/i;
  return /编程|编码|写入文件|落盘|^build\b/i.test(request) ||
    request.split(/[。！？；\n]/).some(line => action.test(line) && artifact.test(line) &&
      !/^(?:只|仅)(?:做)?(?:分析|评审|审查|检查|解释|阅读|读)/.test(line.trim())) ||
    /\b(?:build|implement|code|write|create|edit|fix|modify)\b.{0,50}\b(?:code|script|file|function|program|app|bug|algorithm|\w+\.\w+)\b/i.test(request);
}

export function authorizesDefaults(text: string): boolean {
  return /随便(?:写|做|来|选|定|弄|一个|吧)|按(?:照)?(?:行业|主流)?默认|你(?:来)?(?:决定|定|看着办|做主)|自行(?:决定|处理|选择)|不用再问|直接按常规|use (?:sensible )?defaults/i.test(text);
}

export function leadRole(mode: string) {
  if (mode === "review") return "reviewer";
  if (mode === "code-and-verify") return "coder";
  if (mode === "team-collab") return undefined;
  return "prd-reviewer";
}

export class QuestionLimitError extends Error {}

export const defaultsInstruction = "用户已授权自行决定。对未指定的实现细节采用行业主流默认值，直接完成交付，文末列出假设。不得再次提问、ask 或 escalate。不得虚构证据或越过权限边界。";
