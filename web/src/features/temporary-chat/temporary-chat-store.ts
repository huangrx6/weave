import { readChatAttachment } from './chat-attachments.ts';
import { guideQuestion } from '../conversation/outline/guide-text.ts';
import type { DraftRow } from './chat-history-list.ts';
import type { ChatGroup, ChatGroupMember, ChatMessage, ChatModelChoice, ChatQuote, ChatResourceRequest, ChatSettings, TemporaryChatSummary, TemporaryMountedPlugin } from '../../types/chat-types';
import { availableMembers, leadingMention, recipients, unfinishedGroupTurn, unresolvedMention } from './group-recipients.ts';
import { createEmptyModelSelection, type ModelSelection } from '../../types/model-types.ts';
import { errorText } from '../../shared/lib/error-text.ts';
import { normalizeComposerText } from '../conversation/composer/references.ts';
import { temporaryChatCanSubmit } from './temporary-chat-input.ts';
import { copyInput, flushChatDrafts, hasConfirmedQuestion, hasInput, readChatDrafts, restoreChatDraft, saveChatDraft } from './chat-draft-storage.ts';

export type TemporaryImage = { id: string; name: string; data: string; mimeType: string };
export type ChatDraft = {
  noTools?: boolean;
  retryRequestId?: string;
  chatQuote?: ChatQuote;
  addressedByQuote?: boolean;
  recipientIds?: string[];
  literalMention?: string;
  draft: string;
  images: TemporaryImage[];
  textFiles: { name: string; text: string }[];
};
export type TemporaryState = ChatDraft & {
  settings: ChatSettings;
  savingSettings?: boolean;
  compacting?: boolean;
  group?: ChatGroup;
  /** Match automatic speaker events to this turn only. */
  discussionRequest?: string;
  discussionNotice?: string;
  choosing?: number;
  // Ephemeral roster IDs only. These are not committed recipients.
  considering?: string[];
  reviewing?: boolean;
  waitingIds?: string[];
  speaking?: { speaker: ChatGroupMember; index: number; total?: number };
  botId?: string;
  botName?: string;
  botMissing?: boolean;
  archived?: boolean;
  messages: ChatMessage[];
  pendingImageRead?: symbol;
  mountedPlugins: TemporaryMountedPlugin[];
  selection: ModelSelection;
  modelSettled: boolean;
  needsModelSetup?: boolean;
  busy: boolean;
  queued?: boolean;
  restoredQueue?: boolean;
  pendingDraft?: ChatDraft & { retryRequestId: string };
  failedDraft?: ChatDraft & { retryRequestId: string };
  otherDrafts?: ChatDraft[];
  error: string;
  run: number;
  /** Includes room selection time, even when Durable admits the first speaker later. */
  runStartedAt?: number;
  autoSubmit?: boolean;
  historyStatus: 'loading' | 'failed' | 'ready';
};

const chats = new Map<string, TemporaryState>();

function admitted(messages: ChatMessage[], requestId?: string) {
  return !!requestId && messages.some(item => item.role === 'user' && item.chatRequestId === requestId &&
    ((item.timestamp ?? 0) >= 0 || (item.chatDiscussion && item.chatRecipients?.length)));
}

// A receipt may arrive after IPC reported failure, including on the next
// history read. Only unchanged inputs still carry the original request id.
function retireRetries(state: TemporaryState, messages: ChatMessage[]) {
  const patch: Partial<TemporaryState> = {};
  if (admitted(messages, state.retryRequestId)) {
    Object.assign(patch, copyInput({ draft: '', images: [], textFiles: [] }), { queued: false, restoredQueue: false });
  }
  if (admitted(messages, state.failedDraft?.retryRequestId)) patch.failedDraft = undefined;
  if (state.otherDrafts) {
    const held = state.otherDrafts.filter(input => !admitted(messages, input.retryRequestId));
    if (held.length !== state.otherDrafts.length) patch.otherDrafts = held.length ? held : undefined;
  }
  return patch;
}

// A receipt from Durable supersedes the recovery copy. Before the receipt,
// keep any new input separate, even when it's just a quote or a mention.
function reconcileDraft(state: TemporaryState) {
  const input = state.pendingDraft;
  if (!input) return;
  const accepted = admitted(state.messages, input.retryRequestId);
  if (!accepted && (state.busy || state.historyStatus !== 'ready')) return;
  state.pendingDraft = undefined;
  if (accepted) return;
  if (hasInput(state) || state.pendingImageRead) state.failedDraft = input;
  else Object.assign(state, input);
}

// A slow disk read must not undo an edit, a send or deletion during startup.
let editedBeforeLoad: Set<string> | undefined = new Set();

export async function recoverChatDrafts(history: TemporaryChatSummary[], bots: ReadonlySet<string>, signal: AbortSignal) {
  if (!editedBeforeLoad) return;
  const stored = await readChatDrafts();
  if (signal.aborted || !editedBeforeLoad) return;
  const owners = new Map(history.map(row => [row.id, row]));
  for (const record of stored) {
    if (!record || editedBeforeLoad.has(record.id)) continue;
    const id = record.id;
    const owner = owners.get(id);
    const restored = restoreChatDraft(record, owner, bots);
    if (!restored) {
      if (typeof id === 'string' && record.version === 1) saveChatDraft(id);
      continue;
    }
    const active = chats.get(id);
    if (active?.busy || active?.compacting || hasChatDraft(active)) continue;
    if (owner) prepareTemporaryHistory(id);
    const chat = temporaryState(id, createEmptyModelSelection());
    const resetModel = !restored.selection && restored.botId && !owner && restored.botId !== chat.botId;
    const next = { ...chat, ...restored, ...(resetModel && { selection: createEmptyModelSelection(), modelSettled: false }) };
    const retired = retireRetries(next, next.messages);
    Object.assign(next, retired);
    reconcileDraft(next);
    if (Object.keys(retired).length || (restored.pendingDraft && !next.pendingDraft)) saveChatDraft(id, next);
    chats.set(id, next);
    syncDraft(id, next);
    listeners.get(id)?.forEach(listener => listener());
  }
  editedBeforeLoad = undefined;
}

export function discardBotDrafts(botId: string) {
  for (const [id, state] of chats) {
    if (state.botId !== botId || !hasChatDraft(state)) continue;
    updateTemporary(id, { botMissing: true, draft: '', images: [], textFiles: [], pendingImageRead: undefined,
      failedDraft: undefined, pendingDraft: undefined, otherDrafts: undefined, mountedPlugins: [], queued: false });
  }
}
// An unsent model change belongs to its chat even when the transcript is evicted.
const modelOverrides = new Map<string, ChatModelChoice>();

export function chatResourceRequest(chatId: string, chat: TemporaryState, settings = chat.settings): ChatResourceRequest {
  return {
    chatId, botId: chat.botId, settings, noTools: chat.noTools,
    recipientIds: chat.recipientIds, discussion: !!chat.group && chat.recipientIds === undefined,
    mountedPlugins: chat.mountedPlugins.map(plugin => plugin.id),
  };
}

export function selectChatModel(id: string, selection: ModelSelection, mode: ChatSettings['modelMode'] = 'fixed') {
  const state = chats.get(id);
  if (!state) return;
  const settings = { ...state.settings, modelMode: mode };
  if (state.messages.length || state.group) {
    modelOverrides.set(id, { settings, modelRef: selection.modelRef, thinkingLevel: selection.thinkingLevel });
  }
  updateTemporary(id, { settings, selection, modelSettled: true, needsModelSetup: false, error: '' });
}

// An empty private draft has no durable row until its first send. A room
// already exists as soon as its member list is saved.
export async function saveChatSettings(id: string, settings: ChatSettings, selection?: ModelSelection) {
  const state = chats.get(id);
  if (!state || state.historyStatus !== 'ready' || state.archived || state.botMissing || state.savingSettings || state.compacting) {
    throw new Error('当前聊天暂时无法修改设置');
  }
  if (state.busy) {
    if (!selection) throw new Error('请在回复结束后修改聊天设置');
    selectChatModel(id, selection, settings.modelMode);
    return;
  }
  if (state.group || hasConfirmedQuestion(state.messages)) {
    const { modelRef, thinkingLevel } = selection ?? state.selection;
    updateTemporary(id, { savingSettings: true });
    try {
      const saved = await window.piApi.temporarySetSettings({
        id, settings, ...(settings.modelMode === 'fixed' && { modelRef, thinkingLevel }),
      });
      settings = saved.settings ?? settings;
      modelOverrides.delete(id);
      historyChanged();
    } finally {
      updateTemporary(id, { savingSettings: false });
    }
  }
  updateTemporary(id, { settings, ...(selection && { selection, modelSettled: true, needsModelSetup: false, error: '' }) });
}

// Unavailable choices stay attached to their chat. Switching models is a
// local decision; only an empty catalog needs the global setup screen.
export async function readChatModel(chatId: string, botId?: string,
  previous?: ChatModelChoice, recipientIds?: string[]) {
  const settings = previous?.settings;
  const { modelRef = '', thinkingLevel = 'default' } = settings?.modelMode === 'follow' ? {} : previous ?? {};
  try {
    const selection = await window.piApi.temporaryModel({
      chatId, botId, ...(settings && { settings }), ...(recipientIds?.length && { recipientIds }),
      ...(modelRef && { modelRef, thinkingLevel }),
    });
    return { selection, modelSettled: true, needsModelSetup: false };
  } catch (error) {
    const selection = { ...createEmptyModelSelection(), modelRef, label: modelRef, thinkingLevel,
      unavailable: true, unavailableReason: errorText(error) };
    let needsModelSetup = false;
    try {
      needsModelSetup = !(await window.piApi.models()).models.length;
    } catch { /* A catalog read error can be retried in the picker. */ }
    return { selection, modelSettled: true, needsModelSetup };
  }
}
const listeners = new Map<string, Set<() => void>>();
const historyListeners = new Set<() => void>();
const busyListeners = new Set<() => void>();
let busyIdsSnapshot: ReadonlySet<string> = new Set();

export function hasChatDraft(state?: TemporaryState): state is TemporaryState {
  return Boolean(state && (hasInput(state) || state.pendingImageRead || state.failedDraft || state.otherDrafts?.length
    || (!state.busy && state.pendingDraft) || (!state.messages.length && state.mountedPlugins.length)));
}

let drafts: DraftRow[] = [];
const draftListeners = new Set<() => void>();
export function getChatDrafts() { return drafts; }
export function subscribeChatDrafts(listener: () => void) {
  draftListeners.add(listener);
  return () => { draftListeners.delete(listener); };
}

// Only the history menus subscribe to draft labels. No unsent content
// goes into the persistent history index, tab titles or search palette.
function syncDraft(id: string, state?: TemporaryState) {
  const row = drafts.find(item => item.id === id);
  if (hasChatDraft(state)) {
    const label = guideQuestion(state.draft.slice(0, 512)).slice(0, 48) || state.textFiles[0]?.name || state.images[0]?.name || '未发送的消息';
    if (row && row.label === label && row.botId === state.botId) return;
    drafts = [{ id, botId: state.botId, label }, ...drafts.filter(item => item !== row)];
  } else if (row) drafts = drafts.filter(item => item !== row);
  else return;
  draftListeners.forEach(listener => listener());
}

function refreshBusySnapshot() {
  const next = new Set<string>();
  chats.forEach((state, id) => {
    if (state.busy || state.compacting) next.add(id);
  });
  if (next.size === busyIdsSnapshot.size && [...next].every((id) => busyIdsSnapshot.has(id))) {
    return;
  }
  busyIdsSnapshot = next;
  busyListeners.forEach((listener) => listener());
}

export function subscribeBusyTemporaryIds(listener: () => void) {
  busyListeners.add(listener);
  return () => { busyListeners.delete(listener); };
}

export function getBusyTemporaryIdsSnapshot(): ReadonlySet<string> {
  return busyIdsSnapshot;
}
const pendingHistory = new Set<string>();
const reading = new Map<string, symbol>();
const canvasChats = new Set<string>();
const releaseAfterReply = new Set<string>();
let listening = false;
let nextRun = 0;

type DraftContext = {
  current?: TemporaryChatSummary;
  bot?: { unavailable?: string };
  library: { loading: boolean; error: string };
};

// The open room receives roster events before the sidebar refreshes. Use its
// live membership when available, even while an excerpt dialog is open.
export function chatDraftAccess(state: Pick<TemporaryState, 'group' | 'botId' | 'archived' | 'botMissing'>, context?: DraftContext) {
  const current = context?.current;
  const group = state.group ?? current?.group;
  const nobody = !!group && !availableMembers(group).length;
  const archived = !!(state.archived || current?.archived);
  const missing = !!(state.botMissing || current?.botMissing ||
    ((state.botId || current?.botId) && context && !context.bot && !context.library.loading && !context.library.error));
  return { missing, archived, nobody, readOnly: !!(missing || archived || nobody || context?.bot?.unavailable) };
}

export function canReferenceChat(state: TemporaryState | undefined, context: DraftContext): state is TemporaryState {
  return !!state && state.historyStatus === 'ready' && !state.autoSubmit && !state.queued && !chatDraftAccess(state, context).readOnly;
}

export function appendTemporaryReference(id: string, reference: string, createdGroup?: ChatGroup) {
  const state = temporaryState(id, createEmptyModelSelection());
  if (chatDraftAccess({ ...state, group: state.group ?? createdGroup }).readOnly) return;
  // A new group's excerpt can be the only edit before quitting. Bind its
  // initial snapshot to the roster before the asynchronous history read.
  updateTemporary(id, { draft: [state.draft, reference].filter(Boolean).join('\n\n'), autoSubmit: false,
    ...(createdGroup && !state.group && { group: createdGroup }) });
}

export function prepareTemporaryHistory(id: string) {
  if (!chats.has(id)) pendingHistory.add(id);
}

export function subscribeTemporaryHistory(listener: () => void) {
  historyListeners.add(listener);
  return () => { historyListeners.delete(listener); };
}

function historyChanged() {
  historyListeners.forEach(listener => listener());
}

export function temporaryState(id: string, selection: ModelSelection) {
  if (!chats.has(id)) {
    chats.set(id, {
      settings: { modelMode: 'follow' },
      messages: [],
      draft: '',
      images: [],
      textFiles: [],
      mountedPlugins: [],
      selection,
      modelSettled: Boolean(selection.modelRef),
      busy: false,
      error: '',
      run: 0,
      autoSubmit: false,
      historyStatus: pendingHistory.delete(id) ? 'loading' : 'ready',
    });
  }
  if (!listening) {
    listening = true;
    window.piApi.onTemporary(event => {
      if (event.type === 'memory') return;
      if (event.type === 'group') {
        updateTemporary(event.id, { group: event.group });
        historyChanged();
        return;
      }
      if (event.type === 'discussionStopped') {
        const state = chats.get(event.id);
        if (!state) return;
        updateTemporary(event.id, { messages: state.messages.map(message =>
          (message.chatDiscussion || message.chatHandoffs) && message.chatRequestId === event.requestId
            ? { ...message, chatDiscussionStopped: true } : message) });
        return;
      }
      if (event.type === 'choosing' || event.type === 'discussionNotice' || event.type === 'speaker') {
        const state = chats.get(event.id);
        if (!state?.busy) return;
        let start = state.messages.length - 1;
        while (start >= 0 && state.messages[start].role !== 'user') start--;
        const question = state.messages[start];
        const direct = question?.chatHandoffs && event.requestId === question.chatRequestId;
        if (event.type === 'speaker' && !event.discussion && !direct) {
          if (!state.discussionRequest) updateTemporary(event.id, {
            speaking: { speaker: event.speaker, index: event.index, total: event.total },
          });
          return;
        }
        if (!event.requestId || (!direct && event.requestId !== state.discussionRequest)) return;
        if (event.type === 'discussionNotice') {
          updateTemporary(event.id, { discussionNotice: event.message });
        } else if (event.type === 'choosing') {
          updateTemporary(event.id, { choosing: event.index, considering: event.peerIds, reviewing: event.reviewing, waitingIds: event.waitingIds, speaking: undefined });
        } else {
          const { speaker, index, requestId } = event;
          const messages = state.messages.map(item =>
            (item.chatDiscussion || item.chatHandoffs) && item.chatRequestId === requestId &&
              !item.chatRecipients?.some(m => m.id === speaker.id && m.replyIndex === speaker.replyIndex)
              ? { ...item, chatRecipients: [...(item.chatRecipients ?? []), speaker] } : item);
          updateTemporary(event.id, { messages, choosing: undefined, considering: undefined, reviewing: undefined, waitingIds: event.waitingIds, speaking: { speaker, index } });
        }
        return;
      }
      if (event.type === 'done' || event.type === 'title' || event.type === 'archived' || event.type === 'pin') {
        if (event.type === 'archived') updateTemporary(event.id, { archived: event.archived });
        historyChanged();
        return;
      }
      if (event.type === 'deleted') {
        evictTemporaryChat(event.id);
        historyChanged();
        return;
      }
      if (event.type === 'plugins') {
        const state = chats.get(event.id);
        if (state) updateTemporary(event.id, { mountedPlugins: event.mountedPlugins || [] });
        return;
      }
      if (event.type === 'message' && event.message?.role === 'user') historyChanged();
      const state = chats.get(event.id);
      if (!state) return;
      if (event.type === 'error') {
        updateTemporary(event.id, { error: event.message || '回复未完成', queued: false });
        return;
      }
      const message = event.message;
      if (!message) return;
      const messages = [...state.messages];
      let index = messages.findIndex(item => item.role === message.role && (
        message.chatSpeaker && message.chatRequestId
          ? item.chatSpeaker?.id === message.chatSpeaker.id && item.chatSpeaker.replyIndex === message.chatSpeaker.replyIndex && item.chatRequestId === message.chatRequestId
          : item.role === 'user' && message.chatRequestId
          ? item.chatRequestId === message.chatRequestId
          : item.timestamp === message.timestamp
      ));
      if (message.role === 'user' && !message.chatRequestId && index < 0) {
        index = messages.findIndex(item => item.role === 'user' && (item.timestamp ?? 0) < 0);
      }
      if (index < 0) messages.push(message);
      else if ((message.chatDiscussion || message.chatHandoffs) && messages[index].chatRecipients) {
        // Durable's first user snapshot can arrive after later admissions.
        const admitted = messages[index].chatRecipients ?? [];
        messages[index] = { ...message,
          ...((message.chatRecipients?.length ?? 0) < admitted.length && { chatRecipients: admitted }),
          ...(messages[index].chatDiscussionStopped && { chatDiscussionStopped: true }) };
      } else messages[index] = message;
      updateTemporary(event.id, { messages, ...(message.role === 'user' && retireRetries(state, [message])) });
    });
  }
  return chats.get(id)!;
}

export async function loadTemporaryRecord(id: string) {
  const initial = chats.get(id);
  if (reading.has(id) || initial?.historyStatus !== 'loading') return;
  const token = Symbol();
  reading.set(id, token);
  try {
    const record = await window.piApi.temporaryRead(id);
    if (!record) throw new Error('找不到这段聊天。');
    const choice = modelOverrides.get(id) ?? record;
    const model = await readChatModel(id, record.botId, choice, initial.recipientIds);
    if (reading.get(id) === token) {
      // Model resolution can finish after membership/archival events.
      // Never roll back those live updates with the earlier history read.
      const live = chats.get(id)!;
      updateTemporary(id, {
        ...retireRetries(live, record.messages),
        messages: record.messages,
        group: live.group && live.group !== initial.group && live.group.revision >= (record.group?.revision ?? 0)
          ? live.group : record.group,
        botId: record.botId,
        botName: record.botName,
        botMissing: record.botMissing,
        settings: choice.settings ?? { modelMode: record.modelRef ? 'fixed' : 'follow' },
        archived: live.archived !== initial.archived ? live.archived : record.archived,
        mountedPlugins: record.mountedPlugins ?? [],
        ...model,
        historyStatus: 'ready',
        error: '',
      });
    }
  } catch (error) {
    if (reading.get(id) === token) updateTemporary(id, { historyStatus: 'failed', modelSettled: true, error: errorText(error) });
  } finally {
    if (reading.get(id) === token) reading.delete(id);
  }
}

export function evictTemporaryChat(id: string) {
  editedBeforeLoad?.add(id);
  saveChatDraft(id);
  modelOverrides.delete(id);
  chats.delete(id);
  syncDraft(id);
  pendingHistory.delete(id);
  reading.delete(id);
  releaseAfterReply.delete(id);
  refreshBusySnapshot();
  listeners.get(id)?.forEach(listener => listener());
}

export function peekTemporary(id: string) { return chats.get(id); }
export function subscribeTemporary(id: string, listener: () => void) {
  if (!listeners.has(id)) listeners.set(id, new Set());
  listeners.get(id)!.add(listener);
  return () => {
    const current = listeners.get(id);
    current?.delete(listener);
    if (!current?.size) listeners.delete(id);
  };
}
// A reply initially targets its author. Explicit recipients take priority,
// including an invalidated selection which must never become a broadcast.
export function setGroupQuote(id: string, quote?: ChatQuote) {
  const state = chats.get(id);
  if (!state?.group || state.archived || state.historyStatus !== 'ready') return;
  if (state.recipientIds && !state.addressedByQuote) {
    updateTemporary(id, { chatQuote: quote });
    return;
  }
  const speaker = quote?.speakerId;
  const available = speaker && recipients(state.group, [speaker]).length;
  updateTemporary(id, { chatQuote: quote, addressedByQuote: !!speaker,
    recipientIds: speaker ? available ? [speaker] : [] : undefined });
}

// Keep both inputs in their original conversation. A later failed retry may
// add another draft, so rotate them rather than overwriting the previous one.
export function switchChatDraft(id: string, choice: 'restore' | 'keep' | 'next') {
  const state = chats.get(id);
  if (!state || state.historyStatus !== 'ready' || state.busy || state.pendingImageRead || state.archived || state.botMissing) return;
  const others = [...(state.otherDrafts ?? [])];
  const failed = state.failedDraft;
  if (choice === 'keep') {
    if (!failed) return;
    updateTemporary(id, { failedDraft: undefined, otherDrafts: [failed, ...others], error: '' });
    return;
  }
  const input = choice === 'restore' ? failed : !failed && others.shift();
  if (!input) return;
  if (hasInput(state)) others.push(copyInput(state));
  updateTemporary(id, { ...copyInput(input), failedDraft: undefined, otherDrafts: others.length ? others : undefined,
    restoredQueue: false, queued: false, autoSubmit: false, error: '' });
}

export function updateTemporary(id: string, patch: Partial<TemporaryState>) {
  const current = chats.get(id);
  if (!current) return;
  const next = { ...current, ...patch };
  if ('recipientIds' in patch && !('addressedByQuote' in patch)) next.addressedByQuote = undefined;
  if (next.literalMention && leadingMention(next.draft) !== next.literalMention) next.literalMention = undefined;
  const rosterChanged = patch.group && current.group && (patch.group.revision !== current.group.revision ||
    patch.group.members.some((member, i) => member.id !== current.group?.members[i]?.id ||
      member.unavailable !== current.group?.members[i]?.unavailable));
  // Revalidate every draft when room membership changes.
  if (rosterChanged) {
    const recheck = <T extends ChatDraft>(draft: T): T =>
      draft.recipientIds && recipients(next.group!, draft.recipientIds).length ? draft
        : { ...draft, recipientIds: [], addressedByQuote: false };
    if (next.pendingDraft) next.pendingDraft = recheck(next.pendingDraft);
    if (next.failedDraft) next.failedDraft = recheck(next.failedDraft);
    if (next.otherDrafts) next.otherDrafts = next.otherDrafts.map(recheck);
  }
  if (rosterChanged && (current.recipientIds ? !recipients(patch.group!, current.recipientIds).length
    : current.draft || current.images.length || current.textFiles.length || current.chatQuote || current.pendingImageRead)) {
    next.recipientIds = [];
    next.addressedByQuote = false;
  }
  const settingsChanged = next.settings !== current.settings || next.noTools !== current.noTools;
  const modelChanged = current.modelSettled && (next.selection.modelRef !== current.selection.modelRef
    || next.selection.thinkingLevel !== current.selection.thinkingLevel);
  const draftChanged = patch.draft !== undefined && patch.draft !== current.draft
    || patch.images || patch.textFiles || patch.pendingImageRead || settingsChanged || modelChanged || patch.mountedPlugins
    || 'chatQuote' in patch || 'recipientIds' in patch || 'literalMention' in patch || rosterChanged;
  if (draftChanged && !patch.retryRequestId && !(current.historyStatus === 'loading' && patch.historyStatus === 'ready')) next.retryRequestId = undefined;
  if (current.queued && (draftChanged || patch.botMissing || patch.archived || patch.error)) next.queued = false;
  if (next.pendingDraft && (patch.messages || !next.busy)) reconcileDraft(next);
  const inputChanged = next.draft !== current.draft || next.images !== current.images || next.textFiles !== current.textFiles
    || next.chatQuote !== current.chatQuote || next.recipientIds !== current.recipientIds || next.literalMention !== current.literalMention
    || next.failedDraft !== current.failedDraft || next.otherDrafts !== current.otherDrafts || next.retryRequestId !== current.retryRequestId
    || next.queued !== current.queued || settingsChanged;
  // Shutdown may interrupt the running turn before the renderer disappears.
  // Keep a visible reminder even if that interruption cancelled the queue.
  if (inputChanged && !next.failedDraft) next.restoredQueue = !!(current.queued && !next.queued &&
    (patch.error || patch.restoredQueue || rosterChanged || patch.archived));
  const firstReceipt = patch.messages && !next.group && hasChatDraft(next) &&
    !hasConfirmedQuestion(current.messages) && hasConfirmedQuestion(next.messages);
  const groupResolved = !current.group && next.group && hasChatDraft(next);
  if (groupResolved || firstReceipt || inputChanged || next.pendingDraft !== current.pendingDraft
    || next.restoredQueue !== current.restoredQueue || (next.botMissing && !current.botMissing)) {
    editedBeforeLoad?.add(id);
    saveChatDraft(id, next);
  }
  chats.set(id, next);
  syncDraft(id, next);
  if (next.busy !== current.busy || next.compacting !== current.compacting) refreshBusySnapshot();
  listeners.get(id)?.forEach(listener => listener());
}

function releaseTemporary(id: string) {
  reading.delete(id);
  pendingHistory.delete(id);
  releaseAfterReply.delete(id);
  if (chats.delete(id)) {
    syncDraft(id);
    refreshBusySnapshot();
    void window.piApi.temporaryClose(id).catch(() => {});
  }
}

function leaveCanvas(id: string) {
  if (canvasChats.has(id)) return;
  const state = chats.get(id);
  if (state?.busy || state?.compacting) releaseAfterReply.add(id);
  else if (!hasChatDraft(state)) releaseTemporary(id);
}

// Keep in-flight imports with the draft across view changes. A deleted or
// recreated conversation must never receive the previous draft's images.
export async function addTemporaryImages(id: string, files: File[]) {
  const state = chats.get(id);
  if (!files.length || !state || state.historyStatus !== 'ready' || state.archived || state.botMissing || state.pendingImageRead) return;
  const token = Symbol();
  updateTemporary(id, { pendingImageRead: token, error: '' });
  try {
    const images: TemporaryImage[] = [];
    const textFiles: ChatDraft['textFiles'] = [];
    let size = state.textFiles.reduce((sum, item) => sum + item.text.length, 0);
    let encoded = state.images.reduce((sum, item) => sum + item.data.length, 0);
    const failed: string[] = [];
    for (const file of files) {
      if (chats.get(id)?.pendingImageRead !== token) return;
      try {
        const item = await readChatAttachment(file);
        if ('data' in item) {
          if (state.images.length + images.length >= 8) throw new Error('图片和视频抽帧合计最多 8 张');
          if (!item.data || item.data.length > 14_000_000 || encoded + item.data.length > 40_000_000) {
            throw new Error('图片总大小超限，请压缩后重试');
          }
          images.push(item);
          encoded += item.data.length;
        } else {
          if (state.textFiles.length + textFiles.length >= 8) throw new Error('最多添加 8 份文档');
          if (size + item.text.length > 100_000) throw new Error('文档合计最多 10 万字');
          textFiles.push(item);
          size += item.text.length;
        }
      } catch (error) {
        failed.push('「' + file.name + '」' + errorText(error));
      }
    }
    const latest = chats.get(id);
    if (latest?.pendingImageRead === token) updateTemporary(id, {
      images: [...latest.images, ...images], textFiles: [...latest.textFiles, ...textFiles],
      error: failed.length ? '未添加 ' + failed.slice(0, 3).join('；') + (failed.length > 3 ? '等 ' + failed.length + ' 个文件' : '') : '',
    });
  } finally {
    if (chats.get(id)?.pendingImageRead === token) {
      updateTemporary(id, { pendingImageRead: undefined });
      leaveCanvas(id);
    }
  }
}

export function retainTemporaryCanvas(id: string) {
  canvasChats.add(id);
  releaseAfterReply.delete(id);
  return () => {
    canvasChats.delete(id);
    // React can reattach the same surface within this commit.
    queueMicrotask(() => leaveCanvas(id));
  };
}

export async function unmountTemporaryPlugin(id: string, pluginId: string) {
  const state = chats.get(id);
  if (!state) return;
  const next = state.mountedPlugins.filter((plugin) => plugin.id !== pluginId);
  const escapedId = encodeURIComponent(pluginId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rawEscapedId = pluginId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenPattern = new RegExp(`\\$\\[plugin:(?:${escapedId}|${rawEscapedId})\\|[^\\]\\r\\n|]+\\]\\s*`, 'gu');
  const nextDraft = state.draft ? state.draft.replace(tokenPattern, '') : state.draft;
  updateTemporary(id, { mountedPlugins: next, draft: nextDraft });
  if (state.messages.length > 0 && window.piApi?.temporarySetPlugins) {
    try {
      const res = await window.piApi.temporarySetPlugins(id, next.map((plugin) => plugin.id));
      if (chats.has(id)) updateTemporary(id, { mountedPlugins: res.mountedPlugins });
    } catch (error) {
      if (chats.has(id)) updateTemporary(id, { error: errorText(error) });
    }
  }
}

export async function compactChat(id: string) {
  const state = chats.get(id);
  if (!state || state.historyStatus !== 'ready' || state.archived || state.botMissing ||
      state.busy || state.compacting || state.savingSettings || !hasConfirmedQuestion(state.messages)) {
    throw new Error('当前聊天暂时无法压缩');
  }
  updateTemporary(id, { compacting: true });
  try {
    return await window.piApi.temporaryCompact(id);
  } finally {
    updateTemporary(id, { compacting: false });
    if (releaseAfterReply.delete(id)) leaveCanvas(id);
  }
}

export function canSendChat(state: TemporaryState) {
  if (state.compacting || state.savingSettings || !state.modelSettled) return false;
  if (state.chatQuote && !state.group) return false;
  if (state.group && (unresolvedMention(state.draft, state.literalMention)
    || !recipients(state.group, state.recipientIds).length)) return false;
  return state.historyStatus === 'ready' && !state.archived && !state.botMissing && !state.failedDraft && temporaryChatCanSubmit({
    draft: state.draft,
    imageCount: state.images.length,
    textFileCount: state.textFiles.length,
    modelRef: state.selection.modelRef,
    unavailable: state.selection.unavailable || state.images.length > 0 && state.selection.supportsImages === false,
    readingImages: !!state.pendingImageRead,
  });
}

// A stop while the recovery copy is being committed must prevent dispatch.
// Once the IPC has started, cancellation belongs to the runtime.
const preparing = new Map<string, number>();
export async function stopTemporarySend(id: string) {
  updateTemporary(id, { queued: false });
  if (preparing.delete(id)) return;
  await window.piApi.temporaryStop(id);
}

export async function sendTemporary(id: string) {
  const state = chats.get(id);
  if (!state || state.busy || !canSendChat(state)) return;
  const text = normalizeComposerText(state.draft);
  const run = ++nextRun;
  const stamp = -Date.now();
  const requestId = state.retryRequestId || crypto.randomUUID();
  const selected = modelOverrides.get(id);
  const textFiles = state.textFiles.length ? state.textFiles : undefined;
  const chosen = state.group && recipients(state.group, state.recipientIds);
  const discussion = !!state.group && state.recipientIds === undefined;
  const { chatQuote } = state;
  const pendingDraft = { ...copyInput(state), retryRequestId: requestId,
    recipientIds: discussion ? undefined : chosen?.map(member => member.id) };
  const message: ChatMessage = { role: 'user', timestamp: stamp, chatRequestId: requestId, textFiles,
    ...(chosen && { chatRecipients: discussion ? [] : chosen, chatQuote }),
    ...(discussion && { chatDiscussion: true }),
    ...(!discussion && chosen?.length === 1 && { chatHandoffs: true }),
    content: [{ type: 'text', text }, ...state.images.map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }))] };
  updateTemporary(id, { busy: true, pendingDraft, queued: false, noTools: undefined, speaking: undefined, recipientIds: undefined, chatQuote: undefined,
    discussionRequest: discussion ? requestId : undefined, choosing: undefined, considering: undefined, reviewing: undefined, waitingIds: undefined,
    error: '', draft: '', images: [], textFiles: [], run, runStartedAt: -stamp, messages: [...state.messages, message] });
  let success = false;
  try {
    if (globalThis.indexedDB) {
      preparing.set(id, run);
      const saved = await flushChatDrafts();
      if (preparing.get(id) !== run || chats.get(id)?.run !== run) throw new Error('消息发送已取消');
      if (!saved) throw new Error('草稿未能保存，消息未发送，请稍后重试。');
      preparing.delete(id);
    }
    const result = await window.piApi.temporaryPrompt({
      id, requestId, textFiles, ...(state.botId && { botId: state.botId }),
      ...(state.group && chosen && { groupRevision: state.group.revision,
        ...(discussion ? { discussion: true } : { recipientIds: chosen.map(member => member.id) }) }),
      ...(chatQuote && { chatQuote: { requestId: chatQuote.requestId, text: chatQuote.text,
        ...(chatQuote.speakerId && { speakerId: chatQuote.speakerId }),
        ...(chatQuote.replyIndex && { replyIndex: chatQuote.replyIndex }) } }),
      text,
      images: state.images,
      settings: state.settings,
      ...(state.noTools && { noTools: true }),
      modelRef: state.selection.modelRef,
      thinkingLevel: state.selection.thinkingLevel,
      mountedPlugins: state.mountedPlugins.map((plugin) => plugin.id),
    });
    if (result?.ok === false) throw new Error('未能完成回复，请检查消息后重试。');
    if (selected && selected === modelOverrides.get(id)) modelOverrides.delete(id);
    success = true;
  } catch (error) {
    const current = chats.get(id);
    if (!current || current.run !== run) return;
    updateTemporary(id, { error: errorText(error), queued: false, ...(current.pendingDraft && {
      messages: current.messages.filter(item => item.timestamp !== stamp || item.chatRequestId !== requestId),
    }) });
  } finally {
    if (preparing.get(id) === run) preparing.delete(id);
    const latest = chats.get(id);
    if (latest?.run === run) {
      const tail = latest.messages.at(-1);
      const queued = latest.queued && success && !latest.error && tail?.role === 'assistant'
        && !tail.errorMessage && !['aborted', 'error', 'toolUse'].includes(tail.stopReason ?? '')
        && (!latest.group || (tail.chatRequestId === requestId && !tail.streaming && !unfinishedGroupTurn(latest.messages)));
      updateTemporary(id, { busy: false, runStartedAt: undefined, queued: false, speaking: undefined, discussionRequest: undefined, choosing: undefined, considering: undefined, reviewing: undefined, waitingIds: undefined,
        ...(success && { pendingDraft: undefined }),
        ...(latest.queued && !queued && { restoredQueue: true }) });
      if (queued) void sendTemporary(id);
      if (releaseAfterReply.delete(id)) leaveCanvas(id);
    }
    historyChanged();
  }
}
