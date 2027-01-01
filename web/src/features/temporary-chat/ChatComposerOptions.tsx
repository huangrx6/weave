import { useRef, useState } from 'react';
import { EyeOff, Gauge, MoreHorizontal, SlidersHorizontal, Wrench } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { ContextUsageChip } from '../conversation/composer/ContextUsageChip';
import { contextUsage } from '../conversation/composer/context-usage';
import { useToast } from '../../shared/ui/Toast';
import { hasConfirmedQuestion } from './chat-draft-storage';
import { compactChat, saveChatSettings, updateTemporary, type TemporaryState } from './temporary-chat-store';

export function useChatCompression(id: string, chat: TemporaryState) {
  const toast = useToast();
  const reason = !window.piApi.temporaryCompact ? '请重启 Weave 后再使用压缩'
    : chat.compacting ? '正在压缩上下文'
    : chat.busy || chat.savingSettings ? '请等待当前操作完成'
    : !hasConfirmedQuestion(chat.messages) ? '发送消息后可用'
    : !chat.modelSettled || chat.selection.unavailable ? '请先选择可用模型' : '';
  function run() {
    if (reason) { toast.info(reason); return; }
    void compactChat(id).then(status => {
      if (status === 'completed') toast.success('上下文已压缩，原始聊天记录已保留');
      else if (status === 'failed') toast.error('压缩失败，请检查模型后重试');
      else if (status === 'skipped') toast.info('当前没有需要压缩的早期消息');
      else toast.info(status === 'cancelled' ? '已取消压缩' : '压缩结果尚未确认');
    }).catch(toast.error);
  }
  return { reason, run };
}

export function ChatComposerOptions({ id, chat, compression, onSettings }: {
  id: string; chat: TemporaryState; compression: ReturnType<typeof useChatCompression>; onSettings: () => void;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const toast = useToast();
  const { group, settings, noTools } = chat;
  const locked = !!(chat.compacting || chat.savingSettings || chat.historyStatus !== 'ready');
  const unavailable = locked || chat.busy || !window.piApi.temporarySetSettings;
  const toolsHint = noTools ? '' : settings.toolsDisabled ? '此聊天已关闭工具'
    : group && settings.roomReadOnly === false ? '房间已关闭只读工具'
    : group && (chat.recipientIds?.length ?? 0) > 1 ? '指定多人回复时不可用' : '';
  const tools: MenuAction = { label: '本次禁用工具', icon: Wrench, checked: !!noTools,
    description: toolsHint || undefined, disabled: locked || chat.queued || !!toolsHint,
    run: () => updateTemporary(id, { noTools: !noTools }) };
  const privateChat = chat.botId && !group;
  const hidden: MenuAction = { label: '隐身模式', icon: EyeOff, checked: !!settings.memoryDisabled, disabled: unavailable,
    description: '暂停 Bot 记忆，仍保存聊天记录',
    run: () => void saveChatSettings(id, { ...settings, memoryDisabled: !settings.memoryDisabled }).catch(toast.error) };
  return <>
    <button ref={opener} type="button" className="composer-attach-button" aria-label="输入选项" title="输入选项"
      aria-haspopup="menu" aria-expanded={menu}
      onClick={() => setMenu(!menu)}>
      <MoreHorizontal aria-hidden />
    </button>
    {menu && opener.current && <ActionMenu label="输入选项" anchor={opener.current} placement="above" onClose={() => setMenu(false)}
      items={[
        { label: group ? '房间设置' : '当前聊天设置', icon: SlidersHorizontal, disabled: unavailable,
          shortcut: ['/tools'], run: onSettings },
        { label: '上下文用量与压缩', icon: Gauge, run: () => setUsageOpen(true), shortcut: ['/compact'] },
        { ...tools, dividerBefore: true },
        ...(privateChat ? [hidden] : []),
      ]} />}
    {(usageOpen || chat.compacting) && <ContextUsageChip key={id} opener={opener} open={usageOpen} onOpenChange={setUsageOpen}
      usage={contextUsage(chat.messages, chat.selection.contextWindow || 0)} policy={null}
      hint="根据上次请求估算。压缩会调用模型总结早期消息，原始记录保留。"
      disabled={!!compression.reason} compacting={!!chat.compacting} onCompact={compression.run}
      disabledReason={compression.reason} />}
    {privateChat && hidden.checked && <button type="button" className="composer-attach-button chat-mode-active"
      aria-label="关闭隐身模式" title="隐身模式已开启，点击恢复 Bot 记忆" disabled={hidden.disabled}
      onClick={hidden.run}><EyeOff aria-hidden /></button>}
    {noTools && <button type="button" className="composer-attach-button chat-mode-active"
      aria-label="取消本次禁用工具" title="本次已禁用工具，点击取消" disabled={tools.disabled}
      onClick={tools.run}><Wrench aria-hidden /></button>}
  </>;
}
