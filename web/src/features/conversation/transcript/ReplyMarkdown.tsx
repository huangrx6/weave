import { useContext, useMemo } from 'react';
import { Markdown } from '../../../shared/markdown/Markdown';
import { MarkdownCodeDisclosure, MarkdownMentions } from '../../../shared/markdown/markdown-actions';
import { replyCodeDisclosure } from './reply-code-disclosure';

export function ReplyMarkdown({ children, streaming, deliveryRecord }: {
  children: string;
  streaming?: boolean;
  deliveryRecord?: boolean;
}) {
  const mentions = useContext(MarkdownMentions);
  const { labels, summary } = useMemo(() => replyCodeDisclosure(children, !!deliveryRecord && !streaming),
    [children, deliveryRecord, streaming]);
  return <MarkdownCodeDisclosure.Provider value={labels}>
    {summary && <div className="markdown markdown-plain">{summary}</div>}
    <Markdown streaming={streaming} mentionNames={mentions?.names}>{children}</Markdown>
  </MarkdownCodeDisclosure.Provider>;
}
