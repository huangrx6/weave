import { TeamEngineIcon } from '../team/TeamEngineBadge';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ArrowUpFromLine, Check, ChevronRight, Copy, ImageIcon, RefreshCw, Scan, Search, Waypoints } from 'lucide-react';
import { afterDisclosureResize, Disclosure } from '../../shared/ui/useDisclosure';
import { errorText } from '../../shared/lib/error-text';
import { modelChoice, thinkingLabels, type EngineModelCatalog, type ModelCatalog, type ModelOption, type ModelSelection, type RoleThinking, type ThinkingLevel } from '../../types/model-types';
import { catalogDirectory, enabledCatalogModels } from './catalog-options';
import { ModelOptionList, ModelTuning } from './ModelChoices';
import { ModelPickerDialog } from './ModelPickerDialog';
import type { ModelFieldOptions } from './ModelField';
import { ModelPickerContext } from './model-picker-context';
import { CatalogQuotaDetail, CatalogQuotaSummary } from './CatalogQuota';
import { modelIconKey, ProviderIcon } from './ProviderIcon';

type Choice = Pick<ModelSelection, 'modelRef' | 'thinkingLevel'>;
type Directory = Pick<ModelCatalog, 'models' | 'quotaProviders'> &
  Partial<Pick<ModelCatalog, 'defaultSelection' | 'current' | 'enabled'> & EngineModelCatalog>;

type Props = {
  selection: Choice;
  extraSources?: ModelFieldOptions['extraSources'];
  disabled?: boolean;
  onChoose: (modelRef: string, level: ThinkingLevel, adjusted: boolean) => void | Promise<void>;
  field?: ModelFieldOptions;
  alternatives?: ModelFieldOptions['alternatives'];
  focusThinking?: boolean;
  onClose: () => void;
  resolveChoice?: (modelRef: string) => Promise<Choice>;
  // A project can follow an executor without pinning its current model to the thread.
  executor?: {
    key?: string;
    cwd: string;
    label: string;
    preset?: string;
    presetReasoning?: ThinkingLevel;
    roleDefaults?: RoleThinking;
    onBackToAgent?: () => void;
    navigation?: (saving: boolean) => ReactNode;
    navScrollTop?: MutableRefObject<number>;
    loadModels?: (refresh?: boolean) => Promise<EngineModelCatalog>;
    remote?: boolean;
  };
};

/** One staged choice for conversations, defaults and form fields. */
export function CatalogModelDialog({ selection, disabled, onChoose, onClose, resolveChoice, executor, field, extraSources = field?.extraSources, alternatives: choices = field?.alternatives, focusThinking }: Props) {
  const { quotaProviders, onManage } = useContext(ModelPickerContext);
  const [catalog, setCatalog] = useState<Directory>();
  const [catalogError, setCatalogError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const catalogRequest = useRef(0);
  const [reload, setReload] = useState(0);
  const [extra, setExtra] = useState<Record<string, ModelOption[] | null>>({});
  useEffect(() => {
    if (!extraSources) return;
    let live = true;
    setExtra({});
    for (const [name, load] of Object.entries(extraSources)) {
      void Promise.resolve().then(() => load(reload > 0)).then(rows => {
        if (live) setExtra(prev => ({ ...prev, [name]: rows }));
      }).catch(() => {
        if (live) setExtra(prev => ({ ...prev, [name]: null }));
      });
    }
    return () => { live = false; };
  }, [extraSources, reload]);
  const extraModels = useMemo(() => Object.keys(extraSources ?? {}).flatMap(name => extra[name] ?? []), [extraSources, extra]);
  const pendingSources = Object.keys(extraSources ?? {}).filter(name => !(name in extra));
  const failedSources = Object.keys(extra).filter(name => extra[name] === null).map(id => id.slice(4));
  const [requestedProvider, setProvider] = useState('');
  const [folded, setFolded] = useState<ReadonlySet<string>>(() =>
    new Set(Object.keys(extraSources ?? {}).filter(provider => !selection.modelRef.startsWith(provider + '/'))));
  const [usage, setUsage] = useState<{ provider: string; index: number }>();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Choice>(selection);
  const [adjusted, setAdjusted] = useState(false);
  const [pendingId, setPendingId] = useState('');
  const request = useRef(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState(selection.thinkingLevel !== 'default');
  const executorKey = executor?.key ?? '';
  const prevExecutorKeyRef = useRef(executorKey);
  const cwd = executor?.cwd ?? field?.cwd;
  const loadModels = executor?.loadModels;
  const source = field?.source;
  const scopedModels = useMemo(() => source?.models.map(item => ({
    ...item, provider: source.name, providerName: source.name, model: item.id,
  })), [source]);

  useEffect(() => {
    if (prevExecutorKeyRef.current === executorKey) return;
    prevExecutorKeyRef.current = executorKey;
    request.current++;
    setProvider('');
    setFolded(new Set());
    setQuery('');
    setUsage(undefined);
    setDraft(selection);
    setAdjusted(false);
    setPendingId('');
    setError('');
    setManual(selection.thinkingLevel !== 'default');
  }, [executorKey, selection]);

  useEffect(() => {
    if (scopedModels) return;
    const token = ++catalogRequest.current;
    setCatalog(undefined);
    setCatalogError('');
    setRefreshing(false);
    setNotice('');
    const read = loadModels ? loadModels() : window.piApi.models(cwd);
    void read.then(result => { if (token === catalogRequest.current) setCatalog(result); })
      .catch(err => { if (token === catalogRequest.current) setCatalogError(loadModels ? '未能读取模型列表，可使用默认配置。' : errorText(err)); });
    return () => { catalogRequest.current++; };
  }, [cwd, loadModels, executorKey, scopedModels]);

  async function refresh() {
    const token = ++catalogRequest.current;
    setRefreshing(true);
    if (extraSources) setReload(value => value + 1);
    setNotice('');
    try {
      const next: Directory = loadModels ? await loadModels(true) : (await window.piApi.refreshModels(cwd, true)).models;
      if (token !== catalogRequest.current) return;
      setCatalog(next);
      setCatalogError('');
      setProvider(id => next.models.some(model => model.provider === id) ? id : '');
      setNotice(next.unavailable ? (next.models.length ? '引擎未返回列表，显示本地候选' : '暂时无法读取引擎模型')
        : next.referenceStale ? '参考目录暂未更新，使用已有数据'
        : next.models.length ? '' : '引擎尚未提供模型列表');
    } catch {
      if (token === catalogRequest.current) setNotice('刷新失败，请稍后重试');
    } finally {
      if (token === catalogRequest.current) setRefreshing(false);
    }
  }

  const models: ModelOption[] = useMemo(() => scopedModels ?? [
    ...enabledCatalogModels(catalog?.models ?? [], catalog?.enabled), ...extraModels,
  ], [scopedModels, catalog, extraModels]);
  const inherited = executor?.preset || catalog?.defaultModel || catalog?.defaultSelection?.modelRef || catalog?.current;
  const appliedId = selection.modelRef || (executor ? inherited : undefined);
  const current = draft.modelRef;
  const external = !!loadModels;
  const hasExecutor = !!executor;
  const alternatives = choices?.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const alternative = alternatives.find(item => item.value === current);
  const { sources, provider, matches, selected, selectedId, customId, following, canConfirm: hasModel, preview: candidate } = useMemo(() =>
    catalogDirectory(models, requestedProvider, query, current, appliedId, hasExecutor ? { inherited, external }
      : source?.custom ? { external: true, manualOnly: true } : undefined),
  [models, requestedProvider, query, current, appliedId, hasExecutor, inherited, external, source?.custom]);
  const canConfirm = hasModel || !!alternative;
  const preview = alternative ? undefined : candidate;
  const detailModel = selected ?? preview;
  const additional = detailModel && extraModels.includes(detailModel);
  const customSelected = !!customId && customId === current;
  const expanded = !folded.has(provider);
  const sourceName = sources.get(provider)?.name ?? models.find(item => item.provider === provider)?.providerName;
  // Only the active source needs to read its quota.
  const monitoredSources = source || loadModels || !catalog ? [] : catalog.quotaProviders ?? quotaProviders;
  const quota = monitoredSources.find(item => item.id === provider);
  const usageIndex = usage?.provider === quota?.id ? usage?.index : undefined;
  const closeUsage = () => setUsage(undefined);
  const selectUsage = (index: number) => setUsage({ provider, index });
  const searchModels = (value: string) => {
    closeUsage();
    if (folded.size) setFolded(new Set());
    setQuery(value);
  };
  function toggleSource(id: string) {
    const next = new Set(folded);
    if (next.delete(id)) {
      closeUsage();
      if (pendingId) {
        request.current++;
        setPendingId('');
      }
      setProvider(id);
    } else next.add(id);
    setFolded(next);
  }
  useLayoutEffect(() => {
    const list = listRef.current;
    const nav = list?.closest<HTMLElement>('.thread-picker-sources');
    if (alternative && nav) { nav.scrollTop = 0; return; }
    if (!nav || !list || (!expanded && !customSelected)) return;
    const row = list.querySelector<HTMLElement>('.model-option.is-selected') ?? list.querySelector<HTMLElement>('button');
    if (!row) { nav.scrollTop = 0; return; }
    // Keep the active row below its sticky source header without scrolling the dialog.
    const group = list.closest('.thread-source-group');
    const reveal = () => {
      const bounds = nav.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      const top = bounds.top + (group?.querySelector('.thread-source-toggle')?.clientHeight ?? 0);
      if (item.top < top) nav.scrollTop += item.top - top;
      else if (item.bottom > bounds.bottom) nav.scrollTop += item.bottom - bounds.bottom;
    };
    const observer = new ResizeObserver(reveal);
    const observe = () => {
      reveal();
      observer.observe(nav);
    };
    const cancel = group ? afterDisclosureResize(group, observe) : observe();
    return () => { cancel?.(); observer.disconnect(); };
  }, [expanded, selected, provider, query, models, customSelected, alternative]);
  const loading = !source && !catalog && !catalogError;
  const canSubmit = !disabled && !loading && !refreshing && !pendingId && canConfirm;
  // CLI flags are not proof of model capability. Only offer them after explicit opt-in.
  const engineLevels = catalog?.engineLevels;
  const allowManual = !!loadModels && !loading && canConfirm && selected?.thinkingLevels === undefined &&
    selected?.reasoning !== false && !!engineLevels?.length;
  // Resetting the global preference previews the runtime fallback, not the old preference.
  const tuningModel = field?.editsDefaultThinking && detailModel && !preview && (adjusted || draft.thinkingLevel !== 'default')
    ? { ...detailModel, defaultThinkingLevel: undefined } : detailModel;
  const choice = modelChoice(allowManual && manual && executor ? {
    id: selectedId || executor.label, model: selectedId || '', provider: executor.label,
    providerName: executor.label, name: selected?.name || executor.label, thinkingLevels: engineLevels,
  } : tuningModel, preview ? 'default' : draft.thinkingLevel, executor?.roleDefaults ?? field?.roleDefaults);

  function selectThinking(thinkingLevel: ThinkingLevel) {
    setAdjusted(true);
    // Antigravity lists effort variants as individual models. Follow only
    // advertised IDs, even if the active filter hid the sibling variant.
    const variant = thinkingLevel !== 'default' && selected?.thinkingModelIds?.[thinkingLevel];
    if (variant && variant !== selected?.id) {
      if (!matches.some(item => item.id === variant)) setQuery('');
      setDraft({ modelRef: variant, thinkingLevel });
    } else {
      setDraft({ ...draft, thinkingLevel });
    }
  }

  async function selectModel(id: string, source?: string) {
    closeUsage();
    const token = ++request.current;
    setError('');
    if (id !== draft.modelRef) setAdjusted(false);
    if (resolveChoice && id !== draft.modelRef && id !== selection.modelRef && !choices?.some(item => item.value === id)) {
      // Resolve the candidate's own preference. Only the latest click owns the preview.
      setPendingId(id);
      try {
        const next = await resolveChoice(id);
        if (token === request.current) {
          if (source) setProvider(source);
          setDraft(next);
        }
      } catch (err) {
        if (token === request.current) setError(errorText(err));
      } finally {
        if (token === request.current) setPendingId('');
      }
      return;
    }
    setPendingId('');
    if (source) setProvider(source);
    if (id === draft.modelRef) return;
    setManual(id === selection.modelRef && selection.thinkingLevel !== 'default');
    const preference = field?.editsDefaultThinking || field?.roleDefaults ? selection.thinkingLevel : 'default';
    setDraft(id === selection.modelRef ? selection
      : { modelRef: id, thinkingLevel: id ? preference : executor?.presetReasoning ?? 'default' });
  }

  const submit = async () => {
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      const resolved = selected && (!loadModels || selected.thinkingLevels !== undefined || selected.reasoning === false);
      const level = resolved || (allowManual && manual) ? choice.thinkingLevel : draft.thinkingLevel;
      await onChoose(draft.modelRef, level, adjusted);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  const navigation = executor?.navigation?.(saving);
  const hint = detailModel?.reasoning === false ? '此模型不支持推理'
    : !canConfirm ? '选择模型查看可用档位'
    : loadModels && !selected?.thinkingLevels ? (executor?.remote ? '跟随远程引擎'
      : selected?.reasoning && !allowManual ? '由引擎自动控制' : '跟随引擎设置')
    : !selected ? '选择模型查看可用档位' : undefined;
  const overview = <>
    <CatalogModelInfo model={detailModel} id={additional ? detailModel.model : detailModel?.id || selectedId} engine={source?.name || executor?.label}
      description={additional ? '仅支持文本。本机 CLI 会收到对话、当前启用的上下文和工具结果，可能保留历史。工具由 Weave 按当前权限执行。'
        : source?.models.find(item => item.id === detailModel?.id)?.description ?? (source && !detailModel ? '使用自定义模型 ID' : undefined)}
      remote={executor?.remote} preview={!!preview} isDefault={detailModel ? detailModel.id === inherited : following} />
    {detailModel && !additional && monitoredSources.length > 0 && <div className="catalog-quota-slot">
      {quota ? <CatalogQuotaSummary provider={quota} modelId={detailModel.id} onSelect={selectUsage} />
        : <div className="catalog-quota">
          <div className="quota-source"><span>{sourceName || provider}</span>额度</div>
          <span className="quota-unmonitored">此来源未启用额度监控</span>
        </div>}
    </div>}
  </>;
  const tuning = alternative ? (
    <div className="model-picker-right">
      <section className="thread-model-info catalog-model-info" aria-label="模型来源">
        <Waypoints size={18} aria-hidden /><strong>{alternative.label}</strong>
        <p>{alternative.description}</p>
      </section>
    </div>
  ) : !detailModel && !canConfirm ? (
    <div className="model-picker-right thread-no-model">
      <Search size={22} aria-hidden />
      <span>{customId ? '请在列表中选择要使用的模型 ID' : query.trim() ? '试试其他模型名称或来源' : '选择模型查看详情'}</span>
    </div>
  ) : field && field.thinking === undefined ? <div className="model-picker-right">{overview}</div> : <ModelTuning overview={overview}
    selection={choice} loading={!!preview} resolving={!!pendingId}
    implicitDefault={!!loadModels && !selected?.defaultThinkingLevel}
    saving={saving} hint={hint} onSelectThinking={selectThinking}>
    {allowManual && <div className="thread-picker-manual">
      {manual && <span>这些档位由引擎提供，模型可能只支持其中一部分。</span>}
      <button type="button" className="dialog-text-action" disabled={saving} onClick={() => {
        setManual(!manual);
        if (manual) setDraft({ ...draft, thinkingLevel: 'default' });
      }}>{manual ? '跟随 CLI 默认值' : '手动指定引擎档位'}</button>
    </div>}
  </ModelTuning>;
  // An undisclosed CLI default has no row. Engine settings also need a way to clear a saved override.
  const editingEngineDefault = !!loadModels && cwd === '';
  const showReset = executor && !loading && (editingEngineDefault || !models.some(model => model.id === inherited));
  const followLabel = executor?.preset ? '跟随 Bot' : '跟随引擎默认设置';
  function selectRow(id: string, source: string) {
    // Keep an existing explicit selection and its effort. Otherwise the default row resumes inheritance.
    const follow = executor && !editingEngineDefault && id === inherited && id !== selection.modelRef;
    void selectModel(follow ? '' : id, source);
  }

  const title = field?.label ?? (executor?.onBackToAgent ? `${executor.label} · 仅本次对话` : navigation ? '选择执行者和模型' : '切换模型');
  return <ModelPickerDialog title={title}
    onBack={executor?.onBackToAgent}
    directory={{
      focusThinking, loading, query, custom: source?.custom || !!loadModels, search: searchModels, closeUsage,
      usage: quota && usageIndex !== undefined ? {
        index: usageIndex,
        content: <CatalogQuotaDetail provider={quota} active={usageIndex}
          onSelect={selectUsage} onBack={closeUsage} onClose={navigation ? undefined : onClose} />,
      } : undefined,
    }}
    navigation={navigation} navScrollTop={executor?.navScrollTop} heading={navigation ? `${executor?.label} · 模型` : title}
    tools={(
      <div className="thread-picker-heading-actions">
        {showReset && <button type="button" className="thread-picker-default-reset dialog-text-action"
          aria-label={followLabel} title={inherited ? `${followLabel} · ${inherited}` : followLabel}
          aria-pressed={following} disabled={saving || refreshing}
          onClick={() => { searchModels(''); setProvider(''); void selectModel(''); }}>
          {editingEngineDefault ? '跟随 CLI' : '默认'}
        </button>}
        {!source && !executor?.remote && <button type="button" className="icon-button thread-picker-refresh" aria-label="刷新模型目录" title={loadModels ? '重新读取引擎和模型目录' : '刷新已配置的模型和能力信息'}
          onClick={refresh} aria-busy={refreshing || !!pendingSources.length} disabled={loading || refreshing || saving || !!pendingId || !!pendingSources.length}>
          {refreshing ? <LoadingIndicator size={16} /> : <RefreshCw size={16} aria-hidden="true" />}
        </button>}
      </div>
    )}
    tuning={tuning} saving={saving} onClose={onClose} onConfirm={submit} onManage={field || loadModels || cwd === '' ? undefined : onManage}
    confirmDisabled={!canSubmit}>
    {(error || notice) && <div className="thread-catalog-alert" role="alert">{error || notice}</div>}
    {alternatives.length > 0 && <div className="model-list catalog-alternatives">
      {alternatives.map(item => <button type="button" key={item.value} className="thread-picker-custom-option dialog-list-row"
        disabled={saving} aria-pressed={item === alternative} title={item.description}
        onClick={() => { setProvider(''); void selectModel(item.value); }}>
        <span className="dialog-row-title">{item.label}</span>
        {item === alternative && <Check size={15} aria-hidden />}
      </button>)}
    </div>}
    {pendingSources.length > 0 && <div className="model-list" role="status"><p>正在读取本地 CLI 模型…</p></div>}
    {failedSources.length > 0 && <div className="thread-catalog-alert" role="alert">{failedSources.join('、')} 读取失败，请刷新重试。</div>}
    {!sources.size && !pendingSources.length && (!alternatives.length || catalogError) && <div className="model-list">
      {catalogError ? <p role="alert">{catalogError}</p>
        : customId ? null : models.length ? <p role="status">未找到匹配的模型</p>
        : <p>{source?.custom ? '在搜索框输入模型 ID。' : executor?.remote ? '可在搜索框输入远程模型 ID。'
          : loadModels ? '引擎未返回模型列表，可在搜索框输入模型 ID。' : '请先在模型设置中启用模型。'}</p>}
    </div>}
    {[...sources].map(([id, { name, options }]) => (
      <div className="thread-source-group" key={id} role="group" aria-label={name}>
        <button type="button" className="thread-source-toggle" aria-label={name} aria-description={`${options.length} 个模型`}
          aria-expanded={!folded.has(id)} aria-pressed={pendingId ? options.some(model => model.id === pendingId) : provider === id} title={name}
          disabled={saving} onClick={() => toggleSource(id)}>
          {id.startsWith('cli:') ? <TeamEngineIcon engineId={id.slice(4)} size={15} />
            : <ProviderIcon provider={id} name={name} size={15} />}
          <span className="thread-source-name">{name}</span>
          {id === 'cli:antigravity-cli' && options.some(item => item.model.startsWith('gemini-')) && <small>Gemini</small>}
          {options.some(item => item.origin === 'reference') && <small>参考目录</small>}
          <small aria-hidden="true">{options.length}</small><ChevronRight size={14} aria-hidden />
        </button>
        <Disclosure open={!folded.has(id)}>{() => (
          <div ref={id === provider && !customSelected ? listRef : undefined}
            className="model-list" role="menu" aria-label={name}>
            <ModelOptionList options={options} selectedId={pendingId || (id === provider ? selectedId : undefined)}
              defaultId={field?.editsDefaultThinking ? undefined : inherited} appliedId={appliedId} saving={saving} onSelectModel={model => selectRow(model, id)} />
          </div>
        )}</Disclosure>
      </div>
    ))}
    {customId && <div className="model-list" ref={customSelected ? listRef : undefined}>
      <button type="button" className="thread-picker-custom-option dialog-list-row" disabled={saving}
        aria-pressed={customSelected} title={customId} onClick={() => selectModel(customId)}>
        <span className="dialog-row-title">使用模型 ID “{customId}”</span>
        {customSelected && <Check size={15} aria-hidden="true" />}
      </button>
    </div>}
  </ModelPickerDialog>;
}

const tokens = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });

function CopyModelId({ id, showId }: { id: string; showId: boolean }) {
  const [copy, setCopy] = useState<'done' | 'manual'>();
  useEffect(() => {
    if (copy !== 'done') return;
    const timer = window.setTimeout(() => setCopy(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const value = <code title={id}>{id}</code>;
  if (copy === 'manual') return value;
  return <>{showId && value}<button type="button" className="icon-button" aria-label={copy === 'done' ? '已复制模型 ID' : '复制模型 ID'}
    aria-description={id} title={copy === 'done' ? '已复制' : `${id} · 点击复制模型 ID`}
    onClick={async () => {
      try { await navigator.clipboard.writeText(id); setCopy('done'); }
      catch { setCopy('manual'); }
    }}>{copy === 'done' ? <Check size={14} aria-hidden /> : <Copy size={13} aria-hidden />}</button></>;
}

function CatalogModelInfo({ model, id, engine, remote, preview, isDefault, description }: {
  description?: string;
  model?: ModelOption; id?: string; engine?: string; remote?: boolean; preview: boolean; isDefault: boolean;
}) {
  const name = model?.name || id || '默认模型';
  const source = model?.providerName || model?.provider || engine || 'Weave';
  const icon = modelIconKey(model?.provider || source, model?.model || id || '', name);
  return <section className="thread-model-info catalog-model-info" aria-label={preview ? '模型预览' : '模型信息'}>
    <ProviderIcon provider={icon} name={model ? name : source} size={28} />
    <strong title={name} translate="no">{name}</strong>
    <div className="catalog-model-meta">
      <span title={source}>{source}</span>
      {id && <CopyModelId key={id} id={id} showId={id !== name} />}
      {preview ? <span className="thread-model-preview">预览</span> : isDefault && id && <span className="catalog-default">默认模型</span>}
    </div>
    {model && (!!model.contextWindow || !!model.maxTokens || model.supportsImages !== undefined) && <dl>
      <div title={model.contextWindow ? `${model.contextWindow.toLocaleString()} tokens` : '未提供'}>
        <dt><Scan aria-hidden />上下文窗口</dt>
        <dd aria-label={model.contextWindow ? `${model.contextWindow} tokens` : '未提供'}>{model.contextWindow ? tokens.format(model.contextWindow) : '—'}</dd>
      </div>
      <div title={model.maxTokens ? `${model.maxTokens.toLocaleString()} tokens` : '未提供'}>
        <dt><ArrowUpFromLine aria-hidden />最大输出</dt>
        <dd aria-label={model.maxTokens ? `${model.maxTokens} tokens` : '未提供'}>{model.maxTokens ? tokens.format(model.maxTokens) : '—'}</dd>
      </div>
      <div><dt><ImageIcon aria-hidden />图片输入</dt>
        <dd>{model.supportsImages === undefined ? '—' : model.supportsImages ? '支持' : '不支持'}</dd>
      </div>
    </dl>}
    {model?.referenceLevels ? <p>API 参考档位 {model.referenceLevels.map(level => thinkingLabels[level]).join(' / ')}，由引擎自动管理。</p>
      : model?.reasoning && model.thinkingLevels === undefined && <p>此模型支持推理，当前引擎未列出可选档位。</p>}
    {model?.origin === 'reference' && <p>来自参考目录，实际可用性取决于 CLI 版本和账号权限。</p>}
    {model?.origin === 'configured' && <p>来自本地配置，实际可用性取决于当前服务和账号权限。</p>}
    {description && <p>{description}</p>}
    {!model && !description && <p>{remote ? '模型和思考强度由远程主机管理。'
      : id ? '引擎未提供该模型的能力信息。' : '执行时由引擎选择模型。选中具体模型后，可查看它支持的思考档位。'}</p>}
  </section>;
}
