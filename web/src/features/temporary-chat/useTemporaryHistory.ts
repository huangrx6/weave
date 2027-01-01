import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TemporaryChatSummary, TemporaryMountedPlugin } from '../../types/chat-types';
import { createEmptyModelSelection } from '../../types/model-types';
import { errorText } from '../../shared/lib/error-text';
import { sameGroup } from './chat-group-members';
import { createBotNavigation, lastBotChat } from './chat-history-list';
import {
  appendTemporaryReference,
  evictTemporaryChat,
  hasChatDraft,
  peekTemporary,
  prepareTemporaryHistory,
  retainTemporaryCanvas,
  subscribeTemporary,
  subscribeTemporaryHistory,
  temporaryState,
  updateTemporary,
} from './temporary-chat-store';

type NewChatOptions = {
  botId?: string;
  draftText?: string;
  prompt?: string;
  autoSubmit?: boolean;
  mountedPlugins?: TemporaryMountedPlugin[];
};

const lastChatKey = (botId: string) => 'weave:chat:last-visited:' + botId;

// Store only ids. A stale pointer is never used to look up a chat until
// its owner and archive status have been verified against the live index.
function lastVisited(botId: string) {
  try { return localStorage.getItem(lastChatKey(botId)); } catch { return null; }
}

export function useTemporaryHistory(active: boolean) {
  const [activeId, setActiveId] = useState<string>(() => crypto.randomUUID());
  const subscribe = useCallback((listener: () => void) =>
    active ? subscribeTemporary(activeId, listener) : () => {}, [active, activeId]);
  const selection = useSyncExternalStore(subscribe, () => {
    const chat = active ? peekTemporary(activeId) : undefined;
    return chat?.modelSettled && chat.historyStatus !== 'loading' ? chat.selection : undefined;
  });
  const draftBotId = useSyncExternalStore(subscribe, () => peekTemporary(activeId)?.botId);
  const hasDraft = useSyncExternalStore(subscribe, () => hasChatDraft(peekTemporary(activeId)));
  const currentId = useRef(activeId);
  const currentActive = useRef(active);
  const recent = useRef(new Map<string, string>());
  const [botNavigation] = useState(() => createBotNavigation(peekTemporary, subscribeTemporary));
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const [allHistory, setAllHistory] = useState<TemporaryChatSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const history = useMemo(() => allHistory.filter(item => !item.archived), [allHistory]);
  const archivedHistory = useMemo(() => allHistory.filter(item => Boolean(item.archived)), [allHistory]);
  const current = allHistory.find(item => item.id === activeId);
  const botId = current?.botId ?? draftBotId;

  useLayoutEffect(() => botNavigation.cancel, [active, botNavigation]);

  useLayoutEffect(() => {
    currentId.current = activeId;
    currentActive.current = active;
    if (!active) return;
    setUnread(ids => {
      if (!ids.has(activeId)) return ids;
      const next = new Set(ids);
      next.delete(activeId);
      return next;
    });
    if (!botId || current?.archived || current?.botMissing) return;
    recent.current.set(botId, activeId);
    if (current || hasDraft) {
      try { localStorage.setItem(lastChatKey(botId), activeId); } catch { /* in-memory navigation remains available */ }
    }
  }, [active, activeId, botId, current, hasDraft]);

  const refresh = useCallback(() => {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    void window.piApi.temporaryHistory({ includeArchived: true }).then(rows => {
      if (request !== generation.current) return;
      for (const row of rows) {
        const chat = peekTemporary(row.id);
        if (chat) {
          const groupChanged = !sameGroup(chat.group, row.group);
          if (chat.botMissing !== row.botMissing || chat.archived !== row.archived || groupChanged) {
            updateTemporary(row.id, { botMissing: row.botMissing, archived: row.archived,
              ...(groupChanged && { group: row.group }) });
          }
        }
      }
      setAllHistory(rows);
      setLoaded(true);
    }).catch(cause => {
      if (request === generation.current) setError(errorText(cause));
    }).finally(() => {
      if (request === generation.current) setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    refresh();
    const unsubscribe = subscribeTemporaryHistory(refresh);
    const unsubscribeBots = window.piApi.onTeamStateChanged(event => {
      if (event.kind === 'bot') refresh();
    });
    return () => { unsubscribe(); unsubscribeBots(); generation.current++; };
  }, [active, refresh]);

  useEffect(() => retainTemporaryCanvas(activeId), [activeId]);

  const startNew = useCallback((options?: NewChatOptions, onReuseDraft?: (id: string) => void) => {
    botNavigation.cancel();
    const previous = peekTemporary(currentId.current);
    const reusable = previous?.historyStatus === 'ready' && !previous.group && !previous.botMissing && !previous.archived
      && !previous.noTools && previous.settings.modelMode === 'follow' && Object.keys(previous.settings).length === 1
      && previous.botId === options?.botId && !previous.messages.length && !previous.busy && !hasChatDraft(previous);
    const id = reusable ? currentId.current : crypto.randomUUID();
    if (!reusable) temporaryState(id, createEmptyModelSelection());
    updateTemporary(id, {
      botId: options?.botId,
      draft: options?.prompt ?? options?.draftText ?? '',
      autoSubmit: options?.autoSubmit ?? false,
      mountedPlugins: options?.mountedPlugins ?? [],
    });
    currentId.current = id;
    setActiveId(id);
    if (reusable) onReuseDraft?.(id);
    return id;
  }, [botNavigation]);

  const open = useCallback((id: string) => {
    botNavigation.cancel();
    prepareTemporaryHistory(id);
    currentId.current = id;
    setActiveId(id);
  }, [botNavigation]);

  const saveGroupSummary = useCallback((saved: TemporaryChatSummary, openNew: boolean, excerpt?: string) => {
    // Discard an index read started before the membership change. An empty
    // group is already persisted and must be opened via the normal reader.
    setAllHistory(rows => [saved, ...rows.filter(item => item.id !== saved.id)]);
    if (openNew) {
      open(saved.id);
      if (excerpt) appendTemporaryReference(saved.id, excerpt, saved.group);
    } else if (!sameGroup(peekTemporary(saved.id)?.group, saved.group)) {
      updateTemporary(saved.id, { group: saved.group });
    }
    refresh();
  }, [open, refresh]);

  const resumeDraft = useCallback((id: string) => {
    botNavigation.cancel();
    currentId.current = id;
    setActiveId(id);
  }, [botNavigation]);

  const openBot = useCallback((id: string, fresh = false) => {
    if (!fresh) {
      if (botNavigation.defer(id, currentId.current)) {
        if (error) refresh();
        return;
      }
      const target = lastBotChat(id, allHistory, [recent.current.get(id), lastVisited(id)], peekTemporary);
      if (target) return target.local ? resumeDraft(target.id) : open(target.id);
    }
    startNew({ botId: id });
  }, [allHistory, botNavigation, error, open, refresh, resumeDraft, startNew]);

  const finishDraftRecovery = useCallback((available?: ReadonlySet<string>) => {
    const id = botNavigation.finish(available);
    if (id && currentActive.current) openBot(id);
  }, [botNavigation, openBot]);

  const rename = useCallback(async (id: string, title: string) => {
    const updated = await window.piApi.temporaryRename(id, title);
    setAllHistory(prev => prev.map(item => (item.id === id ? { ...item, ...updated } : item)));
  }, []);

  const pin = useCallback(async (id: string, pinned: boolean) => {
    const { pinnedAt } = await window.piApi.temporaryPin({ id, pinned });
    // Keep the latest title, members and archive state. Only the sidebar
    // ranks pins so the last private chat still resolves by recency.
    setAllHistory(rows => rows.map(row => row.id === id && row.pinnedAt !== pinnedAt ? { ...row, pinnedAt } : row));
  }, []);

  // A background completion or a stale archive response must never steal focus.
  const leaveIfCurrent = useCallback((id: string) => {
    if (currentId.current === id) startNew();
  }, [startNew]);

  useEffect(() => window.piApi.onTemporary(event => {
    if (event.type === 'deleted') leaveIfCurrent(event.id);
    if ((event.type === 'done' || event.type === 'error')
      && (!currentActive.current || currentId.current !== event.id)) {
      setUnread(ids => new Set(ids).add(event.id));
    }
  }), [leaveIfCurrent]);

  const archive = useCallback(async (id: string, archived: boolean) => {
    const updated = await window.piApi.temporaryArchive(id, archived);
    updateTemporary(id, { archived });
    setAllHistory(prev => prev.map(item => (item.id === id ? { ...item, ...updated } : item)));
    if (archived) leaveIfCurrent(id);
  }, [leaveIfCurrent]);

  const remove = useCallback(async (id: string, forgetMemories = false) => {
    await window.piApi.temporaryDelete(id, { forgetMemories });
    evictTemporaryChat(id);
    setAllHistory(prev => prev.filter(item => item.id !== id));
    leaveIfCurrent(id);
  }, [leaveIfCurrent]);

  return {
    active, activeId, botId, current, unread,
    resumeDraft, selection, history, archivedHistory, allHistory,
    loaded, loading, error, refresh, startNew, open, openBot, finishDraftRecovery, saveGroupSummary, rename, pin, archive, remove,
  };
}
