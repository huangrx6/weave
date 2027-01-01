// Deliberately a finite graph, not an expression language. The only input at
// runtime is a choice among the current state's labelled outgoing edges.
export type SimulationStep = { label: string; to: string; events: string[] };
export type SimulationState = { id: string; text: string; steps: SimulationStep[] };
export type Simulation = { assumption: string; initial: string; states: SimulationState[] };

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const names = Object.keys(value);
  return names.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

const id = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(s);
const text = (s: unknown): s is string => typeof s === 'string' && s.length <= 480 && !!s.trim();
const list = (value: unknown, max: number): value is unknown[] => Array.isArray(value) && value.length <= max;

export function parseSimulation(value: unknown): Simulation | undefined {
  if (!record(value, ['assumption', 'initial', 'states']) || !text(value.assumption) ||
      !id(value.initial) || !list(value.states, 32)) return;
  const states = new Map<string, SimulationState>();
  let count = 0;
  for (const item of value.states) {
    if (!record(item, ['id', 'text', 'steps']) || !id(item.id) || states.has(item.id) ||
        !text(item.text) || !list(item.steps, 6)) return;
    const steps: SimulationStep[] = [];
    for (const step of item.steps) {
      if (++count > 48 || !record(step, ['label', 'to', 'events']) ||
          !text(step.label) || step.label.length > 64 || steps.some(s => s.label === step.label) ||
          !id(step.to) || !list(step.events, 8) || !step.events.every(text)) return;
      steps.push({ label: step.label, to: step.to, events: [...step.events] });
    }
    states.set(item.id, { id: item.id, text: item.text, steps });
  }
  if (!states.get(value.initial)?.steps.length) return;
  const graph = { assumption: value.assumption, initial: value.initial, states: [...states.values()] };
  if (new TextEncoder().encode(JSON.stringify(graph)).length > 32768) return;

  // Every branch must reach a terminal state. Memoize the longest suffix so
  // a shared continuation cannot bypass the step limit or fan out exponentially.
  const depths = new Map<string, number>();
  function depth(key: string): number {
    const state = states.get(key);
    if (!state) return Infinity;
    if (depths.has(key)) return depths.get(key)!;
    depths.set(key, Infinity);
    const result = Math.max(0, ...state.steps.map(step => 1 + depth(step.to)));
    depths.set(key, result);
    return result;
  }
  if (depth(value.initial) <= 16 && depths.size === states.size) return graph;
}

export function replay(graph: Simulation, choices: readonly number[]) {
  let state = graph.states.find(item => item.id === graph.initial)!;
  const events: string[] = [];
  for (const index of choices) {
    const step = state.steps[index];
    if (!Number.isInteger(index) || !step) break;
    events.push(...step.events);
    state = graph.states.find(item => item.id === step.to)!;
  }
  return { state, events };
}
