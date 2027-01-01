import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bounds, foldableHistory, cardRect, fitView, inView, layoutBoard, overviewTitles, placeCard, worldPoint, zoomAt,
} from '../../web/src/features/board/layout/board-layout.ts';
function source(sourceId, extra = {}) {
  return {roomId: 'room', sourceId, versionId: 'v1', kind: 'answer', status: 'complete', title: sourceId, excerpt: '', ...extra};
}
function card(id, x, y, materials = [], extra = {}) {
  return {id, x, y, kind: 'source', title: id, source: source(id), text: '', model: '', attachments: [], materials, ...extra};
}
function board(cards, groups = []) {
  return {cards, groups, links: [], view: {x: 20, y: -40, zoom: 1, direction: 'down', selected: []}};
}
const disjoint = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x ||
  a.y + a.height <= b.y || b.y + b.height <= a.y;

test('every branch follows explicit turn and dispatch evidence; independent direct conversations stay separate', () => {
  const doc = board([
    card('lead', 0, 0, [], {source: source('lead', {status: 'running'})}),
    card('product', -224, 452), card('design', 224, 452), card('next', 224, 904),
    card('direct', 750, 0), card('follow', 750, 452),
  ]);
  doc.history = [
    {from: 'lead', to: 'product', evidence: 'task'},
    {from: 'lead', to: 'design', evidence: 'task'},
    {from: 'design', to: 'next', evidence: 'parent'},
    {from: 'direct', to: 'follow', evidence: 'parent'},
    {from: 'lead', to: 'product', evidence: 'reference'},
    {from: 'design', to: 'lead', evidence: 'summary'},
    {from: 'missing', to: 'design', evidence: 'handoff'},
  ];
  const saved = structuredClone(doc);
  const graph = layoutBoard(doc);
  assert.deepEqual(doc, saved);
  assert.equal(graph.positions.size, 6);
  assert.deepEqual(graph.edges.map(e => [e.from, e.to, e.kind]), [
    ['lead', 'product', 'history'], ['lead', 'design', 'history'],
    ['design', 'next', 'history'], ['direct', 'follow', 'history'],
  ]);
  doc.cards[0].source.status = 'complete';
  assert.deepEqual(layoutBoard(doc).edges, graph.edges);
  doc.cards[2].invalidated = true;
  assert.deepEqual(layoutBoard(doc).edges.map(e => e.to), ['product', 'follow']);
});

test('moving or resizing a visible card updates wires without moving the rest', () => {
  const doc = board([card('a', 0, 0), card('b', 0, 452, [source('a')])]);
  const full = layoutBoard(doc);
  const short = layoutBoard(doc, undefined, new Map([['a', 132]]));
  assert.equal(short.positions.get('a').height, 132);
  assert.notEqual(short.edges[0].path, full.edges[0].path);
  assert.deepEqual(short.positions.get('b'), full.positions.get('b'));
  doc.cards[0].x = 520;
  assert.notEqual(layoutBoard(doc).edges[0].path, full.edges[0].path);
  assert.deepEqual(layoutBoard(doc).positions.get('b'), full.positions.get('b'));
});

test('distant citations take a side lane around intervening turns', () => {
  const doc = board([card('a', 0, 0), card('b', 0, 452, [source('a')]),
    card('c', 0, 904, [source('a'), source('b')]), card('d', 896, 0, [source('a')]), card('middle', 448, 0)]);
  const { edges } = layoutBoard(doc);
  const distant = edges.filter(edge => edge.distant);
  assert.deepEqual(distant.map(edge => [edge.from, edge.to]), [['a','c'], ['a','d']]);
  assert.match(distant[0].path, / V/);
  assert.match(distant[1].path, / H/);
  assert.equal(edges.length, 4);
});

test('diagonal follow-ups use the row gap, clear of adjacent answers on both rows', () => {
  const doc = board([card('product', 781, 108), card('design', 1229, 102),
    card('answer', 1005, 560), card('follow', 557, 560, [source('design')])]);
  const sizes = new Map([['product', 247], ['design', 247], ['answer', 225], ['follow', 310]]);
  const {edges} = layoutBoard(doc, undefined, sizes);
  assert.equal(edges[0].path, 'M1411 349 C1411 454.5 739 454.5 739 560');
  doc.cards.push(card('obstruction', 960, 383));
  sizes.set('obstruction', 128);
  const rerouted = layoutBoard(doc, undefined, sizes).edges[0];
  assert.notEqual(rerouted.path, edges[0].path);
  assert.match(rerouted.path, / Q/);
});

test('draft lines resolve exact excerpts before the full version, never a nearby card, room or version', () => {
  const excerpt = start => source('a', {ranges: [{blockId: 'reply', start, end: start + 3}]});
  const materials = [excerpt(1), excerpt(6), excerpt(9), source('b'), source('a', {versionId: 'v2'}),
    source('a', {roomId: 'elsewhere'}), source('missing')];
  const draft = card('draft', 100, 500, materials, {kind: 'draft', source: undefined});
  const doc = board([card('a', 0, 0), card('b', 500, 0), card('snippet', -500, 0, [], {source: excerpt(1)}), draft]);
  const {edges} = layoutBoard(doc);
  assert.deepEqual(edges.map(e => [e.from, e.to, e.kind]),
    [['snippet', 'draft', 'draft'], ['a', 'draft', 'draft'], ['b', 'draft', 'draft']]);
  doc.cards[1].hidden = true;
  assert.deepEqual(layoutBoard(doc).edges.map(e => e.from), ['snippet','a']);
  draft.kind = 'source';
  draft.source = source('sent');
  doc.history = [{from: 'a', to: draft.id, evidence: 'parent'}];
  assert.deepEqual(layoutBoard(doc).edges.map(e => [e.from, e.kind]), [['a','history'], ['snippet','input']]);
  assert.equal(draft.materials.length, 7);
});

test('retained versions stay connected until an exact placement is shown next to the current one', () => {
  const old = source('a');
  const current = source('a', {versionId: 'v2'});
  const doc = board([
    card('a', 0, 0, [], {source: current, versions: [old, current]}), card('b', 0, 500, [old]),
  ]);
  assert.equal(layoutBoard(doc).edges[0].from, 'a');
  doc.cards.push(card('parallel', 500, 0, [], {source: old}));
  assert.equal(layoutBoard(doc).edges[0].from, 'parallel');
  assert.deepEqual(doc.cards[1].materials, [old]);
});

test('two folded upstream groups leave all five single cards, including the shared downstream, in place', () => {
  const cards = Array.from({length: 14}, (_, i) => card(String(i), i % 5 * 500, Math.floor(i / 5) * 600));
  cards[1].materials = [cards[0].source];
  cards[10].materials = [cards[0].source, cards[1].source, cards[6].source];
  const groups = [
    {id: 'retry', title: '重试条件', cardIds: cards.slice(0, 5).map(c => c.id), collapsed: true},
    {id: 'receipt', title: '消息回执', cardIds: cards.slice(5, 9).map(c => c.id), collapsed: true},
  ];
  const doc = board(cards, groups);
  doc.history = [{from:'1', to:'10', evidence:'handoff'}];
  const saved = JSON.stringify(doc);
  const folded = layoutBoard(doc);
  assert.equal(JSON.stringify(doc), saved);
  assert.equal(folded.positions.size, 7);
  assert.equal(folded.owner.get('1'), 'retry');
  assert.deepEqual(folded.edges.map(e => [e.kind, e.from, e.to]), [
    ['history', 'retry', '10'], ['input', 'receipt', '10'],
  ]);
  assert.equal(new Set(folded.edges.map(e => e.path)).size, 2);
  for (const group of groups) {
    group.collapsed = false;
    const expanded = layoutBoard(doc);
    assert.equal(expanded.frames.size, 1);
    assert.equal(expanded.positions.size, 6 + group.cardIds.length);
    for (const c of cards.slice(9)) assert.deepEqual(expanded.positions.get(c.id), folded.positions.get(c.id));
    group.collapsed = true;
  }
  assert.deepEqual(layoutBoard(JSON.parse(saved)), folded);
  cards[10].hidden = true;
  assert.deepEqual(layoutBoard(doc).edges, []);
});

test('new cards prefer the previous free spot, reserve folded space and otherwise follow all parents', () => {
  const fallback = {x: -48, y: -12};
  const previous = {x: -3000, y: -120};
  for (const direction of ['right', 'down']) {
    const vertical = direction === 'down';
    const doc = board([card('a', 0, 0), card('b', vertical ? 1200 : 0, vertical ? 0 : 1200)]);
    doc.view.direction = direction;
    const saved = structuredClone(doc);
    const p = placeCard(doc, ['a', 'b'], fallback);
    assert.equal(vertical ? p.x : p.y, 600);
    assert.ok(vertical ? p.y > cardRect(p).height : p.x > cardRect(p).width);
    assert.deepEqual(placeCard(doc, ['a'], fallback, previous), previous);
    assert.deepEqual(doc, saved);
    doc.groups = [{id: 'group', title: '两项', cardIds: ['a', 'b'], collapsed: true}];
    const gap = {x: vertical ? 600 : 0, y: vertical ? 0 : 600};
    const free = placeCard(doc, [], fallback, gap);
    assert.ok(disjoint(cardRect(free), bounds(doc.cards.map(cardRect))));
    doc.cards.push(card('removed', previous.x, previous.y, [], {hidden: true}));
    assert.deepEqual(placeCard(doc, [], previous), previous);
  }
});

test('folding only follows the direct path, never hides pending work, and stops at a fork', () => {
  const cards = Array.from({length: 7}, (_, i) => card(String(i), 0, i * 452));
  const doc = board(cards);
  doc.history = cards.slice(1).map((c, i) => ({ from: cards[i].id, to: c.id, evidence: 'parent' }));
  doc.history.push({from:'1', to:'5', evidence:'reference'});
  assert.deepEqual(foldableHistory(doc, '6'), ['5','4','3','2','1','0']);
  doc.history.push({from:'2', to:'sibling', evidence:'task'});
  assert.deepEqual(foldableHistory(doc, '6'), ['5','4','3']);
  cards[3].source.status = 'running';
  assert.deepEqual(foldableHistory(doc, '6'), ['5','4']);
  doc.groups = [{id: 'group', title: '组', cardIds: ['5','4'], collapsed: true}];
  assert.deepEqual(foldableHistory(doc, '6'), []);
  assert.deepEqual(layoutBoard(doc).edges.filter(e => e.to === '6').map(e => e.from), ['group']);
  doc.groups = [];
  doc.history = [{from:'6',to:'4',evidence:'parent'}, ...doc.history.slice(4, 6)];
  assert.deepEqual(foldableHistory(doc, '6'), []);
});

test('panning and zooming preserve the pointer anchor and cull bodies across a 200-card board', () => {
  const cards = Array.from({length: 200}, (_, i) => card(String(i), (i % 20 - 10) * 500, Math.floor(i / 20) * 500));
  const doc = board(cards);
  const rects = [...layoutBoard(doc).positions.values()];
  const size = {width: 1200, height: 800};
  const anchor = {x: 420, y: 220};
  const zoomed = zoomAt(doc.view, 2, anchor);
  assert.deepEqual(worldPoint(zoomed, anchor), worldPoint(doc.view, anchor));
  assert.deepEqual(zoomAt(zoomed, 1, anchor), doc.view);
  const visible = rects.filter(r => inView(r, doc.view, size));
  assert.ok(visible.length > 0 && visible.length < 15);
  const fit = fitView(rects, size);
  assert.ok(rects.every(r => inView(r, fit, size, 0)));
  const focus = fitView([rects[199]], size);
  assert.equal(focus.zoom, 1);
  assert.ok(inView(rects[199], focus, size, 0));
  assert.ok(!inView(rects[0], focus, size));
});

test('overview merges only overlapping labels and preserves active editor geometry and material endpoints', () => {
  const doc = board([card('x', 0, 0), card('y', 455, 0), card('z', 0, 500, [source('x'),source('y')])]);
  doc.view.zoom = .2;
  const {positions, edges} = layoutBoard(doc);
  assert.deepEqual([...overviewTitles(positions, new Set(['y']))], [['y', ['y','x']], ['z',['z']]]);
  assert.equal(edges.length, 2);
  assert.equal(positions.get('x').height, 160);
  assert.equal(layoutBoard(doc, 'x').positions.get('x').height, 380);
  const picking = layoutBoard(doc, undefined, undefined, true);
  const labels = overviewTitles(picking.positions, new Set(['y']), true);
  assert.deepEqual([...labels.values()], [['x'], ['y'], ['z']]);
  assert.equal(disjoint(picking.positions.get('x'), picking.positions.get('y')), true);
  assert.equal(picking.edges.length, 2);
  doc.view.zoom = 1;
  assert.equal(layoutBoard(doc).positions.get('y').x, 455);
});
