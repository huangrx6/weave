import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import { EngineInstallDialog, EngineLocations } from './EngineInstallation';
import { EngineKeyDialog, EngineLogin } from './EngineAccess';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useToast } from '../../shared/ui/Toast';
import { Disclosure } from '../../shared/ui/useDisclosure';
import type { HarnessProfile } from '../../types/harness-types';
import type {
  EngineSetupAction,
  EngineInstallation,
  EngineConnection,
  TeamEngineHealthResult,
  TeamEngineInfo,
  TeamEnginePermissionMode,
  TeamEnginePreference,
  TeamSettings,
} from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { managedCliEngines, preferredEngineId, readyTeamEngines } from './engine-selection';
import { copyTeamText, resolveEngineInstallAction } from './team-display';
import '../agents/styles/agents-settings.css';
import './styles/team-settings.css';

import { ThreadModelPicker } from './ThreadModelPicker';

const PERMISSION_OPTIONS: Array<{ value: TeamEnginePermissionMode; label: string }> = [
  { value: 'cli_default', label: '由 CLI 决定' },
  { value: 'workspace_auto', label: '工作区自动编辑' },
  { value: 'full_auto', label: '独立副本全自动' },
];

function defaultEnginePref(): TeamEnginePreference {
  return {
    enabled: true,
    defaultModel: '',
    defaultReasoning: 'default',
    defaultPermissionMode: 'cli_default',
    harnessProfileId: '',
    extraArgs: '',
    binaryOverride: '',
  };
}

function isSameEnginePref(a: TeamEnginePreference, b: TeamEnginePreference): boolean {
  return a.enabled === b.enabled
    && a.defaultModel.trim() === b.defaultModel.trim()
    && a.defaultReasoning === b.defaultReasoning
    && a.defaultPermissionMode === b.defaultPermissionMode
    && (a.harnessProfileId || '').trim() === (b.harnessProfileId || '').trim()
    && a.extraArgs.trim() === b.extraArgs.trim()
    && a.binaryOverride.trim() === b.binaryOverride.trim();
}

export function TeamEnginesSettings({
  onOpenOrchestration,
  embedded = false,
}: {
  onOpenOrchestration?: () => void;
  embedded?: boolean;
}) {
  const toast = useToast();
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [settings, setSettings] = useState<TeamSettings | null>(null);
  const [harnessProfiles, setHarnessProfiles] = useState<HarnessProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [uninstalledOpen, setUninstalledOpen] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, TeamEnginePreference>>({});
  const [savingId, setSavingId] = useState<string>('');
  const [probingId, setProbingId] = useState<string>('');
  const [healthMap, setHealthMap] = useState<Record<string, TeamEngineHealthResult>>({});
  const [installing, setInstalling] = useState<TeamEngineInfo>();
  const confirmation = useActionConfirmation();
  const [active, setActive] = useState<{ id: string; message: string; removing: boolean }>();
  const [access, setAccess] = useState<{ engine: TeamEngineInfo; kind: 'login' | 'key' }>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const request = useRef(0);
  const focusRow = useRef('');
  const rows = useRef(new Map<string, HTMLButtonElement>());

  const loadAll = useCallback(async (forceRefresh = false) => {
    const generation = ++request.current;
    if (forceRefresh) setScanning(true);
    else setLoading(true);
    try {
      const [engineList, nextSettings, harnessSnapshot] = await Promise.all([
        window.piApi.teamEngines({ forceRefresh }),
        window.piApi.teamSettings(),
        window.piApi.harnessSettings?.('').catch(() => null),
      ]);
      if (generation !== request.current) return;
      setHealthMap({});
      setEngines(engineList);
      setSettings(nextSettings);
      if (harnessSnapshot?.profiles) setHarnessProfiles(harnessSnapshot.profiles);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      if (generation === request.current) {
        setLoading(false);
        setScanning(false);
      }
    }
  }, [toast]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    const id = focusRow.current;
    if (!id) return;
    focusRow.current = '';
    const button = rows.current.get(id);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: 'nearest' });
  }, [engines]);

  useEffect(() => window.piApi.onTeamEngineProgress?.(({ id, message }) => {
    if (message) setActive(current => current?.id === id ? { ...current, message } : current);
  }), []);

  useEffect(() => {
    if (!active?.id) return;
    const id = active.id;
    return () => { void window.piApi.teamEngineControl(id, null); };
  }, [active?.id]);

  async function manage(engine: TeamEngineInfo, action: Exclude<EngineSetupAction, 'login'>, choice?: EngineInstallation) {
    const id = engine.id;
    const removing = action === 'remove';
    const updating = action === 'update';
    const removal = engine.setup?.removal;
    if (action === 'install') {
      if (!choice) return;
      setInstalling(undefined);
    } else {
      if (!removal) return;
      const verb = removing ? '卸载' : '更新';
      const impact = engine.managed ? '仅更改 Weave 托管的程序。'
        : `将通过 ${removal.source} ${verb}本机程序，终端和其他应用也会受影响。`;
      if (!await confirmation.confirm({
        title: verb + ' ' + engine.name + '？',
        kind: removing ? 'delete' : 'default',
        description: `${impact}请先结束相关任务。配置文件和密钥将保留。\n${engine.setup?.directory || engine.binaryPath}`,
        confirmLabel: verb,
        tone: removing ? 'danger' : undefined,
      })) return;
    }
    setActive({ id, removing, message: removing ? '正在卸载' : updating ? '正在更新' : '正在安装' });
    setFailure(undefined);
    try {
      await window.piApi.teamEngineSetup(id, action, choice ? { mode: choice.mode, token: choice.token } : { token: removal?.token });
      setExpandedId(removing ? null : id);
      if (removing) setUninstalledOpen(true);
      focusRow.current = id;
      toast.success(engine.name + (removing ? ' 已卸载' : updating ? ' 已更新' : ' 已安装'));
    } catch (cause) {
      setFailure({ id, message: errorText(cause) });
      setExpandedId(id);
    } finally {
      await loadAll(true);
      setActive(undefined);
    }
  }

  async function bindKey(id: string, connection: EngineConnection | null) {
    await window.piApi.teamSaveSettings({ engines: { [id]: { ...getSavedPref(id), connection } } });
    setDrafts(current => current[id] ? { ...current, [id]: { ...current[id], connection } } : current);
    await loadAll(true);
    toast.success(connection ? '已绑定密钥' : '已恢复使用 CLI 自身配置');
  }

  const officialEngines = useMemo(
    () => engines.filter((e) => e.group !== 'custom'),
    [engines],
  );
  const installedEngines = useMemo(
    () => officialEngines.filter((e) => e.available),
    [officialEngines],
  );
  const uninstalledEngines = useMemo(
    () => officialEngines.filter((e) => !e.available),
    [officialEngines],
  );

  function getSavedPref(engineId: string): TeamEnginePreference {
    return {
      ...defaultEnginePref(),
      ...(settings?.engines?.[engineId] || {}),
    };
  }

  function getDraft(engineId: string): TeamEnginePreference {
    return drafts[engineId] || getSavedPref(engineId);
  }

  function patchDraft(engineId: string, patch: Partial<TeamEnginePreference>) {
    setDrafts((current) => ({
      ...current,
      [engineId]: {
        ...(current[engineId] || getSavedPref(engineId)),
        ...patch,
      },
    }));
  }

  async function toggleEnabled(engineId: string, nextEnabled: boolean) {
    if (engineId === 'pi-studio') return;
    const prev = getSavedPref(engineId);
    const updatedPref = { ...prev, enabled: nextEnabled };
    try {
      const next = await window.piApi.teamSaveSettings({
        engines: {
          [engineId]: updatedPref,
        },
      });
      setSettings(next);
      setDrafts((current) => (current[engineId] ? { ...current, [engineId]: { ...current[engineId], enabled: nextEnabled } } : current));
      toast.success(nextEnabled ? `已启用 ${ENGINE_META[engineId]?.shortName || engineId}` : `已停用 ${ENGINE_META[engineId]?.shortName || engineId}`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  async function saveEngineDraft(engineId: string) {
    const draft = getDraft(engineId);
    const prevOverride = getSavedPref(engineId).binaryOverride;
    setSavingId(engineId);
    try {
      const next = await window.piApi.teamSaveSettings({
        engines: { [engineId]: draft },
      });
      setSettings(next);
      setDrafts((current) => {
        const copy = { ...current };
        delete copy[engineId];
        return copy;
      });
      if (draft.binaryOverride.trim() !== prevOverride.trim()) {
        setHealthMap((current) => {
          const copy = { ...current };
          delete copy[engineId];
          return copy;
        });
        const refreshed = await window.piApi.teamEngines({ forceRefresh: true });
        setEngines(refreshed);
      }
      toast.success(`已保存 ${ENGINE_META[engineId]?.shortName || engineId} 引擎默认配置`);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSavingId('');
    }
  }

  async function handleProbe(engineId: string) {
    if (typeof window.piApi.teamProbeEngine !== 'function') return;
    setProbingId(engineId);
    try {
      const customBinary = getDraft(engineId).binaryOverride;
      const result = await window.piApi.teamProbeEngine(engineId, { customBinary });
      setHealthMap((current) => ({ ...current, [engineId]: result }));
      setEngines(items => items.map(item => item.id === engineId ? { ...item, authStatus: result.authStatus } : item));
      if (result.ok && result.authStatus === 'ready') {
        toast.success(`${ENGINE_META[engineId]?.shortName || engineId} 检测通过（${result.durationMs}ms）`);
      } else {
        setExpandedId(engineId);
        if (!result.ok) toast.error(result.authDetail || '引擎自检未通过');
      }
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setProbingId('');
    }
  }

  function renderEngineRow(engine: TeamEngineInfo, installed: boolean) {
    const saved = getSavedPref(engine.id);
    const draft = getDraft(engine.id);
    const builtin = engine.id === 'pi-studio';
    const enabled = builtin || saved.enabled;
    const isExpanded = expandedId === engine.id;
    const health = healthMap[engine.id];
    const isProbing = probingId === engine.id;
    const isSaving = savingId === engine.id;
    const installAction = resolveEngineInstallAction(engine);
    const hasDraftChanges = !isSameEnginePref(draft, saved);
    const auth = health?.authStatus ?? engine.authStatus;
    const busy = active?.id === engine.id;
    const authLabel = auth === 'ready' ? '已登录' : auth === 'configured' ? '已配置密钥'
      : auth === 'unconfigured' ? (saved.connection ? '需重新绑定' : '未登录') : '已安装';
    const direct = !saved.binaryOverride && !draft.binaryOverride;
    const canLogin = installed && direct && engine.setup?.login && !saved.connection;
    const canRemove = direct && (installed || engine.managed) && !!engine.setup?.removal;
    const removeButton = canRemove && <button type="button" className="dialog-text-action is-danger-hover"
      aria-label={'卸载 ' + engine.name} disabled={!!active || scanning || isSaving || isProbing}
      onClick={() => void manage(engine, 'remove')}>卸载</button>;
    const canInstall = !!engine.setup?.install && !!engine.setup.choices && direct && !engine.managed;
    const source = saved.binaryOverride ? '自定义路径' : engine.managed ? 'Weave 托管'
      : engine.setup?.removal ? '系统 · ' + engine.setup.removal.source : '本机程序';
    const login = () => setAccess({ engine, kind: 'login' });
    const mcpSupported = engine.mcpInjection && engine.mcpInjection !== 'prompt_only';

    const subtitle = (() => {
      if (!installed) {
        return engine.description || '安装后可用于Bot 和新建任务';
      }
      if (engine.id === 'pi-studio') {
        return '内置引擎 · 使用「模型配置」中的默认模型';
      }
      const vendor = ENGINE_META[engine.id]?.badge || engine.vendor;
      const parts: string[] = [];
      if (saved.defaultModel) {
        parts.push(`默认模型：${saved.defaultModel}`);
      } else if (vendor && vendor !== '外部' && vendor !== '内置') {
        parts.push(vendor);
      }
      if (engine.supportsResume) parts.push('可续接对话');
      if (mcpSupported) parts.push('支持团队 MCP');
      if (!parts.length) parts.push('已就绪');
      return parts.join(' · ');
    })();

    const hint = engine.binaryPath && engine.binaryPath !== 'builtin' ? `${subtitle} · ${engine.binaryPath}` : subtitle;
    return (
      <div
        key={engine.id}
        className={`engines-deck-item${!enabled && installed ? ' is-disabled' : ''}`}
      >
        <div className="agents-deck-row engines-deck-row">
          <span className="agents-row-badge" aria-hidden="true">
            <TeamEngineIcon engineId={engine.id} size={18} />
          </span>
          <div className="agents-row-copy">
            <div className="agents-row-head">
              <h3>
                {builtin ? <span title={hint}>{engine.name}</span> : (
                  <button
                    type="button"
                    ref={node => { if (node) rows.current.set(engine.id, node); else rows.current.delete(engine.id); }}
                    className="agents-row-open engines-disclosure"
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? '收起' : '展开'} ${engine.name} 配置`}
                    title={hint}
                    onClick={() => setExpandedId(isExpanded ? null : engine.id)}
                  >
                    {engine.name}
                    {installed && engine.version && (
                      <span className="engines-version">{engine.version.replace(/^(?:[\w-]+\s+)?v?(?=\d+\.)/i, 'v')}</span>
                    )}
                    <ChevronRight aria-hidden="true" />
                  </button>
                )}
              </h3>
              {!builtin && installed && <span className="engine-status" title={health?.authDetail || engine.authDetail}>
                {source}{(health && !health.ok) ? ' · 检测异常' : authLabel === '已安装' ? '' : ' · ' + authLabel}
              </span>}
            </div>
          </div>

          <div className="agents-row-controls engines-row-controls">
            {busy ? <>
              <span role="status" className="engine-status">{active.message}…</span>
              {!active.removing && <button type="button" className="settings-outline engines-probe-link"
                onClick={() => void window.piApi.teamEngineControl(engine.id, null)}>取消</button>}
            </> : installed ? (
              <>
                {removeButton}
                {builtin ? <button type="button" className="settings-outline engines-probe-link" disabled={isProbing}
                  onClick={() => void handleProbe(engine.id)}>检测</button>
                  : canLogin && auth === 'unconfigured'
                    ? <button type="button" className="settings-outline engines-probe-link" onClick={login}>登录</button>
                    : <button type="button" className="settings-outline engines-probe-link" aria-expanded={isExpanded}
                      onClick={() => setExpandedId(isExpanded ? null : engine.id)}>{isExpanded ? '收起' : '配置'}</button>}
                {builtin ? (
                  <span className="engines-builtin-state" title="内置引擎始终启用">常开</span>
                ) : (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label={`${enabled ? '停用' : '启用'} ${engine.name}`}
                    className={`switch ${enabled ? 'is-on' : ''}`}
                    onClick={() => void toggleEnabled(engine.id, !enabled)}
                  >
                    <span />
                  </button>
                )}
              </>
            ) : engine.managed && canRemove ? removeButton : canInstall ? (
              <button type="button" className="settings-outline engines-probe-link"
                aria-label={'安装 ' + engine.name} disabled={!!active || scanning}
                title="查看安装方式和目录"
                onClick={() => setInstalling(engine)}>{failure?.id === engine.id ? '重试安装' : '安装'}</button>
            ) : <button type="button" className="settings-outline engines-probe-link"
              onClick={() => setExpandedId(isExpanded ? null : engine.id)}>{direct ? '安装说明' : '检查路径'}</button>}
          </div>
        </div>

        {!builtin && <Disclosure open={isExpanded}>
          {() => <div className="team-engine-drawer engines-drawer">
            {failure?.id === engine.id && <div className="team-engine-health-note is-error" role="alert">{failure.message}</div>}
            {!installed && <div className="engine-actions">
              <span>{!direct ? '请先检查自定义程序路径，或清空后保存。' : installAction.kind === 'note' ? installAction.hint : '也可手动安装，完成后重新扫描。'}</span>
              {installAction.kind === 'command' && <button className="secondary-button is-compact" type="button"
                title={installAction.command} onClick={() => void copyTeamText(installAction.command).then(ok => {
                  if (ok) toast.success('已复制安装命令');
                })}>复制安装命令</button>}
            </div>}
            {(installed || saved.connection) && <div className="engine-actions">
              <span>{saved.connection?.secretName || (direct ? '使用 CLI 自身配置' : '使用自定义程序')}</span>
              {canLogin && <button type="button" className="secondary-button is-compact" disabled={!!active}
                onClick={login}>{auth === 'ready' ? '重新登录' : '官方登录'}</button>}
              {installed && !!engine.setup?.keys.length && direct && <button type="button"
                disabled={!!active || !!saved.extraArgs || !!draft.extraArgs}
                title={draft.extraArgs || saved.extraArgs ? '请先清空启动参数并保存' : undefined} className="secondary-button is-compact"
                onClick={() => setAccess({ engine, kind: 'key' })}>{saved.connection ? (auth === 'unconfigured' ? '重新绑定' : '更换密钥') : '配置 API Key'}</button>}
              {saved.connection && <button type="button" className="secondary-button is-compact"
                onClick={() => void bindKey(engine.id, null).catch(cause => toast.error(errorText(cause)))}>解除绑定</button>}
              {installed && <button type="button" className="secondary-button is-compact" disabled={!!probingId || !!active || hasDraftChanges}
                onClick={() => void handleProbe(engine.id)}>{isProbing ? '检测中…' : '检测'}</button>}
            </div>}
            <EngineLocations engine={engine} />
            {installed && !canRemove && engine.setup && <div className="engine-actions">
              <span>{direct ? '无法确认安装来源，请用原安装工具更新或卸载。' : '自定义程序请用原安装工具更新或卸载。'}</span>
              <button type="button" className="dialog-text-action" onClick={() => void copyTeamText(engine.binaryPath)
                .then(ok => { if (ok) toast.success('已复制程序路径'); })}>复制路径</button>
            </div>}
            {health && (
              <div className={`team-engine-health-note ${health.ok ? 'is-ok' : 'is-error'}`}>
                <Activity size={14} aria-hidden="true" />
                <span>{health.authDetail}</span>
              </div>
            )}
            {managedCliEngines.includes(engine.id) && <p className="engine-status">
              本机对话由 Weave 管理技能、MCP、插件工具和审批。CLI 接收文本与工具结果。原生审批、附加提示词和启动参数不应用于托管对话。
            </p>}
            <div className="team-engine-form-grid">
              <div className="team-engine-field">
                <span>默认模型与思考强度</span>
                <ThreadModelPicker field locked cwd="" label={engine.name + ' 默认模型'}
                  executors={[{ value: engine.id, engineId: engine.id, label: engine.name }]}
                  value={{ actor: engine.id, model: draft.defaultModel, reasoning: draft.defaultReasoning }}
                  onChange={next => patchDraft(engine.id, {
                    defaultModel: next.model, defaultReasoning: next.reasoning ?? 'default',
                  })} />
              </div>
              <div className="team-engine-field">
                <span>操作审批</span>
                <Select
                  label={`${engine.name} 操作审批`}
                  value={draft.defaultPermissionMode}
                  onChange={(val) => patchDraft(engine.id, { defaultPermissionMode: val as TeamEnginePermissionMode })}
                  options={PERMISSION_OPTIONS}
                />
              </div>
              <div className="team-engine-field">
                <span>附加提示词</span>
                <Select
                  label={`${engine.name} 附加提示词方案`}
                  value={draft.harnessProfileId || ''}
                  onChange={(val) => patchDraft(engine.id, { harnessProfileId: val })}
                  options={(() => {
                    const base = [
                      {
                        value: '',
                        label: '不追加（使用引擎自带提示词）',
                        description: '不额外注入自定义指令',
                      },
                      ...harnessProfiles.map((profile) => {
                        const text = profile.customInstructions.trim();
                        const disabled = profile.sections?.addendum === false;
                        return {
                          value: profile.id,
                          label: profile.name,
                          description: !text
                            ? '当前未填写附加指令'
                            : disabled
                              ? '该方案已关闭「自定义补充」开关'
                              : `追加附加指令 · ${text.length} 字`,
                        };
                      }),
                    ];
                    const selected = (draft.harnessProfileId || '').trim();
                    if (selected && !base.some((o) => o.value === selected)) {
                      base.push({
                        value: selected,
                        label: '原方案已删除（将不追加）',
                        description: '可重新选择或切回「不追加」',
                      });
                    }
                    return base;
                  })()}
                />
              </div>
              <label className="team-engine-field">
                <span>程序路径</span>
                <input
                  disabled={!!saved.connection}
                  value={draft.binaryOverride}
                  placeholder="留空自动查找"
                  onChange={(e) => patchDraft(engine.id, { binaryOverride: e.target.value })}
                />
              </label>
              <label className="team-engine-field is-wide">
                <span>启动参数</span>
                <input
                  disabled={!!saved.connection}
                  value={draft.extraArgs}
                  placeholder="例如：--profile dev"
                  onChange={(e) => patchDraft(engine.id, { extraArgs: e.target.value })}
                />
              </label>
            </div>
            <div className="team-engine-drawer-foot">
              {canRemove && <div className="engine-actions">
                <button type="button" className="dialog-text-action" disabled={!!active}
                  onClick={() => void manage(engine, 'update')}>更新至最新版</button>
              </div>}
              {hasDraftChanges && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => setDrafts((current) => {
                    const copy = { ...current };
                    delete copy[engine.id];
                    return copy;
                  })}
                >
                  取消修改
                </button>
              )}
              <button
                type="button"
                className="primary-button"
                disabled={isSaving || !hasDraftChanges}
                onClick={() => void saveEngineDraft(engine.id)}
              >
                {isSaving ? '保存中…' : '保存配置'}
              </button>
            </div>
          </div>}
        </Disclosure>}
      </div>
    );
  }

  const ready = readyTeamEngines(installedEngines, settings);
  const effectiveDefault = preferredEngineId(ready, settings?.defaultEngineId);
  const defaultEngineOptions = [
    { value: '', label: '自动选择' },
    ...ready.map(engine => ({ value: engine.id, label: engine.id === 'pi-studio' ? 'Weave 内置' : engine.name })),
    ...(settings?.defaultEngineId && !effectiveDefault
      ? [{ value: settings.defaultEngineId, label: '已不可用，请重选', disabled: true }] : []),
  ];

  async function changeDefaultEngine(nextEngineId: string) {
    try {
      const updated = await window.piApi.teamSaveSettings({ defaultEngineId: nextEngineId });
      setSettings(updated);
      const picked = defaultEngineOptions.find((o) => o.value === nextEngineId)?.label || '自动选择';
      toast.success(`默认执行引擎已切换为 ${picked}`);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  }

  return (
    <div className={embedded ? 'agents-settings engines-settings-page is-embedded' : 'settings-preference-page agents-settings engines-settings-page'}>
      {!embedded && (
        <SettingsPageHeader
          title="执行引擎"
          meta={
            <>
              管理内置引擎与本机已安装的命令行 AI 工具；并发与代码隔离策略请在
              {onOpenOrchestration ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="team-settings-inline-link"
                    onClick={onOpenOrchestration}
                  >
                    多任务协作
                  </button>
                  {' '}
                </>
              ) : '「多任务协作」'}
              中设置。
            </>
          }
        />
      )}

      {confirmation.dialog}
      {installing && <EngineInstallDialog engine={installing} onClose={() => setInstalling(undefined)}
        onConfirm={choice => void manage(installing, 'install', choice)} />}
      {typeof window.piApi.teamEngineOpenDirectory !== 'function' && <p role="status" className="engine-status">请重启 Weave 以使用新版引擎管理功能。</p>}
      {access?.kind === 'key' && <EngineKeyDialog engine={access.engine} current={getSavedPref(access.engine.id).connection}
        onSave={connection => bindKey(access.engine.id, connection)} onClose={() => setAccess(undefined)} />}
      {access?.kind === 'login' && <EngineLogin engine={access.engine} onFinish={message => {
        setAccess(undefined);
        setExpandedId(access.engine.id);
        setFailure(message ? { id: access.engine.id, message } : undefined);
        void loadAll(true);
      }} />}
      {loading ? (
        <div className="settings-loading-card">
          <LoadingState variant="section">正在检测本机已安装引擎…</LoadingState>
        </div>
      ) : (
        <div className="agents-rig-stack">
          <section className="settings-preference-card agents-deck" aria-label="默认执行引擎">
            <div className="agents-deck-row">
              <span className="agents-row-badge" aria-hidden="true">
                <TeamEngineIcon engineId={effectiveDefault || settings?.defaultEngineId} size={18} />
              </span>
              <div className="agents-row-copy">
                <div className="agents-row-head">
                  <h3 title="自动选择会优先使用已启用的本机 CLI。">新工作空间默认引擎</h3>
                </div>
              </div>
              <div className="agents-row-controls">
                <Select
                  label="新工作空间默认引擎"
                  value={settings?.defaultEngineId || ''}
                  options={defaultEngineOptions}
                  onChange={(val) => void changeDefaultEngine(val)}
                />
              </div>
            </div>
          </section>

          <div className="engines-section-bar">
            <span className="agents-deck-label">已安装 · {installedEngines.length}</span>
            <button
              type="button"
              className="agents-slot-link"
              disabled={scanning || !!active}
              onClick={() => void loadAll(true)}
            >
              <RefreshCw className={scanning ? 'spin' : undefined} aria-hidden="true" />
              <span>{scanning ? '扫描中…' : '重新扫描'}</span>
            </button>
          </div>

          <section className="settings-preference-card agents-deck" aria-label="已安装引擎">
            {installedEngines.map((engine) => renderEngineRow(engine, true))}
          </section>

          {uninstalledEngines.length > 0 && (
            <div className="engines-uninstalled">
              <button
                type="button"
                className={`engines-section-bar engines-more agents-summary-toggle${uninstalledOpen ? ' is-open' : ''}`}
                aria-expanded={uninstalledOpen}
                onClick={() => setUninstalledOpen((open) => !open)}
              >
                <span>未安装 · {uninstalledEngines.length}</span>
                <ChevronDown aria-hidden="true" />
              </button>
              <Disclosure open={uninstalledOpen}>
                {() => <section className="settings-preference-card agents-deck" aria-label="未安装引擎">
                  {uninstalledEngines.map((engine) => renderEngineRow(engine, false))}
                </section>}
              </Disclosure>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
