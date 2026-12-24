import { useState } from 'react';
import { Activity, GitFork, ListTree, MoreHorizontal, PanelsTopLeft, Trash2 } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { MessageActions } from '../conversation/transcript/MessageActions';

type Props = {
  answer: string;
  board: boolean;
  traceOpen: boolean;
  onTrace?: () => void;
  onBranch?: () => void;
  onRequests: () => void;
  onSwitch: () => void;
  onDelete?: () => void;
};

export function ThreadAnswerActions({ answer, board, traceOpen, onTrace, onBranch, onRequests, onSwitch, onDelete }: Props) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const switchLabel = '在画板中查看';
  const items: MenuAction[] = [];
  if (onBranch) items.push({ label: '从这里继续', icon: GitFork, run: onBranch });
  if (onTrace) items.push({ label: traceOpen ? '收起执行轨迹' : '查看执行轨迹', icon: ListTree, run: onTrace });
  items.push({ label: '查看本轮网络与模型调用', icon: Activity, run: onRequests });
  if (onDelete) items.push({ label: '删除本轮问答', icon: Trash2, destructive: true, dividerBefore: true, run: onDelete });

  return (
    <MessageActions text={answer} label="复制回答">
      {!board && <button type="button" className="message-action" aria-label={switchLabel} title={switchLabel} onClick={onSwitch}>
        <PanelsTopLeft aria-hidden="true" />
      </button>}
      <button type="button" className="message-action" aria-label="更多回答操作" title="更多回答操作"
        aria-expanded={!!anchor} aria-haspopup="menu" onClick={event => setAnchor(anchor ? null : event.currentTarget)}>
        <MoreHorizontal aria-hidden="true" />
      </button>
      {anchor && <ActionMenu items={items} anchor={anchor} label="回答操作" placement="above" onClose={() => setAnchor(null)} />}
    </MessageActions>
  );
}
