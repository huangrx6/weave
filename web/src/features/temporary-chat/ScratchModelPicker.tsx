import { useState } from 'react';
import { TriangleAlert, UsersRound } from 'lucide-react';
import { displayedThinkingLevel, type ModelSelection, type ThinkingLevel } from '../../types/model-types';
import { CatalogModelDialog } from '../models/CatalogModelDialog';
import { ModelPickerTrigger } from '../models/ModelPickerDialog';
import { managedCliEngines } from '../team/engine-selection';
import { TeamEngineIcon } from '../team/TeamEngineBadge';
import { ProviderIcon } from '../models/ProviderIcon';

type Props = {
  resolveChoice: (modelRef: string) => Promise<ModelSelection>;
  selection: ModelSelection;
  disabled: boolean;
  scope: 'room' | 'bot' | 'ordinary';
  follows: boolean;
  deferredNotice?: string;
  onChoose: (modelRef: string, level: ThinkingLevel) => Promise<void>;
};

export const roomCliSources = Object.fromEntries(
  managedCliEngines.map(id =>
    ['cli:' + id, (refresh: boolean) => window.piApi.roomCliModels(id, refresh)]),
);

export const memberDefault = {
  value: '', label: '跟随成员', description: '每位成员使用各自的模型和思考强度。选择具体模型可为整个房间统一设置。',
};

export function ScratchModelPicker({ resolveChoice, selection, disabled, scope, follows, deferredNotice, onChoose }: Props) {
  const [open, setOpen] = useState(false);
  const provider = selection.modelRef.split('/')[0];
  const follow = scope === 'room' ? memberDefault : scope === 'bot'
    ? { value: '', label: '跟随 Bot', description: '使用 Bot 的模型和思考强度。未单独设置时跟随聊天默认。' }
    : { value: '', label: '跟随聊天默认', description: '使用聊天空间的默认模型和思考强度，随默认设置更新。' };
  const useMembers = follows && scope === 'room';
  const hint = [!useMembers && (selection.providerName || provider), follows ? follow.label : scope === 'room' ? '房间统一模型' : '仅用于当前聊天', deferredNotice].filter(Boolean).join(' · ');
  return <>
    <ModelPickerTrigger showChevron className={selection.unavailable ? 'model-label needs-model' : 'model-label'}
      icon={selection.unavailable ? <TriangleAlert /> : useMembers ? <UsersRound size="var(--icon-md)" /> : provider.startsWith('cli:')
        ? <TeamEngineIcon engineId={provider.slice(4)} size={16} /> : <ProviderIcon provider={provider} name={selection.providerName} size="var(--icon-md)" />}
      label="当前会话模型" caption={selection.unavailable ? '切换模型' : useMembers ? follow.label : selection.label || '选择模型'}
      effort={useMembers ? undefined : displayedThinkingLevel(selection)}
      hint={selection.unavailable ? [selection.label, selection.unavailableReason || '当前模型不可用'].filter(Boolean).join(' · ') : hint}
      open={open} disabled={disabled} onOpen={() => setOpen(true)} />
    {open && <CatalogModelDialog extraSources={roomCliSources}
      alternatives={[follow]} selection={follows ? { modelRef: '', thinkingLevel: 'default' } : selection} disabled={disabled} onChoose={onChoose}
      resolveChoice={resolveChoice} onClose={() => setOpen(false)} />}
  </>;
}
