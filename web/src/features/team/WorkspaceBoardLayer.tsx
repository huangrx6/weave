import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { Select } from '../../shared/ui/Select';
import { BoardCompare } from '../board/compare/BoardCompare';
import { applyComposition, type Composition } from '../board/compare/compare-materials';
import { ConnectedReader, selectedReaderSource } from '../board/space/ConnectedReader';
import { BoardSession } from '../board/space/board-session';
import type { TeamParticipants } from './member-identity';
import { Copy, MessageCirclePlus, Network } from 'lucide-react';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { TurnControl } from './BoardThreadRound';
import { BoardPeople } from '../board/space/NodeAuthor';
import { NodeDetail } from '../board/reader/NodeDetail';
import { BoardSpace } from '../board/space/BoardSpace';
import type { SourceBody, SourceRef, SourceSummary, WorkspaceBoardProps } from '../board/space/board-contract';
import { atCenter } from '../board/space/board-operations';
import { materialKey, toRef, uniqueMaterials } from '../board/space/materials';
import { sameVersion } from '../board/space/source-index';
import { selectPassages, visiblePassages } from '../board/space/source-selection';
import type { ReadingEntry } from './workspace-navigation';
import type { WorkspaceReading } from './useWorkspaceReading';
import '../board/space/styles/space.css';

type Props = Omit<WorkspaceBoardProps, 'onRead' | 'onCompare'> & {
  people: TeamParticipants;
  visible: boolean;
  reading: WorkspaceReading;
  onOpenCard: (id: string) => void;
  onSessionChange: (session: BoardSession | undefined) => void;
  onRead: WorkspaceBoardProps['onRead'];
  onCompare: (refs: SourceRef[]) => void;
};
type Loaded = Props & { session: BoardSession };
const loading = <LoadingState variant="panel">正在读取画板…</LoadingState>;

export default function WorkspaceBoardLayer(props: Props) {
  const { client, roomId, reading, visible, onSessionChange } = props;
  const [session, setSession] = useState<BoardSession>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    void client.open({ roomId }).then(snapshot => {
      if (!snapshot.boardId || snapshot.roomId !== roomId) throw Error('工作空间不匹配。');
      if (live) setSession(new BoardSession(client, snapshot));
    }).catch(cause => { if (live) setError(errorText(cause)); });
    return () => { live = false; };
  }, [client, roomId, retry]);
  // A task comparison can open directly without mounting the canvas.
  useEffect(() => !visible && session ? session.connect() : undefined, [session, visible]);
  useLayoutEffect(() => {
    if (!visible || !session || session.client !== client || session.scope.roomId !== roomId) return;
    onSessionChange(session);
    return () => onSessionChange(undefined);
  }, [visible, session, client, roomId, onSessionChange]);
  if (!visible && !reading.depth) return null;
  if (error) return <div role="alert" className="t2-empty-state">{error}
    <button type="button" className="secondary-button" onClick={() => setRetry(n => n + 1)}>重试</button>
    {!!reading.depth && <button type="button" className="secondary-button" onClick={reading.back}>返回</button>}
  </div>;
  if (!session || session.client !== client || session.scope.roomId !== roomId) return loading;
  const nodes = reading.entries.slice(0, reading.depth).map((entry, i) =>
    <div className={entry.target.view === 'source' ? 'ws-focus' : 'ws-compare'} key={entry.sequence}
      hidden={i + 1 !== reading.depth} onClick={e => {
        if (entry.target.view === 'source' && e.currentTarget === e.target) reading.back();
      }}>
      <SourceLayer {...props} session={session} entry={entry} />
    </div>);
  return <div className="workspace-stage" data-board-id={session.scope.boardId}>
    <BoardPeople.Provider value={props.people}>
      {visible ? <BoardSpace {...props} session={session}
        renderControls={card => card.source?.threadId ? <TurnControl card={card} /> : null} covered={reading.depth > 0}>{nodes}</BoardSpace> : nodes}
    </BoardPeople.Provider>
  </div>;
}

function SourceLayer({ session, entry, reading, onCompare, onRead, onOpenCard, onHandoff, defaultModel, renderRound, models }: Loaded & { entry: ReadingEntry }) {
  const { doc, sourceRevision, accessRevision, readOnly } = useSyncExternalStore(session.subscribe, session.snapshot);
  const [menu, setMenu] = useState<{ x: number; y: number; ref?: SourceRef; text: string }>();
  const expanded = useRef<HTMLElement>(null);
  const revision = sourceRevision + '/' + accessRevision;
  const { target, sequence } = entry;
  // A queued message, retry or manager summary can replace the answer event
  // while its question is open. Follow only that same question in the same slot.
  const [live] = useState(() => {
    if (target.view !== 'source' || target.ref.ranges || (target.ref.part && target.ref.part !== 'turn')) return;
    const card = doc.cards.find(c => c.source?.threadId && sameVersion(c.source, target.ref));
    if (!card?.source?.userEventId || card.hidden || card.invalidated) return;
    return { id: card.id, thread: card.source.threadId, question: card.source.userEventId };
  });
  const turn = live && doc.cards.find(c => c.id === live.id && !c.hidden && !c.invalidated &&
    c.source?.threadId === live.thread && c.source?.userEventId === live.question && c.source?.status !== 'unavailable');
  const currentTurn = turn?.source;
  const stream = target.view === 'source' && !turn && doc.cards.some(card =>
    card.source && sameVersion(card.source, target.ref) && ['queued', 'running', 'stopping'].includes(card.source.status))
    ? session.revision() : undefined;
  const [additional, setAdditional] = useState<SourceRef[]>([]);
  const [loaded, setLoaded] = useState<{ bodies: SourceBody[]; revision: string; accessRevision: number }>();
  const [options, setOptions] = useState<{ revision: string; items: SourceSummary[]; next?: string }>();
  const candidates = options?.revision === revision ? options.items : undefined;
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const { remove, back } = reading;
  const shown = reading.entries[reading.depth - 1]?.sequence === sequence;
  useLayoutEffect(() => {
    const node = expanded.current;
    if (!shown || !node || node.contains(document.activeElement)) return;
    node.focus({ preventScroll: true });
  }, [shown, !!loaded]);
  const toast = useToast();
  useEffect(() => {
    let live = true;
    const refs = target.view === 'compare' ? uniqueMaterials([...target.refs, ...additional]) : [currentTurn ? toRef(currentTurn) : target.ref];
    setError('');
    async function load(ref: SourceRef): Promise<SourceBody> {
      // BoardThreadRound reads the authoritative events directly while streaming.
      if (currentTurn && ['queued', 'running', 'stopping'].includes(currentTurn.status)) {
        return { ...currentTurn, blocks: [] };
      }
      try {
        const body = await session.client.readSource({ ...session.scope, ref });
        if (materialKey(body) === materialKey(ref) && body.status !== 'unavailable' && (body.threadId || visiblePassages(body).length)) return body;
      } catch (cause) {
        if (!['invalidated', 'forbidden', 'version'].includes((cause as { code?: string })?.code ?? '')) throw cause;
      }
      return { ...toRef(ref), kind: 'answer', title: '', excerpt: '', status: 'unavailable', blocks: [] };
    }
    void Promise.all(refs.map(load)).then(bodies => {
      if (!live) return;
      if (target.view !== 'compare' && bodies.some(body => body.status === 'unavailable')) {
        remove(sequence);
        toast.info('原文已不可用，已返回上一层。');
      } else setLoaded({ bodies, revision, accessRevision });
    }).catch(cause => {
      if (!live) return;
      if (['invalidated', 'forbidden', 'version', 'scope'].includes(cause?.code)) {
        remove(sequence);
        toast.info('原文已不可用，已返回上一层。');
      } else setError(errorText(cause));
    });
    return () => { live = false; };
  }, [session, target, revision, accessRevision, stream, retry, remove, sequence, additional, currentTurn?.sourceId, currentTurn?.versionId]);
  // Keep reading positions and open forms through unrelated source updates. An
  // access invalidation hides the prior bodies immediately, before reloading.
  const bodies = loaded?.accessRevision === accessRevision ? loaded.bodies : undefined;
  if (error) return <div role="alert" className="t2-empty-state">{error}
    <button type="button" className="secondary-button" onClick={() => setRetry(n => n + 1)}>重试</button>
    <button type="button" className="secondary-button" onClick={back}>返回</button>
  </div>;
  if (!bodies) return loading;
  const drafts = doc.cards.filter(c => c.kind === 'draft' && !c.hidden && !c.requestId);
  const compose = async (input: Composition) => {
    if (input.kind === 'handoff') return onHandoff?.(input.materials, 'team');
    const ticket = reading.sequence.current;
    const current = session.snapshot();
    if (current.readOnly) throw Error('当前画板只读。');
    const next = applyComposition(current.doc, input, atCenter(current.doc.view, { width: 640, height: 480 }), defaultModel || '');
    session.change(next, true);
    const id = input.draftId ?? next.view.selected[0];
    await session.flush();
    if (session.snapshot().error) throw Error(session.snapshot().error);
    if (reading.sequence.current === ticket) onOpenCard(id);
  };
  if (target.view === 'compare') return <BoardCompare scope={session.scope} sources={bodies} drafts={drafts}
    initialRef={target.refs[0]} onLatest={ref => setAdditional(prev => uniqueMaterials([...prev, toRef(ref)]))}
    onExit={back} onOpenSource={onRead} allowHandoff={!!onHandoff}
    onCompose={readOnly || loaded?.revision !== revision ? undefined : input => void compose(input).catch(cause => toast.error(errorText(cause)))} />;
  if (target.view !== 'source') return null;
  const choose = async (cursor?: string) => {
    const ticket = reading.sequence.current;
    try {
      const page = await session.client.sources({ ...session.scope, cursor });
      if (ticket !== reading.sequence.current) return;
      const items = page.items.filter(item => item.roomId === session.scope.roomId && item.status === 'complete' &&
        (item.sourceId !== body.sourceId || item.versionId !== body.versionId));
      setOptions({ revision, items: uniqueMaterials([...(candidates ?? []), ...items]), next: page.next });
    } catch (cause) { if (ticket === reading.sequence.current) toast.error(errorText(cause)); }
  };
  const body = bodies[0];
  const card = turn ?? doc.cards.find(c => !c.hidden && c.source && materialKey(c.source) === materialKey(body));
  const tools = <>
      {body.status === 'complete' && (!candidates ? <button type="button" className="text-button" onClick={() => void choose()}>并排对照</button> :
        candidates.length ? <Select className="ws-compare-picker" label="选择对照材料" placeholder="选择对照材料" value="" options={candidates.map(item => ({
          label: item.title, description: item.author, value: materialKey(item),
        }))} onChange={key => {
          const found = candidates.find(item => materialKey(item) === key);
          if (found) {
            setOptions(undefined);
            onCompare([toRef(body), toRef(found)]);
          }
        }} /> : !options?.next && <span role="status">没有其他可对照材料</span>)}
      {candidates && options?.next && <button type="button" className="text-button"
        onClick={() => void choose(options.next)}>加载更多材料</button>}
  </>;
  return <article className="ws-open-node" role="dialog" aria-modal="true" ref={expanded} tabIndex={-1} data-node-id={card?.id}
    data-source-id={body.sourceId} aria-label={body.title}
    onContextMenu={e => {
      if (!(e.target as Element).closest('.ws-detail-original') ||
          (e.target as Element).closest('button,textarea,input,[contenteditable=true],a,[role=menu]')) return;
      if (body.status !== 'complete' || readOnly) return;
      e.preventDefault();
      e.stopPropagation();
      const selection = window.getSelection();
      const text = selection && !selection.isCollapsed && expanded.current?.contains(selection.anchorNode)
        ? selection.toString().trim() : '';
      let ref: SourceRef | undefined = toRef(body);
      if (text && selection?.rangeCount && expanded.current?.querySelector('.board-reader')) {
        const selected = selectedReaderSource(expanded.current, body, selection.getRangeAt(0));
        ref = selected && toRef(selected);
      } else if (text) {
        const hits = visiblePassages(body).filter(block => block.text.includes(text));
        const hit = hits[0];
        const start = hit?.text.indexOf(text);
        const selected = hits.length === 1 && start === hit.text.lastIndexOf(text)
          && selectPassages(body, hits, [[start, start + text.length]]);
        ref = selected ? toRef(selected) : undefined;
      }
      setMenu({ x: e.clientX, y: e.clientY, ref, text });
    }}
    onKeyDown={e => {
      if (menu) return;
      if (!e.defaultPrevented && e.key === 'Escape' && !e.nativeEvent.isComposing && e.currentTarget.contains(e.target as Node)) {
        e.stopPropagation();
        back();
      }
    }}>
    <NodeDetail key={JSON.stringify([accessRevision, materialKey(body)])} {...{ body, card, tools, session, models, defaultModel, onRead }}
      startDiagram={target.action === 'explain'} onClose={back}>
      {card?.source?.threadId && renderRound && !body.ranges && (!body.part || body.part === 'turn')
        ? renderRound(card)
        : <ConnectedReader session={session} body={body} card={card} onResumed={ref => reading.resumed(sequence, ref)} />}
    </NodeDetail>
    {shown && menu && <ActionMenu className="ws-card-menu" x={menu.x} y={menu.y} label="节点操作"
      onClose={() => setMenu(undefined)} items={[
        ...(menu.text ? [{ label: '复制选段', icon: Copy, run: () => void navigator.clipboard.writeText(menu.text).catch(toast.error) }] : []),
        ...(menu.ref ? [
          { label: '追问', icon: MessageCirclePlus, run: () => onRead(menu.ref!, 'followUp') },
          { label: '图解', icon: Network, run: () => onRead(menu.ref!, 'explain') },
        ] : [{ label: '无法定位选段，请重新选择', disabled: true, run: () => {} }])
      ]} />}
  </article>;
}
