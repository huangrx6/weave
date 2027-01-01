import type {
  TeamBotRoleKind,
  TeamDeliveryMode,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamThread,
  TeamThreadDisplayState,
} from '../../types/team';

export const ROLE_KIND_LABEL: Record<TeamBotRoleKind, string> = {
  lead: '负责人',
  worker: '执行者',
  reviewer: '审查员',
  researcher: '研究员',
};

export const DISPLAY_STATE_LABEL: Record<TeamThreadDisplayState, string> = {
  pending: '待启动',
  running: '运行中',
  needs_you: '需你决策',
  ready: '待审阅',
  settled: '已归档',
};

export const remoteStateLabels: Record<string, string> = {
  not_sent: '未发出', start_unknown: '启动待确认', stop_unknown: '停止待确认',
  running: '正在运行', output_incomplete: '输出不完整', stopped: '已停止', failed: '执行失败', completed: '已完成',
};

export const SUBSTATE_LABEL: Record<string, string> = {
  ...remoteStateLabels,
  draft: '草稿',
  queued: '排队中',
  waiting_task: '等待任务',
  summary_queued: '等候汇总',
  waiting_deps: '等前置步骤',
  preparing_worktree: '准备副本',
  working: '运行中',
  orchestrating: '协作中',
  running: '运行中',
  verifying: '验证中',
  auto_reviewing: 'AI 初审',
  awaiting_permission: '待授权',
  awaiting_answer: '待回复',
  awaiting_plan: '计划待审',
  awaiting_plan_approval: '计划待审',
  awaiting_human_reply: '等你回复',
  relay_cap: '已暂停，等你确认',
  interrupted: '已中断',
  answered: '已回复',
  in_review: '待审阅',
  ready_for_review: '待审阅',
  merged: '已合并',
  applied: '已应用',
  pr_opened: '已建 PR',
  archived: '已归档',
  accepted: '已收下',
  discarded: '已放弃',
};

export const DELIVERY_LABEL: Record<TeamDeliveryMode, string> = {
  merge: '合并到分支',
  apply: '应用到工作区',
  pr: '推送并生成 PR',
};

export const REASONING_LABEL: Record<TeamEngineReasoning, string> = {
  default: '默认推理',
  off: '关闭推理',
  minimal: 'Minimal',
  xhigh: 'XHigh',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  max: 'Max',
};

export function roomIdleLabel(thread: TeamThread) {
  if (!thread.roomId || thread.displayState !== 'ready') return;
  if (thread.internalSubstate === 'draft') return '未开始';
  if (thread.internalSubstate === 'waiting_task') return '待命';
  if (thread.internalSubstate === 'answered' && thread.id === thread.roomId) return '空闲';
}

export { formatRelativeTime } from '../../shared/lib/relative-time.ts';

export function formatDurationMs(ms?: number): string {
  if (!ms || ms < 1000) return '<1s';
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

export function workspaceLabel(cwd: string): string {
  if (!cwd) return '未指定项目';
  const clean = cwd.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function readGitPathToken(input: string, start: number): { raw: string; end: number } | null {
  let index = start;
  while (index < input.length && input[index] === ' ') index += 1;
  if (index >= input.length) return null;
  if (input[index] === '"') {
    const begin = index;
    index += 1;
    let escaped = false;
    while (index < input.length) {
      const char = input[index];
      if (!escaped && char === '\\') {
        escaped = true;
        index += 1;
        continue;
      }
      if (!escaped && char === '"') {
        index += 1;
        return { raw: input.slice(begin, index), end: index };
      }
      escaped = false;
      index += 1;
    }
    return null;
  }
  const begin = index;
  while (index < input.length && input[index] !== ' ') index += 1;
  return { raw: input.slice(begin, index), end: index };
}

function decodeGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === '\\') {
      const next = inner[index + 1];
      index += 1;
      if (next === undefined) break;
      switch (next) {
        case 'n': bytes.push(0x0a); break;
        case 'r': bytes.push(0x0d); break;
        case 't': bytes.push(0x09); break;
        case 'a': bytes.push(0x07); break;
        case 'b': bytes.push(0x08); break;
        case 'f': bytes.push(0x0c); break;
        case 'v': bytes.push(0x0b); break;
        case '\\': bytes.push(0x5c); break;
        case '"': bytes.push(0x22); break;
        default:
          if (next >= '0' && next <= '7') {
            let octal = next;
            while (octal.length < 3 && inner[index + 1] >= '0' && inner[index + 1] <= '7') {
              octal += inner[index + 1];
              index += 1;
            }
            bytes.push(Number.parseInt(octal, 8) & 0xff);
          } else {
            bytes.push(...encoder.encode(next));
          }
      }
      continue;
    }
    const codePoint = inner.codePointAt(index) ?? 0;
    const literal = codePoint > 0xffff ? inner.slice(index, index + 2) : char;
    bytes.push(...encoder.encode(literal));
    if (codePoint > 0xffff) index += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function parseGitDiffFilePath(headerLine: string): string | null {
  if (!headerLine.startsWith('diff --git ')) return null;
  const rest = headerLine.slice('diff --git '.length);
  // Git normally leaves ordinary spaces unquoted. For same-path changes the
  // separator is exactly in the middle, even if the path itself contains " b/".
  const middle = (rest.length - 1) / 2;
  if (Number.isInteger(middle) && rest.startsWith('a/') && rest.startsWith(' b/', middle)
      && rest.slice(2, middle) === rest.slice(middle + 3)) return rest.slice(2, middle);
  const first = readGitPathToken(rest, 0);
  if (!first) return null;
  const second = readGitPathToken(rest, first.end);
  if (!second) return null;
  const decoded = decodeGitPath(second.raw);
  return decoded.startsWith('b/') || decoded.startsWith('a/') ? decoded.slice(2) : decoded;
}

export function splitUnifiedPatchByFile(patch: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  if (!patch) return result;
  const chunks = patch.split(/^diff --git /m).slice(1);
  for (const chunk of chunks) {
    const headerLine = chunk.split(/\r?\n/, 1)[0] ?? '';
    const filePath = parseGitDiffFilePath(`diff --git ${headerLine}`);
    if (!filePath) continue;
    result[filePath] = `diff --git ${chunk}`;
  }
  return result;
}

export type EngineInstallAction =
  | { kind: 'command'; command: string; hint: string }
  | { kind: 'note'; hint: string }
  | { kind: 'none' };

const SHELL_INSTALL_COMMAND_RE = /^(?:npm|pnpm|yarn|bun|npx|uv|pip|pip3|pipx|brew|curl|wget|cargo|go|winget|scoop|choco)\s+\S+/;

export function resolveEngineInstallAction(
  engine?: Pick<TeamEngineInfo, 'installCommand' | 'installHint'> | null,
): EngineInstallAction {
  const explicitCommand = String(engine?.installCommand || '').trim();
  const hint = String(engine?.installHint || '').trim();
  if (explicitCommand) {
    return { kind: 'command', command: explicitCommand, hint: hint || explicitCommand };
  }
  if (
    engine?.installCommand === undefined
    && hint
    && !/[\u4e00-\u9fff]/.test(hint)
    && SHELL_INSTALL_COMMAND_RE.test(hint)
  ) {
    return { kind: 'command', command: hint, hint };
  }
  if (hint) {
    return { kind: 'note', hint };
  }
  return { kind: 'none' };
}

export async function copyTeamText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof window !== 'undefined' && window.piApi?.writeClipboardText) {
    try {
      const ok = await window.piApi.writeClipboardText(text);
      if (ok) return true;
    } catch {
      // Fall through to Web Clipboard API.
    }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const BUILTIN_PERMISSION_OPTIONS: { value: TeamEnginePermissionMode; label: string; description: string }[] = [
  { value: 'cli_default', label: '按权限方案审批', description: '使用指定的权限方案，未指定时使用项目的审批规则。' },
  { value: 'workspace_auto', label: '帮我批准', description: '读取和搜索等常规操作自动批准，其他操作按规则确认。' },
  { value: 'full_auto', label: '完全权限', description: '自动批准大多数操作，仍受明确禁止的规则和安全检查限制。' },
];
