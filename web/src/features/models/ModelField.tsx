import { useContext, useState } from 'react';
import { Box, TriangleAlert } from 'lucide-react';
import type { ModelOption, RoleThinking, ThinkingLevel } from '../../types/model-types';
import { CatalogModelDialog } from './CatalogModelDialog';
import { ModelPickerTrigger } from './ModelPickerDialog';
import { ModelPickerContext } from './model-picker-context';
import { ProviderIcon } from './ProviderIcon';

export type ModelFieldOptions = {
  label: string;
  cwd?: string;
  extraSources?: Record<string, (refresh: boolean) => Promise<ModelOption[]>>;
  alternatives?: { value: string; label: string; description: string }[];
  // Media and transcription use a provider's own IDs, never the chat directory.
  source?: { name: string; models: { id: string; name: string; description?: string }[]; custom?: boolean };
  thinking?: ThinkingLevel;
  /** The app default edits the preference that other pickers inherit. */
  editsDefaultThinking?: boolean;
  roleDefaults?: RoleThinking;
};

type Props = ModelFieldOptions & {
  value: string;
  caption?: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (ref: string, thinking?: ThinkingLevel) => void | Promise<void>;
};

/** Fields share the conversation picker. The owner decides whether confirmation edits a draft or saves it. */
export function ModelField({ value, caption, placeholder, disabled, onChange, ...field }: Props) {
  const { models } = useContext(ModelPickerContext);
  const [open, setOpen] = useState(false);
  const option = field.alternatives?.find(item => item.value === value);
  const model = !field.source && models.find(item => item.id === value);
  const name = field.source?.models.find(item => item.id === value)?.name || (model && model.name);
  const unavailable = !!value && !option && !name && !caption && !field.source?.custom && (!!field.source || !!models.length);
  const text = option?.label || caption || name || (unavailable ? value + '（不可用）' : value) || placeholder || '选择模型';
  return <>
    <ModelPickerTrigger field label={field.label} caption={text}
      icon={unavailable ? <TriangleAlert aria-hidden size={16} /> : model
        ? <ProviderIcon provider={model.provider} name={model.providerName} size={16} />
        : <Box size={16} aria-hidden />}
      effort={field.thinking} hint={value && !option && value !== text ? value : undefined}
      open={open} disabled={disabled} onOpen={() => setOpen(true)} />
    {open && <CatalogModelDialog field={field} disabled={disabled}
      selection={{ modelRef: value, thinkingLevel: field.thinking ?? 'default' }}
      onChoose={(ref, level, adjusted) => {
        if (ref !== value || adjusted) return onChange(ref, adjusted ? level : undefined);
      }}
      onClose={() => setOpen(false)} />}
  </>;
}
