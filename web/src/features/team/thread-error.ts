import type { TeamThread, TeamThreadEvent } from '../../types/team';

// A failure after an answer was persisted also writes a plain system event.
// Only its final duplicate belongs to the current error card. Earlier failures
// and structured notices (including review actions) still belong in history.
export function duplicateThreadError(thread: TeamThread, events: readonly TeamThreadEvent[]) {
  const last = events.at(-1);
  return last?.kind === 'system_notice' && last.threadId === thread.id && last.resolved
    && !Object.keys(last.payload).length && thread.lastError?.trim() && last.content.trim() === thread.lastError.trim()
    ? last.id : undefined;
}

export function summarizeThreadError(message: string) {
  if (/claude(?: code|-code)?\b/i.test(message) && /not logged in|please run \/login|claude auth login/i.test(message)) {
    return 'Claude Code 未登录。请在终端执行 claude auth login，登录后重试这个线程。';
  }
  if (/\bcodex\b/i.test(message) && /not logged in|run .?codex login/i.test(message)) {
    return 'Codex 未登录。请在终端执行 codex login，登录后重试这个线程。';
  }
  const unsupported = message.match(/The ['"]([^'"\r\n]+)['"] model is not supported when using Codex with a ChatGPT account/i);
  if (unsupported) return '当前 ChatGPT 账号不支持 ' + unsupported[1] + '。请更换 Codex 模型后重试。';
  if (/\b401\b|unauthorized|authentication failed/i.test(message)) return '引擎认证失败，请检查登录状态或密钥。';
  if (/\b429\b|rate limit/i.test(message)) return '请求过于频繁，请稍后重试。';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) return '无法连接到引擎，请检查网络或服务地址。';
  return message.split('\n')[0].trim().slice(0, 140);
}
