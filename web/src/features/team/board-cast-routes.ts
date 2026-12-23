import type { CastNode, Slide } from './board-cast.ts';
import { sentences } from 'weave-cast';
import { extractNumberedPassages, type LiveSketch } from './board-sketch-model.ts';

type Flow = NonNullable<LiveSketch['flow']>;
type Cue = NonNullable<Slide['direction']>;
export const linkId = (from: string, to: string) => from + '>' + to;

// Prefer the user's public answer to a sequence of labels. A sentence has to
// name each stop in order and come from a passage cited by this walk.
function spokenLine(path: CastNode[], passages: { text: string }[]) {
  for (const n of path) {
    const text = passages[(n.source || 0) - 1]?.text;
    if (!text || /[<>|\x60]|https?:|www\.|\]\(|~~~|(?:^|\n)\s*#/i.test(text)) continue;
    for (const line of sentences(text.replace(/\*\*/g, ''), Infinity)) {
      if (line.length > 72 || /[？?]|待确认|尚未|可能|如果|例如|假设/.test(line)) continue;
      let offset = 0;
      if (path.every(step => {
        const at = line.indexOf(step.label, offset);
        offset = at + step.label.length;
        return at >= 0;
      })) return line;
    }
  }
}

// A route is a walk over verified direct edges, never over array order.
// Rebuild it on every answer revision, including old answers without cues.
export function routeSlides(flow: Flow | undefined, cues: Cue[], iconFor: (s: string) => string, prose: string): Slide[] {
  if (!flow || flow.nodes.length > 6 || !flow.edges.length) return [];
  // Legacy architecture diagrams may contain arbitrary modules, with no public
  // passage to inspect. Leave them with the detailed architecture reader.
  if (flow.nodes.some(n => !Number.isInteger(n.source) || n.source! < 1)) return [];
  const passages = prose.length <= 64000 ? extractNumberedPassages(prose) : [];
  const nodes: CastNode[] = flow.nodes.map(({ id, label, source, role, icon }) => ({
    id, label, icon: icon || iconFor(label), source, detail: role,
  }));
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (byId.size !== nodes.length) return [];
  const edges = flow.edges.filter(e => e.from !== e.to && byId.has(e.from) && byId.has(e.to)
    && (!e.status || e.status === 'confirmed' || e.status === 'pending'));
  const keys = edges.map(e => linkId(e.from, e.to));
  if (new Set(keys).size !== keys.length) return [];
  const confirmed = new Map(edges.filter(e => e.status !== 'pending').map(e => [linkId(e.from, e.to), e]));
  if (!confirmed.size) return [];
  const graph = { nodes, edges };
  const remaining = new Map(confirmed);
  const paths: Slide[] = [];
  function append(cue: Cue) {
    const path = cue.targets.map(id => byId.get(id)!);
    const links = cue.targets.slice(1).map((to, i) => linkId(cue.targets[i], to));
    if (path.some(n => !n) || !links.length || links.some(id => !confirmed.has(id))) return;
    for (const id of links) remaining.delete(id);
    const via = path.slice(1, -1).map(n => n.label);
    const say = spokenLine(path, passages) || '从' + path[0].label
      + (via.length ? '，经过' + via.join('、') + '，' : '') + '到' + path.at(-1)!.label + '。';
    paths.push({ key: 'route-' + links.join('-'), phase: 'answer', view: 'trail', direction: cue,
      title: path[0].label + ' → ' + path.at(-1)!.label, nodes: path, graph, say });
  }
  for (const cue of cues) if (cue.view === 'trail') append(cue);
  // Cover forks, joins and unmentioned edges. Cut cycles into separate shots.
  while (remaining.size) {
    const rest = [...remaining.values()];
    const start = rest.find(e => !rest.some(r => r.to === e.from)) || rest[0];
    const targets = [start.from, start.to];
    while (targets.length < 4) {
      const next = rest.find(e => e.from === targets.at(-1) && !targets.includes(e.to));
      if (!next) break;
      targets.push(next.to);
    }
    append({ view: 'trail', targets, focus: targets.at(-1)!, gesture: 'underline' });
  }
  const pending = edges.filter(e => e.status === 'pending');
  if (pending.length) {
    const involved = new Set(pending.flatMap(e => [e.from, e.to]));
    const say = pending.map(e => e.label
      ? e.label + '是否从' + byId.get(e.from)!.label + '传到了' + byId.get(e.to)!.label + '？这一点还待确认。'
      : '从' + byId.get(e.from)!.label + '到' + byId.get(e.to)!.label + '，这一步还待确认。').join('');
    paths.push({ key: 'pending', phase: 'answer', view: 'uncertain', title: '待确认',
      graph, nodes: nodes.filter(n => involved.has(n.id)), say });
  }
  return paths;
}
