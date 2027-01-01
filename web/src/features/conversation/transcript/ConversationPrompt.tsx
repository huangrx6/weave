import { Fragment, type ReactNode } from 'react';
import { Markdown } from '../../../shared/markdown/Markdown';
import { Accordion } from '../../../shared/ui/Accordion';
import { ReferenceChip } from '../composer/ReferenceChip';
import type { TextSegment } from '../composer/references';
import { MessageDisclosure } from './MessageDisclosure';

type PromptProps = {
  text: string;
  segments: TextSegment[];
  format: 'plain' | 'markdown';
  className?: string;
  prefix?: ReactNode;
};

/** Fold just the text. Attachments remain accessible and the sender owns editing and copying. */
export function ConversationPrompt({ className, children, ...body }: PromptProps & { children?: ReactNode }) {
  if (!body.prefix && !body.text.trim()) return null;
  return <div className={`conversation-prompt ${className ?? ''}`.trim()}>
    <PromptBody {...body} />
    {children}
  </div>;
}

export function PromptBody({ text, segments, format, prefix }: Omit<PromptProps, 'className'>) {
  const markdown = format === 'markdown' && !segments.some(segment => segment.kind === 'reference');
  const content = markdown ? <Markdown>{text}</Markdown> : segments.map((segment, index) => {
    if (segment.kind === 'reference') {
      const { reference } = segment;
      return <Fragment key={index}>
        <ReferenceChip reference={reference} />
        {reference.kind === 'skill' && reference.body && <Accordion className="ref-skill-body" summary="技能内容" compact>
          <pre>{reference.body}</pre>
        </Accordion>}
      </Fragment>;
    }
    const before = segments[index - 1];
    const gap = before?.kind === 'reference' && !before.reference.body && /^[\p{L}\p{N}]/u.test(segment.text) ? ' ' : '';
    return <span key={index}>{gap + segment.text}</span>;
  });
  // Keep addressing metadata outside the text targeted by excerpts and search.
  if (prefix) return <MessageDisclosure text={text} contentClass="addressed-prompt">
    {prefix}{text && ' '}<span className="user-text">{content}</span>
  </MessageDisclosure>;
  return <MessageDisclosure text={text} contentClass={markdown ? 't2-msg-user-text-inner' : 'user-text'}>
    {content}
  </MessageDisclosure>;
}
