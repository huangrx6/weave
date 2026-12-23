import { InkOutline } from './BoardMarks';
import { useState } from 'react';
import { Markdown } from '../../shared/markdown/Markdown';
import type { BlockProps } from 'weave-board';
import { CircleAlert, CircleCheck, CircleX, CodeXml, Copy, Info, StickyNote, WrapText } from 'lucide-react';
import './styles/board-block-content.css';

const noticeIcons = { info: Info, success: CircleCheck, warning: CircleAlert, error: CircleX, neutral: StickyNote };
type NoticeProps = { variant?: keyof typeof noticeIcons | 'danger'; title?: string; description?: string; visible?: unknown };

function Notice({ variant, title, description, plain }: NoticeProps & { plain?: boolean }) {
  const tone = variant === 'danger' ? 'error'
    : variant && Object.hasOwn(noticeIcons, variant) ? variant : 'neutral';
  const Icon = noticeIcons[tone];
  if (!title && !description) return null;
  return <aside className="answer-notice" data-tone={tone}>
    <Icon className="notice-sign" aria-hidden="true" />
    <div className="notice-copy">
      {title && <strong>{title}</strong>}
      {description && (plain ? <span>{description}</span> : <Markdown>{description}</Markdown>)}
    </div>
  </aside>;
}

export function BoardCallout(input: BlockProps<NoticeProps>) {
  if (input.props.visible === false) return null;
  return <Notice {...input.props} />;
}

export function BoardTextCallout({ props }: BlockProps<NoticeProps>) {
  return <Notice {...props} plain />;
}

export function BoardCode({ props }: BlockProps<{ language?: string; codeString?: string }>) {
  const [wrap, setWrap] = useState(true);
  const [copied, setCopied] = useState(false);
  const language = props.language || 'text';
  if (typeof props.codeString !== 'string') return null;
  return <section className="answer-code" data-wrap={wrap}>
    <header>
      <CodeXml aria-hidden="true" /><span>{language}</span>
      <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        {wrap && <InkOutline shape="button" />}<WrapText aria-hidden="true" />自动换行
      </button>
      <button type="button" aria-label={copied ? '已复制' : '复制代码'} className="wbd-copy"
        onClick={async () => {
          try { await navigator.clipboard.writeText(props.codeString || ''); setCopied(true); }
          catch { setCopied(false); }
        }}>{copied ? <CircleCheck /> : <Copy />}</button>
    </header>
    <pre><code>{props.codeString}</code></pre>
  </section>;
}
