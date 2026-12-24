import { explanation, adjacentBeat } from './board-explanation.ts';
import { branchIcons, iconFor } from './board-icons.ts';
import { compile, publicBeats, sentences, widthEm, type Action, type PublicBeat } from 'weave-cast';
import { boardProse, classifyBashActivity, READING_ACTIONS } from './board-reading.ts';
import { hasSplitQuote, composition, measurements, milestones, outcomesFor, transfer, uncertain, magnitude, listItems } from './board-sentence.ts';
import { isTimeAxis, trendTable } from './board-trend-table.ts';
import type { Comparison } from './board-answer-comparison.ts';
import { answerParts } from './board-answer-drawing.ts';
import { liveSectionReader, paperPassages, readSections } from './board-sections.ts';
import { frameMarkdown } from './board-local.ts';
import type { RoomTraceStep } from './room-trace-text.ts';
import { progressSteps, type ProgressTodo } from './board-progress.ts';
import type { QuestionMap } from './board-question.ts';
import { linkId, routeSlides } from './board-cast-routes.ts';
import type { FlowEdgeInput } from './board-flow.ts';
import { pointStatusLabel, resolvePointStatus, type LiveSketch } from './board-sketch-model.ts';

type Direction = NonNullable<LiveSketch['cues']>[number];
export type CastField = {
  name: string;
  text: string;
  runs?: { text: string; bold?: boolean; italic?: boolean; code?: boolean }[];
};
export type CastNode = {
  id: string;
  label: string;
  icon: string;
  status?: string;
  statusText?: string;
  count?: number;
  value?: string;
  ratio?: number;
  values?: Array<{ text: string; ratio: number }>;
  gap?: string;
  time?: string;
  ordinal?: number;
  action?: CastField;
  checked?: boolean;
  detail?: string;
  notes?: string[];
  continuation?: { start: number; markdown: string };
  attributes?: CastField[];
  doodle?: string;
  source?: number;
};
type View = Direction['view'] | 'bars' | 'map' | 'series' | 'uncertain' | 'steps' | 'topics' | 'checklist' | 'trend' | 'contrast' | 'choice' | 'cause' | 'projection';
export type Slide = {
  key: string;
  phase: 'question' | 'progress' | 'answer';
  view: View;
  say: string;
  nodes: CastNode[];
  caption?: string;
  beat?: PublicBeat;
  limits?: PublicBeat[];
  composition?: boolean;
  frames?: import('./board-answer-drawing').StoryFrame[];
  fork?: import('./board-answer-drawing').Branch;
  paired?: boolean;
  namedSteps?: boolean;
  reasons?: boolean;
  mapping?: boolean;
  stepColumns?: string[];
  headingDepth?: number;
  change?: { delta: string; direction: 'up' | 'down' | 'same' };
  withdrawn?: boolean;
  map?: QuestionMap;
  graph?: { nodes: CastNode[]; edges: FlowEdgeInput[] };
  series?: string[];
  backdrop?: string;
  title?: string;
  direction?: Direction;
  activity?: CastNode[];
  tasks?: CastNode[];
};

const plain = (value: string) => value.replace(/(?:^|\n)\s*(?:#{1,6}|[-*])\s+/g, ' ')
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/[^\s]+/gi, '链接')
  .replace(/[*~\x60]+/g, '').replace(/\s+/g, ' ').trim();

const item = (label: string, i: number): CastNode => ({ id: 'n' + i, label, icon: iconFor(label) });

// Use explicit lists and arrows in public prose. Never infer a sequence from a list.
function relation(text: string): Pick<Slide, 'view' | 'nodes' | 'title'> | undefined {
  for (const line of text.split(/[。！？；\n]/u)) {
    if (/^(?:示例|例如|原文|引用|\s*>)/.test(line.trim())) continue;
    const parts = line.split(/[：:]\s*/u);
    const tail = parts.pop() || '';
    const chain = /→|->|⟶/u.test(tail);
    // A parenthetical clarification can enumerate roles inside one rule.
    // Splitting there leaves two broken labels and invents a second rule.
    if (!chain && (!tail.includes('、') || !parts.length || /[（(][^（）()]*、/u.test(tail))) continue;
    const labels = chain ? tail.split(/→|->|⟶/u).map(s => s.trim()) : listItems(tail);
    // A quoted pair is drawn inline. Splitting inside a quotation can
    // otherwise create a second, fictitious route above the real one.
    if (chain && labels.some(hasSplitQuote)) continue;
    if (labels.length < 2 || labels.length > 4 || labels.some(s => !s || widthEm(s) > 13 || /[|,，]/u.test(s))) continue;
    const title = parts.at(-1)?.trim();
    const icons = branchIcons(labels);
    return { view: chain ? 'trail' : 'cluster', nodes: labels.map((label, i) => ({ ...item(label, i), icon: icons[i] })),
      ...(title && widthEm(title) <= 20 && { title }) };
  }
}

// Use the original decimal precision. Percentage values differ in percentage
// points, and higher values never imply "better" without domain knowledge.
function difference(parsed: RegExpMatchArray[]) {
  const decimals = parsed.map(m => m[1].split('.')[1]?.length || 0);
  const places = Math.max(...decimals);
  const integers = parsed.map((m, i) => BigInt(m[1].replace('.', '') + '0'.repeat(places - decimals[i])));
  const high = integers.reduce((a, b) => a > b ? a : b);
  const low = integers.reduce((a, b) => a < b ? a : b);
  if (high === low) return;
  const digits = String(high - low).padStart(places + 1, '0');
  const delta = !places ? digits : digits.slice(0, -places) + '.' + digits.slice(-places);
  const unit = parsed[0][2];
  return { high, low, integers, delta: delta + (unit === '%' ? ' 个百分点' : unit ? ' ' + unit : '') };
}

function compareRange(parsed: RegExpMatchArray[], series: string[]) {
  const diff = difference(parsed);
  if (!diff) return '数值相同';
  const names = (n: bigint) => series.filter((_, i) => diff.integers[i] === n).join('、');
  return names(diff.high) + '比' + names(diff.low) + '多 ' + diff.delta;
}

// Grouped bars use a separate scale per metric. Require complete rows,
// distinct series and units that agree across every comparison in a row.
function seriesBars({ columns, rows, source }: NonNullable<LiveSketch['evidenceTable']>): Slide | undefined {
  const series = columns.slice(1).map(s => s.trim());
  if (series.length < 2 || series.length > 3 || rows.length < 2 || rows.length > 6
    || new Set(series).size !== series.length || new Set(rows.map(r => r.cells[0]?.trim())).size !== rows.length
    || series.some(s => !s || widthEm(s) > 12 || /\bid\b|编号|版本|序号|日期|状态/i.test(s))) return;
  const nodes: CastNode[] = [];
  for (const row of rows) {
    const { cells } = row;
    if (row.before || row.status || cells.length !== columns.length || cells.some(c => !c.trim() || widthEm(c) > 15)) return;
    const parsed = cells.slice(1).map(c => c.trim().match(magnitude));
    if (!parsed[0] || parsed.some(m => !m || m[2] !== parsed[0]?.[2])) return;
    const numbers = parsed.map(m => Number(m![1]));
    const scale = Math.max(...numbers);
    if (!Number.isFinite(scale) || scale <= 0) return;
    nodes.push({ ...item(cells[0], nodes.length), source: row.source ?? source,
      gap: compareRange(parsed as RegExpMatchArray[], series),
      values: numbers.map((v, i) => ({ text: cells[i + 1], ratio: v / scale })) });
  }
  return { key: 'series', phase: 'answer', view: 'series', series, nodes, title: series.join(' / '),
    say: nodes.map(n => n.label + '，' + n.values!.map((v, i) => series[i] + ' ' + v.text).join('，') + '。').join('') };
}

function bars(table: LiveSketch['evidenceTable']): Slide | undefined {
  if (table && table.columns.length > 2) return seriesBars(table);
  if (!table || table.columns.length !== 2 || table.rows.length < 2 || table.rows.length > 4) return;
  const values = table.rows.map(row => row.cells[1]?.trim().match(magnitude));
  if (!values[0] || values.some(m => !m || m[2] !== values[0]?.[2])) return;
  const max = Math.max(...values.map(m => Number(m![1])));
  if (!Number.isFinite(max) || max <= 0) return;
  if (table.rows.some(row => row.cells.length !== 2 || !row.cells[0] || row.cells.some(c => widthEm(c) > 16))) return;
  const nodes = table.rows.map(({ cells, source }, i) => ({
    ...item(cells[0], i), source: source ?? table.source, value: cells[1], ratio: Number(values[i]![1]) / max,
  }));
  const title = table.columns[1];
  return { key: 'table', phase: 'answer', view: 'bars', nodes, title,
    say: title + '，' + nodes.map(n => n.label + ' ' + n.value).join('，') + '。' };
}

function measurementsChart(line: string) {
  const data = measurements(line);
  if (!data) return;
  const chart = bars({ columns: ['', data.title], rows: data.labels.map((s, i) =>
    ({ id: String(i), cells: [s, data.values[i]] })) });
  if (!chart) return;
  let change: Slide['change'];
  if ('transition' in data) {
    const diff = difference(data.values.map(value => value.match(magnitude)!));
    change = diff ? { delta: diff.delta, direction: diff.integers[0] === diff.low ? 'up' : 'down' }
      : { delta: '数值相同', direction: 'same' };
  }
  return { view: chart.view, title: chart.title, nodes: chart.nodes, change };
}

function responsibilities(line: string) {
  const parts = line.split(/[,，]/u);
  if (parts.length < 2 || parts.length > 4) return;
  const nodes: CastNode[] = [];
  for (const part of parts) {
    const [label, detail, extra] = part.split('负责').map(s => s.trim());
    if (!label || !detail || extra !== undefined || widthEm(label) > 13 || widthEm(detail) > 22) return;
    if (nodes.some(n => n.label === label)) return;
    nodes.push({ ...item(label, nodes.length), detail });
  }
  return { nodes, view: 'cluster' as const, title: '分工' };
}

function sentenceFigure(sentence: string) {
  const line = sentence.replace(/^(?:(?:本次)?实测[，,：:]|现在|目前|当前)\s*/u, '');
  const timeline = milestones(line);
  if (timeline) return { view: 'trail' as const, title: '时间顺序',
    nodes: timeline.map(({ label, time }, i) => ({ ...item(label, i), time })) };
  const checks = outcomesFor(line);
  if (checks) return { view: 'cluster' as const, title: '核验结果',
    nodes: checks.map((check, i) => ({ ...item(check.label, i), ...check })) };
  if (uncertain(line)) return;
  const data = measurementsChart(line);
  if (data) return data;
  const route = transfer(line);
  if (route) return { view: 'trail' as const, title: route.title, nodes: route.labels.map(item) };
  // A malformed distribution must not fall through to a generic "、" list.
  if (/分别|依次/u.test(line) || (line.includes('经过') && line.includes('、') && !/[：:]/u.test(line))) return;
  if (/→|->|⟶/u.test(line)) return relation(line);
  const parts = composition(line);
  if (parts) return { view: 'cluster' as const, composition: true, title: parts.title, nodes: parts.labels.map(item) };
  if (/组成|构成|包含|包括|\d[:：]\d/u.test(line)) return;
  return responsibilities(line) || relation(line);
}

const correction = /^(?:(?:更正|纠正|修正|撤回|作废)(?=[：:,，。\s]|上(?:一)?(?:句|条|段)|$)|前面有误|上句有误|之前有误|correction\b)[：:,，\s]*/iu;

// Never silently replace a different picture just because it happened to
// be last. A partial correction invalidates its old evidence but cannot
// supply the missing values for a new chart.
function revisionTarget(slides: Slide[], message: string, update?: Slide) {
  const candidates = slides.filter(s => s.beat && !s.withdrawn).reverse();
  if (update) {
    return candidates.find(s => drawingSubject(s) === drawingSubject(update))
      || candidates.find(s => s.view === update.view && s.title && s.title === update.title && message.includes(s.title));
  }
  const named = candidates.find(s => s.title && message.includes(s.title))
    || candidates.find(s => s.nodes.some(n => message.includes(n.label)));
  if (named) return named;
  if (/^(?:更正|修正|纠正)[：:]\s*(?:其实|实际(?:上)?|经核实)?(?:并)?(?:没有影响|没有因果关系|两者无关|原因(?:尚)?未确认|原因不明|原因待查|尚无定论)/u.test(message)
    && candidates[0]?.view === 'cause') return candidates[0];
  if (/数据|数字|数值|计时|耗时|测量/u.test(message)) return candidates.find(s => s.view === 'bars');
  if (/路径|链路|路线/u.test(message)) return candidates.find(s => s.view === 'trail');
  if (/^(?:撤回|作废|前面有误|上句有误|之前有误)|上(?:一)?(?:句|条)/u.test(message)) return candidates[0];
}

// A trailing disclaimer qualifies the preceding statement. Do not let it
// erase an unrelated diagram across intervening prose or a section heading.
const illustrationOnly = /^(?:以上|上面|前面|刚才|这里|这(?:些|段|句)?|上一[句段])(?:的?(?:说法|文字|内容|情况|描述|例子))?(?:都|也)?(?:只|仅|不过)?(?:是|作|作为)(?:个|一个|一段)?(?:假设|示例|举例|例子|演示|比方)(?:[，,。；;！!]|$)/u;
const withdrawAdvice = /^(?:(?:我|这里)?(?:撤回|收回|撤销|作废)(?:以上|上面|前面|刚才|之前|这|上一[条句段])的?(?:选型)?(?:建议|推荐)|(?:以上|上面|刚才|之前|这条)的?(?:建议|推荐)(?:已)?作废)(?:[，,。；;！!]|$)/u;

function withdraw(target: Slide | undefined, slides: Slide[]) {
  if (!target) return;
  const index = slides.indexOf(target);
  if (index >= 0) slides.splice(index, 1);
  else target.withdrawn = true; // Keep a completed step's tool activity.
}

// Qualitative comparisons have no magnitude or causal direction. Keep every
// attribute attached to its subject, with its original name and value.
function compareSubjects(columns: string[], rows: string[][]): Slide | undefined {
  if (columns.length < 3 || columns.length > 5 || rows.length < 2 || rows.length > 4
    || !/^(?:类型|类别|角色|维度|方案|选项|方向|模式|方式|对象|候选|策略|机制|入口|触发点|环节|特性|场景|形态|阶段|事件|组件|模块|option|approach|category|type|role)s?$/iu.test(columns[0])
    || new Set(columns).size !== columns.length || columns.some(s => !s || widthEm(s) > 12)
    || new Set(rows.map(r => r[0])).size !== rows.length
    || rows.some(row => row.length !== columns.length || widthEm(row[0]) > 16 || widthEm(row.join('')) > 92
      || row.some(s => !s || widthEm(s) > 46 || /^[+-]?\d+(?:[,.]\d+)*\s*(?:[%％]|\p{L}{0,4})$/u.test(s)))) return;
  const nodes = rows.map(([label, ...values], i) => ({
    id: 'subject-' + i, label, icon: iconFor(label, ''),
    attributes: values.map((text, index) => ({ name: columns[index + 1], text })),
  }));
  return { key: 'subjects', phase: 'answer', view: 'topics', title: columns[0], nodes,
    say: nodes.map(n => columns[0] + '，' + n.label + '。' + n.attributes.map(a => a.name + '，' + a.text + '。').join('')).join('') };
}

const answerLimit = 64;
const progressLimit = 8;

// A current public snapshot is authoritative. Never add speculative edges
// from unfinished words. Keep the source slice, not just the display label.
function publicSlides(text: string, settled: boolean, previous: Slide[] = [], finalAnswer = false, read = readSections) {
  const sections = read(text, settled, (columns, rows) => {
    const trend = trendTable(columns, rows);
    if (trend) {
      const { title, readings } = trend;
      return { key: 'trend', view: 'trend', phase: 'answer', title,
        nodes: readings.map((r, i) => ({ ...item(r.label, i), ...r })),
        say: title + '。' + readings.map(r => r.label + '，' + r.value + '。').join('') };
    }
    if (columns.length === 2 && (isTimeAxis(columns[0]) || /编号|序号|版本|状态|标识|\bid\b/iu.test(columns[1]))) return;
    return bars({ columns, rows: rows.map((cells, i) => ({ id: String(i), cells })) })
      ?? compareSubjects(columns, rows);
  });
  const slides: Slide[] = [];
  let example = false;
  let previousEnd = 0, paragraph = 0, figure = 0;
  const appendUntil = (end: number) => {
    if (!sections) return;
    while (figure < sections.figures.length && sections.figures[figure].beat!.start < end) {
      slides.push({ ...sections.figures[figure++] });
    }
  };
  const beats = publicBeats(text, settled, { inlineNames: true, limit: 512 });
  for (let i = 0; i < beats.length; i++) {
    let beat = beats[i];
    let paragraphEnd = text.length;
    if (sections) {
      appendUntil(beat.start);
      const blocks = sections.paragraphs;
      while (paragraph < blocks.length && blocks[paragraph].end <= beat.start) paragraph++;
      const block = blocks[paragraph];
      if (!block || beat.start < block.start || beat.end > block.end) continue;
      paragraphEnd = block.end;
    }
    const gap = text.slice(previousEnd, beat.start);
    if (/\n[ \t]*\n|^ *#/mu.test(gap)) example = false;
    const quote = plain(beat.quote);
    // A recap may enumerate multiple ER edges in parentheses. The
    // arrows connect pairs, never the end of one pair to the next.
    if (quote.includes('→') && /[一多]对[一多]|[1NM]\s*[:：]\s*[1NM]/iu.test(quote)) {
      previousEnd = beat.end;
      continue;
    }
    if (!example && illustrationOnly.test(quote)) {
      const last = slides.at(-1);
      const end = last?.limits?.at(-1)?.end ?? last?.beat?.end;
      if (end !== undefined && !text.slice(end, beat.start).trim()) withdraw(last, slides);
      else if (!text.slice(0, beat.start).trim()) withdraw(previous.at(-1), slides);
      previousEnd = beat.end;
      continue;
    }
    if (!example && withdrawAdvice.test(quote)) {
      withdraw([...previous, ...slides].reverse().find(s => s.view === 'choice' && s.beat && !s.withdrawn), slides);
      previousEnd = beat.end;
      continue;
    }
    if (/^(?:(?:这|下面|以下)(?:只|仅)?是(?:个|一个)?(?:假设|示例|举例|例子)|举个例子|打个比方)[。！：:]$/u.test(quote)) {
      example = true;
      previousEnd = beat.end;
      continue;
    }
    if (!example) {
      const both = adjacentBeat(text, beat, beats[i + 1], paragraphEnd);
      const pair = both && explanation(both.quote.split(/\r?\n/u).map(plain).join('\n'));
      const drawing = pair || explanation(quote);
      if (drawing) {
        if (pair && both) { beat = both; i++; }
        previousEnd = beat.end;
        slides.push({ ...drawing, say: plain(beat.quote), beat, phase: settled ? 'answer' : 'progress', key: 'relation-' + beat.start });
        continue;
      }
    }
    previousEnd = beat.end;
    const say = quote;
    const revised = correction.test(say);
    const line = say.replace(correction, '').replace(/[。.!！；]$/u, '').trim();
    if (/[：:]$/.test(line)) {
      example = uncertain(line);
      continue;
    }
    if (example) continue;
    const skip = /^(?:撤回|作废)/u.test(say);
    const facts = skip || !line || /[<>{}\[\]]|\.{2,}|…|[“”「」]/.test(line)
      ? undefined : sentenceFigure(line);
    if (!facts) {
      // Keep adjacent caveats in the same reading and in the spoken version.
      // Never reach across a blank paragraph, hidden span or an intervening claim.
      const last = slides.at(-1);
      const end = last?.limits?.at(-1)?.end ?? last?.beat?.end;
      if (!revised && last && end !== undefined && (last.limits?.length ?? 0) < 2
        && /^\s*$/u.test(text.slice(end, beat.start)) && !/\n\s*\n/u.test(text.slice(end, beat.start))
        && /^(?:但(?:是)?|不过|仅限|仅在|仅对|只在|只适用于|不含|不包括|未覆盖|尚未|仍需|例外|限制|注意|前提|条件)/u.test(line)
        && !/[？?<>]|示例|例如|假设|撤回|更正|作废/u.test(say)) {
        (last.limits ??= []).push(beat);
        last.say += ' ' + say;
      }
      if (revised) {
        withdraw(revisionTarget([...previous, ...slides], say), slides);
      }
      continue;
    }
    const section: Slide = {
      key: 'public-' + beat.start, phase: settled ? 'answer' : 'progress', say, beat, ...facts,
    };
    if (slides.at(-1)?.say === say) continue;
    const target = revised && revisionTarget(slides, say, section);
    if (target) slides[slides.indexOf(target)] = { ...section, key: target.key };
    else slides.push(section);
  }
  appendUntil(Infinity);
  if (finalAnswer && !slides.length && sections) {
    const labels = sections.headings;
    if (labels.length >= 2 && labels.length <= 4 && labels.every(s => widthEm(s) <= 15)) {
      slides.push({ key: 'sections', phase: 'answer', view: 'cluster', title: '回答要点',
        nodes: labels.map(item), say: labels.join('，') + '。' });
    }
  }
  // Only a completed trace message is progress history. The active answer
  // and its final version must retain the same source spans on the page.
  return slides.slice(settled && !finalAnswer ? -progressLimit : -answerLimit);
}

export function openingSlide(prompt: string): Slide | undefined {
  if (prompt.length > 64000) return;
  const map = frameMarkdown(prompt)?.map;
  const question = { key: 'question', phase: 'question' } as const;
  if (map) {
    const say = map.kind === 'focus' ? [map.subjects?.join('、'), map.question, ...map.points].filter(Boolean).join('。')
      : map.kind === 'options' ? [map.subjects.join('、'), map.criteria.join('、')].filter(Boolean).join('。')
      : map.kind === 'routes' ? map.receiver + ' 能收到' + map.received + '，' + map.missing + map.unknown + '？'
      : map.kind === 'puzzle' ? map.left + '，' + map.right + '？'
      : map.kind === 'compare' ? map.left + ' 和 ' + map.right + '，' + map.axis + '？'
      : map.kind === 'verify' ? map.context + '，' + map.subject + map.test + '？'
      : map.kind === 'cause' ? '为什么' + map.symptom + '？'
      : map.kind === 'change' ? map.from + ' 变成 ' + map.to
      : map.stages.join('，') + (map.kind === 'schedule' ? '，' + map.goal + '？' : '');
    return { ...question, view: 'map', map, say: plain(say), nodes: [] };
  }
  // Exclude quoted examples, fenced code, Markdown tables and URL parameters.
  if (prompt.length > 320 || /[\n|>]|~~~|\x60{3}|^(?:示例|例如|原文|引用)/.test(prompt)) return;
  const text = plain(prompt);
  const facts = relation(text);
  if (facts) return { ...question, ...facts, say: text };
  const host = prompt.match(/(?:https?:\/\/)?([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})(?=[/?#\s，。？！\u3400-\u9fff]|$)/i)?.[1];
  if (host && !/\.(?:tsx?|jsx?|css|mjs|cjs|md|py|rs|json|vue)$/i.test(host) && !/别|不要|不用|无需/.test(text) && /性能|测速|速度|多快|延迟|耗时|加载|how fast|speed|performance/i.test(text)) {
    const title = '访客打开 ' + host + '，要等多久？';
    if (/性能|测速|performance/i.test(text)) {
      const labels = ['页面加载', '服务器响应', '资源体积'];
      return { ...question, view: 'cluster', title, say: title + labels.join('、') + '，哪个环节影响体验？',
        nodes: labels.map(item) };
    }
    return { ...question, view: 'trail', title, say: title,
      nodes: [item('访客', 0), { ...item(host, 1), icon: 'screen' }, item('加载时间？', 2)] };
  }
}

// Only the trace's kind and known tool name affect the illustration. Summaries,
// stdout, arguments and raw step ids never cross into the player or voice.
function activity(step: Extract<RoomTraceStep, { kind: 'tool' }>) {
  if (/^browser_/.test(step.name)) return '浏览器操作';
  if (/^web_(search|fetch)/.test(step.name)) return '联网查找';
  if (step.name === 'bash' && typeof step.summary === 'string') {
    return classifyBashActivity(step.summary) || '运行命令';
  }
  return Object.hasOwn(READING_ACTIONS, step.name) ? READING_ACTIONS[step.name] : '工具调用';
}

function processSlides(steps: readonly RoomTraceStep[], live: boolean, remark: string, opener?: Slide) {
  const slides: Slide[] = [];
  let drawing = opener;
  let sequence = 0;
  const seen = new Set<string>();
  let caption = '';
  let group: CastNode[] = [];
  let awaitingNext = live && !remark;
  let facts: Slide[] = [];
  const flush = () => {
    if (!group.length && !caption) return;
    const spoken = caption && plain(caption.replace(/(?:^|\n)\s*(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\s*\1|$)/g, ' '));
    const say = spoken ? (spoken.length <= 220 ? spoken : sentences(spoken).find(s => s.length <= 220) || '') : group.map(n => n.label + (n.count! > 1 ? ' ' + n.count + ' 次' : '') +
      (n.status === 'failed' ? '异常' : '')).join('，');
    // A completed paragraph can carry more than one independent drawing.
    // Moving the paragraph behind a tool must not erase earlier ones.
    for (const fact of facts.slice(0, -1)) {
      slides.push({ ...fact, key: 'work-' + sequence++, phase: 'progress' });
    }
    const drawn = facts.at(-1);
    const diagram = drawn && { view: drawn.view, nodes: drawn.nodes, title: drawn.title, beat: drawn.beat, limits: drawn.limits,
      series: drawn.series, change: drawn.change, composition: drawn.composition, paired: drawn.paired, headingDepth: drawn.headingDepth,
      fork: drawn.fork, frames: drawn.frames, namedSteps: drawn.namedSteps, reasons: drawn.reasons,
      stepColumns: drawn.stepColumns, mapping: drawn.mapping };
    const section: Slide = { key: 'work-' + sequence++, phase: 'progress',
      say: drawn?.say || say, caption: facts.length > 1 ? drawn?.beat?.quote : caption,
      view: group.length > 1 ? 'trail' : 'spotlight', nodes: group, activity: group, ...diagram };
    // Without a new relationship, tool activity annotates the current drawing.
    // Keep the last public explanation even across very long bursts of tools.
    const prev = slides.at(-1);
    if (!caption && drawing && prev) {
      prev.activity = group;
      if (!prev.caption) prev.say = say;
    } else {
      if (diagram) drawing = section;
      else if (drawing) {
        section.map = drawing.map;
        section.view = drawing.view;
        section.nodes = drawing.nodes;
        section.title = drawing.title;
        section.change = drawing.change;
        section.composition = drawing.composition;
        section.series = drawing.series;
        section.backdrop = drawing.key;
      }
      slides.push(section);
      if (slides.length > 24) slides.splice(0, slides.length - 24);
    }
    group = [];
    facts = [];
    caption = '';
  };
  for (const step of steps) {
    if (step.kind === 'text') {
      const text = boardProse(step.text, false);
      const key = text.replace(/\s+/gu, ' ');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (facts.length) flush();
      const next = publicSlides(text, true, live ? slides : undefined);
      // Narration is coalesced, factual diagrams are not.
      if (awaitingNext && !next.length) continue;
      if (live && text === remark) awaitingNext = true;
      flush();
      facts = next;
      caption = text;
    } else if (step.kind === 'tool') {
      const label = activity(step);
      const status = !live && step.status === 'running' ? 'interrupted' : step.status;
      const last = group.at(-1);
      if (last && last.label === label && last.status === status) {
        last.count = (last.count || 1) + 1;
      } else {
        if (group.length === 4) flush();
        group.push({ ...item(label, group.length), count: 1, status });
      }
    }
  }
  flush();
  return slides;
}

function answerSlides(scene: LiveSketch | undefined, prose: string) {
  const slides: Slide[] = [];
  const flow = scene?.flow;
  const points = scene?.points || [];
  const cues: Direction[] = [...(scene?.cues || [])];
  const routes = routeSlides(flow, cues, iconFor, prose);
  if (!cues.some(c => c.view === 'trail')) slides.push(...routes);
  if (!scene?.cues?.length && points.length) {
    // Keep every point reachable in model order. Do not leave a lone
    // trailing point behind a group of four if it can share the last sheet.
    for (let i = 0; i < points.length;) {
      const take = points.length - i === 5 ? 3 : 4;
      const targets = points.slice(i, i + take).map(n => n.id);
      cues.push({ view: targets.length === 1 ? 'spotlight' : scene?.layout === 'compare' && targets.length === 2 ? 'compare' : 'cluster',
        targets, focus: targets.at(-1)!, gesture: 'underline' });
      i += targets.length;
    }
  }
  for (const cue of cues) {
    if (cue.view === 'trail') {
      // Keep adjacent paths on a single, stable sheet.
      if (routes.length && !slides.includes(routes[0])) slides.push(...routes);
      continue;
    }
    const nodes: CastNode[] = [];
    const lines: string[] = [];
    for (const id of cue.targets) {
      const point = points.find(p => p.id === id);
      if (point) {
        const detail = plain(point.text);
        nodes.push({ id, label: point.heading, icon: iconFor(point.heading),
          status: resolvePointStatus(point), statusText: pointStatusLabel(point), source: point.source, doodle: point.doodle,
          ...(cue.view === 'compare' && widthEm(detail) <= 28 && { detail }) });
        lines.push(point.heading + '，' + detail);
      }
    }
    if (nodes.length !== cue.targets.length || !nodes.length) continue;
    slides.push({ key: 'cue-' + cue.targets.join('-'), phase: 'answer', view: cue.view, direction: cue, nodes,
      say: lines.map(line => /[。！？.!?]$/.test(line) ? line : line + '。').join('') });
  }
  const chart = bars(scene?.evidenceTable);
  if (!slides.length && prose && !chart) slides.push(...publicSlides(prose, true, [], true));
  if (chart) slides.push(chart);
  const conclusion = scene?.conclusion?.text;
  if (!slides.length && (conclusion || (prose && !/[\x60]{3}|~~~|\|/.test(prose)))) {
    const say = conclusion ? plain(conclusion) : sentences(plain(prose))[0];
    if (say && say.length <= 200) {
      slides.push({ key: 'answer', phase: 'answer', view: 'spotlight', nodes: [], say });
    }
  }
  return slides;
}

function actions(slide: Slide): Action[] {
  const actions: Action[] = [];
  const { direction, nodes, view } = slide;
  if (slide.backdrop) return [];
  if (view === 'uncertain' && slide.graph) {
    for (const node of nodes) actions.push({ target: node.id, gesture: 'add', at: 0 });
    for (const edge of slide.graph.edges.filter(e => e.status === 'pending')) {
      actions.push({ target: linkId(edge.from, edge.to), gesture: 'add', at: edge.label || '待确认' });
    }
    return actions;
  }
  // A result may be spoken before its cause. Place the pictures by
  // causality, reveal them by the order in the quoted sentence.
  const spoken = view === 'cause' ? nodes.slice().sort((a, b) =>
    slide.say.indexOf(a.label) - slide.say.indexOf(b.label)) : nodes;
  for (const [i, node] of spoken.entries()) {
    const trigger = slide.say.includes(node.label) ? node.label : node.value;
    const at = i === 0 ? 0 : trigger || i * 0.4;
    actions.push({ target: node.id, gesture: 'add', at, duration: 0.48 });
    if (i && view === 'trail') {
      const target = slide.graph ? linkId(nodes[i - 1].id, node.id) : node.id;
      if (slide.graph) actions.push({ target, gesture: 'add', at, duration: 0.6 });
      actions.push({ target, gesture: 'send', at, duration: 0.65 });
    }
    if (node.id === direction?.focus) {
      actions.push({ target: node.id, gesture: direction.gesture, at: direction.at, duration: 0.74 });
    } else if (!direction && (node.status === 'failed' || view === 'bars' && node.ratio === 1)) {
      actions.push({ target: node.id, gesture: 'circle', at: node.value, duration: 0.58 });
    }
  }
  return actions;
}

// Values can change in place without remounting their diagram or losing a
// selected source. Keep distinct observations with similar labels separate.
function drawingSubject(part: Slide) {
  // Appending another entry to a live list must not close its citation.
  const growing = ['steps', 'topics', 'checklist', 'trend'].includes(part.view);
  const nodes = growing ? part.nodes.slice(0, 1) : part.nodes;
  return JSON.stringify([part.view, part.title, ...nodes.map(n => n.label)]);
}

function sheetFor(slides: Slide[], live: boolean) {
  let drawings: Slide[] = [];
  const latest = slides.at(-1);
  const question = slides.find(s => s.phase === 'question');
  for (const part of slides) {
    // Section names already have jump targets on the page. Keep their
    // narration in the player without drawing a second copy below them.
    if (part.key === 'sections') continue;
    if (live ? !part.beat || part.withdrawn : part.phase !== 'answer' || !part.nodes.length) continue;
    if (part.graph) {
      // A fork has several narrated paths but exactly one drawing. Show all
      // supplied edges together and retain unresolved links as questions.
      const index = drawings.findIndex(d => d.graph === part.graph);
      if (index < 0) drawings.push(part);
      else if (part.view === 'uncertain') drawings[index] = part;
      continue;
    }
    // A completed step may be echoed by the streaming tail. Equal rows
    // at distinct offsets within the answer still belong to their own chapter.
    if (live && part.beat) {
      const echoed = drawings.findIndex(d => d.beat?.quote === part.beat!.quote &&
        (d.key.startsWith('work-') || d.beat.start === part.beat!.start));
      if (echoed >= 0) {
        // The current tail owns its range and qualifications. A work step
        // may carry the same quote at a different offset or an older caveat.
        drawings[echoed] = part;
        continue;
      }
    }
    if (part.beat && correction.test(part.say)) {
      const prev = revisionTarget(drawings, part.say, part);
      if (prev) {
        drawings[drawings.indexOf(prev)] = { ...part, key: prev.key };
        continue;
      }
    }
    drawings.push(part);
  }
  if (live && drawings.length > progressLimit) {
    const history = (d: Slide) => d.key.startsWith('work-');
    let excess = drawings.filter(history).length - progressLimit;
    if (excess > 0) drawings = drawings.filter(d => !history(d) || excess-- <= 0);
  }
  // A source can move from a streaming tail to a completed step, or an
  // earlier drawing can be deleted. Neither should move an open quote to
  // its neighbour. Exclude numeric values so a correction keeps its region.
  const occurrences = new Map<string, number>();
  for (const [index, part] of drawings.entries()) {
    if (!part.beat) continue;
    const subject = drawingSubject(part);
    const occurrence = occurrences.get(subject) || 0;
    occurrences.set(subject, occurrence + 1);
    drawings[index] = { ...part, key: `fact-${subject}-${occurrence}` };
  }
  if (live && !drawings.length && question) drawings.push(question);
  const note = live && latest?.phase === 'progress' && !latest.beat ? latest.caption : undefined;
  const activity = live ? latest?.tasks || latest?.activity : undefined;
  return { drawings, note, activity, question: live && drawings.length && drawings[0] !== question ? question : undefined };
}

// The paper shows the complete geometry at once. Gestures are annotations,
// never timers. A cited pending edge remains dashed even at rest.
export function paperInk(part: Slide) {
  const held = part.graph
    ? [...part.graph.nodes.map(n => n.id), ...part.graph.edges.map(e => linkId(e.from, e.to))]
    : part.nodes.map(n => n.id);
  const tracks = actions(part).filter(t => t.gesture !== 'add' && t.gesture !== 'send')
    .map(t => ({ ...t, start: 0, end: 1 }));
  return { start: 0, end: 1, held, tracks, captions: [] };
}

export function storyForTurn(input: {
  opener?: Slide;
  steps: readonly RoomTraceStep[];
  todos?: readonly ProgressTodo[];
  live: boolean;
  remark: string;
  scene?: LiveSketch;
  prose: string;
  tables?: Comparison[];
  ready?: boolean;
  writingAnswer?: boolean;
}, readLive = liveSectionReader()) {
  const { opener, live, steps, scene, remark } = input;
  // BoardReading already filtered this public text before splitting off
  // the line being written. Filtering a closed prefix a second time can
  // strip its last code fence and move the earlier graph off the paper.
  const prose = input.ready && input.writingAnswer ? input.prose : boardProse(input.prose, live);
  const work = processSlides(steps, live, remark, opener);
  const tasks = progressSteps(input.todos, [], live).taskSteps;
  const focus = tasks.findIndex(t => t.state === 'running');
  const start = focus < 0 ? Math.max(0, tasks.length - 4) : Math.max(0, Math.min(tasks.length - 4, focus - 1));
  const visibleTasks = tasks.slice(start, start + 4).map((task, i) => ({
    ...item(plain(task.label), i), status: task.state === 'done' ? 'completed' : task.state === 'stopped' ? 'interrupted' : task.state,
  }));
  if (live && visibleTasks.length && !work.length) work.push({
    key: 'tasks', phase: 'progress', view: opener?.view || 'cluster', title: opener ? opener.title : '本轮任务',
    nodes: opener?.nodes || visibleTasks, map: opener?.map, backdrop: opener?.key, tasks: opener && visibleTasks,
    say: visibleTasks.map(t => t.label).join('，'),
  });
  if (live && prose) {
    // The writing lane has already removed the open line. Restore the
    // delimiter stripped by boardProse for the section reader only, so
    // completed rows are eligible in this frame without changing offsets.
    const pending = publicSlides(prose, false, work, false, input.ready
      ? (text, settled, figure) => readLive(text + '\n', settled, figure)
      : readLive);
    const previous = work.at(-1);
    if (pending.length && previous?.activity?.length) pending.at(-1)!.activity = previous.activity;
    work.push(...pending);
  }
  const last = work.at(-1);
  if (last && last.key !== 'tasks' && visibleTasks.length) last.tasks = visibleTasks;
  const final = live || scene?.finishing ? [] : answerSlides(scene?.revisionPending || scene?.finalIssue ? undefined : scene, prose);
  const slides = [...(opener ? [opener] : []), ...work, ...final];
  const sheet = sheetFor(slides, live);
  if (live && input.writingAnswer) {
    sheet.drawings = sheet.drawings.filter(part => part.phase !== 'question');
    sheet.question = undefined;
  }
  // Keep the narrated slide in the player. On paper its exact table is
  // already interactive above the text. Never suppress another occurrence.
  const tables = input.prose === prose ? input.tables : undefined;
  if (tables?.length) sheet.drawings = sheet.drawings.filter(({ beat }) =>
    !beat || !tables.some(t => t.start === beat.start && t.end === beat.end && prose.slice(t.start, t.end) === beat.quote));
  const local = !scene || scene.opening;
  const committed = !live || input.ready;
  // A short arrow may be just the first sentence in a longer paragraph.
  // Hoisting it breaks the paragraph boundary for every subsequent figure.
  // Keep the slide for narration and let the inline drawing own that span.
  if (local && (prose.includes('→') || committed && prose.includes('、'))) {
    const inlineCandidate = ({ beat, graph, view, nodes, limits, composition }: Slide) =>
      !graph && !limits?.length && beat && prose.slice(beat.start, beat.end) === beat.quote &&
      (view === 'trail' && nodes.length === 2 && beat.quote.includes('→') ||
        view === 'cluster' && !composition && /[：:].*、/u.test(beat.quote) && nodes.every(n => !n.status && !n.detail));
    if (sheet.drawings.some(inlineCandidate)) {
      const parts = answerParts(prose, tables);
      if (parts) sheet.drawings = sheet.drawings.filter(part => {
        const { beat } = part;
        if (!beat || !inlineCandidate(part)) return true;
        // When a group is only part of a sentence the inline illustration
        // already includes its introduction and qualifications. Never show
        // another copy above it while waiting for a second diagram.
        return !parts.some(p => {
          const start = p.end - p.markdown.length;
          if (start > beat.start || beat.end > p.end) return false;
          if (p.decision) return true;
          if (!committed || !p.branches || p.columns) return false;
          if (part.view === 'cluster') return p.branches.length === 1 && p.branches[0].mode === 'explain' &&
            (start < beat.start || beat.end < p.end);
          return p.branches.length === 1 && p.branches[0].mode === 'path' && p.branches[0].ordinal === undefined;
        });
      });
    }
  }
  let passages = local ? paperPassages(prose, sheet.drawings, committed) : undefined;
  if (local && !passages && sheet.drawings.length > 1) {
    // A sentence embedded in a paragraph cannot replace that paragraph.
    // Leave it with its surrounding text rather than moving every complete
    // list above the answer. The player still has the sentence's slide.
    const blocks = sheet.drawings.filter(({ beat, limits, key }) => {
      if (!beat || key.startsWith('work-')) return true;
      const end = limits?.at(-1)?.end ?? beat.end;
      return !prose.slice(prose.lastIndexOf('\n', beat.start - 1) + 1, beat.start).trim()
        && /^[ \t]*(?:\r?\n|$)/u.test(prose.slice(end));
    });
    if (blocks.length && blocks.length < sheet.drawings.length) {
      passages = paperPassages(prose, blocks, committed);
      if (passages) sheet.drawings = blocks;
    }
  }
  // An inline diagram may arrive before the first narrated illustration.
  // Put it on the same paper from the outset, so a later list can split
  // the tail without replacing the reader's SVG, scroll position or focus.
  if (local && opener && input.writingAnswer && !sheet.drawings.length && prose === input.prose &&
    /[|→↔]|->|[一多]对[一多]|[一多1NM]\s*[:：—–-]+\s*[一多1NM]|[（(]\s*[1NM]\s*[）)]|^```/imu.test(prose) &&
    answerParts(prose, tables, 0, live)?.some(p => p.ink || p.graph || p.decision?.examples)) {
    passages = [prose];
  }
  const offsets = passages?.map((gap, i) => {
    const previous = sheet.drawings[i - 1];
    const after = previous?.limits?.at(-1)?.end ?? previous?.beat?.end ?? 0;
    return prose.indexOf(gap, after);
  });
  // Reading a board needs neither a playhead nor word timings. Build those
  // lazily only if someone explicitly chooses the guided explanation.
  let clock: ReturnType<typeof compile> | undefined;
  return {
    slides, sheet: { ...sheet, passages, tables, offsets, ready: input.ready },
    get clock() {
      return clock ??= compile(slides.map(slide => ({ say: slide.say, do: actions(slide),
        board: slide.graph ? 'routes' : slide.backdrop || slide.key })));
    },
  };
}

export type Story = ReturnType<typeof storyForTurn>;
