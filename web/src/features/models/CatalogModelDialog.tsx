import { LoadingState } from '../../shared/ui/LoadingState';
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ArrowUpFromLine, Check, ChevronRight, Copy, ImageIcon, RefreshCw, Scan, Search, SlidersHorizontal } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import { modelChoice, thinkingLabels, type EngineModelCatalog, type ModelCatalog, type ModelOption, type ModelSelection, type RoleThinking, type ThinkingLevel } from '../../types/model-types';
import { catalogOptions, catalogSource, matchesModel } from './catalog-options';
import { ModelOptionList, ModelTuning } from './ModelChoices';
import { ModelPickerDialog } from './ModelPickerDialog';
import { ModelPickerContext } from './model-picker-context';
import { ProviderIcon } from './ProviderIcon';
import { ProviderQuotaCompactSection } from './ProviderQuotaView';

type Choice = Pick<ModelSelection, 'modelRef' | 'thinkingLevel'>;
type Directory = Pick<ModelCatalog, 'models' | 'quotaProviders'> &
  Partial<Pick<ModelCatalog, 'defaultSelection' | 'current'> & EngineModelCatalog>;

type Props = {
  selection: Choice;
  disabled?: boolean;
  onChoose: (modelRef: string, level: ThinkingLevel) => void | Promise<void>;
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
    navigation?: (sources: ReactNode, saving: boolean) => ReactNode;
    navScrollTop?: MutableRefObject<number>;
    loadModels?: (refresh?: boolean) => Promise<EngineModelCatalog>;
    remote?: boolean;
  };
};

/** Weave's directory, source filters and staged tuning are shared by projects and scratch chats. */
export function CatalogModelDialog({ selection, disabled, onChoose, onClose, resolveChoice, executor }: Props) {
  const { quotaProviders, onManage } = useContext(ModelPickerContext);
  const [catalog, setCatalog] = useState<Directory>();
  const [catalogError, setCatalogError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const catalogRequest = useRef(0);
  const [requestedProvider, setProvider] = useState('');
  const [foldedSource, setFoldedSource] = useState('');
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Choice>(selection);
  const [pendingId, setPendingId] = useState('');
  const request = useRef(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState(selection.thinkingLevel !== 'default');
  const executorKey = executor?.key ?? '';
  const prevExecutorKeyRef = useRef(executorKey);
  const cwd = executor?.cwd;
  const loadModels = executor?.loadModels;

  useEffect(() => {
    if (prevExecutorKeyRef.current === executorKey) return;
    prevExecutorKeyRef.current = executorKey;
    request.current++;
    setProvider('');
    setFoldedSource('');
    setQuery('');
    setDraft(selection);
    setPendingId('');
    setError('');
    setManual(selection.thinkingLevel !== 'default');
  }, [executorKey, selection]);

  useEffect(() => {
    const token = ++catalogRequest.current;
    setCatalog(undefined);
    setCatalogError('');
    setRefreshing(false);
    setNotice('');
    const read = loadModels ? loadModels() : window.piApi.models(cwd);
    void read.then(result => { if (token === catalogRequest.current) setCatalog(result); })
      .catch(err => { if (token === catalogRequest.current) setCatalogError(loadModels ? '未能读取模型列表，可使用默认配置。' : errorText(err)); });
    return () => { catalogRequest.current++; };
  }, [cwd, loadModels, executorKey]);

  async function refresh() {
    const token = ++catalogRequest.current;
    setRefreshing(true);
    setNotice('');
    try {
      const next: Directory = loadModels ? await loadModels(true) : (await window.piApi.refreshModels(cwd, true)).models;
      if (token !== catalogRequest.current) return;
      if (next.unavailable && catalog?.models.some(model => model.origin === 'cli')) {
        setNotice('未能读取引擎，已保留上次列表');
        return;
      }
      setCatalog(next);
      setCatalogError('');
      setProvider(id => next.models.some(model => model.provider === id) ? id : '');
      setNotice(next.unavailable ? '引擎未返回列表，显示已有候选'
        : next.referenceStale ? '参考目录暂未更新，使用已有数据'
        : next.models.length ? `已刷新 · ${next.models.length} 个模型` : '引擎尚未提供模型列表');
    } catch {
      if (token === catalogRequest.current) setNotice('刷新失败，请稍后重试');
    } finally {
      if (token === catalogRequest.current) setRefreshing(false);
    }
  }

  const models = catalog?.models ?? [];
  const browseSources = !loadModels && !executor?.navigation;
  const search = browseSources ? query.trim().toLowerCase() : '';
  const sources = useMemo(() => {
    const groups = new Map<string, { name: string; count: number }>();
    for (const model of models) {
      if (!matchesModel(model, search)) continue;
      const group = groups.get(model.provider);
      if (group) group.count++;
      else groups.set(model.provider, { name: model.providerName || model.provider, count: 1 });
    }
    return groups;
  }, [models, search]);
  const current = pendingId || draft.modelRef;
  const inherited = executor?.preset || catalog?.defaultModel || catalog?.defaultSelection?.modelRef || catalog?.current;
  const preferred = catalogSource(models, requestedProvider, current, inherited);
  // Searching may reveal another group. Only a click changes the chosen source.
  const provider = sources.has(preferred) ? preferred : sources.keys().next().value ?? preferred;
  const expanded = provider !== foldedSource;
  const sourceName = sources.get(provider)?.name ?? models.find(item => item.provider === provider)?.providerName;
  // Only the active source needs to read its quota.
  const monitoredSources = loadModels || !catalog ? [] : catalog.quotaProviders ?? quotaProviders;
  const quota = monitoredSources.find(item => item.id === provider);
  const { matches, visible, selected, selectedId, customId, following, canConfirm } = useMemo(() =>
    catalogOptions(models, provider, query, current, executor && { inherited, external: !!loadModels }),
  [models, provider, query, current, executor, inherited, loadModels]);
  // The first match can supply a read-only preview. It is never a staged selection.
  const preview = browseSources && !canConfirm && !customId ? visible[0] : undefined;
  const detailModel = selected ?? preview;
  useLayoutEffect(() => {
    const list = listRef.current;
    const nav = list?.closest<HTMLElement>('.thread-picker-sources');
    if (!nav || !list) return;
    const row = list.querySelector<HTMLElement>('.model-option.is-selected') ?? list.querySelector<HTMLElement>('button');
    if (!row) { nav.scrollTop = 0; return; }
    // Keep the active row below its sticky source header without scrolling the dialog.
    const reveal = () => {
      const bounds = nav.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      const top = bounds.top + (list.previousElementSibling?.clientHeight ?? 0);
      if (item.top < top) nav.scrollTop += item.top - top;
      else if (item.bottom > bounds.bottom) nav.scrollTop += item.bottom - bounds.bottom;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [browseSources, expanded, selected, provider, query, models]);
  const loading = !catalog && !catalogError;
  const canSubmit = !disabled && !loading && !refreshing && !pendingId && canConfirm;
  // CLI flags are not proof of model capability. Only offer them after explicit opt-in.
  const engineLevels = catalog?.engineLevels;
  const allowManual = !!loadModels && !loading && canConfirm && selected?.thinkingLevels === undefined &&
    selected?.reasoning !== false && !!engineLevels?.length;
  const choice = modelChoice(allowManual && manual && executor ? {
    id: selectedId || executor.label, model: selectedId || '', provider: executor.label,
    providerName: executor.label, name: selected?.name || executor.label, thinkingLevels: engineLevels,
  } : detailModel, pendingId || preview ? 'default' : draft.thinkingLevel, executor?.roleDefaults);

  function selectThinking(thinkingLevel: ThinkingLevel) {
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

  async function selectModel(id: string) {
    const token = ++request.current;
    setError('');
    setPendingId('');
    if (id === draft.modelRef) return;
    setManual(id === selection.modelRef && selection.thinkingLevel !== 'default');
    if (id === selection.modelRef) {
      setDraft(selection);
    } else if (!resolveChoice) {
      setDraft({ modelRef: id, thinkingLevel: id ? 'default' : executor?.presetReasoning ?? 'default' });
    } else {
      // Resolve the candidate's own preference. Only the latest click owns the preview.
      setPendingId(id);
      try {
        const next = await resolveChoice(id);
        if (token === request.current) setDraft(next);
      } catch (err) {
        if (token === request.current) setError(errorText(err));
      } finally {
        if (token === request.current) setPendingId('');
      }
    }
  }

  const submit = async () => {
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      const resolved = selected && (!loadModels || selected.thinkingLevels !== undefined || selected.reasoning === false);
      const level = resolved || (allowManual && manual) ? choice.thinkingLevel : draft.thinkingLevel;
      await onChoose(draft.modelRef, level);
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };
  const hasExecutorNav = Boolean(executor?.navigation);
  const navigation = executor?.navigation?.(null, saving);
  const showHeaderSourceFilter = !executor?.remote && (hasExecutorNav || Boolean(loadModels)) && sources.size > 1;
  const headingText = hasExecutorNav
    ? `${executor?.label || 'Weave'} · 模型`
    : (!loadModels && sourceName)
      ? `${sourceName} · 模型`
      : executor?.label
        ? `${executor.label} · 模型`
        : '模型';
  const hint = loading ? '正在读取模型能力…' : detailModel?.reasoning === false ? '此模型不支持推理'
    : !canConfirm ? '选择模型查看可用档位'
    : loadModels && !selected?.thinkingLevels ? (executor?.remote ? '跟随远程引擎'
      : selected?.reasoning && !allowManual ? '由引擎自动控制' : '跟随引擎设置')
    : !selected ? '选择模型查看可用档位' : undefined;
  const family = selected?.thinkingModelIds && Object.values(selected.thinkingModelIds)[0];
  const info = !loading && (detailModel || (canConfirm && loadModels)) &&
    <EngineModelInfo key={detailModel?.id} model={detailModel} id={selectedId} remote={executor?.remote} preview={!!preview} directory={browseSources} />;
  const tuning = browseSources && !detailModel && !customId ? (
    <div className="model-picker-right thread-no-model">
      <Search size={22} aria-hidden />
      <span>{loading ? '正在读取模型…' : '选择模型查看规格和思考强度'}</span>
    </div>
  ) : <ModelTuning overview={browseSources && info} key={family || choice.modelRef} selection={choice} loading={loading || !!pendingId || !!preview}
    implicitDefault={!!loadModels && !selected?.defaultThinkingLevel}
    saving={saving} hint={hint} onSelectThinking={selectThinking}>
    {allowManual && <div className="thread-picker-manual">
      {manual && <span>这些档位由引擎提供，模型可能只支持其中一部分。</span>}
      <button type="button" className="settings-text-button" disabled={saving} onClick={() => {
        setManual(!manual);
        if (manual) setDraft({ ...draft, thinkingLevel: 'default' });
      }}>{manual ? '跟随 CLI 默认值' : '手动指定引擎档位'}</button>
    </div>}
    {!browseSources && info}
  </ModelTuning>;
  // An undisclosed CLI default has no row. Engine settings also need a way to clear a saved override.
  const editingEngineDefault = !!loadModels && cwd === '';
  const showReset = executor && !loading && (editingEngineDefault || !models.some(model => model.id === inherited));
  const followLabel = executor?.preset ? '跟随智能体' : '跟随引擎默认设置';
  function selectRow(id: string) {
    if (browseSources) setProvider(provider);
    // Keep an existing explicit selection and its effort. Otherwise the default row resumes inheritance.
    const follow = executor && !editingEngineDefault && id === inherited && id !== selection.modelRef;
    void selectModel(follow ? '' : id);
  }

  const list = <div ref={listRef} className="model-list" role="menu" aria-label="可用模型">
    {catalogError ? <p role="alert">{catalogError}</p> : loading ? <p><LoadingState>正在读取模型…</LoadingState></p>
      : !models.length && !customId ? <p>{executor?.remote ? '可在搜索框输入远程模型 ID。'
        : loadModels ? '引擎未返回模型列表，可在搜索框输入模型 ID。' : '请先在模型设置中启用模型。'}</p>
      : !visible.length && !customId ? <p>未找到匹配的模型</p>
      : <ModelOptionList options={visible} selectedId={selectedId} defaultId={inherited}
          inlineSource={browseSources} saving={saving} onSelectModel={selectRow} />}
    {customId && !loading && (
      <button
        type="button"
        className="thread-picker-custom-option"
        disabled={saving}
        aria-pressed={customId === current}
        title={customId}
        onClick={() => selectModel(customId)}
      >
        <span>使用模型 ID “{customId}”</span>
        {customId === current && <Check size={15} aria-hidden="true" />}
      </button>
    )}
  </div>;

  return <ModelPickerDialog title={executor?.onBackToAgent ? `${executor.label} · 仅本次对话` : hasExecutorNav ? '选择执行者和模型' : '切换模型'}
    onBack={executor?.onBackToAgent} browseSources={browseSources}
    navigation={navigation} navScrollTop={executor?.navScrollTop} heading={headingText}
    sourceQuotas={!!provider && monitoredSources.length > 0 && <div className="thread-picker-quotas" key={provider}>
      {quota ? <ProviderQuotaCompactSection id={quota.id} name={quota.name} standalone />
        : <div className="thread-picker-quota-empty" role="status">
        <strong>来源额度</strong>
        <span>{sourceName || provider} 未启用额度监控</span>
      </div>}
    </div>}
    search={<label className="thread-picker-search">
      <Search size={16} aria-hidden="true" />
      <input aria-label="搜索模型" placeholder="搜索模型名称或 ID…" name="model-search" autoComplete="off"
        spellCheck={false} value={query} disabled={saving} maxLength={200} onChange={e => { setFoldedSource(''); setQuery(e.target.value); }} />
    </label>}
    sourceFilter={(
      <div className="thread-picker-heading-actions">
        {showReset && <button type="button" className="thread-picker-default-reset"
          aria-label={followLabel} title={inherited ? `${followLabel} · ${inherited}` : followLabel}
          aria-pressed={following} disabled={saving || refreshing}
          onClick={() => { setQuery(''); setProvider(''); void selectModel(''); }}>
          {editingEngineDefault ? '跟随 CLI' : '默认'}
        </button>}
        {showHeaderSourceFilter && (
          <div className="thread-picker-source-select" data-active={provider ? 'true' : undefined}>
            <Select label="筛选模型来源" value={provider} disabled={saving}
              options={Array.from(sources, ([value, { name }]) => ({ value, label: name }))}
              onChange={setProvider} />
          </div>
        )}
        {!executor?.remote && <button type="button" className="thread-picker-refresh" aria-label="刷新模型目录" title={loadModels ? '重新读取引擎和模型目录' : '刷新已配置的模型和能力信息'}
          onClick={refresh} aria-busy={refreshing} disabled={loading || refreshing || saving || !!pendingId}>
          <RefreshCw size={16} aria-hidden="true" className={refreshing ? 'spin' : undefined} />
        </button>}
      </div>
    )}
    tuning={tuning} saving={saving} onClose={onClose} onConfirm={submit} onManage={loadModels || cwd === '' ? undefined : onManage}
    confirmDisabled={!canSubmit} feedback={error ? <span role="alert">{error}</span>
      : (refreshing || notice) && (
        <small role="status">{refreshing ? '正在刷新模型目录…' : notice}</small>
      )}>
    {browseSources && sources.size ? [...sources].map(([id, { name, count }]) => (
      <div className="thread-source-group" key={id}>
        <button type="button" className="thread-source-toggle" aria-label={name} aria-description={`${count} 个模型`}
          aria-expanded={provider === id && expanded} aria-pressed={provider === id} title={name}
          disabled={saving} onClick={() => {
            setFoldedSource(provider === id && expanded ? id : '');
            setProvider(id);
          }}>
          <ProviderIcon provider={id} name={name} size={22} />
          <span>{name}</span><small aria-hidden="true">{count}</small><ChevronRight size={14} aria-hidden />
        </button>
        {provider === id && expanded && list}
      </div>
    )) : list}
  </ModelPickerDialog>;
}

function EngineModelInfo({ model, id, remote, preview, directory }: {
  model?: ModelOption; id?: string; remote?: boolean; preview?: boolean; directory: boolean;
}) {
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return <section className="thread-model-info" aria-label={preview ? '模型预览' : '模型信息'}>
    <div className="thread-model-identity">
      {model && <ProviderIcon provider={model.provider} name={model.providerName} size={36} />}
      <div>
        <strong>{model?.name || id || '默认模型'}</strong>
        {model && !directory && <span>{model.providerName || model.provider}</span>}
        {directory && model && <div className="thread-model-id">
          <code ref={code} title={model.id}>{model.id}</code>
          <button type="button" className="icon-button" aria-label={copied ? '已复制模型 ID' : '复制模型 ID'}
            title={copied ? '已复制' : '复制模型 ID'} onClick={async () => {
              try { await navigator.clipboard.writeText(model.id); setCopied(true); }
              catch { if (code.current) window.getSelection()?.selectAllChildren(code.current); }
            }}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
        </div>}
      </div>
      {preview && <span className="thread-model-preview" title="选择模型后可调整设置">预览</span>}
    </div>
    {model && <>
      <dl>
        {!!model.contextWindow && <>
          <dt><Scan />上下文窗口</dt><dd>{model.contextWindow.toLocaleString()} <small>tokens</small></dd>
        </>}
        {!!model.maxTokens && <>
          <dt><ArrowUpFromLine />最大输出</dt><dd>{model.maxTokens.toLocaleString()} <small>tokens</small></dd>
        </>}
        {model.supportsImages !== undefined && <>
          <dt><ImageIcon />图片输入</dt><dd>{model.supportsImages ? '支持' : '不支持'}</dd>
        </>}
        {model.referenceLevels && <>
          <dt><SlidersHorizontal />API 参考档位</dt><dd>{model.referenceLevels.map(level => thinkingLabels[level]).join(' / ')}</dd>
        </>}
      </dl>
      {!directory && <div className="thread-model-id"><span>模型 ID</span><code title={model.id}>{model.id}</code></div>}
    </>}
    {model?.referenceLevels ? <p>当前引擎自动管理思考强度，上述档位仅供参考。</p>
      : model?.reasoning && model.thinkingLevels === undefined && <p>此模型支持推理，当前引擎未列出可选档位。</p>}
    {model?.origin === 'reference' && <p>来自参考目录，实际可用性取决于 CLI 版本和账号权限。</p>}
    {!model && <p>{remote ? '模型和思考强度由远程主机管理。'
      : id ? '引擎未提供该模型的能力信息。' : '执行时由引擎选择模型。选中具体模型后，可查看它支持的思考档位。'}</p>}
  </section>;
}
