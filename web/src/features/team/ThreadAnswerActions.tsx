import { createContext, useContext, useMemo, useRef, useState } from 'react';
import type { TeamThreadEvent } from '../../types/team';
import { ReplyMetrics, ReplyMetricsContext } from '../usage/ReplyMetrics';
import { describeReplyMetrics, threadReplyMetrics } from '../usage/reply-metrics';
import { BookOpen, Logs, MessageCircle, MoreHorizontal, Trash2 } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { MessageActions } from '../conversation/transcript/MessageActions';
import { stageChatExcerpt } from '../temporary-chat/chat-project-handoff';
import { ThreadMemoryNotes } from './ThreadMemory';

export const AnswerNavigation = createContext<{
  read: (event: TeamThreadEvent, trigger: HTMLElement) => void;
  board?: (event: TeamThreadEvent, action: 'place' | 'ask') => void;
  taskResults?: (events: TeamThreadEvent[], action: 'place' | 'compare') => void;
} | null>(null);

type Props = {
  event?: TeamThreadEvent;
  answer?: string;
  payload: TeamThreadEvent['payload'];
  engineId: string;
  durationInHistory: boolean;
  running?: boolean;
  onBranch?: () => void;
  onRequests: () => void;
  onDelete?: () => void;
};

// Capture the selection before focusing the action button collapses it. A
// selection in a different reply or the command trace is never transferred.
function replySelection(button: HTMLElement) {
  const selection = button.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return '';
  const body = button.closest('.t2-msg-agent')?.querySelector('.t2-msg-markdown');
  const range = selection.getRangeAt(0);
  return body?.contains(range.startContainer) && body.contains(range.endContainer)
    ? selection.toString().trim() : '';
}

export function ThreadAnswerActions({ event, answer, payload, engineId, durationInHistory, running, onBranch, onRequests, onDelete }: Props) {
  const navigation = useContext(AnswerNavigation);
  const [anchor, setAnchor] = useState<HTMLElement>();
  const selected = useRef('');
  const item = useContext(ReplyMetricsContext);
  const summary = useMemo(() => item && describeReplyMetrics(threadReplyMetrics(payload, engineId), payload.durationMs,
    durationInHistory, (payload.engineId || engineId) === 'codex' && !payload.codexUsage && !payload.turnMetrics),
    [item, payload, engineId, durationInHistory]);
  const indicator = summary ?? (event?.threadId && answer && (payload.engineId || engineId) !== 'pi-studio'
    ? { values: ['指标'], detail: '本轮未返回完整用量' } : undefined);
  // A request may have sent references even if it ended without a final answer.
  const notes = <ThreadMemoryNotes payload={payload} answered={!!answer} />;
  if (answer === undefined && (payload.engineId || engineId) === 'pi-studio'
    && !payload.stopped && !payload.interrupted && !payload.cancelled && !payload.error && !payload.turnMetrics) return notes;
  const menu: MenuAction[] = [];
  if (answer && event && navigation?.board) {
    menu.push({ label: '在画板追问', run: () => navigation.board?.(event, 'ask') });
  }
  if (answer?.trim() && event && navigation) menu.push({
    label: selected.current ? '将选中内容带到聊天空间' : '在聊天空间中继续',
    icon: MessageCircle, run: () => stageChatExcerpt(selected.current || answer),
  });
  menu.push({ label: '查看本轮网络与模型调用', icon: Logs, run: onRequests });
  if (answer && onDelete) menu.push({ label: '删除本轮问答', icon: Trash2, destructive: true, dividerBefore: true, run: onDelete });
  return <>
    {notes}
    <MessageActions text={answer ?? ''} label="复制回答">
      {answer && event && navigation && <button type="button" className="message-action" aria-label="专注阅读" title="专注阅读"
        onClick={e => navigation.read(event, e.currentTarget)}><BookOpen aria-hidden /></button>}
      {answer && onBranch && <button type="button" className="message-action" aria-label="从这里继续" title="从这里继续" onClick={onBranch}>
        <BranchIcon aria-hidden="true" />
      </button>}
      {menu.length > 1 ? <button type="button" className="message-action" aria-label="更多回答操作" title="更多回答操作"
        aria-haspopup="menu" aria-expanded={!!anchor}
        onPointerDown={e => { selected.current = replySelection(e.currentTarget); }}
        onClick={e => {
          if (e.detail === 0) selected.current = replySelection(e.currentTarget);
          setAnchor(anchor ? undefined : e.currentTarget);
        }}>
        <MoreHorizontal aria-hidden />
      </button> : <button type="button" className="message-action" aria-label="查看本轮网络与模型调用" title="查看本轮网络与模型调用" onClick={onRequests}>
        <Logs aria-hidden />
      </button>}
      {anchor && <ActionMenu anchor={anchor} placement="above" items={menu} onClose={() => setAnchor(undefined)} />}
      {item && indicator && <ReplyMetrics threadId={event?.threadId} running={running} item={item} summary={indicator} onRequests={onRequests} />}
    </MessageActions>
  </>;
}
