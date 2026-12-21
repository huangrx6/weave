import { ArrowRight, ChevronDown, ClipboardCheck, FileText, Search, Wrench } from 'lucide-react';
import type { LiveSketch } from './BoardSketch';
import { InkMark } from './BoardMarks';
import './styles/board-report.css';

// Older boards have no report layout. Use the topic and issue identifiers,
// never infer a verdict from a keyword, tool status or an earlier drawing.
export function isReportSketch(scene: LiveSketch, prompt: string) {
  if (scene.layout === 'report') return true;
  if (scene.checks?.length || scene.opening) return false;
  const topic = [scene.title, prompt.slice(0, 180)].join(' ');
  if (/(?:复审|代码审查)(?:的)?(?:流程|原理|架构)|code review (?:workflow|process)/i.test(topic)) return false;
  const issueId = /(?:^|[^a-z0-9])P[0-3][-－]\d+/i;
  return /复审|验收结果|代码审查|修复(?:结果|进展|进度|报告)|回归测试结果|\b(?:code review|test report|review findings)\b/i.test(topic)
    || issueId.test(topic) || scene.nodes.some(n => issueId.test(n.text))
    || !!scene.rows?.some(r => issueId.test(r.cells[0]));
}

const icons = { finding: Search, change: Wrench, check: ClipboardCheck, next: ArrowRight };

export function BoardReport({ scene, live, completed, hasBody }: {
  scene: LiveSketch; live: boolean; completed: boolean; hasBody: boolean;
}) {
  const final = completed && scene.finalized;
  const conclusion = final ? scene.conclusion : undefined;
  const points = (final || (live && scene.fromAnswer) || scene.finalIssue === 'length')
    ? scene.points?.filter(point => point.text !== conclusion?.text) : undefined;
  const background = live && !points?.length && !scene.fromAnswer;
  return <div className="board-report">
    {conclusion && <details className="report-conclusion">
      <summary>
        <strong>{conclusion.text}</strong>
        <span>原文依据<ChevronDown size={13} aria-hidden="true" /></span>
      </summary>
      <blockquote className="sketch-cite">{conclusion.quote}</blockquote>
    </details>}
    {!!points?.length && <div className="report-points">
      {points.map(point => {
        const Icon = point.kind && Object.hasOwn(icons, point.kind) ? icons[point.kind] : FileText;
        return <details key={point.id} className="report-point" data-kind={point.kind}>
          <summary title="查看原文依据">
            <Icon size={16} aria-hidden="true" />
            <strong>{point.heading}</strong>
            <span>{point.text}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <blockquote className="sketch-cite">{point.quote}</blockquote>
        </details>;
      })}
    </div>}
    {background && <div className="report-input">
      {scene.title && <strong>{scene.title}</strong>}
      {scene.nodes.map(n => <div key={n.id}><span>{n.text}</span>{n.detail}</div>)}
    </div>}
    {!background && !conclusion && !points?.length && !hasBody && live && <span>等待回答内容…</span>}
  </div>;
}

export function ReportTitle({ scene, live, completed }: { scene: LiveSketch; live: boolean; completed: boolean }) {
  const title = live ? scene.fromAnswer ? '本轮进展' : '提问摘要'
    : completed && scene.finalized && scene.conclusion ? '本轮结论' : '本轮回答';
  return <InkMark kind="underline">{title}</InkMark>;
}
