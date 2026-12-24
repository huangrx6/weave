import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, FileDiff, GitCompare } from 'lucide-react';
import { FileKindIcon } from '../../shared/files/FileKindIcon';
import { FileName } from '../../shared/files/PathLabel';
import { DiffView } from '../../shared/ui/DiffView';
import type { TeamThreadDiffFile, TeamThreadEvent } from '../../types/team';
import { currentDiffPaths, turnFileChanges, type TurnFileChange } from './thread-turn-changes';
import './styles/thread-turn-changes.css';

const PREVIEW_LIMIT = 3;

type Props = {
  event: TeamThreadEvent;
  cwd: string;
  onOpenFile?: (path: string, cwd?: string) => void;
  diffFiles?: TeamThreadDiffFile[];
  onOpenDiff?: (path: string) => void;
};

function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="turn-file-counts" title="按本轮工具返回的补丁累计">
      {added > 0 && <span className="is-added">+{added}</span>}
      {removed > 0 && <span className="is-removed">−{removed}</span>}
    </span>
  );
}

function TurnFileRow({ file, openFile, openDiff }: {
  file: TurnFileChange;
  openFile?: () => void;
  openDiff?: () => void;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const separator = file.path.lastIndexOf('/');
  const hasPatch = file.patches.length > 0;
  const action = hasPatch ? () => setExpanded(value => !value) : openFile || openDiff;
  const label = hasPatch ? (expanded ? '收起本轮补丁' : '查看本轮补丁') : openFile ? '打开文件' : '查看当前差异';
  const contents = (
    <>
      <FileKindIcon path={file.path} />
      <span className="turn-file-label">
        <FileName keepTail name={file.path.slice(separator + 1)} />
        {separator > 0 && <span className="turn-file-directory"><bdi dir="ltr">{file.path.slice(0, separator)}</bdi></span>}
      </span>
      {file.completeCounts ? <ChangeCounts added={file.added} removed={file.removed} />
        : <span className="turn-file-edits">{file.edits} 次编辑</span>}
      {hasPatch ? (expanded ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />)
        : openFile ? <ArrowUpRight size={15} aria-hidden /> : openDiff ? <GitCompare size={14} aria-hidden /> : null}
    </>
  );
  const stats = file.completeCounts ? `累计新增 ${file.added} 行，删除 ${file.removed} 行` : `${file.edits} 次编辑`;
  return (
    <li>
      <div className="turn-file-row">
        {action ? (
          <button type="button" className="turn-file-main" title={`${label} · ${file.path}`}
            aria-label={`${label} ${file.path}，${stats}`} aria-expanded={hasPatch ? expanded : undefined}
            aria-controls={hasPatch && expanded ? id : undefined} onClick={action}>
            {contents}
          </button>
        ) : <div className="turn-file-main" title={file.path}>{contents}</div>}
        {openDiff && (hasPatch || openFile) && (
          <button type="button" className="turn-file-link" title="查看当前差异" aria-label={`查看当前差异 ${file.path}`} onClick={openDiff}>
            <GitCompare size={14} aria-hidden />
          </button>
        )}
        {openFile && hasPatch && (
          <button type="button" className="turn-file-link" title="打开文件" aria-label={`打开文件 ${file.path}`} onClick={openFile}>
            <ArrowUpRight size={15} aria-hidden />
          </button>
        )}
      </div>
      {expanded && hasPatch && (
        <div className="turn-file-patches" id={id} tabIndex={0} role="region" aria-label={`${file.path} 本轮补丁`} data-scroll>
          {file.patches.length < file.edits && <p>共编辑 {file.edits} 次，记录了 {file.patches.length} 份补丁</p>}
          {file.patches.map((patch, index) => <DiffView key={index} file={patch} embedded responsive />)}
        </div>
      )}
    </li>
  );
}

export function ThreadTurnChanges({ event, cwd, diffFiles, onOpenFile, onOpenDiff }: Props) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const files = useMemo(() => turnFileChanges(event, cwd), [event, cwd]);
  const needsDiff = Boolean(files.length && onOpenDiff);
  const findDiff = useMemo(() => needsDiff && diffFiles
    ? currentDiffPaths(diffFiles, cwd) : undefined, [needsDiff, diffFiles, cwd]);
  if (!files.length) return null;
  const extra = files.length - PREVIEW_LIMIT;
  const showTotal = files.length > 1 && files.every(file => file.completeCounts);
  return (
    <section className="thread-turn-changes" aria-label="本轮改动">
      <div className="turn-file-heading">
        <FileDiff size={15} aria-hidden />
        <strong>本轮改动</strong>
        <span>{files.length} 个文件</span>
        {showTotal && <span className="turn-file-total">累计
          <ChangeCounts added={files.reduce((n, file) => n + file.added, 0)}
            removed={files.reduce((n, file) => n + file.removed, 0)} />
        </span>}
      </div>
      <ul id={listId}>
        {(expanded ? files : files.slice(0, PREVIEW_LIMIT)).map(file => {
          const diffPath = findDiff?.(file.path);
          return <TurnFileRow key={file.path} file={file}
            openFile={onOpenFile && (() => onOpenFile(file.path, cwd))}
            openDiff={diffPath && onOpenDiff ? () => onOpenDiff(diffPath) : undefined} />;
        })}
      </ul>
      {extra > 0 && (
        <button type="button" className="turn-file-more" aria-expanded={expanded} aria-controls={listId}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
          {expanded ? '收起' : `展开其余 ${extra} 个文件`}
        </button>
      )}
    </section>
  );
}
