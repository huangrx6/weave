import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Archive, ArchiveRestore, ChevronDown, FolderInput, Hash, MessagesSquare, MoreHorizontal, Pencil, Pin, PinOff, SquarePen, Trash2, UsersRound } from 'lucide-react';
import { ActionMenu, type MenuAction, type MenuEntry } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { usePanelNavigation } from '../../shared/ui/PanelDock';
import { InlineRename } from '../../shared/ui/InlineRename';
import { useBotSettings } from '../agents/bot-settings-context';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { useChatBots, type ChatBot } from './chat-bot-library';
import { relatedChats } from './chat-group-members';
import { chatHistoryActions } from './chat-history-actions';
import { botDraftActions, isChatPinned, orderChatHistory, unsentChatDrafts } from './chat-history-list';
import { discardBotDrafts, getBusyTemporaryIdsSnapshot, getChatDrafts, peekTemporary, recoverChatDrafts, subscribeBusyTemporaryIds, subscribeChatDrafts } from './temporary-chat-store';
import { watchChatDraftStorage } from './chat-draft-storage';
import { ChatSpaceContext, useChatSpace, type ChatSource, type ChatSpaceHistory } from './chat-space-context';
import { stageProjectExcerpt } from './chat-project-handoff';
import { ChatMemoryPanel, type MemorySelection } from './ChatMemory';
import { ChatExcerpt } from './ChatExcerpt';
import { RoomRoster } from './GroupReply';
import { ChatGroupDialog } from './ChatGroupDialog';
import './styles/chat-space.css';

const ChatRequestEventsDrawer = lazy(() => import('../usage/ThreadRequestEventsDrawer')
  .then(module => ({ default: module.ChatRequestEventsDrawer })));

export function ChatSpaceProvider({ history, children }: { history: ChatSpaceHistory; children: ReactNode }) {
  const library = useChatBots();
  const { bots, refresh } = library;
  const { openBotSettings } = useBotSettings();
  const { activate } = usePanelNavigation();
  const [callsOpen, setCallsOpen] = useState(false);
  const [groupDialog, setGroupDialog] = useState<{
    current?: TemporaryChatSummary; initialMembers?: string[]; excerpt?: string;
  }>();
  const [memory, setMemory] = useState<{ botId: string; selection?: MemorySelection }>();
  const [locate, setLocate] = useState<ChatSource>();
  const [excerpt, setExcerpt] = useState('');
  const confirmation = useActionConfirmation();
  const toast = useToast();
  useEffect(() => watchChatDraftStorage(toast.error), [toast.error]);
  useEffect(() => {
    if (!history.loaded || history.error || library.loading || library.error) return;
    const controller = new AbortController();
    void recoverChatDrafts(history.allHistory, new Set(bots.map(bot => bot.id)), controller.signal)
      .then(() => {
        if (!controller.signal.aborted) history.finishDraftRecovery(new Set(bots.filter(bot => !bot.unavailable).map(bot => bot.id)));
      }, () => {
        if (controller.signal.aborted) return;
        history.finishDraftRecovery();
        toast.error('暂时无法恢复本地草稿，请重新打开聊天空间。');
      });
    return () => controller.abort();
  }, [history.loaded, history.allHistory, history.error, history.finishDraftRecovery, library.loading, library.error, bots, toast.error]);
  useEffect(() => window.piApi.onTeamStateChanged(event => {
    if (event.kind === 'bot' && event.deleted && event.id) discardBotDrafts(event.id);
  }), []);
  const bot = bots.find(row => row.id === history.botId);
  const labels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of bots) counts.set(name, (counts.get(name) ?? 0) + 1);
    return (item: ChatBot) => (counts.get(item.name) ?? 0) > 1 ? item.name + ' · ' + item.id.slice(-6) : item.name;
  }, [bots]);

  useEffect(() => {
    if (history.active) refresh();
    else { setGroupDialog(undefined); setMemory(undefined); setExcerpt(''); setLocate(undefined); setCallsOpen(false); }
  }, [history.active, refresh]);

  async function deleteChat(chat: TemporaryChatSummary) {
    let forget = false;
    const scoped = chat.botId && !chat.botMissing;
    const ok = await confirmation.confirm({
      title: '删除聊天「' + (chat.title || '未命名') + '」？',
      description: chat.group ? '房间里的消息、草稿和附件会永久删除，成员和私聊将保留。' : scoped
        ? '消息、草稿、附件和待确认建议会永久删除。已保存的记忆默认保留，多段聊天共同形成的记忆请在记忆中管理。'
        : '消息、草稿和附件将永久删除，无法恢复。',
      checkbox: scoped ? { label: '同时忘记仅来自这段聊天的记忆', onChange: checked => { forget = checked; } } : undefined,
      confirmLabel: '删除聊天', tone: 'danger', kind: 'delete',
    });
    if (!ok) return;
    try {
      await history.remove(chat.id, forget);
      toast.success('已删除聊天');
    } catch (cause) { toast.error(cause); }
  }

  function newGroupWithMembers(source: TemporaryChatSummary, text?: string) {
    if (source.group) setGroupDialog({ initialMembers: source.group.members.map(member => member.id), excerpt: text });
  }

  const closeMemory = () => {
    setMemory(undefined);
    refresh();
    history.refresh();
  };
  return <ChatSpaceContext.Provider value={{
    history, library, bot, botLabel: labels, deleteChat,
    manage: options => openBotSettings({ origin: 'chat', ...options }),
    newGroup: botId => setGroupDialog({ initialMembers: botId ? [botId] : undefined }),
    newGroupWithMembers,
    newGroupFromHere: text => {
      if (history.current?.group) return newGroupWithMembers(history.current, text);
      const initialMembers = bot && !bot.unavailable && !history.current?.botMissing ? [bot.id] : [];
      setGroupDialog({ initialMembers, excerpt: text });
    },
    manageGroup: () => { if (history.current?.group) setGroupDialog({ current: history.current }); },
    openCalls: () => callsOpen ? activate('聊天调用记录') : setCallsOpen(true),
    openMemory: (botId, selection) => setMemory({ botId, selection }),
    quote: setExcerpt, locate, showSource: setLocate, clearLocation: () => setLocate(undefined),
  }}>
    {children}
    {history.active && callsOpen && <Suspense fallback={null}>
      <ChatRequestEventsDrawer chatId={history.activeId}
        title={history.current?.title || (bot ? labels(bot) : history.current?.botName || (history.botId ? 'Bot' : '普通聊天'))}
        onClose={() => setCallsOpen(false)} />
    </Suspense>}
    {history.active && memory && <ChatMemoryPanel key={memory.botId} botId={memory.botId}
      name={bots.find(row => row.id === memory.botId)?.name || 'Bot'}
      selection={memory.selection} history={history.allHistory}
      onClose={() => setMemory(undefined)}
      onNew={() => {
        closeMemory();
        history.openBot(memory.botId, true);
      }}
      onLocate={source => {
        closeMemory();
        setLocate(source);
        history.open(source.chatId);
      }}
      onDelete={deleteChat} />}
    {history.active && excerpt && <ChatExcerpt text={excerpt} onClose={() => setExcerpt('')} />}
    {history.active && groupDialog && <ChatGroupDialog chat={groupDialog.current} initialMembers={groupDialog.initialMembers}
      excerpt={groupDialog.excerpt} onCreated={() => setExcerpt('')} onClose={() => setGroupDialog(undefined)} />}
    {confirmation.dialog}
  </ChatSpaceContext.Provider>;
}

export function ChatSpaceHeader({ actionsTarget }: { actionsTarget: HTMLElement | null }) {
  const { history, bot, botLabel, deleteChat, openCalls, manageGroup } = useChatSpace();
  const { botId, activeId, current, allHistory } = history;
  const [menu, setMenu] = useState<{ anchor: HTMLElement; kind: 'more' | 'threads' }>();
  const [rename, setRename] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const busyIds = useSyncExternalStore(subscribeBusyTemporaryIds, getBusyTemporaryIdsSnapshot);
  const busy = busyIds.has(activeId);
  const name = bot ? botLabel(bot) : current?.botName || (botId ? 'Bot' : '普通聊天');
  const group = current?.group;
  const pinned = current && isChatPinned(current);
  const drafts = useSyncExternalStore(subscribeChatDrafts, () => menu ? getChatDrafts() : null);
  const threads: MenuAction[] = [];
  if (menu && drafts) {
    const related = relatedChats(allHistory, botId, group);
    const { pinned, movable } = orderChatHistory(related, []);
    const unsent = botId ? botDraftActions(unsentChatDrafts(drafts, allHistory, activeId), botId, history.resumeDraft) : [];
    const ordered = [...pinned, ...movable.filter(row => !row.archived), ...movable.filter(row => row.archived)];
    threads.push(...chatHistoryActions(ordered, unsent, history, busyIds, new Set(drafts.map(row => row.id))));
  }
  const usable = bot && !bot.unavailable && !current?.botMissing;
  const toggle = (anchor: HTMLElement, kind: NonNullable<typeof menu>['kind']) =>
    setMenu(previous => previous?.kind === kind ? undefined : { anchor, kind });
  useEffect(() => { setMenu(undefined); setRename(undefined); setError(''); }, [activeId]);

  const newThread: MenuAction = { label: '新对话', icon: SquarePen, run: () => history.startNew({ botId }) };
  const historyLabel = group ? '相同成员的房间' : botId ? '全部聊天' : '全部普通聊天';
  const actions: MenuEntry[] = menu?.kind === 'threads' ? [
    ...(usable ? [newThread] : []),
    ...threads.map((item, i) => i === 0 ? { ...item, sectionLabel: '历史对话', dividerBefore: !!usable } : item),
  ] : [
    ...(group ? [{ label: '管理房间成员', icon: UsersRound, run: manageGroup }] : []),
    { label: '调用记录', icon: Activity, run: openCalls },
    { id: 'related', label: historyLabel, icon: MessagesSquare, disabled: !threads.length, submenu: threads },
    ...(current && !current.archived ? [{
      label: pinned ? '取消置顶' : '置顶聊天', icon: pinned ? PinOff : Pin, dividerBefore: true,
      run: () => void history.pin(current.id, !pinned).catch(toast.error),
    }] : []),
    ...(current ? [
      { label: '重命名', icon: Pencil, dividerBefore: current.archived, run: () => { setRename(current.title); setError(''); } },
      { label: '在项目中继续', disabled: busy, icon: FolderInput, run: () => {
        const messages = peekTemporary(activeId)?.messages;
        const answer = messages?.slice().reverse().find(message => message.role === 'assistant');
        if (!answer) { toast.info('还没有可以转交的回答'); return; }
        void import('./conversation-guide').then(({ publicAnswer }) => {
          const text = publicAnswer([answer], false);
          if (text) stageProjectExcerpt(text);
          else toast.info('还没有可以转交的回答');
        });
      } },
      { label: current.archived ? '取消归档' : '归档', icon: current.archived ? ArchiveRestore : Archive,
        disabled: busy, run: () => void history.archive(activeId, !current.archived).catch(toast.error) },
    ] : []),
    ...(current ? [{ label: '删除聊天', destructive: true, icon: Trash2, dividerBefore: true,
      disabled: busy, run: () => void deleteChat(current) }] : []),
  ];

  return <div className="chat-space-header">
    {botId && <>
      <button className="spatial-crumb chat-space-owner" type="button" aria-label={name + '的对话'}
        aria-haspopup="menu" aria-expanded={menu?.kind === 'threads'} onClick={event => toggle(event.currentTarget, 'threads')}>
        {bot && <SubagentAvatar id={bot.avatarId} name={name} still />}
        <span>{name}</span><ChevronDown aria-hidden />
      </button>
      <span className="spatial-header-slash" aria-hidden>/</span>
    </>}
    {group && <Hash className="chat-room-hash" aria-hidden />}
    {rename !== undefined ? <InlineRename label="聊天名称" maxLength={120} value={rename} onChange={setRename}
      busy={saving} error={error} onCancel={() => setRename(undefined)} onSave={title => {
        setSaving(true);
        void history.rename(activeId, title).then(() => setRename(undefined)).catch(cause => setError(errorText(cause)))
          .finally(() => setSaving(false));
      }} /> : <strong className={'chat-space-title' + (!botId ? ' chat-space-owner' : '')} title={current?.title}>
        {current?.title || (botId ? '新对话' : '普通聊天')}
      </strong>}
    {group && rename === undefined && <RoomRoster group={group} />}
    {actionsTarget && createPortal(
      <button type="button" className="window-nav-btn" aria-label="聊天选项" title="聊天选项"
        aria-haspopup="menu" aria-expanded={menu?.kind === 'more'} onClick={event => toggle(event.currentTarget, 'more')}>
        <MoreHorizontal aria-hidden />
      </button>, actionsTarget)}
    {menu && <ActionMenu anchor={menu.anchor} placement="below" align={menu.kind === 'more' ? 'end' : 'start'}
      className={menu.kind === 'threads' ? 'chat-history-menu' : 'chat-options-menu'}
      label={menu.kind === 'threads' ? name + '的对话' : '聊天选项'}
      initialFocus={menu.kind === 'threads' ? activeId : undefined}
      items={actions} onClose={() => setMenu(undefined)} />}
  </div>;
}
