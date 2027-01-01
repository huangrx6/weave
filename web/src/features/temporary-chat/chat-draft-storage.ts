import { openDatabase, STORE_NAME, transactionComplete } from '../conversation/composer/composer-storage.ts';
import type { ChatMessage, ChatModelChoice, TemporaryChatSummary } from '../../types/chat-types';
import { concreteThinkingLevels, createEmptyModelSelection } from '../../types/model-types.ts';
import type { ChatDraft, TemporaryState } from './temporary-chat-store';
import { recipients } from './group-recipients.ts';

// One record per chat, separate from the project composer's "current" snapshot.
// Persist user input only. A pending input is a recovery copy, never authorization
// to submit. Its request id is matched against Durable when the chat reopens.
type SavedDraft = {
  version: 1;
  id: string;
  saved: boolean;
  botId?: string;
  revision?: number;
  input: ChatDraft;
  failed?: TemporaryState['failedDraft'];
  pending?: TemporaryState['pendingDraft'];
  otherDrafts?: ChatDraft[];
  wasQueued?: boolean;
  unsavedChoice?: ChatModelChoice;
};

export function copyInput(source: ChatDraft): ChatDraft {
  const { draft, images, textFiles, recipientIds, chatQuote, addressedByQuote, literalMention, retryRequestId, noTools } = source;
  return { draft, images, textFiles, recipientIds, chatQuote, addressedByQuote, literalMention, retryRequestId, noTools };
}

export function hasInput(source: ChatDraft) {
  return Boolean(source.draft || source.images.length || source.textFiles.length || source.chatQuote || source.recipientIds?.length);
}

function copyRequest(source: TemporaryState['pendingDraft']) {
  return source && { ...copyInput(source), retryRequestId: source.retryRequestId };
}

export function hasConfirmedQuestion(messages: ChatMessage[]) {
  return messages.some(message => message.role === 'user' && (message.timestamp ?? 0) >= 0);
}

export function snapshotChatDraft(id: string, state: TemporaryState): SavedDraft | undefined {
  if (state.botMissing || !(hasInput(state) || state.failedDraft || state.pendingDraft || state.otherDrafts?.length)) return;
  const saved = !!state.group || hasConfirmedQuestion(state.messages);
  return {
    version: 1, id, saved,
    ...(!saved && state.settings && { unsavedChoice: {
      settings: state.settings,
      ...(state.settings.modelMode === 'fixed' && { modelRef: state.selection.modelRef, thinkingLevel: state.selection.thinkingLevel }),
    } }),
    botId: state.botId, revision: state.group?.revision, input: copyInput(state),
    failed: copyRequest(state.failedDraft), pending: copyRequest(state.pendingDraft),
    otherDrafts: state.otherDrafts?.map(copyInput),
    wasQueued: state.queued || state.restoredQueue,
  };
}

function validInput(input: ChatDraft, group: boolean) {
  const quote = input?.chatQuote;
  return typeof input?.draft === 'string' && input.draft.length <= 2_000_000
    && (input.noTools === undefined || typeof input.noTools === 'boolean')
    && Array.isArray(input.images) && input.images.length <= 8
    && input.images.every(image => typeof image?.name === 'string' && typeof image.id === 'string'
      && typeof image.data === 'string' && image.data.length <= 14_000_000 && typeof image.mimeType === 'string' && /^image\/(png|gif|webp|jpeg)$/.test(image.mimeType))
    && Array.isArray(input.textFiles) && input.textFiles.length <= 8
    && input.textFiles.every(file => typeof file?.name === 'string' && typeof file.text === 'string')
    && input.textFiles.reduce((size, file) => size + file.text.length, 0) <= 100_000
    && (input.retryRequestId === undefined || typeof input.retryRequestId === 'string' && /^[\w-]{1,100}$/.test(input.retryRequestId))
    && (input.addressedByQuote === undefined || group && typeof input.addressedByQuote === 'boolean')
    && (input.literalMention === undefined || group && typeof input.literalMention === 'string')
    && (input.recipientIds === undefined || group && Array.isArray(input.recipientIds)
      && input.recipientIds.length <= 6 && input.recipientIds.every(id => typeof id === 'string'))
    && (!quote || group && typeof quote.requestId === 'string' && typeof quote.text === 'string' && quote.text.length <= 4000
      && (quote.replyIndex === undefined || Number.isSafeInteger(quote.replyIndex) && quote.replyIndex > 0)
      && (quote.speakerId === undefined || typeof quote.speakerId === 'string')
      && (quote.speakerName === undefined || typeof quote.speakerName === 'string'));
}

export function restoreChatDraft(record: SavedDraft, owner: TemporaryChatSummary | undefined, bots: ReadonlySet<string>) {
  if (record?.version !== 1 || typeof record.saved !== 'boolean' || typeof record.id !== 'string' || !/^[\w-]{1,100}$/.test(record.id)) return;
  const { input, failed, pending, otherDrafts, botId, revision } = record;
  if (revision !== undefined && !Number.isSafeInteger(revision)) return;
  if (record.saved && !owner || owner && (record.id !== owner.id || botId !== owner.botId || owner.botMissing)) return;
  if (botId !== undefined && (typeof botId !== 'string' || !bots.has(botId))) return;
  const group = owner?.group;
  // Earlier v1 snapshots of a newly created group could contain only its
  // forwarded text. Preserve it for the same chat, requiring a fresh audience.
  const excerpt = group && !record.saved && !botId && revision === undefined && !failed && !pending && !otherDrafts && !record.wasQueued
    && input?.draft && !input.images?.length && !input.textFiles?.length && !input.chatQuote && !input.recipientIds
    && !input.retryRequestId;
  if ((!excerpt && !!group !== (revision !== undefined)) || !validInput(input, !!group)
      || failed && (!validInput(failed, !!group) || !failed.retryRequestId)
      || pending && (failed || !validInput(pending, !!group) || !pending.retryRequestId)
      || otherDrafts && (!Array.isArray(otherDrafts) || !otherDrafts.every(item => validInput(item, !!group)))) return;
  function checked(source: ChatDraft) {
    const value = copyInput(source);
    // Never broaden a saved address to all members if the roster changed.
    if (group && (value.recipientIds ? !recipients(group, value.recipientIds).length
      : revision !== group.revision)) {
      value.recipientIds = [];
      value.addressedByQuote = false;
    }
    return value;
  }
  // Existing chats always use the host's policy. New chats have no row yet,
  // so retain their restrictions (including private memory) with the draft.
  const choice = !owner && !record.saved ? record.unsavedChoice : undefined;
  const { settings, modelRef, thinkingLevel } = choice ?? {};
  if (settings && (typeof settings !== 'object' || Object.entries(settings).some(([key, value]) =>
    key === 'modelMode' ? value !== 'follow' && value !== 'fixed'
      : !['toolsDisabled', 'skillsDisabled', 'mcpDisabled', 'memoryDisabled', 'alwaysAsk', 'roomReadOnly'].includes(key) || typeof value !== 'boolean'))) return;
  const fixed = settings?.modelMode === 'fixed';
  if (fixed && (!modelRef || typeof modelRef !== 'string' || !thinkingLevel ||
      thinkingLevel !== 'default' && !concreteThinkingLevels.includes(thinkingLevel))) return;
  return {
    ...(settings && { settings, modelSettled: false, selection: {
      ...createEmptyModelSelection(), ...(fixed && modelRef && thinkingLevel && { modelRef, thinkingLevel }),
    } }),
    ...checked(input), botId, group, archived: owner?.archived,
    failedDraft: failed && { ...checked(failed), retryRequestId: failed.retryRequestId },
    pendingDraft: pending && { ...checked(pending), retryRequestId: pending.retryRequestId },
    otherDrafts: otherDrafts?.map(checked),
    restoredQueue: record.wasQueued === true, queued: false, autoSubmit: false,
  };
}

const prefix = 'chat-draft:';
const pending = new Map<string, SavedDraft | undefined>();
let db: IDBDatabase | undefined;
let opening: Promise<IDBDatabase> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let report: ((text: string) => void) | undefined;
let warned = false;

async function database() {
  if (db) return db;
  opening ??= openDatabase(indexedDB).then(handle => {
    const release = () => { handle.close(); if (db === handle) db = undefined; };
    handle.onversionchange = handle.onclose = release;
    return db = handle;
  }).finally(() => { opening = undefined; });
  return opening;
}

export async function flushChatDrafts() {
  clearTimeout(timer);
  timer = undefined;
  if (!pending.size) return true;
  try {
    // A warm connection lets pagehide enqueue the transaction synchronously.
    const handle = db ?? await database();
    if (!pending.size) return true;
    const transaction = handle.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const batch = new Map(pending);
    for (const [id, row] of batch) {
      if (row) store.put(row, prefix + id);
      else store.delete(prefix + id);
    }
    await transactionComplete(transaction);
    // Keep failed writes for the next edit or pagehide. A newer edit always wins.
    for (const [id, row] of batch) if (pending.get(id) === row) pending.delete(id);
    warned = false;
    return true;
  } catch {
    if (!warned) report?.('草稿暂时无法保存，退出前请保留一份副本。');
    warned = true;
    return false;
  }
}

export function watchChatDraftStorage(onError: (text: string) => void) {
  report = onError;
  window.addEventListener('pagehide', flushChatDrafts);
  return () => {
    window.removeEventListener('pagehide', flushChatDrafts);
    report = undefined;
    void flushChatDrafts();
  };
}

export function saveChatDraft(id: string, state?: TemporaryState) {
  if (!globalThis.indexedDB) return;
  const row = state && snapshotChatDraft(id, state);
  pending.set(id, row);
  if (!row || row.wasQueued) { void flushChatDrafts(); return; }
  timer ??= setTimeout(flushChatDrafts, 180);
}

export async function readChatDrafts(): Promise<SavedDraft[]> {
  if (!globalThis.indexedDB) return [];
  const handle = await database();
  const transaction = handle.transaction(STORE_NAME, 'readonly');
  const store = transaction.objectStore(STORE_NAME);
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  const keys = store.getAllKeys(range);
  const rows = store.getAll(range);
  await transactionComplete(transaction);
  return rows.result.filter((row, index) => typeof row?.id === 'string' && prefix + row.id === keys.result[index]);
}
