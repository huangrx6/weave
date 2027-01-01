import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { FileKindIcon } from '../../../shared/files/FileKindIcon';
import { FileName } from '../../../shared/files/PathLabel';
import { ReplyCard, ReplyCardHeader, ReplyCardMark } from '../../../shared/ui/ReplyCard';
import { Disclosure } from '../../../shared/ui/useDisclosure';
import '../styles/file-change-summary.css';

const PREVIEW_COUNT = 3;

export function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return <span className="file-change-counts" aria-label={`增加 ${added} 行，删除 ${removed} 行`}>
    <span>+{added}</span><span>−{removed}</span>
  </span>;
}

export function ChangeFileLabel({ path, label = path }: { path: string; label?: string }) {
  const separator = Math.max(label.lastIndexOf('/'), label.lastIndexOf('\\'));
  return <>
    <FileKindIcon path={path} className="reply-card-row-icon" />
    <span className="file-change-path">
      <FileName keepTail name={label.slice(separator + 1)} />
      {separator > 0 && <span className="file-change-directory"><bdi dir="ltr">{label.slice(0, separator)}</bdi></span>}
    </span>
  </>;
}

// A thread records individual tool patches. A saved turn can instead have a Git
// snapshot. The caller owns the totals and actions appropriate to that source.
export function ReplyFileChanges<T extends { path: string }>({
  className = '', label, hint, files, renderFile, total, actions, children,
}: {
  className?: string;
  label: string;
  hint: string;
  files: T[];
  renderFile: (file: T) => ReactNode;
  total?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const moreId = useId();
  const extra = files.length - PREVIEW_COUNT;
  const list = (items: T[]) => <ul>{items.map(file => <li key={file.path}>{renderFile(file)}</li>)}</ul>;
  return <ReplyCard as="section" className={`file-change-summary ${className}`.trim()} aria-label={label}>
    <ReplyCardHeader icon={<ReplyCardMark name="changes" />} actions={actions}>
      <span className="file-change-heading" title={hint}>
        <span>{files.length} 个文件变更</span>{total}
      </span>
    </ReplyCardHeader>
    <div className="reply-card-body file-change-list">
      {list(files.slice(0, PREVIEW_COUNT))}
      {extra > 0 && <>
        <Disclosure open={expanded} id={moreId}>{() => list(files.slice(PREVIEW_COUNT))}</Disclosure>
        <button type="button" className="file-change-more turn-file-more"
          aria-expanded={expanded} aria-controls={moreId} onClick={() => setExpanded(value => !value)}>
          {expanded ? '收起' : `展开其余 ${extra} 个文件`}
          <ChevronDown aria-hidden />
        </button>
      </>}
    </div>
    {children}
  </ReplyCard>;
}
