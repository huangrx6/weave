import { useEffect, useRef, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import type { ParallelAction, ParallelGroup, TeamRoomBoard, TeamThreadEvent } from '../../types/team';
import { matchingParallelGroup } from './thread-task-board';

// Mounted only while the task board is visible. Never provision, validate or
// execute a checkout in response to a render, reconnect or focus event.
export function useParallelTrials(roomId: string, board: TeamRoomBoard | undefined, events: readonly TeamThreadEvent[],
  refresh: () => void | Promise<void>) {
  const [groups, setGroups] = useState<ParallelGroup[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [retry, setRetry] = useState(0);
  const versions = useRef(new Map<string, number>());
  const next = (id: string) => {
    const version = (versions.current.get(id) ?? 0) + 1;
    versions.current.set(id, version);
    return version;
  };
  function receive(plan: TeamThreadEvent, group: ParallelGroup) {
    if (!matchingParallelGroup(roomId, board, plan, group)) throw Error('方案与原任务不一致，请重新读取。');
    setGroups(prev => [...prev.filter(item => item.batchId !== plan.id), group]);
    setErrors(prev => ({ ...prev, [plan.id]: '' }));
  }

  useEffect(() => {
    if (!roomId || !board || typeof window.piApi?.teamParallelOptions !== 'function') return;
    const plans = events.filter(event => event.kind === 'plan_proposal' && event.threadId === roomId && event.resolved &&
      event.payload.parallelOptions && event.payload.approvedAt && board.tasks.some(task => task.planId === event.id));
    if (!plans.length) return;
    let live = true;
    async function load() {
      // Show the latest pair first. Limit repository reads even in rooms with a long history.
      for (const plan of plans.slice().reverse()) {
        if (!live) return;
        const batchId = plan.id;
        const ticket = next(batchId);
        try {
          const result = await window.piApi.teamParallelOptions({ kind: 'inspect', roomId, batchId });
          if (live && versions.current.get(batchId) === ticket) receive(plan, result);
        } catch (error) {
          if (!live || versions.current.get(batchId) !== ticket) return;
          setGroups(prev => prev.filter(item => item.batchId !== batchId));
          setErrors(prev => ({ ...prev, [batchId]: errorText(error) }));
        }
      }
    }
    const timer = window.setTimeout(load, 80);
    window.addEventListener('focus', load);
    return () => { live = false; window.clearTimeout(timer); window.removeEventListener('focus', load); };
  }, [roomId, board, events, retry]);

  async function onAction(input: ParallelAction) {
    const plan = events.find(event => event.id === input.batchId);
    const current = groups.find(item => item.batchId === input.batchId);
    if (!plan || !current || input.roomId !== roomId || !matchingParallelGroup(roomId, board, plan, current)) {
      throw Error('批次已变化，请重新核对。');
    }
    try {
      const result = await window.piApi.teamParallelOptions(input);
      next(plan.id);
      receive(plan, result);
    } finally {
      await refresh();
    }
  }
  return { groups, errors, onAction, reload: () => setRetry(previous => previous + 1) };
}
