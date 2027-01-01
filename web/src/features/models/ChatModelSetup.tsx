import { useContext, useRef, useState } from 'react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import type { ModalDismiss } from '../../shared/ui/useModalDialog';
import { emptyProviderDraft, type DiscoveredModel } from './model-settings-types';
import { ModelPickerContext } from './model-picker-context';
import { ModelField } from './ModelField';
import { ProviderEditorFields } from './ProviderEditorFields';
import { isLocalProviderBaseUrl } from './provider-presets';

export function ChatModelSetup({ onClose, onConnected }: {
  onClose: () => void;
  onConnected: (modelRef: string) => Promise<void>;
}) {
  const { reloadCatalog, onManage } = useContext(ModelPickerContext);
  const leave = useActionConfirmation();
  const [draft, setDraft] = useState(emptyProviderDraft);
  const [models, setModels] = useState<DiscoveredModel[]>();
  const [selected, setSelected] = useState('');
  const [committed, setCommitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const choice = models?.find(item => item.id === selected);
  const valid = !!draft.providerId && !!draft.baseUrl && (isLocalProviderBaseUrl(draft.baseUrl) || !!draft.apiKey.trim());

  async function submit(dismiss: ModalDismiss) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    const { providerId, api, apiKey, baseUrl, modelsUrl } = draft;
    try {
      if (!models) {
        const result = await window.piApi.discoverProviderModels(providerId, { api, baseUrl, modelsUrl, apiKey });
        const candidates = result.models.filter(item => item.capabilities.chat);
        if (!candidates.length) throw Error('没有找到聊天模型。可换一个服务，或在高级设置中手动添加。');
        setModels(candidates);
        const suggested = candidates.find(item => /(?:^|[-_/. ])(?:chat|flash|mini)(?:[-_/. ]|$)/i.test(item.id));
        setSelected((suggested || candidates[0]).id);
        return;
      }
      if (!choice) return;
      if (!committed) {
        const result = await window.piApi.addProvider({
          ...draft, pricingMultiplier: Number(draft.pricingMultiplier), initialModel: choice,
        });
        setCommitted(true);
        setDraft(current => ({ ...current, apiKey: '' }));
        if (result.projection.status === 'error') throw Error(result.projection.message);
      } else {
        // Retrying a committed connection may refresh it, never save it twice.
        await window.piApi.refreshModels();
      }
      await reloadCatalog?.();
      await onConnected(providerId + '/' + choice.id);
      await dismiss(onClose);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const discard = { title: '放弃这次连接？', description: '尚未保存服务和 API Key，聊天草稿会保留。' };
  async function advanced(dismiss: ModalDismiss) {
    if (draft.apiKey && !await leave.confirm({ ...discard, kind: 'discard', confirmLabel: '放弃并打开设置' })) return;
    await dismiss(() => { onClose(); onManage?.(); });
  }
  return <><SettingsDialog size="md" title="连接聊天模型" busy={busy} loading={false} error={error}
    description={committed ? '已保存连接。刷新后即可返回原聊天。'
      : models ? '已从' + draft.name + '获取模型列表。保存后，这个模型也能用于其他聊天和项目。'
        : '选择已有账号的服务，或使用已启动的本地服务。检查连接时只获取模型列表。'}
    action={committed ? '重试刷新' : models ? '保存并返回聊天' : '检查连接'}
    busyAction={committed ? '正在刷新…' : models ? '正在保存…' : '正在获取模型…'}
    dirty={!committed && !!draft.apiKey} confirmSave={false}
    confirmDiscard={discard}
    unavailable={models ? !choice : !valid} fieldsDisabled={committed}
    scrollResetKey={!!models} onSubmit={submit} onClose={onClose}
    footerHint={dismiss => models && !committed
      ? <button type="button" className="dialog-text-action" disabled={busy}
        onClick={() => { setModels(undefined); setError(null); }}>上一步</button>
      : onManage && <button type="button" className="dialog-text-action" disabled={busy}
        onClick={() => void advanced(dismiss)}>高级设置</button>}>
    {models ? <div className="settings-field"><span>聊天模型</span>
      <ModelField label="聊天模型" value={selected} source={{ name: draft.name, models }} onChange={id => setSelected(id)} />
    </div> : <ProviderEditorFields quick="chat" draft={draft} setDraft={value => { setError(null); setDraft(value); }}
      editing={false} apiTypeOptions={[]} settingsBusy={busy} />}
  </SettingsDialog>{leave.dialog}</>;
}
