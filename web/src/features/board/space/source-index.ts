import type { SourceKind, SourceRef, SourceStatus, SourceSummary } from './board-contract.ts';

export const sourceKinds: Record<SourceKind, string> = {
  answer: '回答', summary: '批次汇总', report: '任务回报', handoff: '交接',
  note: '笔记', file: '文件', image: '图片', tool: '工具输出', explanation: '讲解',
};
const states: Record<SourceStatus, string> = {
  complete: '', running: '生成中', queued: '排队中', stopping: '正在停止', stopped: '已停止',
  paused: '已暂停', failed: '生成失败', unknown: '结果待确认', unavailable: '来源不可用',
};

export function sourceDescription(source: SourceSummary) {
  if (source.status === 'unavailable') return states.unavailable;
  return [
    source.author, [source.batch, source.task].filter(Boolean).join(' / '),
    source.turn && '第 ' + source.turn + ' 轮', source.part === 'question' ? '原问' : sourceKinds[source.kind],
    source.ranges?.length && '选段',
    states[source.status],
  ].filter(Boolean).join(' · ');
}

export function sameVersion(a: SourceRef, b: SourceRef) {
  return a.roomId === b.roomId && a.sourceId === b.sourceId && a.versionId === b.versionId;
}
