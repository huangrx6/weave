import { ListCollapse } from 'lucide-react';
import type { RoomCompaction } from './room-trace-text';

const labels = {
  queued: '已请求压缩上下文，等待当前步骤结束',
  running: '正在压缩上下文 · 可能需要几分钟',
  cancelled: '已取消上下文压缩',
  failed: '上下文压缩失败',
  skipped: '本次未压缩上下文',
  pending: '上下文压缩结果待确认',
};

export function ThreadCompaction({ status, manual, detail }: {
  status: RoomCompaction['status'] | 'queued'; manual: boolean; detail?: string;
}) {
  const label = status === 'completed' ? (manual ? '上下文已压缩' : '上下文已自动压缩') : labels[status];
  return <div className="thread-compaction" role="status" data-compaction={status}>
    <ListCollapse aria-hidden="true" />
    <span>{label}{detail && ' · ' + detail}</span>
  </div>;
}
