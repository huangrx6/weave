'use strict';

// Deterministic parser for conclusion-first structured primary answers.
// Extracts grounded conclusion, status-tagged claims, directed dependency chains
// (at most 6 nodes), and normalized evidence tables with explicit status legends.
// Every extracted item cites a concrete 1-based passage ID from `passages`.

const STATUS_MAP = [
  { re: /^(?:✅|✔|✓|\[?通过\]?|\[?已通过\]?|\[?PASS(?:ED)?\]?|\[?OK\]?|\[?已验证\]?)$/i, status: 'passed', label: '通过' },
  { re: /^(?:🔧|\[?已修复\]?|\[?已改动\]?|\[?已修改\]?|\[?FIXED\]?|\[?CHANGED\]?)$/i, status: 'passed', label: '已修复', kind: 'change' },
  { re: /^(?:❌|✗|✘|✖|\[?失败\]?|\[?未通过\]?|\[?不通过\]?|\[?FAIL(?:ED)?\]?|\[?ERROR\]?)$/i, status: 'failed', label: '失败', kind: 'finding' },
  { re: /^(?:⏳|⚠|⚠️|❓|\?|\[?未验\]?|\[?未验证\]?|\[?待验证\]?|\[?待确认\]?|\[?待办\]?|\[?待独立验证\]?|\[?PENDING\]?|\[?TODO\]?|\[?UNVERIFIED\]?)$/i, status: 'pending', label: '未验', kind: 'next' },
  { re: /^(?:🔄|▶|\[?进行中\]?|\[?核验中\]?|\[?执行中\]?|\[?RUNNING\]?|\[?IN[_ ]PROGRESS\]?)$/i, status: 'running', label: '进行中' },
];

const CLAIM_LINE_RE = /^(?:[-*+•]\s+|\d+[.)]\s+)?(?:\*\*)?\[(通过|已通过|已修复|已改动|已验证|未验|未验证|待验证|待确认|待办|待独立验证|失败|未通过|进行中|问题|PASS|FAIL|PENDING|TODO)\](?:\*\*)?\s*(.+)$/i;

const clean = (value, limit) => typeof value === 'string'
  ? Array.from(value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, limit).join('')
  : '';

function normalizeEvidenceStatus(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  for (const entry of STATUS_MAP) {
    if (entry.re.test(trimmed)) return { status: entry.status, label: entry.label, kind: entry.kind };
  }
  // Check leading emoji/marker followed by brief note
  if (/^(?:✅|✔|✓)\s*/.test(trimmed)) {
    const rest = trimmed.replace(/^(?:✅|✔|✓)\s*/, '').trim();
    return { status: 'passed', label: rest ? `通过 · ${rest}` : '通过' };
  }
  if (/^(?:❌|✗|✘|✖)\s*/.test(trimmed)) {
    const rest = trimmed.replace(/^(?:❌|✗|✘|✖)\s*/, '').trim();
    return { status: 'failed', label: rest ? `失败 · ${rest}` : '失败' };
  }
  if (/^(?:⏳|⚠️?|❓)\s*/.test(trimmed)) {
    const rest = trimmed.replace(/^(?:⏳|⚠️?|❓)\s*/, '').trim();
    return { status: 'pending', label: rest ? `未验 · ${rest}` : '未验' };
  }
  return null;
}

function classifyTag(rawTag) {
  const tag = String(rawTag || '').trim();
  if (/^(?:已修复|已改动)$/i.test(tag)) return { kind: 'change', status: 'passed' };
  if (/^(?:通过|已通过|已验证|PASS)$/i.test(tag)) return { kind: 'check', status: 'passed' };
  if (/^(?:未验|未验证|待验证|待确认|待办|待独立验证|PENDING|TODO)$/i.test(tag)) return { kind: 'next', status: 'pending' };
  if (/^(?:失败|未通过|问题|FAIL)$/i.test(tag)) return { kind: 'finding', status: 'failed' };
  if (/^(?:进行中)$/i.test(tag)) return { kind: 'check', status: 'running' };
  return { kind: undefined, status: 'pending' };
}

// publicPassages may split a paragraph in the middle of a row. Rejoin only
// consecutive continuations and keep each line's actual start/end passage IDs.
function* passageBlocks(passages) {
  let block = [];
  for (const passage of passages) {
    if (block.length && (!passage.continuation || passage.id !== block.at(-1).id + 1)) {
      yield block;
      block = [];
    }
    block.push(passage);
  }
  if (block.length) yield block;
}

function blockLines(block) {
  let offset = 0;
  let index = 0;
  let boundary = block[0].text.length;
  function sourceAt(position) {
    while (position >= boundary && index + 1 < block.length) boundary += block[++index].text.length;
    return block[index].id;
  }
  return block.map(p => p.text).join('').split('\n').map(raw => {
    const source = sourceAt(offset);
    offset += raw.length;
    const last = sourceAt(offset - 1);
    offset++; // newline
    return { line: raw.trim(), source, last };
  });
}

function splitRow(line) {
  return line.replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/)
    .map(cell => cell.replace(/\\\|/g, '|').trim());
}

function parseMarkdownTable(lines, start) {
  const header = lines[start];
  const separator = lines[start + 1]?.line;
  if (!header.line.includes('|') || !separator || !/^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(separator)) return null;
  const columns = splitRow(header.line).map(c => clean(c, c.length));
  if (columns.length !== splitRow(separator).length) return null;
  const rows = [];
  for (let i = start + 2; i < lines.length && lines[i].line.includes('|'); i++) {
    const rawCells = splitRow(lines[i].line);
    if (rawCells.length !== columns.length) return null;
    let rowStatus;
    const cells = rawCells.map((cell, index) => {
      const normalized = /状态|结果|结论|status|result|outcome/i.test(columns[index]) && normalizeEvidenceStatus(cell);
      if (normalized) {
        if (!rowStatus || normalized.status === 'failed') rowStatus = normalized.status;
        return normalized.label;
      }
      return clean(cell, cell.length);
    });
    rows.push({ source: lines[i].source, id: `ev${rows.length + 1}`, cells, ...(rowStatus ? { status: rowStatus } : {}) });
  }
  if (!rows.length) return null;
  return { columns, rows, source: header.source };
}

// An artist selects a source, never columns, values, or an inferred outcome.
function parsePassageTable(passages, source) {
  for (const block of passageBlocks(passages)) {
    if (!block.some(p => p.id === source)) continue;
    const lines = blockLines(block);
    for (let i = 0; i < lines.length && lines[i].source <= source; i++) {
      const table = parseMarkdownTable(lines, i);
      if (table && source <= lines[i + 1 + table.rows.length].last) return table;
    }
    break;
  }
  return null;
}

function parseDependencyChain(passage) {
  const lines = passage.text.split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (!/(?:→|->|⟶)/.test(line)) continue;
    if (/^[|>]/.test(line) || /```/.test(line)) continue;
    // Strip optional prefix like "依赖：" or "流程："
    const body = line.replace(/^(?:[-*+•]\s+)?(?:\*\*)?(?:依赖|流程|链路|步骤|顺序)(?:\*\*)?\s*[：:]\s*/, '').trim();
    const pending = /\?\s*$|待确认|假设|可能/.test(body);
    const cleanedBody = body.replace(/[（(][^）)]*(?:待确认|假设)[^）)]*[）)]/g, '').replace(/[。；;！!？?]+$/, '');
    const parts = cleanedBody.split(/\s*(?:→|->|⟶)\s*/).map(s => clean(s.replace(/\*\*/g, ''), 10)).filter(Boolean);
    if (parts.length < 2 || parts.length > 6) continue;
    if (new Set(parts).size !== parts.length) continue;
    const nodes = parts.map((label, i) => ({
      id: `s${i + 1}`,
      label,
      group: '',
      role: '',
      quote: passage.text,
      source: passage.id,
      tone: i === 0 ? 'accent' : i === parts.length - 1 ? 'success' : 'neutral',
    }));
    const edges = [];
    for (let i = 0; i < parts.length - 1; i++) {
      edges.push({
        from: `s${i + 1}`,
        to: `s${i + 2}`,
        label: '',
        status: pending ? 'pending' : 'confirmed',
      });
    }
    return { nodes, edges };
  }
  return null;
}

/**
 * Parse a conclusion-first structured answer into grounded board elements.
 * Returns null if the text does not clearly follow the structured format
 * (so callers cleanly fall back to the drawing model).
 */
function parseStructuredAnswer(text, passages) {
  if (!text || !Array.isArray(passages) || !passages.length) return null;
  const points = [];
  let flow = null;
  let evidenceTable = null;
  let conclusion = null;
  // Parse only explicit structures. An unrecognized line keeps its source
  // segment out of the fast path, even when another line in it was parsed.
  const missed = new Set();
  for (const block of passageBlocks(passages)) {
    const lines = blockLines(block);
    for (let i = 0; i < lines.length; i++) {
      const { line, source, last } = lines[i];
      if (!line) continue;
      const table = !evidenceTable && parseMarkdownTable(lines, i);
      if (table) {
        evidenceTable = table;
        i += table.rows.length + 1;
        continue;
      }
      const quote = line;
      const claim = line.match(CLAIM_LINE_RE);
      if (claim) {
        const raw = claim[2].replace(/\*\*/g, '').trim();
        const split = raw.search(/[：:]/);
        const titled = split > 0 && split < raw.length - 1;
        const heading = titled ? raw.slice(0, split).trim() : raw;
        const text = titled ? raw.slice(split + 1).trim() : raw;
        if (heading && text) {
          points.push({ id: `p${points.length + 1}`, ...classifyTag(claim[1]), heading, text, source, quote });
          continue;
        }
      }
      if (!flow && /→|->|⟶/.test(line)) {
        flow = parseDependencyChain({ text: line, id: source });
        if (flow) continue;
      }
      const explicit = line.match(/^(?:\*\*)?(?:结论|总结|核心结论|最终结论)(?:\*\*)?\s*[：:]\s*(.+)$/);
      if (!conclusion && (explicit || (source === 1 && line === lines[0].line && !/^[#>|*-]|\||→|->|⟶/.test(line) && line.length <= 190 && !claim))) {
        conclusion = { text: (explicit?.[1] || line).replace(/\*\*/g, '').trim(), quote, source };
        continue;
      }
      for (let id = source; id <= last; id++) missed.add(id);
    }
  }

  // Require clear structured signal (at least 2 tagged claims, or tagged claims + table/flow)
  const structuredSignal = points.length >= 2 || (points.length >= 1 && (evidenceTable || flow));
  if (!structuredSignal || !conclusion) return null;

  return {
    layout: 'report',
    conclusion,
    points,
    ...(flow ? { flow } : {}),
    ...(evidenceTable ? { evidenceTable } : {}),
    coverage: { covered: passages.length - missed.size, total: passages.length },
    parsedDeterministically: true,
  };
}

module.exports = {
  normalizeEvidenceStatus,
  parsePassageTable,
  parseStructuredAnswer,
};
