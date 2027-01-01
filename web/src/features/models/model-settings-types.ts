import type { ModelCapabilities, ConcreteThinkingLevel, DiscoveredModel, ModelOption, ModelSelection, ThinkingLevel, ThinkingSource } from '../../types/model-types';
import { emptyProviderQuota } from '../../types/provider-quota.ts';
import type { ProviderEditorDraft } from './ProviderEditorFields';
import { modelPricingDraft } from './model-pricing-draft.ts';
import { concreteThinkingLevels } from '../../types/model-types.ts';
import type { EffectiveModelPricing, ModelPricingConfig } from '../../types/usage-types';


export function emptyProviderDraft(): ProviderEditorDraft {
  return {
    providerId: '', name: '', baseUrl: '', api: 'openai-completions', apiKey: '', icon: '', modelsUrl: '',
    quota: emptyProviderQuota(),
    billingMode: 'auto', pricingMultiplier: '1', pricingCurrency: '', allowInferredPricing: true,
  };
}

export type ModelOrigin = 'builtin' | 'configured' | 'override';
export type ModelProvider = {
  id: string;
  name: string;
  baseUrl?: string;
  api?: string;
  mode: string;
  authConfigured?: boolean;
  quotaEnabled?: boolean;
  envName?: string;
  envAvailable?: boolean;
  icon?: string;
  models: number;
  modelsUrl?: string;
  billingMode?: 'auto' | 'plan' | 'free';
  pricingMultiplier?: number;
  pricingCurrency?: 'USD' | 'CNY' | '';
  allowInferredPricing?: boolean;
  enabled: boolean;
  builtin: boolean;
};
export type ProviderModelInfo = { capabilities: ModelCapabilities; id: string; model: string; name: string; enabled: boolean; contextWindow?: number; maxTokens?: number; supportsImages?: boolean; reasoning?: boolean; thinkingSource?: ThinkingSource; thinkingLevels?: ConcreteThinkingLevel[]; pricing?: ModelPricingConfig | null; effectivePricing?: EffectiveModelPricing; origin: ModelOrigin; deletable?: boolean };
export type { DiscoveredModel };
export type ProviderDiscoveryState = { loading?: boolean; importing?: boolean; endpoint?: string; models?: DiscoveredModel[]; selected?: string[]; error?: string };
export type ProviderCatalogState = { loading: boolean; error?: string };
export type CustomModelConfig = {
  capabilities: ModelCapabilities;
  providerId: string;
  modelId: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages: boolean;
  reasoning: boolean;
  thinkingSource?: ThinkingSource;
  thinkingLevels?: ConcreteThinkingLevel[];
  origin?: Exclude<ModelOrigin, 'builtin'>;
};

export const DEFAULT_MODEL_THINKING_LEVELS = concreteThinkingLevels.filter(
  (level) => level !== 'xhigh' && level !== 'max',
);

export function emptyCustomModelConfig() {
  return {
    providerId: '',
    modelId: '',
    name: '',
    contextWindow: '',
    maxTokens: '',
    capabilities: {} as ModelCapabilities,
    supportsImages: false,
    reasoning: false,
    thinkingSource: 'auto' as ThinkingSource,
    thinkingLevels: [] as ConcreteThinkingLevel[],
    origin: 'configured' as ModelOrigin,
    pricing: modelPricingDraft(),
  };
}
export type ModelSettingsFocus =
  | { view: 'enabled' }
  | { view: 'pricing'; modelRef?: string }
  | { view: 'provider'; providerId: string; tab?: 'models' | 'connection' | 'quota' };

export type ModelSettingsActions = {
  onModelViewChange: (view: 'all' | 'provider') => void;
  onModelQueryChange: (query: string) => void;
  onSelectDefaultModel: (id: string) => Promise<void>;
  onApplyDefault: (id: string, level?: ThinkingLevel) => Promise<void>;
  onAddProvider: () => void;
  onEditProvider: (id: string) => void;
  onSaveProviderInline?: (draft: import('./ProviderEditorFields').ProviderEditorDraft) => Promise<void>;
  onSetEnabled: (ids: string[]) => void;
  onManageProvider: (id: string) => void;
  onReloadProvider: (id: string) => void;
  onDiscoverProvider: (id: string) => void;
  onOpenModelEditor: (providerId: string, modelId?: string) => void;
  onDeleteModel: (providerId: string, item: ProviderModelInfo) => void;
  onToggleProvider: (provider: ModelProvider, enabled: boolean) => void;
  onDeleteProvider: (provider: ModelProvider) => void;
  onDiscoverySelection: (providerId: string, selected: string[]) => void;
  onDismissDiscovery: (providerId: string) => void;
  onImportModels: (providerId: string, models: DiscoveredModel[]) => void;
  onFocusConsumed?: () => void;
};
export type ModelSettingsProps = {
  providers: ModelProvider[];
  models: ModelOption[];
  configuredModels: CustomModelConfig[];
  enabledModels: string[];
  defaultModelSelection: ModelSelection;
  defaultModelBusy: boolean;
  settingsBusy: boolean;
  recoveryPending?: boolean;
  providerModels: Record<string, ProviderModelInfo[]>;
  providerCatalogState: Record<string, ProviderCatalogState>;
  providerDiscovery: Record<string, ProviderDiscoveryState>;
  expandedProvider: string | null;
  initialFocus?: ModelSettingsFocus | null;
  modelView: 'all' | 'provider';
  modelQuery: string;
  actions: ModelSettingsActions;
};
