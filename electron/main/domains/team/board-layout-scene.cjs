'use strict';

// LayoutScene v1 is a semantic interchange format. Convert to the desktop's
// own canvas primitives, never execute plugin code or load external assets.
const { composeScene, diagram } = require('./board-composition.cjs');
const { schemaIssue } = require('./board-input.cjs');
const types = new Set(['architecture', 'dependency', 'flow', 'state', 'sequence', 'network', 'mindmap']);
const kinds = new Set(['client', 'service', 'data', 'async', 'security', 'external', 'plain']);
const tone = { primary: 'accent', critical: 'negative', muted: 'muted', normal: 'ink' };

function sequence(input) {
  const { nodes, links, title, takeaway } = input;
  if (nodes.length > 10 || links.length > 30) return null;
  const positions = new Map(nodes.map((node, i) => [node.id, (i + .5) / nodes.length]));
  const bottom = takeaway ? .84 : .96;
  const step = (bottom - .26) / Math.max(1, links.length);
  const elements = [{ id: 'heading', kind: 'text', text: title, x: .03, y: .01, w: .94, h: .08, size: 'lg' }];
  nodes.forEach(({ id, label, detail, group, tone }, i) => {
    const x = positions.get(id);
    const w = .84 / nodes.length;
    const groupName = input.groups?.find(g => g.id === group)?.label;
    elements.push(
      { id: 'node_' + i, kind: 'box', shape: 'rounded', label, x: x - w / 2, y: .1, w, h: .12,
        ...(groupName || detail ? { detail: [groupName, detail].filter(Boolean).join(' · ') } : {}), ...(tone && { tone }) },
      { id: 'lane_' + i, kind: 'path', dashed: true, tone: 'muted', points: [[x, .22], [x, bottom]] },
    );
  });
  links.forEach(({ from, to, label, dashed }, i) => {
    const x = positions.get(from), end = positions.get(to), y = .26 + (i + .3) * step;
    const bend = x + (x > .8 ? -1 : 1) * Math.min(.14, .4 / nodes.length);
    elements.push({ id: 'message_' + i, kind: 'arrow', dashed, ...(label && { label }),
      from: [x, y], to: [end, x === end ? y + step * .45 : y],
      ...(x === end && { route: [[bend, y], [bend, y + step * .45]] }) });
  });
  if (takeaway) elements.push({ id: 'note', kind: 'callout', style: 'highlight', text: takeaway, x: .03, y: .86, w: .94, h: .12 });
  return { version: 2, kind: 'canvas', alt: title, elements,
    canvasSize: [Math.max(960, nodes.length * 232), Math.max(640, links.length * 72 + 200)] };
}

function composeLayoutScene(scene) {
  const { nodes, edges, groups = [], cards = [], type, constraints } = scene;
  if (scene.version !== 1 || !types.has(type) || !['LR', 'TB'].includes(constraints?.direction)
    || !Array.isArray(nodes) || !nodes.length || nodes.length > 18 || !Array.isArray(edges) || edges.length > 32
    || !Array.isArray(groups) || groups.length > 6 || !Array.isArray(cards) || cards.length > 20) return null;
  const ids = new Map(nodes.map((n, i) => [n.id, i]));
  const regions = new Map(groups.map((g, i) => [g.id, 'g' + i]));
  if (ids.size !== nodes.length || regions.size !== groups.length || groups.some(g => typeof g.id !== 'string' || !g.id)) return null;
  const marker = n => type === 'state' && ['start', 'end'].includes(n.kind);
  for (const n of nodes) {
    if (typeof n.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,100}$/.test(n.id) ||
      (!kinds.has(n.kind) && !marker(n)) || (n.group !== undefined && !regions.has(n.group))
      || ![undefined, 'rect', 'round', 'ellipse', 'diamond'].includes(n.shape)
      || (n.emphasis !== undefined && !Object.hasOwn(tone, n.emphasis)) || typeof n.label !== 'string' || !n.label.trim()) return null;
  }
  const links = [], loops = [];
  for (const e of edges) {
    const a = ids.get(e.from), b = ids.get(e.to);
    if (a === undefined || b === undefined || nodes[a].kind === 'end' || nodes[b].kind === 'start'
      || ![undefined, 'sync', 'async', 'optional', 'data'].includes(e.kind)) return null;
    const link = { from: 'n' + a, to: 'n' + b, dashed: ['async', 'optional'].includes(e.kind),
      ...(e.label !== undefined && { label: e.label }) };
    if (a === b && type !== 'sequence') {
      if (type !== 'state' || loops.some(loop => loop.index === a)) return null;
      loops.push({ index: a, link });
    } else links.push(link);
  }
  if (cards.some(c => typeof c.title !== 'string' || !Array.isArray(c.items) || c.items.some(t => typeof t !== 'string'))) return null;
  const input = {
    kind: 'diagram', title: scene.title || nodes[0].label,
    direction: type === 'network' ? 'radial' : constraints.direction,
    ...(groups.length && { groups: groups.map(g => ({ id: regions.get(g.id), label: g.label })) }),
    ...(cards.length && { takeaway: cards.flatMap(c => [c.title, ...c.items]).join(' · ') }),
    nodes: nodes.map((n, i) => ({
      id: 'n' + i, label: marker(n) ? (n.kind === 'start' ? '● ' : '◉ ') + n.label : n.label,
      shape: n.shape === 'ellipse' || marker(n) ? 'pill' : n.shape === 'diamond' ? 'diamond'
        : n.shape === 'rect' ? 'rect' : n.kind === 'data' ? 'cylinder' : 'rounded',
      ...(n.group !== undefined && { group: regions.get(n.group) }), ...(n.detail !== undefined && { detail: n.detail }),
      ...(n.emphasis && { tone: tone[n.emphasis] }),
    })), links,
  };
  if (type === 'sequence') return schemaIssue(diagram, input) ? null : sequence(input);
  const canvas = composeScene(input);
  if (!canvas) return null;
  for (const { index, link } of loops) {
    const box = canvas.elements.find(e => e.id === 'node_' + index);
    const x = box.x + box.w / 2, y = box.y, dx = box.w / 4, top = Math.max(.04, y - .075);
    canvas.elements.push({ kind: 'arrow', id: 'loop_' + index, dashed: link.dashed,
      ...(link.label && { label: link.label }), from: [x - dx, y], to: [x + dx, y],
      route: [[x - dx, top], [x + dx, top]] });
  }
  return canvas;
}

module.exports = { composeLayoutScene };
