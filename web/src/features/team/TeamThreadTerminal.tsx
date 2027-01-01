import { Moon, Play } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import type {
  TeamThread,
  TeamThreadTerminalState,
  WorktreeSetupStatus,
} from '../../types/team';
import { errorText } from '../../shared/lib/error-text';
import { useToast } from '../../shared/ui/Toast';
import {
  TerminalPanel,
  type TerminalTransport,
  type WorkspaceScriptItem,
} from '../terminal/TerminalPanel';
import { useTerminalPreferences } from '../terminal/use-terminal-preferences';

export function TeamThreadTerminal({
  thread,
  worktreeSetup,
  active,
  keepRenderer,
  toolbarHost,
  cwd,
  onOpenFile,
  onOpenUrl,
  onShell,
  onSendToChat,
  onOpenSettings,
}: {
  thread: TeamThread;
  active?: boolean;
  keepRenderer?: boolean;
  toolbarHost?: HTMLElement | null;
  cwd?: string;
  worktreeSetup?: WorktreeSetupStatus | null;
  onOpenFile?: (path: string) => void;
  onOpenUrl?: (url: string) => void;
  onShell?: (name: string, cwd: string) => void;
  onSendToChat?: (text: string, submit: boolean) => void;
  onOpenSettings?: () => void;
}) {
  const toast = useToast();
  const preferences = useTerminalPreferences();
  const docked = toolbarHost !== undefined;
  const [termMeta, setTermMeta] = useState<{ port: number; status: TeamThreadTerminalState['status'] }>({
    port: 0,
    status: 'idle',
  });
  const [busy, setBusy] = useState(false);
  const [sessionRevision, setSessionRevision] = useState(0);
  const forceRestartRef = useRef(false);

  const threadCwd = cwd || thread.workspace || '';

  const transport = useMemo<TerminalTransport>(() => ({
    relaxedSequence: true,
    async create(request) {
      const forceRestart = forceRestartRef.current;
      forceRestartRef.current = false;
      const attached = await window.piApi.teamThreadTerminalAttach(thread.id, { lastSequence: null });
      let state = attached;
      if (docked || forceRestart || attached.status !== 'running') {
        try {
          // Recheck the current binding even when a previous shell is running.
          state = await window.piApi.teamThreadTerminalStart(thread.id, {
            mode: docked ? 'shell' : undefined,
            expectedCwd: docked ? threadCwd : undefined,
            cols: request.cols,
            rows: request.rows,
            shellIntegration: request.shellIntegration,
            shell: request.shell,
            shellArgs: request.shellArgs,
            env: request.env,
            forceRestart,
          });
        } catch (error) {
          await window.piApi.teamThreadTerminalDetach(thread.id).catch(() => {});
          throw error;
        }
      }
      setTermMeta({ port: state.port || 0, status: state.status });
      if (state.status === 'error') {
        throw new Error(state.error || '线程终端启动失败');
      }
      const shellName = state.shell || 'shell';
      return {
        id: request.id,
        title: shellName.split(/[\\/]/).pop() || 'shell',
        shell: shellName,
        cwd: state.cwd || request.cwd,
        status: state.status === 'running' ? 'running' : 'exited',
        createdAt: state.createdAt || Date.now(),
        exitCode: state.exitCode ?? undefined,
        sequence: state.sequence || 0,
        replay: state.replay,
        createdNow: Boolean(state.createdNow),
      };
    },
    write(id, data) {
      void window.piApi.teamThreadTerminalWrite?.(id, data);
    },
    resize(id, cols, rows) {
      void window.piApi.teamThreadTerminalResize?.(id, cols, rows);
    },
    detach(id) {
      void window.piApi.teamThreadTerminalDetach?.(id);
    },
    subscribe(listener) {
      return window.piApi.onTeamThreadTerminalEvent?.((event) => {
        if (event.threadId !== thread.id) return;
        if (event.type === 'data') {
          listener({
            id: thread.id,
            type: 'data',
            data: event.data,
            sequence: event.sequence,
            ...(event.chunks?.length ? { chunks: event.chunks } : {}),
          });
        } else if (event.type === 'status') {
          setTermMeta({ port: event.terminal.port || 0, status: event.terminal.status });
          if (
            event.terminal.status === 'exited'
            || event.terminal.status === 'hibernated'
            || event.terminal.status === 'error'
          ) {
            listener({
              id: thread.id,
              type: 'exit',
              status: 'exited',
              exitCode: event.terminal.exitCode ?? undefined,
            });
          }
        }
      }) ?? (() => {});
    },
  }), [thread.id, threadCwd, docked]);

  const handleHibernate = useCallback(async () => {
    setBusy(true);
    try {
      await window.piApi.teamThreadTerminalHibernate(thread.id);
      setTermMeta((prev) => ({ ...prev, status: 'hibernated' }));
      toast.info('终端已休眠，可随时一键唤醒');
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  }, [thread.id, toast]);

  const handleRestartOrWake = useCallback(() => {
    forceRestartRef.current = true;
    setSessionRevision((value) => value + 1);
  }, []);

  const verifyCmd = worktreeSetup?.trusted ? worktreeSetup.config.verifyCommand : '';
  const extraScripts = useMemo<WorkspaceScriptItem[]>(() => [
    { name: 'git status', command: 'git status -sb', detail: '查看当前工作区变更状态', source: 'thread' },
    { name: 'git log', command: 'git log -n 5 --oneline', detail: '查看最近 5 条提交记录', source: 'thread' },
    ...(verifyCmd ? [{ name: '运行验证', command: verifyCmd, detail: '执行 Worktree 配置的验证命令', source: 'thread' as const }] : []),
  ], [verifyCmd]);

  const toolbarBadge = termMeta.port > 0
    ? <span className="terminal-port-badge" title={`已为此线程分配隔离端口 PI_WORKTREE_PORT=${termMeta.port}`}>端口 {termMeta.port}</span>
    : null;

  const toolbarActions = termMeta.status === 'running' ? (
    <button
      type="button"
      className="terminal-hibernate-btn"
      aria-label="休眠线程终端"
      title="立即休眠释放进程（切走后空闲会自动休眠，后台最多保留 4 个运行中线程终端）"
      disabled={busy}
      onClick={() => void handleHibernate()}
    >
      <Moon aria-hidden="true" />
      <span>休眠</span>
    </button>
  ) : termMeta.status === 'hibernated' ? (
    <button
      type="button"
      className="terminal-hibernate-btn is-wake"
      aria-label="唤醒线程终端"
      title="唤醒已休眠的线程终端"
      disabled={busy}
      onClick={handleRestartOrWake}
    >
      <Play aria-hidden="true" />
      <span>唤醒</span>
    </button>
  ) : null;

  return (
    <div className="t2-terminal-wrap">
      <TerminalPanel
        key={`${thread.id}:${sessionRevision}`}
        id={thread.id}
        cwd={threadCwd}
        transport={transport}
        {...preferences}
        active={active}
        keepRenderer={keepRenderer}
        compactToolbar={docked}
        suppressInlineToolbar={docked}
        headerPortalTarget={toolbarHost}
        onRestartTerminal={handleRestartOrWake}
        onOpenFile={onOpenFile}
        onOpenUrl={onOpenUrl}
        onShell={onShell}
        onSendToChat={onSendToChat}
        onOpenSettings={onOpenSettings}
        extraScripts={extraScripts}
        toolbarBadge={toolbarBadge}
        toolbarHint={termMeta.port > 0 ? `端口 ${termMeta.port}` : undefined}
        toolbarActions={toolbarActions}
        extraMenuActions={!docked ? undefined : termMeta.status === 'running'
          ? [{ label: '休眠线程终端', disabled: busy, dividerBefore: true, run: () => void handleHibernate() }]
          : termMeta.status === 'hibernated'
            ? [{ label: '唤醒线程终端', disabled: busy, dividerBefore: true, run: handleRestartOrWake }]
            : undefined}
        statusLabel={termMeta.status === 'hibernated' ? '已休眠' : undefined}
        className="is-embedded"
      />
    </div>
  );
}
