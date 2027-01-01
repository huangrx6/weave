import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CheckCheck,
  ChevronRight,
  Database,
  Gauge,
  GitMerge,
  Layers,
  Moon,
  Network,
  RefreshCw,
  Repeat,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceGroup, PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import type {
  TeamBot,
  TeamEngineInfo,
  TeamIsolationMode,
  TeamSettings,
} from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import './styles/team-settings.css';

const TEAM_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6, 8].map((n) => ({
  value: String(n),
  label: `${n} 条任务`,
}));

const GLOBAL_CAP_OPTIONS = [
  { value: '4', label: '最多 4 个' },
  { value: '6', label: '最多 6 个' },
  { value: '8', label: '最多 8 个（推荐）' },
  { value: '12', label: '最多 12 个' },
  { value: '16', label: '最多 16 个' },
  { value: '0', label: '不限制' },
];

const AUTO_RELAY_OPTIONS = [
  { value: '4', label: '最多 4 轮' },
  { value: '8', label: '最多 8 轮' },
  { value: '12', label: '最多 12 轮（推荐）' },
  { value: '20', label: '最多 20 轮' },
  { value: '30', label: '最多 30 轮' },
];

const ISOLATION_OPTIONS: Array<{ value: TeamIsolationMode; label: string }> = [
  { value: 'worktree', label: '独立分支副本（推荐）' },
  { value: 'workspace', label: '直接改当前目录' },
];

const HIBERNATE_IDLE_OPTIONS = [
  { value: '0', label: '不自动休眠' },
  { value: '3', label: '空闲 3 分钟' },
  { value: '5', label: '空闲 5 分钟（推荐）' },
  { value: '15', label: '空闲 15 分钟' },
  { value: '30', label: '空闲 30 分钟' },
  { value: '60', label: '空闲 60 分钟' },
];

export function TeamOrchestrationSettings({
  onOpenEngines,
  embedded = false,
  subagentSlot,
}: {
  onOpenEngines?: () => void;
  embedded?: boolean;
  subagentSlot?: ReactNode;
}) {
  const toast = useToast();
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [bots, setBots] = useState<TeamBot[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadAll = useCallback(async ({ forceRefresh = false, silent = false }: { forceRefresh?: boolean; silent?: boolean } = {}) => {
    if (forceRefresh) setRefreshing(true);
    else if (!silent) setLoading(true);
    try {
      const [nextSettings, nextBots, engineList] = await Promise.all([
        window.piApi.teamSettings(),
        window.piApi.teamBotsList(),
        window.piApi.teamEngines({ forceRefresh }),
      ]);
      setSettings(nextSettings);
      setBots(nextBots || []);
      setEngines(engineList || []);
    } catch (cause) {
      if (!silent) toast.error(errorText(cause));
    } finally {
      if (!silent) setLoading(false);
      setRefreshing(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'bot' || event?.kind === 'settings') {
        void loadAll({ silent: true });
      }
    });
    return () => unsub?.();
  }, [loadAll]);

  const installedEngines = useMemo(
    () => engines.filter((e) => e.available && e.group !== 'custom'),
    [engines],
  );

  const reviewerOptions = useMemo(() => {
    const reviewers = bots.filter((b) => b.roleKind === 'reviewer');
    const others = bots.filter((b) => b.roleKind !== 'reviewer');
    return [
      { value: '', label: '自动选择（审查员优先）' },
      ...reviewers.map((b) => ({ value: b.id, label: `${b.name}（审查员）` })),
      ...others.map((b) => ({ value: b.id, label: b.name })),
    ];
  }, [bots]);

  async function patchSettings(patch: Partial<TeamSettings>, notice?: string) {
    try {
      const next = await window.piApi.teamSaveSettings(patch);
      setSettings(next);
      if (notice) toast.success(notice);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  if (embedded) {
    if (loading || !settings) {
      return <div className="settings-loading-card"><LoadingState variant="section">正在读取多任务配置…</LoadingState></div>;
    }
    const engineSummary = installedEngines
      .map((engine) => ENGINE_META[engine.id]?.shortName || engine.name)
      .join(' · ');

    return (
      <div className="agents-rig-stack">
        <section className="settings-preference-card agents-rig-bar" aria-label="多引擎协作状态">
          <div className="agents-rig-context">
            <span className="agents-rig-kicker" title={engineSummary}>
              <i aria-hidden="true" />
              {installedEngines.length} 个引擎可用
            </span>
          </div>
          <div className="agents-rig-bar-actions">
            <button
              type="button"
              className="agents-row-reset"
              title="重新检测引擎"
              aria-label="重新检测引擎"
              disabled={refreshing}
              onClick={() => void loadAll({ forceRefresh: true })}
            >
              <RefreshCw className={refreshing ? 'spin' : undefined} aria-hidden="true" />
            </button>
            {onOpenEngines && (
              <button type="button" className="agents-slot-link" onClick={onOpenEngines}>
                执行引擎<ChevronRight aria-hidden="true" />
              </button>
            )}
          </div>
        </section>

        <span className="agents-deck-label">并发与子任务</span>
        <section className="settings-preference-card agents-deck" aria-label="并发与子任务">
          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <Layers className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="仅限制团队任务，不影响前台单聊。">同时运行任务数</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="同时运行任务数"
                value={String(settings.maxConcurrentTasks)}
                onChange={(val) => void patchSettings({ maxConcurrentTasks: Number(val) }, '已更新同时运行任务数')}
                options={TEAM_CONCURRENCY_OPTIONS}
              />
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <Gauge className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="运行中的团队任务与子智能体模型请求合计达到此值时，新团队任务排队。">团队排队阈值</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="团队排队阈值"
                value={String(settings.globalConcurrencyCap)}
                onChange={(val) => void patchSettings({ globalConcurrencyCap: Number(val) }, '已更新团队排队阈值')}
                options={GLOBAL_CAP_OPTIONS}
              />
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <Repeat className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="子任务完成后自动唤醒主任务的次数，达到上限后等待确认。">自动接力上限</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="自动接力上限"
                value={String(settings.maxAutoRelays ?? 12)}
                onChange={(val) => void patchSettings({ maxAutoRelays: Number(val) }, '已更新自动接力上限')}
                options={AUTO_RELAY_OPTIONS}
              />
            </div>
          </div>

          {subagentSlot}
        </section>

        <span className="agents-deck-label">代码交付</span>
        <section className="settings-preference-card agents-deck" aria-label="代码交付">
          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <BranchIcon className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="使用独立分支副本或直接修改当前目录。">代码修改隔离方式</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="代码隔离方式"
                value={settings.defaultIsolation || 'worktree'}
                onChange={(val) => void patchSettings({ defaultIsolation: val as TeamIsolationMode }, '已更新代码隔离方式')}
                options={ISOLATION_OPTIONS}
              />
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <CheckCheck className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="由审阅 Bot 检查差异并写入行级批注。">完成后自动代码审查</h3></div>
            </div>
            <div className="agents-row-controls">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(settings.autoReviewOnComplete)}
                aria-label="完成后自动代码审查"
                className={`switch ${settings.autoReviewOnComplete ? 'is-on' : ''}`}
                onClick={() => void patchSettings({ autoReviewOnComplete: !settings.autoReviewOnComplete })}
              >
                <span />
              </button>
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <UserCheck className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3>默认审阅 Bot</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="默认审阅 Bot"
                value={settings.defaultReviewerBotId || ''}
                onChange={(val) => void patchSettings({ defaultReviewerBotId: val }, '已更新默认审阅 Bot')}
                options={reviewerOptions}
              />
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <GitMerge className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3>合并后自动清理临时副本和分支</h3></div>
            </div>
            <div className="agents-row-controls">
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoCleanupWorktreeOnDelivery !== false}
                aria-label="合并后自动清理临时目录"
                className={`switch ${settings.autoCleanupWorktreeOnDelivery !== false ? 'is-on' : ''}`}
                onClick={() => void patchSettings({ autoCleanupWorktreeOnDelivery: settings.autoCleanupWorktreeOnDelivery === false })}
              >
                <span />
              </button>
            </div>
          </div>

          <div className="agents-deck-row">
            <span className="agents-row-badge" aria-hidden="true">
              <Moon className="agents-row-icon" />
            </span>
            <div className="agents-row-copy">
              <div className="agents-row-head"><h3 title="暂停后台进程，返回时恢复。">空闲终端自动休眠</h3></div>
            </div>
            <div className="agents-row-controls">
              <Select
                label="空闲终端自动休眠"
                value={String(settings.idleTerminalHibernateMinutes ?? 5)}
                onChange={(val) => void patchSettings({ idleTerminalHibernateMinutes: Number(val) }, '已更新终端休眠时长')}
                options={HIBERNATE_IDLE_OPTIONS}
              />
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className={embedded ? 'team-settings-page is-embedded' : 'team-settings-page'}>
      {!embedded && (
        <SettingsPageHeader
          title="多任务与协作"
          meta={
            <>
              统一配置多引擎协作、同时运行任务上限、自动接力与代码交付方式。引擎启停与检测请前往
              {onOpenEngines ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="team-settings-inline-link"
                    onClick={onOpenEngines}
                  >
                    执行引擎
                  </button>
                  。
                </>
              ) : '「执行引擎」。'}
            </>
          }
        />
      )}

      {loading || !settings ? (
        <LoadingState variant="section">正在读取团队编排配置…</LoadingState>
      ) : (
        <>
          <PreferenceGroup
            title="多引擎协作连接"
            description="Weave 内置跨引擎协作通道，让不同 AI 工具在多任务时安全共享任务进展与结果。"
            actions={
              <button
                type="button"
                className="secondary-button team-settings-group-btn"
                disabled={refreshing}
                onClick={() => void loadAll({ forceRefresh: true })}
              >
                <RefreshCw size={13} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
                <span>{refreshing ? '检测中…' : '重新检测'}</span>
              </button>
            }
          >
            <div className="team-orch-bridge-banner">
              <div className="team-orch-bridge-copy">
                <span className="team-orch-bridge-icon" aria-hidden="true">
                  <Sparkles size={17} />
                </span>
                <div>
                  <h3>
                    <span>多引擎协作通道</span>
                    <span className="team-engine-tag is-ok">已就绪</span>
                  </h3>
                  <p>
                    让 Claude、Codex、Antigravity、Gemini、OpenCode 等命令行工具按需交换结论与文件结果，互不干扰。
                  </p>
                </div>
              </div>
            </div>
            <div className="team-orch-coverage">
              <div className="team-orch-coverage-head">
                <span>已安装引擎覆盖范围（{installedEngines.length}）</span>
                {onOpenEngines && (
                  <button
                    type="button"
                    className="team-settings-inline-link"
                    onClick={onOpenEngines}
                  >
                    管理执行引擎
                  </button>
                )}
              </div>
              <div className="team-orch-coverage-chips">
                {installedEngines.map((engine) => {
                  const isNative = engine.id === 'pi-studio';
                  const mcpOk = isNative || Boolean(engine.mcpInjection && engine.mcpInjection !== 'prompt_only');
                  return (
                    <span
                      key={engine.id}
                      className={`team-orch-cov-chip ${mcpOk ? 'is-ready' : 'is-limited'}`}
                    >
                      <TeamEngineIcon engineId={engine.id} size={13} />
                      <span>{ENGINE_META[engine.id]?.shortName || engine.name}</span>
                      <small>{isNative ? '原生内置' : mcpOk ? 'MCP 就绪' : '仅基础 CLI'}</small>
                    </span>
                  );
                })}
              </div>
            </div>
          </PreferenceGroup>

          <PreferenceGroup
            title="并发配额与子任务调度"
            description="设置可同时运行的任务数、项目经理自动跟进的次数和子智能体的运行方式。"
          >
            <PreferenceRow
              title="并行协作线程上限"
              description="同一时间在独立 Worktree 中并行执行的团队线程数（不影响前台单聊）。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="并行协作线程上限"
                    value={String(settings.maxConcurrentTasks)}
                    onChange={(val) => void patchSettings({ maxConcurrentTasks: Number(val) }, '已更新并行线程上限')}
                    options={TEAM_CONCURRENCY_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="团队排队阈值"
              description="运行中的团队任务与子智能体模型请求合计达到此值时，新团队任务排队。子智能体仍按自己的并发设置运行。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="团队排队阈值"
                    value={String(settings.globalConcurrencyCap)}
                    onChange={(val) => void patchSettings({ globalConcurrencyCap: Number(val) }, '已更新团队排队阈值')}
                    options={GLOBAL_CAP_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="项目经理自动跟进次数上限"
              description="成员汇报后，项目经理可以连续自动跟进的次数。达到上限后，在「需我拍板」中确认是否继续。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="项目经理自动跟进次数上限"
                    value={String(settings.maxAutoRelays ?? 12)}
                    onChange={(val) => void patchSettings({ maxAutoRelays: Number(val) }, '已更新自动回流上限')}
                    options={AUTO_RELAY_OPTIONS}
                  />
                </div>
              }
            />
            {subagentSlot}
          </PreferenceGroup>

          <PreferenceGroup
            title="隔离、终端休眠与交付策略"
            description="控制新建线程默认隔离方式、Worktree 终端自动休眠、AI 审阅行为及交付后清理。"
          >
            <PreferenceRow
              title="默认工作区隔离方式"
              description="新建协作线程时默认采用的 Git 隔离模式。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="默认工作区隔离方式"
                    value={settings.defaultIsolation || 'worktree'}
                    onChange={(val) => void patchSettings({ defaultIsolation: val as TeamIsolationMode }, '已更新默认隔离方式')}
                    options={ISOLATION_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="线程终端空闲自动休眠"
              description="离开线程终端后无活动达到设定时长（或后台同时运行超过 4 个线程终端）时自动回收 PTY 进程，保留 256 KB 回放快照，再次进入自动唤醒。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="线程终端空闲自动休眠"
                    value={String(settings.idleTerminalHibernateMinutes ?? 5)}
                    onChange={(val) => void patchSettings({ idleTerminalHibernateMinutes: Number(val) }, '已更新终端自动休眠时长')}
                    options={HIBERNATE_IDLE_OPTIONS}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="线程完成后自动触发 AI 审查"
              description="编码线程转入待验收前，审阅 Bot 会以只读方式检查变更并写入行级批注。"
              control={
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.autoReviewOnComplete)}
                  aria-label="线程完成后自动触发 AI 审查"
                  className={`switch ${settings.autoReviewOnComplete ? 'is-on' : ''}`}
                  onClick={() => void patchSettings({ autoReviewOnComplete: !settings.autoReviewOnComplete })}
                >
                  <span />
                </button>
              }
            />
            <PreferenceRow
              title="默认审阅 Bot"
              description="自动或手动触发「AI 审查」时默认使用此 Bot。"
              control={
                <div className="team-settings-select">
                  <Select
                    label="默认审阅 Bot"
                    value={settings.defaultReviewerBotId || ''}
                    onChange={(val) => void patchSettings({ defaultReviewerBotId: val }, '已更新默认审阅 Bot')}
                    options={reviewerOptions}
                  />
                </div>
              }
            />
            <PreferenceRow
              title="合并交付后自动清理 Worktree"
              description="代码成功合并到目标分支后，自动移除临时 Git Worktree 与特性分支保持仓库整洁。"
              control={
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoCleanupWorktreeOnDelivery !== false}
                  aria-label="合并交付后自动清理 Worktree"
                  className={`switch ${settings.autoCleanupWorktreeOnDelivery !== false ? 'is-on' : ''}`}
                  onClick={() => void patchSettings({ autoCleanupWorktreeOnDelivery: settings.autoCleanupWorktreeOnDelivery === false })}
                >
                  <span />
                </button>
              }
            />
          </PreferenceGroup>

          {!embedded && (
            <PreferenceGroup
              title="v2.0 协作架构速览"
              description="以单线程为核心载体，彻底告别文本 @ 盲目接力与上下文爆炸。"
            >
              <div className="team-orch-guide-grid">
                <div className="team-orch-guide-card">
                  <span className="team-orch-guide-icon" aria-hidden="true"><Network size={15} /></span>
                  <div>
                    <h4>确定性事件回流</h4>
                    <p>成员完成任务或遇到问题时，会自动向项目经理汇报。依赖条件满足后，后续任务会自动解锁。</p>
                  </div>
                </div>
                <div className="team-orch-guide-card">
                  <span className="team-orch-guide-icon" aria-hidden="true"><Database size={15} /></span>
                  <div>
                    <h4>共享黑板零污染通信</h4>
                    <p>只按依赖路径精准投影 Result Envelope，详细产物按需拉取，并可在检查器中人工改值后一键重跑下游。</p>
                  </div>
                </div>
                <div className="team-orch-guide-card">
                  <span className="team-orch-guide-icon" aria-hidden="true"><BranchIcon size={15} /></span>
                  <div>
                    <h4>并行试做与方案对比</h4>
                    <p>可为并行试做的方案分配独立工作树，在画板中对照结果，再决定采用哪一份。</p>
                  </div>
                </div>
                <div className="team-orch-guide-card">
                  <span className="team-orch-guide-icon" aria-hidden="true"><GitMerge size={15} /></span>
                  <div>
                    <h4>行级批注精修与三栏合并</h4>
                    <p>在变更视图直接添加行级批注发回原地精修；合并遇冲突时直接打开三栏可视化冲突解决弹框。</p>
                  </div>
                </div>
              </div>
            </PreferenceGroup>
          )}
        </>
      )}
    </div>
  );
}
