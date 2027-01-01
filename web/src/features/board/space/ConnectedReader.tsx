import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ReplyMarkdown } from '../../conversation/transcript/ReplyMarkdown';
import { ReaderSimulation } from '../reader/ReaderSimulation';
import { readSelection } from '../reader/selection';
import { sourceKey } from '../reader/material';
import type { BoardSession } from './board-session';
import type { BoardCard, SourceBody, SourceRef } from './board-contract';
import { toRef } from './materials';
import { readerSource } from './source-reader';
import { ResumeConfirmation } from './ResumeConfirmation';
import { RequestControls } from './RequestControls';
import '../reader/styles/reader.css';

type Props = {
  session: BoardSession;
  body: SourceBody;
  onResumed: (ref: SourceRef) => void;
  card?: BoardCard;
};

// Keep the selected occurrence, including disjoint visible Markdown spans.
// A renderer mismatch must never broaden an excerpt to the entire answer.
export function selectedReaderSource(root: HTMLElement, body: SourceBody, range: Range) {
  const reader = readerSource(body);
  const selected = readSelection(root, reader.document, range);
  if (!selected) return;
  try { return reader.resolve(selected); }
  catch { return; }
}

// The host supplies exactly one authorized version. Related turns, follow-ups
// and explanations are independent nodes on the canvas.
export function ConnectedReader({ session, body, card, onResumed }: Props) {
  const { readOnly, explanations } = useSyncExternalStore(session.subscribe, session.snapshot);
  const [resume, setResume] = useState<string>();
  const { document: source } = useMemo(() => readerSource(body), [body]);
  const key = sourceKey(source);
  const view = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const mode = card?.requestId && explanations.find(row => row.requestId === card.requestId)?.mode;
  useLayoutEffect(() => {
    const frame = view.current!;
    frame.focus({ preventScroll: true });
    frame.scrollTop = 0;
    follow.current = true;
    setResume(undefined);
  }, [key]);
  useLayoutEffect(() => {
    if (!source.streaming || !follow.current) return;
    const frame = view.current!;
    frame.scrollTop = frame.scrollHeight;
  }, [source]);

  return <section className="board-reader" aria-label="问答内容">
    <div className="reader-view" tabIndex={-1} ref={view} onScroll={e => {
      const frame = e.currentTarget;
      follow.current = frame.scrollTop + frame.clientHeight >= frame.scrollHeight - 4;
    }}>
      <article>
        {source.question && <div className="reader-question"><p>{source.question}</p></div>}
        {mode === 'simulation' && body.status === 'complete'
          ? <ReaderSimulation key={key} text={source.blocks.map(block => block.markdown ?? block.text).join('\n')} />
          : source.blocks.map(block =>
            <div key={block.blockId} className="reader-block t2-msg-markdown"
              data-reader-source={key} data-reader-block={block.blockId} data-reader-answer>
              {block.markdown !== undefined
                ? <ReplyMarkdown streaming={source.streaming && !block.stable}>{block.markdown}</ReplyMarkdown>
                : <div className="reader-plain">{block.text}</div>}
            </div>)}
        {!source.blocks.length && !source.question && body.status === 'complete' &&
          <span role="status">这段内容已不可用。</span>}
      </article>
    </div>
    {card?.kind === 'answer' && card.requestId && (resume === card.requestId && !readOnly
      ? <ResumeConfirmation key={resume} session={session} requestId={resume} onClose={() => setResume(undefined)}
          onResumed={id => {
            setResume(undefined);
            const next = session.snapshot().doc.cards.find(c => c.requestId === id);
            if (next?.source) onResumed(toRef(next.source));
          }} />
      : <RequestControls session={session} card={card} onResume={() => setResume(card.requestId)} />)}
  </section>;
}
