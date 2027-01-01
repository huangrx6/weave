import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { ModelOption, ModelSelection, ThinkingLevel } from '../../types/model-types';
import { ThinkingIntensitySlider } from './ThinkingIntensitySlider';

export function ModelOptionList({ options, selectedId, defaultId, appliedId, onSelectModel, saving = false }: {
  options: ModelOption[];
  selectedId?: string;
  defaultId?: string;
  appliedId?: string;
  onSelectModel: (id: string) => void;
  saving?: boolean;
}) {
  return options.map(item => {
    const selected = item.id === selectedId;
    const isDefault = item.id === defaultId;
    const applied = !selected && item.id === appliedId;
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={selected}
        aria-description={[item.providerName || item.provider, applied && '当前使用', isDefault && '默认模型'].filter(Boolean).join('，')}
        disabled={saving}
        key={item.id}
        title={`${item.name} · ${item.id}`}
        className={`model-option dialog-list-row${selected ? ' is-selected' : ''}`}
        onClick={() => onSelectModel(item.id)}
      >
        <span className="dialog-row-title">
          {item.thinkingModelIds ? item.name.replace(/\s*\((?:low|medium|high|xhigh|max)\)$/i, '') : item.name}
        </span>
        {applied && <small className="model-option-current" aria-hidden="true">当前</small>}
        {isDefault && !selected && <small className="model-option-default" aria-hidden="true">默认</small>}
        {selected && <Check aria-hidden="true" />}
      </button>
    );
  });
}

export function ModelTuning({ selection, loading, resolving, saving = false, onSelectThinking,
  implicitDefault, hint = '当前模型没有可调档位', overview, children }: {
  selection: ModelSelection;
  loading?: boolean;
  resolving?: boolean;
  saving?: boolean;
  onSelectThinking: (level: ThinkingLevel) => void;
  implicitDefault?: boolean;
  hint?: string;
  overview: ReactNode;
  children?: ReactNode;
}) {
  const supportsThinking = selection.thinkingLevels.length > 1;
  return (
    <div className="model-picker-right" aria-busy={resolving} {...(resolving && { inert: '' })}>
      {overview}
      {supportsThinking ? (
        <ThinkingIntensitySlider
          title="思考强度"
          modelRef={selection.modelRef}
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
