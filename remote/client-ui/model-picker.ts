export interface RemoteModelOption {
  ref: string;
  name: string;
  provider: string;
  reasoning: boolean;
  thinkingLevels: string[];
}

export type ModelChoice = { modelRef: string; thinkingLevel: string };
export type PickerMode = 'model' | 'thinking';
export type PickerProps = {
  mode: PickerMode;
  models: RemoteModelOption[];
  current: ModelChoice;
  onApply: (choice: ModelChoice) => Promise<void>;
  onClose: () => void;
};

// Snapshots don't expose the current model. Only label a choice after the host acknowledges it.
export const unknownChoice: ModelChoice = { modelRef: '', thinkingLevel: '' };
export const effortLabels: Record<string, string> = {
  auto: '默认', off: '关闭', minimal: '极简', low: '低', medium: '中', high: '高', xhigh: '极高',
};

export function effortOptions(model?: RemoteModelOption) {
  if (!model) return ['auto', 'off', 'low', 'medium', 'high'];
  if (!model.reasoning || !model.thinkingLevels.length) return [];
  return Object.keys(effortLabels).filter(key => key === 'auto' || model.thinkingLevels.includes(key));
}

export function modelDirectory(models: RemoteModelOption[], query: string, current: ModelChoice, draft: ModelChoice, mode: PickerMode) {
  const terms = query.toLowerCase().match(/\S+/g);
  const groups = new Map<string, RemoteModelOption[]>();
  const applied = models.find(m => m.ref === current.modelRef);
  let selected: RemoteModelOption | undefined;
  for (const model of models) {
    if (terms) {
      const label = [model.name, model.provider, model.ref].join(' ').toLowerCase();
      if (!terms.every(term => label.includes(term))) continue;
    }
    if (model.ref === draft.modelRef) selected = model;
    const source = model.provider || '其他';
    const group = groups.get(source);
    if (!group) groups.set(source, [model]);
    else if (model === applied) group.unshift(model);
    else group.push(model);
  }
  const pinned = applied?.provider || '其他';
  const directory = [...groups];
  if (applied) directory.sort(([a], [b]) => Number(b === pinned) - Number(a === pinned));

  // Only send concrete levels supported by both the model and the remote RPC.
  // Without a catalog, the existing standalone control still delegates validation to the host.
  const levels = selected || mode === 'thinking' ? effortOptions(selected) : [];
  const changedModel = mode === 'model' && !!selected && draft.modelRef !== current.modelRef;
  const changedThinking = levels.includes(draft.thinkingLevel) && draft.thinkingLevel !== current.thinkingLevel;
  return { directory, selected, levels, canApply: changedModel || changedThinking };
}

type Transport = {
  getPhase(): string;
  rpc<T>(method: string, params: Record<string, unknown>): Promise<T>;
};

export async function applyModelChoice(
  client: Transport | null, conversation: { id: string; cwd: string }, current: ModelChoice, draft: ModelChoice,
  isActive: () => boolean, onApplied: (choice: ModelChoice) => void,
) {
  const convId = conversation.id;
  let applied = current;
  async function write(method: string, patch: Partial<ModelChoice>) {
    if (!client || !isActive() || client.getPhase() !== 'online') throw new Error('请重新连接桌面端。');
    const response = await client.rpc<{ result?: Partial<ModelChoice> }>(method, {
      convId, ...patch, ...(patch.modelRef && { cwd: conversation.cwd }),
    });
    if (!isActive()) throw new Error('会话已切换。');
    const level = response.result?.thinkingLevel ?? patch.thinkingLevel ?? '';
    applied = {
      modelRef: response.result?.modelRef ?? patch.modelRef ?? applied.modelRef,
      thinkingLevel: level === 'default' ? 'auto' : level,
    };
    onApplied(applied);
  }
  const changingModel = !!draft.modelRef && draft.modelRef !== current.modelRef;
  if (changingModel) await write('conversation.setModel', { modelRef: draft.modelRef });
  if (draft.thinkingLevel && draft.thinkingLevel !== applied.thinkingLevel) {
    try {
      await write('conversation.setThinking', { thinkingLevel: draft.thinkingLevel });
    } catch (error) {
      if (!changingModel) throw error;
      throw new Error('模型已切换，思考强度未保存。' + (error instanceof Error ? error.message : '请重试。'));
    }
  }
}
