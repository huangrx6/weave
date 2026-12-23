'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBoardScene } = require('../../electron/main/domains/team/board-scene.cjs');
const { sceneFromArtifact } = require('../../electron/main/domains/team/board-records.cjs');

const layout = {
  version: 1, type: 'flow', title: '消息', constraints: { direction: 'LR' },
  nodes: [{ id: 'sender', label: '客户端', kind: 'client' }, { id: 'server', kind: 'service', label: '服务端' }],
  edges: [{ from: 'sender', to: 'server', label: '提交', kind: 'async' }], groups: [], cards: [],
};
const artifact = data => sceneFromArtifact({ kind: 'canvas', bodyText: JSON.stringify(data) }, { allowMissingImages: true });

for (const type of ['architecture', 'flow', 'state', 'dependency', 'sequence', 'network', 'mindmap']) {
  test('canvas artifacts read versioned layout scenes for ' + type, () => {
    const value = { ...layout, type, cards: [{ title: '备注', items: ['确认后提交'] }] };
    const canvas = artifact(value);
    assert.equal(canvas.version, 2);
    assert.equal(canvas.kind, 'canvas');
    assert.deepEqual(parseBoardScene(canvas), canvas);
    assert.ok(canvas.elements.some(e => e.kind === 'arrow' && e.label === '提交' && e.dashed));
    assert.ok(canvas.elements.some(e => e.kind === 'callout' && e.text.includes('确认后提交')));
    assert.equal(canvas.elements.filter(e => e.kind === 'box').length, 2);
  });
}

test('layout scenes preserve ordered messages, state loops and terminal markers', () => {
  const loop = { from: 'sender', to: 'sender', label: '重试' };
  const edges = [...layout.edges, loop];
  const sequence = artifact({ ...layout, type: 'sequence', edges });
  const [request, retry] = sequence.elements.filter(e => e.kind === 'arrow');
  assert.ok(request.from[1] < retry.from[1]);
  assert.equal(retry.route.length, 2);
  const state = artifact({ ...layout, type: 'state', edges: [...edges, { from: 'init', to: 'sender' }],
    nodes: [layout.nodes[0], { ...layout.nodes[1], kind: 'end' }, { id: 'init', label: '开始', kind: 'start' }] });
  assert.ok(state.elements.some(e => e.kind === 'arrow' && e.label === '重试' && e.route?.length === 2));
  assert.ok(state.elements.some(e => e.label === '● 开始'));
  assert.ok(state.elements.some(e => e.label === '◉ 服务端'));
});

test('layout ingestion enforces graph bounds and desktop content policy before and after conversion', () => {
  for (const patch of [
    { type: 'unsupported' }, { version: 2 }, { constraints: { direction: 'diagonal' } },
    { nodes: [layout.nodes[0], layout.nodes[0]] }, { edges: [{ from: 'sender', to: 'missing' }] },
    { nodes: Array.from({ length: 19 }, (_, i) => ({ ...layout.nodes[0], id: 'n' + i })) },
    { title: '<script>alert(1)</script>' }, { edges: [{ from: 'server', to: 'server' }] },
    { type: 'state', nodes: [{ ...layout.nodes[0], kind: 'end' }, layout.nodes[1]] },
  ]) assert.equal(artifact({ ...layout, ...patch }), null);
  assert.equal(parseBoardScene(layout, { requireSlot: true }), null);
});
