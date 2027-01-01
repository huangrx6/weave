import type { TrialFunction, TrialParam, TrialResponse, TrialStep } from '../../types/studio-trial';

export type TrialSource = { path: string; source: string; dirty: boolean };
export type TrialPair = { base?: TrialStep; current?: TrialStep };
export type TrialHint = { line: number; text: string; active: boolean };

export function findFunction(list: TrialFunction[], line: number) {
  return list.find(fn => fn.line <= line && fn.endLine >= line) || list[0];
}

export function initialFields(params: TrialParam[]) {
  return params.map(p => p.kind === 'json' ? JSON.stringify(p.initial, null, 2) : String(p.initial));
}

export function readFields(params: TrialParam[], values: string[]) {
  return params.map(({ name, kind }, i) => {
    const raw = values[i];
    if (kind === 'json') {
      try { return JSON.parse(raw); }
      catch { throw new Error(name + ' 需要有效的 JSON'); }
    }
    if (kind === 'number') {
      if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error(name + ' 需要有效的数字');
      return Number(raw);
    }
    return kind === 'boolean' ? raw === 'true' : raw;
  });
}

// Pair by execution order, not line number. A comment or a line wrap should
// never become a divergence. A changed predicate with the same outcome is
// visible in the detail, without claiming the paths actually split there.
export function traceOf(result?: TrialResponse) {
  const current = result?.current?.steps || [], base = result?.base?.steps || [];
  const pairs: TrialPair[] = Array.from({ length: Math.max(current.length, base.length) }, (_, i) =>
    ({ current: current[i], base: base[i] }));
  const fork = !base.length ? -1 : pairs.findIndex(({ base: a, current: b }) =>
    !a || !b || a.kind !== b.kind || a.value !== b.value || (a.kind === 'assign' && a.label !== b.label));
  const branch = pairs.findIndex(({ current }) => current?.kind === 'branch');
  const start = fork >= 0 ? fork : branch >= 0 ? branch : Math.max(0, pairs.length - 1);
  return { pairs, fork, start };
}

// Both executions share the exact same source. Compare the path before
// examining data, so a changed assignment does not hide a later branch.
// A failed B has no observed trace, even when A completed successfully.
export function traceInputs(result?: TrialResponse) {
  if (!result?.base || !result.current || result.error) return traceOf();
  const trace = traceOf(result);
  const fork = trace.pairs.findIndex(({ base: a, current: b }) =>
    !a || !b || a.kind !== b.kind || a.line !== b.line || a.label !== b.label ||
    (a.kind === 'branch' && a.value !== b.value));
  return fork < 0 ? trace : { ...trace, fork, start: fork };
}

export function stepValue(step?: TrialStep) {
  return !step ? '—' : step.kind === 'call' ? step.label + '()' : step.value;
}

// Only substitute a pair of simple numeric operands already present in
// this step. Never evaluate the label or guess the value of a property.
export function numericCondition(step: TrialStep) {
  if (step.kind !== 'branch') return;
  const parts = /^\(?\s*([\w$.-]+)\s*(===?|!==?|>=?|<=?)\s*([\w$.-]+)\s*\)?$/.exec(step.label);
  if (!parts) return;
  const number = (key: string) => {
    const value = Object.hasOwn(step.locals, key) ? step.locals[key] : key;
    return /^-?\d+(\.\d+)?$/.test(value) ? value : undefined;
  };
  const left = number(parts[1]), right = number(parts[3]);
  if (left && right) return left + ' ' + parts[2] + ' ' + right;
}

export function hintsFor(pairs: TrialPair[], index: number, compare: boolean) {
  const hints = new Map<number, TrialHint>();
  pairs.forEach(({ current: now, base }, i) => {
    if (!now || (now.kind === 'call' && i !== index) || hints.get(now.line)?.active) return;
    const condition = numericCondition(now);
    const text = compare && i === index && base && stepValue(base) !== stepValue(now)
      ? stepValue(base) + '  →  ' + stepValue(now)
      : condition ? condition + '  →  ' + now.value
      : (now.kind === 'throw' ? '抛出  ' : now.kind === 'return' ? '返回  ' : '') + stepValue(now);
    const flat = text.replace(/\s+/g, ' ');
    hints.set(now.line, { line: now.line, active: i === index, text: flat.length > 48 ? flat.slice(0, 47) + '…' : flat });
  });
  return [...hints.values()];
}
