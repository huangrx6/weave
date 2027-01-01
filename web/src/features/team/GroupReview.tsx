import {
  ArrowLeft, CheckCheck, CheckCircle2, CircleAlert, FileCode2, GitMerge,
  RefreshCw, Sparkles, Square, Undo2,
} from 'lucide-react';
import { BranchIcon } from '../../shared/ui/studio-icons';
import { useMemo, useState } from 'react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { DiffView } from '../../shared/ui/DiffView';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import type { TeamGroupMember, TeamGroupSnapshot, TeamThread, TeamThreadDiff } from '../../types/team';
import { TeamChangedFileRow } from './TeamChangedFileRow';
import { TeamBotAvatar } from './TeamBotAvatar';
import { canMergeGroup, reviewSections } from './group-review';
import { GroupReviewOverview, type ReviewNavigation } from './GroupReviewOverview';
import { formatDurationMs, splitUnifiedPatchByFile } from './team-display';
import { hasReviewDraft } from './useReviewSession';
import { useGroupReview } from './useGroupReview';
import './styles/group-review.css';

type Props = ReviewNavigation & {
  thread: TeamThread;
  onChanged: () => void;
  onBack: () => void;
};

function SubmissionProgress({ submitted, total }: { submitted: number; total: number }) {
  return <div className="group-count" role="status">
    {submitted === total
      ? <CheckCircle2 className="group-meter" aria-hidden />
      : <svg className="group-meter" aria-hidden viewBox="0 0 18 18" fill="none" strokeWidth="2">
          <circle cx="9" cy="9" r="7" stroke="var(--border)" />
          <circle cx="9" cy="9" r="7" stroke="currentColor" pathLength="100" transform="rotate(-90 9 9)"
            strokeDasharray={`${100 * submitted / total} 100`} />
        </svg>}
    <span>{submitted} / {total} 已提交</span>
  </div>;
}

function memberStatus(member: TeamGroupMember): string {
  switch (member.state) {
    case 'code': return member.files.length + ' 个文件';
    case 'result': return '文字结果';
    case 'waiting': return '等待完成';
    case 'blocked': return '需要处理';
    case 'merged': return '已合入';
  }
}

// A combined patch has its own line numbers. Keep it read-only and direct
// member-specific feedback to the originating thread, never the lead's checkout.
function GroupDiff({ diff, sources, activePath, select, onSelect }: Pick<Props, 'onSelect'> & {
  diff: TeamThreadDiff;
  sources: TeamGroupMember[];
  activePath: string;
  select: (path: string) => void;
}) {
  const patches = useMemo(() => splitUnifiedPatchByFile(diff.patch), [diff.patch]);
  const file = diff.files.find(f => f.path === activePath);
  return <div className="t2-diff-shell group-diff">
    <div className="t2-diff-layout">
      <aside className="t2-diff-files" aria-label="整组变更文件">
        <div className="t2-diff-files-head">
          <strong>变更文件 · {diff.changedFiles}</strong>
          <span className="t2-diff-viewer-stats">
            <span className="t2-diff-add">+{diff.totalAdded}</span>
            <span className="t2-diff-del">−{diff.totalRemoved}</span>
          </span>
        </div>
        <div className="t2-diff-files-list" data-scroll>
          {diff.files.map(item => <TeamChangedFileRow key={item.path} file={item} selected={item.path === activePath} onSelect={select} />)}
        </div>
      </aside>
      <div className="t2-diff-viewer">
        <div className="t2-diff-viewer-head">
          <div className="t2-diff-viewer-file">
            <FileCode2 size={14} />
            <code title={activePath} className="t2-diff-viewer-path">{activePath}</code>
          </div>
          <Select className="group-file-picker" label="选择变更文件" value={activePath} onChange={select}
            options={diff.files.map(f => ({ value: f.path, label: f.path }))} />
          {!!sources.length && <div className="group-sources">
            <span>来自</span>
            {sources.map(source => <button type="button" key={source.id}
              title={'查看成员变更 · ' + source.title} onClick={() => onSelect(source.id, activePath)}>
              {source.title}
            </button>)}
          </div>}
        </div>
        <div className="t2-diff-viewer-body">
          {file && <DiffView key={file.path} embedded responsive file={{ ...file, label: file.path,
            patch: file.binary ? '' : patches[file.path] || '' }} />}
        </div>
      </div>
    </div>
  </div>;
}

function Evidence({ snapshot, busy }: { snapshot: TeamGroupSnapshot; busy: TeamGroupSnapshot['busy'] }) {
  const { verifyCommand } = snapshot;
  const verification = busy === 'verify' ? null : snapshot.verification;
  const review = busy === 'review' ? null : snapshot.review;
  return <div className="group-evidence">
    {verification ? <details key={verification.ranAt} open={!verification.ok} data-danger={!verification.ok || undefined}>
      <summary><strong>{verification.ok ? '整组验证通过' : '整组验证失败'}</strong>
        <code title={verification.command}>{verification.command}</code>
        <span>{formatDurationMs(verification.durationMs)} · 退出码 {verification.exitCode}</span>
      </summary>
      <pre data-scroll>{[verification.stdout, verification.stderr].filter(Boolean).join('\n') || '命令没有输出'}</pre>
    </details> : <div className="group-command">
      <span>{verifyCommand ? '验证命令' : '暂时无法运行验证'}</span>
      {verifyCommand && <code>{verifyCommand}</code>}
    </div>}
    {review && <details open={review.verdict === 'changes_requested'} data-danger={review.verdict === 'changes_requested' || undefined}>
      <summary><strong>AI 初审 · {review.verdict === 'approved' ? '通过' : review.verdict === 'commented' ? '有建议' : '需修改'}</strong>
        <span>{review.summary}</span>
      </summary>
      <pre data-scroll>{review.summary}</pre>
    </details>}
  </div>;
}

export function GroupReview({ thread, members, people, session, onMember, onSelect, onChanged, onBack }: Props) {
  const { snapshot, failure, checking, busy, deciding, decideResult, reportVersion, canStop, stopping, stop, refresh, run } =
    useGroupReview(thread, members, onChanged);
  const [selected, setSelected] = useState('');
  const confirmation = useActionConfirmation();
  const diff = snapshot?.diff;
  const file = diff?.files.find(f => f.path === selected) || diff?.files[0];
  const activePath = file?.path || '';
  const owners = snapshot?.members.filter(source => source.files.includes(activePath)) || [];
  const locked = !!busy || checking || deciding;
  const candidate = snapshot?.status === 'candidate';
  const merged = snapshot?.status === 'merged';
  const showDiff = (candidate || merged) && !!diff?.files.length;
  const sections = snapshot && reviewSections(snapshot);
  const sources = new Map(snapshot?.members.map(item => [item.id, item]));
  const showPicker = showDiff || (!checking && members.some(member => !sources.has(member.id)));
  const versionNote = snapshot?.reviewPending && (failure || busy === 'review') ? '' : snapshot?.message;
  const rework = (id: string) => members.some(m => m.id === id && m.displayState === 'ready' && m.verifyStatus !== 'running');
  // A shared change or a rename can have multiple or no direct file matches.
  // Ask the user who should revise it instead of guessing the first worker.
  const recipients = (owners.length ? owners : snapshot?.members || []).filter(m => m.state === 'code' && rework(m.id));
  const recipient = owners.length === 1 ? recipients[0] : undefined;
  const options = members.map(member => {
    const source = sources.get(member.id);
    const person = people.get(member.id);
    return { value: member.id, label: member.title,
      description: [person?.name, source && memberStatus(source)].filter(Boolean).join(' · '),
      icon: <TeamBotAvatar id={person?.avatarId} name={person?.name} className="t2-avatar-sm" /> };
  });

  function requestMerge() {
    if (!snapshot || !canMergeGroup(snapshot) || locked) return;
    const unsent = Array.from(session.drafts.values()).filter(hasReviewDraft).length;
    void run('merge', () => confirmation.confirm({
      title: '确认整组合入 ' + snapshot.branch + '？',
      description: '集成版本 ' + snapshot.revision.slice(0, 8) + ' 已通过整组验证。将 ' +
        snapshot.members.filter(m => m.state === 'code').length + ' 个成员的 ' + snapshot.diff?.changedFiles +
        ' 个文件作为一次提交合入本地分支 ' + snapshot.branch + '，不会推送到远端。' +
        (unsent ? '还有 ' + unsent + ' 份修改意见未发送，合入后将收下文字结果并清除这些草稿。' : ''),
      confirmLabel: '确认合入',
      kind: 'save',
    }));
  }

  return <section className="collab-review group-review" aria-label="整组验收" aria-busy={locked} data-diff={showDiff || undefined}>
    <header className="group-head">
      <button type="button" className="icon-button" title="返回协作" aria-label="返回协作" onClick={onBack}>
        <ArrowLeft aria-hidden />
      </button>
      <h2>整组验收</h2>
      {!showDiff && snapshot && sections && snapshot.members.length > 0 &&
        <SubmissionProgress submitted={sections.submitted.length} total={snapshot.members.length} />}
      {snapshot?.branch && <span className="group-target" title={snapshot.branch + ' · 基线 ' + snapshot.head}>
        <BranchIcon size={14} aria-hidden /><span>{snapshot.branch} · {snapshot.head.slice(0, 8)}</span>
      </span>}
      {showPicker && !!options.length && <Select label="选择验收线程" value="" className="collab-inspect-select" placeholder="查看成员"
        options={options} onChange={id => onSelect(id)} />}
      <button type="button" className="icon-button" disabled={locked} onClick={() => void refresh()}
        title="刷新验收信息" aria-label="刷新验收信息">
        {checking ? <LoadingIndicator size={14} /> : <RefreshCw aria-hidden />}
      </button>
    </header>
    {failure && <div className="group-error" role="alert"><CircleAlert size={16} aria-hidden />
      <div><strong>{snapshot ? '操作未完成' : '无法加载验收信息'}</strong><p>{failure}</p></div>
      {!snapshot && <button type="button" className="group-link" disabled={locked} onClick={() => void refresh()}>重试</button>}
    </div>}
    {!snapshot ? checking && <LoadingState variant="section">正在检查成员工作树…</LoadingState> : <>
      {showDiff && diff ? <>
        <div className="group-version">
          <strong>{merged ? '已整组合入' : '集成版本'}</strong>
          <code title={snapshot.sha || snapshot.revision}>{snapshot.sha ? snapshot.sha.slice(0, 10) : snapshot.revision.slice(0, 8)}</code>
          <span>{versionNote || thread.acceptanceCriteria || thread.title}</span>
        </div>
        <GroupDiff diff={diff} sources={owners} activePath={activePath} select={setSelected} onSelect={onSelect} />
      </> : sections && <GroupReviewOverview snapshot={snapshot} sections={sections} members={members}
        people={people} session={session} onMember={onMember} onSelect={onSelect} locked={locked}
        reportVersion={reportVersion} deciding={deciding}
        onBuild={() => void run('build')} onDecide={(detail, decision) => decideResult(detail, decision, () => confirmation.confirm({
          title: '确认收下此项结果？', description: '将「' + detail.thread.title + '」标记为已收下，不会创建 Git 提交。',
          confirmLabel: '确认收下', kind: 'save',
        }))} />}

      <div className="group-controls">
        {(candidate || merged) && <Evidence snapshot={snapshot} busy={busy} />}
        {busy && <div className="group-progress">
          <LoadingIndicator size={14} /><span role="status">{stopping ? '正在停止…' : {
            build: '正在集成成员变更…', verify: '正在验证集成版本…',
            review: '正在初审整组变更…', merge: '等待确认或正在合入…' }[busy]}</span>
          {canStop && <button type="button" className="secondary-button" disabled={stopping} onClick={() => void stop()}>
            <Square size={12} />{busy === 'verify' ? '停止验证' : '停止初审'}
          </button>}
        </div>}
        {candidate && <div className="collab-action-row">
          {recipient ? <button type="button" className="secondary-button" disabled={locked}
            title={'退回「' + recipient.title + '」修改'}
            onClick={() => onSelect(recipient.id, activePath, true)}>
            <Undo2 size={14} />退回修改
          </button> : !!recipients.length && <Select value="" className="group-recipient"
            leadingIcon={<Undo2 size={14} />} label="选择退回修改的成员" placeholder="退回修改" disabled={locked}
            options={options.filter(option => recipients.some(m => m.id === option.value))}
            onChange={id => onSelect(id, owners.length ? activePath : undefined, true)} />}
          <button type="button" className="secondary-button" disabled={locked || !snapshot.verifyCommand}
            onClick={() => void run('verify')}><CheckCheck size={14} />运行整组验证</button>
          <button type="button" className="secondary-button" disabled={locked}
            onClick={() => void run('review')}><Sparkles size={14} />AI 初审</button>
          <button type="button" className="primary-button" disabled={locked || !canMergeGroup(snapshot)}
            onClick={requestMerge}><GitMerge size={14} />整组合入</button>
        </div>}
      </div>
    </>}
    {confirmation.dialog}
  </section>;
}
