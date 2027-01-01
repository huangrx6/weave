import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  ArrowLeft, ArrowUpRight, ArrowUpToLine, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Clock3, FileCode2,
  GitMerge, Layers, Maximize2, MessageSquare, RotateCcw,
} from 'lucide-react';
import { Disclosure } from '../../shared/ui/useDisclosure';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import { stripMarkdownPreview } from '../../shared/markdown/markdown-preview';
import type { TeamGroupMember, TeamGroupSnapshot, TeamThread, TeamThreadDetail } from '../../types/team';
import { GroupResultReader, ResultFiles } from './GroupResultReader';
import { TeamBotAvatar } from './TeamBotAvatar';
import { hasReviewDraft, type ReviewSession } from './useReviewSession';
import { reviewMemberNote, reviewQueue, type reviewSections, type ResultDecision } from './group-review';
import type { TeamParticipants } from './member-identity';

export type ReviewNavigation = {
  members: TeamThread[];
  people: TeamParticipants;
  session: ReviewSession;
  onMember: (id: string) => void;
  onSelect: (id: string, file?: string, returnForChanges?: boolean) => void;
};

type ReviewMode = 'index' | 'read' | 'summaries' | 'from-summary' | 'focused';

type MemberProps = Pick<ReviewNavigation, 'onMember' | 'onSelect'> & {
  item: TeamGroupMember;
  member?: TeamThread;
  name?: string;
  hasDraft?: boolean;
};

function PendingMember({ item, member, name, onMember, onSelect, label }: MemberProps & { label?: string }) {
  const Icon = item.state === 'blocked' ? CircleAlert : Clock3;
  const note = reviewMemberNote(item, member);
  const showName = name && !note.includes('「' + name + '」');
  return <li className="group-member group-pending" data-state={item.state}>
    {label && <h3><Icon aria-hidden size={15} />{label}</h3>}
    <button type="button" className="group-member-main" disabled={!member}
      title={'查看详情 · ' + item.title} onClick={() => onSelect(item.id)}>
      <span className="group-member-copy">
        <span className="group-task-name">{item.title}</span>
        <span className="group-member-note">{showName && <span>{name} · </span>}<span>{note}</span></span>
      </span>
    </button>
    {member && <button type="button" className="group-link" aria-label={'打开对话 · ' + (name || item.title)} onClick={() => onMember(item.id)}>
      打开对话<ArrowUpRight size={14} aria-hidden />
    </button>}
  </li>;
}

type ResultProps = MemberProps & {
  position: number;
  onRead: () => void;
};

function resultPresentation({ item, member, hasDraft, position }: ResultProps) {
  const accepted = item.state === 'merged' || item.state === 'result' && member?.internalSubstate === 'accepted';
  const label = item.state === 'merged' ? '已合入' : accepted ? '已收下' : hasDraft ? '草稿' : item.files.length ? item.files.length + ' 个文件' : '';
  const marker = <span className="group-order" aria-hidden>
    {accepted ? <CheckCircle2 size={15} className="group-accepted" />
      : item.files.length ? <FileCode2 size={15} /> : String(position).padStart(2, '0')}
  </span>;
  const outcome = label && <span className="group-outcome" data-draft={hasDraft || undefined}>{label}</span>;
  return { marker, outcome };
}

function SummaryRow(props: ResultProps & {
  expanded: boolean;
  onToggle: () => void;
}) {
  const { item, member, name, onMember, onSelect, expanded, onToggle, onRead } = props;
  const { marker, outcome } = resultPresentation(props);
  const id = useId();
  const summary = member?.resultEnvelope?.summary?.trim();
  const snippet = stripMarkdownPreview(summary);
  const criteria = member?.acceptanceCriteria?.trim();
  return <li className="group-member group-submitted" data-state={item.state}>
    <button type="button" className="group-member-main" aria-expanded={expanded} aria-controls={id} onClick={onToggle}>
      {marker}
      <span className="group-member-copy">
        <span className="group-task-name">{item.title}</span>
        {!expanded && snippet && snippet !== item.title && <span className="group-snippet">{snippet}</span>}
      </span>
      <span className="group-assignment">
        {name && <span className="group-assignee" title={name}>{name}</span>}
        {outcome}
      </span>
      <ChevronDown className="group-chevron" size={14} aria-hidden />
    </button>
    <Disclosure id={id} open={expanded}>
      <div className="group-result-body">
        {summary && <p>{summary}</p>}
        {criteria && criteria !== summary && criteria !== item.title &&
          <p className="group-criteria"><span>验收条件</span>{criteria}</p>}
        <ResultFiles item={item} member={member} onSelect={onSelect} />
        {!member ? <p>该成员已移除</p> : <div className="group-member-links">
          <button type="button" className="group-link" onClick={onRead}>
            阅读全文<ChevronRight size={13} aria-hidden />
          </button>
          <button type="button" className="group-link" aria-label={'打开对话 · ' + (name || item.title)} onClick={() => onMember(item.id)}>
            <MessageSquare size={13} aria-hidden />打开对话
          </button>
        </div>}
      </div>
    </Disclosure>
  </li>;
}

function IntegrationNotice({ snapshot, message, locked, onBuild }: {
  snapshot: TeamGroupSnapshot; message: string; locked: boolean; onBuild: () => void;
}) {
  const { status, sha } = snapshot;
  const available = status === 'available';
  const stale = status === 'stale';
  const merged = status === 'merged';
  const title = available ? '可以集成' : stale ? '版本已失效' : merged ? '已整组合入' : '';
  if (!title && !message) return null;
  const Icon = merged ? GitMerge : available && !message ? Layers : CircleAlert;
  return <div className="group-notice" data-warning={stale || !!message && !merged || undefined}>
    <Icon size={17} aria-hidden />
    <div>
      {title && <strong>{title}</strong>}
      {sha && <code title={sha}>{sha.slice(0, 10)}</code>}
      <p>{message || (available ? '在独立工作树中汇集代码变更，验证通过后再确认合入。'
        : stale ? '请重新生成集成版本并验证。' : '所有改动已合入本地分支。')}</p>
    </div>
    {(available || stale) && <button type="button" className="primary-button" disabled={locked} onClick={onBuild}>
      {stale ? <RotateCcw size={14} aria-hidden /> : <Layers size={14} aria-hidden />}
      {stale ? '重新生成集成版本' : '生成集成版本'}
    </button>}
  </div>;
}

function ReaderIdentity({ reader, avatarId, name, title }: {
  reader: RefObject<HTMLElement | null>; avatarId?: string; name?: string; title: string;
}) {
  const [pastTitle, setPastTitle] = useState(false);
  useEffect(() => {
    const paper = reader.current?.querySelector('.group-paper');
    const heading = paper?.querySelector('h3');
    if (!paper || !heading) return;
    const observer = new IntersectionObserver(([entry]) => {
      setPastTitle(!entry.isIntersecting && paper.scrollTop > 0);
    }, { root: paper });
    observer.observe(heading);
    return () => observer.disconnect();
  }, [reader]);

  function jumpToStart() {
    const paper = reader.current?.querySelector<HTMLElement>('.group-paper');
    paper?.scrollTo(0, 0);
    paper?.focus({ preventScroll: true });
  }

  return <div className="group-identity" data-scrolled={pastTitle || undefined}>
    <TeamBotAvatar id={avatarId} name={name} className="t2-avatar-sm" />
    <span className="group-reader-name" title={name}>{name}</span>
    {pastTitle && <button type="button" aria-label="回到报告开头" title={'回到报告开头 · ' + title} onClick={jumpToStart}>
      <span>{title}</span><ArrowUpToLine size={13} aria-hidden />
    </button>}
  </div>;
}

function ResultRow(props: ResultProps & { compact: boolean; current: boolean }) {
  const { item, member, name, compact, current, onRead } = props;
  const { marker, outcome } = resultPresentation(props);
  const preview = compact && stripMarkdownPreview(member?.resultEnvelope?.summary);
  return <li className="group-member group-index-item" data-state={item.state}>
    <button type="button" className="group-member-main" aria-current={current || undefined} onClick={onRead}
      title={item.title}>
      {marker}
      <span className="group-member-copy">
        <span className="group-task-name">{item.title}</span>
        {preview && preview !== item.title && <span className="group-snippet">{preview}</span>}
        <span className="group-byline">
          <span className="group-assignee">{name || '成员已移除'}</span>
          {outcome}
        </span>
      </span>
      {compact && <ChevronRight size={14} aria-hidden />}
    </button>
  </li>;
}

export function GroupReviewOverview({ snapshot, sections, members, people, session, onMember, onSelect, locked,
  onBuild, onDecide, reportVersion, deciding }: ReviewNavigation & {
  snapshot: TeamGroupSnapshot;
  sections: ReturnType<typeof reviewSections>;
  locked: boolean;
  deciding: boolean;
  reportVersion: number;
  onBuild: () => void;
  onDecide: (detail: TeamThreadDetail, decision: ResultDecision) => Promise<boolean>;
}) {
  const { blocked, waiting, submitted: all, message } = sections;
  const { selected, select, drafts, positions, edit } = session;
  const [pendingOnly, setPendingOnly] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [compact, setCompact] = useState(true);
  const [mode, setMode] = useState<ReviewMode>('index');
  const summaryTop = useRef(0);
  const overview = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const byId = new Map(members.map(member => [member.id, member]));
  const { items: submitted, index, canFilter, filtered, pendingCount } = reviewQueue(all, byId, selected, pendingOnly);
  const current = submitted[index];
  const author = current && byId.get(current.id);
  const summaries = mode === 'summaries' && submitted.length > 1;
  const fromSummary = mode === 'from-summary' && submitted.length > 1;
  const solo = !!current && (mode === 'focused' || mode === 'from-summary' || (compact && mode === 'read'));
  const focused = solo && !compact;
  const split = !compact && !summaries && !solo && !!current;
  const props = (item: TeamGroupMember) => ({
    item, member: byId.get(item.id), name: people.get(item.id)?.name, onMember, onSelect,
    hasDraft: item.state === 'result' && byId.get(item.id)?.displayState === 'ready' && hasReviewDraft(drafts.get(item.id)),
  });
  const allOpen = submitted.every(item => expanded.includes(item.id));
  const onlyText = all.every(item => item.state === 'result');
  const complete = onlyText && all.length > 0 && !blocked.length && !waiting.length &&
    all.every(item => byId.get(item.id)?.internalSubstate === 'accepted');

  // Pin the first visible report before a waiting worker can enter ahead of it.
  useLayoutEffect(() => {
    if (current && selected !== current.id) select(current.id);
    if (!canFilter) setPendingOnly(false);
    if (!current) setMode('index');
  }, [current?.id, selected, select, canFilter]);

  // Observe the available work area, which also changes when either sidebar opens.
  useLayoutEffect(() => {
    const node = overview.current!;
    const measure = () => setCompact(node.clientWidth < 840);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (solo) {
      // At either end the pressed pager button becomes disabled. Keep Escape
      // scoped to this reader without taking focus from an active editor.
      if (!overview.current?.contains(document.activeElement) || document.activeElement?.matches(':disabled')) {
        back.current?.focus({ preventScroll: true });
      }
      overview.current?.scrollTo(0, 0);
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      if (summaries) overview.current?.scrollTo(0, summaryTop.current);
      const row = list.current?.children[index];
      row?.querySelector('button')?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
  }, [solo, current?.id]);

  function read(id: string) {
    select(id);
    if (summaries) {
      summaryTop.current = overview.current?.scrollTop ?? 0;
      setMode('from-summary');
    } else if (!solo) setMode('read');
  }

  function move(to: number, focus = false) {
    const item = submitted[to];
    if (!item) return;
    read(item.id);
    const row = list.current?.children[to]?.querySelector('button');
    if (focus) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  }

  function handleKey(event: KeyboardEvent<HTMLUListElement>) {
    if (!split || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    const position = Array.from(event.currentTarget.children).findIndex(row => row.contains(target));
    const to = { ArrowUp: position - 1, ArrowDown: position + 1, Home: 0, End: submitted.length - 1 };
    if (!Object.hasOwn(to, event.key)) return;
    event.preventDefault();
    move(to[event.key as keyof typeof to], true);
  }

  function showList() {
    restoreFocus.current = true;
    setMode(fromSummary ? 'summaries' : 'index');
  }

  return <div className="group-overview" ref={overview} data-scroll data-split={split || undefined}
    data-solo={solo || undefined} data-focused={focused || undefined} onKeyDown={event => {
      if (solo && event.key === 'Escape' && !event.defaultPrevented && !isComposingKey(event.nativeEvent)) {
        event.preventDefault();
        showList();
      }
    }}>
    <div className="group-overview-inner">
      {!solo && <IntegrationNotice snapshot={snapshot} message={message} locked={locked} onBuild={onBuild} />}
      <div className="group-results">
        {!solo && <div className="group-rail" data-scroll>
          {!snapshot.members.length && !message && <p className="group-empty" role="status">暂无成员任务</p>}
          {[{ label: '待处理', items: blocked }, { label: '进行中', items: waiting }].map(({ label, items }) => {
            if (!items.length) return null;
            const rows = <ul>{items.map(item => <PendingMember key={item.id} {...props(item)}
              label={items.length === 1 ? label : undefined} />)}</ul>;
            return <section className="group-section" data-blocked={items === blocked || undefined} aria-label={label} key={label}>
              {items === waiting && items.length > 2 && !!all.length
                ? <details className="group-running"><summary>{label} · {items.length} 项<ChevronDown size={14} aria-hidden /></summary>
                    {rows}</details>
                : <>{items.length > 1 && <h3>{label}<span>{items.length}</span></h3>}{rows}</>}
            </section>;
          })}
          {current && <section className="group-section group-index" aria-label="成员结果">
            <div className="group-section-head">
              {canFilter ? <div className="group-filter" role="group" aria-label="筛选成员结果">
                <button type="button" aria-pressed={!filtered} onClick={() => setPendingOnly(false)}>
                  全部<span>{all.length}</span>
                </button>
                <button type="button" aria-pressed={filtered} title="只看待收下的文字结果" onClick={() => setPendingOnly(true)}>
                  待收下<span>{pendingCount}</span>
                </button>
              </div> : <h3>{complete ? '已全部收下' : onlyText ? '文字结果' : '成员结果'}<span>{all.length}</span></h3>}
              {submitted.length > 1 && <button type="button" className="group-link" onClick={() => {
                if (summaries && allOpen) { setMode('index'); setExpanded([]); }
                else { setMode('summaries'); setExpanded(submitted.map(item => item.id)); }
              }}>
                {summaries && allOpen ? '全部收起' : '全部展开'}
              </button>}
            </div>
            <ul ref={list} onKeyDown={handleKey}>
              {submitted.map((item, i) => {
                const row = { ...props(item), position: i + 1, onRead: () => read(item.id) };
                return summaries
                  ? <SummaryRow key={item.id} {...row} expanded={expanded.includes(item.id)} onToggle={() => setExpanded(ids =>
                      ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])} />
                  : <ResultRow key={item.id} {...row} compact={compact} current={split && item.id === current.id} />;
              })}
            </ul>
          </section>}
        </div>}
        {(solo || split) && <section className="group-reader" aria-label="阅读结果" ref={reader}>
          <div className="group-reader-bar">
            {solo && <button type="button" className="group-link" ref={back} onClick={showList}>
              <ArrowLeft size={14} aria-hidden />{fromSummary ? '返回摘要' : focused ? '退出专注' : '返回列表'}
            </button>}
            {author && <ReaderIdentity key={current.id} reader={reader} avatarId={people.get(current.id)?.avatarId}
              name={people.get(current.id)?.name} title={current.title} />}
            <div className="group-pager">
              {submitted.length > 1 && <>
              <button type="button" className="icon-button" aria-label="上一项" title="上一项" disabled={!index}
                onClick={() => move(index - 1)}><ChevronLeft aria-hidden /></button>
              <span aria-live="polite">{index + 1} / {submitted.length}</span>
              <button type="button" className="icon-button" aria-label="下一项" title="下一项" disabled={index === submitted.length - 1}
                onClick={() => move(index + 1)}><ChevronRight aria-hidden /></button>
              </>}
              {split && <button type="button" className="icon-button group-focus" title="专注阅读" aria-label="专注阅读"
                onClick={() => setMode('focused')}><Maximize2 aria-hidden /></button>}
            </div>
          </div>
          {author
            ? <GroupResultReader key={current.id} {...props(current)} member={author}
                snapshot={snapshot} onDecide={onDecide} reportVersion={reportVersion} deciding={deciding}
                locked={locked} draft={current.state === 'result' ? drafts.get(current.id) : undefined} positions={positions} focused={focused}
                setDraft={value => edit(current.id, value)} />
            : <p className="group-empty">该成员已移除，请刷新验收信息。</p>}
        </section>}
      </div>
    </div>
  </div>;
}
