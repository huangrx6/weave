import { Archive, FilePenLine, Hash, MessageCircle, Pin } from 'lucide-react';
import { formatRelativeTime } from '../../shared/lib/relative-time';
import type { MenuAction } from '../../shared/ui/ActionMenu';
import type { TemporaryChatSummary } from '../../types/chat-types';
import { chatHistoryOptions, isChatPinned } from './chat-history-list';
import type { ChatSpaceHistory } from './chat-space-context';

export function chatHistoryActions(rows: TemporaryChatSummary[], drafts: MenuAction[],
  history: ChatSpaceHistory, busy: ReadonlySet<string>, draftIds: ReadonlySet<string>, open = history.open): MenuAction[] {
  const options = chatHistoryOptions(rows);
  return [
    ...drafts.map(item => ({ ...item, icon: FilePenLine })),
    ...options.map(({ id, label, description }, index) => {
      const chat = rows[index];
      const status = busy.has(id) ? '正在回复' : history.unread.has(id) ? '有新回复' : '';
      const time = description || formatRelativeTime(chat.updatedAt);
      return {
        id, label: label || '未命名聊天', checked: id === history.activeId,
        icon: chat.archived ? Archive : isChatPinned(chat) ? Pin : chat.group ? Hash : MessageCircle,
        description: [status, draftIds.has(id) && '草稿', time].filter(Boolean).join(' · '),
        run: () => { if (id !== history.activeId) open(id); },
      };
    }),
  ];
}
