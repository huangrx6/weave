import type { PublicBeat } from 'weave-cast';
import { iconFor } from './board-icons.ts';
import { readRelation } from './board-relations.ts';
import type { Slide } from './board-cast.ts';

const titles = { cause: '前因后果', contrast: '区别在哪里', choice: '按条件选择' };

// The illustration is a local experiment. Only an explicit definition can
// introduce one. A question, number, example or proposed result cannot.
const cosine = /^(?:(?:在数学中|在向量空间中|在向量中|在几何上)[，,]\s*)?(?:(?:两个|两条)(?:非零)?向量(?:之间)?的)?余弦相似度(?:就是|是|等于|指的是|指)(?:(?:这?两个|两条|两|这两个)?(?:非零)?向量|它们|二者|两者)(?:之间|间)?的?夹角的余弦(?:值)?[。.]?$/u;
const unit = /^(?:在)?单位圆(?:上|中)[，,]\s*(?:角度?|夹角)?\s*(?:θ|α|x)?\s*的?余弦(?:值)?(?:就是|是|等于|表示)(?:对应点|终边与单位圆交点|该点)的(?:横坐标|x\s*坐标)[。.]?$/iu;

type Explanation = Pick<Slide, 'view' | 'title' | 'nodes'>;

export function explanation(line: string): Explanation | undefined {
  if (cosine.test(line) || unit.test(line)) {
    return { view: 'projection', title: '夹角与余弦', nodes: [{ id: 'n0', label: line, icon: 'vector' }] };
  }
  const relation = readRelation(line);
  if (!relation) return;
  // The assistant's access limitations stay in the transcript, not
  // in the explanatory diagram for the user's topic.
  const accessNote = /我(?:目前|现在|暂时)?(?:无法|不能|没法|没能)(?:直接)?(?:查看|访问|读取|打开|检查|调用|运行|搜索)/u;
  if (accessNote.test(line)) return;
  const nodes = relation.nodes.map(({ label, detail }, i) => ({
    id: 'n' + i, label, detail, icon: relation.view === 'choice'
      ? iconFor(detail || '', iconFor(label, '')) : iconFor(label, iconFor(detail || '', '')),
  }));
  // Verifying a condition is an action, not evidence of success.
  if (relation.view === 'choice') for (const node of nodes) {
    if (node.icon === 'verify') node.icon = 'search';
  }
  if (relation.view === 'contrast' && nodes[0].icon === nodes[1].icon && nodes[0].icon) {
    const icons = nodes.map(n => iconFor(n.detail || '', ''));
    if (icons.every(Boolean) && icons[0] !== icons[1]) nodes.forEach((n, i) => { n.icon = icons[i]; });
  }
  return { view: relation.view, title: titles[relation.view], nodes };
}

// Combine two *adjacent public* statements only when the grammar needs
// both. Do not bridge an ignored example, Markdown block or code sample.
export function adjacentBeat(text: string, left: PublicBeat, right: PublicBeat | undefined, end: number) {
  if (!right || right.end > end || right.end - left.start > 220 || /[？?！!]$/u.test(left.quote)) return;
  if (!/^[ \t]*(?:\r?\n[ \t]*)?$/u.test(text.slice(left.end, right.start))) return;
  return { start: left.start, end: right.end, quote: text.slice(left.start, right.end) };
}
