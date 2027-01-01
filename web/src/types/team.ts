import type { TurnMetrics } from './usage-types';
import type { SubagentProfile, SubagentProfileResources } from './subagent-types';

export type TeamBotRoleKind = 'lead' | 'worker' | 'reviewer' | 'researcher';
export type TeamIsolationMode = 'worktree' | 'workspace';
export type TeamDeliveryMode = 'merge' | 'apply' | 'pr';
export type TeamEnginePermissionMode = 'cli_default' | 'workspace_auto' | 'full_auto';
export type TeamEngineLaunchMode = 'chat' | 'terminal';
export type TeamEngineReasoning = import('./model-types').ThinkingLevel;
export type TeamCapabilityMode = 'cli_native' | 'overlay_studio';
export type TeamVisualTheme = 'anime' | 'sculpture';

// ---- Multi-Agent Workbench v2.0 Core Domain Types ----
export type TeamThreadKind = 'standalone' | 'orchestrator' | 'worker';
export type TeamThreadDisplayState = 'pending' | 'running' | 'needs_you' | 'ready' | 'settled';
export type TeamThreadLaunchMode = 'direct' | 'plan' | 'autonomous';
export type TeamThreadTab = 'board' | 'chat' | 'code' | 'terminal' | 'diff';
export type TeamRoute =
  | { view: 'inbox'; cwd?: string }
  | { view: 'members'; subview?: 'bots' | 'templates' }
  | { view: 'new'; cwd?: string }
  | { view: 'thread'; cwd: string; threadId: string; tab?: TeamThreadTab; focusManager?: boolean };
export type TeamThreadEventKind =
  | 'user_message'
  | 'agent_turn'
  | 'plan_proposal'
  | 'permission_request'
  | 'escalation'
  | 'child_receipt'
  | 'system_notice';
export type TeamPermissionDecision = 'allow_once' | 'allow_turn' | 'allow_always' | 'deny';

export type TeamCustomEngineConfig = {
  binaryPath?: string;
  args?: string[];
  env?: Record<string, string>;
};

export type EngineSetupAction = 'install' | 'update' | 'remove' | 'login';
export type EngineConnection = { target: string; key: string; secretName: string; baseUrl: string };
type EngineProfile = { directory: string; managed: boolean; file: string; available: boolean };
export type EngineInstallation = { mode: 'managed' | 'system'; directory: string; config?: EngineProfile; token: string };
export type TeamEngineInfo = {
  setup?: {
    choices: EngineInstallation[];
    packageName: string;
    directory?: string;
    config?: EngineProfile;
    removal?: { source: string; token: string }; loginProviders?: Record<string, string>; target: string; install: string; login: boolean; keys: string[]; endpoint: boolean };
  managed?: boolean;
  authStatus?: TeamEngineHealthResult['authStatus'];
  authDetail?: string;
  id: string;
  name: string;
  vendor: string;
  group: 'builtin' | 'international' | 'domestic' | 'opensource' | 'custom';
  description: string;
  binaries: string[];
  protocol: 'durable' | 'stream-json' | 'pty';
  supportsChat: boolean;
  supportsTerminal: boolean;
  supportsResume: boolean;
  locationSupport: ('local' | 'remote_ssh')[];
  skillDirs: string[];
  mcpInjection: string;
  installHint: string;
  installCommand?: string;
  reasoningLevels: TeamEngineReasoning[];
  available: boolean;
  binaryPath: string;
  version: string;
  error: string;
  checkedAt: number;
};

export type TeamExecutionHost = {
  trusted?: boolean;
  id: string;
  name: string;
  kind: 'local' | 'remote_ssh';
  status: string;
  host: string;
  defaultWorkdir: string;
};

export type TeamBot = Pick<SubagentProfile, 'id' | 'name'> & Partial<Omit<SubagentProfile, 'id' | 'name'>> & {
  roomRoleIssue?: { kind: 'harness' | 'permission' | 'tool'; message: string };
  hasExecutionBinding?: boolean;
  title?: string;
  roleKind?: TeamBotRoleKind;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  customEngine?: TeamCustomEngineConfig;
  defaultIsolation?: TeamIsolationMode;
  autoAcceptTasks?: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export type TeamBotInput = Omit<TeamBot, 'id' | 'createdAt' | 'updatedAt' | 'roomRoleIssue'> & { id?: string; chat?: import('./chat-bot').BotChatDefaults };

type CandidateId = 'A' | 'B';

export type ParallelDraft = {
  goal: string;
  criteria: string[];
  candidates: {
    id: CandidateId;
    roleId: string;
    requirement: string;
    writePaths: string[];
    independent: true;
  }[];
};

export type ParallelCandidate = {
  id: CandidateId;
  roleId: string;
  taskId: string;
  status: 'queued' | 'running' | 'pending' | 'passed' | 'failed' | 'manual' | 'accepted' | 'error' | 'cancelled';
  revision: string;
  files: string[];
  message?: string;
  branch: string;
  bytes: number;
  cleaned: boolean;
  canApply: boolean;
  canClean: boolean;
  canVerify: boolean;
};

type ParallelOperation = { candidateId: CandidateId; revision: string; operationId: string };
type ParallelScope = { roomId: string; batchId: string };
export type ParallelTarget = ParallelScope & Omit<ParallelOperation, 'operationId'> & { taskId: string };
export type ParallelAction = ParallelScope & (
  | (ParallelOperation & { kind: 'apply' | 'clean' | 'verify' | 'inspect' })
  | (ParallelOperation & { kind: 'accept'; checked: string[] })
  | { kind: 'decline'; operationId: string; revision: string }
);
/** A plain inspection reads the group. An operation-scoped inspection reconciles its receipt. */
export type ParallelRequest = (ParallelScope & { kind: 'inspect' }) | ParallelAction;

export type ParallelGroup = ParallelScope & {
  roomName: string;
  baseline: string;
  goal: string;
  criteria: string[];
  phase: 'preparing' | 'blocked' | 'running' | 'finished' | 'applying' | 'applied' | 'unknown';
  error?: string;
  winner?: CandidateId;
  declined?: boolean;
  declineRevision?: string;
  candidates: ParallelCandidate[];
  operation?: ParallelOperation & { kind: 'apply' | 'clean' };
};

export type TeamPlanConsent = {
  parallelOptions?: ParallelDraft;
  boardHandoff?: TeamDeliveryDraft['boardHandoff'];
  remoteTextConsents?: { key: string; memberId: string; version: string; text: string }[];
  allowWorkspaceEdits?: boolean;
  workspaceHarnessConsents?: { roleId: string; harnessId: string }[];
};

export type TeamBotTemplateCategoryId = 'lead' | 'engineering' | 'quality' | 'research' | 'custom';

export type TeamBotTemplateRecord = {
  id: string;
  name: string;
  title: string;
  category: TeamBotTemplateCategoryId;
  avatarId: string;
  roleKind: TeamBotRoleKind;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  defaultIsolation?: TeamIsolationMode;
  tags: string[];
  description: string;
  instructions: string;
  builtin: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export type TeamBotTemplateInput = Partial<Omit<TeamBotTemplateRecord, 'builtin' | 'createdAt' | 'updatedAt'>> & {
  name: string;
};

export type TeamEnginePreference = {
  connection?: EngineConnection | null;
  enabled: boolean;
  defaultModel: string;
  defaultReasoning: TeamEngineReasoning;
  defaultPermissionMode: TeamEnginePermissionMode;
  harnessProfileId?: string;
  extraArgs: string;
  binaryOverride: string;
};

export type TeamEngineHealthResult = {
  engineId: string;
  ok: boolean;
  available: boolean;
  version: string;
  binaryPath: string;
  authStatus: 'ready' | 'configured' | 'unconfigured' | 'unknown' | 'missing';
  authDetail: string;
  mcpSupported: boolean;
  checkedAt: number;
  durationMs: number;
};

export type TeamSettings = {
  maxConcurrentTasks: number;
  globalConcurrencyCap: number;
  defaultDeliveryByWorkspace: Record<string, TeamDeliveryMode>;
  maxAutoRelays?: number;
  autoReviewOnComplete?: boolean;
  defaultReviewerBotId?: string;
  autoCleanupWorktreeOnDelivery?: boolean;
  defaultIsolation?: TeamIsolationMode;
  defaultEngineId?: string;
  visualTheme?: TeamVisualTheme;
  idleTerminalHibernateMinutes?: number;
  engines?: Record<string, TeamEnginePreference>;
};

export type TeamBlackboardArtifact = {
  ref: string;
  kind?: string;
  desc?: string;
};

export type TeamBlackboardCodeRef = {
  branch?: string;
  commit?: string;
  contractFiles?: string[];
};

export type TeamBlackboardEntry = {
  roomTaskId?: string;
  remoteSource?: { planId: string; answerEventId: string; hostName: string; workdir: string; attempt: number };
  rootThreadId: string;
  key: string;
  producerThreadId: string;
  summary: string;
  data: Record<string, unknown>;
  artifacts: TeamBlackboardArtifact[];
  codeRef: TeamBlackboardCodeRef;
  updatedAt: number;
};

export type TeamRemoteTarget = {
  hostId: string;
  hostName: string;
  workdir: string;
  engineId: string;
  model: string;
  version: string;
  instructions: string;
};

export type TeamRemoteMember = {
  target: TeamRemoteTarget;
  candidate?: TeamRemoteTarget;
  issue?: string;
  confirmed: boolean;
  pending?: {
    answerEventId: string;
    requestKey: string;
    state: 'start_unknown' | 'stop_unknown' | 'running' | 'output_incomplete';
    reason?: string;
    attempt: number;
  };
};

export type TeamThread = {
  /** Thread-list navigation hint only. Verify the room's batch before displaying execution data. */
  deliveryOrigin?: { roomId: string; batchId: string };
  remote?: TeamRemoteMember;
  id: string;
  roomId?: string;
  seqNo: number;
  workspace: string;
  kind: TeamThreadKind;
  parentThreadId: string;
  groupReview?: boolean;
  groupMerged?: boolean;
  unusedInvitation?: boolean;
  title: string;
  description: string;
  acceptanceCriteria: string;
  displayState: TeamThreadDisplayState;
  internalSubstate: string;
  botPresetId: string;
  engineId: string;
  model: string;
  reasoning: TeamEngineReasoning;
  permissionMode: TeamEnginePermissionMode;
  isolation: TeamIsolationMode;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  executionHostId: string;
  engineSessionId: string;
  durableConversationId: string;
  inputKeys: string[];
  resultEnvelope: TeamBlackboardEntry | null;
  verifyStatus: 'none' | 'running' | 'passed' | 'failed';
  verifySummary: Record<string, unknown>;
  reviewVerdict: '' | 'approved' | 'commented' | 'changes_requested';
  addedLines: number;
  removedLines: number;
  changedFiles: number;
  totalTokens: number;
  totalCostUsd: number;
  autoRelayCount: number;
  autoAdvance: boolean;
  lastError: string;
  createdAt: number;
  updatedAt: number;
  settledAt?: number;
  dependsOnIds: string[];
};

export type TeamPlanNode = {
  parallelGroupId?: string;
  candidateId?: CandidateId;
  remoteText?: { memberId: string; version: string; hostName: string; workdir: string };
  key: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  engineId?: string;
  botPresetId?: string;
  assigneeName?: string;
  writePaths?: string[];
  model?: string;
  isolation?: TeamIsolationMode;
  dependsOnKeys?: string[];
  inputKeys?: string[];
};

export type TeamThreadEvent = {
  id: string;
  threadId: string;
  turnNo: number;
  kind: TeamThreadEventKind;
  content: string;
  payload: Record<string, unknown> & { turnMetrics?: TurnMetrics; roomReview?: TeamRoomReview };
  resolved: boolean;
  createdAt: number;
};

export type ThreadAnswerAnchor = { roundId: string; answerEventId: string };
export type ThreadFileRef = {
  path: string;
  name: string;
  kind: 'workspace' | 'attachment';
  bytes?: number;
  isDirectory?: boolean;
  marker?: string;
};
export type ThreadImageAsset = { assetId: string; alt: string; ownerEventId?: string };
export type ThreadImageInput = { dataUrl: string; alt?: string };
export type TeamThreadMessage = {
  roomChat?: boolean;
  boardHandoff?: TeamDeliveryDraft['boardHandoff'];
  remoteVersion?: string;
  remoteExcerpts?: { answerEventId: string; text: string }[];
  launchMode?: 'direct' | 'plan';
  rework?: boolean;
  skipProjectMemory?: boolean;
  cliMemory?: import('./role-memory').CliMemorySelection;
  steerAnswerEventId?: string;
  expectedRoomTaskId?: string | null;
  content: string;
  requestId?: string;
  focus?: string;
  from?: ThreadAnswerAnchor;
  quoted?: ThreadAnswerAnchor;
  contextAnswerIds?: string[];
  referencedFiles?: ThreadFileRef[];
  images?: ThreadImageInput[];
};

export type TeamThreadRuntimeLocation = {
  kind: 'worktree' | 'worktree_pending' | 'shared';
  branch: string;
  cwd: string;
  baseBranch?: string;
  hadMissingWorktree?: boolean;
};

export type TeamDeliveryDraft = {
  goal: string;
  scope: string;
  acceptanceCriteria: string;
  materialIds?: string[];
  boardHandoff?: { boardId: string; handoffId: string; digest: string };
};

export type TeamDeliveryPreview = TeamDeliveryDraft & {
  reworkLimit?: number;
  requestId: string;
  branch: string;
  head: string;
  verifyCommand: string;
  roles: { id: string; name: string; roleKind: string; model: string }[];
  materials?: { eventId: string; version: string; text: string }[];
};

export type TeamDeliveryBatch = TeamDeliveryPreview & {
  roomId: string;
  batchId: string;
  threadId: string;
  stage: 'planning' | 'executing' | 'integrating' | 'verifying' | 'reviewing' | 'merging' | 'checking'
    | 'delivered' | 'cancelled' | 'manual';
  reason: string;
  reworks?: { reason: string; titles: string[] }[];
  tasks: { threadId: string; title: string; name: string; state: TeamThreadDisplayState; changed: boolean }[];
  candidate?: string;
  pendingCommit?: string;
  patch?: string;
  receipt?: {
    sha: string; branch: string; review: string; verified: boolean; summary: string;
    files: { name: string; added: number; removed: number }[];
  };
};

export type TeamRoomReview = {
  disagreement?: boolean;
  eventId: string;
  planId: string;
  state: 'pending' | 'returned' | 'ended' | 'accepted';
  verdict: 'pass' | 'rework' | 'unknown';
  items: { taskId: string; memberId: string; title: string; reason: string }[];
  feedback?: string;
};

export type TeamRoomReviewInput = {
  action: 'return' | 'end' | 'accept';
  taskIds?: string[];
  feedback?: string;
};

export type TeamRoomBoard = {
  review?: TeamRoomReview;
  members: { id: string; name: string; engineId: string; state: TeamThreadDisplayState }[];
  tasks: {
    id: string; planId: string; memberId: string; answerId: string | null;
    title: string; key: string; dependsOnKeys: string[]; isolation: TeamIsolationMode;
    collaborationMode?: 'review' | 'discuss';
    remoteText?: TeamPlanNode['remoteText'];
    awaitingMerge?: boolean;
    awaitingOwnMerge?: boolean;
    invalidToolOutput?: boolean;
    status: 'queued' | 'assigned' | 'running' | 'blocked' | 'done' | 'cancelled';
    summary: string;
  }[];
};

export type TeamThreadDetail = {
  remote?: TeamRemoteMember;
  deliveryBatches?: TeamDeliveryBatch[];
  deliveryOrigin?: { roomId: string; batchId: string };
  memoryPending?: { id: string; sourceEventId: string }[];
  roomBoard?: TeamRoomBoard;
  thread: TeamThread;
  runtimeLocation?: TeamThreadRuntimeLocation | null;
  events: TeamThreadEvent[];
  children: TeamThread[];
  /** Read-only workspace member history, excluded from the active roster. */
  removedMembers?: TeamThread[];
  blackboard: TeamBlackboardEntry[];
  defaultDelivery: TeamDeliveryMode;
};

export type TeamThreadCreateInput = {
  launchMode?: TeamThreadLaunchMode;
  /** Idle workspace roster. An empty list creates a workspace with just the leader. */
  memberBotIds?: string[];
  kind?: TeamThreadKind;
  parentThreadId?: string;
  title?: string;
  prompt?: string;
  description?: string;
  acceptanceCriteria?: string;
  botPresetId?: string;
  engineId?: string;
  model?: string;
  reasoning?: TeamEngineReasoning;
  permissionMode?: TeamEnginePermissionMode;
  isolation?: TeamIsolationMode;
  executionHostId?: string;
  inputKeys?: string[];
  dependsOnIds?: string[];
  autoAdvance?: boolean;
  autoStart?: boolean;
  referencedFiles?: ThreadFileRef[];
  images?: ThreadImageInput[];
};

export type TeamRoomMemberChoice = { botPresetId: string; engineId?: string };
export type TeamRoomLeaderChoice = TeamRoomMemberChoice | { useDefault: true };

export type TeamThreadDiffFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
};

export type TeamThreadDiff = {
  revision?: string;
  threadId: string;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  status: string;
  changed: boolean;
  changedFiles: number;
  totalAdded: number;
  totalRemoved: number;
  files: TeamThreadDiffFile[];
  patch: string;
  inspectionError?: string;
};

export type TeamGroupMember = {
  id: string;
  title: string;
  state: 'waiting' | 'code' | 'result' | 'blocked' | 'merged';
  files: string[];
  reason: string;
};

/** Public view of a manual integration. The candidate's location stays in Electron. */
export type TeamGroupSnapshot = {
  threadId: string;
  status: 'pending' | 'available' | 'candidate' | 'stale' | 'merged';
  message: string;
  branch: string;
  head: string;
  revision: string;
  evidenceId: string;
  members: TeamGroupMember[];
  diff: TeamThreadDiff | null;
  verifyCommand: string;
  verification: {
    ok: boolean;
    command: string;
    stdout: string;
    stderr: string;
    exitCode: number;
    durationMs: number;
    ranAt: number;
  } | null;
  reviewPending?: boolean;
  review: {
    verdict: 'approved' | 'commented' | 'changes_requested';
    summary: string;
    notesCount: number;
  } | null;
  canMerge: boolean;
  sha: string;
  busy: '' | 'build' | 'verify' | 'review' | 'merge';
  busyId: string;
};

export type TeamMergeConflictItem = {
  filePath: string;
  kind: string;
  oursLabel: string;
  theirsLabel: string;
  baseContent: string;
  oursContent: string;
  theirsContent: string;
};

export type TeamMergeConflictFile = TeamMergeConflictItem;

export type TeamMergeConflictReport = {
  threadId: string;
  branchName: string;
  baseBranch: string;
  conflicts: TeamMergeConflictItem[];
};

export type TeamDeliverResult = {
  ok: boolean;
  mode: TeamDeliveryMode;
  changedFiles: number;
  thread: TeamThread;
  branchName?: string;
  targetBranch?: string;
  prTitle?: string;
  prBody?: string;
  autoStashed?: boolean;
  stashPopConflict?: boolean;
};

export type TeamAttentionNeedsYouItem = {
  id: string;
  kind: 'permission_request' | 'plan_proposal' | 'escalation' | 'interrupted' | 'failed' | 'relay_cap';
  threadId: string;
  threadSeqNo: number;
  threadTitle: string;
  workspace: string;
  engineId: string;
  botName: string;
  avatarId: string;
  content: string;
  payload: Record<string, unknown>;
  createdAt: number;
};

export type TeamAttentionReadyItem = {
  threadId: string;
  seqNo: number;
  title: string;
  kind: TeamThreadKind;
  parentThreadId: string;
  workspace: string;
  branchName: string;
  engineId: string;
  botName: string;
  avatarId: string;
  verifyStatus: 'none' | 'running' | 'passed' | 'failed';
  reviewVerdict: string;
  addedLines: number;
  removedLines: number;
  changedFiles: number;
  updatedAt: number;
};

export type TeamAttentionCounts = {
  total: number;
  needsYou: number;
  ready: number;
  running: number;
};

export type TeamAttentionSnapshot = {
  workspace: string;
  needsYou: TeamAttentionNeedsYouItem[];
  readyForReview: TeamAttentionReadyItem[];
  runningThreadIds: string[];
  needsYouThreadIds: string[];
  readyThreadIds: string[];
  counts: TeamAttentionCounts;
};

export type TeamReviewProgress = {
  reviewId: string;
  answerEventId?: string;
  active: boolean;
  stage: 'preparing' | 'reviewing' | 'reading' | 'thinking' | 'writing' | 'saving' | 'done' | 'failed';
  reviewerName?: string;
  filesCount?: number;
  detail?: string;
  chars?: number;
  startedAt?: number;
};

export type TeamStateChangedEvent = {
  workspace?: string;
  kind?: 'thread' | 'blackboard' | 'bot' | 'template' | 'settings' | 'memory';
  id?: string;
  meta?: boolean;
  deleted?: boolean;
  streaming?: boolean;
  streamEvent?: {
    id: string;
    content: string;
    payload: Record<string, unknown>;
  };
  reviewProgress?: TeamReviewProgress;
};

export type TeamThreadTerminalReplay = {
  cols: number;
  rows: number;
  steps: Array<{ type: 'data'; data: string } | { type: 'resize'; cols: number; rows: number }>;
  truncated: boolean;
};

export type TeamThreadTerminalState = {
  threadId: string;
  mode: 'shell' | 'pty';
  shell?: string;
  status: 'idle' | 'running' | 'hibernated' | 'exited' | 'error';
  cwd: string;
  branchName: string;
  isolated: boolean;
  port: number;
  exitCode: number | null;
  error: string;
  sequence: number;
  createdAt?: number;
  createdNow?: boolean;
  lastActivityAt: number;
  replay?: TeamThreadTerminalReplay;
  delta?: string;
  replayMode?: 'noop' | 'delta' | 'snapshot';
};

export type TeamThreadTerminalEvent =
  | { type: 'data'; threadId: string; data: string; sequence: number; chunks?: Array<{ sequence: number; data: string }> }
  | { type: 'status'; threadId: string; terminal: TeamThreadTerminalState };

export type TeamBotResources = SubagentProfileResources & {
  engines?: TeamEngineInfo[];
  hosts?: TeamExecutionHost[];
};

export type WorktreeSetupStatus = {
  exists: boolean;
  trusted: boolean;
  hasCommands: boolean;
  contentHash: string;
  config: {
    copyFiles: string[];
    setupCommand: string;
    verifyCommand: string;
    devCommand: string;
    teardownCommand: string;
  };
  parseError: string;
};

export type WorktreeVerifyResult = {
  ok: boolean;
  summary: {
    revision?: string;
    command: string;
    exitCode: number;
    durationMs: number;
    stdout: string;
    stderr: string;
    ranAt: number;
    port: number;
  };
  thread: TeamThread;
};

export type WorktreeCommandResult = {
  ok: boolean;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  command: string;
  isolated: boolean;
  cwdLabel: string;
  port: number;
};

export type ReviewScopeKind = 'team_thread' | 'conversation';
export type ReviewTargetKind = 'diff_line' | 'file_line' | 'browser_element' | 'screenshot_region';
export type ReviewSeverity = 'must_fix' | 'suggestion' | 'question';
export type ReviewAnnotationStatus = 'draft' | 'submitted' | 'resolved' | 'outdated';

export type ReviewAnnotation = {
  id: string;
  scopeKind: ReviewScopeKind;
  scopeId: string;
  targetKind: ReviewTargetKind;
  filePath: string;
  side: 'left' | 'right';
  startLine?: number;
  endLine?: number;
  codeSnippet: string;
  domSelector: string;
  attachmentPath: string;
  authorType: 'human' | 'reviewer_bot';
  authorId: string;
  severity: ReviewSeverity;
  body: string;
  status: ReviewAnnotationStatus;
  roundNo: number;
  createdAt: number;
  updatedAt: number;
};

export type ReviewAnnotationInput = {
  id?: string;
  scopeKind?: ReviewScopeKind;
  scopeId?: string;
  targetKind?: ReviewTargetKind;
  filePath?: string;
  side?: 'left' | 'right';
  startLine?: number;
  endLine?: number;
  codeSnippet?: string;
  domSelector?: string;
  attachmentPath?: string;
  severity?: ReviewSeverity;
  body: string;
  status?: ReviewAnnotationStatus;
  roundNo?: number;
};

export type VisualAnnotationInput = ReviewAnnotationInput & {
  imageDataUrl?: string;
};

export type ReviewSubmitBatchResult = {
  count: number;
  submittedIds: string[];
  prompt: string;
  thread?: TeamThread;
  submissionId?: string;
};

export type TeamMicroDiagramNode = {
  id: string;
  label: string;
  kind?: 'box' | 'db' | 'warn' | 'ok';
};

export type TeamMicroDiagramEdge = {
  from: string;
  to: string;
  label?: string;
};

export type TeamDecisionOptionDiagram = {
  option: string;
  recommended?: boolean;
  tagline: string;
  nodes: TeamMicroDiagramNode[];
  edges: TeamMicroDiagramEdge[];
  seed?: number;
};

export type TeamDecisionMicroDiagramsResult = {
  question: string;
  generatedAt: number;
  fallback: boolean;
  diagrams: TeamDecisionOptionDiagram[];
};
