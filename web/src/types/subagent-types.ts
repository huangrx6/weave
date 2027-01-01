import type { ChatMessage } from './chat-types';
import type { RuntimeRefreshSnapshot } from './runtime-types';

/** Pi Durable 支持的 thinking 强度。空字符串表示未单独指定。 */
export type SubagentThinking = '' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type SubagentProfile = {
  id: string;
  revision: number;
  name: string;
  description: string;
  instructions: string;
  personality?: string;
  memory?: string;
  avatarId: string;
  /** 项目执行时空值和 parent 都使用项目模型。作为子智能体时，空值使用协作设置，parent 使用发起对话的模型。 */
  model: string;
  /** null 不额外缩小可用范围，[] 禁用该类资源。 */
  mcpServers: string[] | null;
  skills: string[] | null;
  harnessId: string;
  toolProfileId?: string;
  permissionProfileId?: string;
  runtimeOverrides: SubagentRuntimeOverrides;
};

export type SubagentProfileResources = {
  chatDefaults?: {
    toolProfileId: string;
    permissionProfileId: string;
    harnessProfileId: string;
    mcpServers: string[];
  };
  models: { id: string; name: string; thinkingLevels: SubagentThinking[] }[];
  mcpServers: string[];
  skills: { id: string; name: string }[];
  harnesses: { id: string; name: string }[];
  toolProfiles?: { id: string; name: string; description?: string }[];
  permissionProfiles?: { id: string; name: string; description?: string; preset?: string }[];
  defaults: SubagentConfig;
  tools: string[];
};

export type SubagentConfig = {
  defaultModel: string;
  defaultProvider: string;
  defaultThinking: SubagentThinking;
  maxThinking: SubagentThinking;
  /** 子智能体共用设置中，空数组表示不额外限制发起对话可用的工具。 */
  allowedTools: string[];
  backgroundEnabled: boolean;
  defaultMode: 'foreground' | 'background';
  supervisorEnabled: boolean;
  maxConcurrent: number;
  globalMaxConcurrent: number;
  taskTimeoutMs: number;
  supervisorTimeoutMs: number;
  maxSpawns: number;
  waitTimeoutMs: number;
  /** off shares the parent tree; background isolates background children; always isolates every child. */
  worktreeIsolation: 'off' | 'background' | 'always';
  /** Maximum preserved worktrees in one Git repository before another child is blocked. */
  worktreeLimit: number;
  worktreeParent: string;
  /** 0 disables the token budget. */
  budgetTokens: number;
  /** 0 disables the reference-cost budget. */
  budgetCostUsd: number;
  budgetAction: 'warn' | 'stop';
};

export type SubagentRuntimeOverrides = Partial<Omit<SubagentConfig, 'defaultModel' | 'defaultProvider' | 'allowedTools' | 'globalMaxConcurrent'>> & {
  allowedTools?: 'read-only' | 'read-write' | 'parent' | string[];
};

export type SubagentModelOption = {
  modelRef: string;
  provider: string;
  label: string;
  reasoning: boolean;
  thinkingLevels: Exclude<SubagentThinking, ''>[];
};

export type SubagentSettingsSnapshot = {
  installed: boolean;
  userPath: string;
  projectPath: string;
  projectRoot: string;
  projectRootExists: boolean;
  user: SubagentConfig;
  project: SubagentConfig;
  models: SubagentModelOption[];
  currentModel: string;
  thinkingLevels: Exclude<SubagentThinking, ''>[];
  worktrees: ManagedWorktree[];
  runtimeRefresh?: RuntimeRefreshSnapshot;
};

export type SubagentBudgetSnapshot = {
  parentConversationId: string;
  tokens: number;
  costUsd: number;
  requests: number;
  budgetTokens: number;
  budgetCostUsd: number;
  budgetAction: 'warn' | 'stop';
  exceeded: boolean;
  warnings?: string[];
  reservedTokens: number;
  reservedCostUsd: number;
  unconfirmedTokens: number;
  unconfirmedCostUsd: number;
};

export type ManagedWorktree = {
  id: string;
  /** 分工成员和集成版本均由项目经理统一验收。 */
  groupReview?: boolean;
  groupRetained?: boolean;
  parentConversationId: string;
  childConversationId: string;
  name: string;
  workspace: string;
  repositoryRoot: string;
  path: string;
  baseCommit: string;
  status: 'active' | 'finished' | 'applied' | 'discarded' | 'removed' | 'failed';
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  error: string;
  changed?: boolean;
  changedFiles?: number;
  files?: Array<{
    path: string;
    status: 'added' | 'modified' | 'deleted';
    added: number;
    removed: number;
    binary: boolean;
  }>;
  totalAdded?: number;
  totalRemoved?: number;
  sizeBytes: number;
  fileEntries: number;
  sizeTruncated: boolean;
  directoryExists: boolean;
  inspectionError?: string;
};

export type SubagentStatus = 'pending' | 'queued' | 'running' | 'completed' | 'failed' | 'stopped' | 'paused' | 'waiting';

/** 主会话中的一张子智能体卡片。key 由主进程生成，渲染层只把它当作稳定句柄。 */
export type SubagentChild = {
  key: string;
  avatarId: string;
  runId: string;
  index: number;
  agent: string;
  name?: string;
  task: string;
  status: SubagentStatus;
  source: 'foreground' | 'background';
  context?: 'fresh' | 'fork';
  model: string;
  thinking: string;
  cwd: string;
  isolation: 'workspace' | 'worktree';
  worktreeId?: string;
  startedAt?: number;
  updatedAt?: number;
  durationMs?: number;
  tokens?: number;
  referenceCostUsd?: number;
  providerRequests?: number;
  toolCount?: number;
  turnCount?: number;
  currentTool?: string;
  supervisorPending?: number;
  supervisorRequests?: Array<{ id: string; question: string; createdAt?: number }>;
  lastReporterId?: string;
  preview: string;
  error?: string;
  hasTranscript: boolean;
};

export type SubagentTranscript = {
  child: SubagentChild;
  messages: ChatMessage[];
  totalMessages: number;
  hasMore?: boolean;
  nextCursor?: string;
  messageStart?: number;
};
