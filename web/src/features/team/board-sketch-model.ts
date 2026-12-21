import type { SketchCheck } from './BoardChecks';
import type { BoardFlowData } from './BoardFlow';

export type BoardStatus = 'passed' | 'pending' | 'failed' | 'running';
export type BoardLifecycleStage = 'frame' | 'draft' | 'final' | 'partial' | 'draft_unfinalized';

export type SketchSubject = {
  id: string;
  text: string;
  detail: string;
  icon: string;
  link?: string;
  before?: string;
  oldDetail?: string;
  revised?: boolean;
};

export type SketchPoint = {
  id: string;
  kind?: 'finding' | 'change' | 'check' | 'next';
  status?: BoardStatus;
  heading: string;
  text: string;
  source?: number;
  quote: string;
  before?: string;
  oldHeading?: string;
  revised?: boolean;
};

export type SketchEvidenceRow = {
  id: string;
  scenario: string;
  status: BoardStatus;
  detail: string;
  source?: number;
  quote?: string;
  before?: string;
  revised?: boolean;
};

export type SketchEvidenceTable = {
  columns: string[];
  rows: { id: string; cells: string[]; before?: string[]; status?: BoardStatus; source?: number }[];
  source?: number;
};

export type SketchCoverage = {
  covered: number;
  total: number;
};

export type LiveSketch = {
  stage?: 'frame' | 'draft' | 'final' | 'partial';
  version?: number;
  startedAt?: number;
  knownConditions?: string[];
  coverage?: SketchCoverage;
  draftFrozen?: boolean;
  checkPending?: boolean;
  checks?: SketchCheck[];
  finishing?: boolean;
  finalized?: boolean;
  finalIssue?: 'length' | 'partial' | 'timeout';
  layout?: 'steps' | 'compare' | 'outline' | 'report';
  flow?: Pick<BoardFlowData, 'nodes' | 'edges'>;
  points?: SketchPoint[];
  evidenceRows?: SketchEvidenceRow[];
  evidenceTable?: SketchEvidenceTable;
  conclusion?: { text: string; quote: string; source?: number; before?: string; revised?: boolean };
  probes?: string[];
  sourceOnly?: boolean;
  opening?: boolean;
  revisionPending?: boolean;
  columns?: string[];
  rows?: { id: string; cells: string[]; before?: string[] }[];
  crossed?: string[];
  title?: string;
  nodes: SketchSubject[];
  focus?: string;
  notes: { id: string; text: string; before?: string }[];
  question?: string;
  fromAnswer: boolean;
};

export type NormalizedStatusBadge = {
  status: BoardStatus;
  label: string;
  note?: string;
};

export type BoardMetricPill = {
  key: string;
  label: string;
  value: number | string;
  status: BoardStatus;
};

export type BoardTodoItem = {
  id: string;
  heading?: string;
  text: string;
  source?: number;
  quote?: string;
  kind: 'next' | 'probe' | 'question';
  before?: string;
  revised?: boolean;
};

export type NumberedPassage = {
  id: number;
  text: string;
};

export type UnifiedEvidenceTable = {
  ariaLabel: string;
  columns: string[];
  rows: Array<{
    id: string;
    cells: Array<{ raw: string; before?: string; badge?: NormalizedStatusBadge }>;
    source?: number;
    quote?: string;
    revised?: boolean;
  }>;
  hasStatusCells: boolean;
  ordered?: boolean;
};

export type BoardZonesModel = {
  stage: BoardLifecycleStage;
  version: number;
  conclusion?: LiveSketch['conclusion'];
  metrics: BoardMetricPill[];
  claims: Array<SketchPoint & { resolvedStatus?: BoardStatus }>;
  showSubjects: boolean;
  hasFlow: boolean;
  flowDegradedToList: boolean;
  flow?: Pick<BoardFlowData, 'nodes' | 'edges'>;
  evidenceTable?: UnifiedEvidenceTable;
  checks: SketchCheck[];
  checkPending: boolean;
  todos: BoardTodoItem[];
  retracted: string[];
  coverage?: SketchCoverage;
  passages: NumberedPassage[];
  hasStructuredContent: boolean;
};

export const STATUS_LABELS: Record<BoardStatus, string> = {
  passed: '通过',
  pending: '未验',
  failed: '失败',
  running: '进行中',
};

export const MAX_FLOW_DIAGRAM_NODES = 6;

const STATUS_PATTERNS: Array<{ re: RegExp; status: BoardStatus; label: string }> = [
  { re: /^(?:✅|✔|✓|通过|已通过|已验证|PASS(?:ED)?|OK)(?:\s*[·•:\-—]\s*(.+))?$/i, status: 'passed', label: '通过' },
  { re: /^(?:🔧|已修复|已改动|FIXED)(?:\s*[·•:\-—]\s*(.+))?$/i, status: 'passed', label: '已修复' },
  { re: /^(?:❌|✗|✘|✖|失败|未通过|不通过|FAIL(?:ED)?|ERROR)(?:\s*[·•:\-—]\s*(.+))?$/i, status: 'failed', label: '失败' },
  { re: /^(?:⏳|⚠️?|❓|\?|未验|未验证|待验证|待确认|待办|待独立验证|PENDING|TODO|UNVERIFIED)(?:\s*[·•:\-—]\s*(.+))?$/i, status: 'pending', label: '未验' },
  { re: /^(?:🔄|▶|进行中|核验中|执行中|RUNNING|IN[_ ]PROGRESS)(?:\s*[·•:\-—]\s*(.+))?$/i, status: 'running', label: '进行中' },
];

export function normalizeStatusCell(raw: string): NormalizedStatusBadge | undefined {
  const trimmed = String(raw || '').trim().replace(/^(✅|✔|✓|❌|✗|✘|✖|⏳|⚠️?|❓|🔄)\s+(?=[^·•:\-—])/, '$1 · ');
  if (!trimmed) return undefined;
  for (const entry of STATUS_PATTERNS) {
    const match = trimmed.match(entry.re);
    if (match) {
      return { status: entry.status, label: entry.label, note: match[1]?.trim() || undefined };
    }
  }
  return undefined;
}

export function resolveBoardStage(scene: LiveSketch, live: boolean, completed: boolean): BoardLifecycleStage {
  const incompleteCoverage = Boolean(scene.coverage && scene.coverage.total > 0 && scene.coverage.covered < scene.coverage.total);
  if (scene.finalIssue === 'timeout') return 'draft_unfinalized';
  if (scene.finishing) return 'draft';
  if (scene.finalized && !incompleteCoverage) return 'final';
  if (scene.finalIssue === 'partial' || scene.finalIssue === 'length' || (incompleteCoverage && !live)) return 'partial';
  if (completed && !scene.finalized) {
    if (scene.fromAnswer || scene.points?.length || scene.flow?.nodes?.length || scene.nodes?.length || scene.checks?.length) {
      return 'draft_unfinalized';
    }
  }
  if (scene.stage === 'partial') return 'partial';
  if (scene.stage === 'draft' || scene.fromAnswer || scene.points?.length || scene.flow?.nodes?.length) return 'draft';
  return 'frame';
}

export function factFingerprint(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s，。、；：！？,.!?:;()（）【】[\]「」"'`*_~-]/g, '');
}

function isDuplicateFact(text: string, seen: Set<string>): boolean {
  const fp = factFingerprint(text);
  if (!fp) return true;
  if (seen.has(fp)) return true;
  seen.add(fp);
  return false;
}

export function resolvePointStatus(point: SketchPoint): BoardStatus | undefined {
  if (point.status) return point.status;
  if (point.kind === 'finding') return 'failed';
  if (point.kind === 'next') return 'pending';
  return point.kind === 'change' ? 'passed' : undefined;
}

// Mirrors backend publicPassages() splitting so passage IDs in Zone F match
// `point.source`, `conclusion.source`, and `flow.nodes[].source`.
export function extractNumberedPassages(prose: string): NumberedPassage[] {
  if (!prose?.trim()) return [];
  let fence = '';
  const keptLines: string[] = [];
  for (const line of prose.split('\n')) {
    const mark = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
    if (!fence && mark) fence = mark;
    else if (fence && mark?.startsWith(fence)) fence = '';
    else if (!fence) keptLines.push(line);
  }
  const paragraphs = keptLines.join('\n').split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  const parts: string[] = [];
  for (const paragraph of paragraphs) {
    for (let i = 0; i < paragraph.length; i += 640) parts.push(paragraph.slice(i, i + 640));
  }
  return parts.map((text, index) => ({ id: index + 1, text }));
}

export function resolvePassageIdForQuote(
  source: number | undefined,
  quote: string | undefined,
  passages: readonly NumberedPassage[],
): number | undefined {
  if (source != null && passages[source - 1]?.id === source) return source;
  if (!quote?.trim() || !passages.length) return undefined;
  const target = factFingerprint(quote);
  if (!target) return undefined;
  for (const p of passages) {
    const fp = factFingerprint(p.text);
    if (fp === target || (target.length >= 8 && (fp.includes(target) || target.includes(fp)))) {
      return p.id;
    }
  }
  return undefined;
}

function buildEvidenceTable(
  scene: LiveSketch,
  claims: BoardZonesModel['claims'],
  orderedRows?: { id: string; cells: string[]; before?: string[] }[],
): UnifiedEvidenceTable | undefined {
  if (scene.evidenceRows?.length) {
    // Preserve independent evidence, corrections and alternate sources.
    const rows = scene.evidenceRows.filter(row => row.revised || row.before || !claims.some(point =>
      point.heading.trim() === row.scenario.trim() && point.text.trim() === row.detail.trim()
      && point.resolvedStatus === row.status && point.source === row.source
      && (!row.quote || point.quote === row.quote)));
    if (!rows.length) return undefined;
    return {
      ariaLabel: '验证证据表',
      columns: ['场景', '状态', '说明'],
      rows: rows.map(row => ({
        id: row.id,
        source: row.source,
        quote: row.quote,
        revised: row.revised,
        cells: [
          { raw: row.scenario },
          { raw: STATUS_LABELS[row.status], badge: { status: row.status, label: STATUS_LABELS[row.status] } },
          { raw: row.detail || '—', before: row.before },
        ],
      })),
      hasStatusCells: true,
    };
  }
  if (scene.evidenceTable?.columns?.length && scene.evidenceTable.rows?.length) {
    let hasStatusCells = false;
    const rows = scene.evidenceTable.rows.map(row => ({
      id: row.id,
      source: row.source ?? scene.evidenceTable!.source,
      cells: row.cells.map((cell, idx) => {
        const badge = /状态|结果|结论|status|result|outcome/i.test(scene.evidenceTable!.columns[idx]) ? normalizeStatusCell(cell) : undefined;
        if (badge) hasStatusCells = true;
        return { raw: cell, before: row.before?.[idx], badge };
      }),
    }));
    return {
      ariaLabel: '验证证据表',
      columns: scene.evidenceTable.columns,
      rows,
      hasStatusCells,
    };
  }
  const rowsSource = orderedRows || scene.rows;
  if (scene.columns?.length && rowsSource?.length) {
    let hasStatusCells = false;
    const rows = rowsSource.map(row => ({
      id: row.id,
      cells: row.cells.map((cell, idx) => {
        const badge = /状态|结果|结论|status|result|outcome/i.test(scene.columns![idx]) ? normalizeStatusCell(cell) : undefined;
        if (badge) hasStatusCells = true;
        return { raw: cell, before: row.before?.[idx], badge };
      }),
    }));
    return {
      ariaLabel: hasStatusCells ? '验证结果表' : '题面数据',
      columns: scene.columns,
      rows,
      hasStatusCells,
      ordered: Boolean(orderedRows && scene.rows && orderedRows !== scene.rows),
    };
  }
  return undefined;
}

export function computeConclusionMetrics(params: {
  claims: ReadonlyArray<SketchPoint & { resolvedStatus?: BoardStatus }>;
  todos: ReadonlyArray<BoardTodoItem>;
  evidenceTable?: UnifiedEvidenceTable;
  checks: ReadonlyArray<SketchCheck>;
  checkPending: boolean;
}): BoardMetricPill[] {
  const { claims, todos, evidenceTable, checks, checkPending } = params;
  const pills: BoardMetricPill[] = [];
  const changedCount = claims.filter(c => c.kind === 'change' && c.resolvedStatus === 'passed').length;
  // Match the same scenario across sections once, preserving conflicting outcomes.
  const counts = { passed: 0, pending: 0, failed: 0, running: 0 };
  const seen = new Set<string>();
  const count = (name: string, status: BoardStatus) => {
    const key = JSON.stringify([name.trim().replace(/\s+/g, ' '), status]);
    if (seen.has(key)) return;
    seen.add(key);
    counts[status]++;
  };
  for (const c of claims) {
    if (c.resolvedStatus && (c.kind !== 'change' || c.resolvedStatus !== 'passed')) {
      count(c.heading || c.text, c.resolvedStatus);
    }
  }
  for (const t of todos) if (t.kind === 'next') count(t.heading || t.text, 'pending');
  if (evidenceTable?.hasStatusCells) {
    for (const row of evidenceTable.rows) {
      const status = (['failed', 'running', 'pending', 'passed'] as const)
        .find(s => row.cells.some(c => c.badge?.status === s));
      if (status) count(row.cells.find(c => !c.badge)?.raw || row.id, status);
    }
  }
  const { pending: pendingTotal, failed: failedTotal, passed: passedTotal, running: runningTotal } = counts;

  if (changedCount > 0) {
    pills.push({ key: 'changed', label: '已改动', value: changedCount, status: 'passed' });
  }
  if (passedTotal > 0) {
    pills.push({ key: 'passed', label: '通过', value: passedTotal, status: 'passed' });
  }
  if (checks.length > 0) {
    pills.push({ key: 'checks', label: '桌面复算', value: checks.length, status: 'passed' });
  }
  if (pendingTotal > 0) {
    pills.push({ key: 'pending', label: '待验证', value: pendingTotal, status: 'pending' });
  }
  if (runningTotal > 0 || checkPending) {
    pills.push({ key: 'running', label: checkPending ? '核验中' : '进行中', value: runningTotal || '…', status: 'running' });
  }
  if (failedTotal > 0) {
    pills.push({ key: 'failed', label: '失败', value: failedTotal, status: 'failed' });
  }

  return pills;
}

export function buildBoardZones(
  scene: LiveSketch,
  prose: string,
  options: { live: boolean; completed: boolean; report: boolean; orderedRows?: { id: string; cells: string[]; before?: string[] }[] },
): BoardZonesModel {
  const { live, completed, report, orderedRows } = options;
  const stage = resolveBoardStage(scene, live, completed);
  const passages = extractNumberedPassages(prose);
  const seenFacts = new Set<string>();

  const conclusion = scene.conclusion && (stage === 'final' || stage === 'partial' || !report || (live && scene.fromAnswer))
    ? {
      ...scene.conclusion,
      source: resolvePassageIdForQuote(scene.conclusion.source, scene.conclusion.quote, passages),
    }
    : undefined;

  if (conclusion) {
    seenFacts.add(factFingerprint(conclusion.text));
  }

  const claims: Array<SketchPoint & { resolvedStatus?: BoardStatus }> = [];
  const todos: BoardTodoItem[] = [];
  const identities = new Set<string>();
  for (const point of scene.points || []) {
    const resolvedSource = resolvePassageIdForQuote(point.source, point.quote, passages);
    const resolvedStatus = resolvePointStatus(point);
    const key = JSON.stringify([point.kind, point.heading.trim(), point.text.trim(), resolvedStatus, resolvedSource ?? point.quote]);
    if (identities.has(key)) continue;
    identities.add(key);
    if (point.text.trim() === conclusion?.text.trim() && /^(总结|结论|本轮结论)$/.test(point.heading)
      && !point.status && !['next', 'finding'].includes(point.kind || '')) continue;
    seenFacts.add(factFingerprint(point.text));

    if (point.kind === 'next' && resolvedStatus === 'pending') {
      todos.push({
        id: point.id,
        heading: point.heading,
        text: point.text,
        source: resolvedSource,
        quote: point.quote,
        kind: 'next',
        before: point.before,
        revised: point.revised,
      });
    } else {
      claims.push({
        ...point,
        source: resolvedSource,
        resolvedStatus,
      });
    }
  }

  // Add open probes / pending question to Zone E only during frame/draft (or if still open)
  if (!completed && !conclusion) {
    if (scene.question && !isDuplicateFact(scene.question, seenFacts)) {
      todos.push({ id: 'question', text: scene.question, kind: 'question' });
    }
    for (const [idx, probe] of (scene.probes || []).entries()) {
      if (!isDuplicateFact(probe, seenFacts)) {
        todos.push({ id: `probe-${idx}`, text: probe, kind: 'probe' });
      }
    }
  }

  // Zone C: Dependency graph appears ONLY when there are real dependencies (edges.length > 0).
  // Mutually exclusive with top subjects chain (二选一).
  const rawFlow = scene.flow;
  const hasFlow = Boolean(rawFlow && rawFlow.nodes.length >= 2 && rawFlow.edges.length > 0);
  const flowDegradedToList = Boolean(hasFlow && rawFlow!.nodes.length > MAX_FLOW_DIAGRAM_NODES);
  const flow = hasFlow
    ? {
      nodes: rawFlow!.nodes.map(node => ({
        ...node,
        source: resolvePassageIdForQuote((node as { source?: number }).source, node.quote, passages),
      })),
      edges: rawFlow!.edges,
    }
    : undefined;

  // Hide top subjects chain when dependency flow is already showing the flow (二选一) or in report layout.
  const showSubjects = !report && !hasFlow && scene.nodes.length > 0;

  // Zone D: evidence and desktop checks.
  const evidenceTable = buildEvidenceTable(scene, claims, orderedRows);
  const checks = scene.checks || [];
  const checkPending = Boolean(scene.checkPending);

  const metrics = computeConclusionMetrics({
    claims,
    todos,
    evidenceTable: scene.evidenceTable || scene.evidenceRows?.length ? evidenceTable : undefined,
    checks,
    checkPending,
  });

  const retracted = (scene.crossed || []).filter(Boolean);
  const coverage = scene.coverage;

  const hasStructuredContent = Boolean(
    conclusion || claims.length > 0 || hasFlow || evidenceTable || checks.length > 0 || todos.length > 0,
  );

  return {
    stage,
    version: scene.version || 1,
    conclusion,
    metrics,
    claims,
    showSubjects,
    hasFlow,
    flowDegradedToList,
    flow,
    evidenceTable,
    checks,
    checkPending,
    todos,
    retracted,
    coverage,
    passages,
    hasStructuredContent,
  };
}
