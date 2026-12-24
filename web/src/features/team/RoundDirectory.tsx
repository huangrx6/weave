import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileDiff, GitFork, ListChecks, Search, X } from 'lucide-react';
import { RoundSections } from './RoundSections';
import { useModalDialog } from '../../shared/ui/useModalDialog';
import { matchRound, roundSummary, type RoundSummary } from './round-index';
import type { projectRounds, RoundContext } from './thread-rounds';
import './styles/round-directory.css';

type Props = {
  transcript: ReturnType<typeof projectRounds>;
  cwd: string;
  context: RoundContext;
  reading: string;
  onVisit: (id: string, needle?: string, section?: string) => void;
  onClose: () => void;
  onChapter?: () => void;
};

export function RoundFacts({ entry }: { entry: RoundSummary }) {
  return <>
    {!!entry.tasks.length && <span title="已完成任务 / 全部任务"><ListChecks />{entry.done}/{entry.tasks.length}</span>}
    {!!entry.files.length && <span title={entry.files.join('\n')}><FileDiff />{entry.files.length}</span>}
  </>;
}

export function RoundDirectory({ transcript, cwd, context, reading, onVisit, onClose, onChapter }: Props) {
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'all' | 'files' | 'tasks'>('all');
  const list = useRef<HTMLDivElement>(null);
  const entries = useMemo(() => {
    const numbers = new Map(transcript.rounds.map((r, i) => [r.id, i + 1]));
    return transcript.rounds.map((r, i) => {
      const parent = r.parentId && numbers.get(r.parentId);
      const refs = r.contextAnswerIds?.flatMap(id => {
        const source = transcript.byId.get(id);
        return source ? [numbers.get(source.id)!] : [];
      });
      return { round: r, number: i + 1, parent, refs, entry: roundSummary(r, cwd) };
    });
  }, [transcript, cwd]);
  const results = entries.flatMap(item => {
    if (scope !== 'all' && !item.entry[scope].length) return [];
    const found = matchRound(item.entry, item.number, search);
    return found ? [{ ...item, ...found }] : [];
  });

  useLayoutEffect(() => {
    const host = list.current;
    if (!host) return;
    if (search || scope !== 'all') { host.scrollTop = 0; return; }
    const active = host.querySelector<HTMLElement>('[aria-current="location"]');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [reading, search, scope]);

  return <nav className="round-directory" aria-label="轮次目录"
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      const buttons = Array.from(list.current!.querySelectorAll('button'));
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      const fromInput = event.target instanceof HTMLInputElement;
      if (event.key === 'Escape') {
        if (search) setSearch('');
        else onClose();
      } else if (event.key === 'Enter' && fromInput) buttons[0]?.click();
      else if (event.key === 'ArrowDown' && (fromInput || index >= 0)) buttons[index + 1]?.focus();
      else if (event.key === 'ArrowUp' && index >= 0) {
        if (index) buttons[index - 1].focus();
        else event.currentTarget.querySelector('input')?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }}>
    <header><strong>轮次目录</strong><span>{results.length}</span>
      <button type="button" aria-label="关闭轮次目录" title="关闭轮次目录" onClick={onClose}><X /></button>
    </header>
    <label><Search /><input type="search" aria-label="查找轮次" placeholder="查找问题、回答、文件或 #编号"
      value={search} onChange={e => setSearch(e.target.value)} /></label>
    {entries.some(e => e.entry.tasks.length || e.entry.files.length) &&
      <div className="round-directory-filters" role="group" aria-label="筛选轮次">
        {(['all', 'files', 'tasks'] as const).map(key => (
          <button key={key} type="button" aria-pressed={scope === key} onClick={() => setScope(key)}
            disabled={key !== 'all' && !entries.some(e => e.entry[key].length) && scope !== key}>
            {{ all: '全部', files: '有改动', tasks: '有任务' }[key]}
          </button>
        ))}
      </div>}
    <div className="round-directory-list" ref={list}>
      {!results.length && <p>没有匹配的轮次</p>}
      {results.map(({round, number, parent, refs, entry, source, detail}) => {
        const selected = round.id === reading;
        const included = round.turnId && context.included.has(round.turnId);
        const label = refs ? refs.length ? '引用 ' + (refs.length <= 3 ? refs.map(n => '#' + n).join('、') : refs.length + ' 轮') : '未带历史'
          : parent && parent !== number - 1 ? '从 #' + parent + ' 分支' : '';
        const section = source === 'file' || scope === 'files' && !search ? '.thread-turn-changes'
          : source === 'task' || scope === 'tasks' && !search ? '.turn-todo-card' : undefined;
        const body = section || source === 'answer';
        return <Fragment key={round.id}><button type="button" data-number={number} aria-current={selected ? 'location' : undefined}
          onClick={() => onVisit(entry.pending?.id || (body && round.turnId) || round.id,
            source === 'answer' ? search : undefined, section)}>
          <span className="directory-meta">
            <b data-included={Boolean(included)} title={included ? '在下一轮上下文中' : '未选入下一轮上下文'}>#{number}</b>
            {label && <span><GitFork />{label}</span>}
            {entry.tone !== 'answered' && <span className="round-state" data-status={entry.tone}>{entry.status}</span>}
            <i /><RoundFacts entry={entry} />
          </span>
          <strong title={entry.title}>{entry.title}</strong>
          {detail && <small title={detail}>{detail}</small>}
        </button>
          {selected && !search && scope === 'all' && round.status === 'answered' && round.turnId &&
            <RoundSections turnId={round.turnId} onJump={onChapter} />}
        </Fragment>;
      })}
    </div>
  </nav>;
}

export function RoundDirectoryDialog(props: Props) {
  const { dialogRef, dismiss, onKeyDown } = useModalDialog();
  const close = () => void dismiss(props.onClose);
  return createPortal(<dialog ref={dialogRef} className="round-directory-dialog" aria-label="浏览轮次"
    onKeyDown={onKeyDown} onCancel={e => { e.preventDefault(); close(); }}>
    <RoundDirectory {...props} onClose={close} onChapter={close} onVisit={(...args) => {
      void dismiss(() => { props.onClose(); props.onVisit(...args); });
    }} />
  </dialog>, document.body);
}
