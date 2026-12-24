import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { ModelOption, ModelSelection, ThinkingLevel } from '../../types/model-types';
import { ProviderQuotaGroupBadge, type QuotaProviderItem } from './ProviderQuotaView';
import { ThinkingIntensitySlider } from './ThinkingIntensitySlider';
import './styles/model-picker.css';

export function quotaForSelection(selection: ModelSelection, providers: QuotaProviderItem[]) {
  const provider = selection.modelRef.split('/')[0];
  return providers.find(item => item.id === provider)
    ?? (selection.quotaProvider?.id === provider ? selection.quotaProvider : undefined);
}

export function ModelOptionList({ options, selectedId, defaultId, onSelectModel, saving = false, providers = [], inlineSource = false }: {
  options: ModelOption[];
  selectedId?: string;
  defaultId?: string;
  onSelectModel: (id: string) => void;
  saving?: boolean;
  providers?: QuotaProviderItem[];
  inlineSource?: boolean;
}) {
  const quotaByProvider = new Set(providers.map(item => item.id));
  const groups = new Map<string, { name: string; models: ModelOption[] }>();
  for (const model of options) {
    const group = groups.get(model.provider) ?? { name: model.providerName || model.provider, models: [] };
    group.models.push(model);
    groups.set(model.provider, group);
  }

  return <>{[...groups].map(([provider, group]) => (
    <div className="model-group" role="group" aria-label={group.name} key={provider}>
      {!inlineSource && <div className="model-group-head">
        <span className="model-group-name" title={provider}>{group.name}</span>
        {group.models.some(item => item.origin === 'reference') && <small>参考目录</small>}
        {quotaByProvider.has(provider) && (
          <ProviderQuotaGroupBadge id={provider} name={group.name} />
        )}
      </div>}
      {group.models.map((item) => {
        const selected = item.id === selectedId;
        const isDefault = item.id === defaultId;
        return (
          <button
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            aria-description={inlineSource ? group.name + (isDefault ? '，默认模型' : '') : isDefault ? '默认模型' : undefined}
            aria-disabled={saving}
            disabled={saving}
            key={item.id}
            title={inlineSource ? `${item.name} · ${item.id}` : item.id}
            className={`model-option ${selected ? 'is-selected' : ''}`}
            onClick={() => onSelectModel(item.id)}
          >
            <span className="model-option-name">
              {item.thinkingModelIds ? item.name.replace(/\s*\((?:low|medium|high|xhigh|max)\)$/i, '') : item.name}
            </span>
            {isDefault && <small className="model-option-default" aria-hidden="true">默认</small>}
            {selected && <Check aria-hidden="true" />}
          </button>
        );
      })}
    </div>
  ))}</>;
}

export function ModelTuning({ selection, loading, saving = false, onSelectThinking,
  implicitDefault, hint = '当前模型没有可调档位', overview, children }: {
  selection: ModelSelection;
  loading?: boolean;
  saving?: boolean;
  onSelectThinking: (level: ThinkingLevel) => void;
  implicitDefault?: boolean;
  hint?: string;
  overview?: ReactNode;
  children?: ReactNode;
}) {
  const supportsThinking = selection.thinkingLevels.length > 1;
  return (
    <div className="model-picker-right">
      {overview}
      {supportsThinking ? (
        <ThinkingIntensitySlider
          title="思考强度"
          implicitDefault={implicitDefault}
          levels={selection.thinkingLevels}
          value={selection.thinkingLevel}
          effectiveLevel={selection.effectiveThinkingLevel}
          defaultLevel={selection.defaultThinkingLevel}
          disabled={loading || selection.unavailable || !selection.modelRef}
          saving={saving}
          onSelect={onSelectThinking}
        />
      ) : (
        <div className="model-thinking-unsupported">
          <span className="model-thinking-unsupported-title">思考强度</span>
          <span className="model-thinking-unsupported-note">{hint}</span>
        </div>
      )}

      {children}
    </div>
  );
}
