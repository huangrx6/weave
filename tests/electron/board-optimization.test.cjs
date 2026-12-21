'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: next } = require('node:timers/promises');
const {
  publicPassages,
  closedPublicPassages,
  passageBatches,
  composeLine,
  MAX_FLOW_NODES,
} = require('../../electron/main/domains/team/board-composer.cjs');
const {
  startLiveBoard,
  buildFrameSketch,
  alignPointsWithDraft,
  MAX_LIVE_BUDGET,
  NO_CLOSED_BLOCK_WATCHDOG_MS,
  DRAFT_TIMEOUT_MS,
} = require('../../electron/main/domains/team/board-live-director.cjs');
const {
  parseStructuredAnswer,
  normalizeEvidenceStatus,
} = require('../../electron/main/domains/team/board-structured-parser.cjs');

test('sliding window preserves all >24 passages with stable IDs and achieves 100% coverage on finalization', async () => {
  const paragraphs = Array.from({ length: 31 }, (_, i) => `第 ${i + 1} 段事实记录：模块 M${i + 1} 已完成检查并记录结果。`);
  const longText = paragraphs.join('\n\n');
  const passages = publicPassages(longText);

  assert.equal(passages.length, 31, 'must not truncate middle paragraphs beyond 24');
  assert.equal(passages[15].id, 16);
  assert.match(passages[15].text, /第 16 段事实记录/);

  const batches = passageBatches(passages, 12);
  assert.deepEqual(batches.map(b => [b[0].id, b.at(-1).id, b.length]), [
    [1, 12, 12],
    [13, 24, 12],
    [25, 31, 7],
  ]);

  const seenBatches = [];
  const board = startLiveBoard(
    { question: '请逐项复审 31 个模块的变更情况', signal: new AbortController().signal, publish() {} },
    async ({ phase, input, push }) => {
      if (phase !== 'final') return;
      seenBatches.push(input.answer.map(p => p.id));
      if (input.batch.index === 1) {
        push('{"op":"layout","style":"report","title":"31 模块复审"}\n');
        push('{"op":"upsert","id":"p1","kind":"change","status":"passed","heading":"首批模块","text":"1-12 已核对","source":6}\n');
      } else if (input.batch.index === 2) {
        push('{"op":"upsert","id":"p2","kind":"check","status":"passed","heading":"中段模块","text":"13-24 全部覆盖","source":16}\n');
      } else {
        push('{"op":"upsert","id":"p3","kind":"next","status":"pending","heading":"尾段待验","text":"25-31 待复测","source":30}\n');
        push('{"op":"conclude","text":"全部 31 段均已覆盖，中段无遗漏","source":31}\n');
      }
    },
    'fixture/artist',
  );
  await next();
  const final = await board.finalize(longText, new AbortController().signal, () => {});
  assert.equal(seenBatches.length, 3);
  assert.deepEqual(final.coverage, { covered: 31, total: 31 });
  assert.equal(final.finalized, true);
  assert.equal(final.stage, 'final');
  // Middle paragraph (passage 16) is grounded and retained!
  const mid = final.points.find(p => p.id === 'p2');
  assert.equal(mid.source, 16);
  assert.match(mid.quote, /第 16 段事实记录/);
  assert.ok(final.points.every(p => typeof p.source === 'number' && p.source >= 1 && p.source <= 31));
});

test('incomplete sliding-window coverage (<100%) stays partial and never marks finalized', async () => {
  const longText = Array.from({ length: 26 }, (_, i) => `段落 ${i + 1}：核查内容。`).join('\n\n');
  const board = startLiveBoard(
    { question: '复审 26 段变更', signal: new AbortController().signal, publish() {} },
    async ({ phase, input, push }) => {
      if (phase !== 'final') return;
      if (input.batch.index === 1) {
        push('{"op":"layout","style":"report","title":"部分复审"}\n');
        push('{"op":"point","id":"p1","kind":"change","heading":"前 12 段","text":"已处理","source":5}\n');
        return;
      }
      if (input.batch.index === 2) {
        push('{"op":"point","id":"p2","kind":"check","heading":"中 12 段","text":"已核对","source":18}\n');
        return;
      }
      // Last batch fails before covering passages 25-26
      throw new Error('provider network reset');
    },
    'fixture/artist',
  );
  await next();
  const result = await board.finalize(longText, new AbortController().signal, () => {});
  assert.equal(result.finalized, undefined);
  assert.equal(result.stage, 'partial');
  assert.deepEqual(result.coverage, { covered: 24, total: 26 });
  assert.equal(result.points.length, 2);
});

test('timing: 60s thinking without prose keeps 0-second deterministic frame visible and 20s watchdog holds frame without fabricating', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const published = [];
  const board = startLiveBoard(
    {
      question: '每道工序仅一台设备，顺序必须一致。按剪辑、调色的顺序完成，数据为 A(4,8)、B(7,2)。哪一种排法总耗时最短？',
      signal: new AbortController().signal,
      publish: s => published.push(s),
    },
    request => new Promise(resolve => calls.push({ ...request, resolve })),
    'fixture/artist',
  );

  // At t = 0 (immediately synchronous, < 1s), deterministic frame is ready and non-blank
  assert.ok(board.frame);
  assert.equal(board.frame.stage, 'frame');
  assert.ok(board.frame.title.length > 0);
  assert.deepEqual(board.frame.columns, ['对象', '剪辑', '调色']);
  assert.equal(board.frame.rows.length, 2);
  assert.deepEqual(board.frame.probes, ['哪一种排法总耗时最短？']);
  assert.equal(published[0].stage, 'frame');
  assert.equal(published[0].sourceOnly, true);

  // Simulate 60 seconds of thinking with zero prose arriving
  calls[0].resolve();
  await next();
  t.mock.timers.tick(60_000);
  await next();
  assert.equal(calls.length, 1, 'no spurious retries during 60s thinking');
  assert.equal(board.frame.stage, 'frame');

  // Now unclosed short half-sentence arrives without closing block for >20s
  board.observe('正在整理', []);
  t.mock.timers.tick(NO_CLOSED_BLOCK_WATCHDOG_MS + 5000);
  await next();
  assert.equal(calls.length, 1, '20s watchdog holds frame without fabricating or retrying');
  board.stop();
});

test('closed-block streaming ignores trailing half-sentences and respects 3-block cadence + 6-call cap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { passages: p1, hasTrailingOpen } = closedPublicPassages('第一段已完成。\n\n第二段还在流式输出中未闭合');
  assert.equal(p1.length, 1);
  assert.equal(p1[0].text, '第一段已完成。');
  assert.equal(hasTrailingOpen, true);

  const calls = [];
  const board = startLiveBoard(
    { question: '分析系统架构', signal: new AbortController().signal, publish() {} },
    async req => {
      calls.push(req);
      if (req.phase === 'compose') {
        req.push('{"op":"upsert","id":"p1","heading":"节点","text":"已记录","source":1}\n');
      }
    },
    'fixture/artist',
  );
  await next();
  assert.equal(calls.length, 1); // initial sketch (budget 6 -> 5)

  // Block 1 closes -> triggers first draft draw (budget 5 -> 4)
  board.observe('段落1。\n\n未闭合半句', []);
  t.mock.timers.tick(700);
  await next();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input.answer.map(p => p.id), [1]);

  // Block 2 & 3 close (+2 blocks < 3) -> must NOT trigger yet
  board.observe('段落1。\n\n段落2。\n\n段落3。\n\n未闭合', []);
  t.mock.timers.tick(700);
  await next();
  assert.equal(calls.length, 2);

  // Block 4 closes (+3 blocks since block 1) -> triggers draw (budget 4 -> 3)
  board.observe('段落1。\n\n段落2。\n\n段落3。\n\n段落4。\n\n', []);
  t.mock.timers.tick(700);
  await next();
  assert.equal(calls.length, 3);

  // Pump many more blocks to hit MAX_LIVE_BUDGET (reserving 1 for steering => max 5 non-steering live calls)
  for (let n = 7; n <= 30; n += 3) {
    const body = Array.from({ length: n }, (_, i) => `段落${i + 1}。`).join('\n\n') + '\n\n';
    board.observe(body, []);
    t.mock.timers.tick(700);
    await next();
  }
  assert.equal(calls.length, MAX_LIVE_BUDGET - 1, 'freezes draft at live cap while reserving 1 slot for steering');
  board.stop();
});

test('24s timeout during finalization preserves latest valid draft instead of reverting to empty/prose', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const board = startLiveBoard(
    { question: '复审改动清单', signal: new AbortController().signal, publish() {} },
    req => {
      calls.push(req);
      if (req.phase === 'sketch') {
        req.push('{"op":"title","style":"report","text":"改动清单"}\n');
        return Promise.resolve();
      }
      if (req.phase === 'compose') {
        req.push('{"op":"upsert","id":"p1","kind":"change","heading":"修复A","text":"草稿已记录","source":1}\n');
        return Promise.resolve();
      }
      // Final call hangs past 24s timeout
      return new Promise(resolve => {
        req.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
    'fixture/artist',
  );
  await next();
  board.observe('第一段修复说明。\n\n', []);
  t.mock.timers.tick(700);
  await next();

  const task = board.finalize('第一段修复说明。\n\n第二段验证说明。', new AbortController().signal, () => {});
  await next();
  t.mock.timers.tick(DRAFT_TIMEOUT_MS + 100);
  const result = await task;
  assert.ok(result, 'valid draft must be preserved on 24s timeout');
  assert.equal(result.stage, 'draft');
  assert.equal(result.finalIssue, 'timeout');
  assert.equal(result.finalized, undefined);
  assert.equal(result.points[0].id, 'p1');
  assert.equal(result.points[0].text, '草稿已记录');
});

test('JSONL whitelist enforces max 6 flow nodes, pending edge status, upsert/retract, and >=90% draft-to-final ID retention', () => {
  const passages = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, text: `正文第 ${i + 1} 段` }));
  let scene = { layout: 'steps', nodes: [], notes: [] };

  // Up to 6 stages accepted; s7 rejected
  for (let i = 1; i <= 7; i++) {
    const via = i > 1 ? [{ from: `s${i - 1}`, label: `步${i - 1}`, ...(i === 6 ? { status: 'pending' } : {}) }] : [];
    const nextScene = composeLine(scene, JSON.stringify({
      op: 'stage', id: `s${i}`, label: `节点${i}`, role: `职责${i}`, via, source: i,
    }), passages, false);
    if (i <= MAX_FLOW_NODES) {
      assert.ok(nextScene);
      scene = nextScene;
    } else {
      assert.equal(nextScene, undefined, '7th node must be rejected');
    }
  }
  assert.equal(scene.flow.nodes.length, 6);
  assert.equal(scene.flow.edges.at(-1).status, 'pending');

  // Unknown op, invalid source, invalid id discarded
  assert.equal(composeLine(scene, '{"op":"eval","id":"x","source":1}', passages, false), undefined);
  assert.equal(composeLine(scene, '{"op":"upsert","id":"p1","heading":"无源","text":"无效","source":99}', passages, false), undefined);

  // Upsert + retract
  scene = composeLine(scene, '{"op":"upsert","id":"p1","heading":"缓存","text":"初稿命中率低","status":"failed","source":1}', passages, false);
  scene = composeLine(scene, '{"op":"upsert","id":"p2","heading":"重试","text":"初稿超时","status":"pending","source":2}', passages, false);
  scene = composeLine(scene, '{"op":"retract","id":"p2"}', passages, false);
  assert.equal(scene.points.length, 1);
  assert.deepEqual(scene.crossed, ['重试 · 初稿超时']);

  // Draft -> Final ID retention >= 90% even if model renumbers IDs for same headings/sources
  const draftPoints = Array.from({ length: 10 }, (_, i) => ({
    id: `p${i + 1}`,
    heading: `议题${i + 1}`,
    text: `初稿描述 ${i + 1}`,
    source: i + 1,
    quote: `正文第 ${i + 1} 段`,
  }));
  const renamedFinal = draftPoints.map((p, i) => ({
    ...p,
    id: i < 2 ? `p${10 - i}` : p.id, // Simulate model swapping/renaming IDs
    text: i === 0 ? '定稿修正后的描述 1' : p.text,
  }));
  const aligned = alignPointsWithDraft(renamedFinal, draftPoints);
  const retained = aligned.filter(p => draftPoints.some(d => d.id === p.id && d.heading === p.heading)).length;
  assert.ok(retained / draftPoints.length >= 0.9, `expected >= 90% ID retention, got ${retained}/${draftPoints.length}`);
  const revised = aligned.find(p => p.id === 'p1');
  assert.equal(revised.before, '初稿描述 1');
  assert.equal(revised.revised, true);
});

test('structured conclusion-first parser extracts grounded claims, dependency chain, and normalized evidence table', () => {
  const answer = [
    '结论：核心修复已完成并通过单元测试，仍有 1 项集成场景待独立验证。',
    '',
    '- [已修复] 滑动窗口截断：取消 24 段上限，按 12 段分批合并覆盖全部正文。',
    '- [通过] 单元测试：427 项自动化测试全部通过。',
    '- [未验] 端到端压测：尚需在真实长对话下独立复测。',
    '',
    '依赖：题面抽取 → 闭合块草稿 → 分批定稿 → 桌面核验',
    '',
    '| 场景 | 状态 | 说明 |',
    '| --- | --- | --- |',
    '| 长正文 31 段 | ✅ | 覆盖率 100% |',
    '| 超时保草稿 | ❌ | 需补充用例 |',
    '| 压测验证 | ⏳ | 待执行 |',
  ].join('\n');

  const passages = publicPassages(answer);
  const parsed = parseStructuredAnswer(answer, passages);
  assert.ok(parsed);
  assert.equal(parsed.layout, 'report');
  assert.equal(parsed.conclusion.source, 1);
  assert.match(parsed.conclusion.text, /核心修复已完成/);
  assert.equal(parsed.points.length, 3);
  assert.deepEqual(parsed.points.map(p => [p.kind, p.status, p.source]), [
    ['change', 'passed', 2],
    ['check', 'passed', 2],
    ['next', 'pending', 2],
  ]);
  assert.equal(parsed.flow.nodes.length, 4);
  assert.equal(parsed.flow.edges.length, 3);
  assert.equal(parsed.evidenceTable.rows.length, 3);
  assert.deepEqual(parsed.evidenceTable.rows.map(r => r.cells[1]), ['通过', '失败', '未验']);
  assert.equal(normalizeEvidenceStatus('✅').label, '通过');
  assert.equal(normalizeEvidenceStatus('❌').label, '失败');
  assert.equal(normalizeEvidenceStatus('⏳').label, '未验');
});

test('layout alone cannot fill a missing window, and later citations remain available', async () => {
  const text = Array.from({ length: 13 }, (_, i) => '测试段落' + i).join('\n\n');
  const board = startLiveBoard(
    { question: '检查窗口', signal: new AbortController().signal, publish() {} },
    async ({ input, push, phase }) => {
      if (phase !== 'final') return;
      push(input.final ? '{"op":"conclude","text":"最后一项已确认","source":13}\n'
        : '无效行\n{"op":"layout","style":"report","title":"检查"}\n');
    }, 'fixture/artist');
  const result = await board.finalize(text, new AbortController().signal, () => {});
  assert.equal(result.stage, 'partial');
  assert.ok(!result.finalized);
  assert.deepEqual(result.coverage, { covered: 1, total: 13 });
  assert.deepEqual(result.sourceStats, { sent: 13, cited: 1 });
});

test('long structured reports preserve late failures, split table rows and passage identities without an artist', async () => {
  const text = [
    '结论：请先解决最后一项。',
    Array.from({ length: 12 }, (_, i) => '[通过] 检查' + i + '：结果符合预期').join('\n'),
    ['| 场景 | 状态 | 说明 |', '| --- | --- | --- |',
      ...Array.from({ length: 42 }, (_, i) => '| 同步' + i + ' | ' + (i === 41 ? '失败' : '通过') + ' | 执行完毕，已核对两个终端的结果 |'),
    ].join('\n'),
  ].join('\n\n');
  let calls = 0;
  const board = startLiveBoard(
    { question: '验证报告', signal: new AbortController().signal, publish() {} },
    async ({ phase }) => { if (phase === 'final') calls++; }, 'fixture/artist');
  const result = await board.finalize(text, new AbortController().signal, () => {});
  assert.equal(calls, 0);
  assert.equal(result.finalized, true);
  assert.equal(result.points.length, 12);
  assert.equal(result.evidenceTable.rows.length, 42);
  const row = result.evidenceTable.rows.at(-1);
  assert.equal(row.status, 'failed');
  assert.ok(row.source > 3);
  const mixed = text + '\n\n另有一段尚未归类的内容。';
  const parsed = parseStructuredAnswer(mixed, publicPassages(mixed));
  assert.equal(parsed.coverage.covered, parsed.coverage.total - 1);
});

test('reordering streamed points preserves both identities, while resumed evidence is not reused', async () => {
  const sketch = { nodes: [], notes: [], layout: 'report',
    points: [{ id: 'p1', heading: '同步', text: '同步旧值' }, { id: 'p2', heading: '导出', text: '导出旧值' }],
    evidenceRows: [{ id: 'old', scenario: '旧证据', status: 'failed' }],
  };
  const board = startLiveBoard(
    { question: '复审', signal: new AbortController().signal, publish() {}, resume: { sketch } },
    async ({ phase, push }) => {
      if (phase !== 'final') return;
      push('{"op":"point","id":"p1","heading":"导出","text":"新导出","source":1}\n');
      push('{"op":"point","id":"p2","heading":"同步","text":"新同步","source":2}\n');
      push('{"op":"conclude","text":"均已检查","source":2}\n');
    }, 'fixture/artist');
  const result = await board.finalize('新导出\n\n新同步', new AbortController().signal, () => {});
  assert.deepEqual(result.points.map(p => [p.id, p.heading, p.before]), [['p2', '导出', '导出旧值'], ['p1', '同步', '同步旧值']]);
  assert.equal(result.evidenceRows, undefined);
});

test('a long answer continues through all available windows without a final-call limit', async () => {
  const paragraphs = Array.from({ length: 121 }, (_, i) => '检查模块 ' + i);
  let windows = 0;
  const board = startLiveBoard(
    { question: '检查模块', signal: new AbortController().signal, publish() {} },
    async ({ phase, push, input }) => {
      if (phase !== 'final') return;
      windows++;
      const source = input.answer.at(-1).id;
      const cmd = input.final ? { op: 'conclude', text: '完成检查', source }
        : { op: 'point', id: 'p1', heading: '检查进度', text: '检查到第 ' + source + ' 段', source };
      push(JSON.stringify(cmd) + '\n');
    }, 'fixture/artist');
  const result = await board.finalize(paragraphs.join('\n\n'), new AbortController().signal, () => {});
  assert.equal(windows, 11);
  assert.equal(result.finalized, true);
  assert.equal(result.sourceStats.sent, 121);
  assert.equal(result.sourceStats.cited, 2);
});

test('steering publishes an immediate reset even if evidence was the only draft content', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const snapshots = [];
  const board = startLiveBoard(
    { question: '检查', signal: new AbortController().signal, publish: s => snapshots.push(s) },
    async ({ phase, push }) => {
      if (phase === 'compose') push('{"op":"evidence","id":"e1","scenario":"旧验证","status":"passed","source":1}\n');
    }, 'fixture/artist');
  await next();
  board.observe('旧验证通过。\n\n', []);
  t.mock.timers.tick(700);
  await next();
  assert.equal(snapshots.at(-1).evidenceRows[0].scenario, '旧验证');
  board.steer('改为检查导出');
  assert.equal(snapshots.at(-1).evidenceRows, undefined);
  board.stop();
});
