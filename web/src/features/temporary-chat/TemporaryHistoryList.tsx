import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  Bot,
  ChevronRight,
  Hash,
  History,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  SquarePen,
  Trash2,
  UsersRound,
} from 'lucide-react';
import { ChatReferenceDialog, type ReferenceSource } from './ChatReferenceDialog';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { ActionMenu, type MenuAction, type MenuEntry, type MenuPosition } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import { LoadingState } from '../../shared/ui/LoadingState';
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { canReferenceChat, evictTemporaryChat, getBusyTemporaryIdsSnapshot, getChatDrafts, peekTemporary, subscribeChatDrafts, subscribeBusyTemporaryIds, subscribeTemporary } from './temporary-chat-store';
import { useChatSpace } from './chat-space-context';
import { groupLabel } from './chat-group-members';
import { chatHistoryActions } from './chat-history-actions';
import { botDraftActions, chatNavigation, isChatPinned, moveChatInHistory, orderChatHistory, unsentChatDrafts, type ChatContact } from './chat-history-list';
import { useBotDefaultAction } from './ChatSettingsDialog';
import { pinChatBot } from './chat-bot-library';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { InlineRename } from '../../shared/ui/InlineRename';
import { afterDisclosureResize, Disclosure } from '../../shared/ui/useDisclosure';
import { SettingsToast, useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { loadStoredTemporaryChatOrder, saveStoredTemporaryChatOrder } from '../../shared/lib/stored-ui-state';
import './styles/chat-navigation.css';

function useNavigationSection(title: string, revealId?: string) {
  const [expanded, setExpanded] = useState(true);
  const listId = useId();
  // Reveal the new selection only after navigation succeeds. Opening and
  // cancelling a dialog must keep the previous fold and scroll position.
  useEffect(() => {
    if (revealId) setExpanded(true);
  }, [revealId]);
  useEffect(() => {
    if (!expanded || !revealId) return;
    const panel = document.getElementById(listId);
    if (panel) return afterDisclosureResize(panel, () => {
      panel.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    });
  }, [expanded, revealId, listId]);
  return { title, listId, expanded, toggle: () => setExpanded(value => !value) };
}

function NavigationSection({ title, listId, expanded, toggle, actions, children }:
  ReturnType<typeof useNavigationSection> & { actions?: ReactNode; children: ReactNode }) {
  return <section className="chat-nav-section">
    <div className="chat-nav-header">
      <h3>
        <button type="button" className="chat-nav-toggle" aria-expanded={expanded} aria-controls={listId} onClick={toggle}>
          <ChevronRight aria-hidden />{title}
        </button>
      </h3>
      {actions}
    </div>
    <Disclosure id={listId} open={expanded}>
      {() => <div className="temp-history-group chat-nav-tree" role="list" aria-label={title}>{children}</div>}
    </Disclosure>
  </section>;
}

function formatCompactTime(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${Math.max(1, diffSec)}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d`;
  const date = new Date(timestamp);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function TemporaryHistoryList({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }) {
  const { history: state, library, manage, deleteChat, botLabel, newGroup, newGroupWithMembers, openMemory, bot } = useChatSpace();
  const { history, archivedHistory, activeId, loading, error, refresh: onRetry, rename: onRename, archive: onArchive } = state;
  const { bots } = library;
  const botSection = useNavigationSection('Bot');
  const roomSection = useNavigationSection('房间', state.current?.group && !state.current.archived ? activeId : undefined);
  const plainSection = useNavigationSection('普通聊天');
  const drafts = useSyncExternalStore(subscribeChatDrafts, getChatDrafts);
  const draftIds = new Set(drafts.map(row => row.id));
  const byBot = new Map(bots.map(item => [item.id, item]));
  const showToast = useSettingsToast();
  const confirmation = useActionConfirmation();
  const busyTemporaryIds = useSyncExternalStore(subscribeBusyTemporaryIds, getBusyTemporaryIdsSnapshot, getBusyTemporaryIdsSnapshot);
  const [reference, setReference] = useState<ReferenceSource>();
  const subscribeDestination = useCallback((listener: () => void) => subscribeTemporary(activeId, listener), [activeId]);
  const canQuote = useSyncExternalStore(subscribeDestination,
    () => canReferenceChat(peekTemporary(activeId), { current: state.current, bot, library }));
  const [botMenu, setBotMenu] = useState<{ id: string; position: MenuPosition }>();
  useEffect(() => { setReference(undefined); }, [activeId]);
  const [showArchived, setShowArchived] = useState(false);
  const [menuState, setMenuState] = useState<
    | { id: string; anchor: HTMLButtonElement; row?: HTMLElement; x?: never; y?: never }
    | { id: string; row: HTMLElement; x: number; y: number; anchor?: never }
    | null
  >(null);
  const [renameTarget, setRenameTarget] = useState<TemporaryChatSummary | null>(null);
  const [undo, setUndo] = useState<TemporaryChatSummary | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 6500);
    return () => window.clearTimeout(timer);
  }, [undo]);
  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [order, setOrder] = useState(loadStoredTemporaryChatOrder);
  const [dragSource, setDragSource] = useState<{ id: string; archived: boolean } | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);

  const activeRows = useMemo(() => orderChatHistory(history, order.active), [history, order.active]);
  const archivedRows = useMemo(() => orderChatHistory(archivedHistory, order.archived), [archivedHistory, order.archived]);
  function ownerLabel(item: Pick<TemporaryChatSummary, 'botId' | 'botName' | 'group'>) {
    if (item.group) return groupLabel(item.group);
    const bot = item.botId && byBot.get(item.botId);
    return bot ? botLabel(bot) : item.botName || '普通聊天';
  }
  const unsent = unsentChatDrafts(drafts, state.allHistory, activeId);
  const archived = archivedRows.rows;
  const archiveId = useId();
  const dragList = dragSource?.archived ? archivedRows : activeRows;
  const source = dragSource && dragList.movable.find(item => item.id === dragSource.id);
  const dragRows = source ? dragList.movable.filter(item => dragSource.archived ||
    (Boolean(item.group) === Boolean(source.group) && !item.botId)) : [];
  const dragIndex = dragSource ? dragRows.findIndex(item => item.id === dragSource.id) : -1;

  function clearDrag() {
    setDragSource(null);
    setDropId(null);
  }

  function dropOn(item: TemporaryChatSummary) {
    const reordered = moveChatInHistory(dragList, dragIndex, dragRows.indexOf(item), dragRows);
    clearDrag();
    if (!reordered) return;
    const nextOrder = { ...order, [dragSource?.archived ? 'archived' : 'active']: reordered };
    setOrder(nextOrder);
    if (!saveStoredTemporaryChatOrder(nextOrder)) showToast('聊天排序保存失败', 'error');
  }

  const renameRow = useRef<HTMLElement | null>(null);
  function finishRename() {
    setRenameTarget(null);
    requestAnimationFrame(() => renameRow.current?.querySelector<HTMLButtonElement>('.temp-history-row')?.focus({ preventScroll: true }));
  }

  function openRename(item: TemporaryChatSummary) {
    renameRow.current = menuState?.anchor?.closest<HTMLElement>('.temp-history-row-shell') ?? menuState?.row ?? null;
    setRenameTarget(item);
    setRenameValue(item.title || '');
    setRenameError(null);
  }

  async function submitRename() {
    if (!renameTarget || renameBusy) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('请输入会话名称');
      return;
    }
    setRenameBusy(true);
    setRenameError(null);
    try {
      await onRename(renameTarget.id, trimmed);
      finishRename();
    } catch (cause) {
      setRenameError(errorText(cause));
    } finally {
      setRenameBusy(false);
    }
  }

  async function updateChat(item: TemporaryChatSummary, action: 'pin' | 'archive' | 'restore') {
    if (mutatingId) return;
    setMutatingId(item.id);
    try {
      if (action === 'pin') {
        await state.pin(item.id, !item.pinnedAt);
        return;
      }
      setUndo(null);
      const nextArchived = action === 'archive';
      await onArchive(item.id, nextArchived);
      if (nextArchived) setUndo(item);
      else showToast('已恢复聊天', 'success');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setMutatingId(null);
    }
  }

  async function discardDraft(id: string) {
    if (await confirmation.confirm({ title: '删除未发送的草稿？', description: '草稿文字和附件将永久移除。',
      confirmLabel: '删除草稿', tone: 'danger', kind: 'delete' })) evictTemporaryChat(id);
  }

  function renderRow(item: TemporaryChatSummary, isArchived: boolean) {
    const label = item.title || '聊天';
    const isActive = item.id === activeId;
    const isPinned = isChatPinned(item);
    const isRunning = busyTemporaryIds.has(item.id);
    const isBusy = mutatingId === item.id;
    const owner = item.botId && byBot.get(item.botId);
    const RowIcon = isPinned ? Pin : item.group ? Hash : MessageCircle;
    if (renameTarget?.id === item.id) return <div key={item.id} role="listitem" className="sidebar-row-shell">
      <InlineRename label="聊天名称" value={renameValue} maxLength={120} busy={renameBusy} error={renameError}
        onChange={value => { setRenameValue(value); setRenameError(null); }}
        onSave={() => void submitRename()} onCancel={finishRename} />
    </div>;
    const isMenuOpen = menuState?.id === item.id;
    const isDragging = dragSource?.id === item.id;
    const canDrop = !isPinned && dragIndex >= 0 && dragSource?.archived === isArchived && !isDragging && dragRows.includes(item);
    const dropClass = canDrop && dropId === item.id
      ? (dragRows.indexOf(item) > dragIndex ? ' drop-after' : ' drop-before')
      : '';
    return (
      <div
        key={item.id}
        role="listitem"
        className="sidebar-row-shell temp-history-row-shell"
        onDragOver={(event) => {
          if (!canDrop) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setDropId(item.id);
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          setDropId(current => current === item.id ? null : current);
        }}
        onDrop={(event) => {
          if (!canDrop) return;
          event.preventDefault();
          dropOn(item);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (!isBusy) setMenuState({ id: item.id, row: event.currentTarget, x: event.clientX, y: event.clientY });
        }}
      >
        <button
          type="button"
          className={`session-row temp-history-row${isActive ? ' is-active' : ''}${isRunning ? ' is-running' : ''}${isArchived ? ' is-archived' : ''}${isDragging ? ' is-dragging' : ''}${dropClass}`}
          aria-current={isActive ? 'page' : undefined}
          aria-description={isPinned ? '已置顶' : undefined}
          data-pinned={isPinned || undefined}
          data-overflow-hint=""
          title={ownerLabel(item) + ' · ' + label}
          draggable={!isPinned}
          onDragStart={(event) => {
            if (isPinned) { event.preventDefault(); return; }
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-pi-studio-temporary-chat', item.id);
            setDragSource({ id: item.id, archived: isArchived });
          }}
          onDragEnd={clearDrag}
          onClick={() => onOpen(item.id)}
        >
          {owner && !item.group && !isPinned ? <SubagentAvatar id={owner.avatarId} name={owner.name} still />
            : <RowIcon className={isPinned ? 'scratch-history-icon chat-space-pin' : 'scratch-history-icon'}
                role={item.group ? 'img' : undefined} aria-label={item.group ? '房间' : undefined} aria-hidden={!item.group} />}
          {state.unread.has(item.id) && !isRunning && <span className="chat-space-unread" role="status" aria-label="有新回复" />}
          {draftIds.has(item.id) && <span className="chat-space-draft">草稿</span>}
          <span className="session-title" data-hint-text="">{label}</span>
          <span className="session-meta">
            {isRunning ? (
              <span className="session-running" role="status" aria-label="聊天正在运行">
                <LiveIndicatorGlyph />
              </span>
            ) : item.group ? <span aria-label={item.group.members.length + ' 位成员'}>{item.group.members.length}</span>
            : item.updatedAt > 0 && (
              <span className="session-time">{formatCompactTime(item.updatedAt)}</span>
            )}
          </span>
        </button>
        <div className={`sidebar-row-actions${isMenuOpen ? ' is-open' : ''}`}>
          <button
            type="button"
            className="icon-button is-compact"
            aria-disabled={isBusy}
            title="更多操作"
            aria-label={`${label} 更多操作`}
            aria-haspopup="menu"
            aria-expanded={isMenuOpen}
            onClick={(event) => {
              event.stopPropagation();
              if (!isBusy) setMenuState(isMenuOpen ? null : { id: item.id, anchor: event.currentTarget });
            }}
          >
            <MoreHorizontal aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  const visibleDrafts = unsent.filter(row => !row.botId);
  const draftGroup = visibleDrafts.length ? (
    <div role="listitem" key="unsent-drafts">
      <div className="temp-history-group" aria-label="未发送的草稿" role="list">
        {visibleDrafts.map(row => (
          <div className="chat-draft-row" key={row.id} role="listitem">
            <button type="button" className="temp-history-row" onClick={() => state.resumeDraft(row.id)}>
              <MessageCircle className="scratch-history-icon" aria-hidden />
              <span className="chat-space-draft">草稿</span><span className="session-title">{row.label}</span>
            </button>
            <button type="button" className="icon-button is-compact" title="删除草稿" aria-label="删除草稿"
              onClick={() => void discardDraft(row.id)}><Trash2 aria-hidden /></button>
          </div>
        ))}
      </div>
    </div>
  ) : null;
  const rows = [...activeRows.pinned, ...activeRows.movable];
  const { contacts, rooms, plain } = chatNavigation(rows, bots, unsent, state.botId);
  const busyBots = new Set(Array.from(busyTemporaryIds, id => peekTemporary(id)?.botId));
  const menuContact = botMenu && contacts.find(contact => contact.id === botMenu.id);

  const defaults = useBotDefaultAction(menuContact?.id);

  function contactName({ bot, chats }: ChatContact) {
    return bot ? botLabel(bot) : chats[0]?.botName || '已删除的 Bot';
  }

  function openContact(contact: ChatContact) {
    setBotMenu(undefined);
    if (contact.bot && !contact.bot.unavailable) state.openBot(contact.id);
    else if (contact.chats[0]) onOpen(contact.chats[0].id);
    else if (contact.drafts[0]) state.resumeDraft(contact.drafts[0].id);
  }

  function contactActions(contact: ChatContact): MenuEntry[] {
    const { bot: owner, id, chats, drafts } = contact;
    const available = !!owner && !owner.unavailable;
    const past = archivedHistory.filter(chat => !chat.group && chat.botId === id);
    const all = [...chats, ...past];
    return [
      { label: '打开私聊', icon: MessageCircle, run: () => openContact(contact) },
      { label: '新对话', icon: SquarePen, disabled: !available, run: () => state.openBot(id, true) },
      { id: 'history', label: '历史对话', icon: History, disabled: !all.length && !drafts.length,
        submenuLabel: contactName(contact) + '的历史对话',
        submenu: chatHistoryActions(all, botDraftActions(drafts, id, state.resumeDraft), state, busyTemporaryIds, draftIds, onOpen) },
      ...(owner ? [
        { label: '聊天记忆', icon: MemoryIcon, dividerBefore: true, disabled: !available, run: () => openMemory(id) },
        { label: '编辑 Bot', icon: Pencil, run: () => manage({ botId: id }) },
        ...defaults.actions,
        { label: '与此 Bot 新建房间', icon: UsersRound, disabled: !available, run: () => newGroup(id) },
        { label: owner.pinned ? '取消固定' : '固定到顶部', icon: owner.pinned ? PinOff : Pin, disabled: !available,
          run: () => void pinChatBot(id, !owner.pinned).catch(error => showToast(errorText(error), 'error')) },
      ] : []),
    ];
  }

  function renderContact(contact: ChatContact) {
    const { id, bot: owner, chats } = contact;
    const name = contactName(contact);
    const isActive = state.botId === id && !state.current?.archived;
    const busy = busyBots.has(id) || chats.some(chat => busyTemporaryIds.has(chat.id));
    const unread = chats.some(chat => state.unread.has(chat.id));
    const hasDraft = contact.drafts.length > 0 || chats.some(chat => draftIds.has(chat.id));
    const isOpen = botMenu?.id === id;
    const note = !owner && !library.loading && !library.error ? '已删除' : owner?.unavailable ? '不可用' : hasDraft ? '草稿' : '';
    return <div key={id} role="listitem" className="chat-space-pinned" data-bot-id={id}
      onContextMenu={event => {
        event.preventDefault();
        setBotMenu({ id, position: { x: event.clientX, y: event.clientY,
          anchor: event.currentTarget.querySelector('button') ?? undefined } });
      }}>
      <button type="button" className={'temp-history-row' + (isActive ? ' is-active' : '')}
        aria-current={isActive ? 'page' : undefined} aria-label={name} data-overflow-hint="fields"
        aria-description={[busy && '正在回复', unread && '有新回复', note].filter(Boolean).join('，') || undefined}
        onClick={() => openContact(contact)}>
        {busy ? <span className="session-running chat-bot-running" role="status" aria-label="聊天正在运行"><LiveIndicatorGlyph status /></span>
          : owner ? <SubagentAvatar id={owner.avatarId} name={owner.name} still />
          : <Bot className="scratch-history-icon" aria-hidden />}
        <span className="session-title" data-hint-text="">{name}</span>
        {unread && <span className="chat-space-unread" role="status" aria-label="有新回复" />}
        {note && <span className="chat-space-draft">{note}</span>}
      </button>
      <button type="button" className="icon-button is-compact chat-bot-actions"
        aria-label={name + ' 的操作'} aria-haspopup="menu" aria-expanded={isOpen}
        title="新对话、历史对话和设置"
        onClick={event => setBotMenu(isOpen ? undefined : { id, position: { anchor: event.currentTarget, placement: 'below' } })}>
        <MoreHorizontal aria-hidden />
      </button>
    </div>;
  }

  const menuItem = menuState && state.allHistory.find(row => row.id === menuState.id);
  const menuActions: MenuAction[] = menuItem
    ? [
        ...(!menuItem.archived ? [{
          label: menuItem.pinnedAt ? '取消置顶' : '置顶聊天',
          disabled: Boolean(mutatingId),
          run: () => void updateChat(menuItem, 'pin'),
        }] : []),
        ...(canQuote ? [{
          label: '引用到当前聊天',
          run: () => setReference({ chat: menuItem, destination: activeId }),
        }] : []),
        ...(!menuItem.group && !menuItem.botId ? [{
          label: '做成 Bot',
          run: () => manage({ create: true, createFrom: menuItem.title }),
        }] : []),
        ...(menuItem.group ? [{
          label: '用这些成员新建房间',
          run: () => newGroupWithMembers(menuItem),
        }] : []),
        {
          label: '重命名',
          run: () => openRename(menuItem),
        },
        {
          disabled: Boolean(mutatingId) || busyTemporaryIds.has(menuItem.id),
          label: menuItem.archived ? '取消归档' : '归档',
          run: () => void updateChat(menuItem, menuItem.archived ? 'restore' : 'archive'),
        },
        {
          label: '删除',
          destructive: true,
          dividerBefore: true,
          disabled: busyTemporaryIds.has(menuItem.id),
          run: () => void deleteChat(menuItem),
        },
      ]
    : [];


  return (
    <div className="temp-history-container">
      <div className="chat-nav-list">
        <NavigationSection {...botSection} actions={
          <button type="button" className="chat-space-manage" onClick={() => manage()} aria-label="我的 Bot">管理</button>}>
          {contacts.map(renderContact)}
          {!contacts.length && !library.loading && !library.error && <div role="listitem">
            <button type="button" className="temp-history-row" onClick={() => manage({ create: true })}>
              <Plus className="scratch-history-icon" aria-hidden />新建 Bot
            </button>
          </div>}
        </NavigationSection>
        {menuContact && botMenu && <ActionMenu {...botMenu.position} align="start" className="chat-contact-menu"
          label={contactName(menuContact) + '的操作'}
          onClose={() => setBotMenu(undefined)} items={contactActions(menuContact)} />}
        {library.error && <div className="sidebar-list-notice" role="alert">{library.error}
          <button type="button" onClick={library.refresh}>重试</button>
        </div>}
        <NavigationSection {...roomSection} actions={
          <button type="button" className="icon-button" aria-label="新建房间"
            aria-haspopup="dialog" title="新建房间" onClick={() => newGroup()}><Plus aria-hidden /></button>}>
          {rooms.map(room => renderRow(room, false))}
        </NavigationSection>
        <NavigationSection {...plainSection} actions={
          <button type="button" className="icon-button" aria-label="新聊天" title="新聊天"
            onClick={() => onNew()}><Plus aria-hidden /></button>}>
          {draftGroup}
          {plain.map(chat => renderRow(chat, false))}
        </NavigationSection>
        {loading && !state.allHistory.length && !unsent.length && (
          <LoadingState variant="row" className="sidebar-list-notice">正在读取记录…</LoadingState>
        )}
        {error ? (
          <div className="sidebar-list-notice" role="alert">
            {error}
            {onRetry && <button type="button" onClick={onRetry}>重试</button>}
          </div>
        ) : (
          <>
            {!history.length && !unsent.length && !loading && archivedHistory.length > 0 && (
              <p className="sidebar-list-notice">当前记录均已归档</p>
            )}

            {archived.length > 0 && (
              <section className="temp-archived-section" aria-label="已归档聊天">
                <button
                  type="button"
                  className="temp-archived-toggle"
                  aria-controls={archiveId}
                  aria-expanded={showArchived}
                  onClick={() => setShowArchived(prev => !prev)}
                >
                  <ChevronRight className={showArchived ? 'is-open' : undefined} aria-hidden="true" />
                  <span>已归档</span>
                  <span className="temp-history-count">{archived.length}</span>
                </button>
                <Disclosure id={archiveId} open={showArchived}>
                  {() => (
                    <div className="temp-history-group is-archived-group" role="list">
                      {archived.map((item) => renderRow(item, true))}
                    </div>
                  )}
                </Disclosure>
              </section>
            )}
          </>
        )}
      </div>
      {reference && reference.destination === activeId && <ChatReferenceDialog source={reference} canQuote={canQuote}
        onClose={() => setReference(undefined)} />}
      {menuState && menuItem && (
        menuState.anchor ? (
          <ActionMenu
            anchor={menuState.anchor}
            items={menuActions}
            placement="below"
            align="start"
            onClose={() => setMenuState(null)}
          />
        ) : (
          <ActionMenu
            x={menuState.x}
            y={menuState.y}
            items={menuActions}
            onClose={() => setMenuState(null)}
          />
        )
      )}

      {undo && archivedHistory.some(item => item.id === undo.id) && (
        <SettingsToast tone="success" message="已归档聊天">
          <button type="button" disabled={!!mutatingId} onClick={() => void updateChat(undo, 'restore')}>撤销归档</button>
        </SettingsToast>
      )}
      {defaults.dialog}
      {confirmation.dialog}
    </div>
  );
}
