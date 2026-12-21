import { useEffect, useState } from 'react';
import { ArrowUpRight, ArrowUpLeft, CheckCircle2, Circle, ListChecks, ChevronRight, FileCode2, GitPullRequest, History, MessageSquareText, ShieldAlert } from 'lucide-react';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import type { TeamReviewProgress } from '../../types/team';
import { Markdown } from '../../shared/markdown/Markdown';
import { Select } from '../../shared/ui/Select';
import { InkMark } from './BoardMarks';
import { severityLabels, type CodeReview, type Severity, type reviewNodes } from './board-code-review';
import type { BoardChanges } from './BoardAnswerFiles';
import './styles/board-code-review.css';

function timestamp(report: CodeReview) {
  return new Date(report.createdAt).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function Verdict({ report }: { report: CodeReview }) {
  const Icon = report.verdict === 'approved' ? CheckCircle2 : report.verdict === 'changes' ? ShieldAlert : MessageSquareText;
  return <span className="code-review-verdict" data-verdict={report.verdict}>
    <Icon size={15} aria-hidden />{report.label}
  </span>;
}

export function CodeReviewPreview({ report, onOpen }: { report: CodeReview; onOpen: () => void }) {
  return <button type="button" className="code-review-preview" onClick={onOpen}>
    <span className="code-review-heading">
      <strong><InkMark kind="underline">AI 代码审查</InkMark></strong>
      <Verdict report={report} />
      {report.mustFix > 0 && <b>{report.mustFix} 项必改</b>}
      {report.total > 0 && <span>{report.total} 条批注</span>}
      {report.fileCount > 0 && <span>{report.fileCount} 个文件</span>}
      <span className="code-review-more">查看审查<ChevronRight size={14} /></span>
    </span>
    {report.summary && <span className="code-review-excerpt">{report.summary.replace(/[*`]/g, '')}</span>}
    {report.notes.slice(0, 2).map((note, index) => <span className="code-review-highlight" key={index}>
      <strong data-severity={note.severity}>{severityLabels[note.severity]}</strong>
      {note.filePath && <span title={note.filePath}>{note.filePath.split('/').at(-1)}{note.location && ' · ' + note.location}</span>}
      <span>{note.body.replace(/[*`]/g, '')}</span>
    </span>)}
  </button>;
}

export function BoardCodeReview({ reports, changes }: { reports: CodeReview[]; changes?: Pick<BoardChanges, 'open' | 'reviewPaths'> }) {
  const [selected, select] = useState('');
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const report = reports.find(r => r.id === selected) ?? reports.at(-1)!;
  const { notes } = report;
  const filters = ['all', 'must_fix', 'suggestion', 'question'] as const;
  return <section className="code-review" aria-label="AI 代码审查">
    <header>
      <div className="code-review-heading">
        <Verdict report={report} />
        <span>{report.reviewer || 'AI 代码审查'}</span>
        <time>{timestamp(report)}</time>
      </div>
      {reports.length > 1 && <Select label="审查历史" leadingIcon={<History size={14} />}
        value={report.id} onChange={id => { select(id); setFilter('all'); }}
        options={reports.map((r, index) => ({
          value: r.id, label: index === reports.length - 1 ? '最新审查' : '第 ' + (index + 1) + ' 次审查',
          description: timestamp(r) + ' · ' + r.label,
        })).reverse()} />}
    </header>
    {report.summary && <div className="code-review-summary"><Markdown>{report.summary}</Markdown></div>}
    {report.incomplete && <p>审查报告不完整，无法还原全部批注。可在对话中查看原始记录。</p>}
    <div className="code-review-heading">
      <strong>审查批注</strong>
      {report.fileCount > 0 && <span>{report.fileCount} 个文件</span>}
      {changes && <button type="button" className="code-review-more" onClick={() => changes.open()}>
        <GitPullRequest size={14} />查看当前变更
      </button>}
    </div>
    {report.total > notes.length && <p>共 {report.total} 条批注{report.mustFix ? '，其中 ' + report.mustFix + ' 项必改' : ''}，本次记录保留了 {notes.length} 条明细。</p>}
    {!report.total && !report.incomplete && <p>本次审查没有行级批注。</p>}
    {notes.length > 0 && <nav aria-label="筛选审查批注">
      {filters.map(key => {
        const count = key === 'all' ? notes.length : notes.filter(n => n.severity === key).length;
        return count ? <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {key === 'all' ? '全部' : severityLabels[key]} <span>{count}</span>
        </button> : null;
      })}
    </nav>}
    {notes.map(({ filePath, location, severity, body }, index) => {
      if (filter !== 'all' && filter !== severity) return null;
      const file = filePath && <><FileCode2 size={14} /><span>{filePath}</span>{location && <b>{location}</b>}</>;
      return <article key={report.id + '-' + index}>
        <header>
          <strong data-severity={severity}>{severityLabels[severity]}</strong>
          {file && (changes?.reviewPaths?.has(filePath)
            ? <button className="code-review-file" type="button" title="在当前变更中查看此文件" onClick={() => changes.open(filePath)}>
              {file}<ArrowUpRight size={14} /></button>
            : <span className="code-review-file">{file}</span>)}
        </header>
        <Markdown>{body}</Markdown>
      </article>;
    })}
  </section>;
}

function ReviewActivity({ progress }: { progress: TeamReviewProgress }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!progress.active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [progress.active]);
  if (progress.stage === 'failed') return <p className="review-node-error" role="alert">{progress.detail}</p>;
  const seconds = Math.max(0, Math.floor((now - (progress.startedAt ?? now)) / 1000));
  const step = progress.stage === 'preparing' ? 0 : ['writing', 'saving', 'done'].includes(progress.stage) ? 2 : 1;
  return <div className="review-activity">
    <div className="code-review-heading">
      <span>{progress.reviewerName || 'AI 代码审查'}</span>
      {!!progress.filesCount && <span>{progress.filesCount} 个文件</span>}
      <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
    </div>
    <ol aria-label="审查进度">
      {['整理代码变更', '检查代码与风险', '整理审查意见'].map((label, i) =>
        <li key={label} data-step={i === step ? 'current' : i < step ? 'past' : 'next'}
          aria-current={i === step ? 'step' : undefined}>
          {i === step ? <LoadingIndicator size={18} /> : i < step ? <CheckCircle2 size={18} /> : <Circle size={18} />}
          <div>{label}
            {i === step && <p role="status">{progress.stage === 'done' ? '正在加载审查报告…' : progress.detail}</p>}
          </div>
        </li>)}
    </ol>
  </div>;
}

export function CodeReviewNode({ node, changes, onBack }: {
  node: ReturnType<typeof reviewNodes>[number];
  changes: Pick<BoardChanges, 'open' | 'reviewPaths'>;
  onBack: () => void;
}) {
  return <section className="turn-surface review-node">
    <header className="turn-header">
      <ListChecks size={18} aria-hidden />
      <strong><InkMark kind="underline">AI 代码审查</InkMark></strong>
      <span>第 {node.number} 次</span>
      <button type="button" onClick={onBack}><ArrowUpLeft size={14} />回到第 {node.roundNumber} 轮</button>
    </header>
    <div className="review-node-content" data-scroll="" tabIndex={0}>
      {node.progress && <ReviewActivity progress={node.progress} />}
      {node.report && <BoardCodeReview reports={[node.report]} changes={changes} />}
    </div>
  </section>;
}
