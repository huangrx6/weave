import { Bot, Folder, Laptop, Server } from 'lucide-react';
import { formatRelativeTime } from '../lib/relative-time';
import { HintPath } from './HintText';

// Keep the original title as a native fallback. Only the active row gets a card.
export const previewAttributes = [
  'data-hint-heading', 'data-hint-updated', 'data-hint-meta', 'data-hint-summary',
  'data-hint-project', 'data-hint-path', 'data-hint-host', 'data-hint-engine',
];

export function HintPreview({ anchor, text }: { anchor: HTMLElement; text: string }) {
  const {
    hintHeading: heading, hintUpdated, hintMeta, hintSummary: summary,
    hintProject: project, hintPath, hintHost: host, hintEngine: engine,
  } = anchor.dataset;
  const meta = hintMeta || formatRelativeTime(Number(hintUpdated));
  const path = hintPath !== undefined;
  const HostIcon = host === 'remote' ? Server : Laptop;
  return <span className="hint-preview">
    <span className="hint-preview-copy">
      <span className="hint-preview-header">
        <strong>{heading}</strong>
        {meta && <span className="hint-preview-meta">{meta}</span>}
      </span>
      {summary && summary !== heading && <span className="hint-preview-summary">{summary}</span>}
    </span>
    {(project || path || host || engine) && <span className="hint-preview-details">
      {(project || path) && <span><Folder aria-hidden="true" />{path ? <HintPath text={text} /> : project}</span>}
      {host && <span><HostIcon aria-hidden="true" />{host === 'remote' ? '远程' : '本地'}</span>}
      {engine && <span><Bot aria-hidden="true" />{engine}</span>}
    </span>}
  </span>;
}
