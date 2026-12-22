const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: next } = require('node:timers/promises');
const { applyCheck, checkInputs, reviseTable, sourceTable } = require('../../electron/main/domains/team/board-checks.cjs');
const { startLiveBoard } = require('../../electron/main/domains/team/board-live-director.cjs');

const question = '每道工序仅一台设备，顺序必须一致。用时（分钟）依次为剪辑、调色、导出。数据为 A(4,8,3)、B(7,2,6)、C(3,5,7)、D(6,4,2)。';
const correction = 'B 是 (2,2,6)，其他条件不变。';
const table = {
  columns: ['片名', '剪辑', '调色', '导出'],
  rows: ['A483', 'B726', 'C357', 'D642'].map(s => ({ id: s[0], cells: [...s] })),
};
const edited = { ...table, rows: table.rows.map(r => r.id === 'B' ? { ...r, cells: [...'B226'] } : r) };
const cmd = args => JSON.stringify({ op: 'check', ...args });
const attempt = (inputs, args) => applyCheck({}, inputs, cmd(args))?.checks[0];

test('a directly named tuple table can appear even before the model connects', () => {
  const input = '全部按录入、校对的顺序完成。数据为 P(2,3)、Q(4,5)。';
  const seed = sourceTable(input);
  assert.deepEqual(seed.columns, ['对象', '录入', '校对']);
  assert.deepEqual(seed.rows[1].cells, ['Q', '4', '5']);
  assert.equal(sourceTable(input + '其他按装订、运输的顺序完成。'), undefined);
  assert.equal(sourceTable(input.replace('4,5', '4,5,6')), undefined);
});

test('trial and column values are computed from complete grounded tuples, never model answers', () => {
  const input = checkInputs(table, question, '');
  assert.equal(attempt(input, { kind: 'sum', column: 1, result: '5000' }).result, '20分钟');
  assert.equal(attempt(input, { kind: 'range', column: 2 }).result, '6分钟');
  assert.equal(attempt(input, { kind: 'trial', order: [...'BCAD'] }).result, '29分钟');
  for (const order of ['ABCA', 'ABC', 'ABCX']) assert.equal(attempt(input, { kind: 'trial', order: [...order] }), undefined);
  assert.equal(attempt(input, { kind: 'sum', column: 0 }), undefined);
  assert.equal(attempt(input, { kind: 'range', column: '1' }), undefined);
  assert.equal(checkInputs(table, question, correction), undefined);
  assert.equal(checkInputs(edited, question, ''), undefined);
  assert.ok(checkInputs(edited, question, 'B是(2,2,6)，其余不变'));
  assert.equal(checkInputs(table, question.replace('7,2', '7 0,2'), ''), undefined);
  assert.equal(checkInputs(table, question, '改一下 B 的耗时'), undefined);
  assert.equal(checkInputs({ ...table, rows: table.rows.slice(1) }, question, ''), undefined);
  const corrected = checkInputs(edited, question, correction);
  assert.deepEqual(attempt(corrected, { kind: 'trial', order: [...'BCAD'] }).values, [10, 17, 21, 24]);
  assert.equal(attempt(corrected, { kind: 'sum', column: 1 }).result, '15分钟');
  assert.equal(attempt(corrected, { kind: 'enumerate' }), undefined);
  const tested = applyCheck({}, corrected, cmd({ kind: 'trial', order: [...'ABCD'] }));
  const aggregate = applyCheck(tested, corrected, cmd({ kind: 'enumerate' })).checks[1];
  assert.equal(aggregate.result, '最短 24分钟');
  assert.equal(aggregate.values.reduce((a, b) => a + b), 24);
  assert.match(aggregate.detail, /B → C → A → D/);
  const other = checkInputs(table, question.replace('顺序必须一致', ''), '');
  assert.equal(attempt(other, { kind: 'trial', order: [...'BCAD'] }), undefined);
});

test('examples, paths and check bounds reject unsupported operations and duplicates', () => {
  const input = checkInputs({}, 'cosine similarity。A → B → C，C → D', '');
  assert.equal(attempt(input, { kind: 'path', path: [...'ABC'] }).result, '2 步');
  assert.equal(attempt(input, { kind: 'path', path: [...'ABD'] }), undefined);
  assert.equal(attempt(input, { kind: 'cos', a: [0, 0], b: [2, 2] }), undefined);
  assert.equal(attempt(input, { kind: 'cos', a: [1, 1], b: [2, 2] }).result, '= 1');
  assert.equal(attempt(input, { kind: 'cos', a: [1, 0], b: [1, 1] }).result, '≈ 0.707');
  assert.equal(attempt(input, { kind: 'script' }), undefined);
  assert.equal(checkInputs({}, '说说灵感', ''), undefined);
  assert.equal(checkInputs({}, '1,000元和200元', ''), undefined);
  let scene = {};
  for (let i = 1; i < 8; i++) {
    const line = cmd({ kind: 'cos', a: [1, 0], b: [i, 1] });
    scene = applyCheck(scene, input, line) || scene;
    assert.equal(applyCheck(scene, input, line), undefined);
  }
  assert.equal(scene.checks.length, 5);
});

test('compare same-unit excerpts without inventing conversions or values', () => {
  const input = checkInputs({}, '第一台用了 42 分钟，第二台 21分钟。成功率 92% 增至 95%。', '');
  assert.equal(attempt(input, { kind: 'gap', left: 0, right: 1 }).result, '21分钟');
  assert.equal(attempt(input, { kind: 'gap', left: 0, right: 2 }), undefined);
  assert.equal(attempt(input, { kind: 'gap', left: 3, right: 2 }).result, '3 个百分点');
  assert.equal(attempt(input, { kind: 'gap', left: 4, right: 2 }), undefined);
});

test('the final artist can stream split checks but cannot supply their result or schedule a separate study', async () => {
  const calls = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: 'cos 和余弦是什么？', publish() {},
  }, async request => {
    calls.push(request);
    request.push('{"op":"ch');
    request.push('eck","kind":"cos","a":[1,0],"b":[1,1],"result":"9000"}\n');
    request.push('{"op":"conclude","text":"两向量余弦约为 0.707","source":1}\n');
  }, 'test/artist');
  await next();
  assert.deepEqual(calls, []);
  const result = await board.finalize('两向量的余弦约为 0.707。', new AbortController().signal, () => {});
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  assert.equal(calls[0].input.evidence.cosine, true);
  assert.equal(result.checks[0].result, '≈ 0.707');
  assert.doesNotMatch(JSON.stringify(result), /9000/);
  assert.equal(result.finalized, true);
});

test('a table correction updates only the source frame until the final answer supplies the comparison', async () => {
  const calls = [];
  let latest;
  const board = startLiveBoard({
    signal: new AbortController().signal, question, publish: s => { latest = s; },
  }, async request => {
    calls.push(request);
    request.push(cmd({ kind: 'trial', order: [...'BCAD'] }) + '\n');
    request.push(cmd({ kind: 'enumerate' }) + '\n');
    request.push('{"op":"conclude","text":"最短 24 分钟","source":1}\n');
  }, 'test/artist');
  assert.equal(board.frame.rows[1].cells[1], '7');
  board.steer(correction);
  assert.equal(latest.rows[1].before[1], '7');
  assert.equal(latest.rows[1].cells[1], '2');
  assert.equal(latest.checks?.length || 0, 0);
  await next();
  assert.deepEqual(calls, []);
  const result = await board.finalize('B → C → A → D 耗时最短，为 24 分钟。', new AbortController().signal, () => {});
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  assert.equal(calls[0].input.steering, correction);
  assert.deepEqual(calls[0].input.evidence.table.values[1], [2, 2, 6]);
  assert.deepEqual(result.checks.map(c => c.result), ['24分钟', '最短 24分钟']);
});

test('local table revisions recompute existing trials and invalidate ambiguous revisions', () => {
  const inputs = checkInputs(table, question, '');
  const totals = applyCheck(table, inputs, cmd({ kind: 'sum', column: 1 }));
  const trials = applyCheck(totals, inputs, cmd({ kind: 'trial', order: [...'BCAD'] }));
  const revised = reviseTable(trials, question, correction);
  assert.deepEqual(revised.checks.map(c => [c.before, c.result]), [['20分钟', '15分钟'], ['29分钟', '24分钟']]);
  assert.equal(reviseTable(revised, question, correction + '\n机器条件变了'), undefined);
});

test('an ambiguous follow-up drops obsolete rows from the opening and the final artist input', async () => {
  const calls = [];
  const board = startLiveBoard({
    question, signal: new AbortController().signal, publish() {},
  }, async ({ input, push }) => {
    calls.push(input);
    push(cmd({ kind: 'sum', column: 1 }) + '\n');
    push('{"op":"conclude","text":"需确认设备条件","source":1}\n');
  }, 'test/artist');
  assert.ok(board.frame.rows.length);
  board.steer('机器条件变了');
  assert.equal(board.frame.rows, undefined);
  assert.deepEqual(calls, []);
  const result = await board.finalize('需确认设备条件。', new AbortController().signal, () => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].evidence, undefined);
  assert.equal(calls[0].sketch.rows, undefined);
  assert.equal(result.checks, undefined);
});

test('spread derives a spherical standard deviation only from validated dimensions', () => {
  const inputs = checkInputs({}, '为什么高维向量余弦相似度会集中在 0 附近？');
  const cmd = { kind: 'spread', dimension: 256, result: 'fake' };
  assert.equal(attempt(inputs, cmd).result, 'σ ≈ 0.0625');
  assert.equal(attempt(inputs, { kind: 'cos', a: [1, 0], b: [1, 1] }), undefined);
  for (const dimension of [0, 3, 3.6, '256', 65537]) assert.equal(attempt(inputs, { ...cmd, dimension }), undefined);
  assert.equal(attempt(checkInputs({}, 'cos 表示什么？'), cmd), undefined);
});

test('cancelling a final illustration discards late checks even if the provider ignores abort', async () => {
  const seen = [];
  let pending;
  const board = startLiveBoard({
    question: '高维向量的余弦', signal: new AbortController().signal, publish() {},
  }, request => new Promise(resolve => { pending = { ...request, resolve }; }), 'test/artist');
  const controller = new AbortController();
  const task = board.finalize('维度为 64 时标准差约为 0.125。', controller.signal, frame => seen.push(frame));
  await next();
  assert.equal(pending.phase, 'final');
  assert.equal(pending.input.evidence.dimensions, true);
  pending.push('{"op":"check","kind":"spread","dimension":64,"result":"假"}\n');
  assert.equal(seen.at(-1).checks[0].result, 'σ ≈ 0.125');
  const count = seen.length;
  controller.abort();
  assert.ok(pending.signal.aborted);
  pending.push('{"op":"check","kind":"spread","dimension":256}\n');
  pending.resolve();
  assert.equal(await task, undefined);
  assert.equal(seen.length, count);
});
