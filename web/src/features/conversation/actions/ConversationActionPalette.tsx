import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Layers2,
  CornerDownLeft,
  Hexagon,
  FolderOpen,
  MessageCirclePlus,
  Plug,
  Search,
  Sparkles,
  Target,
  X,
} from 'lucide-react';
import { BranchIcon } from '../../../shared/ui/studio-icons';
import { LoadingIndicator, LoadingState } from '../../../shared/ui/LoadingState';
import { useModalDialog } from '../../../shared/ui/useModalDialog';
import { useToast } from '../../../shared/ui/Toast';
import { filterConversationActions, type ConversationAction } from './conversation-actions';
import '../styles/conversation-actions.css';

const groups = { conversation: '当前会话', workspace: '工作区', extension: '扩展动作' };

function ActionGlyph({ action }: { action: ConversationAction }) {
  switch (action.id) {
    case 'git':
    case 'fork': return <BranchIcon aria-hidden="true" />;
    case 'goal': return <Target aria-hidden="true" />;
    case 'request-events': return <Activity aria-hidden="true" />;
    case 'extensions': return <Layers2 aria-hidden="true" />;
    case 'temporary': return <MessageCirclePlus aria-hidden="true" />;
    case 'files': return <FolderOpen aria-hidden="true" />;
    case 'models': return <Hexagon aria-hidden="true" />;
    case 'mcp': return <Plug aria-hidden="true" />;
    default: return <Sparkles aria-hidden="true" />;
  }
}

export function ConversationActionPalette({ actions, loading, resourceError, onExecute, onClose }: {
  actions: ConversationAction[];
  loading: boolean;
  resourceError?: string;
  onExecute: (action: ConversationAction) => Promise<void>;
  onClose: () => void;
}) {
  const toast = useToast();
  const { dialogRef: dialog, onKeyDown: onDialogKeyDown, dismiss } = useModalDialog();
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const listId = useId();
  const filtered = filterConversationActions(actions, query);
  const index = Math.min(selected, Math.max(0, filtered.length - 1));
  const close = () => { if (!pending) void dismiss(onClose); };

  useEffect(() => {
    search.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [dialog, index, query]);

  async function execute(action?: ConversationAction) {
    if (!action || action.disabledReason || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try { await onExecute(action); await dismiss(onClose); }
    catch (cause) { toast.error(cause); }
    finally { inFlight.current = false; setPending(false); }
  }

  return createPortal(<dialog ref={dialog} data-dialog-size="md" className="conversation-action-palette native-dialog-motion" aria-label="快捷命令"
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget && !pending) {
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) close();
    } }}
    onKeyDown={event => {
      onDialogKeyDown(event);
      if (event.defaultPrevented || isComposingKey(event.nativeEvent)) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (filtered.length) setSelected((index + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) % filtered.length);
      } else if (event.key === 'Enter' && event.target === search.current) {
        event.preventDefault(); void execute(filtered[index]);
      }
    }}>
    <div className="conversation-action-search">
      <Search aria-hidden="true" />
      <input
        className="field-inner"
        ref={search}
        role="combobox"
        aria-label="搜索快捷命令"
        aria-controls={listId}
        aria-expanded="true"
        aria-autocomplete="list"
        aria-activedescendant={filtered[index] ? `${listId}-${index}` : undefined}
        value={query}
        placeholder="输入命令或动作名称…"
        disabled={pending}
        onChange={event => { setQuery(event.target.value); setSelected(0); }}
      />
      {query && (
        <button type="button" className="icon-button compact" aria-label="清空搜索" onClick={() => { setQuery(''); setSelected(0); search.current?.focus(); }}>
          <X aria-hidden="true" />
        </button>
      )}
      <button type="button" className="conversation-action-esc" aria-label="关闭命令面板" disabled={pending} onClick={close}>
        <kbd>Esc</kbd>
      </button>
    </div>

    <div id={listId} role="listbox" aria-label="可用命令" className="conversation-action-results" aria-busy={pending}>
      {filtered.map((action, i) => {
        const isSelected = index === i;
        const isDisabled = Boolean(action.disabledReason) || pending;
        return <div key={action.id}>
          {(i === 0 || filtered[i - 1].group !== action.group) && <div className="conversation-action-group" role="presentation">{groups[action.group]}</div>}
          <button
            id={`${listId}-${i}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={isSelected}
            aria-disabled={isDisabled}
            className="conversation-action-row dialog-list-row"
            data-overflow-hint=""
            onMouseMove={() => setSelected(i)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => void execute(action)}
          >
            <span className="conversation-action-glyph"><ActionGlyph action={action} /></span>
            <strong className="dialog-row-title" data-hint-text="">{action.title}</strong>
            <small className="dialog-row-meta" data-hint-text="">{action.disabledReason || action.description}</small>
            <span className="conversation-action-trail" aria-hidden="true">
              {pending && isSelected ? <LoadingIndicator /> : <CornerDownLeft />}
            </span>
          </button>
        </div>;
      })}
      {!filtered.length && <p className="conversation-action-empty">没有找到匹配的命令</p>}
    </div>

    {resourceError && <div role="alert" className="conversation-action-error">{resourceError}</div>}
    <footer className="dialog-frame-footer">
      <div className="dialog-footer-start">
        {loading && !resourceError
          ? <LoadingState>正在加载扩展命令…</LoadingState>
          : <div className="conversation-action-hints">
              <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
              <span><kbd>↵</kbd> 执行</span>
            </div>}
      </div>
      <span className="conversation-action-count">{filtered.length} 项</span>
    </footer>
  </dialog>, document.body);
}
