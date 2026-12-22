'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: next } = require('node:timers/promises');
const {
  publicPassages,
  passageBatches,
  composeLine,
  MAX_FLOW_NODES,
} = require('../../electron/main/domains/team/board-composer.cjs');
const { startLiveBoard } = require('../../electron/main/domains/team/board-live-director.cjs');
const {
  parsePassageTable,
  parseStructuredAnswer,
  normalizeEvidenceStatus,
} = require('../../electron/main/domains/team/board-structured-parser.cjs');

test('passage extraction includes the final outcome beyond the former 120,000-character cutoff', () => {
  const paragraphs = Array.from({ length: 240 }, (_, i) => '模块 ' + i + '：' + '已完成核查。'.repeat(90));
  const outcome = '最终结论：付款仍有一项未通过。';
  const passages = publicPassages([...paragraphs, outcome].join('\n\n'));
  assert.equal(passages.at(-1).text, outcome);
  assert.deepEqual(passages.map(p => p.text).join(''), paragraphs.join('') + outcome);
});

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

test('a long silent turn shows only the local question and its original table, with no artist request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const board = startLiveBoard(
    {
      question: '每道工序仅一台设备，顺序必须一致。按剪辑、调色的顺序完成，数据为 A(4,8)、B(7,2)。哪一种排法总耗时最短？',
      signal: new AbortController().signal,
      publish() {},
    },
    async request => { calls.push(request.phase); },
    'fixture/artist',
  );

  assert.equal(board.frame.opening, true);
  assert.equal(board.frame.stage, 'frame');
  assert.ok(board.frame.title.length > 0);
  assert.deepEqual(board.frame.columns, ['对象', '剪辑', '调色']);
  assert.deepEqual(board.frame.rows.map(row => row.cells), [['A', '4', '8'], ['B', '7', '2']]);
  assert.deepEqual(board.frame.nodes, []);
  assert.deepEqual(board.frame.notes, []);
  assert.equal(board.frame.conclusion, undefined);
  assert.equal(board.frame.checks, undefined);

  t.mock.timers.tick(60_000);
  await next();
  assert.deepEqual(calls, []);
  board.seal();
  assert.equal(await board.finalize('  ', new AbortController().signal, () => {}), undefined);
  assert.deepEqual(calls, []);
});

test('a stalled final illustration keeps only the valid, cited output from the current answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const previews = [];
  const board = startLiveBoard(
    { question: '复审改动清单', signal: new AbortController().signal, publish() {} },
    req => {
      calls.push(req);
      req.push('{"op":"upsert","id":"p1","kind":"change","heading":"修复A","text":"已修复","source":1}\n');
      return new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true }));
    },
    'fixture/artist',
  );
  const task = board.finalize('第一段修复说明。\n\n第二段验证说明。', new AbortController().signal, preview => previews.push(preview));
  await next();
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  assert.equal(previews.at(-1).points[0].quote, '第一段修复说明。');
  t.mock.timers.tick(60_000);
  const result = await task;
  assert.ok(calls[0].signal.aborted);
  assert.equal(result.stage, 'draft');
  assert.equal(result.finalIssue, 'timeout');
  assert.equal(result.finalized, undefined);
  assert.equal(result.points[0].id, 'p1');
  assert.equal(result.points[0].text, '已修复');
  assert.equal(result.points[0].source, 1);
});

test('JSONL whitelist enforces max 6 flow nodes, pending edge status, and same-answer point updates and retractions', () => {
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

  scene = composeLine(scene, '{"op":"upsert","id":"p1","heading":"缓存","text":"命中率已恢复","status":"passed","source":3}', passages, false);
  assert.equal(scene.points.length, 1);
  assert.equal(scene.points[0].before, '初稿命中率低');
  assert.equal(scene.points[0].revised, true);
  assert.equal(scene.points[0].quote, '正文第 3 段');
});

test('selecting an ordinary Markdown table preserves its headers, values and empty cells without inventing statuses', () => {
  const columns = ['项目', '首次测量的原始基线数据（单位为毫秒）', '二次', '三次', '四次', '五次', '备注'];
  const passages = publicPassages([
    '以下是测量数据。',
    '| ' + columns.join(' | ') + ' |',
    '| --- | ---: | ---: | ---: | ---: | ---: | :--- |',
    '| 方案 A | 153 | 54 | 35 | 35 | 34 | 快速\\|稳定 |',
    '| 方案 B | 24 | 15 | 0 |  | 0 | 失败 |',
    '最后一列是原始备注。',
  ].join('\n'));
  const table = parsePassageTable(passages, 1);
  assert.deepEqual(table.columns, columns);
  assert.deepEqual(table.rows, [
    { id: 'ev1', source: 1, cells: ['方案 A', '153', '54', '35', '35', '34', '快速|稳定'] },
    { id: 'ev2', source: 1, cells: ['方案 B', '24', '15', '0', '', '0', '失败'] },
  ]);
});

test('any continuation within the table selects the same intact rows with original row-start sources', () => {
  const firstRow = '第一组 | ' + '长说明'.repeat(460);
  const tableText = ['名称 | 说明', '--- | ---', firstRow, '第二组 | 尾行'].join('\n');
  const passages = publicPassages(['摘要', tableText, '后文', '其他 | 数据\n--- | ---\n甲 | 乙'].join('\n\n'));
  const table = parsePassageTable(passages, 2);
  assert.equal(table.source, 2);
  assert.deepEqual(table.rows.map(r => r.source), [2, 4]);
  assert.equal(table.rows[0].cells[1], '长说明'.repeat(460));
  assert.deepEqual(parsePassageTable(passages, 3), table);
  assert.deepEqual(parsePassageTable(passages, 4), table);
  assert.equal(parsePassageTable(passages, 1), null);
  assert.equal(parsePassageTable(passages, 5), null);
  assert.deepEqual(parsePassageTable(passages, 6).columns, ['其他', '数据']);
  assert.equal(parsePassageTable(passages, 7), null);
});

test('the table lookup does not borrow adjacent prose, unrelated continuation IDs or malformed rows', () => {
  const passages = publicPassages(['前'.repeat(639), '名称 | 状态', '--- | ---', '导出 | ✅', '后'.repeat(800)].join('\n'));
  assert.equal(parsePassageTable(passages, 1), null);
  const table = parsePassageTable(passages, 2);
  assert.equal(table.source, 2);
  assert.deepEqual(table.rows, [{ id: 'ev1', source: 2, cells: ['导出', '通过'], status: 'passed' }]);
  assert.equal(parsePassageTable(passages, 3), null);
  assert.equal(parsePassageTable(publicPassages('名称 | 说明\n--- | ---\n甲 | 乙 | 丙'), 1), null);
  assert.equal(parsePassageTable(publicPassages('名称 | 说明\n--- | --- | ---\n甲 | 乙'), 1), null);
  assert.equal(parsePassageTable(publicPassages('名称 | 说明\n--- | ---\n\n甲 | 乙'), 1), null);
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
  assert.deepEqual(parsed.evidenceTable, parsePassageTable(passages, 4));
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

test('a complete structured report preserves late failures and source identities when the final artist fails', async () => {
  const text = [
    '结论：请先解决最后一项。',
    Array.from({ length: 12 }, (_, i) => '[通过] 检查' + i + '：结果符合预期').join('\n'),
    ['| 场景 | 状态 | 说明 |', '| --- | --- | --- |',
      ...Array.from({ length: 42 }, (_, i) => '| 同步' + i + ' | ' + (i === 41 ? '失败' : '通过') + ' | 执行完毕，已核对两个终端的结果 |'),
    ].join('\n'),
  ].join('\n\n');
  const calls = [];
  const board = startLiveBoard(
    { question: '验证报告', signal: new AbortController().signal, publish() {} },
    async ({ phase }) => {
      calls.push(phase);
      throw new Error('provider unavailable');
    }, 'fixture/artist');
  const result = await board.finalize(text, new AbortController().signal, () => {});
  assert.deepEqual(calls, ['final']);
  assert.equal(result.finalized, true);
  assert.equal(result.points.length, 12);
  assert.equal(result.evidenceTable.rows.length, 42);
  const row = result.evidenceTable.rows.at(-1);
  assert.equal(row.status, 'failed');
  assert.ok(row.source > 3);
  const mixed = text + '\n\n另有一段尚未归类的内容。';
  const parsed = parseStructuredAnswer(mixed, publicPassages(mixed));
  assert.equal(parsed.coverage.covered, parsed.coverage.total - 1);

  const incomplete = startLiveBoard(
    { question: '验证报告', signal: new AbortController().signal, publish() {} },
    async () => { throw new Error('provider unavailable'); }, 'fixture/artist');
  const partial = await incomplete.finalize(mixed, new AbortController().signal, () => {});
  assert.equal(partial.stage, 'partial');
  assert.ok(!partial.finalized);
  assert.deepEqual(partial.coverage, parsed.coverage);
});

test('a resumed turn carries only user corrections into the final request, never stale points or evidence', async () => {
  const sketch = { nodes: [], notes: [], layout: 'report',
    points: [{ id: 'p1', heading: '同步', text: '同步旧值' }, { id: 'p2', heading: '导出', text: '导出旧值' }],
    evidenceRows: [{ id: 'old', scenario: '旧证据', status: 'failed' }],
  };
  const calls = [];
  const board = startLiveBoard(
    { question: '复审', signal: new AbortController().signal, publish() {}, resume: { sketch, steering: '先核对导出' } },
    async ({ phase, push, input }) => {
      calls.push({ phase, input });
      push('{"op":"point","id":"p1","heading":"导出","text":"新导出","source":1}\n');
      push('{"op":"point","id":"p2","heading":"同步","text":"新同步","source":2}\n');
      push('{"op":"conclude","text":"均已检查","source":2}\n');
    }, 'fixture/artist');
  const result = await board.finalize('新导出\n\n新同步', new AbortController().signal, () => {});
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  assert.equal(calls[0].input.steering, '先核对导出');
  assert.doesNotMatch(JSON.stringify(calls[0].input), /旧值|旧证据/);
  assert.deepEqual(result.points.map(p => [p.id, p.heading, p.before]), [['p1', '导出', undefined], ['p2', '同步', undefined]]);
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

test('a structured answer can use a different layout and locally drawn illustrations while retaining its citations', async () => {
  const text = '结论：同步已完成。\n\n[通过] 同步：两个终端一致。\n[通过] 导出：可读取。';
  const local = parseStructuredAnswer(text, publicPassages(text));
  assert.equal(local.coverage.covered, local.coverage.total);
  const calls = [];
  const board = startLiveBoard(
    { question: '验证同步', signal: new AbortController().signal, publish() {} },
    async ({ phase, push }) => {
      calls.push(phase);
      push('{"op":"layout","style":"compare","title":"两端核对","doodle":"read"}\n');
      push('{"op":"point","id":"p1","heading":"导出","text":"可读取","doodle":"export","source":2}\n');
      push('{"op":"point","id":"p2","heading":"同步","text":"已完成","doodle":"<svg/>","source":1}\n');
      push('{"op":"conclude","text":"两个终端一致","source":2}\n');
    }, 'fixture/artist');
  const result = await board.finalize(text, new AbortController().signal, () => {});
  assert.deepEqual(calls, ['final']);
  assert.equal(result.finalized, true);
  assert.equal(result.layout, 'compare');
  assert.equal(result.doodle, 'read');
  assert.deepEqual(result.points.map(p => [p.doodle, p.source]), [['export', 2], [undefined, 1]]);
  assert.equal(result.conclusion.text, '两个终端一致');
  assert.equal(result.conclusion.source, 2);
});
