import { errorText } from '../../shared/lib/error-text';
import { useStableCallback } from '../../shared/lib/use-stable-callback';
import type { ActionConfirmOptions } from '../../shared/ui/ConfirmDialog';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThread, TeamThreadEvent } from '../../types/team';
import { descendantsOf, type projectRounds } from './thread-rounds';

export function useThreadRoundDeletion(
  thread: TeamThread | null,
  transcript: ReturnType<typeof projectRounds>,
  confirm: (options: ActionConfirmOptions) => Promise<boolean>,
  onDeleted: (ids: Set<string>) => void | Promise<void>,
) {
  const toast = useToast();
  return useStableCallback(async (event: TeamThreadEvent) => {
    if (!thread || event.threadId !== thread.id || thread.groupMerged || thread.displayState === 'running') return;
    const affected = descendantsOf(transcript, event.id);
    const descendants = affected.length;
    const previewTitles = affected.map(round => round.prompt)
      .map(t => t.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 3)
      .map(t => `「${t.length > 24 ? `${t.slice(0, 24)}…` : t}」`);
    const previewSuffix = previewTitles.length > 0
      ? `（含 ${previewTitles.join('、')}${descendants > previewTitles.length ? ` 等 ${descendants} 轮` : ''}）`
      : '';
    const confirmed = await confirm({
      title: descendants > 0 ? `删除本轮及下游 ${descendants} 轮分支？` : '删除本轮问答？',
      description: descendants > 0
        ? `本轮下方还有 ${descendants} 轮关联问答${previewSuffix}，本轮移除后下游上下文将失效，因此共将永久删除 ${descendants + 1} 轮问答及其附件。已记录的 Token 与费用统计不受影响。`
        : '将永久删除该轮提问、回答和附件，无法恢复。已记录的 Token 与费用统计不受影响。',
      confirmLabel: descendants > 0 ? `确认删除 ${descendants + 1} 轮` : '确认删除',
      tone: 'danger',
      kind: 'delete',
    });
    if (!confirmed) return;
    try {
      const result = await window.piApi.teamThreadDeleteRound(thread.id, {
        roundId: typeof event.payload.userEventId === 'string' ? event.payload.userEventId : undefined,
        answerEventId: event.id,
      });
      await onDeleted(new Set([...result.deletedEventIds, ...result.deletedRoundIds, ...result.deletedAnswerIds]));
      toast.info(result.deletedCount > 1 ? `已级联删除本轮及下游共 ${result.deletedCount} 轮问答` : '已删除该轮问答');
    } catch (cause) {
      toast.error(errorText(cause));
    }
  });
}
