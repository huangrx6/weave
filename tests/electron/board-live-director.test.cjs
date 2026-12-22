const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: next } = require('node:timers/promises');
const { lineDecoder, startLiveBoard } = require('../../electron/main/domains/team/board-live-director.cjs');
const { publicPassages, composeLine } = require('../../electron/main/domains/team/board-composer.cjs');
const { fixture, nativeBoard } = require('./helpers/team-board-runtime.cjs');

test('JSONL decodes complete sourced commands only, skips malformed lines and rejects executable fields', () => {
  let scene = { nodes: [], notes: [] };
  const sources = publicPassages('第一步剪辑。\n\n第二步导出。');
  const push = lineDecoder(line => {
    const updated = composeLine(scene, line, sources, true);
    if (updated) scene = updated;
    return Boolean(updated);
  });
  assert.equal(push('{"op":"layout","style":"steps","title":"多'), false);
  assert.equal(scene.title, undefined);
  assert.equal(push('个工序"}\nnot json\n{"op":"stage","id":"s1","label":"剪辑","source":1,"html":"bad"}\n'), true);
  assert.equal(push('{"op":"stage","id":"s2","label":"导出","source":2,"via":[{"from":"s1","label":"再"}]}\n'), true);
  assert.equal(push('{"op":"add","id":"a","text":"bad"}\n{"op":"execute","text":"bad"}\n'), false);
  assert.equal(push('{"op":"stage","id":"s3","label":"bad","source":3}\n{"op":"point","id":"p1","heading":"bad","text":"bad"}\n'), false);
  assert.equal(push('{"op":"conclude","source":2,"text":"导出"}'), false);
  assert.equal(scene.conclusion, undefined);
  assert.equal(push('', true), true);
  assert.equal(scene.title, '多个工序');
  assert.equal(scene.conclusion.quote, '第二步导出。');
  assert.deepEqual(scene.flow.nodes.map(n => n.quote), ['第一步剪辑。', '第二步导出。']);
  assert.deepEqual(scene.flow.edges, [{ from: 's1', to: 's2', label: '再' }]);
  assert.doesNotMatch(JSON.stringify(scene), /bad/);
  push('x'.repeat(12001));
  push('{"op":"layout","style":"steps","title":"仅是上一行的尾部"}\n');
  assert.equal(scene.title, '多个工序');
  push('{"op":"layout","style":"steps","title":"其他工序"}\n'.repeat(600));
  push('{"op":"layout","style":"steps","title":"长流的末行"}', true);
  assert.equal(scene.title, '长流的末行');
});

test('the opening and follow-ups stay local until the final answer, then only the sealed request is drawn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const published = [], calls = [];
  const signal = new AbortController().signal;
  const board = startLiveBoard({
    signal, question: '请比较两个方案 {{secret:EXAMPLE}}', publish: s => published.push(s),
  }, async ({ input, phase, push }) => {
    calls.push({ input, phase });
    push('{"op":"conclude","text":"乙方案较快","source":1}\n');
  }, 'fixture/artist');
  assert.equal(board.frame.opening, true);
  assert.equal(board.frame.stage, 'frame');
  assert.equal(board.frame.fromAnswer, false);
  assert.match(board.frame.title, /比较两个方案/);
  assert.deepEqual(board.frame.nodes, []);
  assert.deepEqual(board.frame.notes, []);
  assert.equal(board.frame.probes, undefined);
  assert.equal(board.frame.conclusion, undefined);
  assert.doesNotMatch(JSON.stringify(board.frame), /EXAMPLE/);
  board.steer('只比较速度');
  board.steer('以新版为准 {{secret:PRIVATE}}');
  const frame = published.at(-1);
  assert.equal(frame.opening, true);
  assert.doesNotMatch(JSON.stringify(frame), /EXAMPLE|PRIVATE/);
  board.seal();
  board.steer('这条不属于本轮');
  t.mock.timers.tick(60000);
  await next();
  assert.equal(calls.length, 0);
  const result = await board.finalize('新版中，乙方案较快。', signal, () => {});
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  const { input } = calls[0];
  assert.equal(input.final, true);
  assert.match(input.question, /比较两个方案/);
  assert.match(input.steering, /只比较速度\n以新版为准/);
  assert.deepEqual(input.answer, [{ id: 1, text: '新版中，乙方案较快。' }]);
  assert.doesNotMatch(JSON.stringify(input), /EXAMPLE|PRIVATE|这条不属于本轮/);
  assert.equal(result.conclusion.quote, '新版中，乙方案较快。');
  assert.equal(result.finalized, true);
});

test('the artist can select an original table without adding verification status or replacing its contents', async () => {
  const signal = new AbortController().signal;
  const answer = '最快 15 分钟。\n\n|短片|开始|交付|\n|---|---|---|\n|B|0|10|\n|A|5|15|';
  const passages = publicPassages(answer);
  const scene = { nodes: [], notes: [] };
  assert.equal(composeLine(scene, '{"op":"table","source":1}', passages, true), undefined);
  assert.equal(composeLine(scene, '{"op":"table","source":2}', passages.slice(0, 1), false, undefined, passages), undefined);
  const neutral = composeLine(scene, '{"op":"evidence","id":"e1","scenario":"排程","detail":"15 分钟","source":1}', passages, true);
  assert.equal(neutral.evidenceRows[0].status, undefined);
  const board = startLiveBoard({ signal, question: '怎么排片？', publish() {} }, async ({ push }) => {
    push('{"op":"layout","style":"steps","doodle":"cut"}\n{"op":"conclude","text":"最快 15 分钟","source":1}\n');
    push('{"op":"table","source":2,"rows":[["伪造"]]}\n{"op":"evidence","id":"e2","scenario":"错误","source":2}\n');
  }, 'fixture/artist');
  const result = await board.finalize(answer, signal, () => {});
  assert.equal(result.finalized, true);
  assert.equal(result.evidenceRows, undefined);
  assert.deepEqual(result.evidenceTable.columns, ['短片', '开始', '交付']);
  assert.deepEqual(result.evidenceTable.rows.map(r => r.cells), [['B', '0', '10'], ['A', '5', '15']]);
  assert.equal(result.evidenceTable.rows[0].status, undefined);
  assert.deepEqual(result.sourceStats, { sent: 2, cited: 2 });
});

test('a silent native turn shows its local question, commits prose independently and only then draws', { timeout: 15000 }, async t => {
  const { team, cwd, models, providerId, modelId } = await nativeBoard(t);
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const primary = Promise.withResolvers();
  const finalize = Promise.withResolvers();
  const primaryPrompts = [];
  const inputs = [];
  const original = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => {
    if (input.systemPrompt?.includes('JSONL')) {
      inputs.push(input);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'thinking_delta', delta: 'PRIVATE_ARTIST' };
          yield { type: 'text_delta', delta: '{"op":"layout","style":"steps","title":"定稿"}\n' };
          await finalize.promise;
          yield { type: 'text_delta', delta: '{"op":"point","id":"p1","heading":"依据","source":1,"text":"核对任务"}\n' };
          yield { type: 'text_delta', delta: '{"op":"conclude","source":1,"text":"完成"}' };
        },
      };
    }
    primaryPrompts.push(input.systemPrompt);
    return original(model, input, { ...options, apiKey: 'test-key', fetch: async () => {
      const chunk = { choices: [{ index: 0, delta: { content: 'FINAL_TEXT' }, finish_reason: 'stop' }] };
      await primary.promise;
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    } });
  });
  const { id } = await team.createAndStartThread(cwd, {
    prompt: '请整理任务A的排期', title: '排期', isolation: 'workspace', engineId: 'pi-studio',
  });
  const current = () => team.listThreadEvents(id).find(e => e.kind === 'agent_turn');
  try {
    await t.waitFor(() => assert.ok(current()?.payload.liveSketch), { timeout: 5000 });
    assert.equal(current().content, '');
    const frame = current().payload.liveSketch;
    assert.equal(frame.opening, true);
    assert.match(frame.title, /任务A/);
    assert.deepEqual(frame.nodes, []);
    assert.equal(inputs.length, 0);

    primary.resolve();
    await team.waitForTeamExecutionsForTest();
    await t.waitFor(() => assert.ok(inputs.length));
    assert.equal(current().payload.readingVersion, 2);
    assert.equal(current().payload.boardArtist, providerId + '/' + modelId);
    assert.equal(current().content, 'FINAL_TEXT');
    assert.equal(current().resolved, true);
    assert.equal(current().payload.liveSketch, null);
    assert.ok(primaryPrompts.length);
    assert.doesNotMatch(primaryPrompts.join(' '), /root\s*=\s*Card\(|```openui/i);
    assert.equal(inputs.length, 1);
    assert.match(inputs[0].systemPrompt, /手绘/);
    const request = JSON.parse(inputs[0].messages[0].content);
    assert.equal(request.final, true);
    assert.deepEqual(request.answer, [{ id: 1, text: 'FINAL_TEXT' }]);
    assert.deepEqual(request.sketch.nodes, []);
    assert.equal(request.tools, undefined);
  } finally {
    primary.resolve();
    finalize.resolve();
  }
  await t.waitFor(() => assert.ok(current().payload.boardSketch?.finalized));
  assert.equal(current().payload.boardSketch.title, '定稿');
  assert.equal(current().payload.boardSketch.finalized, true);
  assert.equal(current().payload.boardSketch.conclusion.quote, 'FINAL_TEXT');
  assert.equal(current().payload.boardSketch.points[0].text, '核对任务');
  assert.equal(current().content, 'FINAL_TEXT');
  assert.equal(inputs.length, 1);
  assert.doesNotMatch(JSON.stringify(current().payload.boardSketch), /PRIVATE|过期/);
});

test('stopped, aborted and empty answers do not start a drawing', async () => {
  const calls = [];
  for (const reason of ['stopped', 'aborted', 'job aborted', 'empty', 'code only']) {
    const turn = new AbortController();
    const job = new AbortController();
    const board = startLiveBoard({
      signal: turn.signal, question: '比较现有两个方案', publish() {},
    }, async req => calls.push(req), 'fixture/artist');
    if (reason === 'stopped') board.stop();
    if (reason === 'aborted') turn.abort();
    if (reason === 'job aborted') job.abort();
    const text = reason === 'empty' ? '  ' : reason === 'code only' ? '~~~js\nPRIVATE_CODE\n~~~' : '未完成';
    assert.equal(await board.finalize(text, job.signal, () => {}), undefined);
  }
  assert.deepEqual(calls, []);
});

test('composition references public passages only and cannot grant a conclusion before the final batch', () => {
  const sources = publicPassages('公开一\n\n~~~js\nPRIVATE_CODE\n~~~\n\n公开二');
  assert.deepEqual(sources, [{ id: 1, text: '公开一' }, { id: 2, text: '公开二' }]);
  const line = cmd => JSON.stringify({ op: 'point', id: 'p1', source: 1, heading: '小标题', text: '解释', ...cmd });
  const scene = composeLine({}, line({ html: 'PRIVATE', quote: 'fake', action: 'tool' }), sources, false);
  assert.equal(scene.points[0].quote, '公开一');
  assert.doesNotMatch(JSON.stringify(scene), /PRIVATE|fake|tool/);
  for (const cmd of [{ op: 'conclude' }, { source: 3 }, { id: 'p0' }, { id: 'p1.5' }, { op: 'script' }, { text: '' }]) {
    assert.equal(composeLine(scene, line(cmd), sources, false), undefined);
  }
  const updated = composeLine(scene, line({ text: '更正', source: 2 }), sources, true);
  assert.deepEqual(updated.points.map(p => [p.text, p.quote]), [['更正', '公开二']]);
  const extended = composeLine(updated, line({ id: 'p10' }), sources, true);
  const reordered = composeLine(extended, line({ id: 'p2' }), sources, true);
  assert.deepEqual(reordered.points.map(p => p.id), ['p1', 'p2', 'p10']);
  assert.equal(composeLine(updated, line({ op: 'conclude', source: 2 }), sources, true).conclusion.quote, '公开二');
});

test('previews stream from final sources, incomplete or cancelled passes cannot commit a conclusion', async () => {
  for (const outcome of ['ok', 'abort', 'invalid']) {
    const controller = new AbortController();
    const phases = [], previews = [];
    const director = startLiveBoard({
      question: '给出两个方案的比较依据', signal: new AbortController().signal, publish() {},
    }, async ({ push, phase }) => {
      phases.push(phase);
      push('{"op":"layout","style":"compare","title":"最终对比"}\n');
      if (outcome === 'abort') controller.abort();
      push('{"op":"point","id":"p1","source":1,"heading":"比较","text":"速度更快"}\n');
      if (outcome !== 'invalid') push('{"op":"conclude","text":"结论","source":1}\n');
    }, 'fixture/artist');
    director.seal();
    const result = await director.finalize('最终正文', controller.signal, value => previews.push(value));
    assert.deepEqual(phases, ['final']);
    assert.equal(previews[0].title, '最终对比');
    assert.equal(previews[0].points, undefined);
    assert.ok(previews.every(p => p.stage === 'draft' && p.fromAnswer && p.finishing && !p.finalized));
    if (outcome === 'abort') {
      assert.equal(previews.length, 1);
      assert.equal(result, undefined);
      continue;
    }
    assert.equal(previews[1].points[0].quote, '最终正文');
    if (outcome === 'ok') {
      assert.equal(result.points[0].text, '速度更快');
      assert.equal(result.conclusion.quote, '最终正文');
      assert.equal(result.finalized, true);
    } else {
      assert.equal(result.stage, 'partial');
      assert.equal(result.points[0].quote, '最终正文');
      assert.equal(result.finalized, undefined);
      assert.equal(result.conclusion, undefined);
    }
  }
});

test('a truncated final preserves its points while recovering just the sourced conclusion', async () => {
  const calls = [];
  const director = startLiveBoard({ question: '解释一种算法', signal: new AbortController().signal, publish() {} },
    async ({ input, push, phase }) => {
      calls.push(phase);
      if (!input.conclusionOnly) {
        push('{"op":"layout","title":"解法","style":"steps"}\n{"op":"point","id":"p1","heading":"怎么做","text":"第一步","source":1}\n');
        return 'truncated';
      } else {
        push('{"op":"layout","title":"不应采用","style":"outline"}\n{"op":"conclude","text":"完成","source":1}\n');
        push('{"op":"point","id":"p1","heading":"覆盖","text":"不应采用","source":1}\n');
      }
    }, 'fixture/artist');
  const result = await director.finalize('答案原文', new AbortController().signal, () => {});
  assert.deepEqual(calls, ['final', 'final']);
  assert.equal(result.title, '解法');
  assert.equal(result.finalized, true);
  assert.equal(result.conclusion.quote, '答案原文');
  assert.equal(result.points[0].text, '第一步');
});

test('an artist out of tokens before visible text gets a compact, bounded retry through the Pi adapter', async t => {
  const { db, cleanup } = fixture();
  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../electron/main/domains/models/studio-models.cjs');
  t.after(async () => { closeStudioModelsRuntime(); await cleanup(); });
  const providerId = 'opencode-go', modelId = 'muse-ember-1.1', api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'Test', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, reasoning: true, enabled: true, source: 'custom',
    metadataSource: 'provider', thinkingLevels: ['minimal', 'low', 'medium', 'high'], contextWindow: 1048576, maxTokens: 270000 });
  const { models } = await getStudioModelsRuntime();
  const team = require('../../electron/main/domains/team/index.cjs');
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const bodies = [], requests = [];
  const original = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => {
    requests.push(options);
    return original(model, input, { ...options, apiKey: 'test-only', fetch: async (_, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      const truncated = bodies.length === 1;
      const delta = truncated ? { reasoning_content: 'PRIVATE' } : { content: [
        '{"op":"conclude","text":"不可见的中间段","source":3}',
        '{"op":"conclude","text":"最终通过","source":6}',
        '{"op":"point","id":"p1","heading":"验证","text":"已修复","source":5}',
      ].join('\n') };
      const chunk = { choices: [{ index: 0, delta, finish_reason: truncated ? 'length' : 'stop' }] };
      return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    } });
  });
  const board = startLiveBoard({ question: '早期审核未通过，修复了吗？', signal: new AbortController().signal, publish() {} });
  let activity = 0;
  const result = await board.finalize('第一段\n\n第二段\n\n第三段\n\n第四段\n\n问题已修复\n\n验证通过', new AbortController().signal, () => {}, () => activity++);
  assert.ok(activity >= 4, 'both visible and reasoning deltas keep the job alive');
  assert.equal(bodies.length, 2);
  assert.ok(requests.every(options => !Object.hasOwn(options, 'maxTokens')));
  assert.deepEqual(bodies.map(b => b.max_tokens ?? b.max_completion_tokens), [270000, 270000]);
  assert.deepEqual(bodies.map(b => b.reasoning_effort), ['minimal', 'minimal']);
  const originalRequest = JSON.parse(bodies[0].messages.at(-1).content);
  assert.equal(originalRequest.final, true);
  assert.deepEqual(originalRequest.answer.map(p => p.id), [1, 2, 3, 4, 5, 6]);
  const retry = JSON.parse(bodies[1].messages.at(-1).content);
  assert.deepEqual(retry.answer.map(p => p.id), [1, 2, 5, 6]);
  assert.equal(retry.conclusionOnly, false);
  assert.doesNotMatch(JSON.stringify(retry), /PRIVATE|早期审核|第三段|sketch/);
  assert.equal(result.finalized, undefined);
  assert.equal(result.stage, 'partial');
  assert.deepEqual(result.coverage, { covered: 4, total: 6 });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|不可见的中间段/);
  assert.equal(result.conclusion.quote, '验证通过');
  assert.equal(result.points[0].quote, '问题已修复');
});

test('a final can run beyond 45 seconds with activity, but a stalled provider still releases its job', async t => {
  const { cwd, cleanup } = fixture();
  t.after(cleanup);
  const team = require('../../electron/main/domains/team/index.cjs');
  const { appendThreadEvent, getThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const { observeReading } = require('../../electron/main/domains/team/board-observer.cjs');
  const thread = team.createThread(cwd, { title: '超长回答', isolation: 'workspace' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const stalled of [false, true]) {
    const answer = appendThreadEvent(thread.id, {
      kind: 'agent_turn', resolved: true, content: '本轮原文', payload: { boardDirected: true },
    });
    let signal;
    const result = Promise.withResolvers();
    const job = observeReading(thread.id, answer.id, 'final', () => {}, {
      stop() {},
      finalize(_, jobSignal, preview, activity) {
        signal = jobSignal;
        for (let i = 0; i < 3; i++) {
          t.mock.timers.tick(30000);
          activity();
        }
        return result.promise;
      },
    });
    assert.equal(signal.aborted, false);
    if (stalled) t.mock.timers.tick(45001);
    result.resolve({ finalized: true, conclusion: { text: '完成', quote: '本轮原文' } });
    await job;
    assert.equal(signal.aborted, stalled);
    assert.equal(getThreadEvent(answer.id).payload.boardSketch?.finalized, stalled ? undefined : true);
    assert.equal(getThreadEvent(answer.id).content, '本轮原文');
  }
});

test('two length stops keep only final-source ink, never a stale conclusion or a third attempt', async () => {
  for (const mode of ['empty', 'point', 'error', 'abort']) {
    const controller = new AbortController();
    const phases = [];
    const board = startLiveBoard({ question: '复审是否通过？', signal: controller.signal, publish() {} },
      async ({ phase, push, recovery }) => {
        phases.push(phase);
        if (recovery) {
          if (mode === 'abort') controller.abort();
          if (mode === 'error') throw new Error('network');
          push('{"op":"conclude","source":9,"text":"无依据"}\n');
        } else if (mode !== 'empty') {
          push('{"op":"point","id":"p2","source":1,"heading":"结果","text":"已通过"}\n');
        }
        return 'truncated';
      }, 'fixture/artist');
    const result = await board.finalize('修复后通过', new AbortController().signal, () => {});
    assert.deepEqual(phases, ['final', 'final']);
    if (mode === 'abort') { assert.equal(result, undefined); continue; }
    assert.deepEqual(result.nodes, []);
    assert.equal(result.finalIssue, 'length');
    assert.equal(result.finalized, undefined);
    assert.equal(result.conclusion, undefined);
    assert.deepEqual(result.points?.map(p => p.quote), mode === 'empty' ? undefined : ['修复后通过']);
  }
});

test('an instant answer needs only one final call including its locally computed checks', async () => {
  const calls = [], previews = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '数学和 AI 中 cos 的作用', publish() {},
  }, async ({ phase, input, push }) => {
    calls.push({ phase, input });
    push('{"op":"check","kind":"cos","a":[1,0],"b":[2,0]}\n');
    push('{"op":"conclude","source":1,"text":"同向为 1"}\n');
  }, 'test/artist');
  const final = await board.finalize('方向相同，余弦为 1。', new AbortController().signal, value => previews.push(value));
  assert.deepEqual(calls.map(c => c.phase), ['final']);
  assert.equal(calls[0].input.evidence.cosine, true);
  assert.ok(previews.some(s => s.finishing && s.checks?.length));
  assert.equal(final.finalized, true);
  assert.equal(final.checks.length, 1);
  assert.equal(final.checks[0].result, '= 1');
});

test('repeated finalization cannot draw twice or supersede the first answer', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const board = startLiveBoard({ signal, question: '比较两种方案', publish() {} },
    req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  const task = board.finalize('完整答案', signal, () => {});
  const duplicate = board.finalize('重复通知', signal, () => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].push('{"op":"conclude","text":"结论","source":1}\n');
  calls[0].resolve();
  assert.equal((await task).conclusion.quote, '完整答案');
  assert.equal(await duplicate, undefined);
  assert.equal(await board.finalize('迟到通知', signal, () => {}), undefined);
  assert.equal(calls.length, 1);
});

test('cancel during finalization drops late commands even when the provider ignores abort', async () => {
  const calls = [], received = [];
  const controller = new AbortController();
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '为什么高维余弦接近零', publish: s => received.push(s),
  }, req => new Promise(() => calls.push(req)), 'test/artist');
  const task = board.finalize('维度的作用', controller.signal, s => received.push(s));
  controller.abort();
  calls[0].push('{"op":"conclude","source":1,"text":"迟到"}\n');
  assert.equal(await task, undefined);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(received, []);
});

test('a stalled artist releases the job and cannot publish late lines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [], previews = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '比较两种方法', publish() {},
  }, req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  const task = board.finalize('答案', new AbortController().signal, s => previews.push(s));
  t.mock.timers.tick(24000);
  assert.equal(await task, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.reason, 'timeout');
  calls[0].push('{"op":"conclude","text":"迟到","source":1}\n');
  calls[0].resolve();
  await next();
  assert.deepEqual(previews, []);
});

test('the artist streams sourced stages and edges without accepting topology from the solver', async () => {
  const slides = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '介绍项目分层和数据流', publish() {},
  }, async ({ phase, push, input }) => {
    if (phase !== 'final') return;
    assert.doesNotMatch(JSON.stringify(input.answer), /FlowNode/);
    push('{"op":"stage","id":"s1","label":"API",');
    push('"source":1}\n{"op":"stage","id":"s3","label":"无依据","source":9}\n');
    push('{"op":"stage","id":"s2","label":"错误边","via":[{"from":"missing"}],"source":1}\n');
    push('{"op":"stage","id":"s2","label":"DB","via":[{"from":"s1","label":"写入"}],"source":1}\n');
    push('{"op":"conclude","source":1,"text":"API 写入 DB"}\n');
  }, 'test/artist');
  const final = await board.finalize('API 写入 DB。\n\n~~~openui\nFlowNode("ignored")\n~~~', new AbortController().signal, s => slides.push(s));
  assert.ok(slides.some(s => s.flow?.nodes.length === 1));
  assert.deepEqual(final.flow.nodes.map(n => n.label), ['API', 'DB']);
  assert.equal(final.flow.nodes[0].quote, 'API 写入 DB。');
  assert.deepEqual(final.flow.edges, [{ from: 's1', to: 's2', label: '写入' }]);
});

test('resume retains steering and discards old drafts, conclusions and references', async () => {
  const signal = new AbortController().signal;
  const sketch = { title: '已绘内容', nodes: [{ id: 'a', text: '初稿', icon: 'box' }], notes: [],
    points: [{ id: 'p1', heading: '旧要点', quote: '旧正文' }], finishing: true,
    conclusion: { text: '旧结论' }, privateField: 'ignored' };
  const frames = [], calls = [];
  const director = startLiveBoard({ question: '继续核查', signal, resume: { sketch, steering: '保留范围' },
    publish: frame => frames.push(frame) }, async ({ input, push }) => {
    calls.push(input);
    push('{"op":"conclude","text":"已完成","source":1}\n');
  }, 'fixture/artist');
  assert.equal(director.frame.opening, true);
  assert.equal(calls.length, 0);
  director.seal();
  const result = await director.finalize('最新正文', signal, () => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].steering, '保留范围');
  assert.doesNotMatch(JSON.stringify([director.frame, frames, calls, result]), /已绘内容|初稿|旧要点|旧正文|旧结论|ignored/);
  assert.equal(result.conclusion.quote, '最新正文');
  assert.equal(result.points, undefined);
  assert.equal(sketch.nodes[0].text, '初稿');
});

test('after a failed turn, only successful final prose reaches the artist, separate from commentary, thinking and tools', { timeout: 15000 }, async t => {
  const { team, cwd, models, providerId, modelId } = await nativeBoard(t);
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const calls = [];
  t.mock.method(models, 'streamSimple', (_, input) => {
    calls.push(JSON.parse(input.messages[0].content));
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: '{"op":"conclude","source":2,"text":"核对完成"}\n' };
      },
    };
  });
  const primary = Promise.withResolvers();
  let attempt = 0;
  team.setThreadExecutorForTest(async ({ onTranscriptUpdate }) => {
    if (!attempt++) {
      onTranscriptUpdate([{ role: 'assistant', content: '旧尝试未完成。' }]);
      throw new Error('network interrupted');
    }
    const transcript = [{ role: 'assistant', content: [
      { type: 'thinking', thinking: 'PRIVATE_THINKING' },
      { type: 'text', text: '先核对任务。' },
      { type: 'toolCall', id: 'r1', name: 'read', arguments: { path: 'PRIVATE_PATH' }, output: 'PRIVATE_OUTPUT' },
      { type: 'text', text: '发现一项待确认。' },
      { type: 'thinking', thinking: 'PRIVATE_REVIEW' },
    ] }];
    onTranscriptUpdate(transcript);
    await primary.promise;
    return { status: 'completed', transcript: [...transcript, { role: 'assistant', content: '准备整理结果。' }, { role: 'assistant', content: [
      { type: 'text', text: '验收结果如下。' },
      { type: 'text', text: '全部核对成功。' },
    ] }] };
  });
  t.after(() => team.setThreadExecutorForTest(null));
  const { id } = await team.createAndStartThread(cwd, {
    prompt: '请核对任务的完成情况', title: '核对', isolation: 'workspace', engineId: 'pi-studio',
  });
  const turns = () => team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  await team.waitForTeamExecutionsForTest();
  const before = turns()[0];
  assert.equal(before.payload.error, true);
  assert.equal(before.content, '旧尝试未完成。');
  assert.equal(calls.length, 0);
  team.dispatchThread(id, { userEventId: before.payload.userEventId, trigger: 'resume' });
  try {
    await t.waitFor(() => assert.equal(turns()[1]?.payload.steps?.length, 5), { timeout: 5000 });
    const live = turns()[1];
    assert.equal(live.content, '先核对任务。\n\n发现一项待确认。');
    assert.equal(live.payload.liveSketch.opening, true);
    assert.equal(calls.length, 0);
  } finally {
    primary.resolve();
  }
  await team.waitForTeamExecutionsForTest();
  await t.waitFor(() => assert.ok(turns()[1]?.payload.boardSketch?.finalized));
  const [original, resumed] = turns();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].final, true);
  assert.deepEqual(calls[0].answer, [{ id: 1, text: '验收结果如下。' }, { id: 2, text: '全部核对成功。' }]);
  assert.doesNotMatch(JSON.stringify(calls), /旧尝试|PRIVATE|先核对|待确认|准备整理结果/);
  assert.equal(original.content, before.content);
  assert.equal(resumed.payload.userEventId, before.payload.userEventId);
  assert.equal(resumed.payload.boardSketch.conclusion.quote, '全部核对成功。');
});

test('reports separate the request from cited changes and outstanding checks', async () => {
  const director = startLiveBoard({
    question: '复审后修复任务状态', signal: new AbortController().signal, publish() {},
  }, async ({ push }) => {
    push('{"op":"layout","style":"report","title":"办结状态"}\n');
    push('{"op":"point","id":"p1","kind":"change","heading":"办结","text":"完成后更新总任务","source":1,"quote":"伪造引用"}\n');
    push('{"op":"point","id":"p2","kind":"next","heading":"待验证","text":"还需复测","source":2}\n');
    push('{"op":"point","id":"p3","kind":"check","heading":"通过","text":"复测通过","source":99}\n');
    push('{"op":"point","id":"p4","kind":"invented","heading":"注意","text":"尚未复测","source":2}\n');
    push('{"op":"point","id":"p5","kind":"finding","heading":"历史现象","text":"完成状态错误","source":3}\n');
    push('{"op":"point","id":"p0","kind":"change","heading":"无效编号","text":"不应出现","source":1}\n');
    push('{"op":"conclude","text":"改动尚待复测","source":2}\n');
  }, 'fixture/artist');
  assert.equal(director.frame.layout, undefined);
  assert.equal(director.frame.fromAnswer, false);
  director.seal();
  const result = await director.finalize('已更新总任务。\n\n尚未复测。\n\n此前完成状态错误。', new AbortController().signal, () => {});
  assert.equal(result.layout, 'report');
  assert.deepEqual(result.points.map(p => [p.kind, p.quote]), [
    ['change', '已更新总任务。'], ['next', '尚未复测。'], [undefined, '尚未复测。'], ['finding', '此前完成状态错误。'],
  ]);
  assert.equal(result.conclusion.quote, '尚未复测。');
});

test('a native receipt without public text never draws the generic task completion summary', async t => {
  const { team, cwd, models, providerId, modelId } = await nativeBoard(t);
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const artist = t.mock.method(models, 'streamSimple', () => { throw new Error('unexpected drawing request'); });
  team.setThreadExecutorForTest(async () => ({
    status: 'completed', summary: '任务已完成',
    transcript: [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'PRIVATE' }] }],
  }));
  t.after(() => team.setThreadExecutorForTest(null));
  const { id } = await team.createAndStartThread(cwd, {
    prompt: '了解本轮交付情况', title: '交付', isolation: 'workspace', engineId: 'pi-studio',
  });
  await team.waitForTeamExecutionsForTest();
  const turn = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');
  assert.equal(turn.payload.finalContent, '');
  assert.equal(turn.payload.boardSketch, undefined);
  assert.equal(artist.mock.callCount(), 0);
});
