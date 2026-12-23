import test from 'node:test';
import assert from 'node:assert/strict';
import { storyForTurn, openingSlide } from '../../web/src/features/team/board-cast.ts';
import { partitionRoomTraceSteps } from '../../web/src/features/team/room-trace-text.ts';
import { compile, exposure, position, arrowCourse } from 'weave-cast';

const story = (opts = {}) => storyForTurn({ steps: [], live: true, prose: '', remark: '', ...opts });

test('opening depicts only the question, preserves alternatives and keeps links out of voice', () => {
  const shot = openingSlide('为什么 make_picture 只能收到文字，参考图在哪一层被拦住了？');
  assert.equal(shot.map.kind, 'routes');
  assert.equal(shot.map.missing, '参考图');
  assert.equal(openingSlide('你好'), undefined);
  const site = openingSlide('测试一下 https://site.example.com/?q=PRIVATE 的性能');
  assert.doesNotMatch(JSON.stringify(site), /PRIVATE/);
  assert.equal(site.view, 'cluster');
  assert.equal(site.nodes.length, 3);
  assert.equal(openingSlide('示例：a、b、c。'), undefined);
});

test('only completed public paragraphs and classified tool events can become a work scene', () => {
  const remark = '耗时包括：DNS → TLS → 完整下载。';
  const { processSteps, trailingText } = partitionRoomTraceSteps([
    { kind: 'thinking', text: 'PRIVATE' }, { kind: 'text', text: '<think>PRIVATE' },
    { kind: 'text', text: 'PRIVATE</think>' + remark },
    { kind: 'tool', name: 'browser_click', id: 'PRIVATE', output: 'PRIVATE', status: 'failed', arguments: { key: 'PRIVATE' } },
    { kind: 'text', text: '未完成的回答' },
  ], '', { settled: false });
  const result = story({ steps: processSteps, remark });
  assert.equal(trailingText, '未完成的回答');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|未完成/);
  assert.equal(result.slides[0].activity[0].status, 'failed');
  assert.equal(result.slides[0].caption, remark);
  assert.deepEqual(result.slides[0].nodes.map(n => n.label), ['DNS', 'TLS', '完整下载']);
  assert.equal(result.clock.shots[0].tracks.filter(t => t.gesture === 'send').length, 2);
});

test('a running task does not turn into a success when replayed and pending links stay unconnected', () => {
  const steps = [{ kind: 'tool', name: 'read', status: 'running' }];
  const scene = { flow: { nodes: [{ id: 's1', label: '开始' }, { id: 's2', label: '结束' }],
    edges: [{ from: 's1', to: 's2', status: 'pending' }] } };
  const result = story({ live: false, scene, steps });
  assert.equal(result.slides.length, 1);
  assert.equal(result.slides[0].nodes[0].status, 'interrupted');
});

test('amounts require the same unit and complete numeric cells', () => {
  const compare = value => story({ live: false, scene: { evidenceTable: { columns: ['阶段', '耗时'],
    rows: [{ cells: ['首页', '100 ms'] }, { cells: ['详情', value] }] } } }).slides;
  for (const text of ['200 s', '<200 ms', '-1 ms', '无记录', '200 ms（预计）']) assert.deepEqual(compare(text), []);
  assert.equal(compare('200 ms')[0].nodes[0].ratio, 0.5);
});

test('replay always resolves cues against the current sources, including corrections and deletions', () => {
  const cues = [{ view: 'compare', targets: ['p2', 'p1'], focus: 'p1', at: '限时', gesture: 'circle' }];
  const points = [{ id: 'p1', heading: '速度', text: '限时 10 分钟', before: '旧数据', source: 1 },
    { id: 'p2', heading: '成本', text: '免费', source: 2 }];
  const result = story({ live: false, scene: { points, cues } });
  assert.deepEqual(result.slides[0].nodes.map(n => n.source), [2, 1]);
  assert.ok(result.clock.shots[0].tracks[2].start > result.clock.shots[0].tracks[1].start);
  assert.doesNotMatch(JSON.stringify(result), /旧数据/);
  assert.equal(story({ live: false, scene: { points: points.slice(1), cues } }).slides.length, 0);
});

test('word-aligned ink is reversible, including Chinese mixed with English and movement along an edge', () => {
  const clock = compile([{ say: '先打开预览，接着打开 Preview。', do: ['打开', '预览', '打开', 'Preview']
    .map(at => ({ gesture: 'add', target: at, at })) }]);
  const tracks = clock.shots[0].tracks;
  assert.ok(tracks.every((track, i) => !i || track.start > tracks[i - 1].start));
  assert.equal(exposure(tracks[0], clock.duration).amount, 1);
  assert.equal(exposure(tracks[0], 0).amount, 0);
  const path = arrowCourse({ x: 0, y: 10 }, { x: 100, y: 10 }, []);
  assert.deepEqual(position(path, 0.5), { x: 50, y: 10 });
});

test('offline Markdown keeps the chart visible even with a conclusion, with a first stroke at zero', () => {
  const prose = '## 页面性能\n\n| 阶段 | 耗时 |\n| --- | --- |\n| 首页 | 20 ms |\n| 文章 | 90 ms |';
  const result = story({ live: false, scene: { conclusion: { text: '文章耗时更长。' } }, prose });
  assert.deepEqual(result.slides.map(s => s.view), ['bars']);
  assert.equal(result.clock.shots[0].tracks[0].start, 0);
  assert.ok(result.clock.shots[0].tracks[1].start > 0);
  const sections = story({ live: false, prose: '## 成本\n\n免费\n\n## 延迟\n\n2 秒' });
  assert.deepEqual(sections.slides[0].nodes.map(n => n.label), ['成本', '延迟']);
});

test('history ignores stale sketches, links and command parameters in spoken lines', () => {
  const result = story({
    live: false, scene: { revisionPending: true, points: [{ id: 'p1', heading: 'PRIVATE', text: 'PRIVATE' }] },
    steps: [
      { kind: 'tool', name: 'bash', summary: 'pnpm test PRIVATE' },
      { kind: 'text', text: '检查 [文章](https://site.test/PRIVATE)。\n~~~sh\necho PRIVATE\n~~~' },
    ], prose: '已经完成。',
  });
  assert.doesNotMatch(JSON.stringify(result.clock), /PRIVATE/);
  assert.equal(result.slides[0].nodes[0].label, '运行测试');
  assert.equal(openingSlide('帮我看 App.tsx 的性能'), undefined);
});

test('only confirmed before and after observations become animated values', () => {
  const render = text => story({ steps: [{ kind: 'text', text }], remark: text }).slides[0];
  const result = render('首屏耗时从 700 ms 降到 140 ms。');
  assert.equal(result.phase, 'progress');
  assert.equal(result.view, 'bars');
  assert.deepEqual(result.nodes.map(n => n.ratio), [1, 0.2]);
  for (const text of ['目标耗时从 700 ms 降到 140 ms。', '首屏耗时从 7 s 降到 140 ms。',
    '首屏耗时从 700 ms 升至 140 ms。', '能从 700 ms 降到 140 ms 吗？']) {
    assert.notEqual(render(text).view, 'bars');
  }
});

test('tool bursts annotate the current drawing, without replacing it or reenacting a tool per chapter', () => {
  const opener = openingSlide('为什么绘图工具只能收到文字，参考图在哪一层被拦住了？');
  const tools = Array.from({ length: 113 }, (_, i) => ({ kind: 'tool', name: i % 2 ? 'read' : 'grep', status: 'completed' }));
  const working = story({ opener, steps: tools });
  assert.equal(working.slides.length, 2);
  assert.equal(working.slides.at(-1).map, opener.map);
  assert.equal(working.slides.at(-1).activity.at(-1).label, '搜索内容');
  const remark = '图片传递：选择 → 上传 → 解析。';
  const later = story({ opener, steps: [{ kind: 'text', text: remark }, ...tools], remark });
  assert.equal(later.slides.length, 2);
  assert.deepEqual(later.slides[1].nodes.map(n => n.label), ['选择', '上传', '解析']);
  assert.equal(later.slides[1].caption, remark);
});

const stages = ['文字', '参考图', '解析', '上传', '请求', '绘制'].map((label, i) => ({
  id: 's' + (i + 1), label, source: i + 1,
}));
const links = [
  { from: 's1', to: 's3' }, { from: 's2', to: 's4' }, { from: 's3', to: 's5' },
  { from: 's4', to: 's5', label: '编号', status: 'pending' }, { from: 's5', to: 's6' },
];
const diagram = (edges = links, cues = [], nodes = stages) => story({ live: false, scene: { flow: { nodes, edges }, cues } });

test('a fork is a fixed drawing, with explicit uncertainty and no forward leak on scrub', () => {
  const { slides, clock: { shots } } = diagram();
  assert.deepEqual(slides.map(s => s.view), ['trail', 'trail', 'uncertain']);
  assert.equal(slides[0].graph, slides.at(-1).graph);
  assert.deepEqual(slides[0].nodes.map(n => n.id), ['s1', 's3', 's5', 's6']);
  assert.ok(shots[1].held.includes('s1>s3'));
  assert.ok(!shots[1].held.includes('s2>s4'));
  assert.ok(shots[2].held.includes('s2>s4'));
  assert.deepEqual(shots.flatMap(s => s.tracks.filter(t => t.gesture === 'send').map(t => t.target)),
    ['s1>s3', 's3>s5', 's5>s6', 's2>s4']);
  assert.ok(shots[2].tracks.some(t => t.target === 's4>s5' && t.gesture === 'add'));
  assert.match(slides[2].say, /编号.*待确认/);
  assert.ok(!JSON.stringify(shots[0]).includes('编号'));
});

test('stage revisions cannot animate old links, and uncovered confirmed branches are still drawn', () => {
  const cues = [{ view: 'trail', targets: ['s4','s5'], focus: 's5', gesture: 'circle' },
    { view: 'trail', targets: ['s2','s4'], focus: 's4', gesture: 'point' }];
  const result = diagram(links, cues);
  assert.equal(result.slides[0].direction.gesture, 'point');
  assert.equal(result.slides[1].nodes[0].id, 's1');
  assert.equal(result.clock.shots.flatMap(s => s.tracks).filter(t => t.gesture === 'send').length, 4);
  assert.equal(diagram(links, [], stages.map(n => ({ ...n, source: undefined }))).slides.length, 0);
  assert.equal(diagram([links[0], links[0]]).slides.length, 0);
  assert.equal(diagram([links[3]]).slides.length, 0);
  const cycle = diagram([links[0], { from: 's3', to: 's1' }]);
  assert.equal(cycle.slides.length, 2);
});

test('grouped comparisons preserve values and use independent, unit-safe row scales', () => {
  const compare = (value, columns = ['项目','甲','乙'], changes) => story({ live: false,
    scene: { evidenceTable: { columns, rows: [
      { cells: ['时延','25 ms','75 ms'], ...changes }, { cells: ['体积','80 KB',value] },
    ] } } }).slides;
  assert.deepEqual(compare('40 KB')[0].nodes.map(n => n.values.map(v => v.ratio)), [[1 / 3, 1], [1, .5]]);
  assert.equal(compare('40 KB')[0].nodes[1].values[1].text, '40 KB');
  for (const invalid of ['40 MB','-40 KB','约 40 KB','40 KB（估算）','<=40 KB','','40']) assert.deepEqual(compare(invalid), []);
  assert.deepEqual(compare('40 KB', ['项目','甲','甲']), []);
  assert.deepEqual(compare('40 KB', undefined, { before: ['时延','100 ms','100 ms'] }), []);
  const prose = '| 指标 | 甲 | 乙 | 丙 |\n| --- | --- | --- | --- |\n| 时延 | 3 s | 2 s | 1 s |\n| 错误 | 4 次 | 0 次 | 8 次 |';
  const slide = story({ live: false, prose }).slides[0];
  assert.deepEqual(slide.series, ['甲','乙','丙']);
  assert.deepEqual(slide.nodes[1].values.map(v => v.ratio), [.5, 0, 1]);
});

test('route narration quotes only the cited public line naming these nodes in order', () => {
  const scene = { flow: { nodes: stages.slice(0, 3), edges: [links[0]] } };
  const speak = prose => story({ live: false, scene, prose }).slides[0].say;
  const line = '文字交给服务解析。';
  assert.equal(speak(line), line);
  for (const prose of ['解析了这段文字。', '文字 https://private.test/SECRET 解析。', '文字可能交给服务解析。',
    '第一段。\n\n' + line, '~~~js\n' + line + '\n~~~']) {
    assert.equal(speak(prose), '从文字到解析。');
  }
});

test('comparison arithmetic is exact and never declares that the larger magnitude is better', () => {
  const prose = '| 指标 | 原来 | 现在 |\n| ---- | ---- | ---- |\n| 比例 | 0.1% | 0.3% |\n| 延迟 | 2.90 s | 1.3 s |\n| 次数 | 1 | 1 |';
  const rows = story({ live: false, prose }).slides[0].nodes;
  assert.deepEqual(rows.map(n => n.gap), ['现在比原来多 0.2 个百分点', '原来比现在多 1.60 s', '数值相同']);
});

test('five sourced observations remain reachable without explicit choreography', () => {
  const points = stages.slice(0, 5).map((n, i) => ({ id: 'p' + i, heading: n.label, text: n.label, source: n.source }));
  const result = story({ live: false, scene: { points } });
  assert.deepEqual(result.slides.map(s => s.nodes.length), [3, 2]);
  assert.deepEqual(result.slides.flatMap(s => s.nodes.map(n => n.source)), [1,2,3,4,5]);
});

test('public sentences become drawings without a tool boundary, explicit board syntax or a second model', () => {
  const quote = '传递路径：输入 → 校验 → 落库。';
  const render = prose => story({ prose });
  assert.deepEqual(render('传递路径：输入 → 校验 →').slides, []);
  const first = render(quote);
  assert.deepEqual(first.slides[0].nodes.map(n => n.label), ['输入', '校验', '落库']);
  assert.equal(first.slides[0].phase, 'progress');
  assert.equal(first.slides[0].beat.quote, quote);
  const tail = '首字节 110.20 ms，完整下载 730 ms。';
  for (let i = 1; i < tail.length; i++) assert.deepEqual(render(quote + tail.slice(0, i)), first);
  const ready = render(quote + tail);
  assert.deepEqual(ready.slides.map(s => s.view), ['trail', 'bars']);
  assert.deepEqual(ready.slides.at(-1).nodes.map(n => n.value), ['110.20 ms', '730 ms']);
  for (const { beat } of ready.slides) assert.equal((quote + tail).slice(beat.start, beat.end), beat.quote);
  const final = story({ prose: quote + tail, live: false });
  assert.deepEqual(final.slides.map(s => s.phase), ['answer', 'answer']);
  assert.deepEqual(ready.slides.map(s => s.nodes), final.slides.map(s => s.nodes));
});

test('corrected observations replace stale ink and a retracted or incomplete update never becomes a result', () => {
  const prose = '甲 1.0 s，乙 3.0 s。';
  const replacement = '更正：甲 1.0 s，乙 2.0 s。';
  const corrected = story({ prose: prose + replacement });
  assert.equal(corrected.slides.length, 1);
  assert.equal(corrected.slides[0].nodes[1].value, '2.0 s');
  assert.doesNotMatch(JSON.stringify(corrected), /3\.0 s/);
  assert.equal(story({ prose: prose + '撤回：结果尚未确认。' }).slides.length, 0);
  assert.equal(story({ prose: '甲 1.0 s，乙' }).slides.length, 0);
  const final = story({ prose: '本次未能完成测量。', live: false });
  assert.deepEqual(final.slides.at(-1).nodes, []);
  assert.equal(final.slides.at(-1).say, '本次未能完成测量。');
});

test('reports, guesses, negations, inconsistent units, examples and private fields do not create facts', () => {
  for (const prose of ['还没确认：下载 → 保存。','希望甲 1 s，乙 2 s。','甲 1 s，乙 2 ms。','甲 1 s，甲 3 s。','甲 1 s，乙约 2 s。',
    '预计甲 1 s，乙 2 s。','甲 1 s，乙 2 s？','例如：\n甲 → 乙。','A -> B? ','已失败：登录 → 保存。','目标从 5 s 降到 1 s。',
    '~~~sh\n甲 → 乙。\n~~~','> 甲 → 乙。','`甲 → 乙。`','甲 1 s，乙 2 s',
    '前文。<think>PRIVATE → 内容。</think>后文。','前文。<thinking>PRIVATE → 内容。']) {
    const result = story({ prose });
    assert.equal(result.slides.length, 0, prose);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  }
  const trace = partitionRoomTraceSteps([
    { kind: 'text', id: 'one', text: '完成。<thinking>PRIVATE → 错误。' },
    { kind: 'text', id: 'two', text: 'PRIVATE</thinking>前端负责页面，后端负责服务。' },
  ], '', { settled: false });
  assert.doesNotMatch(trace.trailingText, /PRIVATE/);
  const result = story({ prose: trace.trailingText });
  assert.equal(result.slides[0].view, 'cluster');
  assert.deepEqual(result.slides[0].nodes.map(n => [n.label,n.detail]), [['前端','页面'],['后端','服务']]);
  assert.ok(!result.clock.shots[0].tracks.some(t => t.gesture === 'send'));
});

test('paper preserves two facts across a tool boundary, even while the next aside is throttled', () => {
  const line = '文件路径：选择 → 上传 → 解析。';
  const text = line + '首页 12 ms，文章 48 ms。';
  const tail = story({ prose: text });
  const after = story({ steps: [
    { kind: 'text', id: 'a', text },
    { kind: 'tool', name: 'read', status: 'failed', arguments: { path: 'PRIVATE' } },
  ] });
  const facts = s => s.sheet.drawings.map(d => [d.view, d.beat.quote]);
  assert.deepEqual(facts(after), facts(tail));
  const keys = s => s.sheet.drawings.map(d => d.key);
  assert.deepEqual(keys(after), keys(tail));
  assert.deepEqual(keys(story({ prose: text.slice(line.length) })), [keys(tail)[1]]);
  const repeated = keys(story({ prose: text + '首页 22 ms，文章 57 ms。' }));
  assert.equal(new Set(repeated).size, 3);
  assert.equal(after.sheet.activity[0].status, 'failed');
  assert.doesNotMatch(JSON.stringify(after.sheet), /PRIVATE/);
  const fixed = story({ prose: text + '更正：首页 12 ms，文章 36 ms。' });
  assert.deepEqual(facts(fixed), [['trail', line], ['bars','更正：首页 12 ms，文章 36 ms。']]);
  assert.deepEqual(fixed.sheet.drawings.map(d => d.key), tail.sheet.drawings.map(d => d.key));
  const completed = story({ live: false, steps: [{ kind: 'text', text }], prose: '测量失败，暂时没有结论。' });
  assert.deepEqual(completed.sheet.drawings, []);
  assert.equal(completed.sheet.activity, undefined);
});

test('paper has one complete graph even when playback explains the same junction in multiple steps', () => {
  const cast = diagram();
  assert.ok(cast.slides.length > 1);
  assert.equal(cast.sheet.drawings.length, 1);
  assert.equal(cast.sheet.drawings[0].graph.nodes.length, stages.length);
  assert.equal(cast.sheet.drawings[0].graph.edges.length, links.length);
});
