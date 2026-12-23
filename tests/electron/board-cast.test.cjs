const test = require('node:test');
const assert = require('node:assert/strict');
const { startLiveBoard } = require('../../electron/main/domains/team/board-live-director.cjs');
const { composeLine, publicPassages } = require('../../electron/main/domains/team/board-composer.cjs');

const answer = '请求到达服务端。\n\n下载完成。';
const passages = publicPassages(answer);
const withCommand = (scene, command, final = true) => composeLine(scene, JSON.stringify(command), passages, final);
const first = { op: 'stage', id: 's1', label: '请求', source: 1 };
const second = { op: 'stage', id: 's2', label: '下载', source: 2, via: [{ from: 's1' }] };
const cue = { op: 'cue', view: 'trail', targets: ['s1', 's2'], focus: 's2', at: '下载', gesture: 'underline' };

test('director cannot add facts, external content, dangling references or speculative paths through a cue', () => {
  const base = withCommand({}, first);
  const connected = withCommand(base, second);
  for (const invalid of [{ view: '__proto__' }, { targets: ['s1', 's1'] }, { targets: ['s2', 's1'] },
    { targets: ['s1', 's3'] }, { gesture: 'html' }, { at: '失败' }, { at: ['下载'] }, { at: 'x'.repeat(25) }, { focus: 'p1' }, { view: 'compare' }]) {
    assert.equal(withCommand(connected, { ...cue, ...invalid }), undefined);
  }
  assert.equal(withCommand(connected, cue, false), undefined);
  const pending = withCommand(base, { ...second, via: [{ from: 's1', status: 'pending' }] });
  assert.equal(withCommand(pending, cue), undefined);
  const result = withCommand(connected, { ...cue, say: 'invented', html: 'untrusted', url: 'remote' });
  assert.deepEqual(result.cues, [{ view: 'trail', targets: ['s1', 's2'], focus: 's2', gesture: 'underline', at: '下载' }]);
  assert.equal(withCommand(result, cue), undefined);
  assert.deepEqual(withCommand(result, { op: 'retract', id: 's1' }).cues, []);
});

test('drawing only at finalization, optional cues share the same sourced and cancellable stream', async () => {
  const commands = [first, second, { op: 'conclude', source: 2, text: '下载完成' }, cue];
  const calls = [];
  const board = startLiveBoard({ threadId: 't', answerId: 'a', question: '下载完成了吗？',
    signal: new AbortController().signal, publish() {} }, async ({ phase, push }) => {
    calls.push(phase);
    for (const cmd of commands) push(JSON.stringify(cmd) + '\n');
  }, 'test');
  assert.deepEqual(calls, []);
  const result = await board.finalize(answer, new AbortController().signal, () => {});
  assert.deepEqual(calls, ['final']);
  assert.equal(result.stage, 'final');
  assert.equal(result.cues[0].focus, 's2');
  assert.equal(result.sourceStats.cited, 2);
});

test('stage illustrations stay local and an unknown link state cannot silently become confirmed', () => {
  const scene = withCommand({}, { ...first, icon: 'chat' });
  assert.equal(scene.flow.nodes[0].icon, 'chat');
  for (const icon of ['<svg>', 'not-a-symbol', 'https://invalid.test', '__proto__', {}]) {
    assert.equal(withCommand(scene, { ...second, icon }).flow.nodes[1].icon, undefined);
  }
  assert.equal(withCommand(scene, { ...second, via: [{ from: 's1', status: 'maybe' }] }), undefined);
  assert.equal(withCommand(scene, { ...second, via: [{ from: 's1', status: 'pending' }] }).flow.edges[0].status, 'pending');
});
