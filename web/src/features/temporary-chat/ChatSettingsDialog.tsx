import { useEffect, useState, useSyncExternalStore } from 'react';
import { Bot } from 'lucide-react';
import { errorText } from '../../shared/lib/error-text';
import { PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import type { MenuAction } from '../../shared/ui/ActionMenu';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import type { ChatResourcePreview, ChatSettings } from '../../types/chat-types';
import { thinkingLabels } from '../../types/model-types';
import { ChatResourceSummary } from './ChatResourceSummary';
import { useChatSpace } from './chat-space-context';
import { chatResourceRequest, peekTemporary, saveChatSettings, subscribeTemporary, type TemporaryState } from './temporary-chat-store';

type Flag = Exclude<keyof ChatSettings, 'modelMode'>;

export function ChatSettingsDialog({ id, chat, onClose }: { id: string; chat: TemporaryState; onClose: () => void }) {
  const { bot, library } = useChatSpace();
  const { group, recipientIds, botId } = chat;
  const current = group ? { ...chat.settings, roomReadOnly: chat.settings.roomReadOnly !== false } : chat.settings;
  const [draft, setDraft] = useState(current);
  const [preview, setPreview] = useState<ChatResourcePreview>();
  const [previewError, setPreviewError] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = (Object.keys(draft) as (keyof ChatSettings)[]).some(key => !!draft[key] !== !!current[key]);
  const retry = () => setRevision(value => value + 1);
  useEffect(() => window.piApi.onExtensionsChanged(retry), []);
  useEffect(() => {
    let active = true;
    setPreview(undefined);
    setPreviewError('');
    void window.piApi.temporaryComposerResources(chatResourceRequest(id, chat, draft))
      .then(data => { if (active) setPreview(data); })
      .catch(cause => { if (active) setPreviewError(errorText(cause)); });
    return () => { active = false; };
  }, [id, botId, chat.noTools, chat.mountedPlugins, group, recipientIds, draft, library.bots, revision]);

  function option(key: Flag, title: string, description?: string, disabled = false) {
    const direct = key === 'alwaysAsk' || key === 'roomReadOnly' || key === 'memoryDisabled';
    const checked = direct ? !!draft[key] : !draft[key];
    return <PreferenceRow title={title} description={description} control={
      <button type="button" role="switch" className={`switch${checked ? ' is-on' : ''}`} disabled={disabled}
        aria-label={title} aria-checked={checked} onClick={() => {
          setDraft(value => ({ ...value, [key]: !value[key] }));
          setError('');
        }}><span /></button>
    } />;
  }

  return <SettingsDialog title={group ? '房间设置' : '当前聊天设置'} action="保存" dirty={dirty}
    hint={group ? '成员可以互相 @ 求助。只共享房间消息，不读取私聊记忆。'
      : '仅作用于这段聊天，可用范围由聊天空间和 Bot 的配置共同决定。'}
    unavailable={!dirty || chat.busy} busy={saving} loading={false} onClose={onClose} error={error}
    onSubmit={async dismiss => {
      setSaving(true);
      try {
        await saveChatSettings(id, draft);
        await dismiss(onClose);
      } catch (cause) {
        setError(errorText(cause));
        setSaving(false);
      }
    }}>
    <div>
      {group && option('roomReadOnly', '允许成员申请只读工具', '单独点名或处理协作任务时可申请，每次调用都需要你确认。')}
      {(!group || draft.roomReadOnly) && <>
        {option('toolsDisabled', '工具', chat.noTools ? '本次已禁用工具，后续消息使用此设置。' : preview?.toolProfile)}
        {option('mcpDisabled', 'MCP', draft.toolsDisabled ? '开启工具后可用' : undefined, draft.toolsDisabled)}
        {option('skillsDisabled', '技能', draft.toolsDisabled || chat.noTools ? '关闭工具后仍可使用文本技能。' : undefined)}
        {!group && option('alwaysAsk', '每次调用前确认', preview?.permission, draft.toolsDisabled)}
      </>}
      {bot && !group && option('memoryDisabled', '隐身模式', !draft.memoryDisabled && (bot.memoryEnabled === false || preview?.memoryEnabled === false)
        ? 'Bot 记忆未开启或已暂停，聊天记录仍会保存。' : '开启后不读取或写入 Bot 记忆，聊天记录仍会保存。')}
    </div>
    {preview ? <ChatResourceSummary label="本次可用" preview={preview} /> : previewError
      ? <div role="alert">{previewError} <button type="button" className="dialog-text-action" onClick={retry}>重试</button></div>
      : <LoadingState variant="row">正在读取可用能力…</LoadingState>}
  </SettingsDialog>;
}

export function useBotDefaultAction(contactId?: string) {
  const { history: { activeId: id }, bot, library } = useChatSpace();
  const confirm = useActionConfirmation();
  const toast = useToast();
  const chat = useSyncExternalStore(listener => subscribeTemporary(id, listener),
    () => contactId && contactId === bot?.id ? peekTemporary(id) : undefined);
  const actions: MenuAction[] = [];
  if (chat && bot && chat.botId === bot.id && !bot.unavailable && !chat.group && !chat.botMissing &&
      !chat.archived && chat.historyStatus === 'ready') {
    const { settings, selection } = chat;
    const locked = !!(chat.busy || chat.savingSettings || chat.compacting);
    const changeModel = settings.modelMode === 'fixed' && selection.modelRef && !selection.modelRef.startsWith('cli:') && !selection.unavailable
      && (selection.modelRef !== bot.model || selection.thinkingLevel !== (bot.thinkingLevel || 'default'));
    const disableMemory = settings.memoryDisabled && bot.memoryEnabled !== false;
    if (changeModel || disableMemory) {
      actions.push({ label: '设为 Bot 默认', icon: Bot, disabled: locked, run: async () => {
        const changes = [
          changeModel && `跟随此 Bot 的私聊和房间将使用 ${selection.label || selection.modelRef}（${thinkingLabels[selection.thinkingLevel]}）。`,
          disableMemory && '关闭此 Bot 所有私聊的记忆，保留已保存的内容。',
        ].filter(Boolean).join('');
        if (!await confirm.confirm({
          title: '设为「' + bot.name + '」的默认设置？',
          description: changes + '工具与权限设置保持不变。',
          confirmLabel: '设为默认',
        })) return;
        try {
          await window.piApi.teamSaveBot({ id: bot.id, name: bot.name, revision: bot.revision, chat: {
            ...(changeModel && { model: selection.modelRef, thinkingLevel: selection.thinkingLevel }),
            ...(disableMemory && { memoryEnabled: false }),
          } });
          await library.refresh();
          toast.success('已更新 Bot 默认设置');
        } catch (cause) { toast.error(cause); }
      } });
    }
  }
  return { actions, dialog: confirm.dialog };
}
