import { answerParts, contextNumbers, roundTitle } from './round-index';
import { capturePassage, restorePassage, type Passage } from './round-reading';
import { RoundDirectory, RoundDirectoryDialog } from './RoundDirectory';
import { turnFileChanges } from './thread-turn-changes';
import { ThreadIdentity } from './ThreadIdentity';
import { ThreadPermissionDecision, ThreadPlanDecision, ThreadQuestionDecision, type QuestionDraft } from './ThreadDecisions';
import { useThreadReferences } from './thread-references';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { PageLoading } from '../../shared/ui/PageLoading';
import { isLocalBrowserUrl } from '../browser/browser-target';
import { gitChangedEvent } from '../git/useGitTools';
import { summarizeThreadError } from './thread-error';
import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeft,
  CheckCircle2,
  Copy,
  FileCode2,
  FileDiff,
  FileText,
  Folder,
  GitFork,
  GitMerge,
  GitPullRequest,
  ListTree,
  MoreHorizontal,
  Pencil,
  Play,
  Quote,
  RefreshCw,
  Sparkles,
  Square,
  SquareCheck,
  Trash2,
  Undo2,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  useMemo,
  useRef,
  useState,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { SettingsTab } from '../../shell/layout/app-shell-config';
import { useSpatialHeaderSlots } from '../../shell/spatial/SpatialHeader';
import { usePanelNavigation } from '../../shared/ui/PanelDock';
import type {
  ThreadImageAsset,
  ThreadFileRef,
  TeamBot,
  TeamDeliveryMode,
  TeamMergeConflictReport,
  TeamPermissionDecision,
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
import { LiveIndicatorGlyph } from '../../shared/ui/LiveIndicatorGlyph';
import { useToast } from '../../shared/ui/Toast';
import { Markdown } from '../../shared/markdown/Markdown';
import { errorText } from '../../shared/lib/error-text';
import { ReferenceChip } from '../conversation/composer/ReferenceChip';
import { ContextUsageChip } from '../conversation/composer/ContextUsageChip';
import { readableComposerReferences, splitMessageText } from '../conversation/composer/references';
import { ConversationOutline } from '../conversation/outline/ConversationOutline';
import type { OutlineItem } from '../conversation/outline/outline-model';
import { ConversationImageGallery } from '../conversation/transcript/ConversationImageGallery';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import { TurnTaskChecklist } from '../conversation/tasks/TurnTaskChecklist';
import { MarkdownActions, MarkdownImageRenderer } from '../../shared/markdown/markdown-actions';
import { ConversationMarkdownImage } from '../conversation/transcript/ConversationMarkdownImage';
import { ThreadAnswerActions } from './ThreadAnswerActions';
import { BoardView, RoundToolbar } from './BoardView';
import { useRoundCanvas } from './useRoundCanvas';
import { ThreadTurnChanges } from './ThreadTurnChanges';
import { scrollWithinRound } from './RoundContent';
import { RoundContextPicker, RoundHistorySource } from './RoundContextPicker';
import { contextMessage, MAX_PICKED_TURNS, pendingDecisionLabel, roundContext, branchLineageForEvent, descendantsOf, projectRounds, replyTarget, summarizeThreadHeaderState } from './thread-rounds';
import { TeamRichComposer, type TeamComposerSubmitPayload, type TeamRichComposerHandle } from './TeamRichComposer';
import { MessageDisclosure } from '../conversation/transcript/MessageDisclosure';
import { MessageActions } from '../conversation/transcript/MessageActions';
import { TeamTurnRequestsDrawer, turnRequestTarget, type TeamTurnRequestTarget } from './TeamTurnRequestsDialog';
import { ThreadRequestEventsDrawer } from '../usage/ThreadRequestEventsDrawer';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamMergeConflictModal } from './TeamMergeConflictModal';
import { TeamRaceCompareView } from './TeamRaceCompareView';
import { TeamThreadDiffView } from './TeamThreadDiffView';
import { TeamThreadInspector } from './TeamThreadInspector';
import { TeamThreadTodoDrawer } from './TeamThreadTodoDrawer';
import { TeamThreadTerminal } from './TeamThreadTerminal';
import { ThreadModelPicker } from './ThreadModelPicker';
import { todoDetailsFromPayload } from './thread-todo';
import { useThreadContextControl } from './useThreadContextControl';
import { useThreadTodo } from './useThreadTodo';
import { resolveRoomLiveLabel, TeamWorkstreamBlock } from './TeamTraceBlocks';
import { visibleRoomTraceSteps, type RoomToolCallItem } from './room-trace-text';
import {
  copyTeamText,
  DELIVERY_LABEL,
  DISPLAY_STATE_LABEL,
  formatRelativeTime,
  SUBSTATE_LABEL,
} from './team-display';

type TraceToolItem = {
  id: string;
  name: string;
  summary: string;
  arguments?: Record<string, unknown>;
  patch?: string;
  status?: 'running' | 'done' | 'error';
  output?: string;
};

// Mount on first visit. While hidden, keep this thread's last committed subtree
// (including scroll/expansion state) and skip projecting updates until shown.
const ThreadPanelContent = memo(function ThreadPanelContent({
  active, children,
}: { active: boolean; children: () => ReactNode }) {
  return active ? children() : null;
}, (_previous, next) => !next.active);

function ChatUserMessageBody({
  threadId,
  eventId,
  cwd,
  text,
  referencedFiles,
  imageAssets,
  onOpenFile,
}: {
  threadId: string;
  eventId: string;
  cwd: string;
  text: string;
  referencedFiles: ThreadFileRef[];
  imageAssets: ThreadImageAsset[];
  onOpenFile?: (path: string) => void;
}) {
  const [loadedImages, setLoadedImages] = useState<Array<{ src: string; alt: string }>>([]);
  const imageKey = imageAssets.map(a => `${a.ownerEventId || eventId}:${a.assetId}`).join(',');

  useEffect(() => {
    if (!imageKey) {
      setLoadedImages([]);
      return;
    }
    let alive = true;
    void Promise.all(imageAssets.map(async asset => {
      const src = await window.piApi.teamThreadImage(threadId, {
        assetId: asset.assetId,
        eventId: asset.ownerEventId || eventId,
      }).catch(() => null);
      return src ? { src, alt: asset.alt } : null;
    })).then(list => {
      if (alive) setLoadedImages(list.filter((item): item is { src: string; alt: string } => Boolean(item)));
    });
    return () => { alive = false; };
  }, [threadId, eventId, imageKey]);

  const segments = useMemo(() => splitMessageText(text, { cwd }), [text, cwd]);
  const hasReferences = segments.some(seg => seg.kind === 'reference');
  const openFileRef = (file: ThreadFileRef) => {
    if (file.isDirectory) {
      if (cwd && window.piApi?.revealFile) {
        void window.piApi.revealFile({ cwd, path: file.path, source: 'workspace' });
      }
      return;
    }
    if (file.kind === 'workspace' && onOpenFile) {
      onOpenFile(file.path);
    } else if (file.kind === 'attachment' && window.piApi?.openWith) {
      void window.piApi.openWith({ path: file.path, source: 'attachment' });
    }
  };

  return (
    <div className="t2-msg-user-bubble">
      <div className="t2-msg-user-content">
        {text.trim() && (
          <MessageDisclosure text={text} contentClass="t2-msg-user-text-inner">
            {hasReferences ? (
              <div className="t2-msg-user-rich">
                {segments.map((seg, idx) => (
                  seg.kind === 'reference'
                    ? <ReferenceChip key={idx} reference={seg.reference} />
                    : <span key={idx}>{seg.text}</span>
                ))}
              </div>
            ) : (
              <Markdown>{text}</Markdown>
            )}
          </MessageDisclosure>
        )}
        {referencedFiles.length > 0 && (
          <div className="t2-msg-user-files" role="group" aria-label="附加文件">
            {referencedFiles.map(file => (
              <button
                key={`${file.kind}:${file.path}`}
                type="button"
                className="t2-msg-user-file-chip"
                title={file.path}
                onClick={() => openFileRef(file)}
              >
                {file.isDirectory ? <Folder size={13} /> : file.kind === 'workspace' ? <FileCode2 size={13} /> : <FileText size={13} />}
                <span>{file.isDirectory ? `${file.name}/` : file.name}</span>
              </button>
            ))}
          </div>
        )}
        {loadedImages.length > 0 && (
          <div className="t2-msg-user-images">
            <ConversationImageGallery images={loadedImages} />
          </div>
        )}
      </div>
    </div>
  );
}

// Remember which parent tab the user entered a child thread from, so clicking
// back to the parent restores the exact originating tab instead of jumping to board.
const childReturnTabByThread = new Map<string, TeamThreadTab>();

export function TeamThreadCanvas({
  cwd,
  threadId,
  activeTab = 'chat',
  fileTrigger,
  onOpenFile,
  onOpenSettings,
  onNavigate,
}: {
  cwd: string;
  threadId: string;
  activeTab?: TeamThreadTab;
  fileTrigger?: ReactNode;
  onOpenFile?: (path: string, cwd?: string) => void;
  onOpenSettings?: (page?: SettingsTab) => void;
  onNavigate: (route: TeamRoute) => void;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const headerSlots = useSpatialHeaderSlots();

  const [detail, setDetail] = useState<TeamThreadDetail | null>(null);
  const [parentThread, setParentThread] = useState<TeamThread | null>(null);
  const [botsById, setBotsById] = useState<Record<string, TeamBot>>({});
  const [diff, setDiff] = useState<TeamThreadDiff | null>(null);
  const [worktreeSetup, setWorktreeSetup] = useState<WorktreeSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [diffLoading, setDiffLoading] = useState(true);
  const [selectedDiffFile, setSelectedDiffFile] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [todoOpen, setTodoOpen] = useState(false);
  const [todoHistoryRequest, setTodoHistoryRequest] = useState(0);
  const { open: workbenchOpen, activeLabel: activePanelLabel, activate: activatePanelTab } = usePanelNavigation();
  const openTodoHistory = useCallback(() => {
    setTodoHistoryRequest(n => n + 1);
    if (todoOpen) activatePanelTab('任务清单');
    else setTodoOpen(true);
  }, [todoOpen, activatePanelTab]);
  const todoTabActive = workbenchOpen && todoOpen && activePanelLabel === '任务清单';
  const inspectorTabActive = workbenchOpen && inspectorOpen && activePanelLabel === '线程检查器';
  const toggleTodoTab = useCallback(() => {
    if (!todoOpen) setTodoOpen(true);
    else if (!todoTabActive) activatePanelTab('任务清单');
    else { setTodoHistoryRequest(0); setTodoOpen(false); }
  }, [activatePanelTab, todoOpen, todoTabActive]);
  const toggleInspectorTab = useCallback(() => {
    if (!inspectorOpen) setInspectorOpen(true);
    else if (!inspectorTabActive) activatePanelTab('线程检查器');
    else setInspectorOpen(false);
  }, [activatePanelTab, inspectorOpen, inspectorTabActive]);
  const [workersOpen, setWorkersOpen] = useState(false);
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [requestEventsOpen, setRequestEventsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [inputText, setInputText] = useState('');
  useThreadReferences(threadId, setInputText);
  const [sending, setSending] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [reviewProgress, setReviewProgress] = useState<TeamReviewProgress | null>(null);
  const [reviewResult, setReviewResult] = useState<{ reviewId: string; verdict: string; summary: string; notesCount: number } | null>(null);
  const [escalationDrafts, setEscalationDrafts] = useState<Record<string, QuestionDraft>>({});
  const [conflictReport, setConflictReport] = useState<TeamMergeConflictReport | null>(null);
  const [traceOpenMap, setTraceOpenMap] = useState<Record<string, boolean>>({});
  const [requestTarget, setRequestTarget] = useState<TeamTurnRequestTarget | null>(null);
  const transcriptVisible = activeTab === 'chat' || activeTab === 'board';
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const [chatOutlineActive, setChatOutlineActive] = useState(0);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const feedInnerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollRef = useRef(false);
  const pendingChatTurn = useRef('');
  const lastLocatedDecision = useRef('');
  const readingAnchor = useRef<{ id: string; offset: number } | null>(null);
  const lastReadingTab = useRef(activeTab);
  const [browseAll, setBrowseAll] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const pendingMatch = useRef<{ needle?: string; section?: string; passage?: Passage } | undefined>(undefined);
  const [chatBranchTargetId, setChatBranchTargetId] = useState('');
  const composerRef = useRef<TeamRichComposerHandle | null>(null);
  const renameComposingRef = useRef(false);
  const [pickedTurns, setPickedTurns] = useState<string[] | null>(null);
  const deliveryRef = useRef<HTMLDivElement | null>(null);
  const overflowRef = useRef<HTMLDivElement | null>(null);
  const diffTimerRef = useRef<number | null>(null);

  const previousTab = useRef(activeTab);
  // Streaming refreshes can complete out of order. Never replace a newer turn
  // with an older response or rewind an explicit delivery choice.
  const knownEvents = useRef(new Set<string>());
  const detailVersion = useRef({ requested: 0, applied: 0 });

  const loadDetail = useCallback(async (silent = false) => {
    if (!window.piApi?.teamThreadGet) return;
    const version = ++detailVersion.current.requested;
    if (!silent) setLoading(true);
    try {
      const next = await window.piApi.teamThreadGet(threadId);
      if (version < detailVersion.current.applied) return;
      const initial = detailVersion.current.applied === 0;
      detailVersion.current.applied = version;
      knownEvents.current = new Set(next?.events.map(e => e.id));
      setDetail(prev => {
        if (!next || !prev || prev.thread.id !== threadId) return next;
        const existing = new Map(prev.events.map(e => [e.id, e]));
        return { ...next, events: next.events.map(e => {
          const local = existing.get(e.id);
          return local && e.payload.streaming && (local.resolved || Number(local.payload.streamSeq) > Number(e.payload.streamSeq))
            ? { ...local, payload: { ...e.payload, ...local.payload, readingLog: e.payload.readingLog } } : e;
        }) };
      });
      if (next?.thread?.parentThreadId) {
        const parentDetail = await window.piApi.teamThreadGet(next.thread.parentThreadId).catch(() => null);
        if (version === detailVersion.current.applied) setParentThread(parentDetail?.thread || null);
      } else {
        setParentThread(null);
      }
    } catch (cause) {
      if (!silent && version >= detailVersion.current.applied) toast.error(errorText(cause));
    } finally {
      if (version >= detailVersion.current.applied) setLoading(false);
    }
  }, [threadId, toast]);

  const diffVersion = useRef(0);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const loadDiff = useCallback(async (silent = false, options?: { fullPatch?: boolean }) => {
    if (!window.piApi?.teamThreadDiff) return;
    const version = ++diffVersion.current;
    const wantFullPatch = options?.fullPatch ?? (activeTabRef.current === 'diff');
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
    if (activeTab === 'diff' && previousTab.current !== 'diff') {
      void loadDiff(Boolean(diff?.patch), { fullPatch: true });
    }
    previousTab.current = activeTab;
  }, [activeTab, diff?.patch, loadDiff]);

  const loadMetaResources = useCallback(async () => {
    try {
      const [bots, setup] = await Promise.all([
        window.piApi.teamBotsList ? window.piApi.teamBotsList() : Promise.resolve([]),
        window.piApi.teamWorktreeSetupStatus ? window.piApi.teamWorktreeSetupStatus(cwd) : Promise.resolve(null),
      ]);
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
    setDiff(null);
    setSelectedDiffFile('');
    setPickedTurns(null);
    setTodoHistoryRequest(0);
    setChatBranchTargetId('');
    setBrowseAll(false);
    setDirectoryOpen(false);
    pendingMatch.current = undefined;
    readingAnchor.current = null;
    pendingChatTurn.current = '';
    setWorkersOpen(false);
    setTodoOpen(false);
    setRequestEventsOpen(false);
    pinnedToBottomRef.current = true;
    setPinnedToBottom(true);
    void loadDetail(false);
    void loadDiff(false);
    void loadMetaResources();
  }, [threadId, loadDetail, loadDiff, loadMetaResources]);

  useEffect(() => {
    setReviewProgress(null);
    setReviewResult(null);
  }, [threadId]);

  // Live subscription to backend state changes
  useEffect(() => {
    const off = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'bot') { void loadMetaResources(); void loadDetail(true); return; }
      const relevant = !event?.id
        || event.id === threadId
        || event.kind === 'blackboard'
        || event.workspace === cwd;
      if (!relevant) return;
      if (event?.streaming && event.id !== threadId) return;
      if (event?.id === threadId && event?.streaming && event.streamEvent) {
        const patch = event.streamEvent;
        if (!knownEvents.current.has(patch.id)) { void loadDetail(true); return; }
        setDetail((prev) => {
          if (!prev) return prev;
          const idx = prev.events.findIndex((item) => item.id === patch.id);
          if (idx === -1) return prev;
          const target = prev.events[idx];
          // Never overwrite an already-settled event with a late streaming delta.
          if (target.resolved || Number(patch.payload?.streamSeq) <= Number(target.payload?.streamSeq)) return prev;
          const nextEvents = prev.events.slice();
          nextEvents[idx] = {
            ...target,
            content: patch.content,
            payload: { ...target.payload, ...patch.payload },
          };
          return { ...prev, events: nextEvents };
        });
        return;
      }
      if (event?.id === threadId && event?.reviewProgress) {
        const progress = event.reviewProgress;
        setReviewProgress(prev => prev?.reviewId === progress.reviewId ? { ...prev, ...progress } : progress);
        return;
      }
      void loadDetail(true);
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
    if (!deliveryMenuOpen && !overflowOpen && !workersOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('dialog[open]')) return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (deliveryMenuOpen || overflowOpen) {
        (deliveryMenuOpen ? deliveryRef : overflowRef).current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
        setDeliveryMenuOpen(false);
        setOverflowOpen(false);
        return;
      }
      if (workersOpen) {
        setWorkersOpen(false);
      }
    };
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (deliveryMenuOpen && deliveryRef.current && !deliveryRef.current.contains(target)) {
        setDeliveryMenuOpen(false);
      }
      if (overflowOpen && overflowRef.current && !overflowRef.current.contains(target)) {
        setOverflowOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [deliveryMenuOpen, overflowOpen, workersOpen]);

  const thread = detail?.thread || null;
  const markdownActions = useContext(MarkdownActions);
  const threadMarkdown = useMemo(() => ({ ...markdownActions, cwd }), [markdownActions, cwd]);
  function inspectTurnRequests(event: TeamThreadEvent) {
    if (!thread) return;
    if (requestTarget?.eventId === event.id) activatePanelTab('本轮网络与模型调用');
    setRequestTarget(turnRequestTarget(event, thread));
  }
  const events = detail?.events || [];
  const transcript = useMemo(() => projectRounds(events), [events]);
  const eventsById = useMemo(() => new Map(events.map(event => [event.id, event])), [events]);
  const children = detail?.children || [];
  const blackboard = detail?.blackboard || [];
  const completedWorkers = children.filter((c) => c.displayState === 'ready' || c.displayState === 'settled').length;
  const hasRunningWorker = children.some((c) => c.displayState === 'running');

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

  useLayoutEffect(() => setDirectoryOpen(false), [activeTab]);

  // Looking up a source must never retarget the next message.
  function visitRound(id: string, needle?: string, section?: string) {
    if (transcriptVisible && revealChatTurn(id, needle, section)) return;
    pendingChatTurn.current = id;
    pendingMatch.current = { needle, section };
    setBrowseAll(true);
    if (!transcriptVisible) switchTab('chat');
  }

  function revealChatTurn(id: string, focusText?: string, section?: string, passage?: Passage) {
    const feed = feedRef.current;
    const container = document.getElementById('turn-error-' + id) || document.getElementById('turn-' + id);
    if (!feed || !container || !feed.contains(container)) return false;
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
    const body = target.closest<HTMLElement>('.conversation-round .round-content');
    const roundId = body?.closest<HTMLElement>('[data-round-id]')?.dataset.roundId;
    if (body && roundId) {
      canvas.focus(roundId, () => {
        if (passage && restorePassage(body, container, passage)) return;
        scrollWithinRound(body, target);
        flashJumpTarget(target);
      });
      return true;
    }
    if (passage && restorePassage(feed, container, passage)) {
      lastScrollTopRef.current = feed.scrollTop;
      setPinned(feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 2);
      return true;
    }
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Skip intermediate turns on a long jump. Derive pinning from the destination,
    // since scrollTop still points at the previous turn when a smooth scroll starts.
    const box = target.getBoundingClientRect();
    const alignStart = box.height >= feed.clientHeight;
    const inset = alignStart ? parseFloat(getComputedStyle(target).scrollMarginTop) || 0 : (feed.clientHeight - box.height) / 2;
    const delta = box.top - feed.getBoundingClientRect().top - inset;
    const nextPinned = feed.scrollHeight - feed.clientHeight - Math.max(0, feed.scrollTop + delta) < 64;
    if (activeTab !== 'board') programmaticScrollRef.current = true;
    target.scrollIntoView({
      block: alignStart ? 'start' : 'center',
      behavior: reduced || Math.abs(delta) > feed.clientHeight ? 'instant' : 'smooth',
    });
    flashJumpTarget(target);
    if (activeTab === 'board') return true;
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
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (!smooth && Math.abs(el.scrollTop - targetTop) <= 0.5) {
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    programmaticScrollRef.current = true;
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (smooth && !reduced) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
    }
    lastScrollTopRef.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
      if (feedRef.current) lastScrollTopRef.current = feedRef.current.scrollTop;
    });
  }, []);

  // Explicit navigation takes priority over following streamed output.
  const lastEventSig = useMemo(() => {
    const last = events[events.length - 1];
    if (!last) return '0';
    const payload = last.payload || {};
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    const stepsScore = steps.reduce((sum, step) => {
      if (!step || typeof step !== 'object') return sum;
      const item = step as Record<string, unknown>;
      return sum
        + (typeof item.text === 'string' ? item.text.length : 0)
        + (typeof item.output === 'string' ? item.output.length : 0)
        + (typeof item.status === 'string' ? item.status.length : 0);
    }, steps.length * 17);
    const tools = Array.isArray(payload.toolCalls) ? payload.toolCalls : [];
    const toolsSig = tools
      .map((item) => (item && typeof item === 'object' ? String((item as Record<string, unknown>).status || '') : ''))
      .join(',');
    return `${events.length}:${last.id}:${last.content.length}:${String(payload.thinking || '').length}:${stepsScore}:${toolsSig}:${String(payload.streaming ?? '')}`;
  }, [events]);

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
    if (activeTab === 'board') {
      const round = transcript.byId.get(target);
      if (round) {
        if (!revealChatTurn(target, match?.needle, match?.section, match?.passage)) canvas.focus(round.id);
        return;
      }
      if (changed && !pinnedToBottomRef.current && readingAnchor.current) {
        const previous = transcript.byId.get(readingAnchor.current.id.replace(/^turn-/, ''));
        if (previous) canvas.focus(previous.id);
      }
      return;
    }
    el.scrollLeft = 0;
    if (target && revealChatTurn(target, match?.needle, match?.section, match?.passage)) return;
    if (changed && !pinnedToBottomRef.current && readingAnchor.current) {
      const { id, offset } = readingAnchor.current;
      const node = document.getElementById(id);
      if (node && el.contains(node)) {
        el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
        lastScrollTopRef.current = el.scrollTop;
      }
    }
    if (pinnedToBottomRef.current) scrollFeedToBottom(false);
  }, [activeTab, chatBranchTargetId, browseAll, pinnedToBottom, lastEventSig, thread?.lastError, scrollFeedToBottom]);

  // Keep the feed pinned to the bottom whenever streaming content grows or
  // thinking/trace sections collapse while the user hasn't scrolled away.
  useEffect(() => {
    if (activeTab !== 'chat') return;
    const inner = feedInnerRef.current;
    if (!inner || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedToBottomRef.current) {
        scrollFeedToBottom(false);
      }
    });
    observer.observe(inner);
    if (feedRef.current) observer.observe(feedRef.current);
    return () => observer.disconnect();
  }, [activeTab, loaded, scrollFeedToBottom]);

  function handleFeedWheel(event: ReactWheelEvent<HTMLDivElement>) {
    if (event.deltaY >= 0) return;
    const el = feedRef.current;
    if (!el) return;
    if (el.scrollHeight > el.clientHeight + 8) {
      setPinned(false);
    }
  }

  const syncChatOutlineFromScroll = useCallback((el: HTMLDivElement, nearBottom: boolean) => {
    const userNodes = el.querySelectorAll<HTMLElement>('[data-chat-outline-idx]');
    if (userNodes.length === 0) return;
    if (nearBottom) {
      setChatOutlineActive(userNodes.length - 1);
      return;
    }
    // Match the center used by revealChatTurn, even for a collapsed question.
    const anchorY = el.getBoundingClientRect().top + el.clientHeight / 2;
    // User messages appear in outline order. Find the last one above the anchor.
    let low = 0;
    let high = userNodes.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (userNodes[mid].getBoundingClientRect().top <= anchorY) low = mid + 1;
      else high = mid;
    }
    setChatOutlineActive(Math.max(0, low - 1));
  }, []);

  function handleFeedScroll() {
    if (!transcriptVisible) return;
    const el = feedRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = el.scrollTop;
    syncChatOutlineFromScroll(el, dist <= 32);
    if (dist > 32) {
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
    if (programmaticScrollRef.current) return;
    if (dist <= 32) {
      if (el.scrollTop >= prevTop) setPinned(true);
      return;
    }
    // Only unpin when the user actually scrolls upward (e.g. scrollbar drag or
    // touch), not when streaming content grows or thinking collapses.
    if (el.scrollTop < prevTop - 4 && dist > 64) {
      setPinned(false);
    }
  }

  function jumpToLatest() {
    setPinned(true);
    scrollFeedToBottom(true);
  }

  function switchTab(next: TeamThreadTab) {
    onNavigate({ view: 'thread', cwd, threadId, tab: next });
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
    if (!thread || busyAction) return;
    setOverflowOpen(false);
    setBusyAction('auto-title');
    try {
      const res = await window.piApi.teamThreadAutoTitle(thread.id);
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

  async function handleCommitRename() {
    setRenaming(false);
    const nextTitle = renameDraft.trim();
    if (!thread || !nextTitle || nextTitle === thread.title) return;
    try {
      await window.piApi.teamThreadUpdate(thread.id, { title: nextTitle });
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleSendMessage(payload: TeamComposerSubmitPayload): Promise<boolean> {
    const text = payload.text.trim();
    if (!text || !thread || sending) return false;
    setSending(true);
    try {
      if (!context.manual && reply.needsSelection) {
        if (chatBranchTargetId && !activeChatBranch) setChatBranchTargetId('');
        toast.info(chatBranchTargetId
          ? '所选支路暂时无法继续，请先处理待确认项或重新选择上下文'
          : '有多轮同时运行，请先在画板选择要补充的回答');
        return false;
      }
      const result = await window.piApi.teamThreadSend(thread.id, {
        content: text,
        requestId: crypto.randomUUID(),
        ...contextMessage(context, reply),
        ...(payload.referencedFiles.length > 0 ? { referencedFiles: payload.referencedFiles } : {}),
        ...(payload.images.length > 0 ? { images: payload.images } : {}),
      });
      setPickedTurns(null);
      setBrowseAll(false);
      if (canvas.reader && result?.event?.id) canvas.openReader(result.event.id);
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

  async function handleDeleteRound(input: {
    roundId?: string;
    answerEventId?: string;
  }): Promise<string[] | null> {
    if (!thread) return null;
    const affected = descendantsOf(transcript, input.roundId || input.answerEventId || '');
    const descendants = affected.length;
    const previewTitles = affected.map(round => round.prompt)
      .map(t => t.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 3)
      .map(t => `「${t.length > 24 ? `${t.slice(0, 24)}…` : t}」`);
    const previewSuffix = previewTitles.length > 0
      ? `（含 ${previewTitles.join('、')}${descendants > previewTitles.length ? ` 等 ${descendants} 轮` : ''}）`
      : '';
    const confirmed = await confirmation.confirm({
      title: descendants > 0 ? `删除本轮及下游 ${descendants} 轮分支？` : '删除本轮问答？',
      description: descendants > 0
        ? `本轮下方还有 ${descendants} 轮关联问答${previewSuffix}，本轮移除后下游上下文将失效，因此共将永久删除 ${descendants + 1} 轮问答及其附件；已记录的 Token 与费用统计不受影响。`
        : '将永久删除该轮提问、回答和附件，无法恢复；已记录的 Token 与费用统计不受影响。',
      confirmLabel: descendants > 0 ? `确认删除 ${descendants + 1} 轮` : '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!confirmed) return null;
    try {
      const res = await window.piApi.teamThreadDeleteRound(thread.id, {
        roundId: input.roundId,
        answerEventId: input.answerEventId,
      });
      const removedEvents = new Set([
        ...(res?.deletedEventIds || []),
        ...(res?.deletedRoundIds || []),
        ...(res?.deletedAnswerIds || []),
      ]);
      if (chatBranchTargetId && removedEvents.has(chatBranchTargetId)) {
        setChatBranchTargetId('');
      }
      await loadDetail(true);
      const total = res?.deletedCount || (descendants + 1);
      toast.info(total > 1 ? `已级联删除本轮及下游共 ${total} 轮问答` : '已删除该轮问答');
      return res?.deletedRoundIds || (input.roundId ? [input.roundId] : []);
    } catch (cause) {
      toast.error(errorText(cause));
      return null;
    }
  }

  async function handleStop(answerEventId?: string) {
    if (!thread) return;
    setBusyAction(answerEventId ? `stop:${answerEventId}` : 'stop');
    try {
      await window.piApi.teamThreadStop(thread.id, answerEventId ? { answerEventId } : undefined);
      toast.info(answerEventId ? '已暂停该分支执行' : '已停止线程执行');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleVerify() {
    if (!thread || busyAction) return;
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
    if (!thread || busyAction) return;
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

  async function handleDeliver(mode: TeamDeliveryMode) {
    if (!thread || busyAction) return;
    setDeliveryMenuOpen(false);
    const ok = await confirmation.confirm({
      title: `确认执行「${DELIVERY_LABEL[mode]}」？`,
      description: mode === 'merge'
        ? `将分支 ${thread.branchName || ''} 的改动 Squash 合并到 ${thread.baseBranch || '当前主分支'}。`
        : mode === 'apply'
          ? '将当前 Worktree 的改动以未提交补丁形式应用到主工作目录。'
          : '将分支推送到远端并生成 Pull Request 说明。',
      confirmLabel: DELIVERY_LABEL[mode],
      kind: 'save',
    });
    if (!ok) return;

    setBusyAction('deliver');
    try {
      if (mode === 'merge' && thread.worktreeId) {
        const check = await window.piApi.teamThreadMergeConflicts(thread.id);
        if (check?.conflicts?.length) {
          setConflictReport(check);
          setBusyAction('');
          return;
        }
      }
      const res = await window.piApi.teamThreadDeliver(thread.id, { mode });
      if (res.stashPopConflict) toast.warning('已合并，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success(`已成功${DELIVERY_LABEL[res.mode]}（${res.changedFiles} 个文件）`);
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleApplyConflictResolution(resolvedFiles: Record<string, string>) {
    if (!thread) return;
    setBusyAction('deliver');
    try {
      const res = await window.piApi.teamThreadDeliver(thread.id, { mode: 'merge', resolvedFiles });
      setConflictReport(null);
      if (res.stashPopConflict) toast.warning('已合并，但本地改动未能自动恢复，请检查 Git stash。');
      else toast.success('已解决冲突并合并到主分支');
      await Promise.all([loadDetail(true), loadDiff(true)]);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusyAction('');
    }
  }

  async function handleDiscardWorktree() {
    if (!thread) return;
    setOverflowOpen(false);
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
    if (!thread) return;
    setOverflowOpen(false);
    try {
      await window.piApi.teamThreadArchive(thread.id);
      toast.info('已归档此线程');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function handleDelete() {
    if (!thread) return;
    setOverflowOpen(false);
    const ok = await confirmation.confirm({
      title: `永久删除线程「${thread.title}」？`,
      description: '将终止所有关联进程并删除线程记录、子线程、隔离 Worktree 及共享黑板产物。',
      confirmLabel: '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!ok) return;
    try {
      await window.piApi.teamThreadDelete(thread.id);
      toast.success('已删除线程');
      onNavigate(parentThread
        ? { view: 'thread', cwd, threadId: parentThread.id, tab: childReturnTabByThread.get(thread.id) || activeTab }
        : { view: 'inbox', cwd });
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function retryThread(target?: { userEventId?: string; answerEventId?: string }) {
    if (!thread || busyAction || sending) return;
    setBusyAction('retry');
    try {
      const targetAnswer = target?.answerEventId ? eventsById.get(target.answerEventId) : latestTurn;
      const targetPayload = targetAnswer?.kind === 'agent_turn' ? targetAnswer.payload : latestTurnPayload;
      const targetHasProgress = Boolean(
        hasDiffChanges
        || thread.durableConversationId
        || (Array.isArray(targetPayload?.steps) && targetPayload.steps.length > 0)
        || (Array.isArray(targetPayload?.toolCalls) && targetPayload.toolCalls.length > 0)
        || (typeof targetPayload?.thinking === 'string' && targetPayload.thinking.trim().length > 0),
      );
      const dispatchOptions = {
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

  async function handleApprovePlan(eventId: string) {
    if (!thread || busyAction) return;
    setBusyAction(eventId);
    try {
      await window.piApi.teamThreadApprovePlan(thread.id, eventId);
      toast.success('已批准方案并派发子线程');
      await loadDetail(true);
    } catch (cause) {
      toast.error(errorText(cause));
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
  const isRunning = thread?.displayState === 'running';
  const hasDiffChanges = (diff?.changedFiles ?? thread?.changedFiles ?? 0) > 0;
  const fallbackThreadLabel = thread?.displayState === 'ready' && thread.kind !== 'race_group'
    ? (hasDiffChanges ? '待审阅' : '已回复')
    : thread && (SUBSTATE_LABEL[thread.internalSubstate] || DISPLAY_STATE_LABEL[thread.displayState]);
  const headerState = useMemo(() => {
    if (!detail?.thread) return null;
    return summarizeThreadHeaderState(detail, {
      transcript,
      hasDiffChanges,
      fallbackLabel: fallbackThreadLabel || undefined,
    });
  }, [detail, hasDiffChanges, fallbackThreadLabel, transcript]);
  const threadLabel = headerState?.label || fallbackThreadLabel || '待处理';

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
  const showFailure = !isRunning && (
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
  const activeChatBranch = useMemo(
    () => (chatBranchTargetId ? branchLineageForEvent(transcript, chatBranchTargetId) : null),
    [transcript, chatBranchTargetId],
  );
  const reply = replyTarget(transcript, chatBranchTargetId, isRunning);
  const context = useMemo(() => roundContext(transcript, chatBranchTargetId || reply.steer || '', pickedTurns),
    [transcript, chatBranchTargetId, reply.steer, pickedTurns]);
  const board = activeTab === 'board';
  const canvas = useRoundCanvas(threadId, board, feedRef, transcript, context.end?.id);
  const composerRunning = !context.manual && (activeChatBranch ? Boolean(reply.steer) : isRunning);
  const pendingDecisions = events.filter(pendingDecisionLabel);
  function pickBranch(id: string) {
    setChatBranchTargetId(id);
    setBrowseAll(false);
    setPickedTurns(null);
    if (board && canvas.reader) {
      const round = transcript.byId.get(id) || transcript.rounds.at(-1);
      if (round) canvas.openReader(round.id);
    }
    setPinned(true);
    composerRef.current?.focus();
  }
  function toggleContext(id: string) {
    const next = new Set(context.ids);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    if (next.size > MAX_PICKED_TURNS) {
      toast.info('自选最多 ' + MAX_PICKED_TURNS + ' 轮，请在输入框的「上下文」中调整');
      return;
    }
    setPickedTurns([...next]);
  }
  const visibleEvents = useMemo(() => events.filter((ev) => {
    if (ev.kind === 'permission_request' && ev.resolved && ev.payload?.hiddenAfterAllow) {
      return false;
    }
    if (!board && !browseAll && !context.manual && activeChatBranch && !activeChatBranch.eventIds.has(ev.id)) {
      return false;
    }
    return true;
  }), [events, activeChatBranch, board, browseAll, context.manual]);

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

  const { chatOutlineItems, chatOutlineEventIds, chatOutlineIndexById } = useMemo(() => {
    const items: OutlineItem[] = [];
    const ids: string[] = [];
    const indexById = new Map<string, number>();
    let msgIdx = 0;
    for (const ev of visibleEvents) {
      if (ev.kind === 'user_message') {
        const text = ev.content.trim();
        if (text) {
          indexById.set(ev.id, items.length);
          ids.push(ev.id);
          items.push({
            sourceIndex: msgIdx,
            text,
            timestamp: ev.createdAt,
          });
        }
      }
      msgIdx += 1;
    }
    return { chatOutlineItems: items, chatOutlineEventIds: ids, chatOutlineIndexById: indexById };
  }, [visibleEvents]);

  useEffect(() => {
    setChatOutlineActive((current) => {
      if (!chatOutlineItems.length) return 0;
      if (pinnedToBottomRef.current) return chatOutlineItems.length - 1;
      return Math.min(current, chatOutlineItems.length - 1);
    });
  }, [chatOutlineItems.length]);

  const jumpToChatOutlineIndex = useCallback((outlineIdx: number) => {
    const eventId = chatOutlineEventIds[outlineIdx];
    if (!eventId) return;
    setChatOutlineActive(outlineIdx);
    revealChatTurn(eventId);
  }, [chatOutlineEventIds]);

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

  const threadTodo = useThreadTodo({
    conversationId: thread?.engineId === 'pi-studio'
      ? (activeContextConversationId || thread?.durableConversationId || undefined)
      : undefined,
    events,
    isRunning,
    drawerOpen: todoOpen,
  });

  const runningTurns = transcript.rounds.filter(round => round.status === 'running');
  const dockTurn = activeTab === 'chat' && runningTurns.length === 1 && composerRunning
    ? runningTurns[0].turnId : undefined;
  const dockTodo = dockTurn ? todoDetailsFromPayload(eventsById.get(dockTurn)?.payload?.todos) || threadTodo.current : null;
  function changeReadingView(id: string) {
    const message = document.getElementById('turn-' + id);
    const viewport = board ? message?.closest<HTMLElement>('.round-content') : feedRef.current;
    pendingMatch.current = message && viewport ? { passage: capturePassage(viewport, message) } : undefined;
    if (board && activeChatBranch && !activeChatBranch.eventIds.has(id)) setBrowseAll(true);
    pendingChatTurn.current = id;
    switchTab(activeTab === 'board' ? 'chat' : 'board');
  }


  function renderEvent(ev: TeamThreadEvent) {
    const payload = ev.payload || {};
    const owner = !board && !browseAll && !context.manual && !ev.resolved && activeChatBranch ? transcript.byId.get(ev.id) : undefined;
    const otherBranch = owner && !activeChatBranch?.lineageRounds.includes(owner)
      ? <span className="t2-count-pill">其他支路 · 第 {transcript.rounds.indexOf(owner) + 1} 轮</span>
      : null;

    if (ev.kind === 'user_message') {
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
      const showSource = Boolean(answer?.kind === 'agent_turn' && (payload.quoted || focusText || (!customHistory && !board && isBranchJump)));
      const source = readableComposerReferences(question?.kind === 'user_message' ? question.content : (thread?.title || ''));
      const badgeLabel = payload.quoted ? '引用原文' : focusText ? '引用内容' : '分支起点';
      const userReferencedFiles = Array.isArray(payload.referencedFiles) ? (payload.referencedFiles as ThreadFileRef[]) : [];
      const userImageAssets = Array.isArray(payload.imageAssets) ? (payload.imageAssets as ThreadImageAsset[]) : [];
      const jumpToSource = () => {
        if (!answer) return;
        const targetId = focusText ? answer.id : (question?.id || answer.id);
        visitRound(targetId, focusText || undefined);
      };
      const outlineIdx = chatOutlineIndexById.get(ev.id);
      return (
        <div
          key={ev.id}
          id={'turn-' + ev.id}
          data-chat-outline-idx={outlineIdx !== undefined ? outlineIdx : undefined}
          className="t2-msg t2-msg-user"
        >
          {customHistory && <RoundHistorySource ids={customHistory} transcript={transcript} onLocate={id => {
            if (board) canvas.focus(id);
            else visitRound(id);
          }} />}
          {showSource && (
            <button type="button" className="t2-msg-source"
              title={focusText ? `定位引用位置 · ${focusText}` : `定位${badgeLabel} · ${source || '本轮提问'}`}
              onClick={jumpToSource}>
              {payload.quoted || focusText ? <Quote size={13} /> : <GitFork size={13} />}
              <span>{badgeLabel}</span>
              <strong>{source}</strong>
              {focusText && <span>· {focusText}</span>}
            </button>
          )}
          <div className="t2-msg-request">
            <ChatUserMessageBody
              threadId={threadId}
              eventId={ev.id}
              cwd={cwd}
              text={ev.content}
              referencedFiles={userReferencedFiles}
              imageAssets={userImageAssets}
              onOpenFile={onOpenFile}
            />
            <MessageActions text={readableComposerReferences(ev.content)} time={ev.createdAt} label="复制消息" align="end" />
          </div>
        </div>
      );
    }

    if (ev.kind === 'agent_turn') {
      const streaming = Boolean(payload.streaming);
      const thinking = typeof payload.thinking === 'string' ? payload.thinking : '';
      const { processSteps: steps, trailingText: answer } = answerParts(ev);
      const isErrorTurn = Boolean(payload.error || payload.stopped || payload.interrupted);
      const isSoftStop = Boolean(payload.stopped || payload.interrupted) && !payload.error;
      const rawToolCalls = Array.isArray(payload.toolCalls) ? (payload.toolCalls as TraceToolItem[]) : [];
      const toolCalls: RoomToolCallItem[] = rawToolCalls.map((item) => {
        const rawStatus = String(item.status || '');
        return {
          id: item.id,
          name: item.name,
          summary: item.summary,
          arguments: item.arguments,
          patch: item.patch,
          output: item.output,
          status: rawStatus === 'done' || rawStatus === 'completed'
            ? 'completed'
            : rawStatus === 'error' || rawStatus === 'failed'
              ? 'failed'
              : 'running',
        };
      });
      const isInlineFailure = ev.id === inlineFailureTurnId;
      const rawErrorText = isInlineFailure ? (thread?.lastError || answer).trim() : answer.trim();
      const summaryErrorText = summarizeThreadError(rawErrorText);
      const showErrorDetails = Boolean(rawErrorText && rawErrorText !== summaryErrorText);
      const engineName = ENGINE_META[thread?.engineId || 'pi-studio']?.shortName || thread?.engineId || 'Agent';
      const turnStartedAt = typeof payload.startedAt === 'number' && payload.startedAt > 0
        ? payload.startedAt
        : ev.createdAt;
      const turnTodo = todoDetailsFromPayload(payload.todos)
        || (streaming && runningTurns.length === 1 && runningTurns[0].turnId === ev.id ? threadTodo.current : null);
      const waiting = streaming && pendingDecisions.some(request =>
        (request.payload?.answerEventId ?? transcript.byId.get(request.id)?.turnId) === ev.id);
      const activity = visibleRoomTraceSteps(steps, thinking, toolCalls, streaming, Boolean(answer.trim()), Boolean(turnTodo));
      const hasTrace = activity.length > 0;
      // A single successful edit already has a dedicated patch below the answer.
      // Its complete execution record is still reachable from the answer menu.
      const singleEdit = !streaming && !isErrorTurn && !isInlineFailure && ev.resolved !== false && Boolean(answer.trim())
        && activity.length === 1 && activity[0].kind === 'tool' && activity[0].status === 'completed'
        && turnFileChanges(ev, fileRoot).length > 0;
      const onlyThought = activity.length === 1 && activity[0].kind === 'thinking';
      const compactTrace = singleEdit || (onlyThought && !isErrorTurn && !isInlineFailure && Boolean(answer.trim()));
      const liveActivityLabel = streaming && !waiting
        ? resolveRoomLiveLabel({
            steps,
            thinking,
            toolCalls,
            hasTaskSummary: Boolean(turnTodo),
            hasText: Boolean(answer.trim()),
            cwd,
            idleLabel: '正在思考',
          })
        : '';

      return (
        <div key={ev.id} id={'turn-' + ev.id} className="t2-msg t2-msg-agent">
          <div className="t2-msg-agent-head">
            {currentBot?.avatarId ? (
              <TeamBotAvatar id={currentBot.avatarId} className="t2-avatar-sm" />
            ) : (
              <TeamEngineIcon engineId={thread?.engineId || 'pi-studio'} size={18} />
            )}
            <strong>{currentBot?.name || engineName}</strong>
            {!streaming && (
              <time className="t2-msg-time" title={new Date(ev.createdAt).toLocaleString()}>{formatRelativeTime(ev.createdAt)}</time>
            )}
          </div>

          <div className="t2-msg-agent-body">
            {hasTrace && (!compactTrace || traceOpenMap[ev.id]) && (
              <div id={'turn-trace-' + ev.id}>
                <TeamWorkstreamBlock
                  steps={steps}
                  thinking={thinking}
                  toolCalls={toolCalls}
                  isStreaming={streaming && !waiting}
                  hasTaskSummary={Boolean(turnTodo)}
                  hasText={Boolean(answer.trim())}
                  cwd={cwd}
                  controlledOpen={ev.id in traceOpenMap ? traceOpenMap[ev.id] : null}
                  onOpenChange={(nextOpen) => setTraceOpenMap((prev) => ({ ...prev, [ev.id]: nextOpen }))}
                />
              </div>
            )}
            {turnTodo && streaming && !(dockTodo && dockTurn === ev.id) && (
              <TurnTaskChecklist details={turnTodo} live onOpenHistory={openTodoHistory} />
            )}
            {isErrorTurn || isInlineFailure ? (
              <div
                className="t2-msg-error-card"
                data-tone={isSoftStop || ((thread?.internalSubstate === 'interrupted' || thread?.internalSubstate === 'stopped') && isInlineFailure) ? 'warning' : 'error'}
                data-compact={!isInlineFailure && !showErrorDetails ? 'true' : undefined}
                role="alert"
                id={isInlineFailure ? 'turn-error-' + ev.id : undefined}
              >
                <div className="t2-msg-error-head">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span className="t2-msg-error-summary">
                    {summaryErrorText || (thread?.internalSubstate === 'stopped' ? '执行已手动停止。' : thread?.internalSubstate === 'interrupted' ? '上次运行已中断。' : '执行失败。')}
                  </span>
                  {isInlineFailure && (
                    <button
                      type="button"
                      className="primary-button t2-btn t2-btn-sm"
                      disabled={!!busyAction || sending}
                      onClick={() => void retryThread()}
                    >
                      {canResumePartialProgress ? <Play size={12} /> : <RefreshCw size={12} />}
                      <span>{busyAction === 'retry' ? retryBusyLabel : retryActionLabel}</span>
                    </button>
                  )}
                </div>
                {showErrorDetails && (
                  <details className="t2-msg-error-details">
                    <summary>查看错误详情</summary>
                    <pre>{rawErrorText}</pre>
                  </details>
                )}
              </div>
            ) : answer.trim() ? (
              <div className="t2-msg-markdown">
                <MarkdownActions.Provider value={threadMarkdown}>
                  <MarkdownImageRenderer.Provider value={ConversationMarkdownImage}>
                    <Markdown streaming={streaming}>{answer}</Markdown>
                  </MarkdownImageRenderer.Provider>
                </MarkdownActions.Provider>
              </div>
            ) : null}
            {turnTodo && !streaming && (
              <TurnTaskChecklist details={turnTodo} live={false} onOpenHistory={openTodoHistory} />
            )}
            <ThreadTurnChanges event={ev} cwd={fileRoot} diffFiles={diff?.files}
              onOpenFile={thread && (!thread.executionHostId || thread.executionHostId === 'local')
                && (thread.isolation === 'workspace' || detail?.runtimeLocation?.kind === 'worktree' || detail?.runtimeLocation?.kind === 'shared')
                ? onOpenFile : undefined}
              onOpenDiff={path => { setSelectedDiffFile(path); switchTab('diff'); }} />
            {answer.trim() && !isErrorTurn && !isInlineFailure && !streaming && ev.resolved !== false && thread && (
              <ThreadAnswerActions
                answer={answer}
                board={activeTab === 'board'}
                traceOpen={Boolean(traceOpenMap[ev.id])}
                onTrace={hasTrace ? () => {
                  const nextOpen = !traceOpenMap[ev.id];
                  setTraceOpenMap(prev => ({ ...prev, [ev.id]: nextOpen }));
                  if (nextOpen) requestAnimationFrame(() => {
                    const trace = document.getElementById('turn-trace-' + ev.id);
                    const body = trace?.closest<HTMLElement>('.conversation-round .round-content');
                    if (body && trace) scrollWithinRound(body, trace);
                    else trace?.scrollIntoView({ block: 'nearest' });
                  });
                } : undefined}
                onRequests={() => inspectTurnRequests(ev)}
                onBranch={!board && transcript.byId.get(ev.id)?.canContinue && transcript.byId.get(ev.id)?.turnId === ev.id
                  ? () => pickBranch(ev.id) : undefined}
                onSwitch={() => changeReadingView(ev.id)}
                onDelete={isRunning ? undefined : () => void handleDeleteRound({
                  roundId: typeof payload.userEventId === 'string' ? payload.userEventId : undefined,
                  answerEventId: ev.id,
                })}
              />
            )}
            {streaming && !waiting && !isErrorTurn && !isInlineFailure && (!onlyThought || compactTrace) && (
              <NarrativeLiveStatus startedAt={turnStartedAt} label={liveActivityLabel} />
            )}
          </div>
        </div>
      );
    }

    if (ev.kind === 'plan_proposal') {
      return <ThreadPlanDecision key={ev.id} event={ev} otherBranch={otherBranch}
        busyAction={busyAction} onApprove={handleApprovePlan} />;
    }

    if (ev.kind === 'permission_request') {
      return <ThreadPermissionDecision key={ev.id} event={ev} otherBranch={otherBranch}
        busyAction={busyAction} onResolve={handleResolvePermission} />;
    }

    if (ev.kind === 'escalation') {
      return <ThreadQuestionDecision key={ev.id} event={ev} otherBranch={otherBranch}
        busyAction={busyAction} draft={escalationDrafts[ev.id]}
        onDraftChange={value => setEscalationDrafts(prev => ({ ...prev, [ev.id]: value }))}
        onReply={handleReplyEscalation} />;
    }

    if (ev.kind === 'child_receipt') {
      const childId = typeof payload.childThreadId === 'string' ? payload.childThreadId : '';
      const childTitle = typeof payload.childTitle === 'string' ? payload.childTitle : '子线程回执';
      const blackboardKey = typeof payload.blackboardKey === 'string' ? payload.blackboardKey : '';
      const failed = payload.failed === true || payload.status === 'failed';
      return (
        <div key={ev.id} className={`t2-receipt-card${failed ? ' is-danger' : ''}`}>
          <div className="t2-receipt-head">
            {failed ? <XCircle size={13} /> : <CheckCircle2 size={13} />}
            <strong>{childTitle}</strong>
            {blackboardKey && <code className="t2-bb-key">{blackboardKey}</code>}
            <time className="t2-msg-time" title={new Date(ev.createdAt).toLocaleString()}>{formatRelativeTime(ev.createdAt)}</time>
            {childId && (
              <button
                type="button"
                className="t2-link-btn"
                onClick={() => openChildThread(childId)}
              >
                进入子线程
              </button>
            )}
          </div>
          {ev.content && <div className="t2-receipt-body"><Markdown>{ev.content}</Markdown></div>}
        </div>
      );
    }

    // system_notice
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
      const verdictTone = reviewVerdict === 'approved'
        ? 'approved'
        : reviewVerdict === 'changes_requested'
          ? 'changes'
          : 'commented';
      return (
        <div key={ev.id} id={'turn-' + ev.id} className={`t2-review-notice is-${verdictTone}`}>
          <div className="t2-review-notice-head">
            <span className="t2-review-notice-title">
              {reviewVerdict === 'approved'
                ? <CheckCircle2 size={14} aria-hidden="true" />
                : <Sparkles size={14} aria-hidden="true" />}
              <strong>AI 代码初审</strong>
              {reviewerName && <span className="t2-review-notice-reviewer">{reviewerName}</span>}
            </span>
            <span className={`t2-review-notice-badge is-${verdictTone}`}>{verdictLabel}</span>
            {notesCount > 0 && (
              <button
                type="button"
                className="t2-review-notice-link"
                onClick={() => switchTab('diff')}
              >
                {notesCount} 条批注
              </button>
            )}
            <time className="t2-review-notice-time">{formatRelativeTime(ev.createdAt)}</time>
          </div>
          {reviewBody && (
            <div className="t2-review-notice-body">
              <Markdown>{reviewBody}</Markdown>
            </div>
          )}
        </div>
      );
    }

    const isLongNotice = ev.content.length > 120 || ev.content.includes('\n');
    return (
      <div key={ev.id} className={`t2-system-notice${isLongNotice ? ' is-multiline' : ''}`}>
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
      <div className="t2-page">
        <div className="t2-empty-state">
          <h2>未找到该协作线程</h2>
          <p>对话可能已被删除。请返回项目选择其他对话。</p>
          <button type="button" className="primary-button t2-btn" onClick={() => onNavigate({ view: 'inbox', cwd })}>
            返回项目
          </button>
        </div>
      </div>
    );
  }

  const fileRoot = detail?.runtimeLocation?.cwd || cwd;
  const directoryProps = {
    transcript, cwd: fileRoot, context, onVisit: visitRound,
    reading: canvas.reader || transcript.byId.get(chatOutlineEventIds[chatOutlineActive])?.id || '',
    onClose: () => setDirectoryOpen(false),
  };
  const pathNumbers = contextNumbers(transcript, context.ids);
  const branchBar = activeChatBranch && !context.manual && (
    <nav className="t2-chat-branch-bar" aria-label="续聊路径">
      <div className="t2-chat-branch-info">
        <GitFork size={13} aria-hidden="true" />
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
      {!board && activeChatBranch.lineageRounds.length < activeChatBranch.totalRounds &&
        <button type="button" className="t2-chat-branch-all"
          onClick={() => { setBrowseAll(!browseAll); setPinned(true); }}>
          {browseAll ? '只看当前支路' : '显示全部 ' + activeChatBranch.totalRounds + ' 轮'}
        </button>}
      <button type="button" className="t2-chat-branch-all" onClick={() => pickBranch('')}
        title="恢复默认续聊路径" aria-label="恢复默认续聊路径"><X size={14} /></button>
    </nav>
  );
  const isTurnActive = isRunning || thread.internalSubstate === 'awaiting_permission';
  const modelPickerControl = <ThreadModelPicker locked cwd={cwd} label="切换模型"
    disabled={busyAction === 'discard'}
    deferredNotice={isTurnActive ? '当前回复不受影响，切换后从下一轮生效' : undefined}
    executors={[{ value: thread.engineId, engineId: thread.engineId,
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
  const modelPicker = thread.engineId === 'pi-studio' ? (
    <div className="t2-composer-footer-tools">
      <ContextUsageChip
        compact
        align="right"
        sessionId={threadContextControl.sessionId}
        usage={threadContextControl.usage}
        policy={threadContextControl.policy}
        latestTrace={threadContextControl.latestTrace}
        compacting={threadContextControl.compacting}
        disabled={!threadContextControl.canCompact}
        onCompact={() => { void threadContextControl.compact(); }}
        onOpenPolicySettings={onOpenSettings ? () => onOpenSettings('harness') : undefined}
      />
      {modelPickerControl}
    </div>
  ) : modelPickerControl;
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

      {renaming ? (
        <input aria-label="编辑对话标题"
          className="t2-title-input"
          value={renameDraft}
          autoFocus
          onChange={(e) => setRenameDraft(e.target.value)}
          onCompositionStart={() => { renameComposingRef.current = true; }}
          onCompositionEnd={() => { renameComposingRef.current = false; }}
          onBlur={() => void handleCommitRename()}
          onKeyDown={(e) => {
            if (renameComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleCommitRename();
            } else if (e.key === 'Escape') {
              setRenaming(false);
            }
          }}
        />
      ) : (
        <ThreadIdentity key={thread.id} thread={thread} location={detail?.runtimeLocation}
          state={headerState} label={threadLabel} onFocus={focusHeaderTarget}
          onRename={() => {
            setRenameDraft(thread.title);
            setRenaming(true);
          }} />
      )}
    </>
  );

  const headerRight = (
    <>
      {activeTab === 'diff' && thread.kind !== 'race_group' && hasDiffChanges && (
        <>
          <button
            type="button"
            className={`t2-icon-btn t2-corner-btn${thread.verifyStatus === 'passed' ? ' is-passed' : thread.verifyStatus === 'failed' ? ' is-failed' : ''}`}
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
          </button>

          <button
            type="button"
            className={`t2-icon-btn t2-corner-btn${busyAction === 'review' ? ' is-busy' : ''}`}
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

          {thread.displayState !== 'settled' && (
            <div className="t2-delivery-wrap" ref={deliveryRef}>
              <button
                type="button"
                className="t2-icon-btn t2-corner-btn"
                aria-label="交付变更"
                aria-expanded={deliveryMenuOpen}
                title={busyAction === 'deliver' ? '正在交付变更…' : '交付变更'}
                disabled={Boolean(busyAction) || isRunning}
                onClick={() => setDeliveryMenuOpen((v) => !v)}
              >
                {busyAction === 'deliver' ? (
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
                  ] as const).map(({ mode, Icon }) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitem"
                      className="t2-pop-item"
                      onClick={() => void handleDeliver(mode)}
                    >
                      <Icon size={13} aria-hidden="true" />
                      <span>{DELIVERY_LABEL[mode]}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <span className="t2-header-sep" aria-hidden="true" />
        </>
      )}

      {children.length > 0 && thread.kind !== 'race_group' && (
        <button
          type="button"
          className={`t2-icon-btn t2-corner-btn${workersOpen ? ' is-active' : ''}${hasRunningWorker ? ' is-running' : ''}`}
          title={`子线程协作（${completedWorkers}/${children.length}）`}
          aria-label={`子线程协作（${completedWorkers}/${children.length}）`}
          aria-expanded={workersOpen}
          aria-controls="thread-workers-float"
          onClick={() => setWorkersOpen((v) => !v)}
        >
          <Workflow size={14} />
          <span className="t2-corner-badge" aria-hidden="true">
            {children.length}
          </span>
        </button>
      )}

      {activeTab === 'chat' && transcript.rounds.length > 1 && (
        <button type="button" className="t2-icon-btn t2-corner-btn" title="搜索并定位轮次"
          aria-label="打开轮次目录" aria-haspopup="dialog" aria-expanded={directoryOpen} onClick={() => setDirectoryOpen(true)}>
          <ListTree size={14} />
        </button>
      )}
      <button
        type="button"
        className="t2-icon-btn t2-corner-btn"
        title={threadTodo.badge.title}
        aria-label="任务清单"
        aria-expanded={todoTabActive}
        aria-controls="thread-todo-drawer"
        onClick={toggleTodoTab}
      >
        <SquareCheck size={14} />
      </button>

      <button
        type="button"
        className="t2-icon-btn t2-corner-btn"
        title={blackboard.length > 0 ? `线程检查器（共享黑板 ${blackboard.length} 项）` : '打开/收起线程检查器'}
        aria-label="检查器" aria-expanded={inspectorTabActive} aria-controls="thread-inspector"
        onClick={toggleInspectorTab}
      >
        <GitPullRequest size={14} />
        {blackboard.length > 0 && (
          <span className="t2-corner-badge" aria-hidden="true">
            {blackboard.length}
          </span>
        )}
      </button>

      {fileTrigger}
      <div className="t2-popover-anchor" ref={overflowRef}>
        <button
          type="button"
          className="t2-icon-btn"
          aria-label="更多线程操作" aria-expanded={overflowOpen}
          onClick={() => setOverflowOpen((v) => !v)}
        >
          <MoreHorizontal size={14} />
        </button>
        {overflowOpen && (
          <div className="t2-popover t2-overflow-popover">
            <button
              type="button"
              className="t2-pop-item"
              onClick={() => {
                setOverflowOpen(false);
                setRenameDraft(thread.title);
                setRenaming(true);
              }}
            >
              <Pencil size={13} />
              <span>重命名</span>
            </button>
            <button
              type="button"
              className="t2-pop-item"
              disabled={Boolean(busyAction)}
              onClick={() => void handleAutoTitle()}
            >
              {busyAction === 'auto-title' ? <LoadingIndicator size={13} /> : <Sparkles size={13} />}
              <span>AI 生成名称</span>
            </button>
            <button
              type="button"
              className="t2-pop-item"
              onClick={() => {
                setOverflowOpen(false);
                if (requestEventsOpen) activatePanelTab('线程调用记录');
                else setRequestEventsOpen(true);
              }}
            >
              <Activity size={13} />
              <span>调用记录</span>
            </button>
            {isRunning && (
              <button type="button" className="t2-pop-item" onClick={() => { setOverflowOpen(false); void handleStop(); }}>
                <Square size={13} />
                <span>{reply.multiple ? '停止全部分支' : '停止运行'}</span>
              </button>
            )}
            {thread.branchName && (
              <button
                type="button"
                className="t2-pop-item"
                onClick={() => {
                  setOverflowOpen(false);
                  void copyTeamText(thread.branchName).then((ok) => {
                    if (ok) toast.info(`已复制分支 ${thread.branchName}`);
                  });
                }}
              >
                <Copy size={13} />
                <span>复制分支名</span>
              </button>
            )}
            {thread.worktreeId && (
              <button type="button" className="t2-pop-item" onClick={() => void handleDiscardWorktree()}>
                <Undo2 size={13} />
                <span>放弃 Worktree 改动</span>
              </button>
            )}
            {thread.displayState !== 'settled' && (
              <button type="button" className="t2-pop-item" onClick={() => void handleArchive()}>
                <Archive size={13} />
                <span>归档线程</span>
              </button>
            )}
            <div className="t2-pop-divider" />
            <button type="button" className="t2-pop-item is-danger" onClick={() => void handleDelete()}>
              <Trash2 size={13} />
              <span>删除线程</span>
            </button>
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="t2-thread-page">
      {headerSlots ? (
        <>
          {headerSlots.left && createPortal(headerLeft, headerSlots.left)}
          {headerSlots.right && createPortal(headerRight, headerSlots.right)}
        </>
      ) : (
        <header className="t2-thread-header">
          <div className="t2-thread-header-left">{headerLeft}</div>
          <div className="t2-thread-header-right">{headerRight}</div>
        </header>
      )}

      {/* Main Content + Optional Right Inspector */}
      <div className="t2-thread-body" data-view={activeTab}>
        <div className="t2-thread-stage">
          {workersOpen && children.length > 0 && thread.kind !== 'race_group' && (
            <aside
              id="thread-workers-float"
              className="t2-worker-float"
              aria-label="并行子线程进度"
            >
              <div className="t2-worker-float-head">
                <Workflow size={13} aria-hidden="true" />
                <span>子线程协作</span>
                <span className="t2-count-pill">
                  {completedWorkers}/{children.length}
                </span>
                <button
                  type="button"
                  className="t2-icon-btn"
                  aria-label="收起子线程浮窗"
                  onClick={() => setWorkersOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
              {thread.internalSubstate === 'relay_cap' && (
                <div className="t2-worker-float-relay">
                  <button
                    type="button"
                    className="primary-button t2-btn t2-btn-sm"
                    onClick={() => void window.piApi.teamThreadContinueRelay(thread.id).then(() => loadDetail(true))}
                  >
                    <RefreshCw size={11} />
                    <span>继续自动接力</span>
                  </button>
                </div>
              )}
              <div className="t2-worker-float-list">
                {children.map((child) => {
                  const childBot = child.botPresetId ? botsById[child.botPresetId] : undefined;
                  return (
                    <button
                      key={child.id}
                      type="button"
                      className={`t2-worker-row is-${child.displayState}`}
                      title={`进入子线程：${child.title}`}
                      onClick={() => openChildThread(child.id)}
                    >
                      <span className={`t2-sb-dot is-${child.displayState}`}>
                        {child.displayState === 'running' ? <LiveIndicatorGlyph /> : <i />}
                      </span>
                      {childBot?.avatarId ? (
                        <TeamBotAvatar id={childBot.avatarId} className="t2-avatar-xs" />
                      ) : (
                        <TeamEngineIcon engineId={child.engineId || 'pi-studio'} size={14} />
                      )}
                      <span className="t2-worker-row-title">{child.title}</span>
                      <span className="t2-worker-row-state">
                        {child.displayState === 'ready' && child.changedFiles > 0 ? (
                          <>
                            <span className="t2-diff-add">+{child.addedLines}</span>
                            <span className="t2-diff-del">-{child.removedLines}</span>
                          </>
                        ) : (
                          child.displayState === 'ready' ? '已回复' : SUBSTATE_LABEL[child.internalSubstate] || DISPLAY_STATE_LABEL[child.displayState]
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>
          )}

          {thread.kind === 'race_group' ? (
            <TeamRaceCompareView
              thread={thread}
              onNavigate={onNavigate}
              onRefreshThread={() => loadDetail(true)}
            />
          ) : activeTab === 'terminal' ? (
            <TeamThreadTerminal
              thread={thread}
              worktreeSetup={worktreeSetup}
              onOpenFile={onOpenFile}
              onOpenUrl={(url) => {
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
              }}
              onSendToChat={(text, submit) => {
                switchTab('chat');
                if (submit) {
                  void window.piApi.teamThreadSend(thread.id, { content: text })
                    .then(() => loadDetail(true))
                    .catch((cause) => toast.error(errorText(cause)));
                } else {
                  setInputText((prev) => (prev ? `${prev}\n\n${text}` : text));
                }
              }}
              onOpenSettings={onOpenSettings ? () => onOpenSettings('terminal') : undefined}
            />
          ) : activeTab === 'diff' ? (
            <TeamThreadDiffView
              thread={thread}
              diff={diff}
              loading={diffLoading}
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
          {thread.kind !== 'race_group' && (
            <div className={'t2-chat-shell' + (board ? ' is-board' : '') + (canvas.reader ? ' is-reading' : '')} hidden={!transcriptVisible}>
              {directoryOpen && <RoundDirectoryDialog {...directoryProps} />}
              {!board && branchBar}
              {/* Render the current failure once, following its turn. */}
              <div className="t2-chat-feed-wrap">
                {canvas.reader && <RoundDirectory {...directoryProps} onClose={() => canvas.showCard(canvas.reader)} />}
                {board && transcript.rounds.length > 0 && <RoundToolbar path={branchBar} onDirectory={() => setDirectoryOpen(true)} canvas={canvas} count={transcript.rounds.length}
                  pending={pendingDecisions.length} onPending={() => {
                    const last = pendingDecisions.findIndex(item => item.id === lastLocatedDecision.current);
                    const next = pendingDecisions[(last + 1) % pendingDecisions.length];
                    lastLocatedDecision.current = next.id;
                    revealChatTurn(next.id);
                  }} />}
                {activeTab === 'chat' && chatOutlineItems.length >= 2 && (
                  <ConversationOutline
                    items={chatOutlineItems}
                    activeIndex={chatOutlineActive}
                    onJump={jumpToChatOutlineIndex}
                  />
                )}
                <div className="t2-chat-feed" role="region" aria-label={activeTab === 'board' ? '按轮次阅读对话' : '对话记录'} ref={feedRef} onScroll={board ? undefined : handleFeedScroll} onWheel={board ? undefined : handleFeedWheel}>
                  <div className="t2-chat-feed-inner" ref={feedInnerRef}>
                  {visibleEvents.length === 0 && !thread.lastError ? (
                    <div className="t2-chat-empty">
                      <TeamEngineIcon engineId={thread.engineId || 'pi-studio'} size={28} />
                      <p>从下方发送第一条消息</p>
                    </div>
                  ) : (
                    <ThreadPanelContent active={transcriptVisible}>
                      {() => (
                        <BoardView
                          cwd={fileRoot} board={activeTab === 'board'}
                          transcript={transcript}
                          visibleEvents={visibleEvents}
                          renderEvent={renderEvent}
                          onRead={changeReadingView}
                          onBranch={pickBranch}
                          onToggle={toggleContext}
                          context={context}
                          canvas={canvas}
                          onStop={handleStop}
                          busy={Boolean(busyAction) || sending}
                          branchId={context.manual ? undefined : activeChatBranch?.targetRound.id}
                        />
                      )}
                    </ThreadPanelContent>
                  )}
                  {reviewProgress?.active && (
                    <div className="t2-review-notice" role="status" id={'turn-review-' + reviewProgress.reviewId}>
                      <LoadingIndicator size={14} /> {reviewProgress.detail || '正在审查代码变更…'}
                    </div>
                  )}
                  {showFailure && !inlineFailureTurnId && (
                    <div
                      className="t2-msg-error-card t2-thread-banner"
                      data-tone={thread.internalSubstate === 'interrupted' || thread.internalSubstate === 'stopped' ? 'warning' : 'error'}
                      role="alert"
                      id={lastTurn ? 'turn-error-' + lastTurn.id : undefined}
                    >
                      <div className="t2-msg-error-head">
                        <AlertTriangle size={15} aria-hidden="true" />
                        <span className="t2-msg-error-summary">
                          {thread.lastError
                            ? summarizeThreadError(thread.lastError)
                            : (thread.internalSubstate === 'stopped' ? '执行已手动停止。' : thread.internalSubstate === 'interrupted' ? '上次运行已中断。' : '执行失败。')}
                        </span>
                        <button
                          type="button"
                          className="primary-button t2-btn t2-btn-sm"
                          disabled={!!busyAction || sending}
                          onClick={() => void retryThread()}
                        >
                          {canResumePartialProgress ? <Play size={12} /> : <RefreshCw size={12} />}
                          <span>{busyAction === 'retry' ? retryBusyLabel : retryActionLabel}</span>
                        </button>
                      </div>
                      {thread.lastError && thread.lastError.trim() !== summarizeThreadError(thread.lastError) && (
                        <details className="t2-msg-error-details">
                          <summary>查看错误详情</summary>
                          <pre>{thread.lastError}</pre>
                        </details>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              </div>

              {!board && !pinnedToBottom && (
                <div className="t2-jump-latest">
                  <JumpToLatestButton onClick={jumpToLatest} />
                </div>
              )}

              {dockTodo && <TurnTaskChecklist key={dockTurn} details={dockTodo} live placement="dock" onOpenHistory={openTodoHistory} />}
              {transcriptVisible && <TeamRichComposer
                ref={composerRef}
                scope={`chat:${thread.id}`}
                cwd={cwd}
                value={inputText}
                onChange={setInputText}
                ariaLabel="继续对话"
                placeholder={
                  context.manual ? '发起新一轮对话…' : reply.needsSelection ? (chatBranchTargetId ? '请确认当前支路或重新选择上下文' : '请在画板中选择要补充的回答') : composerRunning
                    ? '补充要求或提供更多信息…'
                    : '继续对话…'
                }
                disabled={sending}
                submitting={sending}
                running={composerRunning}
                showDictation
                variant="chat"
                tools={context.answers.length > 0 && <RoundContextPicker cwd={fileRoot} key={thread.id} context={context} transcript={transcript}
                  disabled={sending} onChange={setPickedTurns} branch={Boolean(activeChatBranch)} />}
                footerExtra={modelPicker}
                onStop={composerRunning && !reply.needsSelection ? () => handleStop(reply.steer) : undefined}
                onSubmit={handleSendMessage}
              />}
            </div>
          )}
        </div>

        {todoOpen && (
          <TeamThreadTodoDrawer
            threadTitle={thread.title}
            todoState={threadTodo}
            historyRequest={todoHistoryRequest}
            onClose={() => { setTodoOpen(false); setTodoHistoryRequest(0); }}
          />
        )}

        {inspectorOpen && (
          <TeamThreadInspector
            thread={thread}
            children={children}
            blackboard={blackboard}
            diff={diff}
            worktreeSetup={worktreeSetup}
            onClose={() => setInspectorOpen(false)}
            onJumpToFile={(filePath) => {
              setInspectorOpen(false);
              setSelectedDiffFile(filePath);
              switchTab('diff');
            }}
            onRefresh={() => Promise.all([loadDetail(true), loadDiff(true), loadMetaResources()]).then(() => undefined)}
            onVerify={handleVerify}
            verifying={busyAction === 'verify'}
          />
        )}
      </div>

      {conflictReport && (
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

      <TeamTurnRequestsDrawer
        key={requestTarget?.eventId}
        target={requestTarget}
        onClose={() => setRequestTarget(null)}
      />

      {requestEventsOpen && (
        <ThreadRequestEventsDrawer
          threadId={thread.id}
          threadTitle={thread.title}
          onClose={() => setRequestEventsOpen(false)}
          onOpenSettings={onOpenSettings ? () => {
            setRequestEventsOpen(false);
            onOpenSettings('request-events');
          } : undefined}
        />
      )}

      {confirmation.dialog}
    </div>
  );
}
