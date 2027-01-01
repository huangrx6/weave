import type { TeamThreadEvent } from '../../types/team';
import { NarrativeLiveStatus } from '../conversation/transcript/NarrativeWorkstream';
import { answerParts } from './round-index';
import { resolveRoomLiveLabel } from './TeamTraceBlocks';
import { threadActivityLabel, threadToolCalls } from './thread-reply-progress';
import { todoDetailsFromPayload } from './thread-todo';

export function ThreadReplyProgress({ turns, cwd, todoTurnId, preparing, remote }: {
  turns: readonly TeamThreadEvent[];
  cwd: string;
  todoTurnId?: string;
  preparing?: boolean;
  remote?: boolean;
}) {
  if (!turns.length && !preparing) return null;
  return <div className="composer-reply-progress thread-reply-progress">
    {!turns.length && <NarrativeLiveStatus label="正在准备执行" />}
    {turns.map(event => {
      const { payload, id } = event;
      const { processSteps, trailingText } = answerParts(event);
      const label = resolveRoomLiveLabel({
        steps: processSteps,
        thinking: typeof payload.thinking === 'string' ? payload.thinking : '',
        toolCalls: threadToolCalls(payload.toolCalls),
        hasTaskSummary: id === todoTurnId || !!todoDetailsFromPayload(payload.todos),
        hasText: !!trailingText.trim(),
        cwd,
        idleLabel: remote ? '等待执行者响应' : '正在思考',
      });
      return <NarrativeLiveStatus key={id} label={threadActivityLabel(event, label)}
        subject={turns.length > 1 ? '第 ' + event.turnNo + ' 轮' : undefined}
        startedAt={Number(payload.startedAt) > 0 ? Number(payload.startedAt) : event.createdAt} />;
    })}
  </div>;
}
