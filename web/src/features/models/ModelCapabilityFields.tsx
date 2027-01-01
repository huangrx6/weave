import { Select } from '../../shared/ui/Select';
import type { ModelCapabilities } from '../../types/model-types';
import { capabilityOptions } from './model-capabilities.ts';

export function ModelCapabilityFields({ value, onChange }: {
  value: ModelCapabilities;
  onChange: (value: ModelCapabilities) => void;
}) {
  return <section className="studio-form-section" aria-label="模型能力">
    <h3>模型能力</h3>
    <div className="settings-form-grid model-capability-options">
      {capabilityOptions.map(([key, { label, modes }]) => (
        <label key={key} className={value[key] ? 'is-selected' : ''}>
          <input type="checkbox" checked={Boolean(value[key])} onChange={event => {
            const next = { ...value };
            if (event.target.checked) onChange({ ...next, [key]: modes?.[0].value ?? true });
            else {
              delete next[key];
              onChange(next);
            }
          }} />
          <span><strong>{label}</strong></span>
        </label>
      ))}
    </div>
    {capabilityOptions.map(([key, { label, modes }]) => modes && value[key] && (
      <div className="settings-field" key={key}>
        <span>{label}方式</span>
        <Select label={label + '方式'} value={String(value[key])} options={modes}
          onChange={mode => onChange({ ...value, [key]: mode })} />
      </div>
    ))}
  </section>;
}
