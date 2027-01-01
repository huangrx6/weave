import { useState } from 'react';
import { UsersRound } from 'lucide-react';
import { SettingsDialog } from '../../shared/settings/SettingsDialog';
import { Select } from '../../shared/ui/Select';
import { SubagentAvatar } from '../subagents/SubagentAvatar';
import { useBotSettings } from '../agents/bot-settings-context';
import { useChatSpace } from './chat-space-context';

const newGroup = 'group:create';

export function ChatExcerpt({ text, onClose }: { text: string; onClose: () => void }) {
  const { bot, history, library, botLabel, newGroupFromHere } = useChatSpace();
  const [target, setTarget] = useState(bot && !bot.unavailable ? bot.id : '');
  const [draft, setDraft] = useState(text);
  const { request } = useBotSettings();
  if (request?.origin === 'chat' && request.onCreated) return null;
  const dirty = draft !== text;
  const options = [{ value: '', label: '普通聊天' },
    { value: newGroup, label: '新建房间', icon: <UsersRound aria-hidden /> },
    ...library.bots.filter(item => !item.unavailable)
    .map(item => ({ value: item.id, label: botLabel(item), icon: <SubagentAvatar id={item.avatarId} name={item.name} still /> }))];
  return <SettingsDialog title="引用到新聊天" action={target === newGroup ? '选择房间成员' : '放入新聊天'} onClose={onClose}
    description="只带上这段文字。其他消息、附件和授权保留在原处，确认后仍需你发送。"
    busy={false} loading={false} error={null} dirty={dirty} confirmDiscard={{ title: '放弃修改的摘录？' }}
    unavailable={!draft.trim() || !options.some(item => item.value === target)}
    onSubmit={dismiss => {
      if (target === newGroup) return newGroupFromHere(draft);
      void dismiss(() => {
        onClose();
        history.startNew({ botId: target || undefined, draftText: draft });
      });
    }}>
    <div className="settings-field"><span>聊天对象</span>
      <Select label="聊天对象" options={options} value={target} onChange={setTarget} />
    </div>
    <label className="settings-field"><span>引用的内容</span>
      <textarea rows={9} aria-label="引用的内容" value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
  </SettingsDialog>;
}
