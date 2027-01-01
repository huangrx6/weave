import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSpatialHeaderSlots } from '../../shell/spatial/SpatialHeader';
import { useConfirmationInbox } from '../permissions/ConversationConfirmations';
import { useToast } from '../../shared/ui/Toast';
import type { TeamThreadDetail, TeamThreadTab } from '../../types/team';
import { useDirectSubagents } from './DirectSubagents';
import { threadSubagentSessions } from './direct-subagents';
import { unfinishedRoomTasks } from './thread-task-board';

import { readWorkspaceLocation, saveWorkspaceLocation, tasksKey, validMember } from './workspace-navigation';
import { useWorkspaceReading } from './useWorkspaceReading';
import { isRemoteThread } from './remote-member';

export function useThreadViews(threadId: string, tab: TeamThreadTab, detail: TeamThreadDetail | null, taskBoard: boolean,
  conversationRequest?: { id: string; deliveryBatchId?: string }, sharedBoard = false, refreshMembers?: () => Promise<void>) {
  const toast = useToast();
  const setPrimary = useSpatialHeaderSlots()?.setPrimary;
  const reading = useWorkspaceReading();
  const [selected, setSelected] = useState<string>();
  const [workerRequest, inspectWorker] = useState<{ id: string }>();
  const [lastMember, setLastMember] = useState<string>();
  const thread = detail?.thread;
  const unfinished = useMemo(() => unfinishedRoomTasks(detail?.roomBoard), [detail?.roomBoard]);
  const taskCount = thread?.roomId === threadId ? unfinished.length : 0;
  const sessionIds = useMemo(() => {
    if (!detail || thread?.id !== threadId || (taskBoard && !thread.roomId)) return [];
    return threadSubagentSessions(detail);
  }, [threadId, detail, taskBoard, thread]);
  const { items } = useDirectSubagents(sessionIds, thread?.displayState === 'running');
  const ready = !!detail && thread?.id === threadId;
  const restored = useMemo(() => ready && selected === undefined
    ? readWorkspaceLocation(thread, detail.children) : undefined, [ready, selected, thread, detail]);
  const isMember = (id?: string) => ready && !!id && detail.children.some(child => child.id === id && validMember(thread, child));
  const last = lastMember ?? restored?.memberId;
  const lastId = taskBoard && isMember(last) ? last! : threadId;
  const selection = selected ?? (restored?.view === 'tasks' && taskBoard ? tasksKey : lastId);
  const member = ready && taskBoard && isMember(selection) ? detail.children.find(child => child.id === selection) : undefined;
  const tasks = taskBoard && selection === tasksKey;
  const workspaceBoard = tab === 'board' && sharedBoard;
  const onChat = tab === 'chat' || (tab === 'board' && !sharedBoard);
  // A room route still names its local manager while inspecting a member.
  // Keep the member's execution target when opening the development tab.
  const remoteThread = useMemo(() => {
    if (thread && isRemoteThread(thread)) return detail?.remote ? { ...thread, remote: detail.remote } : thread;
    return tab !== 'board' && isRemoteThread(member) ? member : undefined;
  }, [thread, detail?.remote, member, tab]);
  const primarySelected = taskBoard ? tasks : true;
  const { destination } = useConfirmationInbox();
  const select = useCallback((id: string) => {
    reading.reset();
    setSelected(id);
  }, [reading.reset]);

  // Resolve each explicit intent exactly once. A later snapshot (or a delayed
  // load for a removed member) must not replay it over a newer roster click.
  const consumed = useRef<typeof conversationRequest>();
  const [refreshed, setRefreshed] = useState<{ request: { id: string }; ticket: number }>();
  const previousTab = useRef(tab);
  useLayoutEffect(() => {
    if (previousTab.current !== tab) {
      reading.reset();
      previousTab.current = tab;
    }
    if (!ready) return;
    if (conversationRequest && conversationRequest !== consumed.current && onChat) {
      consumed.current = conversationRequest;
      if (conversationRequest.deliveryBatchId) {
        select(threadId);
        return;
      }
      const id = conversationRequest.id;
      // The gallery can learn about an invitation before the open root does.
      // Refresh through the existing snapshot queue, then validate once more.
      if (id && id !== threadId && !isMember(id) && refreshMembers) {
        const ticket = ++reading.sequence.current;
        void refreshMembers().then(() => setRefreshed({ request: conversationRequest, ticket }));
        return;
      }
      if (!taskBoard && isMember(id)) inspectWorker({ id });
      else select(!id ? lastId : isMember(id) ? id : threadId);
      return;
    }
    if (refreshed && refreshed.request === conversationRequest && onChat && refreshed.ticket === reading.sequence.current) {
      const id = refreshed.request.id;
      if (isMember(id)) taskBoard ? select(id) : inspectWorker({ id });
      else toast.info('未找到该成员，已保留当前对话。');
      setRefreshed(undefined);
      return;
    }
    if (!conversationRequest) consumed.current = undefined;
    const current = member?.id ?? (tasks ? tasksKey : threadId);
    if (current !== selected) setSelected(current);
    const remembered = member?.id ?? (tasks ? lastId : threadId);
    if (remembered !== lastMember) setLastMember(remembered);
  }, [threadId, ready, tab, member?.id, taskBoard, tasks, selected, lastMember, lastId, conversationRequest, refreshed, select, reading.reset]);

  useLayoutEffect(() => {
    if (ready && !thread.parentThreadId && lastMember && selected && (member || tasks || selected === threadId)) {
      saveWorkspaceLocation(threadId, member?.id ?? (tasks ? lastMember : threadId), tasks);
    }
  }, [ready, thread?.parentThreadId, threadId, selected, member?.id, lastMember, tasks]);

  const targetMember = destination && onChat && ready
    ? detail.children.find(child => 'thread:' + child.id === destination.key && validMember(thread, child))?.id : undefined;
  useLayoutEffect(() => {
    if (targetMember) taskBoard ? select(targetMember) : inspectWorker({ id: targetMember });
    else if (destination?.key === 'thread:' + threadId && onChat) select(threadId);
  }, [destination, targetMember, select, onChat, threadId, taskBoard]);

  useLayoutEffect(() => {
    if (!ready || !setPrimary) return;
    setPrimary({ threadId, taskBoard, taskCount, selected: primarySelected, history: reading.controls, remoteThread,
      openBoard: sharedBoard ? reading.reset : undefined, open: () => select(taskBoard ? tasksKey : threadId) });
    return () => setPrimary(null);
  }, [threadId, taskBoard, taskCount, setPrimary, primarySelected, ready, select, reading.controls, remoteThread, sharedBoard]);

  const covered = reading.depth > 0;
  return {
    reading, workspaceBoard, remoteThread, openBoard: reading.reset,
    select, lastId, openTasks: () => select(tasksKey), unfinished, hasRoster: ready, items, singleSessionId: sessionIds.length === 1 ? sessionIds[0] : undefined,
    selectedId: onChat && !tasks ? (member?.id || threadId) : undefined,
    member: onChat ? member : undefined,
    workerRequest,
    tasks: onChat && tasks,
    transcriptVisible: !covered && onChat && !tasks && !member,
  };
}
