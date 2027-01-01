import type { ModelCatalog } from '../../types/model-types';
import { ModelPickerContext } from '../models/model-picker-context';
import { lazy, Suspense, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { errorText } from '../../shared/lib/error-text';
import type { TeamDeliveryDraft, TeamThread, TeamThreadEvent, TeamThreadTab } from '../../types/team';
import type { WorkspaceBoardProps, BoardIntent, WorkspaceClient, SourceRef } from '../board/space/board-contract';
import type { BoardSession } from '../board/space/board-session';
import { toRef } from '../board/space/materials';
import { AnswerNavigation } from './ThreadAnswerActions';
import type { TeamParticipants } from './member-identity';
import type { useThreadViews } from './useThreadViews';
import { validMember } from './workspace-navigation';
import { WorkspaceHandoff, type Transfer } from './WorkspaceHandoff';
import './styles/workspace-surface.css';

const BoardLayer = lazy(() => import('./WorkspaceBoardLayer'));

export function workspaceBoardClient() {
  const client = window.piApi?.board;
  const required = ['open', 'changes', 'sources', 'sourceForEvent', 'neighbors', 'readSource', 'edit',
    'preview', 'submit', 'inspect', 'stop', 'prepareHandoff', 'resolveHandoff', 'previewFollowUp'] as const;
  return client && required.every(method => typeof client[method] === 'function') ? client : undefined;
}

type Props = {
  thread: TeamThread;
  members: TeamThread[];
  people: TeamParticipants;
  tab: TeamThreadTab;
  views: ReturnType<typeof useThreadViews>;
  client?: WorkspaceClient;
  onBoard: () => void;
  onMember: (id: string, answerId?: string) => void;
  onLeaderEvent: (id: string) => void;
  onPlan?: (text: string) => Promise<string>;
  onDelivery?: (draft: TeamDeliveryDraft) => void;
  renderRound?: WorkspaceBoardProps['renderRound'];
  boardSummary?: (session: BoardSession | undefined, onOpenCard: (cardId: string) => void) => ReactNode;
  children: ReactNode;
};

const loading = <LoadingState variant="panel">正在读取原文…</LoadingState>;

export function WorkspaceSurface({ thread, renderRound, boardSummary, members, people, tab, views, client, children, onBoard, onMember, onPlan, onDelivery, onLeaderEvent }: Props) {
  const { reading, workspaceBoard } = views;
  const catalog = useContext(ModelPickerContext);
  const { sequence, open, depth } = reading;
  const [directory, setDirectory] = useState<{ cwd: string; catalog: ModelCatalog }>();
  const needsModels = !!client && (workspaceBoard || depth > 0) && !catalog.models.length;
  useEffect(() => {
    if (!needsModels || !thread.workspace) return;
    let live = true;
    const cwd = thread.workspace;
    void window.piApi.models(cwd).then(result => {
      if (live) setDirectory({ cwd, catalog: result });
    }).catch(() => { if (live) setDirectory(undefined); });
    return () => { live = false; };
  }, [needsModels, thread.workspace]);
  const { models, defaultSelection } = needsModels && directory?.cwd === thread.workspace ? directory.catalog : catalog;
  const [intent, setIntent] = useState<BoardIntent>();
  const [board, setBoard] = useState<BoardSession>();
  const [transfer, setTransfer] = useState<Transfer>();
  const { confirm, dialog } = useActionConfirmation();
  const toast = useToast();
  const roomId = thread.id;
  const memberId = views.member?.id ?? roomId;
  useLayoutEffect(() => () => { sequence.current++; }, [sequence, client]);
  useLayoutEffect(() => {
    if (!client && reading.entries.length > 0) reading.reset();
  }, [client, reading.entries, reading.reset]);
  useLayoutEffect(() => {
    if (!workspaceBoard) setIntent(undefined);
    setTransfer(undefined);
  }, [workspaceBoard, memberId, tab]);

  const openBoard = useRef(onBoard);
  useLayoutEffect(() => { openBoard.current = onBoard; }, [onBoard]);
  const navigation = useMemo(() => {
    const resolve = client?.sourceForEvent;
    if (!resolve) return null;
    const taskResults = async (events: TeamThreadEvent[], action: 'place' | 'compare') => {
      if (!views.tasks || events.length !== (action === 'place' ? 1 : 2)) return;
      const ticket = ++sequence.current;
      try {
        const refs = await Promise.all(events.map(event =>
          resolve({ roomId, threadId: event.threadId, eventId: event.id })));
        if (ticket !== sequence.current) return;
        if (refs.some(ref => ref.roomId !== roomId || !ref.sourceId || !ref.versionId)) throw Error('任务来源已失效。');
        setIntent({ id: crypto.randomUUID(), roomId, action, refs: refs.map(toRef) });
        openBoard.current();
      } catch (cause) {
        if (ticket === sequence.current) toast.error(errorText(cause));
      }
    };
    const useAnswer = async (event: TeamThreadEvent, trigger?: HTMLElement, action?: 'place' | 'ask') => {
      if (event.threadId !== memberId) return;
      const ticket = ++sequence.current;
      trigger?.focus({ preventScroll: true });
      try {
        const ref = await resolve({ roomId, threadId: memberId, eventId: event.id });
        if (ticket !== sequence.current) return;
        if (ref.roomId !== roomId || !ref.sourceId || !ref.versionId) throw Error('来源与工作空间不匹配。');
        setIntent({ id: crypto.randomUUID(), roomId, action: action ?? 'read', refs: [toRef(ref)] });
        openBoard.current();
      } catch (cause) {
        if (ticket === sequence.current) toast.error(errorText(cause));
      }
    };
    return {
      read: (event: TeamThreadEvent, trigger: HTMLElement) => void useAnswer(event, trigger),
      board: (event: TeamThreadEvent, action: 'place' | 'ask') => void useAnswer(event, undefined, action),
      taskResults: views.tasks ? taskResults : undefined,
    };
  }, [client, memberId, tab, roomId, open, sequence, toast, views.tasks]);
  const origin = { rootId: roomId, tab };
  const read = (ref: SourceRef, action?: 'explain' | 'followUp') => {
    if (action === 'followUp' || !workspaceBoard) {
      reading.reset();
      setIntent({ id: crypto.randomUUID(), roomId, action: action === 'followUp' ? 'ask' : 'read', refs: [toRef(ref)] });
      onBoard();
      return;
    }
    open({ view: 'source', ref: toRef(ref), action }, origin);
  };
  const handoff = client;
  const onOpenCard = (cardId: string) => {
    reading.reset();
    setIntent({ id: crypto.randomUUID(), roomId, action: 'locate', cardId });
    onBoard();
  };
  return <AnswerNavigation.Provider value={navigation}>
    <div className="workspace-stage" hidden={workspaceBoard || depth > 0}>{children}</div>
    {/* Keep the tab registered while the board bundle and its snapshot load.
        An empty tab list would otherwise close the workbench on navigation. */}
    {workspaceBoard && boardSummary?.(board?.scope.roomId === roomId && board.client === client ? board : undefined, onOpenCard)}
    {client && (workspaceBoard || reading.entries.length > 0) &&
      <Suspense fallback={workspaceBoard ? <LoadingState variant="panel">正在读取画板…</LoadingState> : loading}>
        <BoardLayer {...{ client, roomId, intent, models, people }} defaultModel={defaultSelection?.modelRef}
          recipients={Array.from(people, ([id, { name }]) => ({ id, name }))} cwd={thread.workspace}
          visible={workspaceBoard} reading={reading}
          onIntentHandled={id => setIntent(current => current?.id === id ? undefined : current)}
          renderRound={renderRound} onSessionChange={setBoard}
          onRead={read} onReturn={source => {
            if (!source.memberId || !source.sourceId.startsWith('team:')) return read(source);
            const eventId = source.eventId || source.userEventId || source.sourceId.slice(5);
            if (source.memberId === roomId) onLeaderEvent(eventId);
            else if (members.some(m => m.id === source.memberId && validMember(thread, m))) onMember(source.memberId, eventId);
            else toast.info('原成员已不在当前工作空间。');
          }} onCompare={refs => open({ view: 'compare', refs: refs.map(toRef) }, origin)}
          onOpenCard={onOpenCard}
          onHandoff={handoff && ((items, target) => setTransfer({ refs: items.map(toRef), target }))} />
      </Suspense>}
    {dialog}
    {transfer && handoff && <WorkspaceHandoff {...{ confirm, thread, members, people, transfer, onMember, onPlan, onDelivery, onLeaderEvent }}
      client={handoff} onClose={() => setTransfer(undefined)} />}
  </AnswerNavigation.Provider>;
}
