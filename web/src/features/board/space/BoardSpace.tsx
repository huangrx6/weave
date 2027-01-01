import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CornerUpLeft, LocateFixed, Minus, Plus, Scan, Search, Undo2, X } from 'lucide-react';
import { conversationPaths } from './follow-up';
import { ActionMenu, type MenuAction } from '../../../shared/ui/ActionMenu';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { BoardCanvas } from './BoardCanvas';
import { BoardDirectory } from './BoardChoices';
import type { SpaceActions } from './SpaceCard';
import { addDraft, atCenter, newId, patchCard, regroup, removePlacement, titleOf, visibleCards } from './board-operations';
import type { BoardSession } from './board-session';
import type { BoardCard, BoardDocument, BoardGroup, BoardView, SourceSummary, WorkspaceBoardProps } from './board-contract';
import { materialKey, materialOrigins, selectMaterials, toRef, uniqueMaterials } from './materials';
import { sourceSummary } from './source-selection';
import { CARD_HEIGHT, CARD_WIDTH, fitView, inView, layoutBoard, worldPoint, zoomAt, type Point } from '../layout/board-layout';

type Visit = { view: BoardView; expanded?: string; active: string };
type Props = WorkspaceBoardProps & { session: BoardSession; children?: ReactNode; covered: boolean };

export function BoardSpace(props: Props) {
  const { session, client, defaultModel = '', intent } = props;
  const { scope } = session;
  const { doc, readOnly, canUndo, error, accessRevision } = useSyncExternalStore(session.subscribe, session.snapshot);
  const { view, groups } = doc;
  const { selected } = view;
  const cards = visibleCards(doc);
  const [size, setSize] = useState({width: 0, height: 0});
  const [active, setActive] = useState('');

  const [expanded, setExpanded] = useState<string>();
  const [visits, setVisits] = useState<Visit[]>([]);
  const [panel, setPanel] = useState<boolean>();

  const [menu, setMenu] = useState<{ x: number; y: number; point: Point }>();
  const [choosing, setChoosing] = useState('');
  const activeDraft = cards.find(c => c.id === active && c.kind === 'draft' && !c.invalidated && !c.requestId);
  const choosingContext = !!activeDraft && choosing === active;
  useEffect(() => { if (!activeDraft) setChoosing(''); }, [activeDraft?.id]);

  const [notice, setNotice] = useState('');
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (surface.current) surface.current.inert = props.covered;
  }, [props.covered]);
  const drawer = useRef<HTMLElement>(null);

  const handled = useRef('');
  const center = atCenter(view, size);
  const current = () => session.snapshot().doc;
  const change = (next: BoardDocument, undo = false) => session.change(next, undo);
  const onView = (view: BoardView) => change({ ...current(), view });
  const projected = expanded ? { ...doc, groups: groups.map(g => g.id === expanded ? { ...g, collapsed: false } : g) } : doc;
  const remember = () => setVisits(old => [...old.slice(-19), {view, active, expanded}]);
  function back() {
    const visit = visits.at(-1);
    if (!visit) return;
    setVisits(visits.slice(0,-1));
    setActive(visit.active); setExpanded(visit.expanded);
    onView(visit.view);
  }
  useEffect(() => session.connect(), [session]);
  useLayoutEffect(() => {
    const node = stage.current!;
    const measure = () => {
      if (node.clientWidth && node.clientHeight) setSize({ width: node.clientWidth, height: node.clientHeight });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    const wheel = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); };
    node.addEventListener('wheel', wheel, { passive:false });
    return () => { resize.disconnect(); node.removeEventListener('wheel', wheel); };
  }, []);
  // Center a new board once. Keep a user-positioned camera if it still sees a card.
  const opened = useRef<BoardSession>();
  useLayoutEffect(() => {
    if (!size.width || !size.height || opened.current === session) return;
    opened.current = session;
    const current = session.snapshot();
    const next = current.doc;
    const rects = [...layoutBoard({ ...next, view: { ...next.view, zoom: 1 } }).positions.values()];
    const initialView = !next.view.x && !next.view.y && next.view.zoom === 1 && !next.view.selected.length;
    if (rects.length && (initialView || !rects.some(r => inView(r, next.view, size, 0)))) {
      change({ ...next, view: { ...next.view, ...fitView(rects.slice(-4), { ...size, height: size.height - 54 }) } });
    }
  }, [session, size]);
  const hadOverlay = useRef(false);
  useLayoutEffect(() => {
    if (panel && !drawer.current?.contains(document.activeElement)) {
      (drawer.current?.querySelector<HTMLElement>('input[type=search]') ?? drawer.current)?.focus({preventScroll:true});
    }
    if (!panel && hadOverlay.current) {
      const node = stage.current;
      (node?.querySelector<HTMLElement>('[data-active=true] :is(textarea,[contenteditable=true])') || node)?.focus({preventScroll:true});
    }
    hadOverlay.current = !!panel;
  }, [panel]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    setPanel(undefined); setMenu(undefined); setChoosing('');
  }, [accessRevision, readOnly]);

  function fit(ids: string[]) {
    const graph = layoutBoard({ ...projected, view: { ...view, zoom: 1 } });
    const rects = ids.length ? ids.flatMap(id => graph.positions.get(graph.owner.get(id) ?? id) ?? graph.frames.get(id) ?? [])
      : [...graph.positions.values()];
    if (!rects.length) return;
    remember();
    onView({ ...view, ...fitView(rects, { ...size, height: size.height - 54 }) });
  }
  function reveal(next: BoardDocument, ids: string[], edit = false, undo = false) {
    const id = ids[0];
    if (!id) return;
    const group = next.groups.find(g => g.collapsed && g.cardIds.includes(id));
    const graph = layoutBoard({ ...next, view: { ...next.view, zoom: 1 }, groups: next.groups.filter(g => g !== group) }, edit ? id : undefined);
    const rects = ids.flatMap(i => graph.positions.get(i) ?? graph.frames.get(i) ?? []);
    if (!rects.length) { setNotice('这张卡已移出画板'); return; }
    remember();
    setExpanded(group?.id);
    setPanel(undefined);
    setActive(edit ? id : '');
    setChoosing('');
    // A navigation intent may arrive before ResizeObserver publishes the
    // resized viewport. Centering against the previous width can cull the
    // very card we were asked to reveal.
    const width = stage.current?.clientWidth || size.width;
    const height = stage.current?.clientHeight || size.height;
    const camera = fitView(rects, { width, height });
    if (!edit && ids.length === 1 && camera.zoom < .9 && !next.groups.some(g => g.id === id) && width >= 350) {
      camera.zoom = .9;
      camera.x = width / 2 - (rects[0].x + CARD_WIDTH / 2) * camera.zoom;
      camera.y = height / 2 - (rects[0].y + CARD_HEIGHT / 2) * camera.zoom;
    }
    if (edit || (ids.length === 1 && camera.zoom >= .9)) {
      camera.zoom = 1;
      camera.x = (width - rects[0].width) / 2 - rects[0].x;
      camera.y = (height - rects[0].height) / 2 - rects[0].y;
    }
    if (edit && width >= CARD_WIDTH + 32) {
      const draft = next.cards.find(c => c.id === id && c.kind === 'draft');
      const origins = materialOrigins(next.cards);
      const parents = draft?.materials.flatMap(item => {
        const source = origins(item);
        return source ? graph.positions.get(graph.owner.get(source) ?? source) ?? [] : [];
      });
      if (parents?.length) {
        const all = fitView([...rects, ...parents], { width, height: height - 56 });
        if (all.zoom >= .7) Object.assign(camera, all);
      }
    }
    change({ ...next, view: { ...next.view, ...camera, selected: ids } }, undo);
  }
  function locate(id: string, edit = false) { reveal(current(), [id], edit); }
  function valid(items: SourceSummary[]) {
    if (!items.every(m => m.roomId === scope.roomId && m.status === 'complete')) {
      setNotice('请重新选择当前空间内已完成的材料');
      return false;
    }
    return true;
  }
  function create(items: SourceSummary[], text = '', drop?: Point, original?: BoardCard, owner = items[0]) {
    if (readOnly || !valid(items)) return;
    const before = current();
    const next = addDraft(before, center, original?.model || defaultModel, items, 'draft', text, original?.attachments, drop);
    const draft = next.cards.at(-1)!;
    draft.recipientId = original?.recipientId || conversationPaths(before).recipient(owner) || scope.roomId;
    draft.parentId = owner ? materialOrigins(before.cards)(owner) : undefined;
    reveal(next, [draft.id], true);
  }
  const explaining = useRef(new Set<string>());
  async function explain(item: SourceSummary, mode: 'plain' | 'diagram', retryTarget?: string) {
    const key = materialKey(item) + mode;
    if (readOnly || !valid([item]) || explaining.current.has(key)) return;
    const model = props.models?.find(m => m.id === defaultModel)?.id || props.models?.[0]?.id || defaultModel;
    if (!model) return setNotice('请先配置可用的讲解模型');
    const anchor = toRef(item);
    if (!anchor.ranges && !anchor.part) anchor.part = 'answer';
    const plan = { purpose: 'explanation' as const, mode, model, anchor, extras: [] };
    explaining.current.add(key);
    try {
      await session.flush();
      const preview = await session.previewExplanation(plan, retryTarget);
      const issue = preview.issue || preview.items.find(entry => entry.issue)?.issue;
      if (issue || preview.items.length !== 1 || materialKey(preview.items[0].ref) !== materialKey(anchor)) {
        throw Error(issue || '选中内容已变化，请重新选择');
      }
      const requestId = await session.submitExplanation(preview.previewId, plan);
      const child = current().cards.find(c => c.requestId === requestId);
      if (child) {
        const parent = materialOrigins(current().cards)(item);
        // The render that started the request predates the new card.
        // Fit against the acknowledged document instead of its stale projection.
        const next = current();
        const graph = layoutBoard(next);
        const pair = [parent, child.id].flatMap(id => id ? graph.positions.get(id) ?? [] : []);
        const camera = fitView(pair, { ...size, height: size.height - 54 });
        if (pair.length < 2 || camera.zoom < .67) locate(child.id);
        else onView({ ...next.view, ...camera, selected: [child.id] });
      }
    } catch (e) { setNotice(e instanceof Error ? e.message : '生成讲解失败'); }
    finally { explaining.current.delete(key); }
  }
  function patch(id: string, update: Partial<BoardCard>, undoable = false) {
    const before = current();
    const c = before.cards.find(c => c.id === id);
    if (!c) return;
    if (update.text !== undefined && !c.renamed) update.title = titleOf(update.text, c.kind === 'note' ? '新笔记' : '新问题');
    if (update.kind === 'note' && !c.renamed) update.title = titleOf(c.text, '新笔记');
    if (update.materials) {
      update.includeHistory = (c.includeHistory ?? []).filter(sourceId => update.materials!.some(item => item.sourceId === sourceId));
    }
    change(patchCard(before, id, update), undoable);
  }
  function add(id: string, items: SourceSummary[]) {
    const target = current().cards.find(c => c.id === id && !c.hidden && c.kind === 'draft');
    if (!target || !valid(items) || target.invalidated || target.requestId) return;
    patch(id, { materials: uniqueMaterials([...target.materials, ...items]) }, true);
    if (id !== active) locate(id, true);
  }
  function toggleContext(source: SourceSummary) {
    if (!activeDraft || readOnly || !valid([source])) return;
    const id = activeDraft.id;
    const draft = current().cards.find(c => c.id === id && !c.hidden && c.kind === 'draft');
    if (!draft || draft.invalidated || session.snapshot().submitting === id) return;
    const key = materialKey(source);
    if (draft.materials.some(item => materialKey(item) === key)) {
      patch(id, { materials: draft.materials.filter(item => materialKey(item) !== key) }, true);
    } else add(id, [source]);
  }
  function chooseContext(id: string) {
    if (choosing === id) {
      setChoosing('');
      locate(id, true);
      return;
    }
    if (!cards.some(c => c.source?.status === 'complete' && !c.invalidated)) {
      setNotice('暂无可引用的已完成问答');
      return;
    }
    setChoosing(id);
    setPanel(undefined);
    const graph = layoutBoard({ ...projected, view: { ...view, zoom: 1 } });
    const camera = fitView([...graph.positions.values()], { width: size.width, height: size.height - 54 });
    onView({ ...view, ...camera, selected: [id] });
  }
  function onGroup(group: BoardGroup, action: 'fold' | 'ungroup') {
    if (readOnly) { setExpanded(group.id); return; }
    const update = (patch: Partial<BoardGroup>) => change({ ...current(), groups: current().groups.map(g =>
      g.id === group.id ? { ...g, ...patch } : g) }, true);
    setExpanded(undefined);
    if (action === 'ungroup') change(regroup(current(), group.cardIds), true);
    else {
      if (!group.collapsed && group.cardIds.includes(active)) setActive('');
      update({ collapsed: !group.collapsed });
    }
  }
  function drop(point: Point, target?: string, item?: SourceSummary, from?: string) {
    if (!item || readOnly || from === target) return;
    const dest = current().cards.find(c => c.id === target && !c.hidden);
    if (dest?.kind === 'draft') add(dest.id, [item]);
    else if (dest?.source) create([item, dest.source], '', undefined, undefined, dest.source);
    else if (!target) create([item], '', { x: point.x - CARD_WIDTH / 2, y: point.y - 26 });
  }
  const actions: SpaceActions = {
    session, host: props, locate, patch, explain,
    select: id => {
      setActive('');
      onView({ ...current().view, selected: [id] });
    },
    context: !readOnly && activeDraft ? { draft: activeDraft, choosing: choosingContext, toggle: toggleContext, choose: chooseContext } : undefined,
    fold: ids => {
      if (readOnly || !ids.length) return;
      const id = newId();
      const next = regroup(current(), ids, { id, title: '之前的问答', cardIds: ids, collapsed: true });
      change({ ...next, view: { ...next.view, selected: [id] } }, true);
    },
    done: () => { setActive(''); void session.flush(); },
    sent: id => {
      setActive(old => old === id ? '' : old);
      void session.flush();
    },
    read: props.onRead,
    ask: (items, text, original) => create(items, text, undefined, original),
    toggle: id => onView({ ...view, selected:selected.includes(id) ? selected.filter(i => i !== id) : [...selected,id] }),
    remove: ids => { if (ids.includes(active)) setActive(''); change(removePlacement(current(),ids),true); },
  };
  useEffect(() => {
    if (!intent || handled.current === intent.id || !size.width || intent.roomId !== scope.roomId) return;
    let live = true;
    async function apply() {
      if (!intent) return;
      if (intent.action === 'locate') {
        locate(intent.cardId, current().cards.some(c => c.id === intent.cardId && c.kind === 'draft'));
      }
      if (intent.action === 'read') {
        if (intent.refs.length !== 1 || intent.refs[0].roomId !== scope.roomId) throw Error('工作空间不匹配');
        props.onRead(intent.refs[0]);
      } else if ('refs' in intent) {
        if (intent.refs.some(r => r.roomId !== scope.roomId)) throw Error('工作空间不匹配');
        const loaded = await Promise.all(intent.refs.map(ref => client.readSource({ ...scope, ref:toRef(ref) })));
        if (!live) return;
        if (accessRevision !== session.snapshot().accessRevision) throw Error('材料权限已变化，请重新选择');
        if (loaded.some((item,i) => materialKey(item) !== materialKey(intent.refs[i]))) throw Error('来源版本已变化');
        const items = loaded.map(sourceSummary);
        if (intent.action === 'ask') create(items);
        if (intent.action === 'compare') props.onCompare(items);
        if (intent.action === 'place') {
          const id = materialOrigins(current().cards, true)(items[0]);
          if (id) locate(id);
          else props.onRead(items[0]);
        }
      }
      handled.current = intent.id;
      props.onIntentHandled?.(intent.id);
    }
    void apply().catch(e => {
      if (!live) return;
      setNotice(e.message);
      props.onIntentHandled?.(intent.id);
    });
    return () => { live = false; };
  }, [intent?.id, size.width > 0, session]);

  const selectedCards = selected.flatMap(id => cards.find(c => c.id === id) ?? []);
  const materials = selectMaterials(selectedCards).materials;
  const zoom = (z: number) => onView(zoomAt(view, z, { x:size.width/2, y:size.height/2 }));
  const newQuestion = (p?: Point) => create([], '', p ? { x:p.x - CARD_WIDTH/2, y:p.y - 24 } : undefined);
  const more: MenuAction[] = [];
  if (!readOnly) more.push(
    { label: '新建问题', icon: Plus, run: () => newQuestion(menu?.point) },
  );
  more.push(
    { label: '定位到全部', icon: Scan, run: () => fit([]), disabled: !cards.length },
    { label: '查找问答', icon: Search, run: () => setPanel(true) },
  );

  return <section className="ws-board" aria-label="工作空间画板" onKeyDown={e => {
    if (props.covered || e.defaultPrevented || isComposingKey(e.nativeEvent) || !e.currentTarget.contains(e.target as Node)) return;
    if (e.key === 'Escape') {
      if (panel) setPanel(undefined);
      else if (choosingContext) chooseContext(active);
      else if (active) {
        const card = cards.find(c => c.id === active);
        if (card && (card.kind === 'draft' || card.kind === 'note') && !card.text.trim() &&
            !card.materials.length && !card.attachments.length && !card.renamed) actions.remove([active]);
        else actions.done();
      }
      else if (expanded) back();
      else return;
      e.stopPropagation(); e.preventDefault();
    }
    if ((e.ctrlKey || e.metaKey) && !(e.target as Element).closest('input,textarea,[contenteditable]')) {
      if (e.key === 'z' && canUndo) { e.preventDefault(); session.undo(); }
      if (e.key === 'f') { e.preventDefault(); setPanel(true); }
    }
  }}>
    <div className="ws-surface" ref={surface}>
    {menu && <ActionMenu className="ws-blank-menu" x={menu.x} y={menu.y} label="画板操作" items={more} onClose={() => setMenu(undefined)} />}
    {!readOnly && !choosingContext && materials.length >= 2 && !active && <div className="ws-selection">
      <button type="button" className="secondary-button is-compact" onClick={() => create(materials)}>一起提问</button>
      <button type="button" className="text-button" onClick={() => props.onCompare(materials)}>并排对照</button>
      <button type="button" className="text-button" onClick={() => onView({...view,selected:[]})}>取消选择</button>
    </div>}
    <div className="ws-main" onContextMenu={e => {
      if (e.target !== stage.current) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = stage.current.getBoundingClientRect();
      const x = e.clientX || rect.left + rect.width / 2;
      const y = e.clientY || rect.top + rect.height / 2;
      setMenu({ x, y, point: worldPoint(view, { x: x - rect.left, y: y - rect.top }) });
    }}>
      <BoardCanvas {...{size,stage,active,actions,onView,onGroup}} doc={projected}
        onNew={newQuestion} onDrop={drop}
        onMove={(ids,delta) => {
          const next = current();
          change({ ...next, cards:next.cards.map(c => ids.includes(c.id) && !c.pinned ?
            { ...c, x:c.x + delta.x, y:c.y + delta.y } : c) },true);
        }}
        onBlank={() => {
          if (choosingContext) chooseContext(active);
          else if (expanded) back();
          else { setActive(''); onView({...view,selected:[]}); }
        }} />
      {!cards.length && <div className="ws-empty">{readOnly ? '画板为空' : '双击新建问题，也可以直接给团队成员发消息'}</div>}
      {choosingContext && <div className="ws-context-hint">
        <span>勾选上下文 · 已选 {activeDraft.materials.length} 份</span>
        <button type="button" className="text-button" onClick={() => chooseContext(active)}>回到问题</button>
      </div>}
      {!choosingContext && (cards.length > 0 || canUndo) && <nav className="ws-camera" aria-label="画板控制">
        {canUndo && <button type="button" className="icon-button" aria-label="撤销" onClick={() => session.undo()}><Undo2 /></button>}
        {!!visits.length && <button type="button" className="icon-button" aria-label="返回原处" onClick={back}><CornerUpLeft /></button>}
        {!!selected.length && <button type="button" className="icon-button" aria-label="定位当前"
          onClick={() => locate(selected[0], selected[0] === active)}><LocateFixed /></button>}
        <button type="button" className="icon-button" aria-label="适应所选" disabled={!cards.length} onClick={() => fit(selected)}><Scan /></button>
        <button type="button" className="icon-button" aria-label="缩小" disabled={view.zoom <= .1} onClick={() => zoom(view.zoom-.1)}><Minus /></button>
        <button type="button" className="text-button" aria-label="还原缩放" onClick={() => zoom(1)}>{Math.round(view.zoom*100)}%</button>
        <button type="button" className="icon-button" aria-label="放大" disabled={view.zoom >= 2} onClick={() => zoom(view.zoom+.1)}><Plus /></button>
      </nav>}
      {(error || notice) && <div className="ws-notice" role="status">{error || notice}
        {error && <button type="button" className="text-button" onClick={() => { void session.flush(); void session.refresh(); }}>重试</button>}
      </div>}
      {panel && <aside className="ws-drawer" tabIndex={-1} ref={drawer} aria-label="查找问答">
        <header><strong>查找问答</strong><button type="button" className="icon-button" aria-label="关闭面板" onClick={() => setPanel(undefined)}><X /></button></header>
        <BoardDirectory {...{client,scope,doc}} onLocate={locate} />
      </aside>}
    </div>
    </div>
    {props.children}
  </section>;
}
