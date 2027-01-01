import { openControlCenter } from '../spatial/control-catalog';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ExtensionNotice } from '../../features/extensions/ExtensionSlot';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { useMessageDelivery } from '../../features/conversation/hooks/useMessageDelivery';
import { useConversationSessions } from '../../features/conversation/hooks/useConversationSessions';
import { useConversationSubscription } from '../../features/conversation/hooks/useConversationSubscription';
import { peekTemporary, stopTemporarySend } from '../../features/temporary-chat/temporary-chat-store';
import { errorText } from '../../shared/lib/error-text';
import { restoreDismissedFocus } from '../../shared/lib/keyboard-navigation';
import { useStableCallback } from '../../shared/lib/use-stable-callback';
import { useComposerCommands } from '../../features/conversation/composer/useComposerCommands';
import { useComposerPersistence } from '../../features/conversation/composer/useComposerPersistence';
import type { TurnDiff, TurnDiffFile } from '../../types/chat-types';
import type { PiSessionSummary, PanelFileSource } from '../layout/app-types';
import type { SettingsTab } from '../layout/app-shell-config';
import { useSettingsWorkspace } from './useSettingsWorkspace';
import type { ThinkingLevel } from '../../types/model-types';
import { useConversationExtensions } from './useConversationExtensions';
import { useSidebarActions } from './useSidebarActions';
import { useAppCommandPalette } from './useAppCommandPalette';
import type { AppFoundation } from './useAppFoundation';

/**
 * Owns conversation and settings hook composition. It deliberately returns
 * concrete fields rather than JSX so the main application remains a composition
 * root and individual conversation surfaces stay independently testable.
 */
export function useConversationController(foundation: AppFoundation) {
  const createFromDraft = (input: Parameters<typeof window.piApi.createConversation>[0]) =>
    window.piApi.createConversation({ ...input, adoptDraftTools: true });
  const showToast = useSettingsToast();
  const workbench = foundation.workbench;
  const { section, setSection: selectSection, temporary } = foundation;
  const {
    actionConfirmation,
    settingsLeaveConfirmation,
    settingsDraftGuard,
    sessionLoading,
    setSessionLoading,
    settingsError,
    setSettingsError,
    setRetryInfo,
    compaction,
    setCompaction,
    queuedPromptsBySession,
    setQueuedPromptsBySession,
    queuedPromptsRef,
    queuedDrainSessionsRef,
    setQueueAdmissionPendingBySession,
    queueAdmissionPendingRef,
    queuedEditContextsRef,
    defaultModelWorkspaceRef,
    modelRevisionRef,
    modelWritesRef,
    modelWriteResultsRef,
    settingsRequestRef,
    catalogRequestRef,
    modelSelection,
    setModelSelection,
    defaultModelSelection,
    setDefaultModelSelection,
    setModelPickerRequest,
    longTaskBusy,
    setLongTaskBusy,
    session,
    setSession,
    sessionRef,
    sessionLoadRef,
    workspaces,
    stateLoading,
    workspace,
    workspaceRef,
    stateRequestRef,
    changeWorkspace,
    expandWorkspace,
    loadState,
    queuedPrompts,
    messages,
    setMessages,
    prompt,
    setPrompt,
    composerAttachments,
    setComposerAttachments,
    composerMenu,
    setComposerMenu,
    setComposerMenuIndex,
    composerCommands,
    composerCommandOptions,
    composerMentionOptions,
    composerDraftKeyRef,
    composerDraftsRef,
    composerPersistenceReady,
    setComposerPersistenceReady,
    composerPersistenceReadyRef,
    composerPersistenceTimerRef,
    composerPersistenceWriteRef,
    composerPersistenceErrorRef,
    composerDeliveryRetriesRef,
    latestComposerAttemptByKeyRef,
    latestPromptBySessionRef,
    preparingDraftsRef,
    setPreparingDraftKeys,
    composerEditorRef,
    busy,
    setBusy,
    setStoppingSessionIds,
    stopping,
    turnActive,
    turnActiveRef,
    sendBlockedRef,
    setError,
    conversationSubscriptionError,
    setConversationSubscriptionError,
    conversationSubscriptionRetryRef,
    setComposerFeedback,
    composerFeedbackScopeRef,
    filesOpen,
    openFile,
    openChangesTab,
    models,
    setModels,
    showComposerFeedback,
    transcriptCacheRef,
  } = foundation;

  // 输入框提示按会话归属：切到别的对话后，上一条会话的错误/提示不再显示。
  composerFeedbackScopeRef.current = session?.id;

  const settingsWorkspace = useSettingsWorkspace({
    workspace,
    workspaceRef,
    sessionId: session?.id,
    sessionRef,
    sessionLoadRef,
    workspaces,
    modelSelection,
    setModelSelection,
    setDefaultModelSelection,
    models,
    setModels,
    modelRevisionRef,
    modelWritesRef,
    modelWriteResultsRef,
    defaultModelWorkspaceRef,
    settingsRequestRef,
    catalogRequestRef,
    setSettingsError,
    settingsDraftGuard,
    settingsLeaveConfirmation,
    actionConfirmation,
    turnActiveRef,
    transcriptCacheRef,
    onOpenPluginHub: () => selectSection('plugins'),
  });
  const {
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    pluginSection,
    settingsData,
    setMcpRefreshError,
    setMcpRefreshSummary,
    skillRefreshError,
    skillRefreshSummary,
    skillRefreshBusy,
    extensionRefreshError,
    extensionRefreshBusy,
    resourceWriteBusy,
    extensionInstallerOpen,
    setExtensionInstallerOpen,
    extensionInstallPreview,
    setExtensionInstallPreview,
    extensionDetail,
    setExtensionDetail,
    skillDetail,
    toggleSkillTrust,
    closeSkillDetail,
    mcpDetail,
    closeMcpDetail,
    mcpDetailOwnerGeneration,
    settingsContentRef,
    settingsReturnFocusRef,
    mcpOAuthRecoveryRef,
    mcpRefreshRequestRef,
    resourcePendingRef,
    mcpDetailGenerationRef,
  } = settingsWorkspace.state;
  const pendingLocalSubmissionRef = useRef<Map<string, string>>(new Map());
  const notifyExtension = useCallback((notice: ExtensionNotice) => {
    showToast(notice.message, notice.tone === 'error' || notice.tone === 'success' ? notice.tone : 'info');
  }, [showToast]);
  const focusConversation = useCallback(() => {
    selectSection('conversations');
    workbench.activate('chat');
    requestAnimationFrame(() => composerEditorRef.current?.focus());
  }, [selectSection, composerEditorRef, workbench.activate]);
  const openRequestEvents = () => {
    settingsWorkspace.state.openRequestEvents(session?.id ? { conversationId: session.id } : undefined);
  };
  const appHubOpen = section === 'plugins';
  const [statusPanelId, setStatusPanelId] = useState<string | null>(null);
  const closeStatusPanel = useCallback(() => setStatusPanelId(null), []);
  const temporaryId = section === 'temporary' ? temporary.activeId : undefined;
  useEffect(closeStatusPanel, [closeStatusPanel, section, session?.id, temporaryId, workspace]);
  useEffect(() => { if (settingsOpen) closeStatusPanel(); }, [closeStatusPanel, settingsOpen]);
  const conversationExtensions = useConversationExtensions({
    cwd: section === 'conversations' ? session?.cwd || workspace : workspace,
    sessionId: section === 'conversations' ? session?.id : undefined,
    turnActive: section === 'conversations' && turnActive,
    extensionPlacements: foundation.preferences.extensionPlacements,
  });
  const openExtensionPanel = useCallback(async (panelId: string) => {
    const item = conversationExtensions.panels.find(panel => panel.id === panelId);
    if (!item) {
      showToast('这个扩展视图当前不可用。', 'error');
      return;
    }
    if (item.view?.controlCenter === 'inline') {
      setExtensionDetail(null);
      setStatusPanelId(null);
      openControlCenter(item.id);
      return;
    }
    if (item.slot === 'session.detail') {
      setExtensionDetail(null);
      setStatusPanelId(current => current === item.id ? null : item.id);
      return;
    }
    try {
      if (item.view?.scope === 'global') {
        const request = new CustomEvent('weave:open-application', { detail: item.id, cancelable: true });
        if (window.dispatchEvent(request)) await window.piApi.applicationCommand('window', item.id);
        return;
      }
      await window.piApi.openToolWindow({ kind: 'extension', panelId: item.id });
    } catch (error) {
      showToast(errorText(error), 'error');
    }
  }, [conversationExtensions.panels, setExtensionDetail, showToast]);

  const openAppHub = useCallback(() => selectSection('plugins'), [selectSection]);
  useEffect(() => window.piApi.onExtensionPanelRequested?.(({ ownerKey, sessionId, panelId, fromTool }) => {
    const matches = ownerKey ? ownerKey === (workbench.owner || 'studio')
      : section === 'conversations' && sessionId && sessionId === sessionRef.current?.id && sessionId === session?.id;
    if (!matches || settingsOpen) return;
    // A plugin reveal is scoped to its running conversation. Only an explicit
    // control-center command may open a service or an independent window.
    if (fromTool) {
      const item = conversationExtensions.panels.find(panel => panel.id === panelId);
      if (item?.slot !== 'tool.view' || item.view?.controlCenter === 'inline') return;
      if (item.view?.scope === 'global') {
        window.dispatchEvent(new CustomEvent('weave:open-application', { detail: panelId, cancelable: true }));
        return;
      }
      if (item.view?.scope === 'session' && !sessionId) return;
    }
    void openExtensionPanel(panelId);
  }), [conversationExtensions.panels, openExtensionPanel, section, session?.id, sessionRef, settingsOpen, workbench.owner]);
  const [liveDiff, setLiveDiff] = useState<TurnDiff | null>(null);
  const requestRef = useRef<string | null>(null);
  const modelPickerRequestRef = useRef(0);
  // Native navigation and keyboard shortcuts outlive individual renders.
  // Always checkpoint the latest composer draft when they switch conversations.
  const conversationNavigationRef = useRef<{
    open: (item: PiSessionSummary, reportError?: boolean) => Promise<boolean>;
    start: (
      cwd?: string,
      options?: { restoreDraft?: boolean; checkpoint?: boolean },
    ) => Promise<void>;
  }>({
    open: async () => false,
    start: async () => {},
  });
  const openFileHandlerRef = useRef<(path: string, source?: PanelFileSource, title?: string) => Promise<boolean>>(async () => false);
  const openChangesHandlerRef = useRef<(file: TurnDiffFile | undefined, turn: TurnDiff) => void>(() => {});
  openFileHandlerRef.current = (path, source = 'diff', title) => openFile(path, undefined, source, {title});
  openChangesHandlerRef.current = (nextFile, turn) => {
    if (session) openChangesTab(nextFile, turn, session);
  };
  const handleOpenFile = useCallback((path: string) => openFileHandlerRef.current(path, 'diff'), []);
  const handleOpenAttachment = useCallback((path: string, title?: string) => {
    openFileHandlerRef.current(path, 'attachment', title);
  }, []);
  const undoSessionId = session?.id;
  const undoTurnDiff = useCallback(async (at: number) => {
    if (!undoSessionId) throw new Error('找不到当前会话。');
    await window.piApi.undoTurnDiff({ sessionId: undoSessionId, at });
    if (sessionRef.current?.id !== undoSessionId) return;
    setSession(current => current?.id === undoSessionId ? {
      ...current, turnDiffs: current.turnDiffs?.map(turn => turn.at === at ? { ...turn, undone: true } : turn),
    } : current);
    setLiveDiff(current => current?.at === at ? { ...current, undone: true } : current);
  }, [undoSessionId, sessionRef, setSession]);
  const handleOpenChanges = useCallback((nextFile: TurnDiffFile | undefined, turn: TurnDiff) => {
    openChangesHandlerRef.current(nextFile, turn);
  }, []);

  const loadStateRef = useRef(loadState);
  loadStateRef.current = loadState;
  const {
    canLeaveSettings,
    selectSettingsTab,
    selectPluginSection,
    closeSettings,
    openSettings,
    loadOfficialExtensions,
    refreshSavedSkillConfiguration,
    loadModelCatalog,
    writeModelSelection,
  } = settingsWorkspace.controller;
  const selectModel = useCallback(async (next: string, thinkingLevel?: ThinkingLevel) => {
    const target = models.find((item) => item.id === next);
    if (target?.supportsImages === false && composerAttachments.some((item) => item.kind === 'image')) {
      const message = `${target.name || target.id} 不支持图片输入。请先移除输入框中的图片，再切换模型。`;
      showComposerFeedback(message);
      throw new Error(message);
    }
    setComposerFeedback(null);
    // 会话配置写入下一次请求；正在生成时也不禁用，当前回复不受影响。
    await writeModelSelection({ modelRef: next, ...(thinkingLevel && { thinkingLevel }) });
  }, [composerAttachments, models, setComposerFeedback, showComposerFeedback, writeModelSelection]);

  const composerCommandHandlersRef = useRef<{
    findExtensionCommand: (input: string) => Promise<{ commandId: string; argument: string } | undefined>;
    executeBuiltinCommand: (input: string) => Promise<boolean>;
    executeExtensionCommand: (commandId: string, input?: string) => Promise<boolean>;
  }>({
    findExtensionCommand: async () => undefined,
    executeBuiltinCommand: async () => false,
    executeExtensionCommand: async () => false,
  });
  const {
    clearSessionQueuedPrompts,
    currentComposerDraft,
    checkpointComposerDraft,
    installComposerDraft,
    clearActiveComposerDraftText,
    clearActiveComposerDraft,
    attachPastedText,
    addComposerFiles,
    pickComposerAttachments,
    removeComposerAttachment,
    handleEditMessage,
    send,
    sendQueuedNow,
    sendAllQueued,
    executeLongTaskAction,
    changeLongTaskStatus,
    stopGeneration,
    continueGeneration,
    continuing,
    editQueued,
    deleteQueued,
    reorderQueued,
  } = useMessageDelivery({
    onDraftCreated: created => workbench.showConversation(created.cwd, created),
    createFromDraft,
    session,
    sessionRef,
    sessionLoadRef,
    workspaces,
    workspace,
    modelSelection,
    setBusy,
    setError,
    setRetryInfo,
    setLiveDiff,
    setCompaction,
    compaction,
    turnActive,
    turnActiveRef,
    sendBlockedRef,
    stopping,
    setStoppingSessionIds,
    longTaskBusy,
    setLongTaskBusy,
    sessionLoading,
    stateLoading,
    prompt,
    queuedPrompts,
    queuedPromptsBySession,
    setQueuedPromptsBySession,
    queuedPromptsRef,
    queuedDrainSessionsRef,
    setQueueAdmissionPendingBySession,
    queueAdmissionPendingRef,
    queuedEditContextsRef,
    composerDraftKeyRef,
    composerDraftsRef,
    composerAttachments,
    composerDeliveryRetriesRef,
    latestComposerAttemptByKeyRef,
    latestPromptBySessionRef,
    pendingLocalSubmissionRef,
    preparingDraftsRef,
    setPreparingDraftKeys,
    setComposerMenu,
    setComposerFeedback,
    setPrompt,
    setComposerAttachments,
    composerEditorRef,
    requestRef,
    modelPickerRequestRef,
    setModelPickerRequest,
    setSession,
    setMessages,
    loadState,
    showComposerFeedback,
    commandHandlersRef: composerCommandHandlersRef,
  });
  const {
    draftModelLoading,
    startSession,
    selectDraftWorkspace,
    openSession,
  } = useConversationSessions({
    onNavigate: () => selectSection('conversations'),
    onPresent: workbench.showConversation,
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
  });
  conversationNavigationRef.current = { open: openSession, start: startSession };
  const {
    updateComposerMenu,
    executeBuiltinCommand,
    sendPromptFromExtension,
    executeExtensionCommand,
    findExtensionCommand,
    selectComposerOption,
  } = useComposerCommands({
    createFromDraft,
    session,
    sessionRef,
    sessionLoadRef,
    workspace,
    modelSelection,
    busy,
    stateLoading,
    sessionLoading,
    isNewConversation: !session?.id,
    messages,
    prompt,
    composerAttachments,
    composerDraftKeyRef,
    composerDraftsRef,
    composerMenu,
    composerMentionOptions,
    composerCommandOptions,
    composerCommands,
    composerEditorRef,
    modelPickerRequestRef,
    conversationNavigationRef,
    setBusy,
    setError,
    setLongTaskBusy,
    setComposerMenu,
    setComposerMenuIndex,
    setModelPickerRequest,
    setPrompt,
    currentComposerDraft,
    clearActiveComposerDraftText,
    clearActiveComposerDraft,
    send,
    executeLongTaskAction,
    startSession,
    openSettings,
    selectModel,
    selectThinking: thinkingLevel => writeModelSelection({ thinkingLevel }),
    loadState,
    showComposerFeedback,
    openExtensionPanel,
    onCompose: () => selectSection('conversations'),
  });
  composerCommandHandlersRef.current = {
    findExtensionCommand,
    executeBuiltinCommand,
    executeExtensionCommand,
  };
  const { persistDeletedComposerSessions } = useComposerPersistence({
    session,
    workspace,
    workspaces,
    stateLoading,
    workspacesLoaded: foundation.workspacesLoaded,
    prompt,
    composerAttachments,
    composerDraftKeyRef,
    composerDraftsRef,
    composerPersistenceReadyRef,
    composerPersistenceTimerRef,
    composerPersistenceWriteRef,
    composerPersistenceErrorRef,
    queuedPromptsRef,
    composerPersistenceReady,
    queuedPromptsBySession,
    setQueuedPromptsBySession,
    setComposerPersistenceReady,
    setError,
    showComposerFeedback,
    loadStateRef,
  });
  const settingsNavigationRef = useRef({ open: openSettings, close: closeSettings, select: selectSettingsTab });
  settingsNavigationRef.current = { open: openSettings, close: closeSettings, select: selectSettingsTab };

  // Viewing one finished conversation acknowledges only that result. Opening
  // the application itself must not clear completion marks for other sessions.
  useEffect(() => {
    if (section === 'conversations' && !settingsOpen && session?.id && !turnActive) window.piApi.markMenuBarSessionSeen?.(session.id);
  }, [section, settingsOpen, session?.id, turnActive]);

  useEffect(() => window.piApi?.onNotificationNavigate?.((route) => {
    if (!route || typeof route !== 'object') return;
    if (route.kind === 'session' && route.id) {
      const summary = workspaces
        .flatMap((item) => item.sessions)
        .find((item) => item.id === route.id)
        ?? {
          id: route.id,
          cwd: route.cwd || '',
          title: route.title || '会话',
          kind: 'conversation' as const,
          goal: '',
          pinned: false,
          archived: false,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messageCount: 0,
        };
      void settingsNavigationRef.current.close().then(() => {
        selectSection('conversations');
        void conversationNavigationRef.current.open(summary);
      });
      return;
    }
    if (route.kind === 'settings') {
      void settingsNavigationRef.current.open((route.tab || 'notifications') as SettingsTab);
      return;
    }
    if (route.kind === 'plans') {
      void settingsNavigationRef.current.close().then(() => {
        selectSection('plans');
      });
      return;
    }
    if (route.kind === 'terminal') {
      void settingsNavigationRef.current.close().then(() => {
        void window.piApi?.openToolWindow?.({ kind: 'terminal', tabId: route.terminalId });
      });
      return;
    }
    if (route.kind === 'browser') {
      void settingsNavigationRef.current.close().then(() => {
        void window.piApi?.openToolWindow?.({ kind: 'browser', tabId: route.tabId })
          .catch(error => showToast(errorText(error), 'error'));
      });
    }
  }) ?? (() => {}), [workspaces, selectSection, showToast]);

  useEffect(() => window.piApi.onOpenSettings(() => { void settingsNavigationRef.current.open(); }), []);
  useEffect(() => window.piApi.onOpenMain(() => { void settingsNavigationRef.current.close(); }), []);
  useEffect(() => window.piApi.onOpenSession((target) => {
    if (!target?.id) return;
    const summary = workspaces
      .flatMap((item) => item.sessions)
      .find((item) => item.id === target.id)
      ?? {
        id: target.id,
        cwd: target.cwd,
        title: target.title || '会话',
        kind: 'conversation',
        goal: '',
        pinned: false,
        archived: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messageCount: 0,
      };
    void conversationNavigationRef.current.open(summary);
  }), [workspaces]);

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'plugins' || pluginSection !== 'extensions') return;
    void loadOfficialExtensions();
  }, [settingsOpen, settingsTab, pluginSection, workspace]);

  useEffect(() => {
    const opener = settingsReturnFocusRef.current;
    if (settingsOpen || !opener) return;
    // A sidebar opener can still be fading out when the user returns to the workbench.
    const folded = opener.closest('.studio-sidebar[data-closed="true"] .studio-sidebar-inner');
    if (!folded && opener.isConnected) restoreDismissedFocus(opener);
    if (folded || document.activeElement === document.body) {
      restoreDismissedFocus(document.querySelector<HTMLButtonElement>('.studio-sidebar-toggle, .spatial-header [aria-expanded], .app > .content-region:not([hidden]) .sidebar-expand'));
    }
  }, [settingsOpen]);

  useLayoutEffect(() => {
    // 会话 id 变化时 openSession 已经带上 detail.compacting 作为权威值；这里再清零会把它覆盖成
    // false，压缩进行中的会话就会显示成可发送。只在回到空白态（无会话）时兜底清空。
    if (!session?.id) setCompaction({ active: false });
    // 切换会话时清除旧会话的实时 diff，避免串到新会话的最后一轮回复上。
    setLiveDiff(null);
  }, [session?.id]);

  useEffect(() => {
    // loadState 在「最新一次请求失败」时会 rethrow；焦点回调没人接，必须自己吞掉，
    // 否则窗口获焦时变成一次 unhandledrejection（列表停在旧数据且无提示）。
    let lastFocusRefreshAt = 0;
    const refresh = () => {
      lastFocusRefreshAt = Date.now();
      void loadState({ silent: true }).catch(() => { /* 保留旧列表 */ });
    };
    const refreshOnFocus = () => {
      const now = Date.now();
      if (now - lastFocusRefreshAt < 20_000) return;
      lastFocusRefreshAt = now;
      void loadState({ silent: true }).catch(() => { /* 保留旧列表 */ });
    };
    const unsubscribe = window.piApi.onConversationListChanged(refresh);
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [loadState]);

  const { retryConversationSubscription: rawRetryConversationSubscription } = useConversationSubscription({
    sessionId: session?.id,
    turnActive,
    sessionRef,
    modelRevisionRef,
    modelWritesRef,
    requestRef,
    pendingLocalSubmissionRef,
    composerEditorRef,
    subscriptionRetryRef: conversationSubscriptionRetryRef,
    loadState,
    setBusy,
    setStoppingSessionIds,
    setCompaction,
    setRetryInfo,
    setModelSelection,
    setSession,
    setMessages,
    setError,
    setLiveDiff,
    setConversationSubscriptionError,
  });

  const {
    refreshConversationList,
    sidebarAction,
    undoArchive, restoreArchivedConversation,
    permanentlyDeleteArchivedConversation,
    deleteArchivedGroup,
  } = useSidebarActions({
    forgetConversations: workbench.forgetConversations,
    workspaces,
    removeWorkspaceFromList: foundation.removeWorkspaceFromList,
    sessionRef,
    sessionLoadRef,
    workspaceRef,
    stateRequestRef,
    sidebarMutationRef: foundation.sidebarMutationRef,
    setSidebarMutating: foundation.setSidebarMutating,
    conversationListNeedsRefreshRef: foundation.conversationListNeedsRefreshRef,
    conversationListRetryRef: foundation.conversationListRetryRef,
    setConversationListRefreshError: foundation.setConversationListRefreshError,
    loadStateRef,
    setSession,
    clearSessionQueuedPrompts,
    queuedEditContextsRef,
    composerDraftsRef,
    persistDeletedComposerSessions,
    conversationNavigationRef,
    actionConfirmation,
  });

  const isNewConversation = !session?.id;
  async function openWorktree(cwd: string) {
    const generation = ++sessionLoadRef.current;
    const last = await workbench.workspaceConversation(cwd);
    if (sessionLoadRef.current !== generation) return;
    if (last && await openSession({ id: last }, true, false)) return;
    if (!last || sessionLoadRef.current === generation + 1) {
      // last 存在说明刚试过打开它：失败提示（例如「会话已经不存在」）要留给用户看到。
      await startSession(cwd, { focusTab: false, keepError: Boolean(last) });
    }
  }

  const stopFocusedGeneration = useStableCallback(() => {
    if (section === 'temporary' && peekTemporary(temporary.activeId)?.busy) {
      void stopTemporarySend(temporary.activeId).catch(cause => showToast(errorText(cause), 'error'));
    } else if (section === 'conversations' && turnActive) {
      void stopGeneration();
    }
  });
  const openSettingsPage = useStableCallback((page: Parameters<typeof openSettings>[0]) => openSettings(page));
  const retryConversationSubscription = useStableCallback(rawRetryConversationSubscription);

  const {
    actionPaletteOpen,
    setActionPaletteOpen,
    availableConversationActions,
    actionResourcesLoading,
    actionResourcesError,
    executeConversationAction,
  } = useAppCommandPalette({
    preferences: foundation.preferences,
    visibleWorkspaces: foundation.visibleWorkspaces,
    session,
    workspace,
    settingsOpen,
    filesOpen,
    turnActive,
    compactionActive: compaction.active,
    stateLoading,
    sessionLoading,
    messageCount: messages.length,
    extensionCount: conversationExtensions.toolPanels.length,
    prompt,
    conversationNavigationRef,
    setComposerMenu,
    setSidebarCollapsed: foundation.setSidebarCollapsed,
    openSettings,
    closePanel: foundation.closePanel,
    openPanel: foundation.openPanel,
    toggleToolWindow: foundation.toggleToolWindow,
    openBrowserTab: foundation.openBrowserTab,
    openTerminalTab: foundation.openTerminalTab,
    stopFocusedGeneration,
    focusConversation,
    openExtensions: openAppHub,
    openRequestEvents,
    openGit: workbench.openGitTab,
    openTemporaryChat: foundation.openTemporaryChat,
    openFilesTab: foundation.openFilesTab,
    sendPromptFromExtension,
    executeExtensionCommand,
    sidebarAction,
    openSettingsPage,
  });

  return {
    settingsWorkspace,
    settingsOpen,
    settingsTab,
    settingsData,
    settingsError,
    setMcpRefreshError,
    setMcpRefreshSummary,
    skillRefreshError,
    skillRefreshSummary,
    skillRefreshBusy,
    extensionRefreshError,
    extensionRefreshBusy,
    resourceWriteBusy,
    extensionInstallerOpen,
    setExtensionInstallerOpen,
    extensionInstallPreview,
    setExtensionInstallPreview,
    extensionDetail,
    setExtensionDetail,
    skillDetail,
    toggleSkillTrust,
    closeSkillDetail,
    mcpDetail,
    closeMcpDetail,
    mcpDetailOwnerGeneration,
    settingsContentRef,
    settingsReturnFocusRef,
    mcpOAuthRecoveryRef,
    mcpRefreshRequestRef,
    resourcePendingRef,
    mcpDetailGenerationRef,
    canLeaveSettings,
    selectSettingsTab,
    selectPluginSection,
    closeSettings,
    openSettings,
    loadOfficialExtensions,
    refreshSavedSkillConfiguration,
    loadModelCatalog,
    selectModel,
    notifyExtension,
    focusConversation,
    openRequestEvents,
    appHubOpen,
    openAppHub,
    section,
    selectSection,
    temporary,
    statusPanelId,
    closeStatusPanel,
    draftModelLoading,
    conversationExtensions,
    openExtensionPanel,
    liveDiff,
    handleOpenFile,
    handleOpenAttachment,
    handleOpenChanges,
    undoTurnDiff,
    clearSessionQueuedPrompts,
    attachPastedText,
    addComposerFiles,
    pickComposerAttachments,
    removeComposerAttachment,
    handleEditMessage,
    send,
    sendQueuedNow,
    sendAllQueued,
    executeLongTaskAction,
    changeLongTaskStatus,
    stopGeneration,
    continueGeneration,
    continuing,
    editQueued,
    deleteQueued,
    reorderQueued,
    startSession,
    selectDraftWorkspace,
    openSession,
    updateComposerMenu,
    executeBuiltinCommand,
    sendPromptFromExtension,
    executeExtensionCommand,
    findExtensionCommand,
    selectComposerOption,
    retryConversationSubscription,
    conversationSubscriptionError,
    refreshConversationList,
    sidebarAction,
    undoArchive, restoreArchivedConversation,
    permanentlyDeleteArchivedConversation,
    deleteArchivedGroup,
    openWorktree,
    actionPaletteOpen,
    setActionPaletteOpen,
    availableConversationActions,
    actionResourcesLoading,
    actionResourcesError,
    executeConversationAction,
    isNewConversation,
  };
}

export type ConversationController = ReturnType<typeof useConversationController>;
