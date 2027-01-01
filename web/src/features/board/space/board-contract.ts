// Renderer-facing port for 01. IDs and excerpts come from the host's BoardClient.
// Only SourceRef (never the cached labels or an inferred parent) identifies request input.
type ReaderMode = 'plain' | 'diagram' | 'example' | 'simulation' | 'iui';
export type BoardScope = { roomId: string; boardId: string };
export type SourceRange = { blockId: string; start: number; end: number };
export type SourceRef = { roomId: string; sourceId: string; versionId: string; part?: 'question' | 'answer' | 'turn' | 'excerpt'; ranges?: SourceRange[] };
export type SourceKind = 'answer' | 'summary' | 'report' | 'handoff' | 'note' | 'file' | 'tool' | 'image' | 'explanation';
export type SourceStatus = 'complete' | 'running' | 'failed' | 'stopped' | 'paused' | 'unavailable' | 'unknown' | 'stopping' | 'queued';
export type SourceSummary = SourceRef & {
  title: string; excerpt: string; kind: SourceKind; status: SourceStatus;
  asker?: string; question?: string; threadId?: string; userEventId?: string; eventId?: string;
  author?: string; memberId?: string; batchId?: string; batch?: string; task?: string;
  turn?: number; pinned?: boolean; latestVersionId?: string;
};
export type SourceImpact = {
  impactId: string; cards: string[]; handoffs: string[]; quotes: number; warning: string;
  requests: { requestId: string; targetId: string; versionId: string; purpose: 'question' | 'explanation' }[];
};
export type SourceBody = SourceSummary & {
  impact?: SourceImpact;
  blocks: { id: string; text: string; role: 'question' | 'answer' | 'text'; stable?: boolean }[];
  references?: SourceSummary[];
};
export type SourceQuery = BoardScope & {
  query?: string; memberId?: string; batchId?: string; kind?: SourceKind; cursor?: string;
};
export type SourcePage = {
  items: SourceSummary[]; total: number; next?: string; partial?: boolean;
  members: {id: string; name: string}[]; batches: {id: string; name: string}[];
};
export type Neighbor = { source: SourceSummary; relation: string; group: 'input' | 'history' | 'usage' };
export type NeighborQuery = BoardScope & { ref: SourceRef; direction: 'in' | 'out'; limit: number; cursor?: string };
export type NeighborPage = { items: Neighbor[]; total: number; next?: string };

export type BoardView = { x: number; y: number; zoom: number; selected: string[]; direction: 'down' | 'right' };
export type BoardLink = { id: string; from: string; to: string; title: string };
export type BoardGroup = { id: string; title: string; cardIds: string[]; collapsed: boolean };
export type BoardDraft = { recipientId?: string; parentId?: string; includeHistory?: string[]; text: string; model: string; materials: SourceSummary[]; attachments: SourceSummary[] };
export type BoardCard = BoardDraft & {
  id: string; x: number; y: number; kind: 'source' | 'draft' | 'note' | 'answer'; title: string;
  pinned?: boolean; source?: SourceSummary; hidden?: boolean; hiddenInputs?: string[]; renamed?: boolean;
  versions?: SourceSummary[]; requestId?: string; conflictOf?: string; invalidated?: boolean; needsReview?: boolean;
};
export type BoardHistoryEdge = { from: string; to: string; evidence: 'parent' | 'task' | 'reference' | 'summary' | 'handoff' };
export type BoardDocument = { history?: BoardHistoryEdge[]; cards: BoardCard[]; groups: BoardGroup[]; links: BoardLink[]; view: BoardView };
export type BoardSnapshot = BoardScope & BoardDocument & {
  revision: number; readOnly?: boolean; sourceRevision: number;
  changes?: { kind: string }[] | null; reset?: boolean; request?: BoardRequestEvent;
  explanations?: BoardExplanation[];
};
export type ExplanationPayload = {
  purpose: 'explanation'; model: string; mode: ReaderMode; anchor: SourceRef; extras: SourceRef[];
};
export type BoardPreview = {
  previewId: string; model: string; text: string; estimatedTokens: number; estimate?: string; overlaps?: [number, number][];
  resumeText?: string;
  items: { ref: SourceRef; title: string; text: string; issue?: string }[]; issue?: string;
};
export type BoardTarget = BoardScope & { targetId: string; revision: number };
// Continuing a paused request reuses the original plan on the host. It needs a
// new preview and request ID, and cannot carry a replacement text or model.
export type BoardPlan = BoardTarget & (ExplanationPayload | { resumeFrom: string });
export type BoardRequest = BoardScope & { targetId: string; requestId: string };
export type BoardRequestEvent = BoardRequest & { versionId: string; seq: number; state: SourceStatus };
export type BoardExplanation = BoardRequestEvent & {
  anchor: SourceRef; mode: ReaderMode; source: SourceRef;
  /** Deleted attempts keep their number and still supersede previous versions. */
  attempt: number; latest: boolean;
};
export type BoardEvent = BoardRequestEvent | (BoardScope & { kind?: 'invalidate' | 'deleted' | 'sources' });
export type BoardEdit = BoardScope & {
  operationId: string; revision: number; view?: BoardView;
  deleteSource?: { ref: SourceRef; impactId: string; removeDerivedPlacements: boolean };
  cards?: BoardCard[]; groups?: BoardGroup[]; links?: BoardLink[];
};
export type BoardClient = {
  open(input: {roomId: string}): Promise<BoardSnapshot>;
  changes(input: BoardScope & {revision: number; sourceRevision: number}): Promise<BoardSnapshot | null>;
  sources(input: SourceQuery): Promise<SourcePage>;
  neighbors(input: NeighborQuery): Promise<NeighborPage>;
  readSource(input: BoardScope & {ref: SourceRef; includeImpact?: boolean}): Promise<SourceBody>;
  edit(input: BoardEdit): Promise<BoardSnapshot>;
  preview(input: BoardPlan): Promise<BoardPreview>;
  submit(input: BoardPlan & {previewId: string; requestId: string; confirmOverlap?: boolean}): Promise<BoardSnapshot>;
  inspect(input: BoardRequest): Promise<BoardSnapshot>;
  stop(input: BoardRequest & { pause?: boolean }): Promise<BoardSnapshot>;
  subscribe?(scope: BoardScope, invalidate: (event?: BoardEvent) => void): () => void;
};

export type HandoffTarget = { roomId: string; recipientId: string; kind: 'message' | 'batch' };
export type HandoffDraft = {
  target: HandoffTarget; text: string; handoffId: string; digest: string;
  items: { ref: SourceRef; text: string; title: string; author?: string; asker?: string; turn?: number }[];
  state: 'draft' | 'sent'; receipt?: { messageId?: string; batchId?: string };
};
export type FollowUpInput = BoardScope & {
  target: HandoffTarget; text: string; materials: SourceRef[]; attachments: SourceRef[];
  followUp: { draftId: string; parentId?: string };
};
export type FollowUpPreview = Pick<HandoffDraft, 'target' | 'text' | 'digest' | 'items'> & Pick<FollowUpInput, 'followUp'>;
export type HandoffClient = BoardClient & {
  previewFollowUp: (input: FollowUpInput) => Promise<FollowUpPreview>;
  prepareHandoff: (input: BoardScope & { operationId: string; target: HandoffTarget; text: string; materials: SourceRef[]; attachments?: SourceRef[]; followUp?: FollowUpInput['followUp']; previewDigest?: string }) => Promise<HandoffDraft>;
  resolveHandoff: (input: BoardScope & { handoffId: string }) => Promise<HandoffDraft>;
};

export type WorkspaceClient = HandoffClient & {
  sourceForEvent: (input: { roomId: string; threadId: string; eventId: string }) => Promise<SourceRef>;
};

export type BoardIntent = { id: string; roomId: string } & (
  | { action: 'open' }
  | { action: 'locate'; cardId: string }
  | { action: 'place' | 'ask' | 'compare' | 'read'; refs: SourceRef[] }
);

// Reading and comparison share the workspace's navigation stack.
export type WorkspaceBoardProps = {
  roomId: string;
  client: WorkspaceClient;
  recipients: { id: string; name: string }[];
  cwd: string;
  renderControls?: (card: BoardCard) => import('react').ReactNode;
  renderRound?: (card: BoardCard) => import('react').ReactNode;
  models?: { id: string; name: string }[];
  defaultModel?: string;
  intent?: BoardIntent;
  onIntentHandled?: (id: string) => void;
  onReturn?: (source: SourceSummary) => void;
  onRead: (source: SourceRef, action?: 'explain' | 'followUp') => void;
  onCompare: (sources: SourceSummary[]) => void;
  onHandoff?: (items: SourceSummary[], target: 'conversation' | 'team') => void;
};
