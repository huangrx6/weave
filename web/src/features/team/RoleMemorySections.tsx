import { useId, useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  ChevronDown, Inbox, ListChecks,
  MessagesSquare, Search, Smile, UserRound, Users, X,
} from 'lucide-react';
import type { RoleMemoryItem, RoleMemorySection, RoleMemoryView } from '../../types/role-memory';
import type { RoleSpace } from '../../types/role-spaces';
import { isComposingKey, menuFocusIndex } from '../../shared/lib/keyboard-navigation';
import { MemoryIcon } from '../../shared/ui/studio-icons';
import '../../shared/styles/settings-segments.css';
import '../../shared/styles/settings-tabs.css';
import { memorySource } from './role-memory-view';
import { ROLE_DOCUMENTS } from './role-documents';

export type MemoryTab = RoleMemorySection | 'references';
const projectSections: readonly MemoryTab[] = ['project', 'team', 'tasks', 'pending'];
const icons = { soul: Smile, user: UserRound, project: MemoryIcon, team: Users, tasks: ListChecks, pending: Inbox, references: MessagesSquare };
const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });

export function MemoryNavigation({ tab, counts, referenceLabel, onSelect, embedded }: {
  tab: MemoryTab;
  counts: Partial<Record<MemoryTab, number>>;
  referenceLabel?: string;
  embedded?: boolean;
  onSelect: (next: MemoryTab) => void;
}) {
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (embedded) return;
    nav.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [embedded, tab]);
  function link(key: MemoryTab) {
    const Icon = icons[key];
    const label = key === 'references' ? referenceLabel : key === 'pending' ? '待确认' : ROLE_DOCUMENTS[key].title;
    return <button key={key} type="button" aria-pressed={tab === key} data-section={key}
      tabIndex={embedded ? (tab === key ? 0 : -1) : undefined}
      onClick={() => { if (!embedded || key !== tab) onSelect(key); }}>
      <Icon aria-hidden />
      {label}
      {counts[key] !== undefined && (!embedded || counts[key] > 0) &&
        <span data-highlight={key === 'pending' && Boolean(counts[key])}>{counts[key]}</span>}
    </button>;
  }
  if (embedded) {
    const active = projectSections.indexOf(tab);
    return <nav className="settings-tabs role-memory-switch" aria-label="记忆分类"
      style={{ '--active-tab': active } as CSSProperties}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event.nativeEvent)) return;
        const key = event.key === 'ArrowLeft' ? 'ArrowUp' : event.key === 'ArrowRight' ? 'ArrowDown' : event.key;
        let next = menuFocusIndex(key, active, projectSections.length, true);
        if (next === null) return;
        const buttons = event.currentTarget.querySelectorAll('button');
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const column = buttons[active].offsetLeft;
          const otherRow = Array.from(buttons).findIndex((button, index) => index !== active && button.offsetLeft === column);
          if (otherRow >= 0) next = otherRow;
        }
        event.preventDefault();
        event.stopPropagation();
        buttons[next]?.focus();
        if (next !== active) onSelect(projectSections[next]);
      }}>
      {projectSections.map(link)}
    </nav>;
  }
  return <nav ref={nav} className="role-memory-tabs" aria-label="记忆分类">
    {referenceLabel && link('references')}
    <h3>随 Bot 使用</h3>
    {link('soul')}
    {link('user')}
    <h3>按项目查看</h3>
    {projectSections.map(link)}
  </nav>;
}

export function MemorySearch({ query, count, onChange, tasks }: {
  query: string; count: number; onChange: (value: string) => void; tasks: boolean;
}) {
  const search = useRef<HTMLInputElement>(null);
  return <div className="search-field agent-list-search">
    <Search aria-hidden />
    <input ref={search} role="searchbox" aria-label={tasks ? '搜索工作空间和任务' : '搜索记忆'}
      autoComplete="off" spellCheck={false} placeholder={tasks ? '搜索空间或任务…' : '搜索记忆…'}
      value={query} onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key === 'Enter') event.preventDefault();
        if (query && event.key === 'Escape') {
          event.preventDefault();
          onChange('');
        }
      }} />
    {query && <button type="button" className="icon-button" aria-label="清空搜索" onClick={() => {
      onChange('');
      search.current?.focus();
    }}><X aria-hidden /></button>}
    <span className="sr-only" role="status">{query.trim() ? '当前分类找到 ' + count + ' 项' : ''}</span>
  </div>;
}

export function ProfileDocument({ tab, profile, editable }: {
  tab: 'soul' | 'user'; profile: RoleMemoryView['profile']; editable: boolean;
}) {
  if (!profile) return <div className="role-memory-empty" role="status">选择已创建的 Bot 后可查看资料</div>;
  const fields = tab === 'soul'
    ? [['性格与表达', profile.personality], ['工作方式', profile.instructions]]
    : [['用户偏好', profile.memory]];
  return <>
    {fields.map(([label, text]) => <section key={label} className="role-memory-profile">
      {tab === 'soul' && <h4>{label}</h4>}
      {text.trim() ? <p>{text}</p> : <span>尚未填写{label}</span>}
    </section>)}
    {!editable && <p className="role-memory-hint">可在「编辑 Bot」中修改。</p>}
  </>;
}

export function SpaceProgress({ spaces, names, searching }: {
  spaces: readonly RoleSpace[]; names: Map<string, string>; searching: boolean;
}) {
  return <>{spaces.map(space => {
    const context = [names.get(space.projectKey), space.manager ? '项目经理' : '成员',
      (searching ? '显示 ' : '') + space.tasks.length + ' 项任务'].filter(Boolean).join(' · ');
    const header = <>
      <h4 title={space.title}>{space.title}</h4>
      <span className="role-memory-space-context" title={context}>{context}</span>
      <span>{space.state}</span>
    </>;
    if (!space.tasks.length) return <article key={space.roomId} className="role-memory-space">{header}</article>;
    return <details key={space.roomId} className="role-memory-space" open>
      <summary>{header}<ChevronDown aria-hidden /></summary>
      <ul>{space.tasks.map(task => <li key={task.id}><span>{task.title}</span><span>{task.state}</span></li>)}</ul>
    </details>;
  })}</>;
}

export function EmptyDocument({ tab, query, canAdd }: {
  tab: 'project' | 'team' | 'pending' | 'tasks' | 'references';
  query: string;
  canAdd: boolean;
}) {
  if (tab === 'references') return null;
  const searching = Boolean(query.trim());
  const Icon = searching ? Search : icons[tab];
  const text = searching ? '没有匹配的内容' : {
    project: canAdd ? '暂无项目经验' : '添加项目后可记录经验',
    team: canAdd ? '暂无团队共识' : '添加项目后可记录共识',
    pending: '暂无待确认的建议',
    tasks: '尚未加入工作空间',
  }[tab];
  return <div className="role-memory-empty" role={searching ? undefined : 'status'}>
    <Icon aria-hidden />{text}
  </div>;
}

export function MemoryEntry({ item, previous, superseded, project, busy, onReview, onLocate, onEdit, onAccept, onForget }: {
  item: RoleMemoryItem;
  previous?: RoleMemoryItem;
  superseded: boolean;
  project?: string;
  busy: boolean;
  onReview: () => void;
  onLocate?: () => void;
  onEdit: () => void;
  onAccept: () => void;
  onForget: () => void;
}) {
  const previewId = useId();
  const pending = item.status === 'pending';
  const source = memorySource(item);
  const updated = new Date(item.updatedAt).toLocaleString();
  const status = item.readOnly ? '团队提供 · 只读' : item.shared ? (pending ? '待共享' : '已共享') : '';
  return <article className="role-memory-item dialog-list-row">
    <button type="button" className="role-memory-summary dialog-row-title" {...{ popovertarget: previewId }}
      aria-description="查看全文和来源" data-overflow-hint="" data-hint-text="">{item.text}</button>
    <div id={previewId} {...{ popover: 'auto' }} className="role-memory-preview">
      <p>{item.text}</p>
      {previous && <div className="role-memory-previous">将替换{previous.shared ? '团队共识' : '项目经验'}<p>{previous.text}</p></div>}
      <div>{[project || item.project, source, updated].join(' · ')}</div>
    </div>
    {project && <span className="role-memory-project dialog-row-meta" title={project}>{project}</span>}
    {status && <span className="role-memory-visibility">{status}</span>}
    {superseded && <button type="button" className="role-memory-review" title="此条已停用，查看更正建议"
      onClick={onReview}>已停用</button>}
    <time title={updated}>{shortDate.format(item.updatedAt)}</time>
    {!item.readOnly && <div className="dialog-row-actions">
      {onLocate && <button type="button" className="role-memory-source" title={'查看原文 · ' + source}
        onClick={onLocate}>原文</button>}
      {!item.redacted && <button type="button" disabled={busy} onClick={onEdit}>编辑</button>}
      {pending ? <>
        <button type="button" disabled={busy} onClick={onForget}>忽略</button>
        {!item.redacted && <button type="button" className="is-emphasized" disabled={busy}
          onClick={item.replaces || item.shared ? onEdit : onAccept}>
          {item.replaces ? '确认替换' : '记住'}
        </button>}
      </> : <button type="button" className="is-danger-hover" disabled={busy} onClick={onForget}>忘记</button>}
    </div>}
  </article>;
}
