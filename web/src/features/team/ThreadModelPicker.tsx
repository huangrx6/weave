import { ChoiceGroup } from '../../shared/ui/ChoiceGroup';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Bot, Box, Check, Gauge, RotateCcw, SlidersHorizontal, Sparkles } from 'lucide-react';
import { CatalogModelDialog } from '../models/CatalogModelDialog';
import { ModelPickerContext } from '../models/model-picker-context';
import { ModelPickerDialog, ModelPickerTrigger } from '../models/ModelPickerDialog';
import { ProviderIcon } from '../models/ProviderIcon';
import { errorText } from '../../shared/lib/error-text';
import { displayedThinkingLevel, modelChoice, roleThinkingLevel, thinkingLabels, type EngineModelCatalog, type ModelCatalog, type RoleThinking, type ThinkingLevel } from '../../types/model-types';
import type { TeamSettings } from '../../types/team';
import { ENGINE_META, TeamEngineIcon } from './TeamEngineBadge';
import { TeamBotAvatar } from './TeamBotAvatar';
import { ComposerEffortContext } from './composer-effort';

export type Executor = {
  value: string;
  label: string;
  engineId: string;
  avatarId?: string;
  description?: string;
  roleDefaults?: RoleThinking;
  preset?: string;
  presetReasoning?: ThinkingLevel;
  remote?: boolean;
};
export type ExecutorChoice = { actor: string; model: string; reasoning?: ThinkingLevel };
type Props = {
  cwd: string;
  label: string;
  executors: Executor[];
  value: ExecutorChoice;
  disabled?: boolean;
  deferredNotice?: string;
  locked?: boolean;
  field?: boolean;
  defaultEngineId?: string;
  onDefaultEngineChange?: (engineId: string) => void;
  onChange: (next: ExecutorChoice) => void | Promise<void>;
};

function requestedLevel(choice: ExecutorChoice, actor?: Executor): ThinkingLevel {
  return choice.reasoning ?? (!choice.model ? actor?.presetReasoning : undefined) ?? 'default';
}

export function ThreadModelPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const { models, defaultSelection } = useContext(ModelPickerContext);
  const actor = props.executors.find(e => e.value === props.value.actor);
  const configuredDefault = !props.value.actor && props.defaultEngineId !== undefined
    ? props.defaultEngineId
      ? props.executors.find(e => e.value === props.defaultEngineId)
      : props.executors.find(e => e.value === e.engineId && e.engineId && e.engineId !== 'pi-studio')
        || props.executors.find(e => e.value === 'pi-studio')
    : undefined;
  const builtin = actor?.engineId === 'pi-studio' && !actor.remote;
  const needsDirectory = builtin || (open && !props.locked && props.executors.some(item => item.engineId === 'pi-studio' && !item.remote));
  const [directory, setDirectory] = useState<ModelCatalog>();
  // A project can open before Settings has loaded the model names.
  useEffect(() => {
    if (!needsDirectory || !props.cwd || models.length) return;
    let live = true;
    void window.piApi.models(props.cwd).then(result => { if (live) setDirectory(result); }).catch(() => {});
    return () => { live = false; };
  }, [needsDirectory, props.cwd, models]);
  const defaultRef = defaultSelection?.modelRef || directory?.defaultSelection?.modelRef;
  const model = props.value.model || actor?.preset || (builtin && props.locked ? defaultRef : '');
  const known = builtin ? (models.length ? models : directory?.models)?.find(m => m.id === model) : undefined;
  const caption = known?.name || model;
  const requested = requestedLevel(props.value, actor);
  const role = builtin ? actor.roleDefaults : undefined;
  const effort = known ? displayedThinkingLevel(modelChoice(known, requested, role)) : roleThinkingLevel(requested, role);
  const reportEffort = useContext(ComposerEffortContext);
  useEffect(() => { reportEffort?.(effort); }, [effort, reportEffort]);
  const label = builtin && props.locked && caption ? caption
    : configuredDefault ? `${props.defaultEngineId ? '默认' : '自动'} · ${configuredDefault.label}`
      : !actor?.value && props.defaultEngineId ? '请选择执行者'
      : (actor?.label || '默认引擎') + (caption ? ' · ' + caption : '');
  const triggerIcon = actor?.avatarId
    ? <TeamBotAvatar id={actor.avatarId} name={actor.label} className="thread-picker-bot-avatar is-trigger" />
    : actor?.engineId
      ? <TeamEngineIcon engineId={actor.engineId} size={15} />
      : configuredDefault?.engineId
        ? <TeamEngineIcon engineId={configuredDefault.engineId} size={15} />
        : <Bot size={15} />;
  return <>
    <ModelPickerTrigger field={props.field} icon={props.locked && !props.field ? null : triggerIcon}
      label={props.label} caption={label} effort={effort} hint={props.deferredNotice}
      open={open} disabled={props.disabled} onOpen={() => setOpen(true)} />
    {open && <PickerDialog {...props} directory={directory} close={() => setOpen(false)} />}
  </>;
}

function PickerDialog({ executors, value, cwd, locked, disabled, defaultEngineId, onDefaultEngineChange, onChange, close, directory }: Props & { close: () => void; directory?: ModelCatalog }) {
  const [draft, setDraft] = useState(value);
  const actorId = draft.actor;
  const [adjustingAgent, setAdjustingAgent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [teamSettings, setTeamSettings] = useState<TeamSettings | null>(null);
  const [selectedDefaultEngine, setSelectedDefaultEngine] = useState(defaultEngineId ?? '');
  const navScrollTopRef = useRef(0);
  const context = useContext(ModelPickerContext);
  const models = context.models.length ? context.models : directory?.models ?? [];
  const defaultSelection = context.defaultSelection ?? directory?.defaultSelection;
  const actor = executors.find(e => e.value === actorId);
  const id = actor?.engineId;
  const remote = actor?.remote;
  const isAgent = !locked && actorId.startsWith('bot:');

  useEffect(() => {
    if (locked) return;
    let live = true;
    void window.piApi.teamSettings?.().then(settings => {
      if (!live || !settings) return;
      setTeamSettings(settings);
      setSelectedDefaultEngine(settings.defaultEngineId || '');
    }).catch(() => {});
    return () => { live = false; };
  }, [locked]);

  const loadEngineModels = useCallback(async (refresh = false): Promise<EngineModelCatalog> => {
    // Local discovery cannot describe the models installed on another host.
    if (!id || remote) return { models: [], engineLevels: [], defaultModel: '' };
    return window.piApi.teamEngineModels(id, cwd, 'catalog', refresh);
  }, [id, remote, cwd]);

  const groups = [
    { name: '自动', items: executors.filter(e => !e.value) },
    { name: 'Bot', items: executors.filter(e => e.value.startsWith('bot:')) },
    { name: '内置', items: executors.filter(e => e.value === 'pi-studio') },
    { name: '本地 CLI', items: executors.filter(e => e.value && e.value !== 'pi-studio' && !e.value.startsWith('bot:')) },
  ];
  const navigation = locked ? undefined : (busy: boolean) => groups.map(group =>
    group.items.length > 0 && <section key={group.name}>
      <h3>{group.name}</h3>
      {group.items.map(item => <button type="button" key={item.value} className="dialog-list-row" data-overflow-hint="" aria-pressed={actorId === item.value}
        disabled={busy} onClick={() => {
          setError('');
          if (item.value !== actorId) setDraft(item.value === value.actor ? value : { actor: item.value, model: '' });
        }}>
        {item.avatarId
          ? <TeamBotAvatar id={item.avatarId} name={item.label} className="thread-picker-bot-avatar" />
          : item.engineId ? <TeamEngineIcon engineId={item.engineId} size={16} /> : <Bot size={16} />}
        <span className="dialog-row-title" data-hint-text="">{item.label}</span>
      </button>)}
    </section>);

  if (actor && id && (!isAgent || adjustingAgent)) {
    const external = id !== 'pi-studio' || remote;
    return <CatalogModelDialog disabled={disabled} onClose={close}
      executor={{ key: actor.value, cwd, label: actor.label, preset: actor.preset, presetReasoning: actor.presetReasoning,
        roleDefaults: external ? undefined : actor.roleDefaults,
        ...(adjustingAgent ? { onBackToAgent: () => setAdjustingAgent(false) } : { navigation, navScrollTop: navScrollTopRef }),
        loadModels: external ? loadEngineModels : undefined, remote }}
      selection={{ modelRef: draft.model, thinkingLevel: requestedLevel(draft, actor) }}
      onChoose={(model, reasoning) => onChange({ actor: actor.value, model, reasoning })} />;
  }

  const engineChoices = executors.filter(e => e.value && !e.value.startsWith('bot:'));
  const missingDefault = !!selectedDefaultEngine && !engineChoices.some(item => item.engineId === selectedDefaultEngine);
  const engineModelSubtitle = (engineId: string) => {
    if (engineId === 'pi-studio') {
      const ref = defaultSelection?.modelRef;
      return ref ? `默认模型 · ${models.find(m => m.id === ref)?.name || ref}` : '跟随 Weave 默认模型';
    }
    const configured = teamSettings?.engines?.[engineId]?.defaultModel?.trim();
    return configured ? `默认模型 · ${configured}` : '跟随 CLI 默认模型';
  };

  const confirmExecutor = async () => {
    if (!actor || disabled || saving) return;
    setSaving(true);
    setError('');
    try {
      const savedId = teamSettings?.defaultEngineId ?? (defaultEngineId ?? '');
      if (!actor.value && selectedDefaultEngine !== savedId && window.piApi.teamSaveSettings) {
        await window.piApi.teamSaveSettings({ defaultEngineId: selectedDefaultEngine });
        onDefaultEngineChange?.(selectedDefaultEngine);
      }
      await onChange(isAgent ? draft : { actor: actor.value, model: '', reasoning: 'default' });
      close();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  if (isAgent && actor && id) {
    const builtin = id === 'pi-studio';
    const engine = !remote && !builtin ? teamSettings?.engines?.[id] : undefined;
    const fallback = builtin && !remote ? defaultSelection?.modelRef : engine?.defaultModel;
    const ref = draft.model || actor.preset || fallback;
    const model = builtin && !remote && ref ? models.find(item => item.id === ref) : undefined;
    const requested = requestedLevel(draft, actor);
    const level = builtin ? roleThinkingLevel(requested, actor.roleDefaults)
      : requested !== 'default' ? requested : engine?.defaultReasoning;
    const adjusted = !!draft.model || requested !== (actor.presetReasoning ?? 'default');
    const engineName = engineChoices.find(item => item.engineId === id)?.label || ENGINE_META[id]?.shortName || id;
    return <ModelPickerDialog title="选择执行者" navigation={navigation?.(saving)} navScrollTop={navScrollTopRef}
      heading={adjusted ? '本次对话配置' : 'Bot 配置'} saving={saving} confirmDisabled={disabled} onClose={close} onConfirm={confirmExecutor}
      feedback={error && <span role="alert">{error}</span>}>
      <section className="thread-picker-agent" key={actorId} aria-label={actor.label}>
        <div className="thread-picker-agent-profile">
          <TeamBotAvatar id={actor.avatarId} name={actor.label} />
          <div>
            <strong>{actor.label}</strong>
            {actor.description && actor.description !== actor.label && <p>{actor.description}</p>}
          </div>
        </div>
        <dl>
          <div className="dialog-list-row" data-overflow-hint="">
            <dt>执行引擎</dt>
            <dd>
              <TeamEngineIcon engineId={id} size={18} />
              <span className="dialog-row-title" data-hint-text="">{engineName}{remote && ' · 远程'}</span>
            </dd>
          </div>
          <div className="dialog-list-row" data-overflow-hint="">
            <dt>模型</dt>
            <dd className="thread-picker-agent-model" title={ref}>
              {model ? <ProviderIcon provider={model.provider} name={model.providerName} size={18} /> : <Box size={18} />}
              <span className="dialog-row-title" data-hint-text="">{model ? `${model.providerName} / ${model.name}` : ref || '跟随引擎默认设置'}</span>
              {!draft.model && !actor.preset && ref && <small className="dialog-row-meta">引擎默认</small>}
            </dd>
          </div>
          <div className="dialog-list-row" data-overflow-hint="">
            <dt>思考强度</dt>
            <dd>
              <Gauge size={18} />
              <span className="dialog-row-title" data-hint-text="">{level && level !== 'default' ? thinkingLabels[level] : builtin ? '跟随模型' : '跟随引擎'}</span>
              {builtin && actor.roleDefaults?.maxThinking && <small className="dialog-row-meta">上限 {thinkingLabels[actor.roleDefaults.maxThinking]}</small>}
            </dd>
          </div>
        </dl>
        <div className="thread-picker-agent-actions dialog-list-row" data-overflow-hint="">
          <span className="dialog-row-title" role="status" data-hint-text="">{adjusted ? '调整仅对本次对话生效' : '本次对话沿用 Bot 配置'}</span>
          <div className="dialog-row-actions">
            <button type="button" className="is-emphasized" disabled={saving} onClick={() => setAdjustingAgent(true)}>
              <SlidersHorizontal size={14} />{adjusted ? '重新调整' : '仅为本次对话调整'}
            </button>
            {adjusted && <button type="button" disabled={saving} onClick={() => setDraft({ actor: actorId, model: '' })}>
              <RotateCcw size={14} />恢复 Bot 配置
            </button>}
          </div>
        </div>
      </section>
    </ModelPickerDialog>;
  }

  return <ModelPickerDialog title="选择执行者和模型" navigation={navigation?.(saving)} navScrollTop={navScrollTopRef}
    heading="默认引擎设置" feedback={(error || missingDefault) && <span role="alert">{error || '原默认引擎不可用，请重新选择。'}</span>}
    onManage={context.onManage}
    saving={saving} confirmDisabled={disabled || !actor || missingDefault} onClose={close} onConfirm={confirmExecutor}>
    <p className="thread-picker-default-intro">新对话未指定执行者时使用此引擎。</p>
    <ChoiceGroup className="thread-picker-default-list" role="radiogroup" aria-label="默认执行引擎">
      <button
        type="button"
        role="radio"
        aria-checked={selectedDefaultEngine === ''}
        disabled={saving}
        className="thread-picker-default-option dialog-list-row" data-overflow-hint=""
        onClick={() => setSelectedDefaultEngine('')}
      >
        <Sparkles size={20} />
        <span className="thread-picker-default-copy">
          <strong className="dialog-row-title" data-hint-text="">自动选择</strong>
          <small className="dialog-row-meta" data-hint-text="">优先使用已启用的本地 CLI，否则使用 Weave 内置引擎</small>
        </span>
        {selectedDefaultEngine === '' && <Check size={15} className="thread-picker-default-check" />}
      </button>
      {engineChoices.map(item => (
        <button
          type="button"
          key={item.value}
          role="radio"
          aria-checked={selectedDefaultEngine === item.engineId}
          disabled={saving}
          className="thread-picker-default-option dialog-list-row" data-overflow-hint=""
          onClick={() => setSelectedDefaultEngine(item.engineId)}
        >
          <TeamEngineIcon engineId={item.engineId} size={20} />
          <span className="thread-picker-default-copy">
            <strong className="dialog-row-title" data-hint-text="">{item.engineId === 'pi-studio' ? `${item.label}（内置）` : item.label}</strong>
            <small className="dialog-row-meta" data-hint-text="">{engineModelSubtitle(item.engineId)}</small>
          </span>
          {selectedDefaultEngine === item.engineId && <Check size={15} className="thread-picker-default-check" />}
        </button>
      ))}
    </ChoiceGroup>
  </ModelPickerDialog>;
}
