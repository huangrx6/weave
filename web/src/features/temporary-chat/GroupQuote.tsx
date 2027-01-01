import { useId, useMemo } from 'react';
import { ArrowUpLeft, X } from 'lucide-react';
import type { ChatQuote } from '../../types/chat-types';
import { guideMarkdownText } from '../conversation/outline/guide-markdown';
import './styles/group-quote.css';

export function GroupQuote({ quote, onLocate, onRemove }: {
  quote: ChatQuote;
  onLocate?: () => void;
  onRemove?: () => void;
}) {
  const id = useId();
  const author = quote.speakerId ? quote.speakerName || '房间成员' : '你';
  const text = useMemo(() => quote.speakerId ? guideMarkdownText(quote.text) || quote.text : quote.text, [quote.speakerId, quote.text]);
  const preview = <span className="chat-group-quote-body" id={id}>
    <span className="chat-group-quote-name" data-hint-text="" dir="auto">{author}</span>
    <span className="chat-group-quote-text" data-hint-text="" dir="auto">{text}</span>
  </span>;
  return <div className="chat-group-quote">
    {onLocate
      ? <button className="chat-group-quote-source" type="button" aria-label="查看原文" aria-describedby={id}
          data-overflow-hint="" title="查看原文" onClick={onLocate}>
          {preview}{!onRemove && <ArrowUpLeft aria-hidden />}
        </button>
      : <div className="chat-group-quote-source" data-overflow-hint="fields">{preview}</div>}
    {onRemove && <button className="icon-button is-compact" type="button" aria-label="取消引用" title="取消引用"
      onClick={onRemove}><X aria-hidden /></button>}
  </div>;
}
