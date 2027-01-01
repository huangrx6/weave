import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, X } from 'lucide-react';
import { isComposingKey, restoreDismissedFocus } from '../../../shared/lib/keyboard-navigation';
import { SegmentedControl } from '../../../shared/settings/SegmentedControl';
import { DetailDialog, DetailHeader } from '../../../shared/ui/DetailDialog';
import { HintButton } from '../../../shared/ui/HintButton';
import { Select } from '../../../shared/ui/Select';
import type { SourceBody, SourceRef } from '../space/board-contract';
import { materialIssue, materialKey, toRef } from '../space/materials';
import { visiblePassages } from '../space/source-selection';
import { selectableRanges } from './compare-materials';
import { answerPassages, compareKey, readerOffsets, readerPair, readerRanges, visibleSources, type ReaderBinding } from './compare-reader';
import './styles/compare-reader.css';

type Side = 'A' | 'B';
type Position = { start: number; end: number; top: number };
type Props = {
  sources: SourceBody[];
  initialRef?: SourceRef;
  reveal?: { ref: SourceRef };
  readOnly?: boolean;
  onChoose(ref: SourceRef): void;
  onOpenSource?(ref: SourceRef): void;
  onLatest?(ref: SourceRef): void;
  onExit(): void;
};

const sides = [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }] as const;

function metadata(source: SourceBody & { snapshot?: { width: number; height: number; environment?: string } }) {
  if (source.status === 'unavailable') return '';
  // Snapshot labels come only from the supplied record. Never query the live workspace.
  const { author, batch, versionId, snapshot } = source;
  return [author, batch, versionId, snapshot && `${snapshot.width} × ${snapshot.height}`, snapshot?.environment]
    .filter(Boolean).join(' · ');
}

function option(source: SourceBody) {
  return { value: compareKey(source), label: source.status === 'unavailable' ? '来源已失效' : source.title,
    description: metadata(source) };
}

function SourcePreview({ source, onOpenSource, onClose }: Pick<Props, 'onOpenSource'> & {
  source: SourceBody; onClose(): void;
}) {
  return <DetailDialog label="来源预览" size="md" onClose={onClose}>{close => <>
    <DetailHeader title={source.title} onClose={close} closeLabel="关闭来源预览" />
    <div className="detail-body compare-source-preview" data-scroll tabIndex={0}>
      <div>{metadata(source)}</div>
      {visiblePassages(source).map(({ role, id, text, offset }) =>
        <p key={JSON.stringify([id, offset])}>{role === 'question' && <strong>原问题</strong>}{text}</p>)}
    </div>
    {onOpenSource && <footer className="detail-footer">
      <button type="button" className="secondary-button" onClick={() => { onClose(); onOpenSource(toRef(source)); }}>
        回到原文
      </button>
    </footer>}
  </>}</DetailDialog>;
}

// Chromium moves the caret without scrolling a read-only field. Measure the
// wrapped prefix at the field's actual width only on explicit navigation.
function revealStart(node: HTMLTextAreaElement, start: number) {
  if (!start) { node.scrollTop = 0; return; }
  const measure = node.cloneNode(false) as HTMLTextAreaElement;
  Object.assign(measure.style, { position: 'absolute', visibility: 'hidden', width: node.offsetWidth + 'px',
    height: '0', minHeight: '0' });
  measure.value = node.value.slice(0, start + 1);
  node.after(measure);
  const height = measure.scrollHeight;
  measure.remove();
  node.scrollTop = height - node.clientHeight / 3;
}

function SourceText({ source, side, positions, initialRef, reveal, onRevealed, onChoose, readOnly }: Pick<Props,
  'initialRef' | 'reveal' | 'onChoose' | 'readOnly'> & {
  source: SourceBody; side: Side; positions: Map<string, Position>; onRevealed(): void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const key = materialKey(source);
  const passages = useMemo(() => answerPassages(source), [source]);
  const text = useMemo(() => passages.map(block => block.text).join('\n'), [passages]);
  const [position, setPosition] = useState<Position>(() => {
    const saved = positions.get(key);
    if (saved) return saved;
    const initial = initialRef?.ranges && compareKey(initialRef) === compareKey(source)
      ? readerOffsets(source, initialRef.ranges, passages) : undefined;
    return { start: 0, end: 0, ...initial, top: 0 };
  });

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    // A swap mounts both new panes in one commit. Read after the old panes'
    // layout cleanups so neither side restores an earlier scroll position.
    const saved = positions.get(key) ?? position;
    node.setSelectionRange(saved.start, saved.end);
    if (positions.has(key)) node.scrollTop = saved.top;
    else revealStart(node, saved.start);
    setPosition(saved);
    return () => {
      positions.set(key, { start: node.selectionStart, end: node.selectionEnd, top: node.scrollTop });
    };
  }, [key, positions]);

  useLayoutEffect(() => {
    const node = field.current;
    if (!reveal || !node) return;
    const offsets = reveal.ref.ranges ? readerOffsets(source, reveal.ref.ranges, passages) : { start: 0, end: 0 };
    node.focus({ preventScroll: true });
    if (offsets) {
      node.setSelectionRange(offsets.start, offsets.end);
      revealStart(node, offsets.start);
      setPosition({ ...offsets, top: node.scrollTop });
    }
    onRevealed();
  }, [reveal]);

  const selected = position.end > position.start;
  const explicit = selected || !!source.ranges || source.blocks.some(block => block.role === 'question');
  const ranges = explicit ? readerRanges(source, selected ? position.start : 0, selected ? position.end : text.length, passages) : undefined;
  const issue = materialIssue(source) || ((explicit && !ranges) || !selectableRanges(source, ranges) ? '选段无效，请重新选择' : '');

  function remember(node: HTMLTextAreaElement) {
    setPosition({ start: node.selectionStart, end: node.selectionEnd, top: node.scrollTop });
  }

  if (!text.trim()) return <p role="status">{materialIssue(source) || '没有可对照的正文'}</p>;
  return <>
    <textarea aria-label={side + ' 的正文'} ref={field} readOnly value={text} spellCheck={false} data-scroll
      onSelect={event => remember(event.currentTarget)} onBlur={event => remember(event.currentTarget)} />
    <div className="compare-passage-actions">
      {issue && <span role="status">{issue}</span>}
      {!issue && selected && <span data-overflow-hint="">“{text.slice(position.start, position.end)}”</span>}
      {selected && <button type="button" className="text-button" onClick={() => {
        const node = field.current!;
        node.focus({ preventScroll: true });
        node.setSelectionRange(position.start, position.start);
        remember(node);
      }}>取消选段</button>}
      {!readOnly && <button type="button" className="secondary-button" disabled={!!issue}
        onClick={() => onChoose(toRef({ ...source, ranges }))}>
        {selected || source.ranges ? '加入选段' : source.kind === 'answer' ? '加入回答' : source.kind === 'note' ? '加入笔记' : '加入材料'}
      </button>}
    </div>
  </>;
}

export function CompareReader({ sources, initialRef, reveal, readOnly, onChoose, onOpenSource, onLatest, onExit }: Props) {
  const host = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, Position>());
  const [narrow, setNarrow] = useState(false);
  const [binding, setBinding] = useState<ReaderBinding>(() => ({ left: initialRef && compareKey(initialRef) }));
  const [target, setTarget] = useState<Props['reveal']>();
  const [previewKey, setPreview] = useState('');
  const [update, setUpdate] = useState<{ from: string; to: string }>();
  const pair = readerPair(sources, binding);
  const { left, right, active, candidates, ordered: all } = pair;
  const leftKey = left && compareKey(left), rightKey = right && compareKey(right);
  const preview = all.find(source => compareKey(source) === previewKey && source.status !== 'unavailable');

  useLayoutEffect(() => {
    const root = host.current!;
    const previous = document.activeElement as HTMLElement | null;
    const keyboard = document.documentElement.dataset.focusModality === 'keyboard';
    if (!root.contains(previous)) root.focus({ preventScroll: true });
    const measure = () => setNarrow(root.clientWidth < 660);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => {
      observer.disconnect();
      if (root.closest('.board-compare')?.contains(document.activeElement)) restoreDismissedFocus(previous, keyboard);
    };
  }, []);

  useLayoutEffect(() => {
    const root = host.current!.closest<HTMLElement>('.board-compare') ?? host.current!;
    function exit(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event) || preview) return;
      event.preventDefault();
      event.stopPropagation();
      onExit();
    }
    root.addEventListener('keydown', exit);
    return () => root.removeEventListener('keydown', exit);
  }, [preview, onExit]);

  useLayoutEffect(() => {
    const allowed = new Set(all.filter(source => source.status !== 'unavailable').map(materialKey));
    for (const key of positions.current.keys()) if (!allowed.has(key)) positions.current.delete(key);
    if (previewKey && !preview) setPreview('');
  }, [sources, previewKey, preview]);

  useLayoutEffect(() => {
    if (!reveal) return;
    const key = compareKey(reveal.ref);
    if (!all.some(source => compareKey(source) === key && source.status !== 'unavailable')) return;
    setBinding({ left: leftKey, right: key === leftKey ? rightKey : key, active: key === leftKey ? 'A' : 'B' });
    setTarget(reveal);
  }, [reveal]);

  useLayoutEffect(() => {
    if (!update || !all.some(source => compareKey(source) === update.to && source.status !== 'unavailable')) return;
    if (update.from === binding.left || update.from === leftKey) setBinding({ left: update.to, right: rightKey, active });
    if (update.from === binding.right || update.from === rightKey) setBinding({ left: leftKey, right: update.to, active });
    setUpdate(undefined);
  }, [sources, update]);

  return <section ref={host} className="compare-reader" tabIndex={-1} aria-label="并排对照">
    <header>
      <h2>并排对照</h2>
      {narrow && right && <SegmentedControl label="切换对照内容" value={active} options={sides}
        onChange={value => setBinding({ left: leftKey, right: rightKey, active: value })} />}
      {right && <HintButton className="icon-button" aria-label="交换左右"
        onClick={() => setBinding({ left: rightKey, right: leftKey, active })}><ArrowLeftRight aria-hidden /></HintButton>}
      <HintButton className="icon-button" aria-label="退出对照" hint="退出对照 · Esc" onClick={onExit}><X aria-hidden /></HintButton>
    </header>
    {!right && <p role="status">请选择两份不同的内容。</p>}
    <div className="compare-panes">
      {visibleSources(pair, narrow).map(source => {
        const side = source === left ? 'A' : 'B';
        const key = compareKey(source);
        const unavailable = source.status === 'unavailable';
        const latest = !unavailable && source.latestVersionId && source.latestVersionId !== source.versionId
          ? { roomId: source.roomId, sourceId: source.sourceId, versionId: source.latestVersionId } : undefined;
        const loaded = latest && all.find(item => compareKey(item) === compareKey(latest));
        return <article key={side} data-compare-side={side} aria-label={side + ' 的内容'}>
          <div className="compare-source-heading">
            {!narrow && <strong>{side}</strong>}
            {all.length > 2 ? <Select label={side === 'A' ? '重新固定 A' : '切换候选 B'} value={key}
              options={(side === 'A' ? all : candidates).map(option)}
              onChange={next => setBinding(side === 'A'
                ? { left: next, right: next === rightKey ? leftKey : rightKey, active: side }
                : { left: leftKey, right: next, active: side })} />
              : <h3 data-overflow-hint="">{option(source).label}</h3>}
            {!unavailable && <button type="button" className="text-button" onClick={() => setPreview(key)}>查看原文</button>}
          </div>
          {unavailable ? <p role="status">原文已删除或查看权限已失效，相关选段已清除。</p> : <>
            <div className="compare-source-meta">
              <span data-overflow-hint="">{metadata(source)}</span>
              {latest && <button type="button" className="text-button"
                disabled={loaded ? loaded === left || loaded === right || loaded.status === 'unavailable' : !onLatest}
                onClick={() => {
                  setBinding({ left: leftKey, right: rightKey, active });
                  setUpdate({ from: key, to: compareKey(latest) });
                  if (!loaded) onLatest?.(latest);
                }}>有新版</button>}
            </div>
            <SourceText key={materialKey(source)} source={source} side={side} positions={positions.current}
              reveal={target && compareKey(target.ref) === key ? target : undefined} onRevealed={() => setTarget(undefined)}
              initialRef={initialRef} readOnly={readOnly} onChoose={onChoose} />
          </>}
        </article>;
      })}
    </div>
    {preview && <SourcePreview source={preview} onOpenSource={onOpenSource} onClose={() => setPreview('')} />}
  </section>;
}
