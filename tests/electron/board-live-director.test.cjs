const assert = require('node:assert/strict');
const test = require('node:test');
const { setImmediate: next } = require('node:timers/promises');
const { applyLine, lineDecoder, startLiveBoard } = require('../../electron/main/domains/team/board-live-director.cjs');
const { fixture, nativeBoard } = require('./helpers/team-board-runtime.cjs');

test('JSONL: split commands, edits, fixed shapes and table limits, no executable fields', () => {
  let scene = { nodes: [], notes: [] };
  let accepted = 0;
  const push = lineDecoder(line => {
    const updated = applyLine(scene, line);
    if (updated) { scene = updated; accepted++; }
  });
  push('{"op":"title","text":"多');
  assert.equal(accepted, 0);
  push('个工序"}\nnot json\n{"op":"add","id":"a","icon":"javascript:","text":"剪辑","html":"bad"}\n');
  push('{"op":"add","id":"b","text":"导出"}\n{"op":"connect","from":"a","to":"b","text":"再"}\n');
  push('{"op":"focus","id":"a"}\n{"op":"update","id":"a","detail":"仅一台设备"}\n');
  push('{"op":"execute","text":"bad"}\n{"op":"focus","id":"bad"}\n{"op":"columns","labels":["工作","耗时"]}\n');
  push('{"op":"row","id":"r1","cells":["A",6]}\n{"op":"row","id":"r1","cells":["A",4]}\n');
  push('{"op":"row","id":"r2","cells":["bad"]}\n{"op":"ask","text":"如何排期？"}');
  assert.equal(scene.question, undefined);
  push('', true);
  assert.equal(scene.title, '多个工序');
  assert.equal(scene.nodes[0].icon, 'box');
  assert.equal(scene.nodes[0].detail, '仅一台设备');
  assert.equal(scene.nodes[0].link, '再');
  assert.equal(scene.focus, 'a');
  assert.equal(scene.question, '如何排期？');
  assert.equal(JSON.stringify(scene).includes('bad'), false);
  assert.deepEqual(scene.rows, [{ id: 'r1', cells: ['A', '4'], before: ['', '6'] }]);
  for (let i = 0; i < 10; i++) {
    push(JSON.stringify({ op: 'add', id: String(i), text: 'more' }) + '\n');
    push(JSON.stringify({ op: 'row', id: String(i), cells: ['more', i] }) + '\n');
  }
  assert.equal(scene.nodes.length, 4);
  assert.equal(scene.rows.length, 4);
  push('{"op":"remove","id":"b"}\n');
  assert.equal(scene.nodes[0].link, undefined);
  push('x'.repeat(12001));
  push('{"op":"title","text":"仅是上一行的尾部"}\n');
  assert.notEqual(scene.title, '仅是上一行的尾部');
  push(('{"op":"focus","id":"a"}\n').repeat(600));
  push('{"op":"title","text":"长流的末行"}', true);
  assert.equal(scene.title, '长流的末行');
});

test('one in-flight sketch, coalesced public updates, steering supersedes an old stream, abort drops late lines', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const published = [];
  const calls = [];
  const controller = new AbortController();
  const board = startLiveBoard({
    signal: controller.signal, question: '比较两个方案 {{secret:EXAMPLE}}', publish: s => published.push(s),
  }, request => new Promise(resolve => {
    calls.push({ ...request, resolve });
  }), 'fixture/artist');
  assert.equal(calls.length, 1);
  calls[0].push('{"op":"title","text":"比较"}\n');
  assert.equal(published[0].title, '比较');
  assert.equal(published[0].fromAnswer, false);
  for (let i = 0; i < 3; i++) board.observe('', []);
  board.observe('', [{ name: 'read', status: 'running', arguments: 'PRIVATE', output: 'PRIVATE' }]);
  board.observe('', [{ name: 'read', status: 'completed', arguments: 'PRIVATE', output: 'PRIVATE' }]);
  t.mock.timers.tick(2000);
  assert.equal(calls.length, 1);
  board.steer('比较第二个方案');
  assert.ok(calls[0].signal.aborted);
  calls[0].push('{"op":"title","text":"已失效"}\n');
  calls[0].resolve();
  await next();
  t.mock.timers.tick(700);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input.tools, [{ name: 'read', status: 'completed' }]);
  assert.equal(calls[1].input.steering, '比较第二个方案');
  assert.doesNotMatch(JSON.stringify(calls[1].input), /PRIVATE|EXAMPLE/);
  calls[1].resolve();
  await next();
  board.observe('公开的正文'.repeat(20), []);
  t.mock.timers.tick(700);
  calls[2].push('{"op":"note","id":"x","text":"已公开的内容"}\n');
  assert.equal(published[1].revisionPending, true);
  assert.equal(published[2].fromAnswer, true);
  assert.equal(published[2].revisionPending, undefined);
  controller.abort();
  calls[2].push('{"op":"title","text":"迟到"}\n');
  calls[2].resolve();
  await next();
  t.mock.timers.tick(30000);
  assert.equal(calls.length, 3);
  assert.equal(published.length, 3);
});

test('native silent turn publishes a sketch before any public text and settles independently of its artist', { timeout: 15000 }, async t => {
  const { team, cwd, models, providerId, modelId } = await nativeBoard(t);
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const primary = Promise.withResolvers();
  const artist = Promise.withResolvers();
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
          if (JSON.parse(input.messages[0].content).final) {
            yield { type: 'text_delta', delta: '{"op":"layout","style":"steps","title":"定稿"}\n' };
            await finalize.promise;
            yield { type: 'text_delta', delta: '{"op":"point","id":"p1","heading":"依据","source":1,"text":"核对任务"}\n' };
            yield { type: 'text_delta', delta: '{"op":"conclude","source":1,"text":"完成"}' };
            return;
          }
          yield { type: 'text_delta', delta: '{"op":"title","text":"已知' };
          yield { type: 'text_delta', delta: '条件"}\n{"op":"add","id":"a","text":"任务A"}\n' };
          await artist.promise;
          yield { type: 'text_delta', delta: '{"op":"add","id":"b","text":"任务B"}\n' };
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
    for (let i = 0; i < 160 && !current()?.payload.liveSketch?.nodes.length; i++) await new Promise(r => setTimeout(r, 15));
    assert.equal(current().content, '');
    assert.equal(current().payload.liveSketch.nodes[0].text, '任务A');
    assert.doesNotMatch(JSON.stringify(current().payload.liveSketch), /PRIVATE/);
    assert.equal(inputs.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(inputs[0].messages[0].content)).sort(), ['answer', 'question', 'sketch', 'steering', 'tools']);
    primary.resolve();
    await team.waitForTeamExecutionsForTest();
  } finally {
    primary.resolve();
    artist.resolve();
  }
  await next();
  assert.equal(current().payload.readingVersion, 2);
  assert.equal(current().payload.boardArtist, providerId + '/' + modelId);
  assert.equal(current().content, 'FINAL_TEXT');
  assert.equal(current().resolved, true);
  assert.equal(current().payload.liveSketch, null);
  assert.ok(primaryPrompts.length);
  assert.doesNotMatch(primaryPrompts.join(' '), /root\s*=\s*Card\(|```openui/i);
  for (let i = 0; i < 100 && inputs.length < 2; i++) await new Promise(r => setTimeout(r, 10));
  finalize.resolve();
  assert.deepEqual(JSON.parse(inputs[1].messages[0].content).answer, [{ id: 1, text: 'FINAL_TEXT' }]);
  for (let i = 0; i < 100 && !current().payload.boardSketch?.finalized; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(current().payload.boardSketch.title, '定稿');
  assert.equal(current().payload.boardSketch.finalized, true);
  assert.equal(current().payload.boardSketch.conclusion.quote, 'FINAL_TEXT');
  assert.equal(current().payload.boardSketch.points[0].text, '核对任务');
  assert.equal(current().content, 'FINAL_TEXT');
  assert.equal(current().payload.boardSketch.nodes[0].text, '任务A');
  assert.equal(current().payload.boardSketch.nodes[1].text, '任务B');
  assert.equal(JSON.parse(inputs[1].messages[0].content).sketch.nodes[1].text, '任务B');
  assert.doesNotMatch(JSON.stringify(current().payload.boardSketch), /PRIVATE|过期/);
});

test('corrections keep old ink and immutable ids, moves break only obsolete links', () => {
  let scene = { nodes: [], notes: [] };
  const send = cmd => { scene = applyLine(scene, JSON.stringify(cmd)) || scene; };
  for (const id of ['a', 'b', 'c']) send({ op: 'add', id, text: id, detail: '初版' });
  send({ op: 'connect', from: 'a', to: 'b', text: 'ab' });
  send({ op: 'connect', from: 'b', to: 'c', text: 'bc' });
  send({ op: 'note', id: 'k', text: '昨天' });
  send({ op: 'columns', labels: ['对象', '时间'] });
  send({ op: 'row', id: 'r', cells: ['测试', 7] });
  const original = scene;
  send({ op: 'order', ids: ['a', 'a', 'c'] });
  send({ op: 'order', ids: ['b', 'c', 'd'] });
  send({ op: 'order', ids: ['a', 'b'] });
  send({ op: 'row', id: 'r', cells: ['坏数据'] });
  send({ op: 'columns', labels: ['新', '列'] });
  send({ op: 'strike', id: 'missing' });
  assert.equal(scene, original);
  send({ op: 'order', ids: ['b', 'c', 'a'] });
  send({ op: 'update', id: 'b', text: 'B', detail: '新版' });
  send({ op: 'update', id: 'k', text: '今天' });
  send({ op: 'row', id: 'r', cells: ['测试', 2] });
  send({ op: 'row', id: 'r', cells: ['测试', 2] });
  assert.deepEqual(scene.nodes.map(n => n.id), ['b', 'c', 'a']);
  assert.equal(scene.nodes[0].link, 'bc');
  assert.equal(scene.nodes[2].link, undefined);
  assert.equal(scene.nodes[0].before, 'b');
  assert.equal(scene.nodes[0].oldDetail, '初版');
  assert.equal(scene.notes[0].before, '昨天');
  assert.deepEqual(scene.rows[0].before, ['', '7']);
  assert.equal(original.rows[0].cells[1], '7');
  send({ op: 'strike', id: 'c' });
  assert.deepEqual(scene.crossed, ['c · 初版']);
  assert.equal(scene.nodes[0].link, undefined);
  for (const id of ['k', 'r', 'a', 'b']) send({ op: 'strike', id });
  assert.equal(scene.crossed.length, 3);
  assert.equal(scene.rows.length + scene.notes.length + scene.nodes.length, 0);
});

test('tool bursts cannot exhaust the last correction and an unanswered edit stays marked', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inputs = [];
  let latest;
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '比较现有两个方案', publish: s => { latest = s; },
  }, async ({ input, push }) => {
    inputs.push(input);
    if (inputs.length === 1) push('{"op":"note","id":"n","text":"仅限旧版"}\n');
  }, 'fixture/artist');
  await next();
  for (const status of ['running', 'completed', 'failed']) {
    board.observe('公开摘要'.repeat(20), [{ name: 'read', status }]);
    t.mock.timers.tick(700);
    await next();
  }
  assert.equal(inputs.length, 2);
  board.steer('纠正为仅限新版');
  t.mock.timers.tick(150);
  await next();
  assert.equal(inputs.length, 3);
  assert.equal(inputs[2].answer, '');
  assert.equal(inputs[2].steering, '纠正为仅限新版');
  assert.equal(latest.revisionPending, true);
  assert.equal(latest.notes[0].text, '仅限旧版');
  board.stop();
});

test('composition references public passages only and cannot grant an interim conclusion', () => {
  const { publicPassages, composeLine } = require('../../electron/main/domains/team/board-composer.cjs');
  const sources = publicPassages('公开一\n\n~~~js\nPRIVATE_CODE\n~~~\n\n公开二');
  assert.deepEqual(sources, [{ id: 1, text: '公开一' }, { id: 2, text: '公开二' }]);
  const line = cmd => JSON.stringify({ op: 'point', id: 'p1', source: 1, heading: '小标题', text: '解释', ...cmd });
  const scene = composeLine({}, line({ html: 'PRIVATE', quote: 'fake', action: 'tool' }), sources, false);
  assert.equal(scene.points[0].quote, '公开一');
  assert.doesNotMatch(JSON.stringify(scene), /PRIVATE|fake|tool/);
  for (const cmd of [{ op: 'conclude' }, { source: 3 }, { id: 'p5' }, { op: 'script' }, { text: '' }]) {
    assert.equal(composeLine(scene, line(cmd), sources, false), undefined);
  }
  const updated = composeLine(scene, line({ text: '更正', source: 2 }), sources, true);
  assert.deepEqual(updated.points.map(p => [p.text, p.quote]), [['更正', '公开二']]);
  assert.equal(composeLine(updated, line({ op: 'conclude', source: 2 }), sources, true).conclusion.quote, '公开二');
});

test('live points survive layout changes until replaced, incomplete or cancelled final passes never commit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const outcome of ['ok', 'abort', 'invalid']) {
    const controller = new AbortController();
    const published = [], phases = [];
    const director = startLiveBoard({
      question: '给出两个方案的比较依据', signal: new AbortController().signal, publish: s => published.push(s),
    }, async ({ push, phase, input }) => {
      phases.push(phase);
      if (phase === 'sketch') push('{"op":"add","id":"a","text":"任务"}\n');
      if (phase === 'compose') push('{"op":"point","id":"p1","source":1,"heading":"比较","text":"初稿"}\n');
      if (phase === 'final') {
        assert.equal(input.final, true);
        push('{"op":"layout","style":"compare","title":"最终对比"}\n');
        if (outcome === 'abort') controller.abort();
        push('{"op":"point","id":"p1","source":1,"heading":"比较","text":"修订"}\n');
        if (outcome !== 'invalid') push('{"op":"conclude","text":"结论","source":1}\n');
      }
    }, 'fixture/artist');
    await next();
    director.observe('公开的解答'.repeat(20), []);
    t.mock.timers.tick(700);
    await next();
    director.seal();
    const previews = [];
    const result = await director.finalize('最终正文', controller.signal, value => previews.push(value));
    assert.deepEqual(phases, ['sketch', 'compose', 'final']);
    assert.equal(previews[0].points[0].text, '初稿');
    assert.equal(published.at(-1).points[0].text, '初稿');
    if (outcome === 'ok') {
      assert.equal(result.points[0].text, '修订');
      assert.equal(result.conclusion.quote, '最终正文');
      assert.equal(result.nodes[0].id, 'a');
    } else assert.equal(result, undefined);
    if (outcome === 'abort') assert.equal(previews.length, 1);
  }
});

test('a truncated final can use one unused pass for a sourced conclusion only', async () => {
  const calls = [];
  const director = startLiveBoard({ question: '解释一种算法', signal: new AbortController().signal, publish() {} },
    async ({ input, push, phase }) => {
      calls.push(phase);
      if (phase === 'sketch') push('{"op":"add","id":"a","text":"算法"}\n');
      else if (!input.conclusionOnly) {
        push('{"op":"layout","title":"解法","style":"steps"}\n{"op":"point","id":"p1","heading":"怎么做","text":"第一步","source":1}\n');
        return 'truncated';
      } else {
        push('{"op":"layout","title":"不应采用","style":"outline"}\n{"op":"conclude","text":"完成","source":1}\n');
        push('{"op":"point","id":"p1","heading":"覆盖","text":"不应采用","source":1}\n');
      }
    }, 'fixture/artist');
  await next();
  const result = await director.finalize('答案原文', new AbortController().signal, () => {});
  assert.deepEqual(calls, ['sketch', 'final', 'final']);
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
      const truncated = bodies.length === 2;
      const delta = truncated ? { reasoning_content: 'PRIVATE' } : { content: bodies.length === 1
        ? '{"op":"title","text":"审核结果"}'
        : [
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
  assert.equal(bodies.length, 3);
  assert.ok(requests.every(options => !Object.hasOwn(options, 'maxTokens')));
  assert.deepEqual(bodies.map(b => b.max_tokens ?? b.max_completion_tokens), [270000, 270000, 270000]);
  assert.deepEqual(bodies.map(b => b.reasoning_effort), ['minimal', 'minimal', 'minimal']);
  const retry = JSON.parse(bodies[2].messages.at(-1).content);
  assert.deepEqual(retry.answer.map(p => p.id), [1, 2, 5, 6]);
  assert.equal(retry.conclusionOnly, false);
  assert.doesNotMatch(JSON.stringify(retry), /PRIVATE|早期审核|第三段|sketch/);
  assert.equal(result.finalized, undefined);
  assert.equal(result.stage, 'partial');
  assert.deepEqual(result.coverage, { covered: 4, total: 6 });
  assert.equal(result.title, '审核结果');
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

test('two length stops keep only final-source ink, never a stale conclusion or a third attempt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['empty', 'point', 'error', 'abort']) {
    const controller = new AbortController();
    const phases = [];
    const board = startLiveBoard({ question: '复审是否通过？', signal: controller.signal, publish() {} },
      async ({ phase, push, recovery }) => {
        phases.push(phase);
        if (phase === 'sketch') return push('{"op":"add","id":"a","text":"检查"}\n');
        if (phase === 'compose') return push('{"op":"point","id":"p1","source":1,"heading":"中途","text":"未通过"}\n');
        if (recovery) {
          if (mode === 'abort') controller.abort();
          if (mode === 'error') throw new Error('network');
          push('{"op":"conclude","source":9,"text":"无依据"}\n');
        } else if (mode !== 'empty') {
          push('{"op":"point","id":"p2","source":1,"heading":"结果","text":"已通过"}\n');
        }
        return 'truncated';
      }, 'fixture/artist');
    await next();
    board.observe('还在执行'.repeat(20), []);
    t.mock.timers.tick(700);
    await next();
    const result = await board.finalize('修复后通过', new AbortController().signal, () => {});
    assert.deepEqual(phases, ['sketch', 'compose', 'final', 'final']);
    if (mode === 'abort') { assert.equal(result, undefined); continue; }
    assert.equal(result.nodes[0].text, '检查');
    assert.equal(result.finalIssue, 'length');
    assert.equal(result.finalized, undefined);
    assert.equal(result.conclusion, undefined);
    assert.deepEqual(result.points?.map(p => p.quote), mode === 'empty' ? undefined : ['修复后通过']);
  }
});

test('an instant answer can finish before the first stroke without cancelling the drawing or skipping checks', async () => {
  const calls = [], live = [], preview = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '数学和 AI 中 cos 的作用', publish: value => live.push(value),
  }, req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  board.observe('方向相同，余弦为 1。', []);
  const task = board.finalize('方向相同，余弦为 1。', new AbortController().signal, value => preview.push(value));
  await next();
  assert.equal(calls[0].signal.aborted, false);
  calls[0].push('{"op":"add","id":"u","text":"方向"}\n');
  calls[0].resolve();
  await next();
  assert.equal(calls[1].phase, 'check');
  assert.equal(calls[1].input.sketch.nodes[0].text, '方向');
  calls[1].push('{"op":"check","kind":"cos","a":[1,0],"b":[2,0]}\n');
  calls[1].resolve();
  await next();
  assert.equal(calls[2].phase, 'final');
  assert.equal(calls[2].input.sketch.checks[0].result, '= 1');
  assert.ok(preview.some(s => s.finishing && s.checks?.length));
  calls[2].push('{"op":"conclude","source":1,"text":"同向为 1"}\n');
  calls[2].resolve();
  const final = await task;
  assert.equal(final.finalized, true);
  assert.equal(final.checks.length, 1);
  assert.deepEqual(live, []);
  assert.equal(calls.length, 3);
});

test('a pending public composition drains into the final input, without scheduling another partial pass', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '比较两种方案', publish() {},
  }, req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  calls[0].resolve();
  await next();
  board.observe('公开的内容'.repeat(20), []);
  t.mock.timers.tick(700);
  assert.equal(calls[1].phase, 'compose');
  const task = board.finalize('完整答案', new AbortController().signal, () => {});
  assert.equal(calls[1].signal.aborted, false);
  calls[1].push('{"op":"point","id":"p1","heading":"比较","text":"初稿","source":1}\n');
  calls[1].resolve();
  await next();
  assert.equal(calls[2].input.sketch.points[0].text, '初稿');
  calls[2].push('{"op":"conclude","text":"结论","source":1}\n');
  calls[2].resolve();
  const result = await task;
  assert.equal(result.points, undefined);
  assert.equal(result.conclusion.quote, '完整答案');
  t.mock.timers.tick(50000);
  assert.equal(calls.length, 3);
});

test('cancel during handoff drops late commands even when the provider ignores abort', async () => {
  const calls = [], received = [];
  const controller = new AbortController();
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '为什么高维余弦接近零', publish: s => received.push(s),
  }, req => new Promise(() => calls.push(req)), 'test/artist');
  const task = board.finalize('维度的作用', controller.signal, s => received.push(s));
  controller.abort();
  calls[0].push('{"op":"title","text":"迟到"}\n');
  assert.equal(await task, undefined);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(received, []);
});

test('the first public token does not suppress an outstanding comparison or interrupt a study at handoff', async () => {
  const calls = [], slides = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '高维向量余弦为何接近 0？', publish: s => slides.push(s),
  }, req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  board.observe('首', []);
  calls[0].push('{"op":"title","text":"高维方向"}\n');
  calls[0].resolve();
  await next();
  assert.equal(calls[1].phase, 'check');
  board.seal();
  calls[1].push('{"op":"check","kind":"spread","dimension":16}\n');
  const task = board.finalize('均匀随机取向', new AbortController().signal, s => slides.push(s));
  assert.equal(slides.at(-1).checks.length, 1);
  assert.equal(slides.at(-1).finishing, true);
  calls[1].push('{"op":"check","kind":"spread","dimension":256}\n');
  calls[1].resolve();
  await next();
  assert.equal(calls[2].phase, 'final');
  assert.equal(calls[2].input.sketch.checks.length, 2);
  calls[2].push('{"op":"conclude","text":"完成","source":1}\n');
  calls[2].resolve();
  assert.equal((await task).checks.length, 2);
});

test('a stalled artist leaves time to finalize, and cannot write into the next pass', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const board = startLiveBoard({
    signal: new AbortController().signal, question: '比较两种方法', publish() {},
  }, req => new Promise(resolve => calls.push({ ...req, resolve })), 'test/artist');
  const task = board.finalize('答案', new AbortController().signal, () => {});
  t.mock.timers.tick(24000);
  await next();
  assert.equal(calls[0].signal.reason, 'timeout');
  assert.equal(calls[1].phase, 'final');
  calls[0].push('{"op":"title","text":"旧稿"}\n');
  calls[1].push('{"op":"conclude","text":"完成","source":1}\n');
  calls[1].resolve();
  assert.equal((await task).title, undefined);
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

test('resume publishes existing marks before generation and re-sources the final answer', async () => {
  const signal = new AbortController().signal;
  const sketch = { title: '已绘内容', nodes: [{ id: 'a', text: '初稿', icon: 'box' }], notes: [],
    points: [{ id: 'p1', heading: '旧要点', quote: '旧正文' }], finishing: true,
    conclusion: { text: '旧结论' }, privateField: 'ignored' };
  const frames = [], calls = [];
  const director = startLiveBoard({ question: '继续核查', signal, resume: { sketch, steering: '保留范围' },
    publish: frame => frames.push(frame) }, async ({ input, phase, push }) => {
    calls.push(input);
    if (phase === 'sketch') push('{"op":"update","id":"a","text":"更新后"}\n');
    if (phase === 'final') push('{"op":"conclude","text":"已完成","source":1}\n');
  }, 'fixture/artist');
  assert.deepEqual(frames[0].nodes, sketch.nodes);
  assert.equal(frames[0].finishing, undefined);
  assert.equal(calls[0].steering, '保留范围');
  assert.deepEqual(calls[0].sketch.points, sketch.points);
  assert.equal(calls[0].sketch.privateField, undefined);
  assert.equal(calls[0].sketch.conclusion, undefined);
  await next();
  director.seal();
  const result = await director.finalize('最新正文', signal, () => {});
  assert.equal(result.nodes[0].text, '更新后');
  assert.equal(result.conclusion.quote, '最新正文');
  assert.equal(result.points, undefined);
  assert.equal(sketch.nodes[0].text, '初稿');
});

test('a network failure and explicit resume keep the previous drawing and seed the new artist', { timeout: 15000 }, async t => {
  const { team, cwd, models, providerId, modelId } = await nativeBoard(t);
  team.saveTeamSettings({ boardModelRef: providerId + '/' + modelId, boardAutoDraw: true });
  const sketches = [];
  const drawn = [Promise.withResolvers(), Promise.withResolvers()];
  let attempt = 0;
  t.mock.method(models, 'streamSimple', (_, input) => ({
    async *[Symbol.asyncIterator]() {
      const request = JSON.parse(input.messages[0].content);
      if (request.final) {
        yield { type: 'text_delta', delta: '{"op":"conclude","source":1,"text":"核对完成"}\n' };
        return;
      }
      const index = sketches.push(request.sketch) - 1;
      yield { type: 'text_delta', delta: index === 0
        ? '{"op":"add","id":"a","text":"核对中"}\n'
        : '{"op":"update","id":"a","text":"已核对"}\n' };
      drawn[index]?.resolve();
    },
  }));
  team.setThreadExecutorForTest(async () => {
    const index = attempt++;
    await drawn[index].promise;
    if (!index) throw new Error('network interrupted');
    return { status: 'completed', summary: '全部核对成功。' };
  });
  t.after(() => team.setThreadExecutorForTest(null));
  const { id } = await team.createAndStartThread(cwd, {
    prompt: '请核对任务的完成情况', title: '核对', isolation: 'workspace', engineId: 'pi-studio',
  });
  const turns = () => team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  await team.waitForTeamExecutionsForTest();
  const before = turns()[0];
  assert.equal(before.payload.error, true);
  assert.equal(before.payload.boardSketch.nodes[0].text, '核对中');
  team.dispatchThread(id, { userEventId: before.payload.userEventId, trigger: 'resume' });
  await team.waitForTeamExecutionsForTest();
  for (let i = 0; i < 100 && !turns()[1]?.payload.boardSketch?.finalized; i++) await new Promise(r => setTimeout(r, 10));
  const [original, resumed] = turns();
  assert.deepEqual(sketches[1].nodes, before.payload.boardSketch.nodes);
  assert.deepEqual(original.payload.boardSketch, before.payload.boardSketch);
  assert.equal(resumed.payload.userEventId, before.payload.userEventId);
  assert.equal(resumed.payload.boardSketch.nodes[0].text, '已核对');
  assert.equal(resumed.payload.boardSketch.conclusion.quote, '全部核对成功。');
});

test('reports separate the request from cited changes and outstanding checks', async () => {
  const snapshots = [];
  const director = startLiveBoard({
    question: '复审后修复任务状态', signal: new AbortController().signal, publish: scene => snapshots.push(scene),
  }, async ({ push, phase }) => {
    if (phase === 'sketch') push('{"op":"title","style":"report","text":"任务状态复审"}\n');
    if (phase === 'final') {
      push('{"op":"layout","style":"report","title":"办结状态"}\n');
      push('{"op":"point","id":"p1","kind":"change","heading":"办结","text":"完成后更新总任务","source":1,"quote":"伪造引用"}\n');
      push('{"op":"point","id":"p2","kind":"next","heading":"待验证","text":"还需复测","source":2}\n');
      push('{"op":"point","id":"p3","kind":"check","heading":"通过","text":"复测通过","source":99}\n');
      push('{"op":"point","id":"p4","kind":"invented","heading":"注意","text":"尚未复测","source":2}\n');
      push('{"op":"point","id":"p5","kind":"finding","heading":"历史现象","text":"完成状态错误","source":3}\n');
      push('{"op":"point","id":"p9","kind":"change","heading":"越界","text":"不应出现","source":1}\n');
      push('{"op":"conclude","text":"改动尚待复测","source":2}\n');
    }
  }, 'fixture/artist');
  await next();
  assert.equal(snapshots.at(-1).layout, 'report');
  assert.equal(snapshots.at(-1).fromAnswer, false);
  director.seal();
  const result = await director.finalize('已更新总任务。\n\n尚未复测。\n\n此前完成状态错误。', new AbortController().signal, () => {});
  assert.equal(result.layout, 'report');
  assert.deepEqual(result.points.map(p => [p.kind, p.quote]), [
    ['change', '已更新总任务。'], ['next', '尚未复测。'], [undefined, '尚未复测。'], ['finding', '此前完成状态错误。'],
  ]);
  assert.equal(result.conclusion.quote, '尚未复测。');
});
