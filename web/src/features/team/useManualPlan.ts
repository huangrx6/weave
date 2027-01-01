import { useEffect, useState } from 'react';
import type { TeamBot, TeamEngineInfo, TeamPlanNode, TeamThreadDetail } from '../../types/team';
import { ENGINE_META } from './TeamEngineBadge';
import { fillEmptyAssignment, parallelPlanNodes, planDecisions, type ParallelEdit } from './plan-editor';
import { hasTaskBoard } from './thread-task-board';

// Unsent edits stay in this window only. Returning via the project gallery
// must not discard them or apply them to a replacement proposal.
type Draft = {
  threadId: string;
  eventId: string;
  nodes: TeamPlanNode[];
  parallel?: Pick<ParallelEdit, 'value' | 'active'>;
};
const roomDrafts = new Map<string, Draft>();

export function useManualPlan(threadId: string, detail: TeamThreadDetail | null, bots: Record<string, TeamBot>,
  canCreateParallel: boolean) {
  const [edited, setEdited] = useState<Draft | undefined>(() => roomDrafts.get(threadId));
  const [engines, setEngines] = useState<TeamEngineInfo[]>([]);
  const thread = detail?.thread;
  const taskBoard = !!detail && thread?.id === threadId && hasTaskBoard(thread, detail.events);
  const { proposal, decision } = planDecisions(threadId, taskBoard ? detail.events : []);
  const pending = proposal?.id;
  const manualAssignment = !!thread?.roomId && proposal?.payload.manualAssignment === true;
  const saved = edited?.threadId === threadId ? edited : roomDrafts.get(threadId);
  const draft = saved?.eventId === pending ? saved : undefined;
  const ordinary: TeamPlanNode[] | undefined = proposal
    ? draft?.nodes ?? (Array.isArray(proposal.payload.nodes) ? proposal.payload.nodes : [])
    : undefined;
  // Older bridges only support ordinary plans. Never dispatch two ordinary
  // tasks when the host cannot inspect and apply individual candidates.
  const parallelAvailable = manualAssignment && thread?.isolation === 'worktree' && canCreateParallel;
  const proposed = parallelAvailable && pending && draft?.parallel?.active && draft.parallel.value
    ? parallelPlanNodes(draft.parallel.value, pending) : ordinary;
  const available = Boolean(taskBoard && !thread.roomId && detail.children.length);

  useEffect(() => {
    if (thread?.id !== threadId) return;
    if (roomDrafts.get(threadId)?.eventId !== pending) roomDrafts.delete(threadId);
    setEdited(prev => prev?.threadId === threadId && prev.eventId === pending ? prev : roomDrafts.get(threadId));
  }, [threadId, thread?.id, pending]);

  useEffect(() => {
    if (!pending) return;
    let current = true;
    void Promise.all([window.piApi.teamEngines(), window.piApi.teamSettings()]).then(([all, settings]) => {
      if (current) setEngines(all.filter(engine => engine.authStatus !== 'unconfigured' && (engine.available || engine.group === 'custom')
        && (engine.id === 'pi-studio' || settings.engines?.[engine.id]?.enabled !== false)));
    }).catch(() => { if (current) setEngines([]); });
    return () => { current = false; };
  }, [pending]);

  function editor(eventId: string) {
    if (!taskBoard) return {};
    function save(next?: Draft) {
      if (eventId !== pending) return;
      setEdited(next);
      if (!thread?.roomId) return;
      roomDrafts.delete(threadId);
      if (next) roomDrafts.set(threadId, next);
      if (roomDrafts.size > 16) roomDrafts.delete(roomDrafts.keys().next().value!);
    }
    const parallel: ParallelEdit | undefined = parallelAvailable && eventId === pending && ordinary ? {
      groupId: eventId,
      active: draft?.parallel?.active ?? false,
      value: draft?.parallel?.value,
      onChange: (value, active) => save({ threadId, eventId, nodes: ordinary, parallel: { value, active } }),
    } : undefined;
    return {
      bots: Object.values(bots).filter(bot => !bot.engineId || bot.engineId === 'pi-studio'
        || (bot.executionHostId && bot.executionHostId !== 'local')
        || engines.some(engine => engine.id === bot.engineId) || !!bot.customEngine?.binaryPath),
      engines,
      leadName: bots[thread.botPresetId]?.name || ENGINE_META[thread.engineId]?.shortName || thread.engineId,
      draft: eventId === pending ? draft?.nodes : undefined,
      readOnlyPlan: eventId !== pending,
      parallel,
      onDraftChange: (nodes?: TeamPlanNode[]) => save(nodes && {
        threadId, eventId, parallel: draft?.parallel,
        nodes: manualAssignment && !draft && ordinary ? fillEmptyAssignment(ordinary, nodes) : nodes,
      }),
    };
  }

  return { taskBoard, available, proposed, pending, manualAssignment, decision, editor };
}
