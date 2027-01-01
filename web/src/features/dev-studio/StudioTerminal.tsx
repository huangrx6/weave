import { Plus, SquareTerminal } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { StudioSessionTabs } from './StudioSessionTabs';
import { errorText } from '../../shared/lib/error-text';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import { TeamThreadTerminal } from '../team/TeamThreadTerminal';
import { TerminalPanel, type TerminalTransport } from '../terminal/TerminalPanel';
import { useTerminalPreferences } from '../terminal/use-terminal-preferences';
import { addShell, dropShell, nameShell, restoreShells, shellName, type Sessions, type Shell } from './studio-terminal-sessions';
import './styles/studio-terminal.css';

type Props = {
  cwd: string;
  active: boolean;
  onOpenFile: (path: string) => void;
  onOpenUrl: (url: string) => void;
  onDraft: (text: string) => void;
  threadTerminal?: ComponentProps<typeof TeamThreadTerminal>;
};

// A full renderer reload can reuse the PTYs still owned by its main window.
const fallback = new Map<string, Sessions>();
function read(scope: string, thread: boolean) {
  const cached = fallback.get(scope);
  if (cached) return cached.items.length ? cached : restoreShells(null, thread);
  try { return restoreShells(sessionStorage.getItem(scope), thread); }
  catch { return restoreShells(null, thread); }
}

type ShellProps = Props & {
  id: string; toolbarHost: HTMLElement | null;
  keepRenderer: boolean;
  onShell: (name: string, cwd: string) => void;
};

function ProjectTerminal({ id, active, keepRenderer, cwd, toolbarHost, onOpenFile, onOpenUrl, onDraft, threadTerminal, onShell }: ShellProps) {
  const preferences = useTerminalPreferences();
  const toast = useToast();
  const [revision, restart] = useState(0);
  const threadId = threadTerminal?.thread.id;
  const transport = useMemo<TerminalTransport>(() => ({
    create: request => window.piApi.terminalCreate({ ...request, threadId }),
    write: window.piApi.terminalWrite,
    resize: window.piApi.terminalResize,
    subscribe: window.piApi.onTerminalEvent,
  }), [threadId]);
  async function reconnect() {
    try {
      await window.piApi.terminalClose(id);
      restart(value => value + 1);
    } catch (cause) { toast.error(errorText(cause)); }
  }
  return <TerminalPanel {...preferences} key={revision} id={id} cwd={cwd} active={active} keepRenderer={keepRenderer}
    transport={transport} headerPortalTarget={toolbarHost} compactToolbar suppressInlineToolbar
    className="is-embedded" onShell={onShell} onOpenFile={onOpenFile} onOpenUrl={threadTerminal?.onOpenUrl ?? onOpenUrl}
    onSendToChat={threadTerminal?.onSendToChat ?? onDraft} onOpenSettings={threadTerminal?.onOpenSettings}
    onRestartTerminal={() => void reconnect()} />;
}

// Restoring a list never launches all its shells. Attach on first selection,
// then keep the renderer inactive while the main process continues running.
const ShellView = memo(function ShellView({ item, onReady, ...props }: Omit<ShellProps, 'id' | 'onShell'> & {
  item: Shell;
  onReady: (item: Shell, name: string, dir: string) => void;
}) {
  const { active, cwd, threadTerminal, toolbarHost } = props;
  const [visited, visit] = useState(active);
  useEffect(() => { if (active) visit(true); }, [active]);
  if (!visited && !active) return null;
  const host = active ? toolbarHost : null;
  const onShell = (name: string, dir: string) => onReady(item, name, dir);
  return <div className="ds-terminal" hidden={!active}>
    {item.id === 'thread' && threadTerminal
      ? <TeamThreadTerminal {...threadTerminal} active={active} keepRenderer={props.keepRenderer} cwd={cwd} toolbarHost={host}
          onOpenFile={props.onOpenFile} onShell={onShell} />
      : <ProjectTerminal {...props} id={item.id} onShell={onShell} toolbarHost={host} />}
  </div>;
});

export default function StudioTerminal({ onLastClose, tabsHost, ...props }: Props & { tabsHost: HTMLElement | null; onLastClose: () => void }) {
  const { active, threadTerminal, cwd } = props;
  // Collapsing the dock or reading run logs keeps just the selected renderer.
  // All hidden sessions still buffer output and relinquish keyboard focus.
  const surface = useSurfaceActive();
  const threadId = threadTerminal?.thread.id;
  const scope = 'weave:studio:terminals:v1:' + JSON.stringify([cwd, threadId]);
  const [sessions, setSessions] = useState(() => read(scope, !!threadId));
  const [directories, setDirectories] = useState<Record<number, string>>({});
  const [toolbarHost, setToolbar] = useState<HTMLDivElement | null>(null);
  const prefix = useId();
  const confirmation = useActionConfirmation();
  const toast = useToast();
  const { items, selected } = sessions;
  useLayoutEffect(() => {
    try {
      if (sessions.items.length) sessionStorage.setItem(scope, JSON.stringify(sessions));
      else sessionStorage.removeItem(scope);
      fallback.delete(scope);
    } catch { fallback.set(scope, sessions); }
  }, [scope, sessions]);
  useLayoutEffect(() => {
    if (!items.length) onLastClose();
  }, [items, onLastClose]);
  const onReady = useCallback((item: Shell, name: string, dir: string) => {
    setSessions(prev => nameShell(prev, item.id, name));
    setDirectories(prev => prev[item.number] === dir ? prev : { ...prev, [item.number]: dir });
  }, []);
  // Use the preceding shell as a display hint only. The PTY owns the saved name.
  let hint: string | undefined;
  const tabs = items.map(item => {
    hint = item.shell ?? hint;
    return {
      ...item, name: shellName(item.shell ? item : { ...item, shell: hint, numbered: item.number > 1 }),
      detail: directories[item.number] || cwd, panel: prefix + 'view' + item.number,
      icon: <SquareTerminal size={14} aria-hidden />,
    };
  });
  function select(id: string) {
    if (id === selected) {
      const current = items.find(item => item.id === id);
      document.getElementById(prefix + 'view' + current?.number)?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')?.focus();
    } else setSessions(prev => ({ ...prev, selected: id }));
  }
  async function close(id: string) {
    const item = tabs.find(entry => entry.id === id);
    if (!item || !await confirmation.confirm({
      title: '关闭 ' + item.name + '？',
      description: '这个终端中运行的命令将停止。其他终端继续运行。',
      confirmLabel: '结束会话', tone: 'danger', kind: 'risk',
    })) return;
    try {
      const result = item.id === 'thread' && threadId
        ? await window.piApi.teamThreadTerminalHibernate(threadId)
        : await window.piApi.terminalClose(item.id);
      if (!result.ok) throw new Error('终端会话未能结束');
      setSessions(prev => dropShell(prev, item.id));
      setDirectories(prev => {
        const next = { ...prev };
        delete next[item.number];
        return next;
      });
    } catch (cause) { toast.error(errorText(cause)); }
  }
  const create = () => setSessions(prev => addShell(prev, !!threadId));
  if (!items.length) return null;
  return <div className="ds-shells">
    <div className="ds-shell-stage">
      {items.map(item => <div className="ds-shell-view" key={item.id} role="tabpanel"
        id={prefix + 'view' + item.number} aria-labelledby={prefix + 'view' + item.number + '-tab-' + item.id} hidden={selected !== item.id}>
        <ShellView {...props} item={item} toolbarHost={toolbarHost} active={active && selected === item.id}
          keepRenderer={surface && selected === item.id}
          onReady={onReady} />
      </div>)}
    </div>
    {tabsHost && createPortal(<>
      <StudioSessionTabs label="切换终端" selected={selected} select={select}
        close={{ label: '关闭终端', run: close }}
        tabs={tabs} />
      <button type="button" className="icon-button ds-add-terminal" title="新建终端" aria-label="新建终端" onClick={create}><Plus aria-hidden /></button>
      <div className="ds-session-tools" ref={setToolbar} />
    </>, tabsHost)}
    {confirmation.dialog}
  </div>;
}
