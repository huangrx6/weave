import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRounds } from '../../web/src/features/team/board.ts';
import { partitionRoomTraceSteps } from '../../web/src/features/team/room-trace-text.ts';
import {
  boardNodeFiles,
  boardToolFiles,
  boardProse,
  extractPublicFinalText,
  hasBoardQuestion,
  formatDisambiguatedFilePills,
  isReadingDiagramPending,
  latestBoardRemark,
  latestReadingDiagram,
  publicAttempt,
  orderSketchRows,
  readingParts,
  readingSections,
  readingTools,
  scheduleBoardRemark,
  splitOpenUIAnswer,
  summarizeLiveBoardProgress,
} from '../../web/src/features/team/board-reading.ts';

test('local question excludes greetings while retaining questions with greetings', () => {
  assert.equal(hasBoardQuestion('  你好！'), false);
  assert.equal(hasBoardQuestion('Hi'), false);
  assert.equal(hasBoardQuestion('你好，能解释下这张表吗？'), true);
});

test('second aside appears after twelve seconds, coalesces bursts and cancels on completion', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const notes = ['first'];
  const firstAt = Date.now();
  t.mock.timers.tick(2000);
  const cancel = scheduleBoardRemark(firstAt, () => notes.push('superseded'));
  t.mock.timers.tick(6000);
  cancel();
  scheduleBoardRemark(firstAt, () => notes.push('second'));
  t.mock.timers.tick(3999);
  assert.deepEqual(notes, ['first']);
  t.mock.timers.tick(1);
  assert.deepEqual(notes, ['first', 'second']);
  const done = scheduleBoardRemark(Date.now(), () => notes.push('after final'));
  done();
  t.mock.timers.tick(15000);
  assert.deepEqual(notes, ['first', 'second']);
});

test('hand-drawn asides follow only completed public remarks and omit tool output, reasoning and repeated text', () => {
  const steps = [
    { kind: 'thinking', id: 't', text: 'PRIVATE' },
    { kind: 'text', id: 'a', text: '<think>PRIVATE</think>先核对 `save`。' },
    { kind: 'tool', name: 'read', id: 'r', output: 'PRIVATE' },
    { kind: 'text', id: 'b', text: '已找到**写入点**。' },
    { kind: 'text', id: 'repeat', text: '先核对   `save`。' },
    { kind: 'text', id: 'protocol', text: ':::board {"op":"hidden"}\n~~~pi-result\nPRIVATE\n~~~' },
    { kind: 'thinking', id: 't2', text: 'PRIVATE' },
    { kind: 'text', id: 'tail', text: '## 结果\n\n保留所有编辑。' },
  ];
  const { processSteps, trailingText } = partitionRoomTraceSteps(steps, '', { settled: false });
  assert.equal(latestBoardRemark(processSteps), '已找到**写入点**。');
  assert.equal(trailingText, '## 结果\n\n保留所有编辑。');
  assert.equal(latestBoardRemark([steps[0], steps[2], steps[5]]), '');
  assert.equal(boardProse('<think>未结束', true), '');
  assert.equal(boardProse('~~~txt\n:::board {"op":"example"}\n~~~', false), '~~~txt\n:::board {"op":"example"}\n~~~');
});

test('the recorded final message owns the answer even without a separating tool or thinking step', () => {
  const first = { kind: 'text', id: '1', text: '先核对写入点。' };
  const second = { kind: 'text', id: '2', text: '## 结果' };
  const third = { kind: 'text', id: '3', text: '保存成功。' };
  const steps = [first, second, third];
  const content = steps.map(s => s.text).join('\n\n');
  const project = finalContent => projectRounds([
    { kind: 'user_message', id: 'q', content: '保存了吗？' },
    { kind: 'agent_turn', id: 'a', resolved: true, content, payload: { userEventId: 'q', steps, finalContent } },
  ])[0];
  const finalContent = '## 结果\n\n保存成功。';
  const trace = partitionRoomTraceSteps(steps, content, { settled: true, finalContent });
  assert.deepEqual(trace.processSteps, [first]);
  assert.equal(trace.trailingText, finalContent);
  const result = project('<think>PRIVATE</think>\n:::board {"op":"hidden"}\n' + finalContent + '\n~~~pi-result\nPRIVATE\n~~~');
  assert.equal(result.source, finalContent);
  assert.equal(extractPublicFinalText(result.attempts.at(-1)), finalContent);
  const empty = project('');
  assert.equal(empty.source, '');
  assert.equal(empty.status, 'empty');
  assert.equal(extractPublicFinalText(empty.attempts.at(-1), content), '');
  assert.deepEqual(partitionRoomTraceSteps(steps, content, { finalContent: '' }).processSteps, steps);
});

test('replay and interleaved branch attempts preserve independent originals and receipt owners', () => {
  const turn = (id,userEventId,extra={}) => ({id,kind:'agent_turn',content:id,resolved:true,payload:{
    readingVersion:1,userEventId,steps:[{kind:'tool',id:'same',name:'read',status:'running',summary:'/tmp/x'}],...extra }});
  const first = turn('a','q',{stopped:true});
  const second = turn('b','q');
  const [q,r] = projectRounds([
    {kind:'user_message',id:'q',content:'Q'}, first, first,
    {kind:'user_message',id:'r',content:'R'}, turn('c','r'), second,
    {kind:'plan_proposal',id:'p',payload:{answerEventId:'b',createdThreadIds:['job']}},
    {kind:'child_receipt',id:'e',payload:{childThreadId:'job'}},
  ]);
  assert.equal(q.source,'b');
  assert.deepEqual(q.attempts.map(a=>a.id), ['a','b']);
  assert(!JSON.stringify(q.attempts).includes('/tmp'));
  assert.deepEqual(q.evidence.map(e=>e.id),['p','e']);
  assert.equal(r.source,'c');
  assert.equal(r.evidence,undefined);
  assert.deepEqual(readingTools(q.attempts).map(t=>t.status), ['interrupted','interrupted']);
});

test('long text, tables and code keep every row without any frame byte limit', () => {
  const e = {id:'a',payload:{}};
  const rows = Array.from({length:800},(_,i)=>'|'+i+'|'+ '长文本'.repeat(20)+'|');
  const table = '|序号|含义|\n|--|--|';
  const parts = readingParts(e,table+'\n'+rows.join('\n'));
  assert(parts.every(p=>p.text.startsWith(table)));
  assert.deepEqual(parts.flatMap(p=>p.text.split('\n').slice(2)),rows);
  const code = readingParts(e,'```ts\n'+rows.join('\n')+'\n```');
  assert.deepEqual(code.flatMap(p=>p.text.split('\n').slice(1,-1)),rows);
  assert.equal(code[1].line,50);
  const paragraph='文字'.repeat(45000);
  assert.equal(readingParts(e,paragraph)[0].text,paragraph);
  assert.equal(readingParts(e,'说明\n\n```pi-dag\n{"summary":"')[0].text,'说明');
  assert.equal(readingParts(e,'说明\n\n```pi-dag\n{"summary":"').length,1);
});

test('discard obsolete layout if later text changes a condition or a number', () => {
  const scene = {kind:'html'};
  const e = {id:'a',payload:{readingLog:[{ids:['a/0'],texts:['校验通过后合入 3 个文件'],outcome:'applied',scene}]}};
  assert.equal(readingParts(e,'校验通过后合入 3 个文件')[0].scene,scene);
  assert.equal(readingParts(e,'尚未合入 3 个文件')[0].scene,undefined);
  assert.equal(readingParts(e,'校验通过后合入 2 个文件')[0].scene,undefined);
});


test('blank lines retain source offsets, previews bound a single long block and unlinked plans remain visible', () => {
  const e = {id:'a',resolved:true,payload:{}};
  const rows = ['a', '', '', '    ', 'b', ...Array.from({length:150}, (_, i) => String(i))];
  const raw = '开头\n\n\n```ts\n' + rows.join('\n') + '\n```';
  const parts = readingParts(e, raw);
  assert.equal(parts[1].line, 5);
  assert.equal(parts[2].line, 53);
  assert.deepEqual(parts.slice(1).flatMap(p=>p.text.split('\n').slice(1,-1)), rows);
  assert.deepEqual(readingParts(e, raw, true), parts.slice(0, 2));
  const dag = '```pi-dag\n{"summary":"待确认的任务"}\n```';
  assert.equal(readingParts(e, dag)[0].text, dag);
  assert.deepEqual(readingParts(e, dag, false, true), []);
});

test('section navigation uses existing titles and exact labels and ignores source code', () => {
  const raw = ['引言'.repeat(340), '一、限制与边界', '存储层：不能超过 100。', '```ts', '# hidden', '```', '## 文件依据'].join('\n\n');
  const index = readingSections('answer', raw);
  assert.deepEqual(index, [
    { key: 'answer/1', title: '一、限制与边界', labels: ['存储层'] },
    { key: 'answer/6', title: '文件依据', labels: [] },
  ]);
  const parts = readingParts({id:'answer',payload:{}}, raw);
  assert(index.every(item => parts.some(p => p.key === item.key && p.text.includes(item.title))));
});

test('publicAttempt strips mid-run narration into finalContent and exposes latest applied diagram without leaking paths', () => {
  const scene = { version: 1, kind: 'html', alt: '架构图', html: '<div class="w-diagram">ok</div>', shellHtml: '<!doctype html>' };
  const rawEvent = {
    id: 't1',
    kind: 'agent_turn',
    resolved: true,
    content: '先扫描目录。\n\n## 最终结论\n\n核心模块边界清晰。',
    payload: {
      readingVersion: 1,
      steps: [
        { kind: 'text', text: '先扫描目录。' },
        { kind: 'tool', id: 'c1', name: 'read', status: 'done', summary: '/tmp/secret/path.cjs' },
        { kind: 'text', text: '## 最终结论\n\n核心模块边界清晰。' },
      ],
      readingLog: [
        { at: 10, phase: 'progress', kind: 'diagram', model: 'm', ids: ['t1'], outcome: 'applied', alt: '旧图', scene },
        { at: 20, phase: 'manual', kind: 'diagram', model: 'm', ids: ['t1'], outcome: 'pending' },
      ],
    },
  };
  const pub = publicAttempt(rawEvent);
  assert.equal(JSON.stringify(pub).includes('/tmp/secret'), false);
  assert.equal(extractPublicFinalText(pub), '## 最终结论\n\n核心模块边界清晰。');
  assert.equal(latestReadingDiagram(pub)?.scene, scene);
  assert.equal(isReadingDiagramPending(pub), true);
});

test('formatDisambiguatedFilePills filters globs and disambiguates duplicate basenames', () => {
  const pills = formatDisambiguatedFilePills([
    'electron/main/domains/team/index.cjs',
    'electron/main/ipc/index.cjs',
    'electron/main/domains/team/index.cjs',
    'electron/main/domains/*/ipc*.cjs',
    'README.md',
  ]);
  assert.deepEqual(pills, [
    { path: 'electron/main/domains/team/index.cjs', label: 'team/index.cjs' },
    { path: 'electron/main/ipc/index.cjs', label: 'ipc/index.cjs' },
    { path: 'README.md', label: 'README.md' },
  ]);
});

test('OpenUI preview takes priority while streaming, failed and archived edits preserve the last working view', () => {
  const first = 'root = Card([h])\nh = CardHeader("旧图", "有效摘要")';
  const second = 'root = Card([h])\nh = CardHeader("新图", "实时预览")';
  const applied = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: first } };
  const pending = { ...applied, outcome: 'pending', scene: { kind: 'openui', response: second } };
  const event = { payload: { readingLog: [applied, pending] } };
  assert.equal(latestReadingDiagram(event), pending);
  pending.outcome = 'invalid_openui';
  event.payload.readingLog.push({ kind: 'diagram', outcome: 'applied', archived: true });
  assert.equal(latestReadingDiagram(event), applied);
  assert.equal(isReadingDiagramPending(event), false);

  // Legacy custom Board(...) entries degrade to original text (ignored by latestReadingDiagram)
  const legacyBoard = {
    kind: 'diagram',
    outcome: 'applied',
    scene: { kind: 'openui', response: 'root = Board("旧自定义", "摘要", [a])\na = Note("要点", "内容")' },
  };
  assert.equal(latestReadingDiagram({ payload: { readingLog: [legacyBoard] } }), undefined);
});

test('a blank presentation or legacy custom Board header falls back to valid official OpenUI', () => {
  const good = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui',
    response: 'root = Card([h, c])\nh = CardHeader("T","S")\nc = CodeBlock("text", "root = Board(1, [])")' } };
  for (const response of ['', '   ', 'root = Board("T", "S", [])', 'not openui']) {
    const empty = { kind: 'diagram', outcome: 'pending', scene: { kind: 'openui', response } };
    assert.equal(latestReadingDiagram({ payload: { boardPresentation: empty, readingLog: [good, empty] } }), good);
  }
});

test('new analysis after a public update remains visible as a phase only', () => {
  const steps = [{ kind: 'text', text: '已检查配置' }, { kind: 'thinking', text: 'PRIVATE_REASONING' }];
  const project = (resolved = false) => projectRounds([
    { kind: 'user_message', id: 'q', content: 'Q' },
    { kind: 'agent_turn', id: 't', content: '已检查配置', resolved, payload: { steps, userEventId: 'q' } },
  ])[0];
  const round = project();
  assert.equal(round.status, 'thinking');
  assert.doesNotMatch(JSON.stringify(round), /PRIVATE_REASONING/);
  assert.equal(project(true).status, 'answered');
  assert.equal(extractPublicFinalText(project(true).attempts.at(-1)), '');
  steps.push({ kind: 'text', text: '继续核对' });
  assert.equal(project().status, 'writing');
});

test('canvas round projection carries live visual frames and explicit clears without reasoning', () => {
  const frame = { kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: 'root = Card([h])\nh = CardHeader("图","摘要")' } };
  for (const boardPresentation of [frame, null]) {
    const [round] = projectRounds([
      { kind: 'user_message', id: 'q', content: 'Q' },
      { kind: 'agent_turn', id: 't', content: '回答', resolved: false, payload: {
        readingVersion: 1, userEventId: 'q', streaming: true, boardPresentation, thinking: 'NEVER_SHOW',
        readingLog: [{ ...frame, scene: { ...frame.scene, response: 'old' } }],
      } },
    ]);
    assert.equal(latestReadingDiagram(round.attempts[0]), boardPresentation || undefined);
    assert.doesNotMatch(JSON.stringify(round.attempts), /NEVER_SHOW/);
  }
});

test('splitOpenUIAnswer isolates prose from fenced and streaming OpenUI blocks', () => {
  const closed = splitOpenUIAnswer(
    '推荐采用 OpenUI 官方库，兼顾交互与维护成本。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("方案对比", "核心结论")\n```',
  );
  assert.equal(closed.hasOpenUI, true);
  assert.equal(closed.closed, true);
  assert.equal(closed.title, '方案对比');
  assert.equal(closed.prose, '推荐采用 OpenUI 官方库，兼顾交互与维护成本。');
  assert.match(closed.openuiCode, /root = Card\(\[hdr\]\)/);

  const partial = splitOpenUIAnswer(
    '结论先行。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("流式图解")',
    { streaming: true },
  );
  assert.equal(partial.hasOpenUI, true);
  assert.equal(partial.closed, false);
  assert.equal(partial.title, '流式图解');
  assert.equal(partial.prose, '结论先行。');

  const plain = splitOpenUIAnswer('普通文本回答，不含 OpenUI 代码块。');
  assert.equal(plain.hasOpenUI, false);
  assert.equal(plain.prose, '普通文本回答，不含 OpenUI 代码块。');
});

test('summarizeLiveBoardProgress classifies bash safely without leaking commands or paths and collapses steps', () => {
  const raw = {
    id: 'live-1',
    kind: 'agent_turn',
    resolved: false,
    content: '',
    payload: {
      steps: [
        { kind: 'tool', id: '1', name: 'bash', status: 'done', summary: 'grep -Rn "secret_token" /tmp/private/repo' },
        { kind: 'tool', id: '2', name: 'bash', status: 'done', summary: 'find /tmp/private/repo -name "*.py"' },
        { kind: 'tool', id: '3', name: 'read', status: 'done', summary: '/tmp/private/repo/routes.py' },
        { kind: 'tool', id: '4', name: 'edit', status: 'done', summary: '/tmp/private/repo/routes.py' },
        { kind: 'tool', id: '5', name: 'read', status: 'done', summary: '/tmp/private/repo/schema.py' },
        { kind: 'tool', id: '6', name: 'bash', status: 'running', summary: 'pytest tests/unit/test_routes.py' },
      ],
    },
  };
  const pub = publicAttempt(raw);
  assert.equal(JSON.stringify(pub).includes('/tmp/private'), false);
  assert.equal(JSON.stringify(pub).includes('secret_token'), false);

  const summary = summarizeLiveBoardProgress(readingTools([pub]));
  assert.equal(summary.total, 6);
  assert.deepEqual(summary.modifiedFiles, ['routes.py']);
  assert.deepEqual(summary.readFiles, ['schema.py']);
  assert.deepEqual(summary.categories.map(c => [c.label, c.count, c.tone]), [
    ['搜索代码', 2, 'explore'],
    ['读取文件', 2, 'explore'],
    ['编辑文件', 1, 'edit'],
    ['运行测试', 1, 'verify'],
  ]);
  assert.deepEqual(summary.recentSteps.map(s => [s.label, s.file || '', s.count, s.status]), [
    ['搜索代码', '', 2, 'done'],
    ['读取文件', 'routes.py', 1, 'done'],
    ['编辑文件', 'routes.py', 1, 'done'],
    ['读取文件', 'schema.py', 1, 'done'],
    ['运行测试', '', 1, 'running'],
  ]);
});

test('an accepted manual redraw supersedes the inline answer without replacing it during a failed retry', () => {
  const make = title => ({ kind: 'diagram', outcome: 'applied', scene: { kind: 'openui', response: 'root = Card([CardHeader("' + title + '")])' } });
  const original = make('原图');
  const manual = { ...make('重绘'), phase: 'manual' };
  const event = { payload: { boardPresentation: original, readingLog: [manual, { phase: 'manual', outcome: 'invalid_openui' }] } };
  assert.equal(latestReadingDiagram(event), manual);
  const pending = { ...make('预览'), outcome: 'pending' };
  event.payload.boardPresentation = pending;
  assert.equal(latestReadingDiagram(event), pending);
  event.payload.boardPresentation = null;
  assert.equal(latestReadingDiagram(event), undefined);
});

test('live prose shows public text and never streams structural or decision fences', () => {
  const intro = '正在核对传参。';
  const program = '\n~~~openui\nroot = Card([head])\nhead = CardHeader("路径")\n~~~';
  const decision = '\n```pi-decision\n{"question":"是否继续？","options":["继续","停止"]}\n```';
  assert.equal(boardProse(intro, true), intro);
  for (const suffix of ['\n~~~open', '\nroot = Ca', program.slice(0, 20), program, program + decision.slice(0, 24)]) {
    assert.equal(boardProse(intro + suffix, true), intro);
  }
  assert.equal(boardProse(intro + program + decision, false), intro);
  assert.equal(boardProse('~~~js\nconst x = 3\n~~~', false), '~~~js\nconst x = 3\n~~~');
});

test('in-flight supplements stay with their answer and queued text moves exactly once on dispatch', () => {
  const user = (id, payload = {}) => ({ kind: 'user_message', id, content: id, payload });
  const turn = (id, userEventId, resolved) => ({ kind: 'agent_turn', id, content: id, resolved, payload: { userEventId } });
  const events = [
    user('q'), turn('a', 'q', false), user('r'), turn('b', 'r', false),
    user('extra', { steeredIntoAnswerEventId: 'a' }),
    user('later', { queuedAfterAnswerEventId: 'b' }),
  ];
  const live = projectRounds(events);
  assert.equal(live.length, 2);
  assert.equal(live[0].initialPrompt, 'q');
  assert.equal(live[0].prompt, 'q\nextra');
  assert.deepEqual(live[0].supplements, [{ id: 'extra', text: 'extra', queued: false }]);
  assert.deepEqual(live[1].supplements, [{ id: 'later', text: 'later', queued: true }]);
  const done = projectRounds([...events, turn('c', 'later', true)]);
  assert.equal(done.length, 3);
  assert.equal(done[1].supplements, undefined);
  assert.equal(done[2].prompt, 'later');
});

test('a settled board keeps the current attempt drawing, including interruptions but not stale streaming data', () => {
  const scene = { nodes: [], notes: [], crossed: ['旧条件'] };
  const live = { resolved: false, payload: { liveSketch: scene, thinking: 'PRIVATE' } };
  assert.equal(publicAttempt(live).payload.boardSketch, scene);
  assert.equal(publicAttempt({ ...live, resolved: true }).payload.boardSketch, undefined);
  for (const status of [{}, { interrupted: true }, { stopped: true }, { error: true }]) {
    const saved = publicAttempt({ resolved: true, payload: { ...status, boardSketch: scene, liveSketch: null } });
    assert.equal(saved.payload.boardSketch, scene);
    assert.equal(saved.payload.liveSketch, undefined);
  }
});

test('only explicit complete orders in public prose move the existing data rows', () => {
  const rows = ['甲', '乙', '丙'].map(id => ({ id, cells: [id, '1'] }));
  const moved = orderSketchRows(rows, '**顺序：丙 → 甲 → 乙**，其余条件不变。');
  assert.equal(moved[0], rows[2]);
  assert.equal(moved[1], rows[0]);
  assert.equal(moved[2], rows[1]);
  for (const prose of ['乙→甲→', '乙→甲→乙', '乙→丙→丁', '不要乙→丙→甲', '```乙→丙→甲```', '方案 乙→丙→甲 或者 甲→乙→丙']) {
    assert.equal(orderSketchRows(rows, prose), rows);
  }
  assert.equal(rows[0].id, '甲');
});

test('board previews use concrete paths of this attempt and keep raw arguments out of public activity', () => {
  const toolCalls = ['/work/ui/index.ts', 'lib/index.ts', 'lib/index.ts', '/outside/x', '../other.ts', '*.ts', 'https://host/a', 'folder/my file.ts']
    .map((path, id) => ({ id, name: 'read', summary: path, arguments: { path } }));
  toolCalls[0].summary = 'truncated…';
  toolCalls.push({ name: 'bash', summary: 'foo.ts' });
  const event = { id: 'e', payload: { toolCalls } };
  assert.deepEqual(boardToolFiles(event, '/work').map(x => x.label), ['ui/index.ts', 'lib/index.ts', 'my file.ts']);
  assert.doesNotMatch(JSON.stringify(publicAttempt(event)), /\/work\/|arguments|truncated/);
});

test('v2 ignores stale solver programs while preserving an explicit artist redraw', () => {
  const scene = { kind: 'openui', response: 'root = Card([CardHeader("流程")])' };
  const old = { kind: 'diagram', phase: 'ready', scene, outcome: 'applied' };
  const payload = { readingVersion: 2, boardPresentation: old, readingLog: [old] };
  assert.equal(latestReadingDiagram(publicAttempt({ payload })), undefined);
  const manual = { ...old, phase: 'manual' };
  payload.readingLog.push(manual);
  assert.equal(latestReadingDiagram(publicAttempt({ payload })), manual);
});

test('files belong to attempts of one board node, never to the whole worktree', () => {
  const tool = (name, path, status = 'completed') => ({ kind: 'tool', name, arguments: { path }, status });
  const turn = (id, userEventId, steps, error = false) => ({ id, kind: 'agent_turn', resolved: true, content: id,
    payload: { userEventId, steps, error, diffStats: { changedFiles: 41 } } });
  const events = [
    { id: 'q', kind: 'user_message', content: 'first' },
    turn('before', 'q', [tool('edit', './src/index.ts'), tool('read', '/work/docs/guide.md')], true),
    { id: 'sibling', kind: 'user_message', content: 'other' },
    turn('other', 'sibling', [tool('write', 'unrelated.ts')]),
    turn('after', 'q', [tool('edit', '/work/src/index.ts'), tool('write', 'test/index.ts'),
      tool('edit', 'failed.ts', 'failed'), tool('patch', '/work-other/unrelated.ts'), tool('bash', 'echo hi')]),
  ];
  const [first, sibling] = projectRounds(events);
  const diff = ['unrelated.ts', 'docs/guide.md', 'src/index.ts', 'test/index.ts', 'failed.ts'].map(path => ({ path }));
  const files = round => boardNodeFiles(round.attempts.map(a => events.find(e => e.id === a.id)), '/work', diff);
  assert.deepEqual(files(first).targets.map(t => t.label), ['src/index.ts', 'guide.md', 'test/index.ts', 'failed.ts']);
  assert.deepEqual(files(first).files.map(f => f.path), ['src/index.ts', 'test/index.ts']);
  assert.deepEqual(files(sibling).files.map(f => f.path), ['unrelated.ts']);
  assert.deepEqual(boardNodeFiles([], '/work', diff), { targets: [], files: [] });
  assert.equal(first.diff, undefined);
});

test('split reasoning stays out of the live text, public asides and final prose, while Markdown examples survive', () => {
  const steps = [
    { kind: 'text', id: 'a', text: '<think>PRIVATE' },
    { kind: 'text', id: 'b', text: 'MORE_PRIVATE</think>检查完成。' },
  ];
  const trace = (steps, options = { settled: false }) => partitionRoomTraceSteps(
    steps, steps.filter(s => s.kind === 'text').map(s => s.text).join('\n\n'), options,
  );
  assert.equal(trace(steps.slice(0, 1)).trailingText, '');
  assert.equal(trace(steps).trailingText, '检查完成。');
  const updated = [...steps,
    { kind: 'tool', id: 't', name: 'read' },
    { kind: 'text', id: 'c', text: '短句。' },
    { kind: 'text', id: 'd', text: '<thinking>PRIVATE</thinking>正文' },
  ];
  const live = trace(updated);
  assert.equal(latestBoardRemark(live.processSteps), '检查完成。');
  assert.equal(live.trailingText, '短句。\n\n正文');
  const finalContent = '短句。\n\n<thinking>PRIVATE</thinking>正文';
  const final = trace(updated, { settled: true, finalContent });
  assert.deepEqual(final.processSteps, live.processSteps);
  assert.equal(final.trailingText, live.trailingText);
  assert.equal(boardProse(finalContent, false), live.trailingText);
  const example = '~~~xml\n<think>示例</think>\n~~~';
  assert.equal(boardProse(example, false), example);
  assert.equal(boardProse('短句。\n<think>PRIVATE', true), '短句。');
});
