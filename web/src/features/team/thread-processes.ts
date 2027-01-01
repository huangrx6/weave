import type { BackgroundProcess } from '../../types/background-process.ts';

export const processStatus = {
  running: '运行中', stopping: '停止中', stopped: '已停止', failed: '失败', completed: '已完成',
};

export function isProcessLive(row: BackgroundProcess) {
  return row.status === 'running' || row.status === 'stopping';
}

// Only display commands that were explicitly associated with this thread.
// A shared working directory is never evidence of ownership.
export function processRows(threadId: string, rows: BackgroundProcess[]) {
  const owned = rows.filter(row => row.threadId === threadId && row.id)
    .sort((a, b) => Number(isProcessLive(b)) - Number(isProcessLive(a)) || b.startedAt - a.startedAt);
  const limit = Math.max(3, owned.filter(isProcessLive).length);
  return { visible: owned.slice(0, limit), history: owned.slice(limit) };
}

export function processOutput<T extends BackgroundProcess>(threadId: string, id: string, result: T) {
  if (result.threadId !== threadId || result.id !== id) throw new Error('后台进程已更换，请返回摘要重新查看。');
  return result;
}
