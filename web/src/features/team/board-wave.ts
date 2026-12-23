import type { Nodes, Paragraph, RootContent } from 'mdast';
import { visibleText } from './board-local.ts';
import { publicSentences } from './board-sentence.ts';

// Draw individual components of a wave, not a claim about all of its
// energy. Only resolve references inside one paragraph, preserving both sentences.
const waves = [
  ['sound', /超声波|声音|声波|声响|音波|声能|声音的能量|声信号/u],
  ['light', /激光束?|光线|光束|阳光|日光|可见光|红外光|光子|光波|光(?=照到|打在|碰到|射到|被|从|遇到|反射|透过|穿过)/u],
  ['radio', /电磁波|无线电波|雷达波|微波/u],
] as const;
const verbs = [
  ['reflect', /反射(?![率性系角定原体])(?:回来|回去|回|到|出)?|反弹回来|弹回来|弹回去|折返|反弹回|反弹到|再回来|再返回/u],
  ['heat', /转(?:换|化)?(?:成|为)(?:了)?(?:极少量|微量|少量|微小的|微弱的|一点点|一部分)?(?:热量|热能|热)/u],
  ['absorb', /吸收(?![率系])|吸掉|吸走/u],
  ['pass', /穿过|穿透|透过|透射/u],
] as const;
const surfaces = [
  ['cliff', /山壁|石壁|岩壁|崖壁|峭壁|山崖|山体|山坡/u],
  ['wall', /混凝土墙|墙壁|墙面|水泥墙|水泥地|水泥|瓷砖|砖墙|石墙|墙|天花板|地板|地面/u],
  ['curtain', /厚窗帘|窗帘|幕布|绒布|帘子/u],
  ['soft', /多孔吸[声音]材料|吸音棉|吸声棉|海绵|地毯|多孔材料|泡沫|软包/u],
  ['glass', /玻璃窗|玻璃板|玻璃|窗户|窗面/u],
  ['mirror', /平面镜|镜子|镜面(?!的?反射)/u],
  ['water', /水面|海面|湖面/u],
  ['bottom', /海底|湖底|河底|水底/u],
  ['surface', /硬表面|硬质表面|障碍物|物体表面|物体|界面|目标物|介质/u],
] as const;

type Lexicon = readonly (readonly [string, RegExp])[];
function matches<T extends Lexicon>(words: T, line: string) {
  return words.flatMap(([kind, pattern]) => {
    const hit = pattern.exec(line);
    return hit ? [{ kind: kind as T[number][0], label: hit[0], at: hit.index }] : [];
  });
}
export type WavePath = {
  wave: ReturnType<typeof matches<typeof waves>>[number];
  action: ReturnType<typeof matches<typeof verbs>>[number];
  surface: ReturnType<typeof matches<typeof surfaces>>[number];
  quote: string;
  start: number;
};

const exclude = /[?？没未不无非否]|禁止|假设|假如|如果|也许|可能|未必|错误|误区|勘误|撤回|修正|更正|示例|举例|比如|例如|比喻|类似|就像|好像|据说|成语|误以为|误解|失败|反例|假定|想象|原文|代码|数据|请求|信号量|http|[<>`]/u;
const prose = (n: Nodes): boolean => n.type === 'text' ||
  (n.type === 'emphasis' || n.type === 'strong') && n.children.every(prose);

function readWave(quote: string, previous: string, start: number): WavePath | undefined {
  if (quote.length > 168 || /[?？]|误区|勘误|撤回|修正|更正|错误|作废|说法|全反射条件/u.test(quote)) return;
  // Keep the full sentence as evidence, but don't let a trailing qualifier
  // about another phenomenon supply a noun or negate an earlier observation.
  if (/相当于|好比|仿佛|如同|近乎|近似|好似|宛如/u.test(quote)) return;
  const clauses = quote.split(/[，,；;：:]/u);
  // A separate self-contained predicate can stand on its own, even if
  // an adjoining clause discusses a different path. Do not take verbs
  // out of a condition, quoted mistake, or disputed statement.
  if (clauses.length > 1 && !/假如|如果|假设|据说|以为|谣言|并非|不是说|误解|禁止|比如|示例|例如|也许|可能|不能说|不代表/u.test(quote)) {
    for (const clause of clauses) {
      const local = readWave(clause, '', start);
      if (local) return { ...local, quote };
    }
  }
  const line = quote.split(/[，,](?:而不是|但(?:是)?|所以|来回|从而)/u)[0];
  if (exclude.test(line)) return;
  const [wave, otherWave] = matches(waves, line);
  const actions = matches(verbs, line);
  const [action, otherAction] = actions;
  if (!wave || otherWave || !action || otherAction) return;
  const found = matches(surfaces, line);
  // A material class introduced explicitly before a colon describes the
  // entire group. Never arbitrarily select one of the listed examples.
  const category = found.find(m => /材料$/u.test(m.label) &&
    /^[：:]它们/u.test(line.slice(m.at + m.label.length)));
  let surface = category ?? (found.length === 1 ? found[0] : undefined);
  if (!found.length && previous && previous.length < 100 && !exclude.test(previous)) {
    const prior = matches(surfaces, previous);
    const reference = line.match(/^(?:这些|这种|这块|这个|那些)(表面|面|材料|介质|物体|墙|玻璃)/u);
    const candidates = prior.filter(m => m.label.endsWith(reference?.[1] ?? '') &&
      (prior.length === 1 || /^[—：:（]/u.test(previous.slice(m.at + m.label.length))));
    if (reference && candidates.length === 1) {
      surface = { ...candidates[0], at: 0 };
      quote = previous + quote;
    }
  }
  if (!surface || /^(?:再回来|再返回)$/u.test(action.label) &&
    !(wave.at < surface.at && surface.at < action.at && /到|碰|撞|打在|遇/u.test(line.slice(wave.at, surface.at)))) return;
  // An action in a subordinate clause cannot take its surface from
  // the next clause, e.g. reflection followed by loss in another material.
  if (action.at < surface.at && /[，,：:]/u.test(line.slice(action.at, surface.at))) return;
  const first = Math.min(wave.at, action.at, surface.at);
  const last = Math.max(wave.at, action.at, surface.at);
  const range = line.slice(first, last);
  if (range.length > 50 || /[；;。\n]|但是|而且|而另|相比|相反|各自|分别|另一|以及|[或和与及]/u.test(range)
    || range.split(/[，,]/u).length > 2) return;
  return { wave, action, surface, quote, start };
}

export function wavePaths(nodes: RootContent[]): WavePath[] {
  const paths: WavePath[] = [];
  const visit = (p: Paragraph) => {
    if (!p.children.every(prose)) return;
    const text = visibleText(p);
    if (text.length > 1200 || !verbs.some(([, pattern]) => pattern.test(text))) return;
    const sentences = publicSentences(text);
    for (const [i, quote] of sentences.entries()) {
      const entry = readWave(quote, sentences[i - 1], p.position!.start.offset!);
      if (!entry || paths.some(path => path.action.kind === entry.action.kind &&
        path.wave.kind === entry.wave.kind && path.surface.kind === entry.surface.kind)) continue;
      paths.push(entry);
      if (paths.length === 2) return;
    }
  };
  let skip = false;
  for (const node of nodes) {
    if (node.type === 'heading') skip = /错误|假设|反例|误区|比喻|举例|示例|误解|勘误|谣言/u.test(visibleText(node));
    if (skip) continue;
    if (node.type === 'paragraph') visit(node);
    if (node.type === 'list') {
      for (const item of node.children) {
        const p = item.children[0];
        if (p?.type === 'paragraph' && item.checked == null) visit(p);
        if (paths.length === 2) break;
      }
    }
    if (paths.length === 2) break;
  }
  return paths;
}
