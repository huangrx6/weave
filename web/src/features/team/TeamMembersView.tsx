import { useChatSpace } from '../temporary-chat/chat-space-context';
import { pinChatBot, type ChatBot } from '../temporary-chat/chat-bot-library';
import { BotChatFields, useBotChatDraft } from '../temporary-chat/BotChatFields';
import { templates } from '../temporary-chat/chat-bot-templates';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { PageLoading } from '../../shared/ui/PageLoading';
import { flushSync } from 'react-dom';
import { errorText } from '../../shared/lib/error-text';
import { useBotSettings } from '../agents/bot-settings-context';
import { FeatureEmptyState } from '../../shared/ui/FeatureEmptyState';
import type { RoleMemorySection } from '../../types/role-memory';
import { groupRoleSpaces, matchingRoles } from './role-spaces';
import './styles/role-directory.css';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import {
  Check,
  Copy,
  Edit3, Ellipsis, MessageCircle, Pin, PinOff, Trash2,
  LayoutTemplate,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { Select } from '../../shared/ui/Select';
import { DEFAULT_AVATAR } from '../subagents/role-avatars';
import { SubagentProfileEditor } from '../subagents/SubagentProfileEditor';
import type { SubagentProfile } from '../../types/subagent-types';
import { useToast } from '../../shared/ui/Toast';
import type { PiWorkspace } from '../../shell/layout/app-types';
import type {
  TeamBot,
  TeamBotInput,
  TeamBotResources,
  TeamBotRoleKind,
  TeamBotTemplateInput,
  TeamBotTemplateRecord,
  TeamEngineInfo,
  TeamEngineLaunchMode,
  TeamEnginePermissionMode,
  TeamEngineReasoning,
  TeamExecutionHost,
  TeamSettings,
} from '../../types/team';
import { BUILTIN_PERMISSION_OPTIONS, copyTeamText, resolveEngineInstallAction } from './team-display';
import { botToTemplateDraft } from './team-bot-templates';
import { TeamRoleCard } from './TeamRoleCard';
import { RoleMemoryContent } from './RoleMemoryPanel';
import { TeamBotTemplateEditorModal } from './TeamBotTemplateEditorModal';
import { TeamBotDetailDrawer } from './TeamPresetDrawer';
import { usesManagedCli } from './engine-selection';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { canSelectBot, executionHostOptions, remoteEngineIssue, remoteHostIssue } from './engine-selection';
import { RemoteHostSettingsDialog } from './RemoteHostSettingsDialog';
import './styles/team-stage.css';
import { ThreadModelPicker } from './ThreadModelPicker';
import { useTeamPresets } from './useTeamPresets';

const ROLE_OPTIONS: { value: TeamBotRoleKind; label: string }[] = [
  { value: 'lead', label: '团队负责人（Lead）' },
  { value: 'worker', label: '执行成员（Worker）' },
  { value: 'reviewer', label: '独立审阅官（Reviewer）' },
  { value: 'researcher', label: '研究员（Researcher）' },
];

type IdentitySeed = Pick<TeamBot, 'name' | 'description' | 'instructions' | 'personality' | 'avatarId'>;

function availableName(base: string, bots: ChatBot[]) {
  const names = new Set(bots.map(bot => bot.name.toLocaleLowerCase()));
  let name = base;
  for (let i = 2; names.has(name.toLocaleLowerCase()); i++) name = base + ' ' + i;
  return name;
}

export function BotEditorDialog({
  chatBot, seed, action,
  cwd,
  workspaces,
  bot,
  initialSection,
  template,
  resources,
  engines,
  hosts,
  onHostsChanged,
  teamSettings,
  onSave,
  onClose,
}: {
  chatBot?: ChatBot;
  seed?: IdentitySeed;
  action?: string;
  bot: TeamBot | null;
  initialSection?: RoleMemorySection;
  cwd: string;
  workspaces?: PiWorkspace[];
  template?: TeamBotTemplateRecord | null;
  resources: TeamBotResources | null;
  engines: TeamEngineInfo[];
  hosts: TeamExecutionHost[];
  onHostsChanged: (hosts: TeamExecutionHost[]) => void;
  teamSettings?: TeamSettings | null;
  onSave: (input: TeamBotInput) => Promise<void>;
  onClose: () => void;
}) {
  // Both projections must describe the same revision when the draft opens.
  const [initialChat] = useState(chatBot);
  const staleChat = bot && (!initialChat || initialChat.revision !== bot.revision || chatBot?.revision !== bot.revision);
  const chat = useBotChatDraft(initialChat);
  const { library } = useChatSpace();
  const [engineId, setEngineId] = useState(() => bot
    ? bot.engineId || 'pi-studio'
    : template?.engineId || (action ? 'pi-studio' : teamSettings?.defaultEngineId) || 'pi-studio');
  const [memoryBusy, setMemoryBusy] = useState(false);
  const isBuiltinEngine = engineId === 'pi-studio';
  const [initialRole] = useState<SubagentProfile>(() => ({
    id: bot?.id ?? '', revision: bot?.revision ?? 0,
    name: bot?.name ?? seed?.name ?? template?.name ?? '',
    description: bot?.description ?? seed?.description ?? template?.description ?? '',
    instructions: bot?.instructions ?? seed?.instructions ?? template?.instructions ?? '',
    personality: bot?.personality ?? seed?.personality ?? '',
    memory: bot?.memory ?? '',
    avatarId: bot?.avatarId || seed?.avatarId || template?.avatarId || DEFAULT_AVATAR,
    model: bot?.model ?? (isBuiltinEngine ? template?.engineModel : '') ?? '',
    mcpServers: bot?.mcpServers ?? null, skills: bot?.skills ?? null,
    toolProfileId: bot?.toolProfileId ?? '', permissionProfileId: bot?.permissionProfileId ?? '',
    harnessId: bot?.harnessId ?? '', runtimeOverrides: bot?.runtimeOverrides ?? {},
  }));
  const [title, setTitle] = useState(bot?.title || template?.title || '');
  const [roleKind, setRoleKind] = useState<TeamBotRoleKind>(bot?.roleKind || template?.roleKind || 'worker');
  const [enginePermissionMode, setEnginePermissionMode] = useState<TeamEnginePermissionMode>(() => isBuiltinEngine
    ? bot?.enginePermissionMode || template?.enginePermissionMode || 'cli_default'
    : 'cli_default');
  // Location belongs to the role. Engine changes must never silently move it.
  const [executionHostId, setExecutionHostId] = useState(bot?.executionHostId || template?.executionHostId || 'local');
  const [hostSettings, setHostSettings] = useState(false);
  const [hostError, setHostError] = useState('');
  useEffect(() => {
    if (hostSettings) return;
    let live = true;
    void window.piApi.teamHosts().then(next => {
      if (!live) return;
      onHostsChanged(next);
      setHostError('');
    }).catch(() => { if (live) setHostError('无法读取远程主机，请检查主机设置。'); });
    return () => { live = false; };
  }, [hostSettings, onHostsChanged]);
  type EngineDraft = {
    model: string;
    reasoning: TeamEngineReasoning;
    launchMode: TeamEngineLaunchMode;
  };
  function initialDraft(id: string, saved?: TeamBot | TeamBotTemplateRecord): EngineDraft {
    const spec = engines.find(engine => engine.id === id);
    const pref = teamSettings?.engines?.[id];
    return {
      model: saved?.engineModel ?? pref?.defaultModel ?? '',
      reasoning: saved?.engineReasoning || pref?.defaultReasoning || 'default',
      launchMode: saved?.engineLaunchMode || (spec && !spec.supportsChat && spec.supportsTerminal ? 'terminal' : 'chat'),
    };
  }
  const [drafts, setDrafts] = useState<Record<string, EngineDraft>>(() => ({
    [engineId]: initialDraft(engineId, bot ?? template ?? undefined),
  }));
  const { model: engineModel, reasoning: engineReasoning, launchMode: engineLaunchMode } = drafts[engineId];
  function selectEngine(id: string) {
    if (!drafts[id]) setDrafts({ ...drafts, [id]: initialDraft(id) });
    setEngineId(id);
    setCopiedHint(false);
  }
  function updateEngine(patch: Partial<EngineDraft>) {
    setDrafts(previous => ({ ...previous, [engineId]: { ...previous[engineId], ...patch } }));
  }
  const savedCommand = bot?.engineId === 'custom-cli' ? bot.customEngine : undefined;
  const [customBinaryPath, setCustomBinaryPath] = useState(savedCommand?.binaryPath || '');
  const [customArgsText, setCustomArgsText] = useState((savedCommand?.args || []).join(' '));
  const [copiedHint, setCopiedHint] = useState(false);
  const copiedHintTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
      copiedHintTimerRef.current = null;
    }
  }, []);

  const selectedEngine = useMemo(
    () => engines.find((e) => e.id === engineId) || null,
    [engines, engineId],
  );
  const selectedInstallAction = useMemo(
    () => resolveEngineInstallAction(selectedEngine),
    [selectedEngine],
  );
  const remote = executionHostId !== 'local';
  const managed = !remote && usesManagedCli(engineId, bot?.engineId === engineId ? bot.customEngine : undefined);
  const host = hosts.find(item => item.id === executionHostId);
  const remoteIssue = remoteEngineIssue(selectedEngine, engineLaunchMode);
  const hostIssue = hostError || remoteHostIssue(host);
  const isCustomEngine = engineId === 'custom-cli';

  const hostOptions = executionHostOptions(hosts, executionHostId, remoteIssue);

  async function handleCopyInstallCommand(command: string) {
    const ok = await copyTeamText(command);
    if (!ok) return;
    setCopiedHint(true);
    if (copiedHintTimerRef.current !== null) {
      window.clearTimeout(copiedHintTimerRef.current);
    }
    copiedHintTimerRef.current = window.setTimeout(() => {
      copiedHintTimerRef.current = null;
      setCopiedHint(false);
    }, 1800);
  }

  const binding = {
    engineId, engineModel: isBuiltinEngine ? '' : engineModel.trim(), roleKind, title: title.trim(),
    engineReasoning: isBuiltinEngine ? 'default' as const : engineReasoning,
    enginePermissionMode: isBuiltinEngine ? enginePermissionMode : 'cli_default' as const,
    engineLaunchMode, executionHostId,
    ...(remote ? { defaultIsolation: 'workspace' as const } : {}),
    capabilityMode: 'cli_native' as const,
    enableTeamMcp: isBuiltinEngine && (bot ?? template)?.enableTeamMcp !== false,
    customEngine: isCustomEngine ? {
      ...savedCommand,
      binaryPath: customBinaryPath.trim(),
      args: savedCommand?.args?.join(' ') === customArgsText ? savedCommand.args : customArgsText.trim().split(/\s+/).filter(Boolean),
    } : undefined,
  };
  const initialBinding = useRef(JSON.stringify(binding));
  const changed = initialBinding.current !== JSON.stringify(binding);
  const hasBinding = Boolean(bot?.hasExecutionBinding || template || !isBuiltinEngine || changed);
  const validationError = !selectedEngine
    ? '当前执行引擎不可用，请重新选择。'
    : isCustomEngine && !customBinaryPath.trim()
      ? '请填写自定义引擎的可执行命令路径。'
      : remote ? remoteIssue || hostIssue : '';

  const identityExtra = (
    <div className="role-identity-extra">
      <div className="role-field">
        <span>岗位类型</span>
        <Select label="岗位类型" value={roleKind} options={ROLE_OPTIONS} onChange={value => setRoleKind(value as TeamBotRoleKind)} />
      </div>
      <label className="role-field">
        <span>岗位头衔</span>
        <input name="roleTitle" autoComplete="off" value={title} maxLength={60}
          placeholder="可选，例如后端架构师…" onChange={event => setTitle(event.target.value)} />
      </label>
    </div>
  );

  const engineSection = (
    <div className="role-field">
      <span>执行引擎</span>
      <Select label="选择执行引擎" value={engineId} onChange={selectEngine} placeholder="请选择执行引擎"
        options={engines.map(engine => ({
          value: engine.id,
          label: ENGINE_META[engine.id]?.shortName || engine.name,
          icon: <TeamEngineIcon engineId={engine.id} size={16} />,
          description: engine.group === 'custom' ? '自定义命令'
            : engine.id === 'pi-studio' ? '内置'
              : !engine.available ? '本机未安装' : engine.version || '已就绪',
        }))} />
    </div>
  );

  const externalModelSection = selectedEngine && !isBuiltinEngine ? (
    <>
      {isCustomEngine ? (
        <label className="role-field">
          <span>可执行命令路径</span>
          <input required name="binaryPath" autoComplete="off" spellCheck={false} value={customBinaryPath} placeholder="/usr/local/bin/my-agent-cli…"
            onChange={event => setCustomBinaryPath(event.target.value)} />
        </label>
      ) : (
        <div className="role-field">
          <span>{selectedEngine.reasoningLevels.some(level => level !== 'default') ? '模型与思考强度' : '模型'}</span>
          <ThreadModelPicker field locked cwd={cwd} label="绑定模型"
            executors={[{ value: engineId, engineId, label: engineModel ? selectedEngine.name : '使用引擎默认模型', remote }]}
            value={{ actor: engineId, model: engineModel, reasoning: engineReasoning }}
            onChange={next => updateEngine({ model: next.model, reasoning: next.reasoning ?? 'default' })} />
        </div>
      )}
    </>
  ) : null;

  const locationSection = (
    <>
      <div className="role-field">
        <span>执行位置</span>
        <Select label="执行位置" disabled={!remote && (!!remoteIssue || hostOptions.length === 1)}
          value={executionHostId} options={hostOptions} onChange={setExecutionHostId} />
      </div>
      <p className={isBuiltinEngine ? 'role-location-note' : 'role-engine-note'}>
        {remote ? <>
          {host?.defaultWorkdir && <>执行目录 <code>{host.defaultWorkdir}</code>。</>}
          {!validationError && <>使用远端账户与 CLI 权限，仅发送文字和已选摘录，无法保证只读。</>}
        </> : isBuiltinEngine ? '使用「项目权限」中设置的工具和审批规则。' : remoteIssue || hostError || (managed
          ? '项目对话使用 Weave 的技能、工具和审批规则。CLI 接收文本和工具结果。独立终端使用 CLI 自身配置。'
          : '使用本机 CLI 的工具和权限配置。')}
        {engineLaunchMode === 'terminal' && selectedEngine?.supportsChat &&
          <button type="button" className="dialog-text-action" onClick={() => updateEngine({ launchMode: 'chat' })}>改用对话模式</button>}
        {(!remoteIssue || remote) && <button className="dialog-text-action" type="button" aria-haspopup="dialog"
          onClick={() => setHostSettings(true)}>前往远程主机设置</button>}
      </p>
      {!remote && !isBuiltinEngine && !isCustomEngine && selectedEngine && !selectedEngine.available && (
        <div className="tm-engine-banner role-engine-note">
          {selectedInstallAction.kind === 'command' ? (
            <span className="tm-engine-install-row">
              <span>本机未检测到 {selectedEngine.name}</span>
              <code>{selectedInstallAction.command}</code>
              <button
                type="button"
                className={`tm-engine-copy-btn dialog-text-action${copiedHint ? ' is-copied' : ''}`}
                onClick={() => void handleCopyInstallCommand(selectedInstallAction.command)}
              >
                {copiedHint ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                <span>{copiedHint ? '已复制' : '复制命令'}</span>
              </button>
            </span>
          ) : (
            <span className="tm-engine-install-row">
              <span>
                未在本机 PATH 检测到 {selectedEngine.name}
                {selectedInstallAction.kind === 'note'
                  ? `，${/^(通过|在|请)/.test(selectedInstallAction.hint) ? `请${selectedInstallAction.hint.replace(/^请/, '')}` : `安装参考：${selectedInstallAction.hint}`}`
                  : ''}
              </span>
            </span>
          )}
        </div>
      )}
      {isCustomEngine && (
        <label className="role-field role-engine-note">
          <span>附加启动参数（空格分隔）</span>
          <input name="customArgs" autoComplete="off" spellCheck={false}
            value={customArgsText} placeholder="按命令行工具的要求填写模型等参数…"
            onChange={event => setCustomArgsText(event.target.value)} />
        </label>
      )}
    </>
  );

  const permissionSection = (profileName?: string) => (
    <div className="role-editor-block">
      <div className="role-editor-row">
        <h3>操作审批</h3>
        <Select label="操作审批" value={enginePermissionMode} options={BUILTIN_PERMISSION_OPTIONS}
          onChange={value => setEnginePermissionMode(value as TeamEnginePermissionMode)} />
      </div>
      <p>{enginePermissionMode === 'cli_default'
        ? profileName ? `使用「${profileName}」中的审批规则。` : '使用项目在「工具与权限」中设置的审批规则。'
        : BUILTIN_PERMISSION_OPTIONS.find(option => option.value === enginePermissionMode)?.description}</p>
    </div>
  );

  return <>
    <SubagentProfileEditor
      initial={initialRole} action={action}
      chat={<BotChatFields state={chat} />} chatIncomplete={chat.incomplete}
      presets={!bot && !template && !seed ? choose => <div className="role-quick-start" role="group" aria-label="快速填入">
        {templates.map(item => <button type="button" className="secondary-button" key={item.name}
          onClick={() => choose({ ...item, name: availableName(item.name, library.bots) })}>{item.name}</button>)}
      </div> : undefined}
      cwd={cwd}
      onClose={onClose}
      resources={resources}
      identityExtra={identityExtra}
      initialSection={initialSection}
      memoryBusy={memoryBusy}
      roleMemory={bot && <RoleMemoryContent roleId={bot.id} workspaces={workspaces} initialSection={initialSection}
        onBusyChange={setMemoryBusy} />}
      engineSection={engineSection}
      externalModelSection={externalModelSection}
      locationSection={locationSection}
      permissionSection={permissionSection}
      isBuiltinEngine={isBuiltinEngine}
      weaveAccess={isBuiltinEngine || managed}
      executionDirty={changed || chat.dirty}
      validationError={staleChat ? 'Bot 配置已变化，请重新打开编辑器。' : bot && !changed ? '' : validationError}
      confirmAutomatic={isBuiltinEngine && hasBinding && enginePermissionMode === 'full_auto'
        && (bot?.engineId !== 'pi-studio' || bot?.enginePermissionMode !== 'full_auto')}
      onSave={profile => onSave({ ...profile, ...((!bot || changed) && { ...binding, hasExecutionBinding: hasBinding }),
        ...((!bot || chat.dirty) && { chat: chat.value }) })}
    />
    {hostSettings && <RemoteHostSettingsDialog onClose={() => setHostSettings(false)} />}
  </>;
}

export function TeamMembersView({
  workspaces,
  onOpenTemplates,
  renderToolbar,
}: {
  workspaces: PiWorkspace[];
  onOpenTemplates?: () => void;
  renderToolbar: (actions?: ReactNode) => ReactNode;
}) {
  const toast = useToast();
  const confirmation = useActionConfirmation();
  const { request, finishBotSettings, chatWithBot, showBotMemory } = useBotSettings();
  const { library, openMemory } = useChatSpace();
  const fromChat = request?.origin === 'chat' ? request : null;
  const direct = Boolean(request?.create || fromChat?.botId);
  const created = useRef<string>();
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement }>();
  const chatById = useMemo(() => new Map(library.bots.map(bot => [bot.id, bot])), [library.bots]);
  const fromRoom = request?.origin === 'project' ? request : null;
  const cwd = fromRoom?.cwd ?? workspaces[0]?.cwd;
  const { data: overview, error, reload } = useTeamPresets(true);
  const [resources, setResources] = useState<TeamBotResources | null>(null);
  const [resourceError, setResourceError] = useState('');
  const resourceRequest = useRef(0);
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const [hosts, setHosts] = useState<TeamExecutionHost[]>([]);
  const [editor, setEditor] = useState<{ bot: TeamBot | null; section?: RoleMemorySection; seed?: IdentitySeed } | undefined>(() => {
    const title = fromChat?.createFrom?.trim();
    return request?.create ? { bot: null, seed: fromChat?.template || (title ? {
      name: availableName(title.slice(0, 12) + '助手', library.bots),
      description: ('帮助我处理与「' + title + '」有关的问题，缺少必要信息时先问我。').slice(0, 500),
    } : undefined) } : undefined;
  });
  const opened = useRef(false);
  useEffect(() => {
    if (fromChat?.botId && overview && !opened.current) {
      opened.current = true;
      const bot = overview.bots.find(row => row.id === fromChat.botId);
      if (bot) setEditor({ bot });
      else toast.error('Bot 已删除，请重新选择。');
    }
  }, [fromChat, overview, toast]);
  const editingBot = editor?.bot;
  const [inspectingBotId, setInspectingBotId] = useState<string | null>(null);
  const [query, setQuery] = useState<string>(fromChat?.template?.name ?? '');
  const search = useRef<HTMLInputElement>(null);
  const [savingTemplateBot, setSavingTemplateBot] = useState<TeamBot | null>(null);

  const loadResources = useCallback(async () => {
    const current = ++resourceRequest.current;
    setResourceError('');
    try {
      const res = await window.piApi.teamBotResources(cwd);
      if (current !== resourceRequest.current) return;
      setResources(res);
      if (Array.isArray(res.engines)) setEngines(res.engines);
      if (Array.isArray(res.hosts)) setHosts(res.hosts);
    } catch (cause) {
      if (current === resourceRequest.current) setResourceError(errorText(cause));
    }
  }, [cwd]);

  useEffect(() => {
    setResources(null);
    void loadResources();
    return () => { ++resourceRequest.current; };
  }, [loadResources]);

  useEffect(() => {
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind === 'settings') {
        void loadResources();
      }
    });
    return () => unsub?.();
  }, [loadResources]);

  const engineById = useMemo(
    () => new Map(engines.map((e) => [e.id, e])),
    [engines],
  );
  const hostById = useMemo(
    () => new Map(hosts.map((h) => [h.id, h])),
    [hosts],
  );

  const enginePrefs = overview?.settings?.engines || {};
  const pickerEngines = useMemo(() => {
    const boundEngineId = editingBot?.engineId;
    return engines.filter((e) => (
      e.id === 'pi-studio'
      || e.id === boundEngineId
      || enginePrefs[e.id]?.enabled !== false
    ));
  }, [engines, enginePrefs, editingBot?.engineId]);

  const byRole = useMemo(() => groupRoleSpaces(overview?.spaces || []), [overview?.spaces]);
  const visibleRoles = useMemo(() => matchingRoles(overview?.bots || [], byRole, query), [overview?.bots, byRole, query]);

  const inspectingBot = useMemo(
    () => (inspectingBotId && overview ? overview.bots.find((b) => b.id === inspectingBotId) || null : null),
    [inspectingBotId, overview],
  );

  // A background refresh must not unmount an editor with unsaved fields.
  const loadError = (!overview || !editor ? error : '') || (direct && !resources && resourceError)
    || (!library.bots.length && library.error);
  if (loadError) {
    const errNode = (
      <div role="alert" className="team-notice">
        <span>{loadError}</span>
        {direct && <button className="secondary-button" onClick={finishBotSettings}>返回</button>}
        <button className="secondary-button" onClick={() => {
          if (library.error) void library.refresh();
          if (error) void reload();
          if (resourceError) void loadResources();
        }}>重试</button>
      </div>
    );
    return (
      <div className="agents-roles-pane">
        {renderToolbar()}
        {errNode}
      </div>
    );
  }
  if (!overview || library.loading || (direct && !resources)) {
    return (
      <div className="agents-roles-pane">
        {renderToolbar()}
        <PageLoading onRetry={() => { void reload(); void loadResources(); }}>正在读取 Bot 与引擎…</PageLoading>
      </div>
    );
  }

  async function handleSaveBot(input: TeamBotInput) {
    const savedBot = await window.piApi.teamSaveBot(input);
    if (fromRoom) fromRoom.onCreated(savedBot, hosts);
    else if (!input.id && fromChat) {
      created.current = savedBot.id;
      fromChat.onCreated?.(savedBot.id);
    } else await reload(true);
    toast.success(input.id ? '已更新 Bot 配置' : '已创建 Bot');
  }

  function closeEditor() {
    if (!direct && !created.current) return setEditor(undefined);
    // The editor already saved or confirmed discard. Release its draft guard
    // before Settings runs its own leave check.
    flushSync(() => setEditor(undefined));
    if (created.current && !fromChat?.onCreated) chatWithBot(created.current, true);
    else finishBotSettings();
  }

  async function handleDeleteBot(bot: TeamBot) {
    if (bot.revision === undefined) return toast.error('无法读取 Bot 版本，请刷新后重试。');
    let running: number;
    let personal: string;
    let chatCount = 0;
    let deleteChats = false;
    try {
      const [current, usage] = await Promise.all([
        window.piApi.teamThreadsList(undefined, { includeSettled: false }),
        window.piApi.chatBotUsage(bot.id),
      ]);
      if (usage.rooms.length) {
        toast.error('请先从使用此 Bot 的项目中移除成员或结束对应工作空间。');
        return;
      }
      chatCount = usage.chats;
      personal = (usage.chats ? `聊天空间的 ${usage.chats} 段聊天默认保留为只读记录。` : '')
        + (usage.memories ? `同时删除 ${usage.memories} 条聊天记忆。` : '');
      running = current.filter(thread => thread.botPresetId === bot.id && thread.displayState === 'running').length;
    } catch (cause) {
      toast.error(cause);
      return;
    }
    const accepted = await confirmation.confirm({
      title: `删除 Bot「${bot.name}」？`,
      description: (running ? `还有 ${running} 个对话正在运行。` : '')
        + personal + '删除将移除此 Bot 的资料、用户偏好、项目经验和由其共享的共识。历史任务记录会保留。此操作无法撤销。',
      checkbox: chatCount ? { label: '同时删除这 ' + chatCount + ' 段私聊', onChange: checked => { deleteChats = checked; } } : undefined,
      confirmLabel: '删除 Bot',
      tone: 'danger',
    });
    if (!accepted) return;
    try {
      await window.piApi.teamDeleteBot(bot.id, bot.revision, deleteChats);
      if (inspectingBotId === bot.id) setInspectingBotId(null);
      await reload(true);
      toast.success(`已删除「${bot.name}」`);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleSaveBotAsTemplate(input: TeamBotTemplateInput) {
    await window.piApi.teamSaveBotTemplate(input);
    toast.success(`已保存模板「${input.name}」，可在「Bot 模板」中复用`);
  }

  const actions = (
    <>
      {overview.bots.length > 0 && <div className="search-field role-directory-search">
        <Search size={14} aria-hidden />
        <input type="search" ref={search} name="role-search" aria-label="搜索 Bot 或工作空间" placeholder="搜索 Bot 或工作空间…"
          autoComplete="off" value={query} onChange={event => setQuery(event.target.value)} />
        {query && <button type="button" className="icon-button" aria-label="清除 Bot 搜索" onClick={() => { setQuery(''); search.current?.focus(); }}>
          <X size={13} aria-hidden />
        </button>}
      </div>}
      <button
        type="button"
        className="primary-button"
        onClick={() => setEditor({ bot: null })}
      >
        <Plus size={14} aria-hidden="true" />
        新建 Bot
      </button>
    </>
  );

  const content = (
    <>
      <section className="role-directory" aria-label="Bot 列表">
        {visibleRoles.length > 0 && (
          <ul className="tm-char-grid role-directory-grid">
            {visibleRoles.map(bot => {
              const chat = chatById.get(bot.id);
              const engineId = bot.engineId || 'pi-studio';
              const spaces = byRole.get(bot.id) || [];
              const remoteHost = bot.executionHostId && bot.executionHostId !== 'local' ? bot.executionHostId : '';
              const available = canSelectBot(bot, engines, overview.settings) && !(remoteHost && remoteHostIssue(hostById.get(remoteHost)));
              const spaceNames = spaces.map(space => space.project + ' / ' + space.title);
              const active = spaces.filter(space => space.state === '运行中').length;
              const model = engineId === 'pi-studio' ? bot.model : bot.engineModel;
              return (
                <TeamRoleCard key={bot.id} role={bot} selected={inspectingBotId === bot.id}
                  onOpen={() => setInspectingBotId(bot.id)}
                  actions={<>
                    <button type="button" className="icon-button is-compact" disabled={!chat} aria-pressed={!!chat?.pinned}
                      title={chat?.pinned ? '取消固定' : '固定到聊天侧栏顶部'} aria-label={(chat?.pinned ? '取消固定 ' : '固定 ') + bot.name}
                      onClick={() => void pinChatBot(bot.id, !chat?.pinned).catch(toast.error)}>
                      {chat?.pinned ? <PinOff /> : <Pin />}
                    </button>
                    <button type="button" className="icon-button is-compact" aria-haspopup="menu" aria-expanded={menu?.id === bot.id}
                      aria-label={bot.name + ' 的更多操作'} onClick={event => setMenu({ id: bot.id, anchor: event.currentTarget })}>
                      <Ellipsis />
                    </button>
                    {menu?.id === bot.id && <ActionMenu anchor={menu.anchor} placement="below" align="end" label="Bot 操作"
                      onClose={() => setMenu(undefined)} items={[
                        { label: '新对话', icon: Plus, disabled: !chat || !!chat.unavailable, run: () => chatWithBot(bot.id, true) },
                        { label: '聊天记忆', iconNode: <MemoryIcon />, run: () => showBotMemory(() => openMemory(bot.id)) },
                        { label: '项目记忆', iconNode: <MemoryIcon />, run: () => setEditor({ bot, section: 'project' }) },
                        { label: '复制 Bot', icon: Copy, dividerBefore: true, run: () => setEditor({ bot: null, seed: {
                          name: availableName(bot.name.slice(0, 88) + ' 副本', library.bots), avatarId: bot.avatarId,
                          description: bot.description, instructions: bot.instructions, personality: bot.personality,
                        } }) },
                        { label: '保存为模板', icon: LayoutTemplate, run: () => setSavingTemplateBot(bot) },
                        { label: '删除 Bot', icon: Trash2, destructive: true, run: () => void handleDeleteBot(bot) },
                      ]} />}
                  </>}
                  footer={<>
                    <span className="tm-char-spec role-directory-meta">
                      <span className="role-directory-engine" title={model || undefined}>
                        {ENGINE_META[engineId]?.shortName || '需重新绑定'}
                      </span>
                      {remoteHost && <span>远程</span>}
                      {!available && <span className="role-directory-warning">项目不可用</span>}
                      {spaces.length > 0 && <span title={spaceNames.join('\n')}>{spaces.length} 个空间</span>}
                      {active > 0 && <span>{active} 个运行中</span>}
                    </span>
                    <button type="button" className="tm-char-cta" title={chat?.unavailable} disabled={!chat || !!chat.unavailable}
                      onClick={() => chatWithBot(bot.id, false)} aria-label={'继续聊天 · ' + bot.name}>
                      <MessageCircle size={13} aria-hidden />聊天
                    </button>
                    <button type="button" className="tm-char-cta" aria-label={`编辑 ${bot.name}`} onClick={() => setEditor({ bot })}>
                      <Edit3 size={13} aria-hidden />
                      编辑
                    </button>
                  </>}
                />
              );
            })}
          </ul>
        )}
        {overview.bots.length > 0 && !visibleRoles.length && (
          <div className="role-directory-no-match" role="status">没有匹配的 Bot
            <button type="button" className="settings-text-button" onClick={() => { setQuery(''); search.current?.focus(); }}>清除搜索</button>
          </div>
        )}
        {!overview.bots.length && (
          <FeatureEmptyState heading="h3" title="添加第一个 Bot">
            {onOpenTemplates && (
              <button
                type="button"
                className="secondary-button"
                onClick={onOpenTemplates}
              >
                <LayoutTemplate size={14} aria-hidden="true" />
                从 Bot 模板创建
              </button>
            )}
          </FeatureEmptyState>
        )}
      </section>

      {inspectingBot && (
        <TeamBotDetailDrawer
          bot={inspectingBot}
          spaces={byRole.get(inspectingBot.id) || []}
          resources={resources}
          engine={engineById.get(inspectingBot.engineId || 'pi-studio')}
          host={hostById.get(inspectingBot.executionHostId || 'local')}
          onClose={() => setInspectingBotId(null)}
          onEdit={() => setEditor({ bot: inspectingBot })}
          onMemory={section => setEditor({ bot: inspectingBot, section })}
          onSaveAsTemplate={() => setSavingTemplateBot(inspectingBot)}
          onDelete={() => void handleDeleteBot(inspectingBot)}
        />
      )}

      {editor && (
        <BotEditorDialog
          cwd={cwd || ''}
          workspaces={workspaces}
          bot={editor.bot} seed={editor.seed}
          chatBot={editingBot ? chatById.get(editingBot.id) : undefined}
          action={!editingBot && fromChat ? fromChat.onCreated ? '创建并选中' : '创建并聊天' : undefined}
          initialSection={editor.section}
          resources={resources}
          engines={pickerEngines}
          hosts={hosts}
          onHostsChanged={setHosts}
          teamSettings={overview.settings}
          onSave={handleSaveBot}
          onClose={closeEditor}
        />
      )}

      {savingTemplateBot && (
        <TeamBotTemplateEditorModal
          mode="from_bot"
          initial={botToTemplateDraft(savingTemplateBot)}
          engines={engines}
          hosts={hosts}
          onSave={handleSaveBotAsTemplate}
          onClose={() => setSavingTemplateBot(null)}
        />
      )}
      {confirmation.dialog}
    </>
  );

  return (
    <div className="agents-roles-pane">
      {renderToolbar(actions)}
      {content}
    </div>
  );
}
