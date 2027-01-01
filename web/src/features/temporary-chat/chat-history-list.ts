import type { TemporaryChatSummary } from '../../types/chat-types';
import type { ChatBot } from '../../types/chat-bot';
import type { TemporaryState } from './temporary-chat-store';

export type DraftRow = { id: string; botId?: string; label: string };

// A draft attached to an existing conversation belongs to its history row.
export function unsentChatDrafts(drafts: readonly DraftRow[], history: readonly TemporaryChatSummary[], activeId?: string) {
  const saved = new Set(history.map(row => row.id));
  return drafts.filter(row => !saved.has(row.id) && row.id !== activeId);
}

export function botDraftActions(drafts: readonly DraftRow[], botId: string, resume: (id: string) => void) {
  return drafts.filter(row => row.botId === botId).map(({ id, label }) => ({
    id, label, description: '未发送的草稿', run: () => resume(id),
  }));
}
export type ChatContact = {
  id: string;
  bot?: ChatBot;
  chats: TemporaryChatSummary[];
  drafts: DraftRow[];
};

type ChatOwner = Pick<TemporaryChatSummary, 'botId' | 'group' | 'archived' | 'botMissing'>;

// A contact can be clicked before the history index and IndexedDB drafts are
// both available. Only the most recent request may survive that first read.
export function createBotNavigation(
  read: (id: string) => TemporaryState | undefined,
  watch: (id: string, listener: () => void) => () => void,
) {
  let ready = false;
  let pending: { botId: string; unsubscribe: () => void } | undefined;
  function cancel() {
    pending?.unsubscribe();
    pending = undefined;
  }
  function defer(botId: string, from: string) {
    if (ready) return false;
    cancel();
    let before = read(from);
    const unsubscribe = watch(from, () => {
      const now = read(from);
      // The sidebar can mount before the initial empty editor.
      if (!before && now && !now.draft && !now.images.length && !now.textFiles.length && !now.mountedPlugins.length
        && !now.pendingImageRead && !now.chatQuote && !now.recipientIds && !now.run) before = now;
      // Resolving the default model or streaming a reply isn't a new edit.
      if (now?.draft !== before?.draft || now?.images !== before?.images || now?.textFiles !== before?.textFiles
        || now?.mountedPlugins !== before?.mountedPlugins || now?.pendingImageRead !== before?.pendingImageRead
        || now?.chatQuote !== before?.chatQuote || now?.recipientIds !== before?.recipientIds
        || now?.queued !== before?.queued || now?.run !== before?.run
        || (before?.modelSettled && now?.selection !== before.selection)) cancel();
      before = now;
    });
    pending = { botId, unsubscribe };
    return true;
  }
  function finish(available?: ReadonlySet<string>) {
    ready = true;
    const id = pending?.botId;
    cancel();
    if (id && available?.has(id)) return id;
  }
  return { defer, cancel, finish };
}

// Durable ownership takes precedence over any stale in-memory canvas. A
// discarded blank canvas can fall back to a preceding saved chat or draft.
export function lastBotChat(botId: string, history: readonly TemporaryChatSummary[],
  choices: (string | null | undefined)[], lookup: (id: string) => ChatOwner | undefined) {
  const matches = (item?: ChatOwner) =>
    item?.botId === botId && !item.group && !item.archived && !item.botMissing;
  for (const id of new Set(choices)) {
    if (!id) continue;
    const saved = history.find(item => item.id === id);
    if (matches(saved ?? lookup(id))) return { id, local: !saved };
  }
  const latest = history.find(matches);
  if (latest) return { id: latest.id, local: false };
}

// A contact owns multiple private conversations. A room, even with the same
// members as another room, is a destination in its own right.
export function chatNavigation(rows: readonly TemporaryChatSummary[], bots: readonly ChatBot[],
  drafts: readonly DraftRow[], currentBotId?: string) {
  const contacts = new Map<string, ChatContact>();
  const rooms: TemporaryChatSummary[] = [];
  const plain: TemporaryChatSummary[] = [];
  const directory = new Map(bots.map(bot => [bot.id, bot]));
  function contact(id: string) {
    const existing = contacts.get(id);
    if (existing) return existing;
    const item: ChatContact = { id, bot: directory.get(id), chats: [], drafts: [] };
    contacts.set(id, item);
    return item;
  }
  // Pinning changes order only. All available identities can be contacted.
  for (const bot of bots) if (bot.pinned && !bot.unavailable) contact(bot.id);
  for (const bot of bots) if (!bot.unavailable) contact(bot.id);
  for (const row of rows) {
    if (row.archived) continue;
    if (row.group) rooms.push(row);
    else if (row.botId) contact(row.botId).chats.push(row);
    else plain.push(row);
  }
  for (const draft of drafts) if (draft.botId) contact(draft.botId).drafts.push(draft);
  if (currentBotId && directory.has(currentBotId)) contact(currentBotId);
  return { contacts: [...contacts.values()], rooms, plain };
}

// Reusing the same roster without naming the group produces identical titles.
export function chatHistoryOptions(rows: readonly TemporaryChatSummary[]) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.title, (counts.get(row.title) ?? 0) + 1);
  return rows.map(({ id, title, archived, createdAt }) => ({
    id, label: (archived ? '已归档 · ' : '') + title,
    description: counts.get(title) === 1 ? undefined : '创建于 ' +
      new Date(createdAt).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'medium' }),
  }));
}

export function isChatPinned(chat: TemporaryChatSummary) {
  return !chat.archived && Boolean(chat.pinnedAt);
}

export function orderChatHistory(history: readonly TemporaryChatSummary[], order: readonly string[]) {
  const rows = [...history];
  if (order.length) {
    const positions = new Map(order.map((id, index) => [id, index]));
    // New chats come before manually sorted chats in their original recent-first order.
    rows.sort((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
  }
  const pinned = rows.filter(isChatPinned).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
  return { rows, pinned, movable: pinned.length ? rows.filter(row => !isChatPinned(row)) : rows };
}

export function moveChatInHistory(list: ReturnType<typeof orderChatHistory>, from: number, to: number,
  visible = list.movable) {
  const moving = visible.map(row => row.id);
  if (from < 0 || to < 0 || from >= moving.length || to >= moving.length || from === to) return;
  moving.splice(to, 0, ...moving.splice(from, 1));
  // Only reorder visible, unpinned slots so unpinning restores the old position.
  let next = 0;
  const slots = new Set(moving);
  return list.rows.map(row => slots.has(row.id) ? moving[next++] : row.id);
}
