import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBoardZones,
  extractNumberedPassages,
  isReportSketch,
  normalizeStatusCell,
  resolveBoardStage,
} from '../../web/src/features/team/board-sketch-model.ts';

test('schedule findings and data rows without a verdict do not invent a report, status or metric', () => {
  const scene = {
    nodes: [], notes: [], fromAnswer: true, finalized: true,
    columns: ['影片', '时长'], rows: [{ id: 'r', cells: ['P1-1', '25 分钟'] }],
    points: [
      { id: 'p1', kind: 'finding', heading: '最短用时', text: '75 分钟', quote: '75 分钟' },
      { id: 'p2', kind: 'change', heading: '顺序调整', text: 'B 放在 A 后', quote: 'B 放在 A 后' },
    ],
    evidenceRows: [
      { id: 'a', scenario: '第一场', detail: '09:00–09:25' },
      { id: 'b', scenario: '第二场', detail: '09:25–10:15' },
    ],
  };
  assert.equal(isReportSketch(scene, 'P1-1 影片如何排片？'), false);
  for (const layout of ['steps', 'outline', 'compare', 'report']) {
    assert.equal(isReportSketch({ ...scene, layout }, '代码审查结果复审'), layout === 'report');
  }
  const zones = buildBoardZones(scene, '75 分钟', { live: false, completed: true, report: false });
  assert.deepEqual(zones.claims.map(p => p.resolvedStatus), [undefined, undefined]);
  assert.deepEqual(zones.metrics, []);
  assert.equal(zones.evidenceTable.hasStatusCells, false);
  assert.equal(zones.evidenceTable.ariaLabel, '数据表');
  assert.deepEqual(zones.evidenceTable.columns, ['项目', '说明']);
  assert.deepEqual(zones.evidenceTable.rows.map(row => row.cells.map(c => c.raw)),
    [['第一场', '09:00–09:25'], ['第二场', '09:25–10:15']]);
});

test('mixed evidence keeps the status column aligned and counts only explicit verdicts', () => {
  const zones = buildBoardZones({
    layout: 'report', nodes: [], notes: [], evidenceRows: [
      { id: 'a', scenario: '基线', detail: '原始值' },
      { id: 'b', scenario: '回归测试', status: 'passed', detail: '符合预期' },
    ],
  }, '', { live: false, completed: true, report: true });
  assert.equal(zones.evidenceTable.hasStatusCells, true);
  assert.deepEqual(zones.evidenceTable.columns, ['场景', '状态', '说明']);
  assert.deepEqual(zones.evidenceTable.rows[0].cells.map(c => c.raw), ['基线', '—', '原始值']);
  assert.equal(zones.evidenceTable.rows[0].cells[1].badge, undefined);
  assert.equal(zones.evidenceTable.rows[1].cells[1].badge.status, 'passed');
  assert.deepEqual(zones.metrics.map(m => [m.key, m.value]), [['passed', 1]]);
});

test('opening preserves a question without inventing pending work, final points keep their optional illustration', () => {
  const empty = { nodes: [], notes: [], fromAnswer: false };
  const frame = buildBoardZones({ ...empty, stage: 'frame', opening: true, question: '保存了吗？', probes: ['核对保存'] }, '',
    { live: true, completed: false, report: false });
  assert.deepEqual(frame.todos, []);
  assert.deepEqual(frame.metrics, []);
  const final = buildBoardZones({ ...empty, stage: 'final', finalized: true, fromAnswer: true, points: [
    { id: 'a', kind: 'change', heading: '保存', text: '保存成功', quote: '保存成功', doodle: 'write' },
    { id: 'b', kind: 'next', heading: '复验', text: '待复验', quote: '待复验', doodle: 'read' },
  ] }, '保存成功\n\n待复验', { live: false, completed: true, report: true });
  assert.equal(final.claims[0].doodle, 'write');
  assert.equal(final.todos[0].doodle, 'read');
});

test('buildBoardZones deduplicates facts across conclusion, claims, and todos, and enforces flow vs subjects exclusivity', () => {
  const prose = [
    '全部 3 项改动已完成，仅 1 项待独立复测。',
    '缓存模块已修复并验证通过。',
    '集成回归尚待在预发环境复测。',
  ].join('\n\n');

  const scene = {
    layout: 'report',
    stage: 'final',
    finalized: true,
    version: 3,
    fromAnswer: true,
    nodes: [
      { id: 'n1', text: '入口', detail: '接收', icon: 'box', link: '转发' },
      { id: 'n2', text: '处理', detail: '执行', icon: 'tool' },
    ],
    notes: [],
    flow: {
      nodes: [
        { id: 's1', label: '网关', role: '入口', source: 1, quote: '全部 3 项改动已完成，仅 1 项待独立复测。' },
        { id: 's2', label: '缓存', role: '读取', source: 2, quote: '缓存模块已修复并验证通过。' },
      ],
      edges: [{ from: 's1', to: 's2', label: '查询' }],
    },
    conclusion: {
      text: '全部 3 项改动已完成，仅 1 项待独立复测。',
      quote: '全部 3 项改动已完成，仅 1 项待独立复测。',
      source: 1,
    },
    points: [
      // Duplicate of conclusion -> must be dropped
      { id: 'p0', kind: 'change', heading: '总结', text: '全部 3 项改动已完成，仅 1 项待独立复测。', source: 1, quote: '全部 3 项改动已完成，仅 1 项待独立复测。' },
      { id: 'p1', kind: 'change', status: 'passed', heading: '缓存修复', text: '缓存模块已修复并验证通过。', source: 2, quote: '缓存模块已修复并验证通过。' },
      // Duplicate of p1 -> must be dropped
      { id: 'p2', kind: 'change', status: 'passed', heading: '缓存修复', text: '缓存模块已修复并验证通过。', source: 2, quote: '缓存模块已修复并验证通过。' },
      // kind: next -> partitioned into Zone E (todos), NOT Zone B (claims)
      { id: 'p3', kind: 'next', heading: '预发复测', text: '集成回归尚待在预发环境复测。', source: 3, quote: '集成回归尚待在预发环境复测。' },
    ],
    evidenceRows: [
      { id: 'e1', scenario: '缓存命中', status: 'passed', detail: '427/427 通过', source: 2 },
      { id: 'e2', scenario: '预发集成', status: 'pending', detail: '待独立验证', source: 3 },
    ],
    crossed: ['旧方案：不建议合并'],
  };

  const zones = buildBoardZones(scene, prose, { live: false, completed: true, report: true });
  assert.equal(zones.stage, 'final');
  assert.equal(zones.version, 3);
  assert.equal(zones.claims.length, 1, 'duplicate conclusion/point and next item must not crowd Zone B');
  assert.equal(zones.claims[0].id, 'p1');
  assert.equal(zones.todos.length, 1, 'next item belongs exclusively in Zone E');
  assert.equal(zones.todos[0].id, 'p3');
  assert.equal(zones.hasFlow, true);
  assert.equal(zones.showSubjects, false, 'flow and top subjects timeline are mutually exclusive');
  assert.equal(zones.flowDegradedToList, false);
  assert.equal(zones.retracted.length, 1);

  // Structurally computed metrics
  const metricMap = Object.fromEntries(zones.metrics.map(m => [m.key, m.value]));
  assert.equal(metricMap.changed, 1);
  assert.equal(metricMap.passed, 1);
  assert.equal(metricMap.pending, 2); // 1 next todo + 1 pending evidence row
  assert.equal(metricMap.failed, undefined);

  // Numbered passages match source IDs for bidirectional hover highlighting
  assert.equal(zones.passages.length, 3);
  assert.equal(zones.claims[0].source, 2);
  assert.equal(zones.todos[0].source, 3);
});

test('flow with >6 nodes degrades to structured list and raw emoji cells normalize to text status badges', () => {
  const nodes = Array.from({ length: 7 }, (_, i) => ({ id: `s${i + 1}`, label: `节点${i + 1}` }));
  const edges = Array.from({ length: 6 }, (_, i) => ({ from: `s${i + 1}`, to: `s${i + 2}` }));
  const scene = {
    nodes: [],
    notes: [],
    fromAnswer: true,
    flow: { nodes, edges },
    columns: ['场景', '结果'],
    rows: [
      { id: 'r1', cells: ['单测', '✅'] },
      { id: 'r2', cells: ['回归', '❌'] },
      { id: 'r3', cells: ['灰度', '⏳'] },
    ],
  };

  const zones = buildBoardZones(scene, '正文', { live: false, completed: true, report: false });
  assert.equal(zones.flowDegradedToList, true);
  assert.equal(zones.evidenceTable.hasStatusCells, true);
  assert.deepEqual(zones.evidenceTable.rows.map(r => r.cells[1].badge?.label), ['通过', '失败', '未验']);
  assert.equal(normalizeStatusCell('🔄')?.label, '进行中');
});

test('lifecycle stage distinguishes frame, draft, final, partial (<100% coverage), and timeout draft_unfinalized', () => {
  const base = { nodes: [], notes: [], fromAnswer: false };
  assert.equal(resolveBoardStage(base, true, false), 'frame');
  assert.equal(resolveBoardStage({ ...base, fromAnswer: true }, true, false), 'draft');
  assert.equal(resolveBoardStage({ ...base, fromAnswer: true, finalized: true, coverage: { covered: 10, total: 10 } }, false, true), 'final');
  assert.equal(resolveBoardStage({ ...base, fromAnswer: true, finalized: true, coverage: { covered: 24, total: 31 } }, false, true), 'partial');
  assert.equal(resolveBoardStage({ ...base, fromAnswer: true, finalIssue: 'timeout' }, false, true), 'draft_unfinalized');
  assert.equal(extractNumberedPassages('一段\n\n```js\nconst a = 1;\n```\n\n二段').length, 2);
});

test('identical descriptions retain distinct failures and unknown checks, and evidence does not double count a scenario', () => {
  const points = ['同步', '导出', '同步', '上传', '登录'].map((heading, i) => ({
    id: 'p' + i, heading, kind: 'check', text: '实测结果', quote: '实测结果', source: 1,
    status: ['passed', 'failed', 'failed', 'pending', undefined][i],
  }));
  const zones = buildBoardZones({
    layout: 'report', nodes: [], notes: [], points,
    evidenceTable: { columns: ['场景', '状态', '原始值'], rows: [{ id: '1', cells: ['导出', '❌ 无法导出', '通过'] }] },
  }, '实测结果', { completed: true, live: false, report: true });
  assert.equal(zones.claims.length, 5);
  assert.equal(zones.claims.at(-1).resolvedStatus, undefined);
  assert.deepEqual(Object.fromEntries(zones.metrics.map(m => [m.key, m.value])), { passed: 1, failed: 2, pending: 1 });
  assert.equal(zones.evidenceTable.rows[0].cells[2].badge, undefined);
  const scene = { nodes: [], notes: [], coverage: { covered: 0, total: 11 } };
  assert.equal(resolveBoardStage({ ...scene, finalIssue: 'timeout' }, false, true), 'draft_unfinalized');
  assert.equal(resolveBoardStage({ ...scene, finishing: true }, false, true), 'draft');
});

test('progress keeps the authored order and counts statuses in order of first appearance', () => {
  const points = [
    ['finding', 'failed', 1], ['next', 'running', 1], ['finding', 'failed', 2],
    ['check', 'passed', 3], ['check', 'passed', 4], ['next', 'running', 4],
    ['change', 'running', 5], ['change', 'passed', 6],
  ].map(([kind, status, source], i) => ({
    id: 'p' + (i + 1), heading: '项目' + i, text: '内容' + i, kind, status, source, quote: String(source),
  }));
  const render = () => buildBoardZones({
    layout: 'report', fromAnswer: true, nodes: [], notes: [], points,
  }, '1\n\n2\n\n3\n\n4\n\n5\n\n6', { live: true, completed: false, report: true });
  const zones = render();
  assert.deepEqual(zones.claims.map(c => c.id), points.map(p => p.id));
  assert.deepEqual(zones.metrics.map(m => [m.key, m.value]), [
    ['failed', 2], ['running', 3], ['passed', 2], ['changed', 1],
  ]);
  points[1].status = 'passed';
  const updated = render();
  assert.deepEqual(updated.claims.map(c => c.id), zones.claims.map(c => c.id));
  assert.deepEqual(updated.metrics.map(m => [m.key, m.value]), [
    ['failed', 2], ['passed', 3], ['running', 2], ['changed', 1],
  ]);
});

test('the evidence table adds detail instead of repeating cards, preserving independent citations and revisions', () => {
  const point = { id: 'p1', kind: 'check', heading: '同步', text: '已通过', status: 'passed', source: 1 };
  const row = { id: 'e1', scenario: '同步', detail: point.text, status: point.status, source: 1 };
  const table = evidenceRows => buildBoardZones({
    layout: 'report', finalized: true, nodes: [], notes: [], points: [point], evidenceRows,
  }, '已通过\n\n复核记录', { live: false, completed: true, report: true }).evidenceTable;
  assert.equal(table([row]), undefined);
  const evidence = table([row, { ...row, id: 'e2', source: 2 }, { ...row, id: 'e3', before: '待查' },
    { ...row, id: 'e4', detail: '离线复测 3 次' }, { ...row, id: 'e5', status: 'failed' }]);
  assert.deepEqual(evidence.rows.map(r => r.id), ['e2', 'e3', 'e4', 'e5']);
});
