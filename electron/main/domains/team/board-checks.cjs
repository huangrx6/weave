'use strict';

// The artist selects a question, never its result. Keep the input vocabulary
// small enough that the desktop can check every accepted operation locally.
const LIMIT = 5;
const integer = text => /^(?:0|[1-9]\d{0,6})$/.test(text);
const cellsOf = text => text.split(',').map(s => s.trim());
const cosineTopic = /余弦|cosine|\bcos\b/i;
const processTopic = /同序|片序必须一致|顺序必须一致|顺序相同|片序一致|same order/i;

// A single unambiguous ordered list followed by complete named tuples is
// already a table. No generated labels, quantities or inferred units.
function sourceTable(question) {
  const source = question.normalize('NFKC');
  const groups = [...source.matchAll(/(?:按|依次为|分别为|列名为)([\p{L}]{1,14}(?:、[\p{L}]{1,14}?){1,3})(?=的顺序|依次|[。:；;，,\n])/gu)];
  if (groups.length !== 1) return;
  const columns = ['对象', ...groups[0][1].split('、')];
  const rows = [...source.matchAll(/(?:^|[\s、,;:])([\p{L}\d_-]{1,16})\s*[(\[]\s*(\d+(?:\s*,\s*\d+){1,3})\s*[)\]]/gu)]
    .map(([, name, data], i) => ({ id: 'input' + i, cells: [name, ...cellsOf(data)] }));
  if (rows.length < 2 || rows.length > 4 || rows.some(r => r.cells.length !== columns.length)) return;
  if (readTable({ columns, rows }, question, '')) return { columns, rows };
}

function readTable(scene, question, steering, revise = false) {
  const rows = scene.rows || [];
  if (rows.length < 2 || !scene.columns || rows.some(r => !r.cells.slice(1).every(integer))) return;
  const names = rows.map(r => r.cells[0]);
  if (new Set(names).size !== names.length) return;
  // Match a complete labelled tuple including its column order. Repeated
  // values elsewhere, partial tuples and superseded rows are not evidence.
  const sources = [question, ...steering.split('\n').filter(Boolean)].map(s => s.normalize('NFKC'));
  if (revise && sources.length < 2) return;
  const expectedSource = sources.length - (revise ? 2 : 1);
  const original = sources[0];
  const tuple = /([\p{L}\d_-]{1,18}?)\s*(?:是|为|:|=)?\s*[(\[]\s*([0-9,\s]+)\s*[)\]]/gu;
  const covered = match => names.some(n => match[1] === n || (match[1].endsWith(n) && !/[a-zA-Z0-9_-]$/.test(match[1].slice(0, -n.length))));
  if ([...original.matchAll(tuple)].filter(m => m[2].includes(',')).some(m => !covered(m))) return;
  // A new constraint could invalidate the serial model. Only explicit,
  // complete replacement tuples may reactivate the old check family.
  if (sources.slice(1).some(s => {
    const updated = [...s.matchAll(tuple)];
    return !updated.length || !updated.every(covered) || !/其他条件不变|其余不变|其余条件不变/.test(s);
  })) return;
  const values = [];
  for (const [i, name] of names.entries()) {
    if (!/^[\p{L}\d_-]{1,18}$/u.test(name)) return;
    const pattern = new RegExp('(?:^|[^a-zA-Z0-9_-])' + name + '\\s*(?:是|为|:|=)?\\s*[(\\[]\\s*([0-9,\\s]+)\\s*[)\\]]', 'gu');
    let matched;
    for (const [j, source] of sources.entries()) {
      const tuples = [...source.matchAll(pattern)];
      if (tuples.length > 1 || (!j && !tuples.length)) return;
      if (tuples.length) matched = cellsOf(tuples[0][1]);
      if (matched.length !== scene.columns.length - 1 || !matched.every(integer)) return;
      if (j === expectedSource && matched.join(',') !== rows[i].cells.slice(1).join(',')) return;
    }
    values.push(matched.map(Number));
  }
  const columns = scene.columns.slice(1).map(s => s.replace(/[（(].*$/, '').trim());
  if (new Set(columns).size !== columns.length) return;
  let cursor = 0;
  for (const column of columns) {
    const index = original.indexOf(column, cursor);
    if (!column || index < 0) return;
    cursor = index + column.length;
  }
  const serial = processTopic.test(original) && /每道工序仅一台|每道工序一台|每道工序只有一台|每个工序一台|每台.*一次只能|单机/.test(original);
  const units = [...new Set(original.match(/分钟|小时|毫秒|秒/g))];
  return { names, columns, values, serial, unit: serial && units.length === 1 ? units[0] : '' };
}

// A complete user correction can update the table and the artist's existing
// experiments together, even when the next model request takes many seconds.
function reviseTable(scene, question, steering) {
  if (!steering) return;
  const table = readTable(scene, question, steering, true);
  if (!table) return;
  let changed = false;
  const rows = scene.rows.map((r, i) => {
    const cells = [r.cells[0], ...table.values[i].map(String)];
    if (cells.every((c, j) => c === r.cells[j])) return r;
    changed = true;
    return { ...r, cells, before: cells.map((c, j) => c !== r.cells[j] ? r.cells[j] : r.before?.[j] || '') };
  });
  if (!changed) return;
  const checks = [];
  for (const prior of scene.checks || []) {
    const next = calculate({ table, edges: [] }, { ...prior, op: 'check' });
    if (!next) continue;
    if (prior.result !== next.result) next.before = prior.result;
    checks.push(next);
  }
  return { ...scene, rows, checks };
}

// Only compare direct measurements with identical units. Preserve the exact
// excerpts so the reader can audit both the choice of inputs and arithmetic.
function measurements(source) {
  const result = [];
  for (const match of source.matchAll(/(?:^|[^\d.+\-−])(\d{1,7})[ \t]*(分钟|小时|毫秒|秒|天|千米|米|公斤|元|件|人|次|台|GB|MB|kg|km|ms|%)(?![a-zA-Z/])/gu)) {
    if (/^[,，]/.test(match[0]) && /\d/.test(source[match.index - 1])) continue;
    const end = match.index + match[0].length;
    const excerpt = source.slice(Math.max(0, end - 22), end).split(/[。？；，,\n]/).at(-1).trim();
    result.push({ value: Number(match[1]), unit: match[2], excerpt });
    if (result.length === 16) break;
  }
  return result.filter((a, i) => result.some((b, j) => i !== j && a.unit === b.unit && a.value !== b.value));
}

function checkInputs(scene, question, steering) {
  const table = readTable(scene, question, steering);
  const source = steering || question;
  const paths = [...source.matchAll(/[\p{L}\d_-]{1,16}(?:\s*(?:→|->)\s*[\p{L}\d_-]{1,16})+/gu)]
    .map(m => m[0].split(/\s*(?:→|->)\s*/)).slice(0, 8);
  const edges = paths.flatMap(p => p.slice(1).map((end, i) => [p[i], end])).slice(0, 16);
  const cosine = cosineTopic.test(question + '\n' + steering);
  const amounts = table ? [] : measurements(source);
  if (!table && !cosine && edges.length < 2 && !amounts.length) return;
  const dimensions = cosine && /高维|维度|维数|随机方向|high.dimension/i.test(question + '\n' + steering);
  return { table, cosine, dimensions, edges, amounts };
}

function checkColumn(table, kind, column) {
  if (!Number.isInteger(column) || column < 1 || column > table.columns.length) return;
  const name = table.columns[column - 1];
  const values = table.values.map(row => row[column - 1]);
  const total = values.reduce((a, b) => a + b, 0);
  const hi = Math.max(...values);
  const lo = Math.min(...values);
  const sum = kind === 'sum';
  const result = (sum ? total : hi - lo) + table.unit;
  const formula = sum ? values.join(' + ') : hi + ' − ' + lo;
  return {
    id: kind + column, kind, column, label: name + (sum ? '合计' : '极差'), result,
    detail: table.names.map((n, i) => n + ' ' + values[i]).join('、') + '。' + formula + ' = ' + result,
    values,
  };
}

// Evaluate a proposed permutation, never claim it is feasible under unstated
// constraints or globally optimal. Each operation needs both inputs ready.
function trial(table, order) {
  if (!table.serial || !Array.isArray(order) || order.length !== table.names.length ||
      new Set(order).size !== order.length || !order.every(name => table.names.includes(name))) return;
  const times = table.columns.map(() => 0);
  const values = [];
  const lines = [];
  for (const name of order) {
    const row = table.values[table.names.indexOf(name)];
    for (let j = 0; j < times.length; j++) times[j] = Math.max(times[j], times[j - 1] || 0) + row[j];
    values.push(times.at(-1));
    lines.push(name + '  ' + times.join(' / '));
  }
  return {
    id: 'trial:' + order.join('/'), kind: 'trial', order, label: order.join(' → '),
    result: times.at(-1) + table.unit, values,
    detail: '同序单机试排，取上道工序完成与本机空闲中较晚的时刻，再加耗时。\n'
      + table.columns.join(' / ') + ' 的完成时刻\n' + lines.join('\n'),
  };
}

// Bounded at 4! permutations. The comparison assumes only the shown
// processing times; extra constraints belong to the primary answer.
function enumerate(table) {
  if (!table.serial || table.names.length > 4) return;
  const runs = [];
  function visit(prefix, rest) {
    if (!rest.length) {
      runs.push(trial(table, prefix));
      return;
    }
    for (const name of rest) visit([...prefix, name], rest.filter(n => n !== name));
  }
  visit([], table.names);
  const finish = run => run.values.at(-1);
  runs.sort((a, b) => finish(a) - finish(b));
  const first = runs[0];
  const times = [...new Set(runs.map(finish))];
  const counts = times.map(t => runs.filter(r => finish(r) === t).length);
  return {
    id: 'enumerate', kind: 'enumerate', label: '同序试排 × ' + runs.length, result: '最短 ' + first.result,
    values: counts,
    detail: '仅按表中工时，同序单机，不计额外约束。' + '\n'
      + first.label + ' 用时 ' + first.result + (counts[0] > 1 ? '，共 ' + counts[0] + ' 种并列' : '') + '\n'
      + '各用时的排列数（从短到长）\n' + times.map((t, i) => t + table.unit + ' × ' + counts[i]).join('，'),
  };
}

function cosineExample(a, b) {
  if (![a, b].every(v => Array.isArray(v) && v.length === 2 &&
    v.every(x => Number.isInteger(x) && Math.abs(x) <= 20) && v.some(Boolean))) return;
  const dot = a[0] * b[0] + a[1] * b[1];
  const square = v => v[0] ** 2 + v[1] ** 2;
  const product = square(a) * square(b);
  const score = dot / Math.sqrt(product);
  const rounded = Number(score.toFixed(3));
  const label = '(' + a.join(', ') + ') 与 (' + b.join(', ') + ')';
  return {
    id: 'cos:' + label, kind: 'cos', label, vectors: [a, b],
    result: (score === rounded ? '= ' : '≈ ') + rounded,
    detail: '自选示例，非题面数据。向量点积 ÷ 两向量长度之积\n' + dot + ' ÷ √(' + square(a) + ' × ' + square(b) + ')',
  };
}

function calculate(inputs, cmd) {
  if (cmd?.op !== 'check') return;
  const { table, cosine, edges } = inputs;
  if (table && ['sum', 'range'].includes(cmd.kind)) return checkColumn(table, cmd.kind, cmd.column);
  if (table && cmd.kind === 'enumerate') return enumerate(table);
  if (table && cmd.kind === 'trial') return trial(table, cmd.order);
  if (inputs.dimensions && cmd.kind === 'spread') {
    const d = cmd.dimension;
    if (!Number.isInteger(d) || d < 4 || d > 65536) return;
    return {
      id: 'spread:' + d, kind: 'spread', dimension: d, label: d + ' 维',
      result: 'σ ≈ ' + Number((1 / Math.sqrt(d)).toFixed(4)),
      detail: '自选维度，假设两个方向独立且在单位球面均匀分布。固定一个方向，夹角余弦等于另一个向量在该方向上的分量。各分量均值为 0，平方和为 1，故每个分量的方差为 1/' + d + '。',
    };
  }
  if (cosine && !inputs.dimensions && cmd.kind === 'cos') return cosineExample(cmd.a, cmd.b);
  if (cmd.kind === 'gap' && inputs.amounts && [cmd.left, cmd.right].every(Number.isInteger)) {
    const [a, b] = [inputs.amounts[cmd.left], inputs.amounts[cmd.right]];
    if (!a || !b || a.unit !== b.unit || a.value === b.value) return;
    const [hi, lo] = a.value > b.value ? [a, b] : [b, a];
    const result = (hi.value - lo.value) + (hi.unit === '%' ? ' 个百分点' : hi.unit);
    return {
      id: 'gap:' + hi.unit + hi.value + '/' + lo.value, kind: 'gap',
      label: hi.value + hi.unit + ' − ' + lo.value + lo.unit, result, values: [hi.value, lo.value],
      detail: '原文对照\n「' + hi.excerpt + '」\n「' + lo.excerpt + '」',
    };
  }
  if (cmd.kind === 'path' && Array.isArray(cmd.path) && cmd.path.length >= 3 && cmd.path.length <= 7) {
    const steps = cmd.path.slice(1).map((to, i) => [cmd.path[i], to]);
    if (!steps.every(([a, b]) => edges.some(([x, y]) => a === x && b === y))) return;
    const label = cmd.path.join(' → ');
    return { id: 'path:' + label, kind: 'path', label, result: steps.length + ' 步',
      detail: '逐段对照原文箭头\n' + steps.map(pair => pair.join(' → ')).join('\n') };
  }
}

function applyCheck(scene, inputs, line) {
  if (!line || line.length > 512 || scene.checks?.length >= LIMIT) return;
  let cmd;
  try { cmd = JSON.parse(line); } catch { return; }
  if (cmd?.kind === 'enumerate' && !scene.checks?.some(c => c.kind === 'trial')) return;
  const check = calculate(inputs, cmd);
  if (!check || scene.checks?.some(c => c.id === check.id)) return;
  return { ...scene, checks: [...(scene.checks || []), check] };
}

module.exports = { checkInputs, applyCheck, reviseTable, sourceTable, LIMIT };
