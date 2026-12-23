import { useCallback, type ReactNode } from 'react';
import { BoardDocument, BoardChart, Disclosure, useBoardStreaming, type BlockProps } from 'weave-board';
import 'weave-board/style.css';
import type { ReadingProps } from './DocumentReading';
import { BoardFollowUps, BoardTable, BranchMap, ChartViews } from './BoardBlocks';
import { CheckReport, MetricCompare } from './BoardInsights';
import { BoardCallout, BoardTextCallout, BoardCode } from './BoardBlockContent';
import { ArchitectureFlow, KpiStrip, Timeline } from './BoardVisuals';
import { BoardDoodle } from './BoardDoodle';
import { useCanvasStyle } from '../../shared/sketch/useCanvasStyle';
import { AnswerPanels } from './BoardAnswerPanels';
import { PairCompare } from './BoardComparison';
import { ChartPreview } from './BoardTrend';
import { Markdown } from '../../shared/markdown/Markdown';
import './styles/board-document.css';

function BoardHeader({ props }: BlockProps<{ title?: string; subtitle?: string }>) {
  const sketch = useCanvasStyle() === 'sketch';
  if (!props.title && !props.subtitle) return null;
  const title = props.title || '';
  const pose = /原因|排查|路径|为什么|没有|失败|异常|问题|哪里|未通过/.test(title) ? 'inspect'
    : /阅读|摘要|材料|说明|资料/.test(title) ? 'read'
    : /设计|笔记|步骤|流程|计划|安排/.test(title) ? 'write'
    : /交付|发布|导出/.test(title) ? 'export' : 'idea';
  return <header className="answer-heading board-frontispiece">
    {sketch && <BoardDoodle subject={pose} />}
    <div className="answer-lead">
      {props.title && <h3>{props.title}</h3>}
      {props.subtitle && <p>{props.subtitle}</p>}
    </div>
    {sketch && <svg className="board-thread" viewBox="0 0 240 56" preserveAspectRatio="xMaxYMid meet" aria-hidden="true">
      <path d="M2 30C60 47 75 6 111 19C147 32 111 54 107 36C103 16 179 40 216 16" />
      <path d="M2 31C60 47 75 8 111 20C147 30 112 53 108 36C103 17 180 42 216 17" opacity=".38" />
      <path className="thread-tip" d="M224 5Q224 15 234 17Q224 18 223 28Q222 18 213 17Q222 15 224 5Z" />
    </svg>}
  </header>;
}

function BoardSections(input: BlockProps<{
  isFoldable?: boolean;
  sections?: { props?: { trigger?: string; content?: unknown } }[];
}>) {
  const { sections, isFoldable } = input.props;
  if (isFoldable !== false || !Array.isArray(sections) || !sections.length) return <Disclosure {...input} />;
  const ready = sections.filter(section => section?.props?.trigger || section?.props?.content);
  if (!ready.length) return null;
  return <AnswerPanels panels={ready.map(section => ({
    title: String(section?.props?.trigger ?? ''),
    body: input.renderNode(section?.props?.content),
  }))} />;
}

function BoardSteps(input: BlockProps<{ items?: { props?: { title?: string; details?: string } }[] }>) {
  const streaming = useBoardStreaming();
  const panels = [];
  for (const item of Array.isArray(input.props.items) ? input.props.items : []) {
    const step = item?.props;
    if (typeof step?.details !== 'string' || typeof step.title !== 'string') {
      // Forward references may arrive after the Steps block. Don't reset the
      // reader's current step while the next one is still being generated.
      if (streaming) break;
      continue;
    }
    panels.push({ title: step.title, body: <Markdown>{step.details}</Markdown> });
  }
  return panels.length < 2 ? <>{panels.map(p => <section key={p.title}><strong>{p.title}</strong>{p.body}</section>)}</> : <AnswerPanels sequence panels={panels} />;
}

const chartNames = [
  'LineChart',
  'AreaChart',
  'BarChart',
  'HorizontalBarChart',
  'PieChart',
  'RadialChart',
  'RadarChart',
  'SingleStackedBarChart',
] as const;

const components = {
  ...Object.fromEntries(chartNames.map(name => [name, (input: BlockProps) =>
    <ChartViews {...input} chartType={name}><BoardChart kind={name} data={input.props} /></ChartViews>])),
  CardHeader: BoardHeader, Steps: BoardSteps, Table: BoardTable, SectionBlock: BoardSections,
  Callout: BoardCallout, TextCallout: BoardTextCallout, CodeBlock: BoardCode, FollowUpBlock: BoardFollowUps,
  MarkDownRenderer: ({ props }: BlockProps) => <Markdown>{String(props.textMarkdown ?? '')}</Markdown>,
  KpiStrip, Timeline, ArchitectureFlow, CheckReport, MetricCompare, BranchMap, PairCompare,
};

export default function BoardDocumentView({ scene, preview, streaming, tailBrush, onCardAction, onOpenFile, fallback }: ReadingProps & { fallback: ReactNode }) {
  const open = useCallback((raw: string) => {
    const url = raw.trim();
    if (!url || /[\x00-\x1f]/.test(url)) return;
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
    else if (!/^(?:[a-z][a-z0-9+.-]*:|[/\\]{2})/i.test(url)) onOpenFile?.(url);
  }, [onOpenFile]);
  return <div className="weave-board" data-preview={preview || undefined} aria-busy={Boolean(streaming)}>
    <ChartPreview.Provider value={!!preview}>
      <BoardDocument scene={scene} streaming={streaming} fallback={fallback} components={components} onOpen={open}
        onPrompt={prompt => onCardAction?.({ action: 'branch', label: prompt.split('\n')[0], prompt })} />
    </ChartPreview.Provider>
    {streaming && tailBrush && <div className="answer-drawing">{tailBrush}</div>}
  </div>;
}
