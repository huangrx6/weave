import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canResolve, excerpt, identity, sourceKey,
} from '../../web/src/features/board/reader/material.ts';
import { parseSimulation, replay } from '../../web/src/features/board/reader/simulation.ts';

// The same observation can have different causes. Reveal the trace only on request.
const receiptDemo = {
  assumption: '模拟服务按任务编号持久记录执行结果。',
  initial: 'ready',
  states: [
    { id: 'ready', text: '任务 17 等待发送。', steps: [
      { label: '发送任务 17', to: 'sent', events: ['发送任务 17'] },
    ] },
    { id: 'sent', text: '选择模拟条件。', steps: [
      { label: '执行前丢失', to: 'missing', events: ['请求丢失', '等待超时'] },
      { label: '记录成功后回执丢失', to: 'recorded', events: ['执行任务 17', '持久记录结果', '回执丢失', '等待超时'] },
    ] },
    { id: 'missing', text: '等待超时。', steps: [
      { label: '查任务 17', to: 'uncertain', events: ['查询任务 17', '没有找到记录'] },
    ] },
    { id: 'recorded', text: '等待超时。', steps: [
      { label: '查任务 17', to: 'found', events: ['查询任务 17', '找到完成记录'] },
    ] },
    { id: 'uncertain', text: '查不到记录，请进一步核实。', steps: [] },
    { id: 'found', text: '任务 17 已完成。', steps: [
      { label: '补取结果', to: 'done', events: ['返回已记录的结果'] },
    ] },
    { id: 'done', text: '已取回任务 17 的结果，未重复执行。', steps: [] },
  ],
};

const source = {
  scopeKey: 'room', sourceId: 'a-127', versionId: 'v1', author: '测试员', task: '重试',
  question: '能否重试？',
  blocks: [
    { blockId: 'b', text: '同一句' },
    { blockId: 'z', text: '😀同一句\r\n收到', stable: true },
    { blockId: 'a', text: '回执' },
  ],
};
const range = { blockId: 'z', start: 2, end: 5 };
const anchor = excerpt(source, [range]);
test('scoped public identities exclude author labels, raw documents and duplicate prose', () => {
  assert.deepEqual(anchor, { ...identity(source), ranges: [range], part: 'excerpt', quote: '同一句', inProgress: undefined });
  assert.deepEqual(Object.keys(identity(source)), ['scopeKey', 'sourceId', 'versionId']);
  for (const change of [{ sourceId: 'b-127' }, { scopeKey: 'other' }, { versionId: 'v2' }]) {
    const other = { ...source, ...change };
    assert.notEqual(sourceKey(other), sourceKey(source));
    assert.equal(canResolve(other, anchor), false);
  }
  assert.equal(canResolve({ ...source, unavailable: true }, anchor), false);
  assert.equal(canResolve(source, { ...anchor, quote: '另一段' }), false);
});

test('ordered LF UTF-16 ranges round-trip without widening or cutting a surrogate pair', () => {
  const last = { blockId: 'a', start: 0, end: 2 };
  const multi = excerpt(source, [{ ...range, start: 0, end: 8 }, last]);
  assert.equal(multi.quote, '😀同一句\n收到\n回执');
  for (const ranges of [[], [last, range], [range, range], ...[
    { start: -1 }, { start: 1 }, { start: 0, end: 1 }, { start: 2.3 }, { end: 9 },
    { end: Infinity }, { start: 5 }, { end: 2 }, { blockId: 'gone' },
  ].map(patch => [{ ...range, ...patch }])]) assert.equal(excerpt(source, ranges), undefined);
  assert.equal(excerpt({ ...source, blocks: [...source.blocks, source.blocks[1]] }, [range]), undefined);
});

test('streaming accepts stable selections only, never the entire unfinished turn', () => {
  const live = { ...source, streaming: true };
  assert.equal(excerpt(live, [range]).inProgress, true);
  assert.equal(excerpt(live, [{ ...range, blockId: 'b', start: 0, end: 2 }]), undefined);
  assert.equal(canResolve(live, anchor), true);
});

test('simulation shares a timeout, diverges on lookup, replays exactly and resets', () => {
  const graph = parseSimulation(receiptDemo);
  assert.ok(graph);
  assert.equal(replay(graph, [0, 0]).state.text, replay(graph, [0, 1]).state.text);
  assert.deepEqual(replay(graph, [0, 0, 0]).events, ['发送任务 17', '请求丢失', '等待超时', '查询任务 17', '没有找到记录']);
  assert.deepEqual(replay(graph, [0, 1, 0, 0]).events,
    ['发送任务 17', '执行任务 17', '持久记录结果', '回执丢失', '等待超时', '查询任务 17', '找到完成记录', '返回已记录的结果']);
  assert.deepEqual(replay(graph, []).events, []);
  assert.equal(replay(graph, []).state.id, 'ready');
});

test('reject non-declarative properties at every level, cycles, dangling targets, unreachable states and limits', () => {
  for (const edit of [
    g => { g.initial = 'missing-id'; }, g => { g.states.push(g.states[0]); },
    g => { g.states[0].steps[0].to = 'ready'; }, g => { g.states[0].steps[0].to = 'none'; },
    g => { g.states[1].steps.pop(); }, g => { g.states[0].steps[0].events = [{ url: 'file:' }]; },
    g => { g.script = 'return 1'; }, g => { g.states[0].request = 'network'; },
    g => { g.states[0].steps[0].tool = 'file'; }, g => { g.assumption = '文'.repeat(481); },
    g => { for (const node of g.states) for (const step of node.steps) step.events = Array(8).fill('文'.repeat(480)); },
    g => { g.states = Array.from({ length: 18 }, (_, i) => ({
      id: String(i), text: '状态', steps: i === 17 ? [] : [{ label: '继续', events: [], to: String(i + 1) }],
    })); g.initial = '0'; },
  ]) {
    const invalid = structuredClone(receiptDemo);
    edit(invalid);
    assert.equal(parseSimulation(invalid), undefined);
  }
  for (const value of [null, false, {}, 'script', []]) assert.equal(parseSimulation(value), undefined);
});
