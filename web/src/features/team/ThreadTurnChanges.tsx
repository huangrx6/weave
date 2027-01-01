import { useId, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronRight, CodeXml, GitCompare } from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { DiffView } from '../../shared/ui/DiffView';
import type { TeamThreadDiffFile, TeamThreadEvent } from '../../types/team';
import { ChangeCounts, ChangeFileLabel, ReplyFileChanges } from '../conversation/diff-and-trace/ReplyFileChanges';
import { currentDiffPaths, turnFileChanges, type TurnFileChange } from './thread-turn-changes';
import './styles/thread-turn-changes.css';

type Props = {
  event: TeamThreadEvent;
  cwd: string;
  onOpenFile?: (path: string, cwd?: string) => void;
  diffFiles?: TeamThreadDiffFile[];
  onOpenDiff?: (path: string) => void;
  onOpenInStudio?: (path: string, patch: string) => void;
};

function TurnFileRow({ file, openFile, openDiff, onOpenInStudio }: {
  file: TurnFileChange;
  openFile?: () => void;
  openDiff?: () => void;
  onOpenInStudio?: Props['onOpenInStudio'];
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const latest = file.patches.at(-1);
  const hasPatch = !!latest;
  const action = hasPatch ? () => setExpanded(value => !value) : openFile || openDiff;
  const label = hasPatch ? (expanded ? '收起本轮补丁' : '查看本轮补丁') : openFile ? '打开文件' : '查看当前差异';
  const contents = (
    <>
      <ChangeFileLabel path={file.path} />
      {file.completeCounts ? <ChangeCounts added={file.added} removed={file.removed} />
        : <small>{file.edits} 次编辑</small>}
      {hasPatch ? <ChevronRight size={14} aria-hidden />
        : openFile ? <ArrowUpRight size={15} aria-hidden /> : openDiff ? <GitCompare size={14} aria-hidden /> : null}
    </>
  );
  const stats = file.completeCounts ? `累计新增 ${file.added} 行，删除 ${file.removed} 行` : `${file.edits} 次编辑`;
  return (
    <>
      <div className="turn-file-row">
        {action ? (
          <button type="button" className="turn-file-main file-change-item is-openable" title={`${label} · ${file.path}`}
            aria-label={`${label} ${file.path}，${stats}`} aria-expanded={hasPatch ? expanded : undefined}
            aria-controls={hasPatch ? id : undefined} onClick={action}>
            {contents}
          </button>
        ) : <div className="turn-file-main file-change-item" title={file.path}>{contents}</div>}
        {openDiff && (hasPatch || openFile) && (
          <button type="button" className="reply-card-icon-action" title="查看当前差异" aria-label={`查看当前差异 ${file.path}`} onClick={openDiff}>
            <GitCompare size={14} aria-hidden />
          </button>
        )}
        {openFile && hasPatch && (
          <button type="button" className="reply-card-icon-action" title="打开文件" aria-label={`打开文件 ${file.path}`} onClick={openFile}>
            <ArrowUpRight size={15} aria-hidden />
          </button>
        )}
      </div>
      {latest && <Disclosure open={expanded} id={id}>{() => <>
        <div className="turn-file-patches" tabIndex={0} role="region" aria-label={`${file.path} 本轮补丁`} data-scroll>
          {file.patches.length < file.edits && <p>共编辑 {file.edits} 次，记录了 {file.patches.length} 份补丁</p>}
          {file.patches.map((patch, index) => <DiffView key={index} file={patch} embedded responsive />)}
        </div>
        {onOpenInStudio && (
          <button type="button" className="reply-card-action" aria-label={`在开发中打开 ${file.path}`}
            onClick={() => onOpenInStudio(file.path, latest.truncated ? '' : latest.patch ?? '')}>
            <CodeXml size={14} aria-hidden />在开发中打开
          </button>
        )}
      </>}</Disclosure>}
    </>
  );
}

export function ThreadTurnChanges({ event, cwd, diffFiles, onOpenFile, onOpenDiff, onOpenInStudio }: Props) {
  const files = useMemo(() => turnFileChanges(event, cwd), [event, cwd]);
  const needsDiff = Boolean(files.length && onOpenDiff);
  const findDiff = useMemo(() => needsDiff && diffFiles
    ? currentDiffPaths(diffFiles, cwd) : undefined, [needsDiff, diffFiles, cwd]);
  if (!files.length) return null;
  const renderRow = (file: TurnFileChange) => {
    const diffPath = findDiff?.(file.path);
    return <TurnFileRow file={file} onOpenInStudio={onOpenInStudio}
      openFile={onOpenFile && (() => onOpenFile(file.path, cwd))}
      openDiff={diffPath && onOpenDiff ? () => onOpenDiff(diffPath) : undefined} />;
  };
  const showTotal = files.length > 1 && files.every(file => file.completeCounts);
  return <ReplyFileChanges className="thread-turn-changes" label="本轮改动" hint="按本轮工具返回的补丁累计"
    files={files} renderFile={renderRow}
    total={showTotal && <span className="turn-file-total">累计
      <ChangeCounts added={files.reduce((n, file) => n + file.added, 0)}
        removed={files.reduce((n, file) => n + file.removed, 0)} />
    </span>} />;
}
