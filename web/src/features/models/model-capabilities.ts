import definitions from '../../../../assets/settings/model-capabilities.json' with { type: 'json' };
import type { ModelCapabilities, ModelCapability } from '../../types/model-types.ts';

type Mode = { value: string; label: string; description: string };
export const capabilityOptions = Object.entries(definitions) as [ModelCapability, { label: string; modes?: Mode[] }][];

export function capabilityLabel(capabilities: ModelCapabilities = {}) {
  return capabilityOptions.flatMap(([key, { label, modes }]) => {
    const value = capabilities[key];
    return value ? [modes?.find(option => option.value === value)?.label ?? label] : [];
  }).join(' · ') || '未指定能力';
}

export function matchesCapability(capabilities: ModelCapabilities | undefined, query: string) {
  return !!capabilities && (capabilityLabel(capabilities).includes(query)
    || capabilityOptions.some(([key, item]) => capabilities[key] && item.label.includes(query)));
}
