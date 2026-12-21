import { Fragment, useId, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react';
import { FileKindIcon, FolderKindIcon } from '../../shared/files/FileKindIcon';
import { FileName } from '../../shared/files/PathLabel';
import { InkMark } from './BoardMarks';
import type { TeamThreadDiffFile } from '../../types/team';
import { summarizeLiveBoardProgress, type ReadingToolActivity } from './board-reading';

const PREVIEW_LIMIT = 6;

export type BoardChanges = {
  targets: { path: string; label: string }[];
  files: TeamThreadDiffFile[];
  reviewPaths?: ReadonlySet<string>;
  open: (path?: string) => void;
};

export function BoardAnswerFiles({ changes, tools, preview, targets = [], onOpenFile }: {
  targets?: { path: string; label: string }[];
  onOpenFile?: (path: string) => void;
  changes?: BoardChanges;
  tools: ReadingToolActivity[];
  preview: boolean;
}) {
  const [all, showAll] = useState(false);
  const [folder, setFolder] = useState('');
  const gridId = useId();
  const files = changes?.files || [];
  const grouped = files.length > 0;
  const base = grouped && targets.some(t => t.path.startsWith(folder)) ? folder : '';
  const byPath = new Map(files.map(f => [f.path, f]));
  const entries = new Map<string, { file?: TeamThreadDiffFile; count: number; path?: string; label?: string }>();
  for (const target of targets) {
    if (!target.path.startsWith(base)) continue;
    const path = target.path.slice(base.length);
    const slash = grouped ? path.indexOf('/') : -1;
    if (slash < 0) {
      entries.set(path, { ...target, label: grouped ? path : target.label, file: byPath.get(target.path), count: 1 });
    } else {
      const folder = path.slice(0, slash);
      entries.set(folder, { count: (entries.get(folder)?.count || 0) + 1 });
    }
  }
  if (!base) {
    const linked = new Set(targets.map(item => item.path.split('/').at(-1)));
    // Older traces may have only a display name. Never guess a path for them.
    const { modifiedFiles, readFiles } = summarizeLiveBoardProgress(tools);
    for (const name of [...modifiedFiles, ...readFiles]) {
      if (!linked.has(name)) entries.set('label:' + name, { label: name, count: 1 });
    }
  }
  if (!entries.size) return null;
  const parts = base.split('/').filter(Boolean);
  const counts = (['added', 'modified', 'deleted'] as const).map(status => {
    const count = files.filter(f => f.status === status).length;
    return count ? { added: '新增', modified: '修改', deleted: '删除' }[status] + ' ' + count : '';
  }).filter(Boolean);
  const visible = [...entries.entries()].sort(([, a], [, b]) => Number(!!a.label) - Number(!!b.label));
  const remaining = visible.length - PREVIEW_LIMIT;
  const collapsible = preview && remaining > 0;
  return <section className="answer-files" aria-label="本轮涉及的文件">
    <header><strong><InkMark kind="underline">涉及的文件</InkMark></strong>
      {!grouped && <span className="answer-file-count">{visible.length}</span>}
      {grouped && <span>本轮编辑文件的当前差异 · {counts.join(' · ')}</span>}
      {(grouped || collapsible) && <div className="answer-file-actions">
        {changes && grouped && <button type="button" onClick={() => changes.open(files[0].path)}>查看变更</button>}
        {collapsible && <button type="button" onClick={() => showAll(v => !v)}
          aria-expanded={all} aria-controls={gridId}>
          {all ? '收起' : `展开其余 ${remaining} 项`}<ChevronDown aria-hidden="true" />
        </button>}
      </div>}
    </header>
    {files.length > 0 && (!preview || base) && <nav aria-label="改动文件路径">
      <button type="button" onClick={() => setFolder('')}>全部文件</button>
      {parts.map((part, index) => <button type="button" key={index}
        onClick={() => setFolder(parts.slice(0, index + 1).join('/') + '/')}>
        <ChevronRight size={12} />{part}
      </button>)}
    </nav>}
    <div className="answer-file-grid" id={gridId}>
      {visible.slice(0, collapsible && !all ? PREVIEW_LIMIT : undefined).map(([name, { file, count, label, path }]) => {
        const directory = !label;
        const icon = directory ? <FolderKindIcon path={base + name} expanded={false} /> : <FileKindIcon path={path || label} />;
        const parts = (label || name).split(/(?<=[./_-])(?=.)/);
        const body = <>{icon}{preview && label && (file || Array.from(label).length > 28)
          ? <FileName keepTail name={label} />
          : <span>{parts.map((part, i) =>
            <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</span>}{directory && <small>{count}</small>}
          {file && <small data-change={file.status}>{({ added: '新增', modified: '修改', deleted: '删除' })[file.status]}</small>}</>;
        if (file && changes) return <button key={name} type="button" title={file.path} aria-label={'查看变更 ' + file.path}
          onClick={() => changes.open(file.path)}>{body}</button>;
        if (path && onOpenFile) return <button key={name} type="button" title={path} aria-label={'查看文件 ' + path}
          onClick={() => onOpenFile(path)}>{body}<ArrowUpRight aria-hidden="true" /></button>;
        if (!directory) return <div key={name} title={path || label}>{body}</div>;
        return <button key={name} type="button" title={name} onClick={() => setFolder(base + name + '/')}>{body}</button>;
      })}
    </div>
  </section>;
}
