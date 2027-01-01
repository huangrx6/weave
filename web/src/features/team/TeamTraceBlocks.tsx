import { ActivityStageSlot } from '../../shared/ui/ActivityStageSlot';
import { visibleRoomTraceSteps, type RoomToolCallItem, type RoomTraceStep } from './room-trace-text';
import { formatDurationMs } from './team-display';
import { roomActionSummary, roomProgress, type RoomWorkRun } from './room-progress';
import { isSubagentStep } from './direct-subagent-run';
import { DirectSubagentRun } from './DirectSubagentRun';
import { ThreadCompaction } from './ThreadCompaction';
import { afterDisclosureResize, Disclosure, useDisclosure } from '../../shared/ui/useDisclosure';
import { roomToolFinding } from './room-tool-finding';
import { commandReferences, roomCommandPurpose, previewRoomCommand, type RoomCommandPreview } from './room-command-preview';
import { Fragment, memo, useId, useMemo, useRef, useState } from 'react';
import { Activity, BookOpen, ChevronDown, ChevronRight, ChevronUp, CircleX, FileSliders, FolderTree, GitBranch, Logs } from 'lucide-react';
import { MarkdownPathLink } from '../../shared/markdown/MarkdownPathLink';
import { localMotionEnabled } from '../../shared/lib/motion';
import { Markdown } from '../../shared/markdown/Markdown';
import type { ChatMessage } from '../../types/chat-types';
import { interactionAction, interactionHistory, type InteractionOwner } from '../conversation/transcript/interaction-history';
import { InteractionReceipt } from '../conversation/transcript/InteractionReceipt';
import { ActivityDetails } from '../conversation/tasks/ActivityDetails';
import { taskToolLabel } from '../conversation/tasks/todo-status';
import { countPatchLines } from '../conversation/tasks/tool-edit-diff';
import {
  formatTurnDuration, type StepIconKind,
} from '../conversation/transcript/narrative-stream-model';
import { StepGlyph } from '../conversation/transcript/StepGlyph';
import type { ActivityEntry } from '../conversation/transcript/turn-content';
import '../conversation/styles/narrative-workstream.css';
import '../conversation/styles/execution-trace.css';
import './styles/room-workstream.css';

export function cleanToolOutputText(raw?: string): string {
  return String(raw || '')
    .replace(/<\/?harness>/gi, '')
    .trim();
}

export function cleanToolCommandSummary(summary?: string): string {
  const raw = String(summary || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(?:\/(?:usr\/)?bin\/(?:zsh|bash|sh)|zsh|bash|sh)\s+-(?:l?c)\s+([\s\S]+)$/);
  if (!match) return raw;
  let inner = match[1].trim();
  if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
    inner = inner.slice(1, -1);
  }
  return inner.trim() || raw;
}

/**
 * Strip repetitive shell prologue (export PATH=..., cd /worktree &&, set -euo pipefail)
 * so the visible trace row leads with the actual command the user cares about.
 */
export function stripShellBoilerplate(command: string): string {
  let text = command.replace(/\r?\n/g, ' ; ').replace(/\s+/g, ' ').trim();
  let guard = 0;
  while (guard < 6) {
    guard += 1;
    const next = text
      .replace(/^export\s+[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)?\s*/i, '')
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&]+)\s+)+(?=[A-Za-z0-9_./-]+)/, '')
      .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)\s*/i, '')
      .replace(/^set\s+-[a-zA-Z]+(?:\s+-o\s+\w+)?\s*(?:&&|;)\s*/i, '')
      .replace(/^source\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)\s*(?:&&|;)\s*/i, '')
      .trim();
    if (!next || next === text) break;
    text = next;
  }
  return text || command.trim();
}

function classifyShellIntent(cmd: string, isRunning: boolean): string {
  const s = cmd.trim();
  if (/(?:^|\s)(?:pytest|vitest|jest|mocha|cargo\s+test|go\s+test|pnpm\s+test|npm\s+test|node\s+--test)\b/i.test(s)) {
    return isRunning ? '正在测试' : '运行测试';
  }
  if (/(?:^|\s)(?:tsc|vite\s+build|pnpm\s+(?:run\s+)?build|npm\s+run\s+build|ruff|eslint|mypy|cargo\s+check|cargo\s+build)\b/i.test(s)) {
    return isRunning ? '正在检查' : '检查与构建';
  }
  if (/^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i.test(s)) {
    return isRunning ? '正在查 Git' : 'Git 检查';
  }
  if (/^(?:rg|grep|ag|fd|find)\b/i.test(s)) {
    return isRunning ? '正在检索' : '检索代码';
  }
  return '';
}

const SHELL_CMD_HEAD_RE = /^(?:git|find|ls|rg|grep|ag|fd|cat|head|tail|sed|awk|wc|sort|uniq|cut|tr|xargs|echo|printf|pwd|cd|mkdir|rm|cp|mv|chmod|chown|touch|ln|stat|file|which|whereis|env|export|ifconfig|ip|lsof|ps|kill|pkill|curl|wget|ssh|scp|rsync|tar|zip|unzip|open|pbcopy|pbpaste|defaults|xcodebuild|xcrun|swift|swiftc|pod|carthage|pnpm|npm|npx|yarn|bun|node|deno|tsx|tsc|vitest|jest|eslint|prettier|python|python3|pip|pip3|uv|pytest|poetry|ruff|mypy|go|cargo|rustc|make|cmake|docker|kubectl|gh|brew|sqlite3|psql|redis-cli|sh|bash|zsh)\b/i;

function looksLikeShellCommand(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (SHELL_CMD_HEAD_RE.test(clean)) return true;
  if (/\s(?:\|\||&&|\||2>|1>|>>)\s*/.test(clean)) return true;
  return false;
}

function looksLikeFilePath(value: string): boolean {
  const clean = value.trim();
  if (!clean || /\s/.test(clean)) return false;
  return clean.includes('/') || /\.[a-z0-9]{1,8}$/i.test(clean);
}

function normalizePathKey(value: string): string {
  return value.replace(/\\/g, '/').trim();
}

function basenameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function compactRelativeFileLabel(filePath: string, cwd?: string): string {
  const normalized = normalizePathKey(filePath);
  if (!normalized) return '';
  let display = normalized;
  if (cwd) {
    const cleanCwd = normalizePathKey(cwd).replace(/\/+$/, '');
    if (cleanCwd && display.startsWith(`${cleanCwd}/`)) {
      display = display.slice(cleanCwd.length + 1);
    }
  }
  if (display.startsWith('/')) {
    const parts = display.split('/').filter(Boolean);
    display = parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/');
  }
  if (display.length <= 52) return display;
  const parts = display.split('/').filter(Boolean);
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join('/');
    if (tail.length <= 52) return tail;
  }
  return basenameOf(display);
}

function compactText(value: unknown, limit = 72): string {
  if (typeof value !== 'string') return '';
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function extractArgFilePath(args?: Record<string, unknown>): string {
  if (!args) return '';
  for (const key of ['path', 'file_path', 'filePath', 'target_file', 'filename']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function extractArgCommand(args?: Record<string, unknown>): string {
  if (!args) return '';
  for (const key of ['command', 'cmd', 'CommandLine']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return cleanToolCommandSummary(val);
  }
  return '';
}

interface ParsedToolDisplay {
  icon: StepIconKind;
  prefix: string;
  filePath?: string;
  fileLabel?: string;
  detail?: string;
  command?: string;
  preview?: RoomCommandPreview;
  isWrite?: boolean;
}

/**
 * Parse tool metadata from Pi Durable, stream-json CLIs, and historical tool titles
 * (e.g. `File apps/apple/.../Foo.swift`, `git status -sb ...`, `read`, `bash`)
 * into Conversation-equivalent icon, prefix, file label, and command text.
 */
export function parseRoomToolDisplay(
  tc: RoomToolCallItem,
  isRunning: boolean,
  cwd?: string,
): ParsedToolDisplay {
  const rawName = String(tc.name || 'tool').trim();
  const lower = rawName.toLowerCase();
  const action = interactionAction(lower);
  if (action) return {
    icon: lower.startsWith('browser_') ? 'web' : 'desktop',
    prefix: (isRunning ? '正在' : tc.status === 'completed' ? '已' : '') + action,
  };
  const toolKind = String(tc.toolKind || '').toLowerCase();
  const args = tc.arguments;
  const argPath = extractArgFilePath(args);
  const argCmd = extractArgCommand(args);
  const cleanedSummary = cleanToolCommandSummary(tc.summary);
  if (lower === 'file_change' || lower === 'web_search' || lower === 'collab_tool_call') {
    const action = lower === 'file_change' ? { icon: 'edit', prefix: '文件变更' } as const
      : lower === 'web_search' ? { icon: 'web', prefix: '网页搜索' } as const
      : { icon: 'agent', prefix: '智能体协作' } as const;
    return { ...action, detail: compactText(cleanedSummary || args?.query, 64) || undefined };
  }
  if (lower === 'todo') {
    return {
      icon: 'task',
      ...taskToolLabel(args || {}, isRunning, tc.status === 'completed'),
    };
  }

  let icon: StepIconKind = 'other';
  let isWrite = false;
  let filePath = argPath;
  let command = argCmd;
  let detail = '';

  // 1. Explicit structured tool names
  if (lower === 'command_execution' || lower === 'run_command' || lower === 'bash' || lower === 'powershell' || lower === 'shell') {
    icon = 'command';
  } else if (lower === 'view_file' || lower === 'read_file' || lower === 'read' || lower === 'view_file_outline' || lower === 'view_code_item') {
    icon = 'read';
  } else if (lower === 'write_file' || lower === 'write' || lower === 'create_file') {
    icon = 'edit';
    isWrite = true;
  } else if (lower === 'edit_file' || lower === 'replace_file_content' || lower === 'multi_replace_file_content' || lower === 'edit' || lower === 'apply_patch') {
    icon = 'edit';
  } else if (lower === 'grep_search' || lower === 'find_by_name' || lower === 'grep' || lower === 'find' || lower === 'glob' || lower === 'ls' || lower === 'list_dir') {
    icon = 'search';
  } else if (lower.includes('web') || lower.includes('browser') || lower.includes('fetch')) {
    icon = 'web';
  } else if (lower.includes('subagent') || lower.includes('team_')) {
    icon = 'agent';
  } else {
    // 2. Historical `kind` or human-readable `title` heuristics
    const readTitleMatch = rawName.match(/^(?:file|read|reading|view|viewing|open|opening|读取|查看)\s+(.+)$/i);
    const writeTitleMatch = rawName.match(/^(?:write|writing|create|creating|new file|创建|写入)\s+(.+)$/i);
    const editTitleMatch = rawName.match(/^(?:edit|editing|update|updating|modify|modifying|patch|patching|delete|deleting|编辑|修改)\s+(.+)$/i);
    const searchTitleMatch = rawName.match(/^(?:search|searching|grep|find|finding|glob|list|listing|搜索|查找)\s+(.+)$/i);
    const webTitleMatch = rawName.match(/^(?:fetch|fetching|browse|browsing|web)\s+(.+)$/i);
    const runTitleMatch = rawName.match(/^(?:run|running|exec|execute|executing|command|shell|运行|执行)\s+(.+)$/i);

    if (toolKind === 'read' || readTitleMatch) {
      icon = 'read';
      if (!filePath && readTitleMatch) {
        const candidate = readTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (writeTitleMatch) {
      icon = 'edit';
      isWrite = true;
      if (!filePath) {
        const candidate = writeTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (toolKind === 'edit' || toolKind === 'delete' || toolKind === 'move' || editTitleMatch) {
      icon = 'edit';
      if (!filePath && editTitleMatch) {
        const candidate = editTitleMatch[1].trim();
        if (looksLikeFilePath(candidate)) filePath = candidate;
        else detail = candidate;
      }
    } else if (toolKind === 'search' || searchTitleMatch) {
      icon = 'search';
      if (searchTitleMatch) detail = searchTitleMatch[1].trim();
    } else if (toolKind === 'fetch' || webTitleMatch) {
      icon = 'web';
      if (webTitleMatch) detail = webTitleMatch[1].trim();
    } else if (toolKind === 'execute' || runTitleMatch || looksLikeShellCommand(rawName)) {
      icon = 'command';
      if (!command) {
        command = cleanToolCommandSummary(runTitleMatch ? runTitleMatch[1] : rawName);
      }
    } else if (looksLikeFilePath(rawName)) {
      icon = 'read';
      if (!filePath) filePath = rawName;
    }
  }

  if ((icon === 'read' || icon === 'edit') && !filePath && looksLikeFilePath(cleanedSummary)) {
    filePath = cleanedSummary;
  }
  if (icon === 'command' && !command) {
    command = cleanedSummary || (rawName !== 'bash' && rawName !== 'run_command' && rawName !== 'command_execution' && rawName !== 'shell' ? cleanToolCommandSummary(rawName) : '');
  }

  const fileLabel = filePath ? compactRelativeFileLabel(filePath, cwd) : undefined;

  if (icon === 'read') {
    return {
      icon,
      prefix: isRunning ? '正在读取' : tc.status === 'failed' ? '读取' : '已读取',
      filePath: filePath || undefined,
      fileLabel,
      detail: fileLabel ? undefined : (compactText(detail || cleanedSummary, 64) || '文件'),
    };
  }

  if (icon === 'edit') {
    const prefix = isWrite
      ? (isRunning ? '正在创建' : tc.status === 'failed' ? '创建' : '已创建')
      : (isRunning ? '正在编辑' : tc.status === 'failed' ? '编辑' : '已编辑');
    return {
      icon,
      isWrite,
      prefix,
      filePath: filePath || undefined,
      fileLabel,
      detail: fileLabel ? undefined : (compactText(detail || cleanedSummary, 64) || '文件'),
    };
  }

  if (icon === 'command') {
    const preview = command && !tc.patch ? previewRoomCommand(command) : undefined;
    // Link only an explicit single-file read, never a shell fragment or glob.
    const path = preview?.kind === 'read' && /^(?:cat|head|tail) (?:-n \d+ )?([\w./-]+)$/u.exec(command)?.[1];
    if (path && !path.startsWith('-')) return { icon, command, preview, filePath: path,
      fileLabel: compactRelativeFileLabel(path, cwd), prefix: isRunning ? '正在读取' : tc.status === 'completed' ? '已读取' : '读取' };
    if (preview) return { icon, command, preview, prefix: preview.prefix, detail: preview.detail };
    const cleanCmd = command ? stripShellBoilerplate(command) : '';
    if (/^python[0-9.]*\s+-?\s*<</.test(cleanCmd)) {
      return { icon, command, prefix: isRunning ? '正在运行脚本' : '运行脚本', detail: 'Python' };
    }
    const intent = cleanCmd ? classifyShellIntent(cleanCmd, isRunning) : '';
    const description = compactText(args?.description, 56);
    const references = commandReferences(cleanCmd);
    const label = cleanCmd.replace(/^(?:echo|printf)\s+(?:"[^"]*"|'[^']*'|[^;&|]+)\s*(?:&&|;)\s*/, '');
    return {
      icon,
      prefix: intent || '执行命令',
      command: command || undefined,
      detail: description || references || compactText(label, 44),
    };
  }

  if (icon === 'search') {
    const pattern = compactText(
      (args && (args.pattern || args.query || args.glob)) || detail || (!filePath ? cleanedSummary : ''),
      48,
    );
    return {
      icon,
      prefix: isRunning ? '正在搜索' : tc.status === 'failed' ? '搜索' : '已搜索',
      filePath: filePath || undefined,
      fileLabel,
      detail: pattern || undefined,
    };
  }

  if (icon === 'web') {
    return {
      icon,
      prefix: lower.startsWith('browser_') ? '浏览器操作'
        : isRunning ? '正在访问' : tc.status === 'failed' ? '访问网页' : '已访问',
      detail: compactText(args?.url || args?.query || args?.ref || args?.selector
        || (args?.networkIdle ? '网络空闲' : '') || detail || cleanedSummary, 64) || undefined,
    };
  }

  if (icon === 'agent') {
    if (lower === 'subagent' && isSubagentStep({ ...tc, kind: 'tool' })) return { icon, prefix: '分工详情' };
    if (lower === 'team_propose_plan') {
      return { icon, prefix: isRunning ? '正在提交分工计划' : '提交分工计划', detail: compactText(args?.summary || cleanedSummary, 64) };
    }
    return {
      icon,
      prefix: isRunning ? '正在协作' : '协作调用',
      detail: compactText(cleanedSummary || rawName, 64),
    };
  }

  return {
    icon: 'other',
    prefix: rawName === 'mcp_tool_call' ? 'MCP 工具' : rawName,
    detail: cleanedSummary && cleanedSummary !== rawName ? compactText(cleanedSummary, 64) : undefined,
  };
}

function buildToolActivityDetailsInput(
  tc: RoomToolCallItem,
  parsed: ParsedToolDisplay,
  isRunning: boolean,
): { entry: Extract<ActivityEntry, { kind: 'tool' }>; result?: ChatMessage } {
  const baseArgs: Record<string, unknown> = tc.arguments ? { ...tc.arguments } : {};
  let toolName = tc.name;
  if (parsed.icon === 'command') {
    toolName = 'bash';
    if (!baseArgs.command && parsed.command) {
      baseArgs.command = parsed.command;
    }
  } else if (parsed.icon === 'read') {
    toolName = 'read';
    if (!baseArgs.path && !baseArgs.file_path && parsed.filePath) {
      baseArgs.path = parsed.filePath;
    }
  } else if (parsed.icon === 'edit') {
    toolName = parsed.isWrite ? 'write' : 'edit';
    if (!baseArgs.path && !baseArgs.file_path && parsed.filePath) {
      baseArgs.path = parsed.filePath;
    }
  } else if (Object.keys(baseArgs).length === 0 && tc.summary) {
    baseArgs.summary = cleanToolCommandSummary(tc.summary);
  }

  const entry: Extract<ActivityEntry, { kind: 'tool' }> = {
    kind: 'tool',
    key: tc.id,
    call: {
      type: 'toolCall',
      id: tc.id,
      name: toolName,
      arguments: baseArgs,
    },
    live: isRunning,
  };

  const cleanedOutput = cleanToolOutputText(tc.output);
  const result: ChatMessage | undefined = (!isRunning || cleanedOutput || tc.patch || tc.status === 'failed')
    ? {
        role: 'toolResult',
        toolCallId: tc.id,
        toolName,
        content: cleanedOutput ? [{ type: 'text', text: cleanedOutput }] : [],
        ...(tc.patch ? { details: { patch: tc.patch } } : {}),
        isError: tc.status === 'failed',
        timestamp: 0,
      }
    : undefined;

  return { entry, result };
}

export function resolveRoomLiveLabel(input: {
  steps?: readonly RoomTraceStep[];
  toolCalls?: readonly RoomToolCallItem[];
  thinking?: string;
  hasText: boolean;
  hasTaskSummary?: boolean;
  cwd?: string;
  idleLabel?: string;
}): string {
  const steps = visibleRoomTraceSteps(
    input.steps,
    input.thinking || '',
    input.toolCalls || [],
    true,
    input.hasText,
    input.hasTaskSummary,
  );

  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.kind === 'compaction' && step.status === 'running') return '正在压缩上下文';
    if (step.kind === 'tool' && step.status === 'running') {
      const parsed = parseRoomToolDisplay(step, true, input.cwd);
      if (parsed.icon === 'command') {
        const purpose = roomCommandPurpose(parsed.command || '', step.arguments?.description, parsed.preview);
        if (purpose) return purpose;
        if (parsed.preview) return '正在' + parsed.prefix;
        return parsed.prefix.startsWith('正在') ? parsed.prefix : '正在运行命令';
      }
      if (parsed.icon === 'other') return '正在调用工具';
      return parsed.prefix || '正在调用工具';
    }
  }

  const tail = steps[steps.length - 1];
  // The streaming body is split off from the journal. Its first token
  // supersedes the previous activity label without folding the journal.
  if (input.hasText || tail?.kind === 'text') {
    return '正在回复';
  }
  if (tail?.kind === 'thinking') {
    return '正在思考';
  }
  if (tail?.kind === 'tool') {
    return '正在思考下一步';
  }

  return input.idleLabel || '正在等待成员响应';
}

function ThinkingStepRow({
  step,
  isLive,
  expanded,
  onToggle,
}: {
  step: Extract<RoomTraceStep, { kind: 'thinking' }>;
  isLive: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const fold = useDisclosure(expanded);
  return (
    <li className={`narrative-step is-thinking${expanded ? ' is-expanded' : ''}`}>
      <div className="narrative-step-line">
        <button
          type="button"
          className="narrative-step-trigger"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          <span className="narrative-icon is-thinking" aria-hidden="true"><StepGlyph kind="thinking" /></span>
          <span className="narrative-step-copy"><span className="narrative-step-prefix">思考过程</span></span>
          <ChevronDown className="narrative-step-chevron" aria-hidden="true" />
        </button>
      </div>

      <div {...fold.props}>
        {fold.present && (
          <div className="narrative-step-body is-thought-surface">
            <div className="narrative-thought-md">
              <Markdown codeChrome={false} streaming={isLive}>{step.text}</Markdown>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

// IPC snapshots recreate earlier steps on each delta. Compare the flat fields
// and arguments only. Nested values fall back to rendering without walking or
// serializing a potentially large payload.
function sameFields(left?: Record<string, unknown>, right?: Record<string, unknown>) {
  if (left === right) return true;
  if (!left || !right) return false;
  const keys = Object.keys(left);
  const next = Object.keys(right);
  return keys.length === next.length && keys.every((key, i) => key === next[i] && Object.is(left[key], right[key]));
}

const ToolStepRow = memo(function ToolStepRow({ step, isStreaming, cwd, standalone }: {
  step: Extract<RoomTraceStep, { kind: 'tool' }>;
  isStreaming: boolean;
  cwd?: string;
  standalone?: { open: boolean; onToggle: () => void };
}) {
  const [localOpen, setLocalOpen] = useState(false);
  const expanded = standalone?.open ?? localOpen;
  const isRunning = isStreaming && step.status === 'running';
  const parsed = useMemo(() => parseRoomToolDisplay(step, isRunning, cwd), [step, isRunning, cwd]);
  const glyph = parsed.preview?.kind ?? parsed.icon;
  const file = (glyph === 'read' || glyph === 'edit') && parsed.filePath;
  const cleanedOutput = cleanToolOutputText(step.output);
  const finding = roomToolFinding(step, parsed.command);
  const purpose = !file && parsed.command && roomCommandPurpose(parsed.command, step.arguments?.description, parsed.preview);
  // Where the outcome already describes the check, show it only once.
  const resultLabel = step.status === 'completed' && parsed.icon === 'command' && finding;
  const label = resultLabel || purpose || parsed.prefix;
  const detail = resultLabel || (purpose && (!parsed.preview || parsed.preview.kind === 'inspect'))
    ? '' : parsed.detail;
  const diffCounts = useMemo(
    () => (parsed.icon === 'edit' && step.patch ? countPatchLines(step.patch) : null),
    [parsed.icon, step.patch],
  );
  const hasDetails = Boolean(
    cleanedOutput
    || step.patch
    || parsed.command
    || parsed.filePath
    || step.summary
    || (step.arguments && Object.keys(step.arguments).length > 0),
  );

  const fold = useDisclosure(hasDetails && expanded);
  const activityInput = useMemo(
    () => (fold.present ? buildToolActivityDetailsInput(step, parsed, isRunning) : null),
    [fold.present, step, parsed, isRunning],
  );

  return (
    <li className={`narrative-step is-${parsed.icon}${isRunning ? ' is-running' : ''}${hasDetails && expanded ? ' is-expanded' : ''}`}>
      <div className="narrative-step-line">
        <button
          type="button"
          className="narrative-step-trigger"
          aria-expanded={hasDetails ? expanded : undefined}
          disabled={!hasDetails}
          onClick={standalone?.onToggle ?? (() => setLocalOpen(value => !value))}
          aria-label={file ? label + ' ' + basenameOf(file) + (step.status === 'failed' ? '，失败' : '')
            + (expanded ? '，收起调用详情' : '，查看调用详情') : undefined}
        >
          <span className={`narrative-icon is-${glyph}`} aria-hidden="true">
            <ToolGlyph display={parsed} />
          </span>
          <span className="narrative-step-copy">
            {label && <span className="narrative-step-prefix">{label}</span>}
            {detail ? (
              <span className={`narrative-step-detail${glyph === 'command' ? ' is-mono' : ''}`} title={detail}>
                {detail}
              </span>
            ) : null}
            {finding && !resultLabel && <span className="room-tool-finding">{finding}</span>}
            {diffCounts && (diffCounts.added > 0 || diffCounts.removed > 0) && (
              <span className="narrative-diff-counts" aria-label={`新增 ${diffCounts.added} 行，删除 ${diffCounts.removed} 行`}>
                {diffCounts.added > 0 && <span className="is-add">+{diffCounts.added}</span>}
                {diffCounts.removed > 0 && <span className="is-del">−{diffCounts.removed}</span>}
              </span>
            )}
            {isRunning && <span className="narrative-running-dot" aria-hidden="true" />}
          </span>
          {step.status === 'failed' && <span className="narrative-failure">失败</span>}
          {hasDetails && <ChevronDown className="narrative-step-chevron" aria-hidden="true" />}
        </button>
        {file && <span className="room-step-file" title={file}>
          <MarkdownPathLink path={file}>{basenameOf(file)}</MarkdownPathLink>
        </span>}
      </div>

      <div {...fold.props}>
        {activityInput && (
          <div className="narrative-step-body">
            <ActivityDetails entry={activityInput.entry} result={activityInput.result} />
          </div>
        )}
      </div>
    </li>
  );
}, (prev, next) => {
  if (prev.standalone !== next.standalone || prev.cwd !== next.cwd || prev.isStreaming !== next.isStreaming) return false;
  if (prev.step === next.step) return true;
  const { arguments: args, ...fields } = prev.step;
  const { arguments: nextArgs, ...nextFields } = next.step;
  return sameFields(fields, nextFields) && sameFields(args, nextArgs);
});

function ToolGlyph({ display }: { display: ParsedToolDisplay }) {
  const kind = display.preview?.kind ?? display.icon;
  if (display.prefix.includes('Git')) return <GitBranch className="step-glyph" />;
  if (display.prefix.includes('进程')) return <Activity className="step-glyph" />;
  if (display.prefix === '查看日志') return <Logs className="step-glyph" />;
  if (kind === 'inspect') return <FolderTree className="step-glyph" />;
  if (kind === 'read' && /\.(?:ya?ml|toml|ini|properties|conf)\b/.test(display.detail || '')) {
    return <FileSliders className="step-glyph" />;
  }
  return kind === 'read' ? <BookOpen className="step-glyph" /> : <StepGlyph kind={kind} />;
}

function WorkRun({ run, open, onToggle, isStreaming, cwd }: {
  run: RoomWorkRun;
  open: boolean;
  onToggle: () => void;
  isStreaming: boolean;
  cwd?: string;
}) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [showThoughts, setShowThoughts] = useState(false);
  const [thoughtId, setThoughtId] = useState<string>();
  const canSimplify = run.tools > 0 && run.steps.length > run.tools;
  const summary = useMemo(() => {
    // While calls are running the label only describes those calls.
    const active = isStreaming && run.steps.some(step => step.kind === 'tool' && step.status === 'running');
    return roomActionSummary(run.steps.flatMap(step => {
      if (step.kind !== 'tool' || (active && step.status !== 'running')) return [];
      const parsed = parseRoomToolDisplay(step, active, cwd);
      const kind = parsed.preview?.kind ?? parsed.icon;
      const target = parsed.filePath && kind !== 'search' ? basenameOf(parsed.filePath) : parsed.detail;
      return [{ kind: kind === 'thinking' ? 'other' as const : kind, target, file: parsed.filePath, status: step.status }];
    }), isStreaming);
  }, [run, isStreaming, cwd]);
  const label = run.tools ? summary.label : '思考过程';
  const stats = run.tools ? `${run.tools} 次工具调用${run.failed ? ' · ' + run.failed + ' 次失败' : ''}` : '';
  const fold = useDisclosure(open);
  const entries = fold.present && canSimplify && !showThoughts
    ? run.steps.filter(step => step.kind === 'tool') : run.steps;

  return (
    <div className="narrative-group">
      <div className="narrative-stream-summary">
        <button className="narrative-group-trigger" type="button" ref={trigger} data-active={summary.active || undefined}
          aria-label={stats ? label + '，' + stats : label} title={stats || undefined}
          aria-expanded={open} aria-controls={listId} onClick={onToggle}>
          {!run.tools ? <StepGlyph kind="thinking" /> : summary.kind === 'inspect' ? <FolderTree aria-hidden />
            : summary.kind === 'read' ? <BookOpen aria-hidden /> : <StepGlyph kind={summary.kind} />}
          <span className="narrative-group-title">{label}</span>
          {run.failed > 0 && <span className="narrative-failure">{run.failed} 次失败</span>}
          <ChevronDown className="narrative-chevron" aria-hidden="true" />
        </button>
        {open && canSimplify && (
          <button className="room-trace-density" type="button" aria-controls={listId}
            onClick={() => setShowThoughts(value => !value)}>
            {showThoughts ? '仅看工具' : '逐条查看'}
          </button>
        )}
      </div>
      <div {...fold.props} id={listId}>
        {fold.present && (
          <div className="narrative-branch">
            <ol className="narrative-step-list">
              {entries.map(step => step.kind === 'thinking' ? (
                <ThinkingStepRow key={step.id} step={step} isLive={isStreaming && step === run.steps.at(-1)}
                  expanded={thoughtId === step.id}
                  onToggle={() => setThoughtId(value => value === step.id ? undefined : step.id)} />
              ) : (
                <ToolStepRow key={step.id} step={step} isStreaming={isStreaming} cwd={cwd} />
              ))}
            </ol>
            {entries.length >= 6 && (
              <button type="button" className="narrative-collapse-foot" onClick={() => {
                trigger.current?.focus({ preventScroll: true });
                trigger.current?.scrollIntoView({ block: 'nearest', behavior: localMotionEnabled() ? 'smooth' : 'instant' });
                onToggle();
              }}>
                <ChevronUp aria-hidden="true" />
                收起详情
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Show live updates in order. Once an answer is available, keep the same
 * ordered journal behind a single disclosure, including failed calls. */
export function TeamWorkstreamBlock({
  steps: rawSteps, thinking, toolCalls, isStreaming, hasText, hasTaskSummary, cwd,
  durationMs, summarize, stageOwner,
}: {
  steps?: readonly RoomTraceStep[];
  thinking: string;
  toolCalls: RoomToolCallItem[];
  isStreaming: boolean;
  hasText: boolean;
  hasTaskSummary?: boolean;
  durationMs?: number;
  cwd?: string;
  summarize: boolean;
  stageOwner?: InteractionOwner;
}) {
  // Opening a live step should not pre-expand the completed history.
  const folded = summarize && !isStreaming && hasText;
  const receiptId = useId();
  const [receiptOpen, setReceiptOpen] = useState(false);
  const live = useState<string[]>([]);
  const history = useState<string[]>([]);
  const [openIds, setOpenIds] = folded ? history : live;
  // Keep inspected rows in place as new calls arrive, including during a
  // close/reopen. The settled history always groups the full sequence again.
  const [inspected, setInspected] = useState<ReadonlySet<string>>();
  const standalone = folded ? undefined : inspected;
  const parts = useMemo(() => roomProgress(
    visibleRoomTraceSteps(rawSteps, thinking, toolCalls, isStreaming, hasText, hasTaskSummary),
    standalone,
  ), [rawSteps, thinking, toolCalls, isStreaming, hasText, hasTaskSummary, standalone]);
  const activity = useMemo(() => interactionHistory(parts.flatMap(part =>
    part.kind === 'work' ? part.steps.filter(step => step.kind === 'tool') : [],
  )), [parts]);
  if (!parts.length) return null;

  const hasNotes = parts.some(part => part.kind === 'text');
  const toggle = (id: string) => setOpenIds(ids => ids.includes(id)
    ? ids.filter(value => value !== id) : [...ids, id]);
  const toggleStandalone = (id: string) => {
    if (!folded && !standalone?.has(id)) setInspected(ids => new Set(ids).add(id));
    toggle(id);
  };

  const runs = parts.filter(part => part.kind === 'work');
  const target = stageOwner && activity && runs.find(run =>
    run.steps.some(step => step.kind === 'tool' && step.id === activity.calls.at(-1)?.id));
  const stream = (
    <section className={`narrative-stream room-workstream${isStreaming ? ' is-live' : ''}`} aria-label="执行进展">
      {parts.map(part => {
        if (part.kind === 'text') {
          return (
            <div className="narrative-journal-note" key={part.id}>
              <Markdown>{part.text}</Markdown>
            </div>
          );
        }
        if (part.kind === 'compaction') {
          return <ThreadCompaction key={part.id} manual={part.manual}
            status={part.status === 'running' && !isStreaming ? 'pending' : part.status} />;
        }
        const open = openIds.includes(part.id);
        const first = part.steps[0];
        if (isSubagentStep(first)) {
          return <DirectSubagentRun key={part.id} steps={part.steps} open={open} isStreaming={isStreaming}
            onToggle={() => toggle(part.id)} renderTool={step =>
              <ToolStepRow key={step.id} step={step} isStreaming={isStreaming} cwd={cwd} />} />;
        }
        if (part.steps.length === 1 && first.kind === 'tool') {
          const display = parseRoomToolDisplay(first, isStreaming && first.status === 'running', cwd);
          if (display.filePath && (display.icon === 'read' || display.icon === 'edit' || display.preview?.kind === 'read')) {
            return <ul key={part.id} className="narrative-flat-list">
              <ToolStepRow step={first} isStreaming={isStreaming} cwd={cwd}
                standalone={{ open, onToggle: () => toggleStandalone(part.id) }} />
            </ul>;
          }
        }
        // Standalone thoughts stay out of live narration but can be opened in history.
        if (!folded && hasNotes && !part.tools && !open && !standalone?.has(part.id)) return null;
        if (part.steps.length === 1 && first.kind === 'thinking') {
          return (
            <ul className="narrative-flat-list" key={part.id}>
              <ThinkingStepRow step={first} isLive={isStreaming && !hasText && part === parts.at(-1)}
                expanded={open} onToggle={() => toggleStandalone(part.id)} />
            </ul>
          );
        }
        return <Fragment key={part.id}>
          {part === target && activity && stageOwner && <ActivityStageSlot {...stageOwner} calls={activity.calls} />}
          <WorkRun run={part} open={open} onToggle={() => toggle(part.id)}
            isStreaming={isStreaming && part === parts.at(-1)} cwd={cwd} />
        </Fragment>;
      })}
    </section>
  );
  if (!folded) return stream;
  const count = runs.reduce((n, run) => n + run.tools, 0);
  const failed = runs.reduce((n, run) => n + run.failed, 0) +
    parts.filter(part => part.kind === 'compaction' && part.status === 'failed').length;
  if (activity) return <div className="thread-work-history">
    <InteractionReceipt history={activity} failed={failed} duration={formatTurnDuration(durationMs)}
      expanded={receiptOpen} controls={receiptId} onToggle={() => {
        if (!receiptOpen) {
          // One click exposes the actual actions, even in a mixed execution journal.
          setOpenIds(runs.filter(run => run.steps.some(step =>
            step.kind === 'tool' && interactionAction(step.name))).map(run => run.id));
        }
        setReceiptOpen(value => !value);
      }} />
    <Disclosure id={receiptId} open={receiptOpen}>{stream}</Disclosure>
  </div>;
  const duration = durationMs && durationMs > 0 ? formatDurationMs(durationMs) : '';
  const calls = count > 0 ? `${count} 次工具调用` : '';
  const stats = [calls, failed > 0 && `${failed} 次失败`, duration && `耗时 ${duration}`].filter(Boolean).join(' · ');
  return <details className="thread-work-history" onToggle={event => {
    const panel = event.currentTarget;
    if (!panel.open && openIds.length) {
      afterDisclosureResize(panel, () => {
        if (panel.isConnected && !panel.open) setOpenIds([]);
      });
    }
  }}>
    <summary className="thread-disclosure" title={stats || undefined}
      aria-label={stats ? `执行过程，${stats}` : '执行过程'}>
      <span className="thread-work-duration">{formatTurnDuration(durationMs) || '执行过程'}</span>
      {failed > 0 && <span className="thread-disclosure-failure"><CircleX aria-hidden />{failed}</span>}
      <ChevronRight aria-hidden />
    </summary>
    {stream}
  </details>;
}
