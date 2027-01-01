import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowUpRight, Check, Circle, Copy, Ellipsis, FoldVertical, GitBranchPlus, Maximize2, Network, Trash2 } from 'lucide-react';
import { ActionMenu, type MenuAction, type MenuPosition } from '../../../shared/ui/ActionMenu';
import { isComposingKey } from '../../../shared/lib/keyboard-navigation';
import { diagramTheme, renderDiagram, type DiagramImage } from '../../../shared/markdown/markdown-diagram';
import { stripMarkdownPreview } from '../../../shared/markdown/markdown-preview';
import { readableComposerReferences } from '../../conversation/composer/references';
import { diagramVersions } from '../reader/diagram';
import { foldableHistory } from '../layout/board-layout';
import { BoardDraftEditor } from './BoardDraftEditor';
import type { BoardCard, SourceSummary, WorkspaceBoardProps } from './board-contract';
import type { BoardSession } from './board-session';
import { materialKey, toRef } from './materials';
import { visiblePassages } from './source-selection';
import { NodeAuthor } from './NodeAuthor';
import { RequestControls } from './RequestControls';
import { ResumeConfirmation } from './ResumeConfirmation';

export type SpaceActions = {
  session: BoardSession;
  context?: { draft: BoardCard; choosing: boolean; toggle: (item: SourceSummary) => void; choose: (id: string) => void };
  host: WorkspaceBoardProps;
  patch: (id: string, patch: Partial<BoardCard>, undoable?: boolean) => void;
  locate: (id: string, edit?: boolean) => void;
  remove: (ids: string[]) => void;
  select: (id: string) => void;
  toggle: (id: string) => void;
  ask: (items: SourceSummary[], text?: string, original?: BoardCard) => void;
  explain: (source: SourceSummary, mode: 'plain' | 'diagram', retryId?: string) => void;
  fold: (ids: string[]) => void;
  read: WorkspaceBoardProps['onRead'];
  done: () => void;
  sent: (id: string) => void;
};

const interactive = 'button,textarea,input,select,a,[contenteditable],.ws-confirm,.board-draft,.board-draft-context';

// Fetch the full fenced diagram only for a complete, visible diagram node.
// Like the transcript, keep the renderer output in an inert image context.
function DiagramThumbnail({ session, source }: { session: BoardSession; source: SourceSummary }) {
  const [image, setImage] = useState<DiagramImage | null>();
  useEffect(() => {
    let closed = false;
    let current: DiagramImage | undefined;
    const root = document.documentElement;
    let generation = 0;
    async function draw() {
      const id = ++generation;
      try {
        const body = await session.client.readSource({ ...session.scope, ref: toRef(source) });
        if (closed || generation !== id) return;
        const reply = visiblePassages(body).filter(p => p.role === 'answer').map(p => p.text).join('\n');
        const graph = /\x60{3}(?:mermaid|mmd)\s*([\s\S]*?)\x60{3}/i.exec(reply)?.[1];
        if (!graph || graph.length > 65536 || materialKey(source) !== materialKey(body)) throw Error();
        const next = await renderDiagram(graph, root.dataset.theme === 'dark', diagramTheme(getComputedStyle(root)));
        if (closed || generation !== id) return URL.revokeObjectURL(next.src);
        if (current) URL.revokeObjectURL(current.src);
        current = next;
        setImage(next);
      } catch {
        if (!closed && generation === id) setImage(null);
      }
    }
    const observer = new MutationObserver(() => void draw());
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
    void draw();
    return () => {
      closed = true;
      observer.disconnect();
      if (current) URL.revokeObjectURL(current.src);
    };
  }, [session, source.sourceId, source.versionId]);
  return image ? <img className="ws-diagram" src={image.src} alt="图解预览" draggable={false} onError={() => setImage(null)} />
    : <div className="ws-answer">{image === undefined ? '正在绘制图解…' : '图解暂时无法预览，点开查看原文'}</div>;
}

export function SpaceCard({ card, active, actions: a, move, wire }: {
  card: BoardCard; active: boolean;
  actions: SpaceActions; move: (e: PointerEvent) => void; wire: (e: PointerEvent, item: SourceSummary) => void;
}) {
  const { session, host } = a;
  const { readOnly, accessRevision, explanations, doc } = session.snapshot();
  const { id, source, title, kind } = card;
  const [menuPosition, setMenuPosition] = useState<MenuPosition>();
  const [resume, setResume] = useState(false);
  const [error, setError] = useState('');
  const press = useRef<ReturnType<typeof setTimeout>>();
  const touchOrigin = useRef<{ x: number; y: number }>();
  const cancelPress = () => { clearTimeout(press.current); touchOrigin.current = undefined; };
  const draft = kind === 'draft', note = kind === 'note';
  const canEdit = !card.invalidated && !readOnly && (draft || note);
  const available = !card.invalidated && source && source.status !== 'unavailable';
  const usable = available && source.status === 'complete' && (!note || !!card.text.trim());
  const editing = active && canEdit;
  const context = usable && id !== a.context?.draft.id ? a.context : undefined;
  const included = !!context?.draft.materials.some(m => materialKey(m) === materialKey(source!));
  const isExplanation = source?.kind === 'explanation';
  const explanation = isExplanation && explanations.find(e => e.requestId === card.requestId);
  const ref = source && materialKey(source);
  const hasDiagram = usable && !!diagramVersions(explanations, source).complete;
  const selected = doc.view.selected.length === 1 && doc.view.selected[0] === id;
  useLayoutEffect(() => {
    setError(''); setResume(false); setMenuPosition(undefined);
    return cancelPress;
  }, [ref, accessRevision]);

  function open() {
    if (editing || resume || items?.length) return;
    if (context?.choosing && source) context.toggle(source);
    else if (canEdit) a.locate(id, true);
    else if (available) a.read(source);
  }
  async function copy(item: SourceSummary) {
    setError('');
    try {
      const result = await session.client.readSource({ ...session.scope, ref: toRef(item) });
      if (session.snapshot().accessRevision !== accessRevision || materialKey(result) !== materialKey(item)) return;
      const text = visiblePassages(result).filter(p => !isExplanation || p.role !== 'question').map(p => p.text).join('\n\n');
      if (!text) throw Error();
      await navigator.clipboard.writeText(text);
    } catch { setError('无法复制问答，请打开原文重试'); }
  }
  function retry() {
    if (!explanation) return;
    const origin = doc.cards.find(c => c.source?.sourceId === explanation.anchor.sourceId &&
      c.source.versionId === explanation.anchor.versionId && !c.invalidated)?.source;
    if (!origin) { setError('原回答已变化，无法重新生成'); return; }
    a.explain({ ...origin, ...explanation.anchor }, explanation.mode === 'diagram' ? 'diagram' : 'plain', id);
  }
  function menuItems() {
    const menu: MenuAction[] = [];
    if (usable && !readOnly) {
      menu.push(
        { label: '追问', icon: GitBranchPlus, run: () => a.ask([source]) },
        { label: '图解', icon: Network, run: () => a.read(source, 'explain') });
      if (context) menu.push({ label: included ? '取消引用' : '加入上下文', run: () => context.toggle(source) });
    }
    if (available) {
      menu.push({ label: '复制问答', dividerBefore: true, icon: Copy, run: () => void copy(source) });
      if (host.onReturn && source.memberId && !isExplanation) {
        menu.push({ label: '定位原对话', icon: ArrowUpRight, run: () => host.onReturn!(source) });
      }
      const previous = !readOnly && foldableHistory(doc, id);
      if (previous && previous.length) menu.push({
        label: '收起之前 ' + previous.length + ' 轮', icon: FoldVertical, run: () => a.fold(previous),
      });
    }
    if (draft && !readOnly && !card.requestId) {
      menu.push({ label: '丢弃草稿', icon: Trash2, destructive: true, run: () => a.remove([id]) });
    }
    if (card.pinned && !readOnly) {
      menu.push({ label: '取消钉选', run: () => a.patch(id, { pinned: false }, true) });
    }
    return menu;
  }
  const items = menuPosition && menuItems();
  const prompt = source?.question || (draft || note ? card.text : card.text || title);
  const question = readableComposerReferences(prompt).replace(/\s+/g, ' ').trim();
  const answer = source?.excerpt && source.excerpt !== prompt
    ? stripMarkdownPreview(source.excerpt, 180) || '代码片段'
    : undefined;
  return <div className="ws-card-inner" tabIndex={editing ? -1 : 0} aria-haspopup="menu"
    onKeyDown={e => {
      if (e.target !== e.currentTarget || isComposingKey(e.nativeEvent)) return;
      if (e.key === 'Enter') {
        e.preventDefault(); open();
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        const pos = e.currentTarget.getBoundingClientRect();
        setMenuPosition({ x: pos.left + 16, y: pos.top + 40 });
      }
    }}
    onPointerDown={e => {
      if (e.button !== 0 || e.shiftKey || !(e.currentTarget.contains(e.target as Node)) ||
          (e.target as Element).closest(interactive) || resume) return;
      if (e.pointerType === 'touch') {
        const position = { x: e.clientX, y: e.clientY };
        touchOrigin.current = position;
        press.current = setTimeout(() => setMenuPosition(position), 550);
      }
      if (!card.pinned && !context?.choosing) move(e);
    }}
    onPointerUp={cancelPress} onPointerCancel={cancelPress}
    onPointerMove={e => {
      const point = touchOrigin.current;
      if (point && Math.hypot(e.clientX - point.x, e.clientY - point.y) >= 4) cancelPress();
    }}
    onContextMenu={e => {
      if (!e.currentTarget.contains(e.target as Node) || (e.target as Element).closest(interactive) || resume) return;
      e.preventDefault(); e.stopPropagation();
      e.currentTarget.focus({ preventScroll: true });
      setMenuPosition({ x: e.clientX, y: e.clientY });
    }}
    onClick={e => {
      if (e.shiftKey || !e.currentTarget.contains(e.target as Node) || (e.target as Element).closest(interactive)) return;
      if (canEdit || context?.choosing) open();
      else if (!editing && !resume && e.detail <= 1) {
        e.currentTarget.focus({ preventScroll: true });
        a.select(id);
      }
    }}
    onDoubleClick={e => {
      if (!e.shiftKey && !context?.choosing && !canEdit && e.currentTarget.contains(e.target as Node) &&
          !(e.target as Element).closest(interactive)) open();
    }}>
    {!(editing && draft) && <header className="ws-card-head">
      <NodeAuthor source={source} card={card} />
      {usable && selected && !readOnly && !context?.choosing && !editing && !resume &&
        <div className="ws-node-actions" role="group" aria-label="选中节点操作">
          <button type="button" className="text-button" title="点击追问，拖到其他节点可一起提问，拖到草稿可加入上下文"
            onPointerDown={e => wire(e, source)} onClick={() => a.ask([source])}><GitBranchPlus />追问</button>
          <button type="button" className="icon-button is-compact" aria-label="更多节点操作" onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenuPosition({ x: rect.left, y: rect.bottom });
          }}><Ellipsis /></button>
        </div>}
      {available && !context?.choosing && !editing && !canEdit && <>
        {hasDiagram && <button type="button" className="icon-button is-compact" aria-label="查看图解"
          onClick={() => a.read(source, 'explain')}><Network /></button>}
        <button type="button" className="icon-button is-compact ws-expand" aria-label="打开节点详情"
          title="双击查看详情" onClick={open}><Maximize2 /></button>
      </>}
      {context?.choosing && source && <button type="button" className="icon-button is-compact ws-context-check" role="checkbox"
        aria-label={'作为上下文 ' + title} aria-checked={included}
        onClick={() => context.toggle(source)}>{included ? <Check /> : <Circle />}</button>}
    </header>}
    {items && items.length > 0 && <ActionMenu items={items} {...menuPosition!} className="ws-card-menu" label="节点操作"
      onClose={() => setMenuPosition(undefined)} />}
    {card.needsReview && <small role="status">部分材料已失效，请核对后发送。</small>}
    {card.conflictOf && <small role="status">已保留另一窗口中的原稿。</small>}
    {card.invalidated || source?.status === 'unavailable' ? <p role="status">来源不可用</p>
      : resume && card.requestId ? <ResumeConfirmation session={session} requestId={card.requestId}
          onClose={() => setResume(false)} onResumed={() => setResume(false)} />
      : editing && draft ? <BoardDraftEditor draft={card} accessRevision={accessRevision} actions={a} />
      : editing && note ? <>
          <textarea autoFocus className="ws-note" aria-label="笔记内容" value={card.text} onChange={e => a.patch(id, { text: e.target.value })} />
          <button type="button" className="text-button" onClick={a.done}>完成</button>
        </>
      : <>
          <div className="ws-turn">
            {!isExplanation && <div className="ws-question">{question || (draft ? '继续提问' : title)}</div>}
            {explanation && explanation.mode === 'diagram' && source?.status === 'complete'
              ? <DiagramThumbnail session={session} source={source} key={JSON.stringify([accessRevision, ref])} />
              : answer && answer !== question &&
              <div className="ws-answer">{answer}</div>}
            {draft && card.materials.length > 0 && <small>已选 {card.materials.length} 份上下文</small>}
          </div>
          {available && (isExplanation ? <RequestControls session={session} card={card} onResume={() => { a.locate(id); setResume(true); }}
            onRetry={explanation && explanation.latest ? retry : undefined} /> : host.renderControls?.(card))}
        </>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
