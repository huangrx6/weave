'use strict';

const { redactDrawingText } = require('./board-records.cjs');
const { normalizeEvidenceStatus, parsePassageTable } = require('./board-structured-parser.cjs');

const MAX_FLOW_NODES = 6;
const STAGE_ICONS = new Set(['document', 'picture', 'screen', 'parse', 'person', 'group', 'chat', 'mailbox',
  'server', 'cloud', 'lock', 'box', 'tool', 'pencil', 'palette', 'search', 'clock', 'download', 'export', 'flag']);
const SLIDING_WINDOW_BATCH_SIZE = 12;

// The artist chooses a composition and local pen drawings. Text comes
// with passage IDs, never executable markup or model-supplied artwork.
const DOODLES = new Set(['idea', 'read', 'write', 'cut', 'palette', 'export', 'geometry', 'vectors']);

function splitParagraphsWithoutFences(safe) {
  let fence = '';
  const keptLines = [];
  for (const line of safe.split('\n')) {
    const mark = line.trimStart().match(/^(\x60{3,}|~{3,})/)?.[1];
    if (!fence && mark) fence = mark;
    else if (fence && mark?.startsWith(fence)) fence = '';
    else if (!fence) keptLines.push(line);
  }
  return keptLines.join('\n').split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
}

// Keep all public passages with stable 1-based IDs (no head/tail truncation).
// Preserve paragraph boundaries so the local parser can reassemble split tables.
function publicPassages(text) {
  const safe = redactDrawingText(text, Infinity);
  if (!safe) return [];
  const paragraphs = splitParagraphsWithoutFences(safe);
  const parts = [];
  for (const paragraph of paragraphs) {
    for (let i = 0; i < paragraph.length; i += 640) {
      parts.push({ id: parts.length + 1, text: paragraph.slice(i, i + 640), ...(i ? { continuation: true } : {}) });
    }
  }
  return parts;
}

// Partition passages into sequential sliding-window batches (<= batchSize per batch)
// while preserving each passage's original 1-based ID.
function passageBatches(passages, batchSize = SLIDING_WINDOW_BATCH_SIZE) {
  if (!Array.isArray(passages) || !passages.length) return [];
  const size = Math.max(1, Math.min(24, Math.floor(batchSize) || SLIDING_WINDOW_BATCH_SIZE));
  const batches = [];
  for (let i = 0; i < passages.length; i += size) {
    batches.push(passages.slice(i, i + size));
  }
  return batches;
}

const clean = (str, limit) => typeof str === 'string' && str.length <= limit
  ? str.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim() : '';

const clip = (str, limit) => typeof str === 'string'
  ? Array.from(str.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()).slice(0, limit).join('')
  : '';

const VALID_STATUSES = new Set(['passed', 'pending', 'failed', 'running']);

// Only a drawing pass with public source paragraphs may attach topology.
// Enforces at most 6 nodes per flow diagram (s1..s6) and supports confirmed/pending edge styles.
function stageLine(scene, cmd, passages) {
  const source = passages.find(p => p.id === cmd.source);
  const label = clip(cmd.label, 10);
  if (!source || !label || typeof cmd.id !== 'string' || !/^s[1-6]$/.test(cmd.id)) return;
  const flow = scene.flow || { nodes: [], edges: [] };
  const existingIdx = flow.nodes.findIndex(n => n.id === cmd.id);
  if (existingIdx < 0 && flow.nodes.length >= MAX_FLOW_NODES) return;
  const via = cmd.via ?? [];
  if (!Array.isArray(via) || via.length > 4) return;
  const inbound = [];
  for (const link of via) {
    if (!link || (link.status !== undefined && !['confirmed', 'pending'].includes(link.status)) || !flow.nodes.some(n => n.id === link.from) || link.from === cmd.id ||
        inbound.some(e => e.from === link.from)) return;
    inbound.push({
      from: link.from,
      to: cmd.id,
      label: clip(link.label, 14),
      ...(link.status === 'pending' ? { status: 'pending' } : {}),
    });
  }
  const nodes = [...flow.nodes];
  const prev = existingIdx >= 0 ? nodes[existingIdx] : undefined;
  const role = clip(cmd.role, 14);
  nodes[existingIdx < 0 ? nodes.length : existingIdx] = {
    id: cmd.id,
    label,
    ...(STAGE_ICONS.has(cmd.icon) ? { icon: cmd.icon } : {}),
    group: clip(cmd.group, 14),
    role,
    source: source.id,
    quote: source.text,
    tone: !via.length ? 'accent' : via.length > 1 ? 'success' : 'neutral',
    ...(prev && prev.label !== label ? { before: prev.label, revised: true } : {}),
  };
  return { ...scene, flow: { nodes, edges: [...flow.edges.filter(e => e.to !== cmd.id), ...inbound] } };
}

function evidenceLine(scene, cmd, passages) {
  const source = passages.find(p => p.id === cmd.source);
  const scenario = clip(cmd.scenario || cmd.label, 24);
  if (!source || !scenario || typeof cmd.id !== 'string' || !/^[\w-]{1,24}$/.test(cmd.id)) return;
  let status = VALID_STATUSES.has(cmd.status) ? cmd.status : undefined;
  if (!status && typeof cmd.status === 'string') {
    status = normalizeEvidenceStatus(cmd.status)?.status;
  }
  const detail = clip(cmd.detail || cmd.text || '', 48);
  const existing = scene.evidenceRows || [];
  const prev = existing.find(r => r.id === cmd.id);
  if (!prev && existing.length >= 16) return;
  const row = {
    id: cmd.id,
    scenario,
    status,
    detail,
    source: source.id,
    quote: source.text,
    ...(prev && (prev.status !== status || prev.detail !== detail)
      ? { before: [prev.status, prev.detail].filter(Boolean).join(' · '), revised: true } : {}),
  };
  const nextRows = prev
    ? existing.map(r => r.id === cmd.id ? row : r)
    : [...existing, row];
  return { ...scene, evidenceRows: nextRows };
}

// Cues reference facts. They cannot supply new claims, SVG, coordinates or executable actions.
function cueLine(scene, cmd) {
  const { view, targets, focus, gesture } = cmd;
  const counts = { spotlight: [1, 1], compare: [2, 2], cluster: [2, 4], trail: [2, 4] };
  if (typeof view !== 'string' || !Object.hasOwn(counts, view) || !Array.isArray(targets)
    || targets.length < counts[view][0] || targets.length > counts[view][1]
    || new Set(targets).size !== targets.length || !targets.includes(focus)
    || !['circle', 'underline', 'pulse', 'point'].includes(gesture)) return;
  const items = view === 'trail' ? scene.flow?.nodes : scene.points;
  if (!targets.every((id, i) => typeof id === 'string' && items?.some(item => item.id === id)
    && (view !== 'trail' || !i || scene.flow.edges.some(e => e.from === targets[i - 1] && e.to === id && e.status !== 'pending')))) return;
  const node = items.find(item => item.id === focus);
  const at = clean(cmd.at, 24);
  if (cmd.at !== undefined && (!at || ![node.heading, node.text, node.label].some(s => s?.includes(at)))) return;
  const cues = scene.cues || [];
  if (cues.length >= 8 || cues.some(c => c.targets.join() === targets.join())) return;
  return { ...scene, cues: [...cues, { view, targets, focus, gesture, ...(at && { at }) }] };
}

function retractLine(scene, cmd) {
  if (typeof cmd.id !== 'string' || !/^[\w-]{1,24}$/.test(cmd.id)) return;
  const id = cmd.id;
  const point = scene.points?.find(p => p.id === id);
  const stage = scene.flow?.nodes?.find(n => n.id === id);
  const evRow = scene.evidenceRows?.find(r => r.id === id);
  if (!point && !stage && !evRow) return;
  const label = point ? [point.heading, point.text].filter(Boolean).join(' · ')
    : stage ? stage.label
    : evRow.scenario;
  const next = {
    ...scene,
    crossed: [...(scene.crossed || []), label].slice(-6),
  };
  if (scene.cues) next.cues = scene.cues.filter(cue => !cue.targets.includes(id));
  if (point) next.points = scene.points.filter(p => p.id !== id);
  if (stage) {
    next.flow = {
      nodes: scene.flow.nodes.filter(n => n.id !== id),
      edges: scene.flow.edges.filter(e => e.from !== id && e.to !== id),
    };
    if (!next.flow.nodes.length) delete next.flow;
  }
  if (evRow) {
    next.evidenceRows = scene.evidenceRows.filter(r => r.id !== id);
    if (!next.evidenceRows.length) delete next.evidenceRows;
  }
  return next;
}

function composeLine(scene, line, passages, final, recovery, tablePassages = passages) {
  if (!line || line.length > 1024) return;
  let cmd;
  try { cmd = JSON.parse(line); } catch { return; }
  if (!cmd || typeof cmd !== 'object') return;
  if (recovery) {
    if (!scene.conclusion && cmd?.op !== 'conclude') return;
    if (scene.conclusion && (recovery.conclusionOnly || cmd?.op !== 'point' || !['p1', 'p2'].includes(cmd.id))) return;
  }
  if (cmd.op === 'retract') return retractLine(scene, cmd);
  if (cmd.op === 'cue') return final ? cueLine(scene, cmd) : undefined;
  if (cmd.op === 'stage') return stageLine(scene, cmd, passages);
  if (cmd.op === 'table' && passages.some(p => p.id === cmd.source)) {
    const table = parsePassageTable(tablePassages, cmd.source);
    if (!table) return;
    const next = { ...scene, evidenceTable: table };
    delete next.evidenceRows;
    return next;
  }
  if (cmd.op === 'evidence' && !scene.evidenceTable) return evidenceLine(scene, cmd, passages);
  if (cmd.op === 'layout' && ['compare', 'steps', 'outline', 'report'].includes(cmd.style)) {
    return {
      ...scene, layout: cmd.style, title: clean(cmd.title, 46) || scene.title,
      ...(DOODLES.has(cmd.doodle) ? { doodle: cmd.doodle } : {}),
    };
  }
  if (!['point', 'upsert', 'conclude'].includes(cmd.op)) return;
  const text = clean(cmd.text, 190);
  const source = passages.find(p => p.id === cmd.source);
  if (!text || !source) return;
  if (cmd.op === 'conclude') {
    if (!final) return undefined;
    const prevConc = scene.conclusion;
    return {
      ...scene,
      conclusion: {
        text,
        source: source.id,
        quote: source.text,
        ...(prevConc && prevConc.text !== text ? { before: prevConc.text, revised: true } : {}),
      },
    };
  }
  const heading = clean(cmd.heading, 32);
  const pointId = /^p[1-9]\d*$/;
  if (!heading || typeof cmd.id !== 'string' || !pointId.test(cmd.id)) return;
  const prev = (scene.points || []).find(p => p.id === cmd.id);
  const status = VALID_STATUSES.has(cmd.status) ? cmd.status
    : typeof cmd.status === 'string' ? normalizeEvidenceStatus(cmd.status)?.status : undefined;
  const point = {
    id: cmd.id,
    heading,
    text,
    source: source.id,
    quote: source.text,
    ...(status ? { status } : {}),
    ...(DOODLES.has(cmd.doodle) ? { doodle: cmd.doodle } : {}),
  };
  if (scene.layout === 'report' && ['finding', 'change', 'check', 'next'].includes(cmd.kind)) point.kind = cmd.kind;
  if (prev) {
    if (prev.text !== text) {
      point.before = prev.text;
      point.revised = true;
    } else if (prev.before) {
      point.before = prev.before;
      if (prev.revised) point.revised = true;
    }
    if (prev.heading !== heading) {
      point.oldHeading = prev.heading;
      point.revised = true;
    }
  }
  const points = [...(scene.points || []).filter(p => p.id !== point.id), point];
  points.sort((a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id));
  return { ...scene, points };
}

module.exports = {
  MAX_FLOW_NODES,
  SLIDING_WINDOW_BATCH_SIZE,
  composeLine,
  publicPassages,
  passageBatches,
};
