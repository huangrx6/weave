import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { X } from 'lucide-react';
import { ConversationOutline } from './ConversationOutline';
import { guideTarget, hasGuideTarget, type GuideAnchor, type GuideLocateResult,
  type GuideRow, type GuideTarget } from './guide-model';
import { useGuideReading } from './guide-reading';
import './styles/conversation-guide.css';

export type ConversationGuideProps = {
  scopeKey: string;
  active: boolean;
  feedRef: RefObject<HTMLElement>;
  rows: readonly GuideRow[];
  anchor: GuideAnchor;
  /** Resolve the event in this feed, pausing follow mode before scrolling.
   * Recheck signal after loading a branch and before moving the viewport. */
  onLocate: (target: GuideTarget, signal: AbortSignal) => GuideLocateResult | Promise<GuideLocateResult>;
};

type Request = { controller: AbortController; target: GuideTarget };
type Failure = 'missing' | { retry: GuideTarget };

// Scope changes discard all transient content, even when the next member
// has the same name, local event IDs, or a request finishing out of order.
export function ConversationGuide(props: ConversationGuideProps) {
  return <ScopedGuide key={props.scopeKey} {...props} />;
}

function ScopedGuide({
  scopeKey, active, feedRef, rows, onLocate, anchor,
}: ConversationGuideProps) {
  const request = useRef<Request>();
  const [failure, setFailure] = useState<Failure>();
  const [missing, setMissing] = useState<ReadonlySet<string>>(() => new Set());
  const rail = useMemo(() => rows.filter(row => row.inScope !== false && row.fields.length && !missing.has(row.id)),
    [rows, missing]);
  const current = useGuideReading(active, feedRef, rail, anchor);

  useLayoutEffect(() => {
    if (!active) {
      setFailure(undefined);
    }
    return () => {
      request.current?.controller.abort();
      request.current = undefined;
    };
  }, [active]);

  useLayoutEffect(() => {
    const target = request.current?.target;
    if (target && !hasGuideTarget(rows, target)) {
      request.current?.controller.abort();
      request.current = undefined;
      setFailure('missing');
    }
    if (!rows.length) {
      setFailure(undefined);
      setMissing(new Set());
    }
  }, [rows]);

  async function visit(target: GuideTarget) {
    if (!active || target.scopeKey !== scopeKey) return;
    if (!hasGuideTarget(rail, target)) { setFailure('missing'); return; }
    const controller = new AbortController();
    request.current?.controller.abort();
    request.current = { controller, target };
    setFailure(undefined);
    let result: GuideLocateResult;
    try {
      result = await onLocate(target, controller.signal);
    } catch {
      result = 'failed';
    }
    if (controller.signal.aborted) return;
    request.current = undefined;
    if (result === 'missing') {
      setMissing(ids => new Set(ids).add(target.rowId));
      setFailure('missing');
    } else if (result !== 'located') {
      setFailure({ retry: target });
    }
  }

  if (!active || !rows.length) return null;
  const feedback = failure && <div className="guide-feedback" role="alert">
    {failure === 'missing' ? '原文已失效' : <>原文加载失败
      <button type="button" className="dialog-text-action" onClick={() => void visit(failure.retry)}>重试</button></>}
    <button type="button" className="icon-button is-compact" aria-label="关闭提示" onClick={() => setFailure(undefined)}><X aria-hidden /></button>
  </div>;
  return <>
    {rail.length > 0 && <ConversationOutline items={rail} activeIndex={Math.max(0, rail.findIndex(row => row.id === current))}
      onMissing={() => setFailure('missing')}
      onJump={index => {
        const row = rail[index];
        if (row) void visit(guideTarget(scopeKey, { row, field: row.fields[0] }));
      }} />}
    {feedback}
  </>;
}
