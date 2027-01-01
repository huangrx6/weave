import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Eraser,
  MessageSquarePlus,
  MoreHorizontal,
  Play,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  TriangleAlert,
  X,
} from 'lucide-react';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { TerminalEvent, TerminalSessionStatus } from '../../types/runtime-panel-types';
import type { RemoteHostFingerprintChallenge } from '../../types/remote-hosts';
import { FingerprintConfirmDialog } from '../remote-hosts/FingerprintConfirmDialog';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { errorText } from '../../shared/lib/error-text';
import { formatShortcut, resolvePlatform } from '../../shared/lib/shortcuts';
import { shortenHomePath } from '../../shared/lib/workspace-path';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { TerminalPasteDialog } from './TerminalPasteDialog';
import { registerDictationTarget } from '../../shared/lib/dictation/target-router';
import { restoreTerminalReplay } from './terminal-replay';
import {
  composeTerminalColors,
  customThemeCssVariables,
  isBuiltinTerminalTheme,
  isTerminalTheme,
  normalizeHexColor,
  studioTerminalTheme,
  terminalTheme as themedTerminal,
  type TerminalBackgroundMode,
} from './terminal-themes';
import {
  CommandTracker,
  commandFailed,
  commandLineRange,
  formatTerminalSnippetForChat,
  lastCompletedCommand,
  lastFailedCommand,
  parseOsc133,
  type CommandMark,
} from './terminal-commands';
import type {
  CustomTerminalTheme,
  TerminalBellStyle,
  TerminalContrastMode,
  TerminalCursorStyle,
  TerminalGpuAcceleration,
  TerminalMacOptionMode,
  TerminalPadding,
  TerminalRightClickBehavior,
} from '../../shared/lib/preferences';
import {
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  needsPasteConfirm,
  parseTerminalLink,
  shellQuotePath,
  stepTerminalFontSize,
  terminalKeyIntent,
  terminalTabTitle,
  type TerminalLinkTarget,
} from './terminal-actions';
import './styles/terminal-panel.css';

const MAX_PENDING_EVENTS = 256;
const MAX_PENDING_CHARS = 1_000_000;
const MAX_FIT_RETRIES = 4;
const MAX_PTY_WRITE_CHARS = 64 * 1024;
// A prompt needs no GPU context. Promote busy terminals once per foreground visit.
const AUTO_WEBGL_CHARS = 4096;

function shortShellName(raw: string): string {
  const clean = raw.trim();
  if (!clean) return 'shell';
  const normalized = clean.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  const base = parts[parts.length - 1] || clean;
  return base.replace(/\.exe$/i, '') || base;
}

function splitDisplayPath(raw: string): { prefix: string; leaf: string; full: string } {
  const shortened = shortenHomePath(raw.trim());
  if (!shortened || shortened === '/' || shortened === '~') {
    return { prefix: '', leaf: shortened, full: shortened };
  }
  const trimmed = shortened.replace(/[\\/]+$/, '');
  const sepIndex = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (sepIndex < 0) return { prefix: '', leaf: trimmed, full: shortened };
  return {
    prefix: trimmed.slice(0, sepIndex + 1),
    leaf: trimmed.slice(sepIndex + 1),
    full: shortened,
  };
}

function terminalFontFamily() {
  // Symbols precede the generic monospace fallback, which otherwise swallows
  // private-use Nerd Font characters as missing-glyph boxes on macOS.
  return `"Studio Terminal Symbols", ${token('--mono')}`;
}

function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function decodeTerminalCwd(payload: string): string | null {
  const value = typeof payload === 'string' ? payload.trim() : '';
  const match = /^file:\/\/[^/]*(\/.*)$/u.exec(value);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function terminalColorOptions(appearance: TerminalAppearance, host: HTMLElement) {
  const baseTheme = studioTerminalTheme();
  const preset = themedTerminal(appearance.themeId, appearance.customThemes);
  const backgroundMode = appearance.backgroundMode ?? 'theme';
  const readsHostContrast = backgroundMode === 'theme' || (!preset && backgroundMode === 'system');
  const baseMinimumContrast = readsHostContrast
    ? (Number(getComputedStyle(host).getPropertyValue('--terminal-minimum-contrast')) || 1)
    : 1;
  const { theme, minimumContrastRatio } = composeTerminalColors({
    theme: preset,
    baseTheme,
    backgroundMode,
    customBackground: appearance.customBackground ?? '',
    baseMinimumContrast,
    contrastMode: appearance.contrastMode ?? 'auto',
    contrastRatio: appearance.contrastRatio ?? 4.5,
  });
  return {
    theme,
    // Also applies to 256-color and truecolor output supplied by the shell.
    minimumContrastRatio,
  };
}

function applyTerminalColorOptions(term: Terminal, appearance: TerminalAppearance, host: HTMLElement) {
  const colorOptions = terminalColorOptions(appearance, host);
  term.options.minimumContrastRatio = colorOptions.minimumContrastRatio;
  term.options.theme = colorOptions.theme;
  // WebGL renderer caches colored glyph cells in a texture atlas keyed without
  // theme identity; clear it whenever theme or contrast changes.
  (term as Terminal & { clearTextureAtlas?: () => void }).clearTextureAtlas?.();
}

/**
 * 把输出里的 `path:line` 变成可点链接。
 *
 * URL 由 WebLinksAddon 负责；这个 provider 只认文件路径，在所属会话的内容标签页打开。
 * 坐标是 1-based 的列号，和 `buffer.getLine` 的 0-based 行号差一。
 */
function registerFileLinks(term: Terminal, open: (target: TerminalLinkTarget) => void) {
  return term.registerLinkProvider({
    provideLinks(row, callback) {
      const line = term.buffer.active.getLine(row - 1);
      const text = line?.translateToString(true) ?? '';
      // 含 URL 的行整行交给 WebLinksAddon，避免把 https://host/a 的路径段
      // 也注册成文件链接。
      if (!text || /https?:\/\//iu.test(text)) { callback(undefined); return; }
      const links = [...text.matchAll(/(?:\/|[A-Za-z]:[\\/]|[A-Za-z0-9_.~@-]+[\\/])[A-Za-z0-9_.~@-]+(?:[\\/][A-Za-z0-9_.~@-]+)*(?::\d+(?::\d+)?)?/gu)]
        .map((match) => {
          const target = parseTerminalLink(match[0]);
          if (!target || target.kind !== 'file') return null;
          const start = (match.index ?? 0) + 1;
          return {
            text: match[0],
            range: { start: { x: start, y: row }, end: { x: start + match[0].length - 1, y: row } },
            activate: () => open(target),
          };
        })
        .filter((link): link is NonNullable<typeof link> => link !== null);
      callback(links.length > 0 ? links : undefined);
    },
  });
}

/** 终端外观：主题、字体、排版、渲染加速与光标。全部来自偏好，改动即时生效。 */
export type TerminalAppearance = {
  fontSize: number;
  fontFamily: string;
  lineHeight: number;
  cursorStyle: TerminalCursorStyle;
  cursorBlink?: boolean;
  letterSpacing?: number;
  padding?: TerminalPadding;
  themeId: string;
  customThemes?: Record<string, CustomTerminalTheme>;
  backgroundMode?: TerminalBackgroundMode;
  customBackground?: string;
  gpuAcceleration?: TerminalGpuAcceleration;
  contrastMode?: TerminalContrastMode;
  contrastRatio?: number;
  fontLigatures?: boolean;
};

/** 终端交互与启动行为偏好。 */
export type TerminalBehavior = {
  copyOnSelect?: boolean;
  rightClickBehavior?: TerminalRightClickBehavior;
  macOptionIsMeta?: boolean;
  macOptionMode?: TerminalMacOptionMode;
  confirmMultiLinePaste?: boolean;
  scrollback?: number;
  scrollSensitivity?: number;
  fastScrollSensitivity?: number;
  smoothScrollDuration?: number;
  scrollOnUserInput?: boolean;
  focusFollowsMouse?: boolean;
  allowOsc52Clipboard?: boolean;
  wordSeparator?: string;
  bellStyle?: TerminalBellStyle;
  shellPath?: string;
  shellArgs?: string;
  envVars?: Record<string, string>;
};

function resolveMacOptionMetaFlag(behavior: TerminalBehavior): boolean {
  const mode = behavior.macOptionMode;
  if (mode === 'off') return false;
  if (mode === 'left' || mode === 'right') return false;
  if (mode === 'both' || mode === 'auto') return true;
  return behavior.macOptionIsMeta ?? true;
}

function decodeOsc52Text(payload: string): string | null {
  const sep = payload.indexOf(';');
  if (sep < 0) return null;
  const data = payload.slice(sep + 1).trim();
  // Never respond to OSC 52 clipboard read queries ('?') for security.
  if (!data || data === '?' || data.length > 1_400_000) return null;
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

export type WorkspaceScriptItem = {
  name: string;
  command: string;
  detail: string;
  source: 'package.json' | 'Makefile' | 'thread';
};

export type TerminalTransport = {
  create: (request: {
    id: string;
    cwd: string;
    remoteHostId?: string;
    cols: number;
    rows: number;
    shellIntegration?: boolean;
    shell?: string;
    shellArgs?: string;
    env?: Record<string, string>;
  }) => ReturnType<typeof window.piApi.terminalCreate>;
  write: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => void;
  subscribe: (listener: (event: TerminalEvent) => void) => () => void;
  detach?: (id: string) => void;
  /** 允许顺序递增但合并序号的传输层（如线程终端），避免批处理合并误报同步中断。 */
  relaxedSequence?: boolean;
};

function readBufferLines(term: Terminal, start: number, end: number): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let row = start; row <= end; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    lines.push(line.translateToString(true));
  }
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join('\n');
}

function playBellTone() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.09);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.095);
    osc.onended = () => { void ctx.close().catch(() => {}); };
  } catch {
    // 音频上下文不可用时静默忽略
  }
}

function fontFamilyOf(custom: string) {
  // Symbols 必须排在最前面，否则 Nerd Font 私有区字符会被通用等宽字体吞成方块。
  return custom
    ? `"Studio Terminal Symbols", "${custom.replaceAll('"', '')}", ${token('--mono')}`
    : terminalFontFamily();
}

export function TerminalPanel({
  id,
  cwd,
  remoteHostId,
  transport,
  appearance,
  behavior,
  shellIntegration,
  onFontSizeChange,
  onNewTerminal,
  newTerminalShortcut = 'Mod+T',
  onRestartTerminal,
  active = true,
  keepRenderer = active,
  focusRef,
  onOpenFile,
  onOpenUrl,
  onTitle,
  onShell,
  onSendToChat,
  onOpenSettings,
  extraScripts,
  toolbarBadge,
  toolbarHint,
  toolbarActions,
  compactToolbar = false,
  extraMenuActions,
  statusLabel,
  className,
  headerPortalTarget,
  suppressInlineToolbar = false,
}: {
  id: string;
  cwd: string;
  remoteHostId?: string;
  transport?: TerminalTransport;
  appearance: TerminalAppearance;
  behavior?: TerminalBehavior;
  shellIntegration: boolean;
  onFontSizeChange: (size: number) => void;
  onNewTerminal?: () => void;
  newTerminalShortcut?: string;
  onRestartTerminal?: () => void;
  active?: boolean;
  keepRenderer?: boolean;
  focusRef?: Ref<() => void>;
  onOpenFile?: (path: string) => void;
  onOpenUrl?: (url: string) => void;
  onTitle?: (title: string) => void;
  onShell?: (name: string, cwd: string) => void;
  onSendToChat?: (text: string, submit: boolean) => void;
  onOpenSettings?: () => void;
  extraScripts?: WorkspaceScriptItem[];
  toolbarBadge?: ReactNode;
  toolbarHint?: string;
  toolbarActions?: ReactNode;
  compactToolbar?: boolean;
  extraMenuActions?: MenuAction[];
  statusLabel?: string;
  className?: string;
  headerPortalTarget?: HTMLElement | null;
  suppressInlineToolbar?: boolean;
}) {
  const fontSize = appearance.fontSize;
  const hostRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const focusTerminal = useCallback(() => terminalRef.current?.focus(), []);
  useImperativeHandle(focusRef, () => focusTerminal, [focusTerminal]);
  const searchRef = useRef<SearchAddon | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const applyAppearanceRef = useRef<(() => void) | null>(null);
  const updateRendererRef = useRef<((visible: boolean) => void) | null>(null);
  const resumeActiveRef = useRef<(() => void) | null>(null);
  const serializeRef = useRef<SerializeAddon | null>(null);
  const commandsRef = useRef(new CommandTracker());
  const commandMarksRef = useRef<Array<{ decoration?: { dispose: () => void } }>>([]);
  const commandCursorRef = useRef<number | null>(null);
  const commandNavigationTargetRef = useRef<number | null>(null);
  const [connecting, setConnecting] = useState(true);
  const [showConnecting, setShowConnecting] = useState(false);
  useEffect(() => {
    if (!compactToolbar || !connecting) {
      setShowConnecting(false);
      return;
    }
    const timer = window.setTimeout(() => setShowConnecting(true), 180);
    return () => window.clearTimeout(timer);
  }, [compactToolbar, connecting]);
  const [status, setStatus] = useState<TerminalSessionStatus>('running');
  const [exitCode, setExitCode] = useState<number | undefined>();
  const [shell, setShell] = useState('');
  const [workingDirectory, setWorkingDirectory] = useState(cwd);
  const [copiedCwd, setCopiedCwd] = useState(false);
  const copiedCwdTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>();
  useEffect(() => () => {
    if (copiedCwdTimerRef.current) clearTimeout(copiedCwdTimerRef.current);
  }, []);
  const copyWorkingDirectory = useCallback(() => {
    const text = workingDirectory.trim();
    if (!text) return;
    const markCopied = () => {
      setCopiedCwd(true);
      if (copiedCwdTimerRef.current) clearTimeout(copiedCwdTimerRef.current);
      copiedCwdTimerRef.current = setTimeout(() => setCopiedCwd(false), 1600);
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(markCopied).catch(() => {});
      return;
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      markCopied();
    } catch { /* ignore */ }
  }, [workingDirectory]);
  const [error, setError] = useState<string | null>(null);
  const [fingerprintChallenge, setFingerprintChallenge] = useState<RemoteHostFingerprintChallenge | null>(null);
  const [fontWarning, setFontWarning] = useState(false);
  const [historyTruncated, setHistoryTruncated] = useState(false);
  const [retryRevision, setRetryRevision] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchWholeWord, setSearchWholeWord] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [pendingPaste, setPendingPaste] = useState<{ text: string; target: Terminal } | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState({ index: -1, count: 0 });
  const [failedCommands, setFailedCommands] = useState(0);
  const [commandCount, setCommandCount] = useState(0);
  const [hasSelection, setHasSelection] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [dragActive, setDragActive] = useState(false);
  const [bellFlashing, setBellFlashing] = useState(false);
  const bellTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>();
  const [workspaceScripts, setWorkspaceScripts] = useState<WorkspaceScriptItem[]>([]);
  const [scriptsMenu, setScriptsMenu] = useState<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [moreMenu, setMoreMenu] = useState<{ anchor: HTMLButtonElement; page?: 'scripts' | 'output' } | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  // 链接与偏好会随组件重建，用 ref 让 xterm 的回调始终读到最新实现。
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;
  const onOpenUrlRef = useRef(onOpenUrl);
  onOpenUrlRef.current = onOpenUrl;
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;
  const onShellRef = useRef(onShell);
  onShellRef.current = onShell;
  useEffect(() => {
    if (shell) onShellRef.current?.(shortShellName(shell), workingDirectory);
  }, [shell, workingDirectory]);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const behaviorRef = useRef<TerminalBehavior>(behavior ?? {});
  behaviorRef.current = behavior ?? {};
  // 只由外观 effect 更新：首次挂载不算「变化」，避免白白重绘一次。
  const appliedAppearanceRef = useRef(appearance);
  const appliedBehaviorRef = useRef<TerminalBehavior>(behavior ?? {});

  useEffect(() => () => {
    if (bellTimerRef.current !== undefined) clearTimeout(bellTimerRef.current);
  }, []);

  useEffect(() => {
    // The script menu can wait. Let PTY creation go first on the main process.
    if (connecting) return;
    let live = true;
    const loader = window.piApi?.terminalWorkspaceScripts;
    if (typeof loader !== 'function' || !workingDirectory) {
      setWorkspaceScripts([]);
      return () => { live = false; };
    }
    void loader({ cwd: workingDirectory })
      .then((res) => {
        if (!live) return;
        setWorkspaceScripts(Array.isArray(res?.scripts) ? res.scripts : []);
      })
      .catch(() => {
        if (live) setWorkspaceScripts([]);
      });
    return () => { live = false; };
  }, [workingDirectory, connecting]);

  const openLink = useCallback((target: TerminalLinkTarget) => {
    if (target.kind === 'url') { onOpenUrlRef.current?.(target.url); return; }
    onOpenFileRef.current?.(target.line ? `${target.path}:${target.line}` : target.path);
  }, []);

  const writeToPty = useCallback((data: string) => {
    const write = transportRef.current?.write ?? window.piApi.terminalWrite;
    // xterm emits a bracketed paste in one onData event. The PTY accepts 64 Ki
    // UTF-16 code units per write; keep supplementary characters in one chunk.
    while (data.length > MAX_PTY_WRITE_CHARS) {
      let end = MAX_PTY_WRITE_CHARS;
      if (data.codePointAt(end - 1)! > 0xffff) end--;
      write(id, data.slice(0, end));
      data = data.slice(end);
    }
    write(id, data);
  }, [id]);

  const interrupt = useCallback(() => {
    if (status !== 'running' || error) return;
    writeToPty('\u0003');
    terminalRef.current?.focus();
  }, [error, status, writeToPty]);

  const running = !connecting && status === 'running' && !error;
  const pasteText = useCallback((text: string) => {
    const term = terminalRef.current;
    if (!text || !term || !running || !activeRef.current) return;
    setPasteNotice(null);
    // 也覆盖从菜单发起的粘贴，让原生弹框关闭时把焦点还给这个终端。
    term.focus();
    const shouldConfirm = behaviorRef.current.confirmMultiLinePaste !== false;
    if (shouldConfirm && needsPasteConfirm(text)) setPendingPaste({ text, target: term });
    else term.paste(text);
  }, [running]);

  useEffect(() => (typeof registerDictationTarget === 'function'
    ? registerDictationTarget(hostRef.current, {
      kind: 'terminal',
      insert(text) {
        if (!running || !activeRef.current || !terminalRef.current) return { inserted: false };
        pasteText(text);
        return { inserted: true };
      },
    })
    : undefined), [pasteText, running]);

  const readClipboardText = useCallback(async () => {
    const nativeRead = window.piApi?.readClipboardText;
    if (typeof nativeRead === 'function') {
      return nativeRead();
    }
    return navigator.clipboard.readText();
  }, []);

  const writeClipboardText = useCallback(async (text: string) => {
    const nativeWrite = window.piApi?.writeClipboardText;
    if (typeof nativeWrite === 'function') {
      await nativeWrite(text);
      return;
    }
    await navigator.clipboard.writeText(text);
  }, []);

  const pasteFromClipboard = useCallback(async () => {
    const target = terminalRef.current;
    try {
      const text = await readClipboardText();
      if (target !== terminalRef.current || document.querySelector('dialog[open]')) return;
      pasteText(text);
    } catch (cause) {
      if (target !== terminalRef.current || !activeRef.current) return;
      // 剪贴板权限失败不代表 PTY 断了；保留终端可用，并给出局部提示。
      setPasteNotice(`无法读取剪贴板：${errorText(cause)}`);
    }
  }, [pasteText, readClipboardText]);

  /** 把缓冲区里的全部输出（含回看）复制成纯文本。 */
  const copyAllOutput = useCallback(async () => {
    const serialized = serializeRef.current?.serialize({ scrollback: 100_000 }) ?? '';
    if (!serialized.trim()) return;
    try { await writeClipboardText(serialized); } catch { /* 剪贴板不可用时静默 */ }
  }, [writeClipboardText]);

  /** 复制最近一条已完成命令的输出块（需开启 Shell 集成）。 */
  const copyLastCommandOutput = useCallback(async () => {
    const term = terminalRef.current;
    const last = lastCompletedCommand(commandsRef.current.list());
    if (!term || !last) return;
    const range = commandLineRange(last, term.buffer.active.length);
    if (!range) return;
    const text = readBufferLines(term, range.start, range.end);
    if (!text.trim()) return;
    try { await writeClipboardText(text); } catch { /* 剪贴板不可用时静默 */ }
  }, [writeClipboardText]);

  /** 导出当前终端缓冲区的纯文本日志到本地文件。 */
  const exportTerminalLog = useCallback(async () => {
    const term = terminalRef.current;
    const exporter = window.piApi?.terminalExportLog;
    if (!term || typeof exporter !== 'function') return;
    const text = readBufferLines(term, 0, Math.max(0, term.buffer.active.length - 1));
    if (!text.trim()) {
      setPasteNotice('当前终端没有可导出的输出。');
      return;
    }
    try {
      const res = await exporter({ content: text, cwd: workingDirectory });
      if (res?.ok && res.path) setPasteNotice(`已导出终端日志到 ${res.path}`);
    } catch (cause) {
      setPasteNotice(`导出日志失败：${errorText(cause)}`);
    }
  }, [workingDirectory]);

  /** 将当前选中文本发往对话输入框，或直接让 AI 解释/修复。 */
  const sendSelectionToChat = useCallback((mode: 'attach' | 'explain') => {
    if (!onSendToChat) return;
    const selection = terminalRef.current?.getSelection() ?? '';
    const prompt = formatTerminalSnippetForChat({ cwd: workingDirectory, output: selection, mode });
    if (!prompt) return;
    onSendToChat(prompt, mode === 'explain');
  }, [onSendToChat, workingDirectory]);

  /** 提取最近一条失败命令的完整输出并交给 AI 排查。 */
  const diagnoseLastFailedCommand = useCallback(() => {
    const term = terminalRef.current;
    if (!term || !onSendToChat) return;
    const target = lastFailedCommand(commandsRef.current.list());
    let text = '';
    let code: number | undefined;
    if (target) {
      code = target.exitCode;
      const range = commandLineRange(target, term.buffer.active.length);
      if (range) text = readBufferLines(term, range.start, range.end);
    }
    if (!text.trim()) {
      const total = term.buffer.active.length;
      text = readBufferLines(term, Math.max(0, total - 80), Math.max(0, total - 1));
    }
    const prompt = formatTerminalSnippetForChat({
      cwd: workingDirectory,
      output: text,
      exitCode: code,
      mode: 'diagnose',
    });
    if (prompt) onSendToChat(prompt, true);
  }, [onSendToChat, workingDirectory]);

  const runWorkspaceScript = useCallback((command: string) => {
    if (!running || !command) return;
    writeToPty(`${command}\r`);
    terminalRef.current?.focus();
  }, [running, writeToPty]);

  const copySelection = useCallback(async () => {
    const selection = terminalRef.current?.getSelection() ?? '';
    if (!selection) return false;
    try {
      await writeClipboardText(selection);
      return true;
    } catch {
      return false;
    }
  }, [writeClipboardText]);

  const clearScreen = useCallback(() => {
    const term = terminalRef.current;
    if (!term) return;
    term.clear();
    commandsRef.current.reset();
    commandCursorRef.current = null;
    commandNavigationTargetRef.current = null;
    for (const entry of commandMarksRef.current) entry.decoration?.dispose();
    commandMarksRef.current = [];
    setCommandCount(0);
    setFailedCommands(0);
    term.focus();
  }, []);

  const scrollToBottom = useCallback(() => {
    const term = terminalRef.current;
    if (!term) return;
    term.scrollToBottom();
    setIsAtBottom(true);
    term.focus();
  }, []);

  /** 在命令之间跳转：以视口顶部为参照，和 shell 集成的标记对齐。 */
  const jumpCommand = useCallback((direction: -1 | 1) => {
    const term = terminalRef.current;
    if (!term) return;
    const marks = commandsRef.current.list();
    if (marks.length === 0) return;
    const currentRow = term.buffer.active.viewportY;
    const viewportEnd = currentRow + Math.max(1, term.rows - 1);
    let index = commandCursorRef.current;
    if (index === null || !marks[index]) {
      if (direction === -1) {
        const firstVisible = marks.findIndex(mark => mark.row >= currentRow && mark.row <= viewportEnd);
        index = firstVisible >= 0
          ? firstVisible - 1
          : marks.reduce((last, mark, markIndex) => mark.row < currentRow ? markIndex : last, -1);
      } else {
        const lastVisible = marks.reduce((last, mark, markIndex) => mark.row >= currentRow && mark.row <= viewportEnd ? markIndex : last, -1);
        index = lastVisible >= 0
          ? lastVisible + 1
          : marks.findIndex(mark => mark.row > viewportEnd);
      }
    } else index += direction;
    if (index < 0 || index >= marks.length) return;
    const target = marks[index];
    commandCursorRef.current = index;
    commandNavigationTargetRef.current = Math.max(0, target.row - 2);
    term.scrollToLine(Math.max(0, target.row - 2));
    term.focus();
  }, []);

  /** 跳到最近一条失败命令；没有失败就什么都不做。 */
  const jumpToFailure = useCallback(() => {
    const term = terminalRef.current;
    const target = lastFailedCommand(commandsRef.current.list());
    if (!term || !target) return;
    term.scrollToLine(Math.max(0, target.row - 2));
    term.focus();
  }, []);

  const zoom = useCallback((direction: 1 | -1) => {
    const next = stepTerminalFontSize(fontSize, direction);
    if (next !== fontSize) onFontSizeChange(next);
  }, [fontSize, onFontSizeChange]);

  const openSearch = useCallback(() => {
    const selection = terminalRef.current?.getSelection() ?? '';
    if (selection && !selection.includes('\n')) setSearchQuery(selection);
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.select());
  }, []);

  const reconnect = useCallback(() => {
    if (status === 'exited') {
      if (onRestartTerminal) onRestartTerminal();
      else setRetryRevision((value) => value + 1);
      return;
    }
    setRetryRevision((value) => value + 1);
  }, [onRestartTerminal, status]);

  const commandNavigationHint = !shellIntegration ? '（需开启 Shell 集成）' : commandCount === 0 ? '（暂无命令）' : '';
  const commandNavigationDisabled = !shellIntegration || commandCount === 0;
  const selectionActions: MenuAction[] = [
    { label: '复制', disabled: !hasSelection, run: () => { void copySelection(); } },
    { label: '粘贴', disabled: !running, run: () => { void pasteFromClipboard(); } },
    { label: '全选', run: () => { terminalRef.current?.selectAll(); } },
    ...(onSendToChat ? [
      { label: '发送选中内容到对话', disabled: !hasSelection, dividerBefore: true, run: () => sendSelectionToChat('attach') },
      { label: '让 AI 解释选中内容', disabled: !hasSelection, run: () => sendSelectionToChat('explain') },
      { label: '让 AI 排查最近失败命令', disabled: failedCommands === 0, run: diagnoseLastFailedCommand },
    ] : []),
    { label: `复制最近命令输出${commandNavigationHint}`, disabled: commandNavigationDisabled, dividerBefore: true, run: () => { void copyLastCommandOutput(); } },
    { label: '复制全部输出', run: () => { void copyAllOutput(); } },
    { label: '导出终端日志…', run: () => { void exportTerminalLog(); } },
  ];
  const controlActions: MenuAction[] = [
    { label: '清屏', dividerBefore: true, run: clearScreen },
    { label: '搜索', run: openSearch },
    { label: '中断当前命令', disabled: status !== 'running' || Boolean(error), run: interrupt },
  ];
  const outputActions: MenuAction[] = [
    { label: '跳到最新', run: scrollToBottom },
    { label: `上一条命令${commandNavigationHint}`, disabled: commandNavigationDisabled, run: () => jumpCommand(-1) },
    { label: `下一条命令${commandNavigationHint}`, disabled: commandNavigationDisabled, run: () => jumpCommand(1) },
    { label: fontSize >= MAX_TERMINAL_FONT_SIZE ? '放大（已最大）' : '放大字号', dividerBefore: true, disabled: fontSize >= MAX_TERMINAL_FONT_SIZE, run: () => zoom(1) },
    { label: fontSize <= MIN_TERMINAL_FONT_SIZE ? '缩小（已最小）' : '缩小字号', disabled: fontSize <= MIN_TERMINAL_FONT_SIZE, run: () => zoom(-1) },
  ];
  const sessionActions: MenuAction[] = [
    ...(!compactToolbar || !statusLabel ? [{ label: status === 'exited' ? '重启终端' : '重新连接', disabled: connecting, dividerBefore: compactToolbar, run: reconnect }] : []),
    ...(onOpenSettings ? [{ label: '终端设置…', dividerBefore: true, run: onOpenSettings }] : []),
    ...(extraMenuActions ?? []),
  ];
  const menuActions = [...selectionActions, ...controlActions, ...outputActions, ...sessionActions];

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let ready = false;
    let failed = false;
    let restoring = false;
    let fitPending = false;
    let lastSize = '';
    const measurable = () => !document.hidden && activeRef.current && host.isConnected && host.clientWidth > 0 && host.clientHeight > 0;
    let appearanceDirty = !measurable();
    let mayFocus = active;
    setConnecting(true);
    setError(null);
    setExitCode(undefined);
    setShell('');
    setWorkingDirectory(cwd);
    setFontWarning(false);
    setHistoryTruncated(false);
    commandCursorRef.current = null;
    commandNavigationTargetRef.current = null;
    setCommandCount(0);
    setPendingPaste(null);
    setPasteNotice(null);
    setHasSelection(false);
    setIsAtBottom(true);
    setDragActive(false);
    let restoredSequence = 0;
    let frame = 0;
    const pending: TerminalEvent[] = [];
    let pendingChars = 0;
    let droppedSequence = 0;
    const term = new Terminal({
      // Unicode11 的宽度表属于 xterm 的 proposed API，终端需要它来对齐
      // emoji 与中日韩宽字符；其余 proposed 能力这里没有使用。
      allowProposedApi: true,
      allowTransparency: false,
      convertEol: false,
      cursorBlink: appearanceRef.current.cursorBlink ?? true,
      cursorInactiveStyle: 'outline',
      cursorStyle: appearanceRef.current.cursorStyle,
      // macOS Option 键模式（自动 / 两个键 / 左键 / 右键 / 关）。
      macOptionIsMeta: resolveMacOptionMetaFlag(behaviorRef.current),
      fastScrollSensitivity: behaviorRef.current.fastScrollSensitivity ?? 5,
      scrollSensitivity: behaviorRef.current.scrollSensitivity ?? 1,
      smoothScrollDuration: behaviorRef.current.smoothScrollDuration ?? 0,
      ...(behaviorRef.current.wordSeparator ? { wordSeparator: behaviorRef.current.wordSeparator } : {}),
      fontFamily: fontFamilyOf(appearanceRef.current.fontFamily),
      fontSize,
      lineHeight: appearanceRef.current.lineHeight,
      letterSpacing: appearanceRef.current.letterSpacing ?? 0,
      scrollback: behaviorRef.current.scrollback ?? 10_000,
      ...terminalColorOptions(appearanceRef.current, host),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);
    const searchResults = search.onDidChangeResults(({ resultIndex, resultCount }) => {
      setSearchHits({ index: resultIndex, count: resultCount });
    });
    const unicode = new Unicode11Addon();
    term.loadAddon(unicode);
    term.unicode.activeVersion = '11';
    term.loadAddon(new WebLinksAddon((event, uri) => {
      event.preventDefault();
      openLink({ kind: 'url', url: uri });
    }));
    // OSC 8：`ls --hyperlink` 与不少 CLI 用超链接包住文件名，明文里看不到 URL。
    term.options.linkHandler = {
      activate: (event, text) => {
        event.preventDefault();
        const target = parseTerminalLink(text);
        if (target) openLink(target);
      },
    };
    // shell 集成：解析 OSC 133，记录每条命令的行号与退出码。
    const tracker = new CommandTracker();
    commandsRef.current = tracker;
    const commandMarks: { mark: CommandMark; decoration?: { dispose: () => void } }[] = [];
    commandMarksRef.current = commandMarks;
    const oscSubscription = term.parser.registerOscHandler(133, (payload) => {
      const event = parseOsc133(payload);
      if (!event) return false;
      if (event.type === 'command-start') tracker.start(term.buffer.active.baseY + term.buffer.active.cursorY);
      if (event.type === 'command-end') {
        const endRow = term.buffer.active.baseY + term.buffer.active.cursorY;
        const mark = tracker.end(event.exitCode, endRow);
        if (mark) {
          setCommandCount(tracker.list().length);
          setFailedCommands(tracker.failureCount());
          // 失败命令在滚动条上留一个红点，长输出里也能定位。
          if (commandFailed(mark)) {
            const decoration = term.registerDecoration({
              marker: term.registerMarker(mark.row - (term.buffer.active.baseY + term.buffer.active.cursorY)),
              width: 1,
              overviewRulerOptions: { color: token('--error'), position: 'full' },
            });
            if (decoration) commandMarks.push({ mark, decoration });
          }
        }
      }
      return true;
    });
    const cwdSubscription = term.parser.registerOscHandler(7, (payload) => {
      const nextCwd = decodeTerminalCwd(payload);
      if (nextCwd) setWorkingDirectory(nextCwd);
      return true;
    });
    const osc52Subscription = term.parser.registerOscHandler(52, (payload) => {
      if (behaviorRef.current.allowOsc52Clipboard === false) return true;
      const decoded = decodeOsc52Text(payload);
      if (decoded !== null) {
        void writeClipboardText(decoded).catch(() => {});
      }
      return true;
    });
    // Support macOS Left-only / Right-only Option-as-Alt mode dynamically.
    let activeAltLocation = 0;
    term.attachCustomKeyEventHandler((event) => {
      const mode = behaviorRef.current.macOptionMode;
      if (mode === 'left' || mode === 'right') {
        if (event.key === 'Alt') {
          activeAltLocation = event.type === 'keyup' ? 0 : event.location;
        }
        if (event.altKey) {
          const wantLocation = mode === 'left' ? 1 : 2;
          term.options.macOptionIsMeta = activeAltLocation === wantLocation;
        } else {
          term.options.macOptionIsMeta = false;
        }
      }
      return true;
    });
    const serialize = new SerializeAddon();
    term.loadAddon(serialize);
    serializeRef.current = serialize;
    const titleSubscription = term.onTitleChange((title) => {
      onTitleRef.current?.(terminalTabTitle(title, '终端'));
    });
    const fileLinks = registerFileLinks(term, openLink);
    term.open(host);
    // 后台终端仍保留自己的滚动缓冲，但不为每个隐藏标签占一个 WebGL 上下文。
    // 切回标签时再启用 GPU 渲染，避免打开多个终端后上下文耗尽。
    let webgl: WebglAddon | null = null;
    let loadingWebgl = false;
    let wantsWebgl = false;
    let foregroundChars = 0;
    const releaseWebgl = () => {
      if (!webgl) return;
      const previous = webgl;
      webgl = null;
      // Both a tab switch and context loss can recreate the DOM renderer
      // while hidden. It must remeasure glyphs even on an unchanged grid.
      if (!measurable()) appearanceDirty = true;
      try { previous.dispose(); } catch { /* 已经释放 */ }
    };
    const updateRenderer = (visible: boolean) => {
      if (!visible) foregroundChars = 0;
      const gpu = appearanceRef.current.gpuAcceleration ?? 'auto';
      wantsWebgl = visible && (gpu === 'on' || (gpu === 'auto' && foregroundChars >= AUTO_WEBGL_CHARS));
      if (!wantsWebgl) {
        releaseWebgl();
        return;
      }
      if (!ready || webgl || loadingWebgl || disposed || !measurable()) return;
      loadingWebgl = true;
      void import('@xterm/addon-webgl').then(({ WebglAddon }) => {
        if (!wantsWebgl || disposed || failed || !measurable()) return;
        const next = new WebglAddon();
        next.onContextLoss(() => {
          if (webgl === next) releaseWebgl();
        });
        term.loadAddon(next);
        webgl = next;
      }).catch(() => {
        // 没有 GPU 就继续用 DOM 渲染器
      }).finally(() => { loadingWebgl = false; });
    };
    updateRendererRef.current = updateRenderer;
    terminalRef.current = term;
    searchRef.current = search;
    const fitTerminal = () => {
      frame = 0;
      if (disposed || restoring || !measurable()) return;
      // Most tab switches keep the same grid. No resize means no need to
      // enqueue an empty write behind a potentially large output backlog.
      if (ready && lastSize === `${term.cols}:${term.rows}`) {
        const proposed = fit.proposeDimensions?.();
        if (proposed?.cols === term.cols && proposed.rows === term.rows) return;
      }
      let fitSequence = restoredSequence;
      let fitRetries = 0;
      const applyFit = () => {
        if (disposed || failed || restoring || !measurable()) { fitPending = false; return; }
        // Output received after the first barrier is queued behind it. Wait for
        // that output too instead of parsing it after this geometry change,
        // bounded so continuous server logs cannot starve resizing forever.
        if (ready && fitSequence !== restoredSequence && fitRetries < MAX_FIT_RETRIES) {
          fitSequence = restoredSequence;
          fitRetries += 1;
          try { term.write('', applyFit); } catch { fitPending = false; }
          return;
        }
        fitPending = false;
        try {
          const proposed = typeof fit.proposeDimensions === 'function' ? fit.proposeDimensions() : undefined;
          if (!proposed || proposed.cols !== term.cols || proposed.rows !== term.rows) {
            fit.fit();
          }
          const size = `${term.cols}:${term.rows}`;
          if (ready && size !== lastSize) {
            lastSize = size;
            (transportRef.current?.resize ?? window.piApi.terminalResize)(id, term.cols, term.rows);
          }
        } catch {
          // A hidden tab has no measurable geometry; the observer retries on show.
        }
      };
      // xterm parses writes asynchronously. Finish already queued output at its
      // old geometry before a user resize or the post-attachment fit changes it.
      if (ready) {
        fitPending = true;
        try { term.write('', applyFit); } catch { fitPending = false; }
      } else applyFit();
    };
    const scheduleFit = () => {
      if (disposed || document.hidden || !activeRef.current || frame || fitPending) return;
      frame = requestAnimationFrame(fitTerminal);
    };
    const applyAppearance = () => {
      if (disposed || !measurable()) {
        appearanceDirty = true;
        return;
      }
      appearanceDirty = false;
      applyTerminalColorOptions(term, appearanceRef.current, host);
      term.options.fontFamily = fontFamilyOf(appearanceRef.current.fontFamily);
      term.options.fontSize = appearanceRef.current.fontSize;
      term.options.lineHeight = appearanceRef.current.lineHeight;
      term.options.letterSpacing = appearanceRef.current.letterSpacing ?? 0;
      term.options.cursorStyle = appearanceRef.current.cursorStyle;
      term.options.cursorBlink = appearanceRef.current.cursorBlink ?? true;
      term.refresh(0, term.rows - 1);
      scheduleFit();
    };
    applyAppearanceRef.current = applyAppearance;
    const backgroundOutput: string[] = [];
    let backgroundChars = 0;
    let backgroundNeedsResync = false;
    let atBottom = true;
    const bufferBackgroundOutput = (output: string) => {
      if (!output || backgroundNeedsResync) return;
      if (backgroundChars + output.length > MAX_PENDING_CHARS) {
        backgroundNeedsResync = true;
        backgroundOutput.length = 0;
        backgroundChars = 0;
        return;
      }
      backgroundOutput.push(output);
      backgroundChars += output.length;
    };
    const failSynchronization = () => {
      failed = true;
      ready = false;
      pending.length = 0;
      pendingChars = 0;
      backgroundOutput.length = 0;
      backgroundChars = 0;
      backgroundNeedsResync = false;
      stopWatchingFocus();
      setConnecting(false);
      setError('终端输出同步中断，请重新连接以恢复最近内容。');
    };
    const enqueueOutput = (output: string) => {
      if (!output || disposed || failed) return;
      // Main-process batching already merges high-frequency PTY chunks. Write
      // immediately so attach/replay and sequence checks stay deterministic.
      if (output.length > MAX_PENDING_CHARS) {
        failSynchronization();
        return;
      }
      try {
        term.write(output);
        if (foregroundChars < AUTO_WEBGL_CHARS) {
          foregroundChars += output.length;
          if (foregroundChars >= AUTO_WEBGL_CHARS) updateRenderer(activeRef.current);
        }
      } catch {
        failSynchronization();
      }
    };
    const resumeActive = () => {
      if (disposed || failed || document.hidden || !activeRef.current) return;
      updateRenderer(true);
      if (backgroundNeedsResync) {
        backgroundNeedsResync = false;
        backgroundOutput.length = 0;
        backgroundChars = 0;
        setRetryRevision((value) => value + 1);
        return;
      }
      if (appearanceDirty) applyAppearance();
      if (backgroundOutput.length > 0) {
        const queued = backgroundOutput.length === 1 ? backgroundOutput[0] : backgroundOutput.join('');
        backgroundOutput.length = 0;
        backgroundChars = 0;
        enqueueOutput(queued);
      }
      scheduleFit();
    };
    resumeActiveRef.current = resumeActive;
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(frame);
        frame = 0;
      } else {
        resumeActive();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // A delayed attachment must not take focus back after the user moves on.
    const onInteraction = (event: Event) => {
      if (!host.contains(event.target as Node)) mayFocus = false;
    };
    const stopWatchingFocus = () => {
      document.removeEventListener('focusin', onInteraction, true);
      document.removeEventListener('pointerdown', onInteraction, true);
      document.removeEventListener('keydown', onInteraction, true);
    };
    document.addEventListener('focusin', onInteraction, true);
    document.addEventListener('pointerdown', onInteraction, true);
    document.addEventListener('keydown', onInteraction, true);
    // The bundled face works offline. Repaint after it loads: xterm may have
    // already painted shell output using the system fallback on first open.
    const symbolFont = '14px "Studio Terminal Symbols"';
    const symbols = '\uf07b\uf15b\ue0b0\udb80\udf7b';
    if (!document.fonts.check?.(symbolFont, symbols)) {
      void document.fonts.load(symbolFont, symbols).then(() => {
        if (!disposed) applyAppearance();
      }).catch(() => {
        // A missing optional symbol face must not block a working shell.
        if (!disposed) setFontWarning(true);
      });
    }
    fitTerminal();

    const applyEvent = (event: TerminalEvent) => {
      if (disposed || failed || event.id !== id) return;
      if (!ready) {
        // The main process owns the bounded replay buffer. Cap events that
        // arrive before terminalCreate() resolves so a noisy PTY cannot grow
        // the renderer queue without a limit.
        if (event.type === 'data') pendingChars += event.data.length;
        pending.push(event);
        while (pending.length > MAX_PENDING_EVENTS || pendingChars > MAX_PENDING_CHARS) {
          const removed = pending.shift();
          if (removed?.type === 'data') {
            pendingChars -= removed.data.length;
            droppedSequence = Math.max(droppedSequence, removed.sequence);
          }
        }
        return;
      }
      if (event.type === 'data') {
        if (event.sequence <= restoredSequence) return;
        const chunks = event.chunks?.length ? event.chunks : [{ sequence: event.sequence, data: event.data }];
        let output = '';
        for (const chunk of chunks) {
          if (chunk.sequence <= restoredSequence) continue;
          // Applying an ANSI continuation after missing output corrupts the
          // screen/parser. Keep the last intact display and offer a fresh attach.
          if (!transportRef.current?.relaxedSequence && chunk.sequence !== restoredSequence + 1) {
            if (output) {
              if (activeRef.current) enqueueOutput(output);
              else bufferBackgroundOutput(output);
            }
            failSynchronization();
            return;
          }
          restoredSequence = chunk.sequence;
          output += chunk.data;
        }
        // Hidden background tabs release WebGL and fall back to DOM rendering;
        // deferring writes avoids background ANSI/DOM work while a dev server runs.
        if (activeRef.current) enqueueOutput(output);
        else bufferBackgroundOutput(output);
      } else {
        setStatus(event.status);
        setExitCode(event.exitCode);
      }
    };
    const subscribe = transportRef.current?.subscribe ?? window.piApi.onTerminalEvent;
    const unsubscribe = subscribe(applyEvent);
    const input = term.onData((data) => {
      if (disposed || !ready) return;
      if (behaviorRef.current.scrollOnUserInput !== false) {
        term.scrollToBottom();
      }
      writeToPty(data);
    });
    const selection = term.onSelectionChange(() => {
      const selected = term.hasSelection();
      setHasSelection(selected);
      if (selected && behaviorRef.current.copyOnSelect) {
        const text = term.getSelection();
        if (text) void writeClipboardText(text).catch(() => {});
      }
    });
    const bell = typeof term.onBell === 'function'
      ? term.onBell(() => {
        if (disposed) return;
        const stageFocused = Boolean(
          document.hasFocus()
          && activeRef.current
          && hostRef.current?.contains(document.activeElement),
        );
        window.piApi?.reportTerminalBell?.({
          terminalId: id,
          title: cwd.split(/[\\/]/).filter(Boolean).pop() || '终端',
          cwd,
          focused: stageFocused,
          hostId: remoteHostId,
        });
        if (!activeRef.current) return;
        const style = behaviorRef.current.bellStyle ?? 'none';
        if (style === 'visual') {
          setBellFlashing(true);
          if (bellTimerRef.current !== undefined) clearTimeout(bellTimerRef.current);
          bellTimerRef.current = setTimeout(() => setBellFlashing(false), 320);
        } else if (style === 'sound') {
          playBellTone();
        }
      })
      : { dispose: () => {} };
    const scroll = typeof term.onScroll === 'function'
      ? term.onScroll(() => {
        const buffer = term.buffer.active;
        const navigationTarget = commandNavigationTargetRef.current;
        if (navigationTarget !== null && Math.abs(buffer.viewportY - navigationTarget) <= 1) {
          commandNavigationTargetRef.current = null;
        } else if (navigationTarget === null) {
          commandCursorRef.current = null;
        }
        const nextAtBottom = buffer.viewportY >= buffer.baseY;
        if (nextAtBottom !== atBottom) {
          atBottom = nextAtBottom;
          setIsAtBottom(nextAtBottom);
        }
      })
      : { dispose: () => {} };
    const resizeObserver = new ResizeObserver(() => {
      if (appearanceDirty) applyAppearance();
      else scheduleFit();
      if (wantsWebgl && !webgl && !loadingWebgl) updateRenderer(activeRef.current);
    });
    resizeObserver.observe(host);
    const appearanceObserver = new MutationObserver(applyAppearance);
    appearanceObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'style'],
    });

    const createTerminal = transportRef.current?.create ?? window.piApi.terminalCreate;
    void createTerminal({
      id,
      cwd,
      remoteHostId,
      cols: term.cols || 90,
      rows: term.rows || 24,
      shellIntegration: remoteHostId ? false : shellIntegration,
      shell: remoteHostId ? undefined : (behaviorRef.current.shellPath || undefined),
      shellArgs: remoteHostId ? undefined : (behaviorRef.current.shellArgs || undefined),
      env: remoteHostId ? undefined : behaviorRef.current.envVars,
    }).then(async (snapshot) => {
      if (disposed) return;
      if (snapshot.fingerprintChallenge) {
        failed = true;
        stopWatchingFocus();
        setConnecting(false);
        setFingerprintChallenge(snapshot.fingerprintChallenge);
        setError(snapshot.errorMessage || snapshot.fingerprintChallenge.message);
        return;
      }
      setFingerprintChallenge(null);
      setShell(snapshot.shell);
      setWorkingDirectory(snapshot.cwd);
      setStatus(snapshot.status);
      setExitCode(snapshot.exitCode);
      if (remoteHostId && snapshot.title) {
        onTitleRef.current?.(snapshot.title);
      }
      // A noisy PTY may overflow the attachment queue. Dropped events are safe
      // only when the authoritative snapshot already includes all of them.
      if (droppedSequence > snapshot.sequence) { failSynchronization(); return; }
      restoredSequence = snapshot.sequence;
      const replay = snapshot.replay;
      // A new, blank PTY already matches the fitted terminal unless the panel
      // changed size during attachment. In that case restore the original size.
      if (replay && snapshot.createdNow && !replay.truncated && !replay.steps.length
          && replay.cols === term.cols && replay.rows === term.rows) {
        lastSize = `${term.cols}:${term.rows}`;
      } else if (replay) {
        restoring = true;
        const restored = await restoreTerminalReplay(term, replay, () => !disposed && !failed);
        restoring = false;
        if (!restored) return;
        setHistoryTruncated(replay.truncated);
      }
      if (disposed) return;
      if (droppedSequence > snapshot.sequence) { failSynchronization(); return; }
      ready = true;
      setConnecting(false);
      for (const event of pending.splice(0)) {
        applyEvent(event);
      }
      pendingChars = 0;
      if (failed) return;
      scheduleFit();
      if (mayFocus && activeRef.current && !document.hidden && document.hasFocus() && host.isConnected) term.focus();
      stopWatchingFocus();
      updateRenderer(activeRef.current);
    }).catch((cause) => {
      if (disposed) return;
      failed = true;
      restoring = false;
      pending.length = 0;
      pendingChars = 0;
      stopWatchingFocus();
      setConnecting(false);
      setError(errorText(cause));
    });

    return () => {
      disposed = true;
      ready = false;
      stopWatchingFocus();
      document.removeEventListener('visibilitychange', onVisibility);
      cancelAnimationFrame(frame);
      unsubscribe();
      input.dispose();
      selection.dispose();
      bell.dispose();
      scroll.dispose();
      resizeObserver.disconnect();
      appearanceObserver.disconnect();
      fileLinks.dispose();
      oscSubscription.dispose();
      cwdSubscription.dispose();
      osc52Subscription.dispose();
      for (const entry of commandMarks) entry.decoration?.dispose();
      commandMarksRef.current = [];
      searchResults.dispose();
      titleSubscription.dispose();
      serializeRef.current = null;
      if (updateRendererRef.current === updateRenderer) updateRendererRef.current = null;
      if (resumeActiveRef.current === resumeActive) resumeActiveRef.current = null;
      try { webgl?.dispose(); } catch { /* 已经释放 */ }
      term.dispose();
      terminalRef.current = null;
      searchRef.current = null;
      applyAppearanceRef.current = null;
      transportRef.current?.detach?.(id);
    };
  }, [cwd, id, remoteHostId, retryRevision, openLink, writeToPty]);

  // Restore a mounted tab before paint. Waiting an extra frame can leave
  // keyboard input on the tab button while the shell is already visible.
  const wasActiveRef = useRef(active);
  useLayoutEffect(() => {
    const entered = !wasActiveRef.current && active;
    wasActiveRef.current = active;
    if (!entered || document.hidden) return;
    resumeActiveRef.current?.();
    if (!document.activeElement?.closest('dialog[open], [role="dialog"], [role="alertdialog"]')) focusTerminal();
  }, [active, focusTerminal]);

  useEffect(() => {
    if (active) return;
    setPendingPaste(null);
    setMenu(null);
    setMoreMenu(null);
    setScriptsMenu(null);
    terminalRef.current?.blur();
    if (!keepRenderer) updateRendererRef.current?.(false);
  }, [keepRenderer, active]);

  // 主题、字体、行高、字间距、对比度、GPU 加速、光标与内边距：只改渲染参数，不重建会话。
  useEffect(() => {
    const previous = appliedAppearanceRef.current;
    if (previous === appearance) return;
    appliedAppearanceRef.current = appearance;
    if (previous.gpuAcceleration !== appearance.gpuAcceleration) updateRendererRef.current?.(activeRef.current);
    applyAppearanceRef.current?.();
  }, [
    appearance.fontSize,
    appearance.themeId,
    appearance.customThemes,
    appearance.backgroundMode,
    appearance.customBackground,
    appearance.gpuAcceleration,
    appearance.contrastMode,
    appearance.contrastRatio,
    appearance.fontLigatures,
    appearance.fontFamily,
    appearance.lineHeight,
    appearance.letterSpacing,
    appearance.cursorStyle,
    appearance.cursorBlink,
    appearance.padding,
  ]);

  // 运行期交互参数（回溯行数 / 滚动速度 / 单词分隔符 / macOS Option 模式）：即时更新 xterm，无需重启 PTY。
  useEffect(() => {
    const term = terminalRef.current;
    if (!term) return;
    const next = behavior ?? {};
    const prev = appliedBehaviorRef.current;
    if (prev.scrollback === next.scrollback
      && prev.macOptionIsMeta === next.macOptionIsMeta
      && prev.macOptionMode === next.macOptionMode
      && prev.scrollSensitivity === next.scrollSensitivity
      && prev.fastScrollSensitivity === next.fastScrollSensitivity
      && prev.smoothScrollDuration === next.smoothScrollDuration
      && prev.wordSeparator === next.wordSeparator) return;
    appliedBehaviorRef.current = next;
    if (typeof next.scrollback === 'number') term.options.scrollback = next.scrollback;
    term.options.macOptionIsMeta = resolveMacOptionMetaFlag(next);
    if (typeof next.scrollSensitivity === 'number') term.options.scrollSensitivity = next.scrollSensitivity;
    if (typeof next.fastScrollSensitivity === 'number') term.options.fastScrollSensitivity = next.fastScrollSensitivity;
    if (typeof next.smoothScrollDuration === 'number') term.options.smoothScrollDuration = next.smoothScrollDuration;
    if (typeof next.wordSeparator === 'string' && next.wordSeparator.length > 0) term.options.wordSeparator = next.wordSeparator;
  }, [behavior]);

  // 面板内的组合键：复制、粘贴、搜索、清屏、缩放、新终端。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (isComposingKey(event)) return;
      const intent = terminalKeyIntent({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        hasSelection: terminalRef.current?.hasSelection() ?? false,
        // 主进程给平台，比 navigator.platform 可靠（后者在测试与 Linux 上常为空）。
        platform: resolvePlatform(),
      });
      if (!intent) return;
      // 没有 Shell 集成或还没有命令标记时，命令导航没有目标；把组合键交回
      // xterm，避免用户感知到“快捷键被吃掉但没有任何动作”。
      if ((intent === 'prev-command' || intent === 'next-command') && commandNavigationDisabled) return;
      if (intent === 'new-terminal' && (!onNewTerminal || newTerminalShortcut !== 'Mod+T')) return;
      event.preventDefault();
      event.stopPropagation();
      if (intent === 'copy') { void copySelection(); return; }
      if (intent === 'paste') { void pasteFromClipboard(); return; }
      if (intent === 'select-all') { terminalRef.current?.selectAll(); return; }
      if (intent === 'search') { openSearch(); return; }
      if (intent === 'clear') { clearScreen(); return; }
      if (intent === 'new-terminal') { onNewTerminal?.(); return; }
      if (intent === 'zoom-in') { zoom(1); return; }
      if (intent === 'zoom-out') { zoom(-1); return; }
      if (intent === 'zoom-reset') onFontSizeChange(12);
      if (intent === 'prev-command') jumpCommand(-1);
      if (intent === 'next-command') jumpCommand(1);
    };
    host.addEventListener('keydown', onKeyDown, true);
    return () => host.removeEventListener('keydown', onKeyDown, true);
  }, [clearScreen, commandNavigationDisabled, copySelection, jumpCommand, newTerminalShortcut, onFontSizeChange, onNewTerminal, openSearch, pasteFromClipboard, zoom]);

  const searchOptions = useCallback((incremental = false) => ({
    incremental,
    caseSensitive: searchCaseSensitive,
    wholeWord: searchWholeWord,
    regex: searchRegex,
    // xterm 的取色器不认识 color-mix()，这里只用具体的语义色。
    decorations: {
      matchBackground: token('--warning-soft'),
      activeMatchBackground: token('--warning-soft'),
      matchOverviewRuler: token('--warning'),
      activeMatchColorOverviewRuler: token('--warning'),
    },
  }), [searchCaseSensitive, searchRegex, searchWholeWord]);

  function stepSearch(backward: boolean) {
    if (!searchQuery) return;
    try {
      if (backward) searchRef.current?.findPrevious(searchQuery, searchOptions());
      else searchRef.current?.findNext(searchQuery, searchOptions());
    } catch { /* 正则表达式尚未输入完整。 */ }
  }

  function closeSearch() {
    setSearchOpen(false);
    setSearchQuery('');
    searchRef.current?.clearDecorations();
    terminalRef.current?.focus();
  }

  // 搜索结果随输入实时高亮，⌘F 打开时预先放入当前选区。
  useEffect(() => {
    if (!searchOpen) return;
    const query = searchQuery;
    if (!query) {
      searchRef.current?.clearDecorations();
      setSearchHits({ index: -1, count: 0 });
      return;
    }
    try {
      searchRef.current?.findNext(query, searchOptions(true));
    } catch {
      // 正则语法输入到一半时静默等待用户输完
    }
  }, [searchOpen, searchOptions, searchQuery]);

  const allScripts = extraScripts?.length
    ? [...extraScripts, ...workspaceScripts]
    : workspaceScripts;
  const scriptMenuItems: MenuAction[] = allScripts.map((script, idx) => ({
    id: 'script-' + idx,
    label: script.name,
    description: compactToolbar ? script.command : undefined,
    dividerBefore: Boolean(extraScripts?.length && idx === extraScripts.length && workspaceScripts.length > 0),
    disabled: !running,
    run: () => runWorkspaceScript(script.command),
  }));

  const customTheme = isTerminalTheme(appearance.themeId, appearance.customThemes);
  const builtinTheme = isBuiltinTerminalTheme(appearance.themeId);
  const importedThemeObj = !builtinTheme && appearance.customThemes ? appearance.customThemes[appearance.themeId] : undefined;
  const backgroundMode = appearance.backgroundMode ?? 'theme';
  const customBg = backgroundMode === 'custom' ? normalizeHexColor(appearance.customBackground) : '';
  const usesPresetChrome = backgroundMode === 'theme' && customTheme;
  const usesCustomBgChrome = Boolean(customBg);
  const customChromeFg = (() => {
    if (!customBg) return undefined;
    const base = studioTerminalTheme();
    const { theme } = composeTerminalColors({
      theme: themedTerminal(appearance.themeId, appearance.customThemes),
      baseTheme: base,
      backgroundMode: 'custom',
      customBackground: customBg,
    });
    return theme.foreground || base.foreground;
  })();
  const panelStyle: CSSProperties | undefined = (() => {
    const vars: Record<string, string> = {};
    if (usesPresetChrome && importedThemeObj) {
      Object.assign(vars, customThemeCssVariables(importedThemeObj));
    }
    if (usesCustomBgChrome) {
      vars['--terminal-bg'] = customBg;
      if (customChromeFg) vars['--terminal-fg'] = customChromeFg;
    }
    return Object.keys(vars).length > 0 ? (vars as CSSProperties) : undefined;
  })();
  const inStageHeader = Boolean(headerPortalTarget);
  const shellDisplay = shortShellName(shell);
  const displayPath = workingDirectory ? splitDisplayPath(workingDirectory) : null;
  const liveTone = error ? 'is-error' : running ? 'is-running' : 'is-exited';
  const liveText = statusLabel || (connecting ? '连接中' : error ? '未连接' : running ? '运行中' : status === 'exited' ? `已退出${exitCode === undefined ? '' : ` · ${exitCode}`}` : '未连接');
  const sessionHint = [liveText, shell && shellDisplay, toolbarHint, displayPath?.full].filter(Boolean).join(' · ');
  const alertText = !running || statusLabel ? liveText
    : fontWarning ? '字体加载失败' : failedCommands ? `${failedCommands} 条失败` : '';
  function compactMenuItems(): MenuAction[] {
    const navigate = (page?: 'scripts' | 'output') => setMoreMenu(current => current && { ...current, page });
    if (moreMenu?.page) {
      const items = moreMenu.page === 'scripts' ? scriptMenuItems : [...selectionActions, ...outputActions];
      return [{ label: '返回终端操作', navigation: 'back', run: () => navigate() }, ...items];
    }
    const items: MenuAction[] = [];
    if (scriptMenuItems.length) {
      items.push({ label: '运行快捷命令与项目脚本', navigation: 'forward', disabled: !running, run: () => navigate('scripts') });
    }
    if (failedCommands) items.push({ label: '跳到最近失败命令', run: jumpToFailure });
    items.push(...controlActions,
      { label: '复制工作目录', disabled: !workingDirectory, run: copyWorkingDirectory },
      { label: '输出与字号', navigation: 'forward', run: () => navigate('output') },
      ...sessionActions);
    return items;
  }
  const moreButton = (
    <button type="button" className="icon-button terminal-more"
      aria-label="更多终端操作" aria-expanded={Boolean(moreMenu)} aria-haspopup="menu"
      title={compactToolbar ? `更多终端操作\n${sessionHint}` : '更多'}
      onClick={event => setMoreMenu(moreMenu ? null : { anchor: event.currentTarget })}>
      <MoreHorizontal aria-hidden="true" />
    </button>
  );
  const toolbarNode = compactToolbar ? (
    <div className="terminal-compact-tools">
      {alertText && (!connecting || showConnecting || statusLabel) &&
        <span role="status" data-error={Boolean(error || failedCommands || fontWarning)}>{alertText}</span>}
      {moreButton}
    </div>
  ) : (
    <header className={`terminal-toolbar${inStageHeader ? ' is-in-stage-header' : ''}`}>
      <div className="terminal-toolbar-info">
        <span className={`terminal-live-state ${liveTone}`}>
          <i aria-hidden="true" />
          {liveText}
        </span>
        <span className="terminal-shell" title={shell ? `${shell} · ${workingDirectory}` : workingDirectory}>
          {!inStageHeader && <TerminalIcon aria-hidden="true" />}
          {shellDisplay}
        </span>
        {toolbarBadge}
        {displayPath && (
          <>
            <span className="terminal-info-sep" aria-hidden="true" />
            <button
              type="button"
              className={`terminal-cwd-copy${copiedCwd ? ' is-copied' : ''}`}
              title={copiedCwd ? `已复制路径：${workingDirectory}` : `点击复制路径：${workingDirectory}`}
              aria-label={copiedCwd ? `已复制路径 ${workingDirectory}` : `复制目录路径 ${workingDirectory}`}
              onClick={copyWorkingDirectory}
            >
              <code className="terminal-cwd-text">
                {displayPath.prefix && <span className="terminal-cwd-prefix">{displayPath.prefix}</span>}
                <span className="terminal-cwd-leaf">{displayPath.leaf}</span>
              </code>
            </button>
            {copiedCwd && <span className="terminal-cwd-copied-tag" role="status">已复制</span>}
          </>
        )}
      </div>
      <div className="terminal-toolbar-controls">
        {failedCommands > 0 && <button
          type="button"
          className="terminal-failures"
          aria-label={`${failedCommands} 条命令失败，跳到最近一条`}
          title={`${failedCommands} 条命令失败，点击跳到最后一条`}
          onClick={jumpToFailure}
        ><TriangleAlert aria-hidden="true" />{failedCommands}</button>}
        {failedCommands > 0 && onSendToChat && <button
          type="button"
          className="terminal-ai-diagnose"
          aria-label="让 AI 排查最近失败命令"
          title="截取最近一条失败命令的输出交给 AI 排查"
          onClick={diagnoseLastFailedCommand}
        ><Sparkles aria-hidden="true" /><span>排查</span></button>}
        {fontWarning && <span className="terminal-font-warning" role="status" aria-label="图标字体加载失败，请重新连接终端" title="图标字体加载失败，请重新连接终端"><TriangleAlert aria-hidden /></span>}
        <div className="terminal-toolbar-actions" role="group" aria-label="终端操作">
          {allScripts.length > 0 && <button
            type="button" className="icon-button"
            aria-label="运行快捷命令与项目脚本" aria-expanded={Boolean(scriptsMenu)} aria-haspopup="menu"
            title={`运行快捷命令与项目脚本（${allScripts.length} 项）`}
            disabled={!running}
            onClick={event => setScriptsMenu(scriptsMenu ? null : event.currentTarget)}
          ><Play /></button>}
          <button type="button" className="icon-button" aria-label="搜索终端输出" aria-expanded={searchOpen} title={`搜索终端输出 ${formatShortcut('Mod+F')}`} disabled={connecting || Boolean(error)} onClick={openSearch}><Search /></button>
          <button type="button" className="icon-button" aria-label="清屏" title={`清屏 ${formatShortcut('Mod+K')}`} disabled={connecting || Boolean(error)} onClick={clearScreen}><Eraser /></button>
          <button type="button" className="icon-button terminal-interrupt" aria-label="中断当前命令" title="中断当前命令（Ctrl+C）" disabled={connecting || status !== 'running' || Boolean(error)} onClick={interrupt}><Square /></button>
          {onNewTerminal && <button type="button" className="icon-button" aria-label="新建终端" title={`新建终端 ${formatShortcut(newTerminalShortcut)}`} onClick={onNewTerminal}><Plus /></button>}
          <button type="button" className="icon-button" aria-label={status === 'exited' ? '重启终端' : '重新连接终端'} title={status === 'exited' ? '重启终端' : '重新连接'} onClick={reconnect}><RotateCw /></button>
          {toolbarActions}
          {moreButton}
        </div>
      </div>
    </header>
  );
  return <section
    className={`terminal-panel ${usesPresetChrome || usesCustomBgChrome ? 'has-custom-theme' : ''}${className ? ` ${className}` : ''}`}
    aria-label="终端"
    data-terminal-theme={usesPresetChrome && builtinTheme ? appearance.themeId : undefined}
    data-padding={appearance.padding ?? 'comfortable'}
    style={panelStyle}
  >
    {headerPortalTarget ? createPortal(toolbarNode, headerPortalTarget) : (suppressInlineToolbar ? null : toolbarNode)}
    {searchOpen && <div className="terminal-search" role="search">
      <div className="search-field">
        <Search aria-hidden="true" />
        <input
          ref={searchInputRef}
          value={searchQuery}
          autoFocus
          type="search"
          placeholder="搜索输出"
          aria-label="搜索终端输出"
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isComposingKey(event.nativeEvent) || (event.key !== 'Escape' && event.key !== 'Enter')) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape') closeSearch();
            else stepSearch(event.shiftKey);
          }}
        />
      </div>
      <button
        type="button"
        className="terminal-search-toggle"
        aria-label="区分大小写"
        aria-pressed={searchCaseSensitive}
        title="区分大小写"
        onClick={() => setSearchCaseSensitive((value) => !value)}
      >Aa</button>
      <button
        type="button"
        className="terminal-search-toggle"
        aria-label="全词匹配"
        aria-pressed={searchWholeWord}
        title="全词匹配"
        onClick={() => setSearchWholeWord((value) => !value)}
      >ab</button>
      <button
        type="button"
        className="terminal-search-toggle"
        aria-label="使用正则表达式"
        aria-pressed={searchRegex}
        title="使用正则表达式"
        onClick={() => setSearchRegex((value) => !value)}
      >.*</button>
      <span className="terminal-search-hits" aria-live="polite">
        {searchHits.count === 0 ? (searchQuery ? '0' : '') : `${searchHits.index + 1}/${searchHits.count}`}
      </span>
      <button type="button" className="icon-button" aria-label="上一个结果" title={`上一个 ${formatShortcut('Shift+Enter')}`} onClick={() => stepSearch(true)}><ChevronUp /></button>
      <button type="button" className="icon-button" aria-label="下一个结果" title="下一个 Enter" onClick={() => stepSearch(false)}><ChevronDown /></button>
      <button type="button" className="icon-button" aria-label="关闭搜索" title="关闭搜索" onClick={closeSearch}><X /></button>
    </div>}
    {active && running && pendingPaste !== null && <TerminalPasteDialog
      text={pendingPaste.text}
      onCancel={() => setPendingPaste(null)}
      onConfirm={() => {
        if (activeRef.current && terminalRef.current === pendingPaste.target) pendingPaste.target.paste(pendingPaste.text);
        setPendingPaste(null);
      }}
    />}
    {pasteNotice && <div className="terminal-paste-notice" role="status">{pasteNotice}</div>}
    {historyTruncated && <div className="terminal-history-note" role="status">较早输出已清理，历史画面可能不完整。</div>}
    <div className={`terminal-stage ${dragActive ? 'is-drag-active' : ''} ${bellFlashing ? 'is-bell-flash' : ''}`}>
      <div
        ref={hostRef}
        className="terminal-host"
        data-ligatures={appearance.fontLigatures === false ? 'off' : 'on'}
        aria-label="交互式终端"
        onPointerDown={focusTerminal}
        onMouseEnter={() => {
          if (behaviorRef.current.focusFollowsMouse && activeRef.current && !document.querySelector('dialog[open]')) {
            focusTerminal();
          }
        }}
        onFocus={focusTerminal}
        onPasteCapture={(event) => {
          // 在 xterm 的原生 paste 监听器之前处理系统「编辑 > 粘贴」。
          event.preventDefault();
          event.stopPropagation();
          pasteText(event.clipboardData.getData('text/plain'));
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          const rc = behaviorRef.current.rightClickBehavior;
          if (!event.ctrlKey && !event.shiftKey) {
            if (rc === 'paste') {
              void pasteFromClipboard();
              return;
            }
            if (rc === 'copy-paste') {
              if (terminalRef.current?.hasSelection()) {
                void copySelection();
                terminalRef.current.clearSelection();
              } else {
                void pasteFromClipboard();
              }
              return;
            }
          }
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragActive(true);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragActive(false);
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files);
          setDragActive(false);
          if (files.length === 0) return;
          event.preventDefault();
          const text = files
            .map((file) => shellQuotePath(window.piApi.filePathOf(file)))
            .filter(Boolean)
            .join(' ');
          if (!text) return;
          pasteText(text);
        }}
      />
      {hasSelection && running && !error && onSendToChat && (
        <div className="terminal-selection-bar" role="toolbar" aria-label="选中输出快捷操作">
          <button
            type="button"
            title="把选中输出插入对话输入框"
            onClick={() => sendSelectionToChat('attach')}
          ><MessageSquarePlus aria-hidden="true" /><span>发给对话</span></button>
          <button
            type="button"
            className="is-accent"
            title="发送给 AI 解释或协助修复"
            onClick={() => sendSelectionToChat('explain')}
          ><Sparkles aria-hidden="true" /><span>AI 解释</span></button>
          <button
            type="button"
            aria-label="复制选中文本" title="复制选中文本"
            onClick={() => { void copySelection(); }}
          ><Copy aria-hidden="true" /></button>
        </div>
      )}
      {error && <div className="terminal-error" role="alert">
        <button
          type="button"
          className="terminal-error-close icon-button"
          aria-label="关闭异常提示"
          title="关闭"
          onClick={() => setError(null)}
        >
          <X aria-hidden="true" />
        </button>
        <strong>终端连接异常</strong>
        <span>{error}</span>
        <button type="button" className="primary-button" onClick={() => {
          setError(null);
          setConnecting(true);
          setRetryRevision(value => value + 1);
        }}>重试</button>
      </div>}
      {!isAtBottom && !connecting && !error && <JumpToLatestButton label="跳到最新输出" onClick={scrollToBottom} />}
    </div>
    {scriptsMenu && <ActionMenu anchor={scriptsMenu} placement="below" align="end" onClose={() => setScriptsMenu(null)} items={scriptMenuItems} />}
    {menu && <ActionMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={menuActions} />}
    {active && moreMenu && (compactToolbar
      ? <ActionMenu key={moreMenu.page ?? 'session'} anchor={moreMenu.anchor} placement="above" align="end"
          hint={sessionHint} items={compactMenuItems()} onClose={() => setMoreMenu(null)} />
      : <ActionMenu anchor={moreMenu.anchor} placement="below" align="end" onClose={() => setMoreMenu(null)} items={menuActions} />)}
    {fingerprintChallenge && (
      <FingerprintConfirmDialog
        challenge={fingerprintChallenge}
        onClose={() => setFingerprintChallenge(null)}
        onConfirmed={() => {
          setFingerprintChallenge(null);
          setError(null);
          setConnecting(true);
          setRetryRevision((value) => value + 1);
        }}
      />
    )}
  </section>;
}
