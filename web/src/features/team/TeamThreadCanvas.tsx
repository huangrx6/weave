import { ActivityStageSlot } from '../../shared/ui/ActivityStageSlot';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { ReplyCard, ReplyCardHeader } from '../../shared/ui/ReplyCard';
import { ConversationReply } from '../conversation/transcript/ConversationReply';
import { revealConfirmation, useConversationConfirmation } from '../permissions/ConversationConfirmations';
import { ReplyMarkdown } from '../conversation/transcript/ReplyMarkdown';
import { answerParts, contextNumbers, roundTitle } from './round-index';
import { CollaborationWorkspace } from './CollaborationWorkspace';
import { ThreadRoster, type RosterAction } from './ThreadRoster';
import { splitThreadChildren } from './thread-roster';
import { ThreadTaskBoard } from './ThreadTaskBoard';
import { TeamDeliveryDialog } from './TeamDeliveryDialog';
import { deliveryStageLabel } from './TeamDeliveryBatches';
import { deliveryGoalTitle, roomMergeTargets } from './thread-task-board';
import { isCliRole, supportsPlanning } from './engine-selection';
import { ThreadMemoryScope } from './ThreadMemory';
import { memoryDraftScope, memorySkip } from './thread-memory';
import { inspectionSource } from './thread-inspection';
import { ExecutionInspection, ThreadInspection } from './ThreadInspection';
import { DirectSubagentScope } from './DirectSubagentRun';
import { ThreadCompaction } from './ThreadCompaction';
import { useThreadViews } from './useThreadViews';
import { TeamDiffEnvironment } from './TeamDiffEnvironment';
import { useManualPlan } from './useManualPlan';
import { deliveryAssignment, nextPlanNode, roomManagerBusy, type AssignmentFields } from './plan-editor';
import { createPaneUpdates, editPaneDraft, memberMessageTarget, mergePaneSnapshot, patchPaneTurn, managerChatState, roomMemberAccess, type PaneDraft } from './collaboration-stream';
import { ThreadChangeToolbar } from './ThreadSummaryChanges';
import { ThreadPanels, useThreadPanels } from './ThreadPanels';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { RemovedMemberHistory } from './RemovedMemberHistory';
import { threadStudioLocation } from './thread-studio-location';
import { isRemoteThread } from './remote-member';
import { openRemoteThreadTerminal } from './remote-terminal';
import { useThreadDirectory } from '../dev-studio/StudioStatus';
import { ThreadPermissionDecision, ThreadPlanDecision, ThreadQuestionDecision, type QuestionDraft } from './ThreadDecisions';
import { RoomInviteButton, RoomWelcome } from './RoomMembers';
import { RoomPickerDialog } from './RoomPickerDialog';
import { ThreadConversationGuide } from './ThreadConversationGuide';
import { BoardThreadRound } from './BoardThreadRound';
import { WorkspaceSurface, workspaceBoardClient } from './WorkspaceSurface';
import { BoardPending } from './BoardPending';
import {
  handoffMaterial, messageHandoff, planHandoff, recordPlanHandoff, rememberPlanHandoff, useWorkspaceHandoff, verifyHandoffReceipt,
} from './WorkspaceHandoff';
import { appendThreadReference, useThreadReferences } from './thread-references';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { PageLoading } from '../../shared/ui/PageLoading';
import { isLocalBrowserUrl } from '../browser/browser-target';
import { gitChangedEvent } from '../git/useWorkspaceRepositories';
import { ThreadErrorNotice } from './ThreadErrorNotice';
import { duplicateThreadError } from './thread-error';
import { ReplyNotice } from '../conversation/transcript/ConversationError';
import {
  ArrowLeft,
  CheckCircle2,
  FileDiff,
  GitMerge,
  GitPullRequest,
  Info,
  MoreHorizontal,
  Play,
  Quote,
  RefreshCw,
  Sparkles,
  Activity, Archive, Layers3, History, Pencil, Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { BranchIcon, SummaryIcon } from '../../shared/ui/studio-icons';
import {
  createContext,
  lazy, Suspense,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  type ComponentProps,
  type ReactNode,
  useMemo,
  useRef,
  useState,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { SettingsTab } from '../../shell/layout/app-shell-config';
import { useSpatialHeaderSlots } from '../../shell/spatial/SpatialHeader';
import { PanelScopeContext, usePanelNavigation } from '../../shared/ui/PanelDock';
import type {
  TeamBot,
  TeamDeliveryMode,
  TeamDeliveryDraft,
  TeamDeliverResult,
  TeamMergeConflictReport,
  TeamPermissionDecision,
  TeamPlanConsent,
  TeamPlanNode,
  TeamReviewProgress,
  TeamRoute,
  TeamThread,
  TeamThreadDetail,
  TeamThreadDiff,
  TeamThreadEvent,
  TeamThreadTab,
  WorktreeSetupStatus,
} from '../../types/team';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { JumpToLatestButton } from '../../shared/ui/JumpToLatestButton';
import { ActionToast, useToast } from '../../shared/ui/Toast';
import { Markdown } from '../../shared/markdown/Markdown';
import { localMotionEnabled } from '../../shared/lib/motion';
import { errorText } from '../../shared/lib/error-text';
import { readableComposerReferences } from '../conversation/composer/references';
import { ThreadReplyProgress } from './ThreadReplyProgress';
import { liveThreadReplies, projectTaskProgress, threadToolCalls } from './thread-reply-progress';
import { nestedScrollableConsumesWheel, resolveLiveFollow, scrollLiveToLatest } from '../conversation/transcript/chat-scroll';
import { MarkdownActions, MarkdownImageRenderer } from '../../shared/markdown/markdown-actions';
import { ConversationMarkdownImage } from '../conversation/transcript/ConversationMarkdownImage';
import { useThreadRoundDeletion } from './useThreadRoundDeletion';
import { ThreadAnswerActions } from './ThreadAnswerActions';
import './styles/thread-reading.css';
import { ThreadTurnChanges } from './ThreadTurnChanges';
import { RoundHistorySource } from './RoundContextPicker';
import { answerStatus, cancelledRoomTurn, contextMessage, pendingDecisionLabel, roundContext, branchLineageForEvent, projectRounds, replyTarget, summarizeThreadHeaderState } from './thread-rounds';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from './TeamRichComposer';
import { assignedNames, projectManagerLabel, roomLeaderAvatar, teamParticipants, type TeamParticipants } from './member-identity';
import { assignmentInput, peerInput, roomAssignmentInput, userSender } from './thread-input';
import { turnRequestTarget } from './TeamTurnRequestsDialog';
import { ThreadCalls } from './ThreadCalls';
import { isDisclosureResizing } from '../../shared/ui/useDisclosure';
import { BoardContinuation, ThreadInput, handleThreadDisclosure, ThreadMessageAuthor, ThreadTurnHeader, useThreadMarkdown } from './ThreadMessages';
import { projectThreadActivity, type ThreadActivity } from './thread-receipts';
import { threadBatchTimeline, type ThreadBatch } from './thread-batches';
import { ThreadBatchCard } from './ThreadBatchCard';
import { ThreadReceipts } from './ThreadReceipts';
import { RoomReviewCard } from './RoomReviewCard';
import { currentRoomReview, endedReviewPlans, roomReviewForTurn } from './room-review';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META } from './TeamEngineBadge';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { TeamThreadInspector } from './TeamThreadInspector';
import type { TeamThreadTerminal } from './TeamThreadTerminal';
import { ThreadModelPicker } from './ThreadModelPicker';
import { todoDetailsFromPayload } from './thread-todo';
import { useThreadContextControl } from './useThreadContextControl';
import { useThreadTodo } from './useThreadTodo';
import { TeamWorkstreamBlock } from './TeamTraceBlocks';
import { visibleRoomTraceSteps } from './room-trace-text';
import {
  DELIVERY_LABEL,
  DISPLAY_STATE_LABEL,
  formatRelativeTime,
  SUBSTATE_LABEL,
  roomIdleLabel,
} from './team-display';

// Mount on first visit. While hidden, keep this thread's last committed subtree
// (including scroll/expansion state) and skip projecting updates until shown.
const ThreadPanelContent = memo(function ThreadPanelContent({
  active, children,
}: { active: boolean; children: () => ReactNode }) {
  return active ? children() : null;
}, (_previous, next) => !next.active);

// The frozen transcript must release its live authorization control (including
// its DOM id) as soon as another view takes over, without losing the draft.
const TranscriptApproval = createContext<ReactNode>(null);

// Remember which parent tab the user entered a child thread from, so clicking
// back to the parent restores the exact originating tab instead of jumping to board.
const DevStudio = lazy(() => import('../dev-studio/DevStudio'));
const childReturnTabByThread = new Map<string, TeamThreadTab>();
// The message, explicit history (including []), target branch and planning
// intent are one draft. A restored draft must never default back to execution.
type RootDraft = { input: PaneDraft; branch: string; picked: string[] | null; planning: boolean };
const rootDrafts = new Map<string, RootDraft>();

export function TeamThreadCanvas({
  cwd,
  threadId,
  activeTab = 'chat',
  terminalRequest,
  onTerminalRequestHandled,
  onVisibleThread,
  conversationRequest,
  onOpenFile,
  onOpenSettings,
  onNavigate,
}: {
  cwd: string;
  threadId: string;
  activeTab?: TeamThreadTab;
  terminalRequest?: number;
  onTerminalRequestHandled?: () => void;
  onVisibleThread?: (id?: string) => void;
  conversationRequest?: { id: string; deliveryBatchId?: string };
  onOpenFile?: (path: string, cwd?: string) => void;
  onOpenSettings?: (page?: SettingsTab) => void;
  onNavigate: (route: TeamRoute) => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const headerSlots = useSpatialHeaderSlots();
  const [detail, setDetail] = useState<TeamThreadDetail | null>(null);
  const [parent, setParent] = useState<(Pick<TeamThreadDetail, 'thread' | 'children'> & {
    assigned: Map<string, string>; parallelCandidate: boolean;
  }) | null>(null);
  const parentThread = parent?.thread;
  const [botsById, setBotsById] = useState<Record<string, TeamBot>>({});
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [worktreeSetup, setWorktreeSetup] = useState<WorktreeSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState('');
  const [diffLoading, setDiffLoading] = useState(true);
  const [selectedDiffFile, setSelectedDiffFile] = useState('');
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [teamCalls, setTeamCalls] = useState(false);
  const [pastMembers, setPastMembers] = useState(false);
  const [inviting, setInviting] = useState(false);
  const { activate: activatePanelTab, setOpen: setDockOpen, fullscreen: dockFullscreen } = usePanelNavigation();
  const openTeamCalls = () => teamCalls ? activatePanelTab('团队调用记录') : setTeamCalls(true);
  const openArtifacts = () => {
    if (artifactsOpen) activatePanelTab('共享产物');
    else setArtifactsOpen(true);
  };
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [deliveryError, setDeliveryError] = useState<{ threadId: string; message: string }>();
  useEffect(() => setDeliveryError(undefined), [activeTab, threadId]);
  const [moreAnchor, setMoreAnchor] = useState<HTMLButtonElement | null>(null);
  const [renameTitle, setRenameTitle] = useState<string>();
  const [studioChange, setStudioChange] = useState<{root: string; threadId: string; path: string; patch: string}>();
  const draftKey = JSON.stringify([cwd, threadId]);
  const [initialDraft] = useState(() => rootDrafts.get(draftKey));
  const [input, setInput] = useState<PaneDraft>(() => initialDraft?.input ?? { text: '', target: '' });
  const [planningIn, setPlanningIn] = useState<string | undefined>(initialDraft?.planning ? threadId : undefined);
  const [delivery, setDelivery] = useState<{
    roomId: string; draft: TeamDeliveryDraft; open: boolean;
    composerText: string; selectionKey: string; fromComposer: boolean;
  }>();
  const [sending, setSending] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [reviewProgress, setReviewProgress] = useState<TeamReviewProgress | null>(null);
  const [reviewResult, setReviewResult] = useState<{ reviewId: string; verdict: string; summary: string; notesCount: number } | null>(null);
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, QuestionDraft>>({});
  const [conflictReport, setConflictReport] = useState<(TeamMergeConflictReport & { expectedRevision?: string }) | null>(null);
  const hasActiveDelivery = detail?.deliveryBatches?.some(batch => !['delivered', 'manual', 'cancelled'].includes(batch.stage));
  const manualPlan = useManualPlan(threadId, detail, botsById,
    typeof window.piApi?.teamParallelOptions === 'function' && !hasActiveDelivery);
  const boardClient = detail?.thread.roomId === threadId ? workspaceBoardClient() : undefined;
  const views = useThreadViews(threadId, activeTab, detail, manualPlan.taskBoard,
    conversationRequest, !!boardClient, () => loadDetail(true));
  const [trialTarget, setTrialTarget] = useState<{ batchId: string }>();
  useEffect(() => {
    if (!views.tasks) setTrialTarget(undefined);
  }, [views.tasks]);
  const [planMaterial, setPlanMaterial] = useState<{ eventId: string; fields: AssignmentFields }>();
  useLayoutEffect(() => {
    if (!planMaterial || !manualPlan.pending) return;
    if (manualPlan.pending === planMaterial.eventId && manualPlan.manualAssignment) {
      const nodes = manualPlan.proposed ?? [];
      const first = nodes[0];
      const placeholder = nodes.length === 1 && !first.title && !first.description && !first.botPresetId &&
        !first.acceptanceCriteria && !first.writePaths?.length;
      const node = { ...(placeholder ? first : nextPlanNode(nodes, true)), ...planMaterial.fields };
      manualPlan.editor(planMaterial.eventId).onDraftChange?.(placeholder ? [node] : [...nodes, node]);
    }
    setPlanMaterial(undefined);
  }, [manualPlan, planMaterial]);
  const [taskTarget, setTaskTarget] = useState<{ memberId: string; answerId?: string; taskId?: string }>();
  useLayoutEffect(() => {
    // Changing selection before the member snapshot arrives cancels the jump.
    if (taskTarget && views.member?.id !== taskTarget.memberId) setTaskTarget(undefined);
  }, [taskTarget, views.member?.id]);
  const approval = useConversationConfirmation('thread:' + threadId);
  const visibleThread = views.reading.depth ? undefined : views.transcriptVisible ? threadId : views.member?.id;
  useLayoutEffect(() => {
    onVisibleThread?.(visibleThread);
    return () => onVisibleThread?.(undefined);
  }, [visibleThread, onVisibleThread]);
  const panelOwner = views.workspaceBoard ? 'board:' + threadId : views.tasks ? 'tasks:' + threadId
    : views.selectedId ?? threadId;
  const panels = useThreadPanels(panelOwner);
  const inspectedRequest = useRef<typeof conversationRequest>();
  useLayoutEffect(() => {
    if (!conversationRequest?.deliveryBatchId) { inspectedRequest.current = undefined; return; }
    if (conversationRequest === inspectedRequest.current || detail?.thread.id !== threadId ||
        panelOwner !== threadId || activeTab !== 'chat') return;
    inspectedRequest.current = conversationRequest;
    const batchId = conversationRequest.deliveryBatchId;
    panels.inspect(panelOwner, { kind: 'delivery', batchId });
    panels.inspect(panelOwner, { kind: 'execution', threadId: conversationRequest.id, batchId }, true);
  }, [conversationRequest, detail?.thread.id, threadId, panelOwner, activeTab, panels.inspect]);
  useLayoutEffect(() => {
    if (views.workerRequest) panels.openAgent(threadId, views.workerRequest.id);
  }, [views.workerRequest, panels.openAgent, threadId]);
  const openTodoHistory = useCallback(() => panels.open(threadId, 'todo', 'history'), [panels.open, threadId]);
  const { transcriptVisible } = views;
  const groupReviewOpen = !views.remoteThread && manualPlan.available && activeTab === 'diff';
  const [pinnedToBottom, setPinnedToBottom] = useState(true);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const feedInnerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const pendingChatTurn = useRef('');
  const readingAnchor = useRef<{ id: string; offset: number } | null>(null);
  const lastReadingTab = useRef(activeTab);
  const [browseAll, setBrowseAll] = useState(false);
  const pendingMatch = useRef<{ needle?: string; section?: string } | undefined>(undefined);
  const [chatBranchTargetId, setChatBranchTargetId] = useState(initialDraft?.branch ?? '');
  const composerRef = useRef<TeamRichComposerHandle | null>(null);
  const renameComposingRef = useRef(false);
  const [pickedTurns, setPickedTurns] = useState<string[] | null>(initialDraft?.picked ?? null);
  useLayoutEffect(() => {
    rootDrafts.delete(draftKey);
    if (input.text || pickedTurns !== null || chatBranchTargetId || planningIn === threadId) rootDrafts.set(draftKey, {
      input, branch: chatBranchTargetId, picked: pickedTurns, planning: planningIn === threadId,
    });
    if (rootDrafts.size > 32) rootDrafts.delete(rootDrafts.keys().next().value!);
  }, [draftKey, input, chatBranchTargetId, pickedTurns, planningIn, threadId]);
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  const diffTimerRef = useRef<number | null>(null);

  const previousTab = useRef(activeTab);
  // Streaming refreshes can complete out of order. Never replace a newer turn
  // with an older response or rewind an explicit delivery choice.
  const pane = useRef<{ threadId: string; updates: ReturnType<typeof createPaneUpdates> } | null>(null);
  const detailVersion = useRef({ requested: 0, applied: 0 });

  const loadDetail = useCallback(async (silent = false) => {
    const current = pane.current;
    if (current?.threadId !== threadId || !window.piApi?.teamThreadGet) return;
    const version = ++detailVersion.current.requested;
    if (!silent) setLoading(true);
    try {
      const response = await window.piApi.teamThreadGet(threadId);
      const next = response?.thread.id === threadId && response.thread.workspace === cwd ? response : null;
      if (current !== pane.current || version < detailVersion.current.applied) return;
      setLoadFailure('');
      detailVersion.current.applied = version;
      const snapshot = next && current.updates.snapshot(next);
      setDetail(prev => snapshot ? mergePaneSnapshot(prev, snapshot) : snapshot);
      if (next?.thread?.parentThreadId) {
        const parentDetail = await window.piApi.teamThreadGet(next.thread.parentThreadId).catch(() => null);
        if (current === pane.current && version === detailVersion.current.applied) {
          setParent(parentDetail ? {
            thread: parentDetail.thread, children: parentDetail.children, assigned: assignedNames(parentDetail.events),
            parallelCandidate: parentDetail.events.some(event => event.kind === 'plan_proposal' && event.resolved &&
              event.payload.parallelOptions && Array.isArray(event.payload.createdThreadIds) && event.payload.createdThreadIds.includes(threadId)),
          } : null);
        }
      } else {
        setParent(null);
      }
    } catch (cause) {
      if (current === pane.current && version >= detailVersion.current.applied) {
        // A rejected read says nothing about the existence of this conversation.
        // Keep any visible transcript, and offer a local retry on first open.
        setLoadFailure(errorText(cause) || '读取对话失败，请重试。');
      }
    } finally {
      if (current === pane.current && version >= detailVersion.current.applied) setLoading(false);
    }
  }, [threadId, cwd]);

  useLayoutEffect(() => {
    const updates = createPaneUpdates(() => loadDetail(true));
    pane.current = { threadId, updates };
    return () => {
      updates.dispose();
      pane.current = null;
    };
  }, [loadDetail, threadId, cwd]);

  const diffVersion = useRef(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const loadDiff = useCallback(async (silent = false, options?: { fullPatch?: boolean }) => {
    if (!window.piApi?.teamThreadDiff) return;
    const version = ++diffVersion.current;
    const wantFullPatch = options?.fullPatch ?? (activeTabRef.current === 'diff' || activeTabRef.current === 'code');
    if (!silent) setDiffLoading(true);
    try {
      const next = await window.piApi.teamThreadDiff(threadId, wantFullPatch ? undefined : { summaryOnly: true });
      if (version === diffVersion.current) setDiff(next);
    } catch {
      // Keep previous diff on transient refresh failure.
    } finally {
      if (version === diffVersion.current) setDiffLoading(false);
    }
  }, [threadId]);

  useEffect(() => {
    if (previousTab.current === 'code' && activeTab !== 'code') setStudioChange(undefined);
    if ((activeTab === 'diff' || activeTab === 'code') && previousTab.current !== activeTab) {
      if (activeTab === 'code') void loadDetail(true);
      void loadDiff(Boolean(diff?.patch), { fullPatch: true });
    }
    previousTab.current = activeTab;
  }, [activeTab, diff?.patch, loadDetail, loadDiff]);

  const metaRequest = useRef(0);
  const loadMetaResources = useCallback(async () => {
    const request = ++metaRequest.current;
    try {
      const [bots, setup] = await Promise.all([
        window.piApi.teamBotsList ? window.piApi.teamBotsList(cwd) : Promise.resolve([]),
        window.piApi.teamWorktreeSetupStatus ? window.piApi.teamWorktreeSetupStatus(cwd) : Promise.resolve(null),
      ]);
      if (request !== metaRequest.current) return;
      const map: Record<string, TeamBot> = {};
      for (const b of bots || []) map[b.id] = b;
      setBotsById(map);
      setWorktreeSetup(setup);
    } catch {
      // Ignore startup errors.
    }
  }, [cwd]);

  useEffect(() => {
    setDetail(null);
    setLoadFailure('');
    setRenameTitle(undefined);
    renameComposingRef.current = false;
    setDiff(null);
    setSelectedDiffFile('');
    setStudioChange(undefined);
    setBrowseAll(false);
    pendingMatch.current = undefined;
    readingAnchor.current = null;
    pendingChatTurn.current = '';
    setArtifactsOpen(false);
    setInviting(false);
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    setLoading(true);
    void pane.current?.updates.refresh();
    void loadDiff(false);
    void loadMetaResources();
  }, [threadId, loadDetail, loadDiff, loadMetaResources]);

  useEffect(() => {
    setReviewProgress(null);
    setReviewResult(null);
  }, [threadId]);

  // Live subscription to backend state changes
  useEffect(() => {
    const updates = pane.current?.updates;
    if (!updates) return;
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'settings') { void loadMetaResources(); return; }
      if (event?.kind === 'bot') { void loadMetaResources(); void updates.refresh(); return; }
      if (event?.kind === 'memory') {
        if ((!event.id || event.id === threadId) && (!event.workspace || event.workspace === cwd)) void updates.refresh();
        return;
      }
      const relevant = !event?.id
        || event.id === threadId
        || event.kind === 'blackboard'
        || event.workspace === cwd;
      if (!relevant) return;
      if ((event?.streaming || event?.reviewProgress) && event.id !== threadId) return;
      if (event?.id === threadId && event?.streaming && event.streamEvent) {
        const patch = event.streamEvent;
        if (!updates.bufferIfUnknown(patch)) setDetail(prev => patchPaneTurn(prev, threadId, patch));
        return;
      }
      if (event?.id === threadId && event?.reviewProgress) {
        const progress = event.reviewProgress;
        setReviewProgress(prev => prev?.reviewId === progress.reviewId ? { ...prev, ...progress } : progress);
        return;
      }
      void updates.refresh();
      if (!event?.streaming && !event?.meta) {
        if (diffTimerRef.current) window.clearTimeout(diffTimerRef.current);
        diffTimerRef.current = window.setTimeout(() => {
          void loadDiff(true);
        }, 350);
      }
    });
    return () => {
      off?.();
      if (diffTimerRef.current) window.clearTimeout(diffTimerRef.current);
    };
  }, [threadId, cwd, loadDetail, loadDiff]);

  useEffect(() => {
    const onGitChanged = () => {
      void loadDetail(true);
    };
    window.addEventListener(gitChangedEvent, onGitChanged);
    return () => window.removeEventListener(gitChangedEvent, onGitChanged);
  }, [loadDetail]);

  // Close menus on outside click
  useEffect(() => {
    if (!deliveryMenuOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event) || document.querySelector('dialog[open]')) return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      deliveryRef.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
      setDeliveryMenuOpen(false);
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (deliveryMenuOpen && deliveryRef.current && !deliveryRef.current.contains(target)) {
        setDeliveryMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [deliveryMenuOpen]);

  const thread = detail?.thread || null;
  const location = views.remoteThread ? { kind: 'remote' as const } : thread && thread.id === threadId
    ? threadStudioLocation(thread, cwd, detail?.runtimeLocation)
    : { kind: 'missing' as const };
  const studio = 'cwd' in location ? location : undefined;
  useThreadDirectory(views.member || !studio ? undefined : studio.cwd);
  const threadMarkdown = useThreadMarkdown(studio?.cwd || '', onOpenFile);
  function inspectTurnRequests(event: TeamThreadEvent, owner = thread) {
    if (!owner || (owner.id !== threadId && !detail?.children.some(item => item.id === owner.id))) return;
    const next = turnRequestTarget(event, owner);
    if (!next) return;
    if (owner.id !== panelOwner) chooseConversation(owner.id);
    panels.open(owner.id, 'turn', next);
  }
  const events = useMemo(() => detail?.events.filter(e =>
    !(e.kind === 'plan_proposal' && e.resolved && e.payload.discardedDraft === true)) || [], [detail?.events]);
  const transcript = useMemo(() => projectRounds(events), [events]);
  const roundNumbers = useMemo(() => new Map(transcript.rounds.map((round, i) => [round.id, i + 1])), [transcript]);
  const eventsById = useMemo(() => new Map(events.map(event => [event.id, event])), [events]);
  const children = detail?.children || [];
  const allMembers = useMemo(() => [...(detail?.children ?? []), ...(detail?.removedMembers ?? [])],
    [detail?.children, detail?.removedMembers]);
  const historyPeople = useMemo(() => detail
    ? teamParticipants(detail.thread, allMembers, botsById, ENGINE_META, assignedNames(detail.events)) : new Map(),
    [detail?.thread, allMembers, botsById, detail?.events]);
  const people = useMemo<TeamParticipants>(() => {
    if (parent && parent.thread.id === thread?.parentThreadId) {
      return teamParticipants(parent.thread, parent.children, botsById, ENGINE_META, parent.assigned);
    }
    if (!detail || (!detail.children.length && detail.thread.roomId !== detail.thread.id)) return new Map();
    return teamParticipants(detail.thread, detail.children, botsById, ENGINE_META, assignedNames(detail.events));
  }, [parent, thread?.parentThreadId, detail?.children, detail?.events, thread?.id, thread?.engineId, thread?.botPresetId, botsById]);
  const assignment = thread?.kind === 'worker' ? assignmentInput(thread, events[0]) : undefined;
  // Keep membership independent of the asynchronous parent title lookup.
  const groupParent = thread?.groupReview ? thread.parentThreadId : '';
  const roomRoot = thread?.roomId === threadId;
  const deliveryOrigin = detail?.deliveryOrigin;
  const executionRecord = !!deliveryOrigin;
  const roomReview = currentRoomReview(detail?.roomBoard);
  const endedPlans = useMemo(() => endedReviewPlans(events), [events]);
  const pendingReview = roomRoot && roomReview?.state === 'pending' ? roomReview : undefined;
  const roomMember = !!thread?.roomId && !!thread.parentThreadId;
  // Match the first outstanding checkout checked by the room delivery guard.
  const pendingMember = roomRoot && deliveryError && children.find(member => member.worktreeId);
  const pendingTrial = pendingMember && events.find(event => event.kind === 'plan_proposal' && event.resolved &&
    event.payload.parallelOptions && Array.isArray(event.payload.createdThreadIds) &&
    event.payload.createdThreadIds.includes(pendingMember.id));
  const hasOpenTasks = roomRoot && views.unfinished.length > 0;
  const planBusyAction = busyAction || (roomRoot && (sending || roomManagerBusy(thread, events)) ? 'running' : '');
  const activeDelivery = roomRoot && hasActiveDelivery;
  const chat = managerChatState(thread, events, hasOpenTasks || !!activeDelivery);
  const batchBusy = chat.roomChat || chat.summary;
  const sendPaused = chat.summary || chat.queued;
  const mergeTargets = hasOpenTasks ? roomMergeTargets(detail?.roomBoard) : [];
  const singleTarget = mergeTargets.length === 1 ? mergeTargets[0] : undefined;
  const memberAccess = roomMemberAccess(thread, detail?.roomBoard);
  const roomChat = chat.roomChat || memberAccess.roomChat;
  const draftChangedTask = roomMember && !!input.text && input.taskId !== memberAccess.taskId;
  const setInputText = useCallback((value: string | ((previous: string) => string)) => {
    setInput(previous => editPaneDraft(previous, typeof value === 'function' ? value(previous.text) : value,
      { taskId: memberAccess.taskId }));
  }, [memberAccess.taskId]);
  const rootChat = transcriptVisible && !!thread && !sending;
  useThreadReferences(rootChat ? threadId : undefined, setInputText);
  const recordHandoff = useWorkspaceHandoff(threadId, input.text, setInputText, rootChat && !thread?.groupMerged);
  const editingTasks = roomRoot && manualPlan.manualAssignment;
  const lockContext = executionRecord || memberAccess.taskOnly || editingTasks || sendPaused;
  useEffect(() => {
    if (memberAccess.taskOnly) {
      setChatBranchTargetId('');
      setPickedTurns(null);
    }
  }, [memberAccess.taskOnly]);
  function openRoomTasks() {
    views.openTasks();
    if (activeTab !== 'chat') switchTab('chat');
  }
  function openDeliveryBatch(batchId: string) {
    panels.inspect(panelOwner, { kind: 'delivery', batchId });
  }
  function openDeliveryDraft(draft: TeamDeliveryDraft, fromComposer = false) {
    setDelivery({ roomId: threadId, draft, open: true, fromComposer,
      composerText: input.text, selectionKey: JSON.stringify(pickedTurns ?? []) });
  }
  function prepareDelivery() {
    const saved = delivery?.roomId === threadId ? delivery : undefined;
    const materialIds = pickedTurns ?? [];
    const sameText = !!saved && saved.composerText === input.text;
    if (sameText && saved.selectionKey === JSON.stringify(materialIds)) {
      openDeliveryDraft(saved.draft, saved.fromComposer);
      return;
    }
    openDeliveryDraft({
      goal: sameText ? saved.draft.goal : input.text,
      scope: saved?.draft.scope ?? '', acceptanceCriteria: saved?.draft.acceptanceCriteria ?? '', materialIds,
    }, !sameText || saved.fromComposer);
  }
  const planning = roomRoot && !batchBusy && ((planningIn === threadId && supportsPlanning(thread.engineId)) || !!manualPlan.pending);
  const groupMerged = !!thread?.groupMerged;
  const canArchive = !groupParent && !roomMember && !batchBusy && thread?.displayState !== 'settled' && (!thread?.groupReview ||
    children.every(child => child.displayState === 'settled' && child.internalSubstate === 'accepted'));
  const blackboard = detail?.blackboard || [];


  const loaded = !!thread;

  const jumpHighlight = useRef<{ node: HTMLElement; timer: number } | null>(null);
  const clearJumpHighlight = useCallback(() => {
    const current = jumpHighlight.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    current.node.classList.remove('is-jump-highlight');
    jumpHighlight.current = null;
  }, []);
  useLayoutEffect(() => clearJumpHighlight, [activeTab, threadId, clearJumpHighlight]);

  function flashJumpTarget(node: HTMLElement) {
    clearJumpHighlight();
    node.classList.add('is-jump-highlight');
    jumpHighlight.current = { node, timer: window.setTimeout(clearJumpHighlight, 1600) };
  }

  // Looking up a source must never retarget the next message.
  function visitRound(id: string, needle?: string, section?: string) {
    if (id === pendingReview?.eventId && !needle && !section) section = '.thread-review[data-review-state="pending"]';
    if (transcriptVisible && revealChatTurn(id, needle, section)) return;
    pendingChatTurn.current = id;
    pendingMatch.current = { needle, section };
    setBrowseAll(true);
    views.select(threadId);
    if (activeTab !== 'chat' && !transcriptVisible) switchTab('chat');
  }

  function revealChatTurn(id: string, focusText?: string, section?: string) {
    if (section === '.thread-review[data-review-state="pending"]') {
      const review = feedRef.current?.querySelector<HTMLElement>(section + '[data-review-event="' + CSS.escape(id) + '"]');
      if (review) return revealInFeed(review);
    }
    const container = document.getElementById('turn-error-' + id) || document.getElementById('turn-' + id);
    return revealInFeed(container, focusText, section);
  }

  function revealInFeed(container: HTMLElement | null, focusText?: string, section?: string) {
    const feed = feedRef.current;
    if (!feed || !container || !feed.contains(container)) return false;
    // A planning turn can be nested under the final report and its original
    // assignment. Open both when navigating from history or the canvas.
    for (let node: HTMLElement | null = container; node && node !== feed; node = node.parentElement) {
      if (node instanceof HTMLDetailsElement && node.matches('.thread-reports, .thread-attempts')) node.open = true;
    }
    let target = container.querySelector<HTMLElement>('.t2-msg-user-bubble') ?? container;
    if (section) target = container.querySelector<HTMLElement>(section) ?? target;
    const needle = focusText?.trim().toLowerCase();
    if (needle) {
      const candidates = Array.from((container.querySelector('.t2-msg-markdown') ?? container).querySelectorAll<HTMLElement>('p, li, h1, h2, h3, h4, td, th, blockquote, pre'));
      const parts = needle.split(/\s*[·•|/]\s*/).map(s => s.trim()).filter(s => s.length >= 2);
      const exact = candidates.find(el => (el.textContent || '').toLowerCase().includes(needle));
      const partial = !exact && parts.length > 0
        ? candidates.find(el => {
          const text = (el.textContent || '').toLowerCase();
          return parts.some(part => text.includes(part));
        })
        : undefined;
      if (exact || partial) target = (exact || partial)!;
    }
    // Skip intermediate turns on a long jump. Derive pinning from the destination,
    // since scrollTop still points at the previous turn when a smooth scroll starts.
    const box = target.getBoundingClientRect();
    const alignStart = box.height >= feed.clientHeight;
    const inset = alignStart ? parseFloat(getComputedStyle(target).scrollMarginTop) || 0 : (feed.clientHeight - box.height) / 2;
    const delta = box.top - feed.getBoundingClientRect().top - inset;
    const nextPinned = feed.scrollHeight - feed.clientHeight - Math.max(0, feed.scrollTop + delta) < 64;
    programmaticScrollRef.current = true;
    target.scrollIntoView({
      block: alignStart ? 'start' : 'center',
      behavior: Math.abs(delta) <= feed.clientHeight && localMotionEnabled() ? 'smooth' : 'instant',
    });
    if (target.matches('.thread-review[data-review-state="pending"]')) target.focus({ preventScroll: true });
    flashJumpTarget(target);
    pinnedToBottomRef.current = nextPinned;
    setPinnedToBottom(nextPinned);
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
      if (feedRef.current) lastScrollTopRef.current = feedRef.current.scrollTop;
    });
    return true;
  }

  const setPinned = useCallback((next: boolean) => {
    if (pinnedToBottomRef.current !== next) {
      pinnedToBottomRef.current = next;
      setPinnedToBottom(next);
    }
  }, []);

  const scrollFeedToBottom = useCallback((smooth = false) => {
    const el = feedRef.current;
    if (!el) return;
    scrollLiveToLatest(el, smooth);
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  // Handle navigation and new turns before paint. Within a turn only a
  // rendered size change needs to scroll, not every token or tool update.
  useLayoutEffect(() => {
    if (!transcriptVisible) return;
    const el = feedRef.current;
    if (!el) return;
    const changed = lastReadingTab.current !== activeTab;
    lastReadingTab.current = activeTab;
    const target = pendingChatTurn.current;
    pendingChatTurn.current = '';
    const match = pendingMatch.current;
    pendingMatch.current = undefined;
    el.scrollLeft = 0;
    if (target && revealChatTurn(target, match?.needle, match?.section)) return;
    if (changed && !pinnedToBottomRef.current && readingAnchor.current) {
      const { id, offset } = readingAnchor.current;
      const node = document.getElementById(id);
      if (node && el.contains(node)) {
        el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
        lastScrollTopRef.current = el.scrollTop;
      }
    }
    if (pinnedToBottomRef.current && !isDisclosureResizing(el)) scrollFeedToBottom(false);
  }, [activeTab, transcriptVisible, chatBranchTargetId, browseAll, loaded, events.length, thread?.lastError, scrollFeedToBottom]);

  // Keep the feed pinned to the bottom whenever streaming content grows or
  // thinking/trace sections collapse while the user hasn't scrolled away.
  useLayoutEffect(() => {
    if (!transcriptVisible || activeTab !== 'chat') return;
    const inner = feedInnerRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedToBottomRef.current && !isDisclosureResizing(feedRef.current)) {
        scrollFeedToBottom(false);
      }
    });
    observer.observe(inner, { box: 'border-box' });
    if (feedRef.current) observer.observe(feedRef.current);
    return () => observer.disconnect();
  }, [activeTab, transcriptVisible, loaded, scrollFeedToBottom]);

  function handleFeedWheel(event: ReactWheelEvent<HTMLDivElement>) {
    if (!pinnedToBottomRef.current || event.deltaY >= 0 || event.currentTarget.scrollTop <= 0.5) return;
    if (!nestedScrollableConsumesWheel(event.target, event.currentTarget, event.deltaY)) setPinned(false);
  }

  function handleFeedScroll() {
    if (!transcriptVisible) return;
    const el = feedRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    if (!programmaticScrollRef.current && !isDisclosureResizing(el)) {
      setPinned(resolveLiveFollow(pinnedToBottomRef.current, prevTop, el));
    }
    if (!pinnedToBottomRef.current) {
      const top = el.getBoundingClientRect().top;
      const messages = el.querySelectorAll<HTMLElement>('.t2-msg[id]');
      let low = 0;
      let high = messages.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (messages[mid].getBoundingClientRect().bottom <= top) low = mid + 1;
        else high = mid;
      }
      const anchor = messages[low];
      if (anchor) readingAnchor.current = { id: anchor.id, offset: anchor.getBoundingClientRect().top - top };
    }
  }

  function jumpToLatest() {
    setPinned(true);
    scrollFeedToBottom(true);
  }

  function switchTab(next: TeamThreadTab) {
    onNavigate({ view: 'thread', cwd, threadId, tab: next });
  }

  function chooseConversation(id: string) {
    views.select(id);
    if (activeTab !== 'chat') switchTab('chat');
  }

  function askManager(batchId: string, workerId?: string) {
    const batch = detail?.deliveryBatches?.find(item => item.roomId === threadId && item.batchId === batchId);
    if (!batch) return;
    if (dockFullscreen) setDockOpen?.(false);
    chooseConversation(threadId);
    if (!sending && !input.text && !planning && !editingTasks && !chat.running) {
      const task = batch.tasks.find(item => item.threadId === workerId);
      const subject = task ? task.title : deliveryGoalTitle(batch.goal);
      const stage = deliveryStageLabel(batch);
      const reason = batch.reason && batch.reason !== stage ? `（${batch.reason.trim().replace(/。$/, '')}）` : '';
      setInputText(`「${subject}」的交付状态为「${stage}」${reason}。请说明当前情况和下一步建议，先不要执行操作。`);
    }
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  async function returnToManager() {
    if (!deliveryOrigin || !detail) return;
    const { roomId, batchId } = deliveryOrigin;
    const room = await window.piApi.teamThreadGet(roomId).catch(() => null);
    if (pane.current?.threadId !== threadId) return;
    if (!room || room.thread.id !== roomId || room.thread.workspace !== cwd || room.thread.roomId !== roomId ||
        !inspectionSource(room, threadId, batchId)?.matches(detail)) {
      toast.info('找不到原交付批次，请从项目中选择工作空间。');
      onNavigate({ view: 'inbox', cwd });
      return;
    }
    onNavigate({ view: 'thread', cwd, threadId: roomId, tab: 'chat', focusManager: true });
  }

  async function openManualDraft(input: string | AssignmentFields) {
    const proposal = await window.piApi.teamRoomPlan(threadId);
    if (!proposal || proposal.threadId !== threadId || !proposal.payload.manualAssignment) {
      throw new Error('未能打开新的分工草案，请检查当前计划。');
    }
    setPlanningIn(undefined);
    setBrowseAll(true);
    await loadDetail(true);
    const fields = typeof input === 'string' ? { title: '处理画板材料', description: input, writePaths: [] } : input;
    setPlanMaterial({ eventId: proposal.id, fields });
    return proposal.id;
  }

  async function convertDelivery(draft: TeamDeliveryDraft) {
    if (!thread || thread.id !== threadId) return;
    const binding = draft.boardHandoff;
    const materials: string[] = [];
    try {
      if (binding) {
        const source = await boardClient?.resolveHandoff?.({ ...binding, roomId: threadId });
        if (source?.state !== 'draft' || source.digest !== binding.digest || source.target.kind !== 'batch'
          || source.target.roomId !== threadId) throw Error('画板交接来源已变化，请重新预览。');
        materials.push(...source.items.map(handoffMaterial));
      }
      const id = await openManualDraft(deliveryAssignment(draft, materials));
      if (binding && boardClient) rememberPlanHandoff(threadId, id, binding,
        verifyHandoffReceipt(boardClient, threadId, binding, true, toast.warning));
      if (delivery?.fromComposer && delivery.composerText === draft.goal) {
        setInputText(previous => previous === draft.goal ? '' : previous);
      }
      visitRound(id);
      setDelivery(undefined);
    } catch (cause) {
      setDelivery(current => current && { ...current, draft, open: true });
      toast.error(errorText(cause));
    }
  }

  function planWithLead() {
    setPlanningIn(threadId);
    chooseConversation(threadId);
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function openMemberTask(memberId: string, answerId?: string, taskId?: string) {
    if (!manualPlan.taskBoard && children.some(child => child.id === memberId)) {
      panels.openAgent(panelOwner, memberId);
      return;
    }
    setTaskTarget(answerId || taskId ? { memberId, answerId, taskId } : undefined);
    chooseConversation(memberId);
  }

  function editProposedMember(key: string) {
    if (!manualPlan.pending) return;
    chooseConversation(threadId);
    setBrowseAll(true);
    requestAnimationFrame(() => {
      const field = document.getElementById('turn-' + manualPlan.pending)?.querySelector<HTMLInputElement>('[data-task-key="' + CSS.escape(key) + '"] .plan-task-title');
      field?.scrollIntoView({ block: 'center' });
      field?.focus({ preventScroll: true });
    });
  }

  async function editRoomPlan(cancelPlanId?: string) {
    if (!roomRoot || busyAction || sending) return;
    const sequence = views.reading.sequence.current;
    setBusyAction('room-plan');
    try {
      const proposal = await window.piApi.teamRoomPlan(threadId, cancelPlanId ? { cancelPlanId } : undefined);
      setPlanningIn(undefined);
      setBrowseAll(true);
      await loadDetail(true);
      if (sequence === views.reading.sequence.current && (proposal || manualPlan.pending)) {
        chooseConversation(threadId);
        setPinned(true);
        if (proposal) requestAnimationFrame(() => {
          const field = document.getElementById('turn-' + proposal.id)?.querySelector<HTMLInputElement>('.plan-task-title');
          field?.focus();
          field?.select();
        });
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  function openChildThread(childId: string, preferredTab?: TeamThreadTab) {
    childReturnTabByThread.set(childId, activeTab);
    onNavigate({ view: 'thread', cwd, threadId: childId, tab: preferredTab || activeTab });
  }

  function returnToParent() {
    if (!parentThread) return;
    const returnTab = childReturnTabByThread.get(threadId) || activeTab;
    onNavigate({ view: 'thread', cwd, threadId: parentThread.id, tab: returnTab });
  }

  async function handleAutoTitle() {
    if (thread?.id !== threadId || groupMerged || busyAction) return;
    setBusyAction('auto-title');
    try {
      const res = await window.piApi.teamThreadAutoTitle(threadId);
      if (res?.ok && res.title) {
        toast.success(`已更新名称：${res.title}`);
        await loadDetail(true);
      } else {
        toast.error(res?.error || '未能生成新名称');
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleCommitRename(value: string) {
    setRenameTitle(undefined);
    const nextTitle = value.trim();
    if (thread?.id !== threadId || renameTitle === undefined || !nextTitle || nextTitle === renameTitle) return;
    try {
      await window.piApi.teamThreadUpdate(threadId, { title: nextTitle });
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleSendMessage(payload: TeamComposerSubmitPayload): Promise<boolean> {
    const text = payload.text.trim();
    if (!text || !thread || sending || groupMerged || memberAccess.reason || draftChangedTask || editingTasks || executionRecord || sendPaused) return false;
    setSending(true);
    try {
      if (!context.manual && reply.needsSelection) {
        toast.info(chatBranchTargetId
          ? '所选支路暂时无法继续，请先处理待确认项或重新选择上下文'
          : '有多轮同时运行，请在目标回答顶部选择「补充本轮」');
        return false;
      }
      const result = await window.piApi.teamThreadSend(thread.id, {
        content: text,
        ...memberMessageTarget(thread, memberAccess.taskId), ...messageHandoff(thread.id),
        ...(roomChat && { roomChat: true }),
        ...(payload.skipProjectMemory && { skipProjectMemory: true }),
        ...(payload.cliMemory && { cliMemory: payload.cliMemory }),
        ...(planning && !manualPlan.pending ? { launchMode: 'plan' as const } : {}),
        requestId: crypto.randomUUID(),
        ...contextMessage(context, reply),
        ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
        ...(payload.images.length > 0 ? { images: payload.images } : {}),
      });
      recordHandoff(result?.event?.id);
      setDelivery(undefined);
      setPickedTurns(null);
      setPlanningIn(undefined);
      setBrowseAll(false);
      if ((activeChatBranch || context.manual) && result?.event?.id) {
        setChatBranchTargetId(result.event.id);
      }
      setInputText('');
      setPinned(true);
      await loadDetail(true);
      return true;
    } catch (cause) {
      toast.error(errorText(cause));
      return false;
    } finally {
      setSending(false);
    }
  }

  const handleDeleteRound = useThreadRoundDeletion(thread, transcript, confirmation.confirm, async removed => {
    if (removed.has(chatBranchTargetId)) setChatBranchTargetId('');
    await loadDetail(true);
  });

  async function handleStop(answerEventId?: string, target = thread) {
    if (!target || (batchBusy && target.id === threadId && !answerEventId)) return;
    setBusyAction(answerEventId ? `stop:${answerEventId}` : 'stop');
    try {
      await window.piApi.teamThreadStop(target.id, answerEventId ? { answerEventId } : undefined);
      toast.info(answerEventId ? '已暂停该分支执行' : '已停止线程执行');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleVerify() {
    if (!thread || busyAction || groupMerged) return;
    setBusyAction('verify');
    try {
      const res = await window.piApi.teamThreadVerify(thread.id);
      if (res.ok) toast.success('验证命令执行通过');
      else toast.error(`验证失败（退出码 ${res.summary.exitCode}）`);
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  function locateReview(reviewId: string) {
    const review = events.find(event => event.payload?.reviewId === reviewId);
    const id = review?.id || 'review-' + reviewId;
    visitRound(id);
  }

  async function handleAutoReview() {
    if (!thread || busyAction || groupMerged) return;
    setBusyAction('review');
    setReviewResult(null);
    setReviewProgress(null);
    try {
      const res = await window.piApi.teamThreadReview(thread.id);
      const verdictText = res.verdict === 'approved' ? '审查通过' : res.verdict === 'changes_requested' ? '建议修改' : '已批注';
      setReviewResult({ reviewId: res.reviewId, verdict: res.verdict, summary: res.summary, notesCount: res.notesCount });
      if (res.notesCount > 0) {
        toast.success(`AI 代码初审完成：${verdictText}（已写入 ${res.notesCount} 条批注）`);
      } else if (res.verdict === 'approved') {
        toast.success('AI 代码初审通过，未发现需要修改的问题');
      } else {
        toast.success(`AI 代码初审完成：${verdictText}`);
      }
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setReviewProgress(prev => prev?.stage === 'failed' ? prev : null);
      setBusyAction('');
    }
  }

  async function finishDelivery(res: TeamDeliverResult) {
    setDeliveryError(undefined);
    setConflictReport(null);
    if (!res.thread.worktreeId) {
      setReviewResult(null);
      setReviewProgress(null);
      setSelectedDiffFile('');
      setDiff(null);
    }
    const label = res.targetBranch ? `合入 ${res.targetBranch}` : roomMember ? '合回工作空间' : DELIVERY_LABEL[res.mode];
    if (res.stashPopConflict) toast.warning('已合并，但本地改动未能自动恢复，请检查 Git stash。');
    else toast.success(`已${label}（${res.changedFiles} 个文件）`);
    await Promise.all([loadDetail(true), loadDiff(true)]);
  }

  async function handleDeliver(mode: TeamDeliveryMode) {
    if (!thread || busyAction || thread.groupReview) return;
    setDeliveryError(undefined);
    setDeliveryMenuOpen(false);
    const guard = roomMember || (roomRoot && mode === 'merge');
    if (guard && (!diff?.revision || diff.threadId !== thread.id || diff.worktreeId !== thread.worktreeId)) {
      toast.info('变更正在刷新，请重新检查后再合入。');
      await loadDiff();
      return;
    }
    // Keep the revision the user actually saw, including during conflict editing.
    const expectedRevision = guard ? diff?.revision : undefined;
    const mergingRoom = roomRoot && mode === 'merge' && thread.baseBranch;
    const ok = await confirmation.confirm({
      title: mergingRoom ? `将 ${diff?.changedFiles} 个文件合入 ${thread.baseBranch}？`
        : roomMember ? '将独立改动合回工作空间？' : `确认执行「${DELIVERY_LABEL[mode]}」？`,
      description: mergingRoom ? `将 ${thread.branchName} 的改动合成一次本地提交。工作空间和成员对话都会保留。`
        : roomMember ? '改动会应用到工作空间的工作树，依赖它的任务将继续执行。项目主分支保持不变。' : mode === 'merge'
        ? `将分支 ${thread.branchName || ''} 的改动 Squash 合并到 ${thread.baseBranch || '当前主分支'}。`
        : mode === 'apply'
          ? '将当前 Worktree 的改动以未提交补丁形式应用到主工作目录。'
          : '将分支推送到远端并生成 Pull Request 说明。',
      confirmLabel: roomMember ? '合回工作空间' : DELIVERY_LABEL[mode],
      kind: 'save',
    });
    if (!ok) return;

    setBusyAction('deliver');
    try {
      if (mode === 'merge' && thread.worktreeId) {
        const check = await window.piApi.teamThreadMergeConflicts(thread.id, expectedRevision);
        if (check?.conflicts?.length) {
          setConflictReport({ ...check, expectedRevision });
          setBusyAction('');
          return;
        }
      }
      const res = await window.piApi.teamThreadDeliver(thread.id, { mode, expectedRevision });
      await finishDelivery(res);
    } catch (cause) {
      if (guard || roomRoot) {
        setDeliveryError({ threadId: thread.id, message: errorText(cause) });
        await loadDiff(true);
      } else toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleApplyConflictResolution(resolvedFiles: Record<string, string | null>) {
    if (!thread || thread.groupReview || conflictReport?.threadId !== thread.id) return;
    setDeliveryError(undefined);
    setBusyAction('deliver');
    try {
      const res = await window.piApi.teamThreadDeliver(thread.id, {
        mode: 'merge', resolvedFiles, expectedRevision: conflictReport.expectedRevision,
      });
      await finishDelivery(res);
    } catch (cause) {
      if (conflictReport.expectedRevision) await loadDiff(true);
      throw cause;
    } finally {
      setBusyAction('');
    }
  }

  async function handleDiscardWorktree() {
    if (!thread || thread.groupReview) return;
    const ok = await confirmation.confirm({
      title: '放弃 Worktree 全部未交付改动？',
      description: '将删除当前线程的隔离 Worktree 与临时分支，未合并的代码修改将无法恢复。',
      confirmLabel: '放弃改动',
      tone: 'danger',
      kind: 'discard',
    });
    if (!ok) return;
    setBusyAction('discard');
    try {
      await window.piApi.teamThreadDiscardWorktree(thread.id);
      toast.info('已清理 Worktree');
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleArchive() {
    if (!thread || !canArchive) return;
    try {
      await window.piApi.teamThreadArchive(thread.id);
      toast.info(roomRoot ? '已归档工作空间' : '已归档此对话');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDelete() {
    if (!thread || groupParent) return;
    const ok = await confirmation.confirm({
      title: `永久删除${roomRoot ? '工作空间' : children.length ? '整组线程' : '对话'}「${thread.title}」？`,
      description: '将停止运行中的任务，并删除相关对话、成员分工和临时代码副本。此操作无法恢复。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    try {
      await window.piApi.teamThreadDelete(thread.id);
      toast.success(roomRoot ? '已删除工作空间' : '已删除对话');
      onNavigate(parentThread
        ? { view: 'thread', cwd, threadId: parentThread.id, tab: childReturnTabByThread.get(thread.id) || activeTab }
        : { view: 'inbox', cwd });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function retryThread(target?: { userEventId?: string; answerEventId?: string }) {
    if (!thread || busyAction || sending || groupMerged || memberAccess.reason || batchBusy || editingTasks) return;
    const targetAnswer = target?.answerEventId ? eventsById.get(target.answerEventId) : latestTurn;
    if (cancelledRoomTurn(targetAnswer, detail?.roomBoard)) return;
    setBusyAction('retry');
    try {
      const targetPayload = targetAnswer?.kind === 'agent_turn' ? targetAnswer.payload : latestTurnPayload;
      const targetHasProgress = Boolean(
        hasDiffChanges
        || thread.durableConversationId
        || (Array.isArray(targetPayload?.steps) && targetPayload.steps.length > 0)
        || (Array.isArray(targetPayload?.toolCalls) && targetPayload.toolCalls.length > 0)
        || (typeof targetPayload?.thinking === 'string' && targetPayload.thinking.trim().length > 0),
      );
      const dispatchOptions = {
        ...memberMessageTarget(thread, memberAccess.taskId),
        ...(target?.userEventId ? { userEventId: target.userEventId } : {}),
        ...(targetHasProgress
          ? {
              trigger: 'resume',
              extraNote: '上一轮执行中途中断，请承接当前会话上下文与工作区已有修改继续完成剩余步骤，不要重复已完成的操作。',
            }
          : {}),
      };
      await window.piApi.teamThreadDispatch(
        thread.id,
        Object.keys(dispatchOptions).length > 0 ? dispatchOptions : undefined,
      );
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleResolvePermission(eventId: string, decision: TeamPermissionDecision) {
    if (!thread || busyAction) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadResolvePermission(thread.id, eventId, decision);
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleApprovePlan(eventId: string, nodesOverride?: TeamPlanNode[], consent?: TeamPlanConsent) {
    if (!thread || planBusyAction) return;
    setBusyAction(eventId);
    try {
      const approved = await window.piApi.teamThreadApprovePlan(thread.id, eventId, nodesOverride
        ? { nodesOverride, ...planHandoff(thread.id, eventId), autoAdvance: roomRoot && supportsPlanning(thread.engineId),
            ...(roomRoot && consent) } : undefined);
      if (roomRoot && approved?.event?.id === eventId) {
        if (approved.event.payload?.parallelBlocked) toast.warning('并行试做准备受阻，请到任务看板核对已保留的副本。');
        else recordPlanHandoff(thread.id, eventId);
      }
      // A room approval starts in the manager feed. Keep any navigation
      // made while the IPC was enrolling members and dispatching tasks.
      if (!roomRoot) {
        views.select(threadId);
        if (activeTab !== 'chat') switchTab('chat');
        toast.success('已批准方案并派发子线程');
      }
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
      if (roomRoot) void loadMetaResources();
    } finally {
      setBusyAction('');
    }
  }

  async function handleReplyEscalation(eventId: string, replyText: string) {
    const clean = replyText.trim();
    if (!thread || !clean) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadReplyEscalation(thread.id, eventId, { reply: clean, resume: true });
      setEscalationDrafts((prev) => {
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  const currentBot = thread?.botPresetId ? botsById[thread.botPresetId] : undefined;
  const roomFace = roomRoot && thread ? roomLeaderAvatar(thread, currentBot) : undefined;
  const author = thread?.parentThreadId ? people.get(thread.id) ?? currentBot : currentBot;
  const authorName = manualPlan.taskBoard ? '项目经理' : author?.name;
  const isRunning = thread?.displayState === 'running';
  const hasDiffChanges = (diff?.changedFiles ?? thread?.changedFiles ?? 0) > 0;
  // The file list can be a summary from the chat tab. Only the full patch
  // carries the revision needed to review and confirm a workspace delivery.
  const waitingForPatch = (roomRoot || roomMember) && diffLoading && !diff?.revision;
  const fallbackThreadLabel = thread?.displayState === 'ready'
    ? (hasDiffChanges ? '待审阅' : roomIdleLabel(thread) || (roomRoot ? '空闲' : '已回复'))
    : thread && (SUBSTATE_LABEL[thread.internalSubstate] || DISPLAY_STATE_LABEL[thread.displayState]);
  const headerState = useMemo(() => {
    if (!panels.summaryActive || !detail?.thread) return null;
    return summarizeThreadHeaderState(detail, {
      transcript,
      hasDiffChanges,
      fallbackLabel: fallbackThreadLabel || undefined,
    });
  }, [panels.summaryActive, detail, hasDiffChanges, fallbackThreadLabel, transcript]);

  function focusHeaderTarget() {
    if (!headerState?.clickable) return;
    if (headerState.focusEventId) {
      visitRound(headerState.focusEventId);
    }
  }

  const latestTurn = [...events].reverse().find(event => event.kind === 'agent_turn' || event.kind === 'user_message');
  const latestTurnIncomplete = Boolean(
    latestTurn?.kind === 'agent_turn'
    && !latestTurn.payload?.streaming
    && (latestTurn.payload?.error || latestTurn.payload?.interrupted || latestTurn.payload?.stopped),
  );
  const showFailure = !groupMerged && !isRunning && !cancelledRoomTurn(latestTurn, detail?.roomBoard) && (
    thread?.internalSubstate === 'interrupted'
    || thread?.internalSubstate === 'failed'
    || thread?.internalSubstate === 'stopped'
    || latestTurnIncomplete
  );
  const lastTurn = showFailure ? latestTurn : undefined;
  // Older engines also published the diagnostic as a plain reply. Collapse only
  // an exact duplicate so a useful partial answer is never replaced by an error.
  const repeatedFailure = thread?.internalSubstate === 'failed' && Boolean(thread.lastError?.trim())
    && latestTurn?.kind === 'agent_turn' && !latestTurn.payload?.streaming
    && latestTurn.content.trim() === thread.lastError?.trim()
    && !(typeof latestTurn.payload?.finalContent === 'string' && latestTurn.payload.finalContent.trim()
      && latestTurn.payload.finalContent.trim() !== thread.lastError?.trim());
  const inlineFailureTurnId = showFailure && (latestTurnIncomplete || repeatedFailure) && latestTurn
    ? latestTurn.id
    : null;
  const latestTurnPayload = latestTurn?.kind === 'agent_turn' ? latestTurn.payload : undefined;
  const canResumePartialProgress = Boolean(
    hasDiffChanges
    || thread?.durableConversationId
    || (Array.isArray(latestTurnPayload?.steps) && latestTurnPayload.steps.length > 0)
    || (Array.isArray(latestTurnPayload?.toolCalls) && latestTurnPayload.toolCalls.length > 0)
    || (typeof latestTurnPayload?.thinking === 'string' && latestTurnPayload.thinking.trim().length > 0),
  );
  const retryActionLabel = canResumePartialProgress ? '继续执行' : '重试';
  const retryBusyLabel = canResumePartialProgress ? '正在继续…' : '正在重试…';
  const retryAction = batchBusy
    ? <button type="button" className="reply-card-action" onClick={openRoomTasks}>查看任务看板</button>
    : !executionRecord && showFailure && !memberAccess.reason && !editingTasks && (
    <button type="button" className="reply-card-action is-primary" disabled={!!busyAction || sending}
      aria-busy={busyAction === 'retry' || undefined} onClick={() => void retryThread()}>
      {canResumePartialProgress ? <Play aria-hidden /> : <RefreshCw aria-hidden />}
      <span>{busyAction === 'retry' ? retryBusyLabel : retryActionLabel}</span>
    </button>
  );
  const activeChatBranch = useMemo(
    () => (!groupMerged && chatBranchTargetId ? branchLineageForEvent(transcript, chatBranchTargetId) : null),
    [transcript, chatBranchTargetId, groupMerged],
  );
  const reply = replyTarget(transcript, chatBranchTargetId, chat.running);
  const context = useMemo(() => roundContext(transcript, chatBranchTargetId || reply.steer || '', pickedTurns),
    [transcript, chatBranchTargetId, reply.steer, pickedTurns]);
  const destination = !groupMerged && !reply.needsSelection && !context.manual && (reply.steer || context.end?.canContinue)
    ? context.end?.id : undefined;
  const composerRunning = !context.manual && (activeChatBranch ? Boolean(reply.steer) : chat.running);
  const replyingTurn = composerRunning && reply.steer ? eventsById.get(reply.steer) : undefined;
  const replyingParts = useMemo(() => replyingTurn && answerParts(replyingTurn), [replyingTurn]);
  const pendingDecisions = events.filter(pendingDecisionLabel);
  function pickBranch(id: string) {
    setChatBranchTargetId(id);
    setBrowseAll(false);
    setPickedTurns(null);
    setPinned(true);
    composerRef.current?.focus();
  }
  const visibleEvents = useMemo(() => events.filter((ev) => {
    if (ev.kind === 'permission_request' && ev.resolved && ev.payload?.hiddenAfterAllow) {
      return false;
    }
    if (!browseAll && !context.manual && activeChatBranch && !activeChatBranch.eventIds.has(ev.id)) {
      return false;
    }
    return true;
  }), [events, activeChatBranch, browseAll, context.manual]);

  const timeline = useMemo(() => {
    const recovery = lastTurn && !inlineFailureTurnId && thread?.internalSubstate === 'failed' && thread.lastError
      ? { answerId: lastTurn.id, lastEventId: events.at(-1)?.id || '', message: thread.lastError }
      : undefined;
    const activity = projectThreadActivity(visibleEvents, transcript.byId, recovery, detail?.roomBoard);
    return { ...activity, ...threadBatchTimeline(visibleEvents, activity, roomRoot ? detail?.roomBoard : undefined, endedPlans) };
  }, [visibleEvents, transcript, lastTurn, inlineFailureTurnId, thread?.internalSubstate, thread?.lastError, events, detail?.roomBoard, roomRoot, endedPlans]);

  const approvalTurn = approval.request?.owner?.answerEventId;
  const attachedApproval = approvalTurn && eventsById.get(approvalTurn)?.kind === 'agent_turn'
    && !timeline.hidden.has(approvalTurn) ? approvalTurn : undefined;
  const otherBranchApproval = attachedApproval && !visibleEvents.some(event => event.id === attachedApproval);
  const retriedDestination = useRef<typeof approval.destination>();
  // Only an explicit inbox/roster jump may change the reading view. Keep the
  // selected reply branch intact, including when another branch is waiting.
  useLayoutEffect(() => {
    const target = approval.destination;
    if (!target || activeTab !== 'chat' || !loaded) return;
    if (target.requestId && target.requestId !== approval.request?.id) {
      approval.handled(target);
      return;
    }
    const eventId = target.requestId ? attachedApproval : target.eventId || pendingDecisions[0]?.id;
    if (!transcriptVisible) {
      views.select(threadId);
      return;
    }
    if (eventId && !browseAll && eventsById.has(eventId) && !visibleEvents.some(ev => ev.id === eventId)) {
      setBrowseAll(true);
      return;
    }
    const feed = feedRef.current;
    const revealed = target.requestId
      ? revealConfirmation(feed, '#confirm-' + CSS.escape(target.requestId))
      : eventId && pendingDecisions.some(event => event.id === eventId) && revealConfirmation(feed, '#turn-' + CSS.escape(eventId));
    if (revealed && feed) {
      lastScrollTopRef.current = feed.scrollTop;
      setPinned(revealed.atBottom);
      flashJumpTarget(revealed.card);
    }
    // The badge may arrive before the thread snapshot. Retry once, never
    // redirect a stale event ID to a different pending decision.
    if (!revealed && retriedDestination.current !== target) {
      retriedDestination.current = target;
      void loadDetail(true);
      return;
    }
    approval.handled(target);
  }, [approval.destination, approval.request, attachedApproval, activeTab, loaded, transcriptVisible, browseAll, visibleEvents, loadDetail]);

  // Park the draft while the active branch has a single question. The question
  // itself remains at its event in the scrollable transcript.
  const pending = pendingDecisions.length === 1 ? pendingDecisions[0] : undefined;
  const parkDraft = editingTasks || (activeTab === 'chat' && !context.manual && !reply.needsSelection &&
    pending?.kind === 'escalation' && visibleEvents.includes(pending) &&
    (!activeChatBranch || activeChatBranch.eventIds.has(pending.id)));

  const prevVisibleAnswerByUserEvent = useMemo(() => {
    const map = new Map<string, string>();
    let lastAnswerId = '';
    for (const ev of visibleEvents) {
      if (ev.kind === 'user_message') {
        map.set(ev.id, lastAnswerId);
      } else if (ev.kind === 'agent_turn') {
        lastAnswerId = ev.id;
      }
    }
    return map;
  }, [visibleEvents]);

  const activeContextConversationId = useMemo(() => {
    if (!thread || thread.engineId !== 'pi-studio') return '';
    if (activeChatBranch?.targetRound?.turnId) {
      const turnEv = eventsById.get(activeChatBranch.targetRound.turnId);
      const branchSession = typeof turnEv?.payload?.engineSessionId === 'string'
        ? turnEv.payload.engineSessionId.trim()
        : '';
      if (branchSession) return branchSession;
    }
    if (thread.durableConversationId) return thread.durableConversationId;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev.kind !== 'agent_turn') continue;
      const sid = typeof ev.payload?.engineSessionId === 'string' ? ev.payload.engineSessionId.trim() : '';
      if (sid) return sid;
    }
    return events.some((ev) => ev.kind === 'agent_turn') ? `team-task-${thread.id}` : '';
  }, [thread, activeChatBranch, eventsById, events]);

  const threadContextControl = useThreadContextControl({
    enabled: Boolean(thread && thread.engineId === 'pi-studio'),
    conversationId: activeContextConversationId || undefined,
    modelRef: thread?.model || currentBot?.engineModel || '',
    running: isRunning,
  });
  const contextTurn = useMemo(() => {
    if (!activeContextConversationId) return;
    if (activeChatBranch?.targetRound.turnId) return eventsById.get(activeChatBranch.targetRound.turnId);
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event.kind !== 'agent_turn') continue;
      const session = event.payload.engineSessionId;
      if (!session || session === activeContextConversationId) return event;
    }
  }, [activeContextConversationId, activeChatBranch, eventsById, events]);
  const engineCompacting = Boolean(contextTurn?.payload.streaming && Array.isArray(contextTurn.payload.steps)
    && contextTurn.payload.steps.some(step => step?.kind === 'compaction' && step.status === 'running'));

  const threadTodo = useThreadTodo({
    conversationId: thread?.engineId === 'pi-studio'
      ? (activeContextConversationId || thread?.durableConversationId || undefined)
      : undefined,
    events,
    isRunning,
    drawerOpen: panelOwner === threadId && !!panels.tabs[threadId]?.pages.includes('todo'),
  });

  const runningTurns = transcript.rounds.filter(round => round.status === 'running');

  const todoTurnId = runningTurns.length === 1 && threadTodo.current ? runningTurns[0].turnId : undefined;
  function waitingForDecision(ev: TeamThreadEvent) {
    return attachedApproval === ev.id || pendingDecisions.some(request =>
      (request.payload?.answerEventId ?? transcript.byId.get(request.id)?.turnId) === ev.id);
  }

  function questionDecision(ev: TeamThreadEvent, otherBranch?: React.ReactNode) {
    if (executionRecord && !ev.resolved) {
      return <div key={ev.id} className="t2-system-notice">{ev.content || '请在原工作空间查看本批交付。'}</div>;
    }
    return <ThreadQuestionDecision key={ev.id} event={ev} otherBranch={otherBranch}
      busyAction={busyAction} draft={escalationDrafts[ev.id]}
      onDraftChange={value => setEscalationDrafts(prev => ({ ...prev, [ev.id]: value }))}
      onReply={handleReplyEscalation} />;
  }

  const reviewDisabled = !!planBusyAction || !!manualPlan.pending || batchBusy || groupMerged || thread?.displayState === 'settled';

  function activityRecovery(id?: string) {
    return id && timeline.retryAt === id && lastTurn && thread?.lastError ? {
      id: 'turn-error-' + lastTurn.id,
      message: thread.lastError,
      action: !executionRecord && <button type="button" className="thread-activity-retry reply-card-action" disabled={!!busyAction || sending || !!memberAccess.reason || batchBusy || editingTasks}
        onClick={() => void retryThread()}>
        {busyAction === 'retry' ? retryBusyLabel : retryActionLabel}
      </button>,
    } : undefined;
  }

  function openReport(childId: string, answerId?: string, taskId?: string) {
    if (taskId && detail?.roomBoard?.tasks.some(task => task.id === taskId && task.memberId === childId)) {
      panels.inspect(panelOwner, { kind: 'task', taskId, memberId: childId });
    } else if (children.some(child => child.id === childId)) openMemberTask(childId, answerId, taskId);
    else if (deliveryOrigin) openChildThread(childId);
  }

  function renderActivity(id: string, group: ThreadActivity) {
    return (
      <MarkdownActions.Provider key={id} value={threadMarkdown}>
        <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
          <ThreadReceipts activity={group} recovery={activityRecovery(id)} people={roomRoot ? people : undefined} onOpen={openReport} />
        </MarkdownImageRenderer.Provider>
      </MarkdownActions.Provider>
    );
  }

  function renderBatch(batch: ThreadBatch) {
    if (!detail?.roomBoard) return renderEntry(batch.plan);
    return <MarkdownActions.Provider key={batch.plan.id} value={threadMarkdown}>
      <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
        <ThreadBatchCard batch={batch} board={detail.roomBoard} people={people} disabled={reviewDisabled}
          recovery={activityRecovery(batch.recoveryId)} onRefresh={() => loadDetail(true)} onOpen={openReport}
          renderReturnedSummary={id => {
            const original = timeline.returnedSummaries.get(id);
            return original && renderEntry(original);
          }}
          onInspect={task => panels.inspect(panelOwner, { kind: 'task', taskId: task.id, memberId: task.memberId })} />
      </MarkdownImageRenderer.Provider>
    </MarkdownActions.Provider>;
  }

  function renderEntry(ev: TeamThreadEvent): ReactNode {
    if (!thread) return null;
    const peer = peerInput(ev, people);
    if (peer) return <div key={ev.id} id={'turn-' + ev.id} className="t2-msg t2-msg-user">
      <ThreadInput thread={thread} event={ev} {...peer} cwd={cwd} onOpenFile={onOpenFile} />
    </div>;
    const payload = ev.payload || {};
    const owner = !browseAll && !context.manual && !ev.resolved && activeChatBranch ? transcript.byId.get(ev.id) : undefined;
    const otherBranch = owner && !activeChatBranch?.lineageRounds.includes(owner)
      ? <span className="t2-count-pill">其他支路 · 第 {roundNumbers.get(owner.id)} 轮</span>
      : null;

    if (ev.kind === 'user_message') {
      const taskInput = roomAssignmentInput(thread, ev, people);
      const anchor = (payload.from || payload.quoted) as { roundId?: string; answerEventId?: string } | undefined;
      const parentAnswerId = (anchor && typeof anchor.answerEventId === 'string' && anchor.answerEventId)
        || (typeof payload.parentAnswerEventId === 'string' ? payload.parentAnswerEventId : '');
      const answer = parentAnswerId ? eventsById.get(parentAnswerId) : undefined;
      const parentQuestionId = (anchor && typeof anchor.roundId === 'string' && anchor.roundId)
        || (typeof answer?.payload?.userEventId === 'string' ? answer.payload.userEventId : '');
      const question = parentQuestionId ? eventsById.get(parentQuestionId) : undefined;
      const focusText = typeof payload.focus === 'string' ? payload.focus.trim() : '';
      const prevVisibleAnswerId = prevVisibleAnswerByUserEvent.get(ev.id) || '';
      const isBranchJump = Boolean(answer?.kind === 'agent_turn' && answer.id !== prevVisibleAnswerId);
      const customHistory = Array.isArray(payload.contextAnswerIds) ? payload.contextAnswerIds : null;
      const showSource = Boolean(answer?.kind === 'agent_turn' && (payload.quoted || focusText || (!customHistory && isBranchJump)));
      const source = readableComposerReferences(question?.kind === 'user_message' ? question.content : (thread?.title || ''));
      const badgeLabel = payload.quoted ? '引用原文' : focusText ? '引用内容' : '分支起点';
      const jumpToSource = () => {
        if (!answer) return;
        const targetId = focusText ? answer.id : (question?.id || answer.id);
        visitRound(targetId, focusText || undefined);
      };
      // Adding a teammate must not change the layout of earlier messages.
      const showSender = roomRoot ? !!payload.automation
        : thread.kind === 'worker' || thread.kind === 'orchestrator' || children.length > 0;
      return (
        <div
          key={ev.id}
          id={'turn-' + ev.id}
          className="t2-msg t2-msg-user"
        >
          {payload.boardCardId ? <BoardContinuation event={ev} transcript={transcript} onLocate={visitRound} />
            : customHistory && <RoundHistorySource ids={customHistory} transcript={transcript} onLocate={visitRound} />}
          {showSource && (
            <button type="button" className="t2-msg-source"
              title={focusText ? `定位引用位置 · ${focusText}` : `定位${badgeLabel} · ${source || '本轮提问'}`}
              onClick={jumpToSource}>
              {payload.quoted || focusText ? <Quote size={13} /> : <BranchIcon size={13} />}
              <span>{badgeLabel}</span>
              <strong>{source}</strong>
              {focusText && <span>· {focusText}</span>}
            </button>
          )}
          <ThreadInput thread={thread} event={ev} cwd={cwd} onOpenFile={onOpenFile}
            requirements={taskInput?.requirements ?? (assignment?.messageId === ev.id ? assignment.requirements : undefined)}
            text={taskInput?.text ?? (assignment?.messageId === ev.id ? assignment.text : ev.content)}
            sender={taskInput?.sender ?? (showSender ? userSender(ev) : undefined)} />
        </div>
      );
    }

    if (ev.kind === 'agent_turn') {
      const streaming = Boolean(payload.streaming);
      const thinking = typeof payload.thinking === 'string' ? payload.thinking : '';
      const { processSteps: steps, trailingText: answer } = ev === replyingTurn && replyingParts ? replyingParts : answerParts(ev);
      const turnStop = !payload.error && (payload.stopped ? 'stopped' : payload.interrupted ? 'interrupted' : undefined);
      const isErrorTurn = Boolean(payload.error || turnStop);
      const toolCalls = threadToolCalls(payload.toolCalls);
      const isInlineFailure = ev.id === inlineFailureTurnId;
      // A stopped run may already have produced Markdown. Keep it out of the
      // notice title, including when there is no separate failure message.
      const showFailureCard = isErrorTurn || isInlineFailure;
      const diagnostic = isInlineFailure ? thread?.lastError : undefined;
      const partialAnswer = turnStop && payload.hasAnswer === true && answer.trim() !== diagnostic?.trim();
      const turnTodo = todoDetailsFromPayload(payload.todos) || (streaming && todoTurnId === ev.id ? threadTodo.current : null);
      const waiting = streaming && waitingForDecision(ev);
      const activity = visibleRoomTraceSteps(steps, thinking, toolCalls, streaming, Boolean(answer.trim()), Boolean(turnTodo));
      const hasTrace = activity.length > 0;
      // A live engine step replaces the local request acknowledgement at its
      // chronological position. Idle compactions have no running turn to watch.
      const notice = threadContextControl.notice;
      const showNotice = notice?.answerId === ev.id && !(Array.isArray(payload.steps) &&
        payload.steps.slice(notice.previousSteps).some(step => step?.kind === 'compaction' && step.manual));
      const complete = ev.resolved && !isInlineFailure && !waiting && answerStatus(ev, answer) === 'answered';
      const planId = roomRoot && typeof payload.roomSummaryPlanId === 'string' ? payload.roomSummaryPlanId : '';
      const batch = planId ? timeline.batches.get(planId) : undefined;
      const report = roomRoot && (planId || payload.trigger === 'room_summary');
      const grouped = timeline.summaries.has(ev.id);
      const review = report && !grouped && roomReviewForTurn(ev, detail?.roomBoard);
      const heading = (batch?.number ? '第 ' + batch.number + ' 批汇总' : '本轮汇总')
        + (timeline.returnedSummaries.has(ev.id) ? '（已退回）' : '');
      const round = transcript.byId.get(ev.id);
      const canControl = !executionRecord && !groupMerged && !waiting && isRunning &&
        round?.turnId === ev.id && round.status === 'running';
      const authorLine = <ThreadTurnHeader disabled={!!busyAction || sending} steering={reply.steer === ev.id}
        onSteer={canControl && !lockContext ? () => pickBranch(ev.id) : undefined}
        onStop={canControl ? () => void handleStop(ev.id) : undefined}>
        <ThreadMessageAuthor engineId={thread.engineId}
          name={report ? '项目经理 · ' + heading : authorName} subject={grouped || timeline.summariesAfterReports.has(ev.id) ? undefined : batch?.title} avatarId={roomFace ?? author?.avatarId}
          time={streaming ? undefined : ev.createdAt} attempts={timeline.attempts.get(ev.id)} />
      </ThreadTurnHeader>;
      const trace = hasTrace && (
        <div id={'turn-trace-' + ev.id}>
          <MarkdownActions.Provider value={threadMarkdown}>
            <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
              <DirectSubagentScope items={views.items} onSelect={id => panels.openAgent(threadId, id)}
                sessionId={typeof payload.engineSessionId === 'string' && payload.engineSessionId || views.singleSessionId}>
                <TeamWorkstreamBlock
                  stageOwner={transcriptVisible && streaming
                    ? { ownerKey: 'thread:' + ev.threadId, turnId: ev.id } : undefined}
                  steps={steps}
                  thinking={thinking}
                  toolCalls={toolCalls}
                  isStreaming={streaming && !waiting}
                  hasTaskSummary={Boolean(turnTodo)}
                  hasText={Boolean(answer.trim())}
                  cwd={cwd}
                  durationMs={typeof payload.durationMs === 'number' ? payload.durationMs : undefined}
                  summarize={complete}
                />
              </DirectSubagentScope>
            </MarkdownImageRenderer.Provider>
          </MarkdownActions.Provider>
        </div>
      );
      const inlineHistory = hasTrace && complete && !streaming && !!answer.trim();

      return (
        <ConversationReply key={ev.id} id={'turn-' + ev.id} className="t2-msg t2-msg-agent" bodyClassName="t2-msg-agent-body"
          author={inlineHistory ? <div className="thread-reply-heading">{authorLine}{trace}</div> : authorLine}
          live={streaming}
          todo={turnTodo}
          onOpenHistory={openTodoHistory}
          process={!inlineHistory && trace}
          changes={<ThreadTurnChanges event={ev} cwd={fileRoot} diffFiles={diff?.files}
              onOpenInStudio={!streaming && studio && ev.threadId === threadId ? (path, patch) => {
                setStudioChange({root: studio.cwd, threadId, path, patch});
                switchTab('code');
              } : undefined}
              onOpenFile={studio ? onOpenFile : undefined}
              onOpenDiff={path => { setSelectedDiffFile(path); switchTab('diff'); }} />}
          footer={<>
            {attachedApproval === ev.id && <TranscriptApproval.Consumer>{card => card}</TranscriptApproval.Consumer>}
            {timeline.plansByAnswer.get(ev.id)?.map(plan => renderEntry(plan))}
            {review && <RoomReviewCard {...review} batch={batch} roomId={thread.id} board={detail?.roomBoard} people={people}
              disabled={reviewDisabled}
              onRefresh={() => loadDetail(true)} />}
            {ev.resolved && !streaming && !waiting && thread && (
              <ThreadAnswerActions event={ev} running={isRunning}
                payload={payload} engineId={thread.engineId}
                durationInHistory={hasTrace}
                answer={complete ? answer : undefined}
                onRequests={() => inspectTurnRequests(ev)}
                onBranch={!lockContext && !groupMerged && round?.canContinue && round.turnId === ev.id
                  ? () => pickBranch(ev.id) : undefined}
                onDelete={executionRecord || isRunning || groupMerged ? undefined : () => void handleDeleteRound(ev)}
              />
            )}
            {showNotice && <ThreadCompaction manual status={notice.status} detail={notice.detail} />}
          </>}>
          {(!showFailureCard || partialAnswer) && answer.trim() && (
            <div className="t2-msg-markdown">
              <MarkdownActions.Provider value={threadMarkdown}>
                <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
                  <ReplyMarkdown streaming={streaming} deliveryRecord={executionRecord}>{answer}</ReplyMarkdown>
                </MarkdownImageRenderer.Provider>
              </MarkdownActions.Provider>
            </div>
          )}
          {showFailureCard && (
            <ThreadErrorNotice
              role={turnStop === 'stopped' ? 'status' : 'alert'}
              id={isInlineFailure ? 'turn-error-' + ev.id : undefined}
              substate={turnStop || (isInlineFailure ? thread?.internalSubstate : 'failed')}
              message={diagnostic || (partialAnswer ? undefined : answer)}
              actions={isInlineFailure && retryAction}
            />
          )}
        </ConversationReply>
      );
    }

    if (ev.kind === 'plan_proposal') {
      return <ThreadPlanDecision key={ev.id} leader={thread} members={children} event={ev} otherBranch={otherBranch} {...manualPlan.editor(ev.id)}
        batch={timeline.batches.get(ev.id)?.number}
        roomBoard={detail?.roomBoard} ended={endedPlans}
        onInspectTask={roomRoot ? task => panels.inspect(panelOwner, { kind: 'task', taskId: task.id, memberId: task.memberId }) : undefined}
        onCancel={roomRoot && manualPlan.pending === ev.id ? () => void editRoomPlan(ev.id) : undefined}
        busyAction={planBusyAction} onApprove={handleApprovePlan} />;
    }

    if (ev.kind === 'permission_request') {
      return <ThreadPermissionDecision key={ev.id} event={ev} otherBranch={otherBranch}
        busyAction={busyAction} onResolve={handleResolvePermission} />;
    }

    if (ev.kind === 'escalation') return questionDecision(ev, otherBranch);

    if (ev.kind === 'child_receipt') {
      const group = timeline.activities.get(ev.id);
      return group ? renderActivity(ev.id, group) : null;
    }

    // system_notice
    if (showFailure && ev.id === duplicateThreadError(thread, events)) return null;
    const delivery = roomRoot && payload.batchId === ev.id &&
      detail?.deliveryBatches?.find(batch => batch.roomId === threadId && batch.batchId === ev.id);
    if (delivery) {
      return <ReplyCard key={ev.id} id={'turn-' + ev.id} className="t2-system-notice-card">
        <ReplyCardHeader icon={<Info />} meta={<time>{formatRelativeTime(ev.createdAt)}</time>}
          actions={<button type="button" className="reply-card-action" onClick={() => openDeliveryBatch(ev.id)}>
            查看本批
          </button>}>自动交付 · {deliveryStageLabel(delivery)}</ReplyCardHeader>
        <div className="reply-card-body t2-system-notice-text">{ev.content}</div>
      </ReplyCard>;
    }
    const reviewVerdict = typeof payload.reviewVerdict === 'string' ? payload.reviewVerdict : '';
    if (reviewVerdict) {
      const notesCount = typeof payload.notesCount === 'number' && Number.isFinite(payload.notesCount) ? payload.notesCount : 0;
      const legacyMatch = ev.content.match(/^\[AI 审查(?:\s*·\s*([^\]]+))?\]\s*[^：:]*[：:]\s*([\s\S]*)$/);
      const reviewerName = (typeof payload.reviewerName === 'string' && payload.reviewerName.trim())
        || legacyMatch?.[1]?.trim()
        || '';
      const reviewBody = (typeof payload.summary === 'string' && payload.summary.trim())
        || legacyMatch?.[2]?.trim()
        || ev.content;
      const verdictLabel = reviewVerdict === 'approved'
        ? '审查通过'
        : reviewVerdict === 'changes_requested'
          ? '建议修改'
          : '已批注';
      const tone = reviewVerdict === 'approved' ? 'success' : reviewVerdict === 'changes_requested' ? 'warning' : 'info';
      return (
        <ReplyCard key={ev.id} id={'turn-' + ev.id} className="t2-review-notice" tone={tone}>
          <ReplyCardHeader icon={tone === 'success' ? <CheckCircle2 /> : <Sparkles />}
            actions={notesCount > 0 && (
              <button type="button" className="reply-card-action" onClick={() => switchTab('diff')}>
                {notesCount} 条批注
              </button>
            )}>
            AI 代码初审 · {verdictLabel}
            <span className="t2-review-notice-meta">
              {reviewerName} <time>{formatRelativeTime(ev.createdAt)}</time>
            </span>
          </ReplyCardHeader>
          {reviewBody && (
            <div className="reply-card-body t2-review-notice-body">
              <Markdown>{reviewBody}</Markdown>
            </div>
          )}
        </ReplyCard>
      );
    }

    const isLongNotice = ev.content.length > 120 || ev.content.includes('\n');
    if (isLongNotice) return (
      <ReplyCard key={ev.id} className="t2-system-notice-card">
        <ReplyCardHeader icon={<Info />} meta={<time>{formatRelativeTime(ev.createdAt)}</time>}>系统通知</ReplyCardHeader>
        <div className="reply-card-body t2-system-notice-text">{ev.content}</div>
      </ReplyCard>
    );
    return (
      <div key={ev.id} className="t2-system-notice">
        <span className="t2-system-notice-text">{ev.content}</span>
        <time className="t2-system-notice-time">{formatRelativeTime(ev.createdAt)}</time>
      </div>
    );
  }

  if (loading && !thread) {
    return (
      <div className="t2-thread-page" aria-busy="true">
        <PageLoading onRetry={() => void loadDetail()}>正在打开对话…</PageLoading>
      </div>
    );
  }

  if (!thread) {
    return (
      <div className="t2-page thread-unavailable">
        {loadFailure ? <ReplyNotice role="alert" details={loadFailure} detailsLabel="查看错误详情"
          actions={<button type="button" className="reply-card-action is-primary" onClick={() => void loadDetail()}>
            <RefreshCw aria-hidden />重新读取
          </button>}>
          暂时无法打开对话
        </ReplyNotice> : <div className="t2-empty-state">
          <h2>未找到对话</h2>
          <p>请返回项目选择其他对话。</p>
        </div>}
        <div className="t2-empty-actions">
          <button type="button" className="secondary-button t2-btn" onClick={() => onNavigate({ view: 'inbox', cwd })}>
            返回项目
          </button>
        </div>
      </div>
    );
  }

  const fileRoot = studio?.cwd || detail?.runtimeLocation?.cwd || cwd;
  const threadTerminal: ComponentProps<typeof TeamThreadTerminal> = {
    thread,
    worktreeSetup,
    onOpenFile: onOpenFile ? path => onOpenFile(path, fileRoot) : undefined,
    onOpenUrl(url) {
      void (async () => {
        const raw = String(url || '').trim();
        if (!raw) return;
        try {
          const settings = await window.piApi.browserAdvancedSettings?.();
          const local = isLocalBrowserUrl(raw);
          const target = (local ? settings?.localLinkOpenTarget : settings?.webLinkOpenTarget) === 'system'
            ? 'system'
            : 'workbench';
          if (target === 'system') {
            await (window.piApi.openLink?.(raw, 'external') ?? window.piApi.openExternal?.(raw));
            return;
          }
          await window.piApi.openToolWindow?.({
            kind: 'browser',
            url: raw,
            background: Boolean(settings?.openLinksInBackground),
          });
        } catch {
          await window.piApi.openExternal?.(raw);
        }
      })();
    },
    onSendToChat: executionRecord || groupMerged || memberAccess.reason || sendPaused || editingTasks ? undefined : (text, submit) => {
      switchTab('chat');
      if (submit) {
        const skip = memorySkip(memoryDraftScope(thread));
        void window.piApi.teamThreadSend(thread.id, { content: text, ...memberMessageTarget(thread, memberAccess.taskId),
          ...(roomChat && { roomChat: true }), ...(skip && { skipProjectMemory: true }) })
          .then(() => { skip?.clear(); return loadDetail(true); })
          .catch((cause) => toast.error(errorText(cause)));
      } else {
        setInputText((prev) => (prev ? `${prev}\n\n${text}` : text));
      }
    },
    onOpenSettings: onOpenSettings ? () => onOpenSettings('terminal') : undefined,
  };
  const studioDiff = studio?.kind === 'worktree' && diff?.threadId === thread.id && diff.worktreeId === thread.worktreeId
    ? diff : undefined;
  const pathNumbers = contextNumbers(transcript, context.ids);
  const branchBar = activeChatBranch && !context.manual && (
    <nav className="t2-chat-branch-bar" aria-label="续聊路径">
      <div className="t2-chat-branch-info">
        <BranchIcon size={13} aria-hidden="true" />
        <span>续聊路径 · {activeChatBranch.lineageRounds.length}/{activeChatBranch.totalRounds} 轮</span>
      </div>
      <div className="round-path-links">
        {pathNumbers.map((n, i) => {
          const r = transcript.rounds[n - 1];
          if (pathNumbers.length > 6 && i >= 1 && i < pathNumbers.length - 4) {
            return i === 1 ? <span key="more">…</span> : null;
          }
          return <button type="button" key={r.id} title={roundTitle(r.prompt)}
            onClick={() => visitRound(r.id)}>#{n}</button>;
        })}
      </div>
      {otherBranchApproval ?
        <button type="button" className="t2-chat-branch-all" onClick={approval.reveal}>其他支路待授权</button>
        : activeChatBranch.lineageRounds.length < activeChatBranch.totalRounds &&
        <button type="button" className="t2-chat-branch-all"
          onClick={() => { setBrowseAll(!browseAll); setPinned(true); }}>
          {browseAll ? '只看当前支路' : '显示全部 ' + activeChatBranch.totalRounds + ' 轮'}
        </button>}
      <button type="button" className="t2-chat-branch-all" onClick={() => pickBranch('')}
        title="恢复默认续聊路径" aria-label="恢复默认续聊路径"><X size={14} /></button>
    </nav>
  );
  const isTurnActive = isRunning || thread.internalSubstate === 'awaiting_permission';
  const roomWelcome = roomRoot && !events.length && !thread.lastError && thread.internalSubstate === 'draft';
  const canChooseLeader = roomWelcome && children.every(member => member.internalSubstate === 'waiting_task');
  const roomControls = roomRoot && thread.displayState !== 'settled'
    ? { thread, bots: Object.values(botsById), onChanged: async () => { await loadDetail(true); } }
    : null;
  const roomBusy = hasOpenTasks || activeDelivery ? '本批任务结束后可以添加成员'
    : planBusyAction
      ? '请等待项目经理完成当前操作' : undefined;
  const canAssign = !!roomControls && !roomBusy && !manualPlan.decision;
  const modelPicker = <ThreadModelPicker locked cwd={cwd} label="切换模型"
    disabled={busyAction === 'discard'}
    deferredNotice={isTurnActive ? '当前回复不受影响，切换后从下一轮生效' : undefined}
    executors={[{ value: thread.engineId, engineId: thread.engineId, avatarId: roomFace,
      label: currentBot?.name || ENGINE_META[thread.engineId]?.shortName || thread.engineId,
      preset: currentBot?.engineModel, presetReasoning: currentBot?.engineReasoning, roleDefaults: currentBot?.runtimeOverrides,
      remote: !!thread.executionHostId && thread.executionHostId !== 'local' }]}
    value={{ actor: thread.engineId, model: thread.model || '', reasoning: thread.reasoning }}
    onChange={async next => {
      if (next.model === thread.model && next.reasoning === thread.reasoning) return;
      const updated = await window.piApi.teamThreadUpdate(thread.id, { model: next.model, reasoning: next.reasoning });
      setDetail(prev => prev ? { ...prev, thread: updated } : prev);
      if (isTurnActive) {
        toast.info('已切换模型，当前回复不受影响，将在下一轮生效');
      }
    }} />;
  const contextUsage = thread.engineId === 'pi-studio' ? {
    sessionId: threadContextControl.sessionId,
    usage: threadContextControl.usage,
    policy: threadContextControl.policy,
    latestTrace: threadContextControl.latestTrace,
    compacting: threadContextControl.compacting || engineCompacting,
    disabled: !threadContextControl.canCompact || !contextTurn,
    onCompact: () => {
      if (contextTurn) void threadContextControl.compact(contextTurn.id,
        Array.isArray(contextTurn.payload.steps) ? contextTurn.payload.steps.length : 0);
    },
    onOpenPolicySettings: onOpenSettings ? () => onOpenSettings('harness') : undefined,
  } : undefined;
  const composerDelivery = roomRoot && !composerRunning && !planning && !batchBusy &&
    typeof window.piApi.teamDeliveryPreview === 'function' && typeof window.piApi.teamDeliveryStart === 'function' &&
    typeof window.piApi.teamDeliveryDismiss === 'function'
    ? { disabled: !canAssign, prepare: prepareDelivery } : undefined;
  const titleEditor = renameTitle !== undefined && thread.id === threadId && (
    <input aria-label={roomRoot ? '编辑工作空间名称' : '编辑对话标题'} className="t2-title-input"
      defaultValue={renameTitle} autoFocus autoComplete="off"
      onFocus={e => { renameComposingRef.current = false; e.currentTarget.select(); }}
      onCompositionStart={() => { renameComposingRef.current = true; }}
      onCompositionEnd={() => { renameComposingRef.current = false; }}
      onBlur={e => void handleCommitRename(e.currentTarget.value)}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.stopPropagation();
        if (renameComposingRef.current || isComposingKey(e.nativeEvent)) return;
        e.preventDefault();
        if (e.key === 'Enter') e.currentTarget.blur();
        else setRenameTitle(undefined);
      }}
    />
  );
  const headerLeft = (
    <>
      {parentThread && (
        <button
          type="button"
          className="t2-breadcrumb-btn"
          title={`返回父线程：${parentThread.title}`}
          onClick={returnToParent}
        >
          <ArrowLeft size={13} />
          <span>{parentThread.title}</span>
        </button>
      )}

      {!headerSlots && titleEditor}
    </>
  );

  const nameLocked = groupMerged || !!busyAction;
  const leadName = manualPlan.taskBoard ? projectManagerLabel(roomRoot ? currentBot?.name : undefined)
    : authorName || ENGINE_META[thread.engineId]?.shortName || thread.engineId || '成员';
  const { members, workers } = splitThreadChildren(thread, children, manualPlan.taskBoard);
  const inspectionPath = panels.tabs[panelOwner]?.path;
  const renderWorker = (id: string, onBack: () => void, batchId?: string) => detail && <ExecutionInspection key={id}
    detail={detail} people={people} panels={panels} owner={panelOwner} onOpenFile={onOpenFile}
    onAsk={askManager} target={{ kind: 'execution', threadId: id, batchId }} onBack={onBack} />;
  const moreItems: MenuAction[] = [];
  if (roomRoot || allMembers.length) moreItems.push({ label: '团队调用记录', icon: Activity, run: openTeamCalls });
  if (roomRoot || allMembers.length || blackboard.length) moreItems.push({ label: '共享产物', icon: Layers3, run: openArtifacts });
  if (detail?.removedMembers?.length) moreItems.push({ label: '已移除成员', icon: History,
    run: () => pastMembers ? activatePanelTab('已移除成员') : setPastMembers(true) });
  if (!roomMember && !groupParent) {
    moreItems.push({ label: roomRoot ? '重命名工作空间' : '重命名对话', icon: Pencil, disabled: nameLocked,
      dividerBefore: !!moreItems.length, run: () => setRenameTitle(thread.title) });
    if (!thread.roomId) moreItems.push({ label: 'AI 命名', icon: Sparkles, disabled: nameLocked, run: () => void handleAutoTitle() });
    if (canArchive) moreItems.push({ label: roomRoot ? '归档工作空间' : '归档对话', icon: Archive, run: () => void handleArchive() });
    moreItems.push({ label: roomRoot ? '删除工作空间' : children.length ? '删除整组线程' : '删除对话',
      icon: Trash2, destructive: true, dividerBefore: true, run: () => void handleDelete() });
  }
  function memberAction(member: TeamThread, action: RosterAction) {
    if (action === 'stop') {
      const remote = isRemoteThread(member);
      const answer = remote ? member.remote?.pending?.answerEventId
        : member.id === threadId && runningTurns.length === 1 ? runningTurns[0].turnId : undefined;
      if (!answer && (remote || (member.id === threadId && roomRoot))) return;
      void handleStop(answer, member);
      return;
    }
    chooseConversation(member.id);
    panels.open(member.id, action);
  }
  const discard = thread.worktreeId && !thread.groupReview && !groupMerged && !isRunning && !busyAction
    ? () => void handleDiscardWorktree() : undefined;
  const changeTools = (
    <ThreadChangeToolbar thread={thread} detail={detail} active={activeTab === 'diff'} onDiscard={discard}>
      {!groupMerged && hasDiffChanges && (
        <>
          {worktreeSetup?.trusted && worktreeSetup.config.verifyCommand && <button
            type="button"
            className={`icon-button t2-corner-btn${thread.verifyStatus === 'passed' ? ' is-passed' : thread.verifyStatus === 'failed' ? ' is-failed' : ''}`}
            disabled={Boolean(busyAction)}
            aria-label={busyAction === 'verify' ? '正在验证' : '运行验证'}
            title={busyAction === 'verify'
              ? '正在运行验证命令…'
              : thread.verifyStatus === 'passed'
                ? '验证已通过（点击重新验证）'
                : thread.verifyStatus === 'failed'
                  ? '验证未通过（点击重新验证）'
                  : '在当前线程环境运行验证命令'}
            onClick={() => void handleVerify()}
          >
            {busyAction === 'verify' ? (
              <LoadingIndicator size={14} />
            ) : thread.verifyStatus === 'passed' ? (
              <CheckCircle2 size={14} />
            ) : thread.verifyStatus === 'failed' ? (
              <XCircle size={14} />
            ) : (
              <Play size={14} />
            )}
          </button>}

          <button
            type="button"
            className={`icon-button t2-corner-btn${busyAction === 'review' ? ' is-busy' : ''}`}
            disabled={!reviewProgress?.active && (Boolean(busyAction) || isRunning)}
            aria-label={reviewProgress?.active ? '定位正在进行的 AI 审查' : 'AI 审查'}
            title={reviewProgress?.active ? '查看审查进度' : 'AI 代码初审'}
            onClick={() => reviewProgress?.active ? locateReview(reviewProgress.reviewId) : void handleAutoReview()}
          >
            {busyAction === 'review' || reviewProgress?.active ? (
              <LoadingIndicator size={14} />
            ) : (
              <Sparkles size={14} />
            )}
          </button>

          {!thread.groupReview && thread.displayState !== 'settled' &&
            (!roomMember || (parent && parent.thread.id === thread.parentThreadId && !parent.parallelCandidate)) && (
            <div className="t2-delivery-wrap" ref={deliveryRef}>
              <button
                type="button"
                className="icon-button t2-corner-btn"
                aria-label="交付变更"
                aria-expanded={deliveryMenuOpen}
                title={waitingForPatch ? '正在读取完整变更…' : busyAction === 'deliver' ? '正在交付变更…' : '交付变更'}
                disabled={Boolean(busyAction) || isRunning || waitingForPatch}
                onClick={() => setDeliveryMenuOpen((v) => !v)}
              >
                {busyAction === 'deliver' || waitingForPatch ? (
                  <LoadingIndicator size={14} />
                ) : (
                  <GitMerge size={14} />
                )}
              </button>
              {deliveryMenuOpen && (
                <div className="t2-popover t2-delivery-popover" role="menu" aria-label="交付方式">
                  {([
                    { mode: 'merge', Icon: GitMerge },
                    { mode: 'apply', Icon: FileDiff },
                    { mode: 'pr', Icon: GitPullRequest },
                  ] as const).filter(({ mode }) => !roomMember || mode === 'apply').map(({ mode, Icon }) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitem"
                      className="t2-pop-item"
                      onClick={() => void handleDeliver(mode)}
                    >
                      <Icon size={13} aria-hidden="true" />
                      <span>{roomMember ? '合回工作空间' : DELIVERY_LABEL[mode]}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

    </ThreadChangeToolbar>
  );
  const headerRight = (
    <>
      <button type="button" className="icon-button t2-summary-trigger" aria-label="摘要"
        title={panels.summaryActive ? '收起摘要' : panels.canPreview ? '摘要速览' : '查看摘要'}
        aria-expanded={panels.summaryActive || !!panels.anchor} aria-haspopup={panels.canPreview ? 'dialog' : undefined}
        onClick={event => panels.toggle(event.currentTarget)}><SummaryIcon aria-hidden /></button>
      {moreItems.length > 0 && <button type="button" className="icon-button" aria-label="更多线程操作"
        title={roomRoot ? '更多工作空间操作' : '更多对话操作'} aria-haspopup="menu" aria-expanded={!!moreAnchor}
        onClick={event => setMoreAnchor(moreAnchor ? null : event.currentTarget)}>
        <MoreHorizontal aria-hidden />
      </button>}
      {moreAnchor && <ActionMenu anchor={moreAnchor} placement="below" align="end"
        label={roomRoot ? '工作空间操作' : '对话操作'} className="thread-workspace-menu"
        items={moreItems} onClose={() => setMoreAnchor(null)} />}
    </>
  );

  return (
    <ThreadMemoryScope thread={thread} active={thread.id === threadId && !views.member}
      pending={detail?.memoryPending} roleAvatarId={roomFace ?? author?.avatarId}
      onLocate={visitRound}>
    <div className="t2-thread-page">
      {roomRoot && delivery?.roomId === threadId && delivery.open && <TeamDeliveryDialog key={threadId}
        roomId={threadId} initialDraft={delivery.draft}
        onClose={draft => setDelivery({ ...delivery, draft, open: false })}
        onManual={draft => void convertDelivery(draft)}
        onStarted={batch => {
          if (delivery.fromComposer && input.text === delivery.composerText) setInputText('');
          setDelivery(undefined);
          setPickedTurns(null);
          setPlanningIn(undefined);
          openDeliveryBatch(batch.batchId);
          void loadDetail(true);
        }} />}
      {headerSlots ? (
        <>
          {titleEditor && headerSlots.titleEditor && createPortal(titleEditor, headerSlots.titleEditor)}
          {headerSlots.left && createPortal(headerLeft, headerSlots.left)}
          {headerSlots.right && createPortal(headerRight, headerSlots.right)}
        </>
      ) : (
        <header className="t2-thread-header">
          <div className="t2-thread-header-left">{headerLeft}</div>
          <div className="t2-thread-header-right">{headerRight}</div>
        </header>
      )}

      {/* The rail unmounts in Settings. Keep invitation drafts with their thread. */}
      {roomControls && inviting && <RoomPickerDialog {...roomControls} members={children}
        title="添加成员" onClose={() => setInviting(false)} />}
      {views.hasRoster && headerSlots?.teamRail && createPortal(
        <ThreadRoster key={thread.id} taskBoard={manualPlan.taskBoard} manualAssignment={editingTasks}
          thread={thread} leadName={leadName} members={members} people={people}
          deliveryActive={!!activeDelivery} managerAnswer={roomRoot && runningTurns.length === 1}
          invite={roomControls && <RoomInviteButton open={inviting} onOpen={() => setInviting(true)} disabledReason={roomBusy} />}
          bots={botsById} proposed={manualPlan.proposed} selectedId={views.selectedId}
          onChoose={chooseConversation} onReview={visitRound} onEdit={editProposedMember} roomBoard={detail?.roomBoard} readOnly={executionRecord}
          onAction={memberAction} onRefresh={() => loadDetail(true)}
          onRelay={() => void window.piApi.teamThreadContinueRelay(thread.id).then(() => loadDetail(true))
            .catch(error => toast.error(errorText(error)))} />, headerSlots.teamRail)}
      <div className="t2-thread-body" data-view={activeTab}>
        <WorkspaceSurface thread={thread} members={children} people={people} tab={activeTab} views={views} client={boardClient}
          boardSummary={(board, onOpenCard) => <ThreadPanels panels={panels} owner={'board:' + threadId}
            scope="board" board={board} onOpenCard={onOpenCard} thread={thread} detail={detail} people={people}
            cwd={cwd} transcript={transcript} todo={threadTodo} onMember={openMemberTask} onTeam={openTeamCalls}
            onOpenFile={onOpenFile} onLocate={visitRound} />}
          renderRound={card => <BoardThreadRound key={card.id} card={card} people={people} root={thread} onMember={openMemberTask}
            renderDecision={renderEntry} onOpenFile={onOpenFile}
            onOpenHistory={() => {
              const id = card.source?.threadId || threadId;
              chooseConversation(id);
              panels.open(id, 'todo', 'history');
            }} onInspectRequests={inspectTurnRequests}
            onOpenDiff={id => id === thread.id ? switchTab('diff') : openChildThread(id, 'diff')} />}
          onBoard={() => { views.openBoard(); switchTab('board'); }} onMember={openMemberTask}
          onDelivery={canAssign && !manualPlan.pending ? openDeliveryDraft : undefined}
          onLeaderEvent={visitRound} onPlan={canAssign && !manualPlan.pending ? openManualDraft : undefined}>
        <div className="t2-thread-stage">
          {(groupParent || (groupMerged && !groupReviewOpen && !views.tasks)) && (
            <div className="t2-context-nav">
              <button type="button" className="secondary-button collab-toggle"
                onClick={() => onNavigate({ view: 'thread', cwd, threadId: groupParent || thread.id, tab: 'diff' })}>
                <GitMerge size={14} />整组验收
              </button>
            </div>
          )}
          {activeTab === 'diff' && !views.remoteThread && !manualPlan.available &&
            (thread.worktreeId || hasDiffChanges) && changeTools}
          {views.tasks && <ThreadTaskBoard thread={thread} members={children} people={people} bots={botsById}
            locateTrial={trialTarget}
            deliveries={detail?.deliveryBatches} onInspect={target => panels.inspect(panelOwner, target)}
            events={events} onSummary={visitRound} onRefresh={() => loadDetail(true)}
            roomBoard={detail?.roomBoard} pendingId={manualPlan.pending} onPlan={canAssign || hasOpenTasks ? editRoomPlan : undefined}
            onPlanWithLead={canAssign && supportsPlanning(thread.engineId) ? planWithLead : undefined}
            onIntegrate={id => openChildThread(id, 'diff')}
            proposal={manualPlan.proposed} manualAssignment={editingTasks} onEdit={editProposedMember} onLeader={() => chooseConversation(threadId)}
            onArtifacts={!roomRoot || blackboard.length || detail?.roomBoard?.tasks.some(t => t.status === 'done')
              ? openArtifacts : undefined} onReview={() => switchTab('diff')} />}
          {children.length > 0 && <CollaborationWorkspace key={thread.id}
            panels={panels} deliveryActive={!!activeDelivery} selectedId={views.reading.depth ? undefined : views.member?.id} reviewing={groupReviewOpen}
            taskAnswerId={taskTarget?.memberId === views.member?.id ? taskTarget?.answerId : undefined}
            taskId={taskTarget?.memberId === views.member?.id ? taskTarget?.taskId : undefined}
            onTaskLocated={node => {
              setTaskTarget(undefined);
              if (node) flashJumpTarget(node);
            }}
            thread={thread} members={children} people={people}
            onOpenHistory={() => panels.open(panelOwner, 'todo', 'history')} onInspectRequests={inspectTurnRequests}
            environment={<TeamDiffEnvironment thread={thread} diff={null} worktreeSetup={worktreeSetup}
              onRefreshSetup={loadMetaResources} scriptsOnly />}
            onOpenFile={onOpenFile} onMemberDiff={id => { setDockOpen?.(false); openChildThread(id, 'diff'); }} onMember={chooseConversation}
            onReview={open => switchTab(open ? 'diff' : 'chat')} onChanged={() => void loadDetail(true)} />}
          {activeTab === 'code' || (activeTab === 'diff' && views.remoteThread) ? (
            !studio ? (
              <div className="t2-empty-state">
                {location.kind === 'remote' ? <>
                  <h2>当前对话在远端运行</h2>
                  {views.remoteThread?.remote && <p>{views.remoteThread.remote.target.hostName} · {views.remoteThread.remote.target.workdir}</p>}
                  <p>{activeTab === 'diff' ? '此成员没有本地变更。' : '开发视图仅支持本机项目。'}可以打开远程终端，或返回对话。</p>
                </> : <>
                  <h2>无法打开对话工作树</h2>
                  <p>未能确认原工作目录。请检查目录是否仍在，或重新连接所在磁盘。</p>
                </>}
                <div className="t2-empty-actions">
                  <button type="button" className="secondary-button t2-btn" onClick={() => switchTab('chat')}>回到对话</button>
                  {location.kind === 'remote' && <button type="button" className="primary-button t2-btn"
                    onClick={() => void openRemoteThreadTerminal(views.remoteThread || thread)
                      .catch(cause => toast.error(errorText(cause)))}>打开远程终端</button>}
                  {location.kind === 'missing' && <button type="button" className="primary-button t2-btn" disabled={loading}
                    onClick={() => { void loadDetail(); void loadDiff(true); }}>重新检查</button>}
                </div>
              </div>
            ) : (
              <Suspense fallback={<PageLoading>正在打开开发…</PageLoading>}>
                <DevStudio key={studio.cwd} cwd={studio.cwd} project={cwd} threadId={thread.id}
                  threadTerminal={threadTerminal} terminalRequest={terminalRequest} onTerminalRequestHandled={onTerminalRequestHandled}
                  branch={studio.branch} pendingWorktree={studio.pending} diff={studioDiff}
                  initialChange={studioChange?.root === studio.cwd && studioChange.threadId === thread.id ? studioChange : undefined}
                  onBack={() => switchTab('chat')} onDraft={text => {
                    if (groupMerged) return toast.info('该组已合入，请新建对话继续修改。');
                    if (isRemoteThread(children.find(member => member.id === views.lastId))) {
                      return toast.info('不能将本地开发内容直接带给远程成员。请先切换到本机成员。');
                    }
                    appendThreadReference(views.lastId, text);
                    chooseConversation(views.lastId);
                    if (views.lastId === thread.id) requestAnimationFrame(() => composerRef.current?.focus());
                  }} />
              </Suspense>
            )
          ) : activeTab === 'diff' && !manualPlan.available ? (
            <TeamThreadDiffView
              thread={thread}
              delivery={roomRoot && !thread.worktreeId ? events.at(-1) : undefined}
              onContinue={() => chooseConversation(threadId)}
              diff={diff}
              loading={diffLoading}
              worktreeSetup={worktreeSetup}
              onRefreshSetup={loadMetaResources}
              reviewProgress={reviewProgress}
              reviewResult={reviewResult}
              onLocateReview={locateReview}
              onDismissReviewResult={() => setReviewResult(null)}
              selectedFilePath={selectedDiffFile}
              onSelectFilePath={setSelectedDiffFile}
              onRefreshDiff={() => loadDiff(true)}
              onSubmittedBatch={() => {
                void loadDetail(true);
                switchTab('chat');
              }}
            />
          ) : null}
            <div className="t2-chat-shell" hidden={!transcriptVisible}>
              {branchBar}
              {/* Render the current failure once, following its turn. */}
              <div className="t2-chat-feed-wrap">
                <div className="t2-chat-feed" data-thread-feed={thread.id} role="region" aria-label="对话记录" ref={feedRef}
                  onClickCapture={e => handleThreadDisclosure(e.target, e.currentTarget, setPinned)}
                  onScroll={handleFeedScroll} onWheel={handleFeedWheel}>
                  <div className="t2-chat-feed-inner" ref={feedInnerRef}>
                  {assignment && !assignment.messageId && <div className="t2-msg t2-msg-user">
                    <ThreadInput thread={thread} {...assignment} cwd={cwd} onOpenFile={onOpenFile}
                      sender={people.get(thread.parentThreadId)} />
                  </div>}
                  {visibleEvents.length === 0 && !thread.lastError && !assignment ? (
                    roomWelcome ? (
                      <RoomWelcome controls={canChooseLeader && !roomBusy ? roomControls : null} leaderAvatar={roomFace}
                        members={children} people={people} onCompose={() => composerRef.current?.focus()} />
                    ) : <div className="t2-chat-empty">
                      <TeamBotAvatar id={author?.avatarId} name={authorName} />
                      <p>{groupMerged ? '该组已合入，暂无对话记录' : '从下方发送第一条消息'}</p>
                    </div>
                  ) : (
                    <TranscriptApproval.Provider value={transcriptVisible ? approval.card : null}>
                    <ThreadPanelContent active={transcriptVisible}>
                      {() => timeline.entries.map(event => {
                        const batch = timeline.cards.get(event.id);
                        return batch ? renderBatch(batch) : renderEntry(event);
                      })}
                    </ThreadPanelContent>
                    </TranscriptApproval.Provider>
                  )}
                  {transcriptVisible && <ActivityStageSlot ownerKey={'thread:' + threadId} />}
                  {transcriptVisible && !attachedApproval && approval.card}
                  {reviewProgress?.active && (
                    <ReplyCard className="t2-review-notice" tone="info" role="status" id={'turn-review-' + reviewProgress.reviewId}>
                      <ReplyCardHeader icon={<LoadingIndicator />}>
                        {reviewProgress.detail || '正在审查代码变更…'}
                      </ReplyCardHeader>
                    </ReplyCard>
                  )}
                  {showFailure && !inlineFailureTurnId && !timeline.retryAt && (
                    <ThreadErrorNotice
                      className="t2-thread-banner"
                      role="alert"
                      id={lastTurn ? 'turn-error-' + lastTurn.id : undefined}
                      substate={thread.internalSubstate}
                      message={thread.lastError}
                      actions={retryAction}
                    />
                  )}
                  </div>
                </div>
                <ThreadConversationGuide thread={thread} active={transcriptVisible} transcript={transcript}
                  events={events} visibleEvents={visibleEvents} people={people} roomBoard={detail?.roomBoard} cwd={fileRoot}
                  feedRef={feedRef} browseAll={browseAll} setBrowseAll={setBrowseAll} setPinned={setPinned} />
              </div>

              {!pinnedToBottom && (
                <div className="t2-jump-latest">
                  <JumpToLatestButton onClick={jumpToLatest} />
                </div>
              )}

              {transcriptVisible && deliveryOrigin && <div className="room-progress">
                <span>自动交付的执行记录仅供查看</span>
                <button type="button" className="text-button" onClick={() => void returnToManager()}>回到项目经理</button>
              </div>}
              {transcriptVisible && (batchBusy || sendPaused) && <div className="room-progress">
                <span role="status">{chat.summary ? '汇总完成后可发送' : chat.queued ? '消息排队中，可继续编辑草稿'
                  : activeDelivery ? '本批正在自动交付'
                  : singleTarget ? `合回「${singleTarget.name}」的改动后，任务会自动继续`
                  : mergeTargets.length ? `还有 ${mergeTargets.length} 位成员的改动待合回`
                  : hasOpenTasks ? projectTaskProgress(views.unfinished, detail?.roomBoard) : '本轮对话仍在进行'}
                  {roomChat && !sendPaused && ' · 可继续提问（只读）'}</span>
                {batchBusy && <button type="button" className="text-button"
                  onClick={singleTarget ? () => openChildThread(singleTarget.id, 'diff') : openRoomTasks}>
                  {singleTarget ? '查看变更' : mergeTargets.length ? '查看任务看板' : '查看进度'}
                </button>}
              </div>}
              {transcriptVisible && !groupMerged && !executionRecord && !parkDraft && <ThreadReplyProgress
                turns={liveThreadReplies(timeline.entries, threadId, ev => waitingForDecision(ev) || ev.id === inlineFailureTurnId)}
                cwd={cwd} todoTurnId={todoTurnId} />}
              {transcriptVisible && !groupMerged && !executionRecord && <TeamRichComposer
                className={parkDraft ? 'is-draft-parked' : undefined}
                ref={composerRef}
                scope={`chat:${thread.id}`}
                memoryScope={composerRunning || lockContext ? undefined : memoryDraftScope(thread)}
                cliMemoryThreadId={thread.engineId !== 'pi-studio' && !planning && !context.manual && !reply.from
                  ? thread.id : undefined}
                cliRole={isCliRole(thread, currentBot)}
                cwd={cwd}
                value={input.text}
                onChange={setInputText}
                canSubmit={!draftChangedTask && !sendPaused}
                statusRow={draftChangedTask && !memberAccess.reason && <div className="collab-pane-target">
                  <span role="status">草稿已保留，请确认发送目标</span>
                  <button type="button" className="secondary-button" onClick={() => {
                    setInput(previous => ({ ...previous, taskId: memberAccess.taskId }));
                    composerRef.current?.focus();
                  }}>{memberAccess.taskId ? '补充到当前任务' : '转为追问'}</button>
                </div>}
                ariaLabel="继续对话"
                autoFocus={roomWelcome}
                placeholder={
                  memberAccess.reason || (sendPaused ? '可以先写下问题…' : planning && !composerRunning ? (manualPlan.pending ? '补充分工要求…' : '说明目标，先生成分工计划…')
                    : context.manual ? '发起新一轮对话…' : reply.needsSelection ? (chatBranchTargetId ? '请确认当前支路或重新选择上下文' : '请在目标回答顶部选择「补充本轮」') : composerRunning
                    ? '补充要求或提供更多信息…'
                    : roomChat ? '继续讨论，不会改变当前任务…'
                    : roomWelcome ? '提问或描述你想完成的事…' : '继续对话…')
                }
                disabled={sending || parkDraft || !!memberAccess.reason}
                submitting={sending}
                running={composerRunning}
                streaming={Boolean(replyingParts?.trailingText)}
                contextUsage={contextUsage}
                roundContext={!lockContext && context.answers.length > 0 ? {
                  cwd: fileRoot, context, transcript, disabled: sending, onChange: setPickedTurns,
                  showTarget: Boolean(destination && (activeChatBranch || context.path.size < context.answers.length)),
                } : undefined}
                delivery={composerDelivery}
                tools={roomRoot && !composerRunning && (manualPlan.pending
                  ? <button type="button" className="weave-composer-tool-btn" onClick={() => editProposedMember(manualPlan.proposed?.[0]?.key || '')}>查看分工</button>
                  : planning && <button type="button" className="weave-composer-tool-btn" onClick={() => {
                    setPlanningIn(undefined);
                    composerRef.current?.focus();
                  }}>
                    <X size={13} aria-hidden />取消规划
                  </button>)}
                footerExtra={modelPicker}
                onStop={(!batchBusy || !!reply.steer) && composerRunning && !reply.needsSelection ? () => handleStop(reply.steer) : undefined}
                onSubmit={handleSendMessage}
              />}
            </div>
        </div>

        </WorkspaceSurface>
        {views.workspaceBoard && !views.reading.depth && thread.id === threadId && thread.workspace === cwd &&
          <BoardPending key={thread.id} thread={thread} members={children} people={people}
            decisions={pendingDecisions} reviewId={pendingReview?.eventId} onReview={visitRound} onConversation={chooseConversation} />}
        {detail && inspectionPath && <PanelScopeContext.Provider key={'inspection:' + panelOwner} value={{
          owner: panelOwner, page: 'inspection', visible: true, selected: panels.selected === 'inspection',
        }}>
          <ThreadInspection path={inspectionPath} detail={detail} people={people} panels={panels} owner={panelOwner}
            onClose={() => panels.close(panelOwner, 'inspection')} onOpenFile={onOpenFile}
            onMember={openMemberTask} onSummary={visitRound} onRefresh={() => loadDetail(true)} onPrepare={openDeliveryDraft} onAsk={askManager} />
        </PanelScopeContext.Provider>}
        <ThreadPanels panels={panels} owner={threadId} thread={thread} detail={detail} people={people} threadName={leadName}
          renderWorker={renderWorker} readOnly={executionRecord}
          cwd={studio?.cwd ?? ''} transcript={transcript} todo={threadTodo} changedFiles={diff?.changedFiles}
          runs={views.items} workers={workers} onMember={openMemberTask} onTeam={openTeamCalls} onLocate={visitRound} onOpenFile={onOpenFile}
          onPending={focusHeaderTarget} onReview={() => { setDockOpen?.(false); switchTab('diff'); }}
          onDiscard={discard} />
        {views.tasks && <ThreadPanels key={panelOwner} panels={panels} owner={panelOwner}
          thread={thread} detail={detail} people={people} cwd={studio?.cwd ?? ''} transcript={transcript} todo={threadTodo}
          renderWorker={renderWorker} readOnly={executionRecord} workers={workers} runs={views.items} scope="tasks"
          onMember={openMemberTask} onTeam={openTeamCalls} onLocate={visitRound} onOpenFile={onOpenFile} />}
        {pastMembers && detail?.removedMembers?.length ? <RemovedMemberHistory members={detail.removedMembers}
          people={historyPeople} onClose={() => setPastMembers(false)} /> : null}
        {artifactsOpen && (
          <TeamThreadInspector
            key={thread.id}
            thread={thread}
            children={children}
            blackboard={blackboard}
            events={events}
            roomBoard={detail?.roomBoard}
            people={people}
            onMember={roomRoot ? openMemberTask : undefined}
            onSummary={roomRoot ? visitRound : undefined}
            onClose={() => setArtifactsOpen(false)}
            onRefresh={() => loadDetail(true)}
          />
        )}
      </div>

      {deliveryError?.threadId === thread.id && activeTab === 'diff' &&
        <ActionToast tone="error" message={deliveryError.message} onClose={() => setDeliveryError(undefined)}>
          {pendingTrial && <button type="button" className="text-button"
            onClick={() => { setTrialTarget({ batchId: pendingTrial.id }); openRoomTasks(); }}>定位并行试做</button>}
        </ActionToast>}
      {conflictReport?.threadId === thread.id && !thread.groupReview && (
        <TeamMergeConflictModal
          taskSeqNo={thread.seqNo}
          taskTitle={thread.title}
          report={conflictReport}
          busy={busyAction === 'deliver'}
          onClose={() => setConflictReport(null)}
          onDiscardWorktree={() => void handleDiscardWorktree()}
          onApplyResolved={handleApplyConflictResolution}
        />
      )}

      {teamCalls && <ThreadCalls thread={thread} events={events} members={allMembers}
        people={historyPeople} onClose={() => setTeamCalls(false)} />}

      {confirmation.dialog}
    </div>
    </ThreadMemoryScope>
  );
}
