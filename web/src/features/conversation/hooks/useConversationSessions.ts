import type { ComposerEditorHandle } from '../composer/ComposerEditor';
import { useState } from 'react';
import { useStableCallback } from '../../../shared/lib/use-stable-callback';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ChatMessage } from '../../../types/chat-types';
import type {
  ConversationPage,
} from '../../../types/durable-types';
import type {
  ModelSelection,
} from '../../../types/model-types';
import {
  createEmptyModelSelection,
} from '../../../types/model-types';
import type {
  PiSessionSummary,
  PiWorkspace,
} from '../../../shell/layout/app-types';
import {
  clearComposerDraft,
  composerDraftKeyForNew,
  composerDraftKeyForSession,
  moveComposerDraft,
  type ComposerDraft,
} from '../composer/composer-drafts';
import { loadTranscriptWindow } from '../transcript/transcript-load.ts';
import { preloadMarkdownRenderer } from '../../../shared/markdown/Markdown';
import { errorText } from '../../../shared/lib/error-text';
import type { ComposerMenuState } from '../composer/useComposerSuggestions';
import type { ModelPickerRequest } from '../../models/model-picker-requests';
import type { SessionStateForPersistence } from './useMessageDelivery';

type Setter<T> = Dispatch<SetStateAction<T>>;
type SessionState = SessionStateForPersistence;
export type TranscriptCacheEntry = {
  at: number;
  detail: NonNullable<SessionState> & Pick<ConversationPage,
    'updatedAt' | 'messages' | 'running' | 'model' | 'requestId' | 'compacting'>;
};

type ConversationSessionsDependencies = {
  onNavigate: () => void;
  onPresent: (cwd: string, session: { id: string; title: string } | null, focus?: boolean) => void;
  session: SessionState;
  sessionRef: MutableRefObject<SessionState>;
  sessionLoadRef: MutableRefObject<number>;
  workspace: string;
  workspaces: PiWorkspace[];
  settingsOpen: boolean;
  canLeaveSettings: () => Promise<boolean>;
  defaultModelSelection: ModelSelection;
  defaultModelWorkspaceRef: MutableRefObject<string>;
  modelRevisionRef: MutableRefObject<Map<string, number>>;
  modelWriteResultsRef: MutableRefObject<Map<string, { revision: number; selection: ModelSelection }>>;
  transcriptCacheRef: MutableRefObject<Map<string, TranscriptCacheEntry>>;
  composerDraftKeyRef: MutableRefObject<string>;
  composerDraftsRef: MutableRefObject<Map<string, ComposerDraft>>;
  requestRef: MutableRefObject<string | null>;
  composerEditorRef: MutableRefObject<ComposerEditorHandle | null>;
  setSettingsOpen: Setter<boolean>;
  setSessionLoading: Setter<boolean>;
  setSession: Setter<SessionState>;
  setModelSelection: Setter<ModelSelection>;
  setDefaultModelSelection: Setter<ModelSelection>;
  setMessages: Setter<ChatMessage[]>;
  setComposerMenu: Setter<ComposerMenuState | null>;
  setModelPickerRequest: Setter<ModelPickerRequest | null>;
  setBusy: Setter<boolean>;
  setCompaction: Setter<{ active: boolean; reason?: string }>;
  setRetryInfo: Setter<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>;
  setError: Setter<string | null>;
  loadState: () => Promise<void>;
  loadModelCatalog: (cwd: string) => Promise<unknown>;
  changeWorkspace: (cwd: string) => void;
  expandWorkspace: (cwd: string) => void;
  checkpointComposerDraft: () => void;
  installComposerDraft: (key: string, restore?: boolean) => void;
  currentComposerDraft: () => ComposerDraft;
};

export function useConversationSessions({
  onNavigate, onPresent,
  session,
  sessionRef,
  sessionLoadRef,
  workspace,
  workspaces,
  settingsOpen,
  canLeaveSettings,
  defaultModelSelection,
  defaultModelWorkspaceRef,
  modelRevisionRef,
  modelWriteResultsRef,
  transcriptCacheRef,
  composerDraftKeyRef,
  composerDraftsRef,
  requestRef,
  composerEditorRef,
  setSettingsOpen,
  setSessionLoading,
  setSession,
  setModelSelection,
  setDefaultModelSelection,
  setMessages,
  setComposerMenu,
  setModelPickerRequest,
  setBusy,
  setCompaction,
  setRetryInfo,
  setError,
  loadState,
  loadModelCatalog,
  changeWorkspace,
  expandWorkspace,
  checkpointComposerDraft,
  installComposerDraft,
  currentComposerDraft,
}: ConversationSessionsDependencies) {
  const [pendingDraftModel, setPendingDraftModel] = useState<number>();

  function restoreDraftModel(cwd: string) {
    const defaultsKnown = defaultModelWorkspaceRef.current === cwd;
    const selection = defaultsKnown ? defaultModelSelection : createEmptyModelSelection();
    setModelSelection(selection);
    if (!defaultsKnown) setDefaultModelSelection(selection);
    if (defaultsKnown && selection.modelRef) return;
    const generation = sessionLoadRef.current;
    setPendingDraftModel(generation);
    void loadModelCatalog(cwd).catch(() => {}).finally(() => {
      setPendingDraftModel(current => current === generation ? undefined : current);
    });
  }

  async function startSession(
    cwd = session?.cwd || workspace,
    options: { restoreDraft?: boolean; checkpoint?: boolean; focusTab?: boolean; keepError?: boolean } = {},
  ) {
    if (settingsOpen) {
      if (!await canLeaveSettings()) return;
      setSettingsOpen(false);
    }
    onNavigate();
    onPresent(cwd, null, options.focusTab);
    if (options.checkpoint !== false) checkpointComposerDraft();
    ++sessionLoadRef.current;
    requestRef.current = '';
    setSessionLoading(false);
    sessionRef.current = null;
    setSession(null);
    setMessages([]);
    // openWorktree 走「上次会话已不存在 → 新建」时，openSession 刚写入的提示不能被这里清掉。
    if (!options.keepError) setError(null);
    changeWorkspace(cwd);
    const nextKey = composerDraftKeyForNew(cwd);
    const restoreDraft = options.restoreDraft !== false;
    if (!restoreDraft) clearComposerDraft(composerDraftsRef.current, nextKey);
    installComposerDraft(nextKey, restoreDraft);
    if (cwd) expandWorkspace(cwd);
    setComposerMenu(null);
    setModelPickerRequest(null);
    restoreDraftModel(cwd);
    setBusy(false);
    setRetryInfo(null);
    requestAnimationFrame(() => composerEditorRef.current?.focus());
  }

  function selectDraftWorkspace(cwd: string, focusTab = true) {
    onPresent(cwd, null, focusTab);
    const previousKey = composerDraftKeyRef.current;
    const pending = currentComposerDraft();
    const hasPending = Boolean(pending.text.trim()) || pending.attachments.length > 0;
    checkpointComposerDraft();
    ++sessionLoadRef.current;
    setSessionLoading(false);
    sessionRef.current = null;
    setSession(null);
    changeWorkspace(cwd);
    const nextKey = composerDraftKeyForNew(cwd);
    if (hasPending) {
      moveComposerDraft(composerDraftsRef.current, previousKey, nextKey, pending);
    }
    installComposerDraft(nextKey);
    setComposerMenu(null);
    setModelPickerRequest(null);
    restoreDraftModel(cwd);
    setError(null);
    if (cwd) expandWorkspace(cwd);
  }

  async function openSession(item: Pick<PiSessionSummary, 'id'>, reportError = true, focusTab = true): Promise<boolean> {
    if (settingsOpen) {
      if (!await canLeaveSettings()) return false;
      setSettingsOpen(false);
    }
    onNavigate();
    checkpointComposerDraft();
    void preloadMarkdownRenderer().catch(() => { /* Markdown renders as readable plain text */ });
    const load = ++sessionLoadRef.current;
    const modelScope = `session:${item.id}`;
    const modelRevision = modelRevisionRef.current.get(modelScope) ?? 0;
    const cached = transcriptCacheRef.current.get(item.id);
    let summary: PiSessionSummary | undefined;
    if (cached) {
      for (const workspace of workspaces) {
        summary = workspace.sessions.find(entry => entry.id === item.id);
        if (summary) break;
      }
    }
    const cacheFresh = cached && !summary?.running && (!summary || summary.updatedAt <= cached.detail.updatedAt)
      && Date.now() - cached.at < 60_000;
    setSessionLoading(!cacheFresh);
    try {
      const detail = cacheFresh ? cached.detail : await loadTranscriptWindow(window.piApi.conversationPage, item.id);
      if (load !== sessionLoadRef.current) return false;
      if (!detail) {
        if (reportError) setError('这个会话已经不存在，列表已刷新。');
        void loadState().catch(() => { /* 列表刷新失败时保留错误提示 */ });
        return false;
      }
      const nextSession = {
        id: detail.id,
        cwd: detail.cwd,
        title: detail.title,
        longTask: detail.longTask,
        canContinue: Boolean(detail.canContinue),
        continueReason: detail.continueReason,
        runStartedAt: detail.running ? detail.runStartedAt : undefined,
        turnDiffs: detail.turnDiffs,
      };
      onPresent(detail.cwd, nextSession, focusTab);
      sessionRef.current = nextSession;
      setSession(nextSession);
      const lastWrite = modelWriteResultsRef.current.get(modelScope);
      const configuredModel = lastWrite && lastWrite.revision >= modelRevision
        ? lastWrite.selection : undefined;
      setModelSelection(configuredModel
        ? { ...configuredModel, pending: Boolean(detail.running) }
        : detail.model ?? createEmptyModelSelection());
      setMessages(detail.running
        ? detail.messages
        : detail.messages.map((message) => (message.streaming ? { ...message, streaming: false } : message)));
      changeWorkspace(detail.cwd);
      installComposerDraft(composerDraftKeyForSession(detail.id));
      setComposerMenu(null);
      expandWorkspace(detail.cwd);
      setModelPickerRequest(null);
      setError(null);
      requestRef.current = detail.requestId || '';
      setBusy(Boolean(detail.running));
      setCompaction({ active: Boolean(detail.compacting) });
      setRetryInfo(null);
      if (!detail.running) {
        transcriptCacheRef.current.delete(item.id);
        transcriptCacheRef.current.set(item.id, {
          at: Date.now(),
          detail: {
            ...nextSession,
            updatedAt: detail.updatedAt,
            messages: detail.messages,
            running: false,
            model: configuredModel ?? detail.model,
            requestId: detail.requestId,
            compacting: detail.compacting,
          },
        });
        while (transcriptCacheRef.current.size > 8) {
          transcriptCacheRef.current.delete(transcriptCacheRef.current.keys().next().value as string);
        }
      }
      return true;
    } catch (error) {
      if (load === sessionLoadRef.current) {
        if (reportError) setError(errorText(error));
        void loadState().catch(() => { /* 列表刷新失败时保留错误提示 */ });
      }
      return false;
    } finally {
      if (load === sessionLoadRef.current) setSessionLoading(false);
    }
  }

  const stableStartSession = useStableCallback(startSession);
  const stableSelectDraftWorkspace = useStableCallback(selectDraftWorkspace);
  const stableOpenSession = useStableCallback(openSession);

  return {
    draftModelLoading: pendingDraftModel === sessionLoadRef.current,
    startSession: stableStartSession,
    selectDraftWorkspace: stableSelectDraftWorkspace,
    openSession: stableOpenSession,
  };
}
