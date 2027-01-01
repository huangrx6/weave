import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import type { Preferences } from '../../shared/lib/preferences';
import type { ModelOption } from '../../types/model-types';

export type AppearanceSettingsProps = {
  preferences: Preferences;
  onChange: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
  backgroundBusy: boolean;
  onChooseBackground: () => void;
  onRemoveBackground: () => void;
  onBackgroundUnavailable: (url: string) => void;
  menuBar: { available: boolean; enabled: boolean };
  menuBarBusy: boolean;
  onMenuBarChange: (enabled: boolean) => void;
  models?: ModelOption[];
};

export function SettingRow({ label, description, field, children }: { label: string; description?: string; field?: boolean; children: ReactNode }) {
  return <PreferenceRow title={label} description={description} control={children}
    className="general-setting-row" copyClassName="general-setting-label"
    descriptionClassName="general-setting-description" controlClassName={field ? 'general-setting-control preference-field-control' : 'general-setting-control'} />;
}

export function AppearanceStyleGrid<T extends string>({
  name, label, description, action, presets, value, onChange, sample,
}: {
  name: string;
  label: string;
  description?: string;
  action?: ReactNode;
  presets: readonly { id: T; label: string; description: string }[];
  value: T;
  onChange: (style: T) => void;
  sample: (style: T, selected: boolean) => ReactNode;
}) {
  return <div className="general-thinking-style-block">
    <div className="general-thinking-subhead">
      <div>
        <span>{label}</span>
        {description && <small id={name + '-hint'}>{description}</small>}
      </div>
      {action}
    </div>
    <div className="general-thinking-style-grid" role="radiogroup" aria-label={label}
      aria-describedby={description ? name + '-hint' : undefined}>
      {presets.map(preset => {
        const selected = value === preset.id;
        return <label key={preset.id} className={`general-thinking-style-card${selected ? ' is-selected' : ''}`}
          title={preset.description}>
          <input type="radio" name={name} value={preset.id} checked={selected} onChange={() => onChange(preset.id)} />
          {sample(preset.id, selected)}
          <span className="general-thinking-style-name">{preset.label}</span>
          {selected && <Check className="general-thinking-style-check" size={12} aria-hidden="true" />}
        </label>;
      })}
    </div>
  </div>;
}

export function SegmentedOptions<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <SegmentedControl
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      className={className}
    />
  );
}
