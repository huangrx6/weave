import { isPresentationOnly, questionQuantities, type QuestionMap } from './board-question.ts';

// Only question lexemes may leave this module. A match is a transient cue,
// never a passage, claim, citation, playback item or part of the model context.
// A question can be recognised by the relation it asks about, even if
// its nouns never recur in the same language. The prompt owns the label
// and pictogram. The stream can only bring an existing one into focus.
const relations = [
  ['cause', /为什么|为何|什么原因|怎么回事|什么原理|\bwhy\b/giu,
    /为什么|为何|原因|原理|成因|机理|因果|因为|\b(?:why|causes?|caused by|reasons?|because|mechanisms?|causality)\b/giu],
  ['compare', /区别|差别|差异|对比|比较|怎么选|如何选|权衡|平衡|兼顾|优缺点|利弊|优劣|\b(?:compare|differences?|trade[- ]?offs?)\b/giu,
    /区别|差别|差异|对比|比较|权衡|平衡|兼顾|取舍|优缺点|利弊|优劣|\b(?:differences?|contrast|versus|compare[ds]?|comparing|comparison|trade[- ]?offs?|pros and cons|balanc(?:e|ing))\b/giu],
  ['test', /如何验证|怎么验证|如何判断|怎么判断|怎么区分|如何区分|有没有用|有用吗|管用吗|是否有效|怎么确认|\b(?:verify|validate|how to tell)\b/giu,
    /验证|判断|判别|区分|有效|有用|检验|辨别|\b(?:verif(?:y|ication)|validat(?:e|ion)|distinguish|diagnos(?:e|is)|effective(?:ness)?|does it work|how to tell|worthwhile)\b/giu],
  ['path', /步骤|流程|顺序(?!读|写|访问)|先后|怎么做|如何实现|怎么操作|\b(?:steps|procedure|sequence)\b/giu,
    /步骤|流程|顺序(?!读|写|访问)|先后|操作方法|实现方式|\b(?:steps|step[ -]by[ -]step|sequence|workflow|procedure|implementation)\b/giu],
] as const;
export type QuestionRelation = typeof relations[number][0];
type Term = { label: string; pattern: RegExp; anchor?: string; relation?: QuestionRelation; clause?: string };
const vocabulary = [
  /笔记|便签|\bnotes?\b/giu, /照片|相片|相册|\b(?:photos?|photographs?|albums?)\b/giu,
  /同步|\bsync(?:ed|ing|hroni[sz](?:e[ds]?|ation|ing))?\b/giu, /备份|\b(?:backups?|backing up)\b/giu,
  /移动硬盘|硬盘|\b(?:hard (?:drive|disk)s?|hdds?|ssds?)\b/giu,
  /合并|\bmerg(?:e[ds]?|ing)\b/giu, /冲突|\bconflicts?\b/giu, /恢复|\b(?:restore[ds]?|recover(?:y|ing|ed)?)\b/giu,
  /瓶子|水瓶|玻璃瓶|\bbottles?\b/giu, /冰块|冰晶|\bice (?:cubes?|crystals?)\b/giu,
  /镜子|镜面|\bmirrors?\b/giu, /车窗|窗户|玻璃窗|\b(?:windows?|windshield)\b/giu,
  /起雾|雾气|白雾|\b(?:fog(?:gy|ging)?|mist)\b/giu, /冰箱|\b(?:refrigerator|fridge)s?\b/giu,
  /海水|\bseawater\b/giu, /海风|\bsea breeze\b/giu, /水面|\bwater surface\b/giu,
  /气流|\bair ?flows?\b/giu, /太阳|\bsun\b/giu, /月亮|月球|\bmoon\b/giu,
  /水蒸气|水蒸汽|水汽|\b(?:water vapou?r|steam)\b/giu, /水珠|水滴|露珠|\b(?:droplets?|dew)\b/giu,
  /降温|冷却|变冷|遇冷|\bcool(?:ing|ed)?\b/giu, /加热|变热|升温|\bheat(?:ing|ed)?\b/giu,
  /温度|气温|\btemperatures?\b/giu, /空气|\bair\b/giu, /湿度|\bhumidity\b/giu,
  /结露|凝结|凝露|\bcondens(?:e[sd]?|ation|ing)\b/giu, /蒸发|\bevaporat(?:e[sd]?|ion|ing)\b/giu,
  /液体|\bliquids?\b/giu, /玻璃|\bglass\b/giu, /旋转|\brotat(?:e[sd]?|ion|ing)\b/giu,
  /上升|\bris(?:e[sn]?|ing)\b/giu, /下沉|\bsink(?:ing|s)?\b/giu,
  /光线|光束|\blight rays?\b/giu, /声音|\bsounds?\b/giu, /阳光|日光|\bsunlight\b/giu,
  /手绘|画图|绘图|绘制|边画|画完|图形|图画|画成|画出|\b(?:sketch(?:ing|es)?|draw(?:ing|ings|n)?|hand[ -]?drawn)\b/giu,
  /讲解|边讲|讲述|解释|说明|\b(?:explai(?:n|ns|ning|ned)|explanations?|narrat(?:ion|e|ing))\b/giu,
  /理解|弄懂|明白|看懂|听懂|\b(?:understand(?:ing)?|comprehension|grasp)\b/giu,
  /记忆|记住|回忆|记得|\b(?:memory|memorize|remember(?:ing)?|recall)\b/giu,
  /顺序|次序|先后|\b(?:order|sequence|sequential)\b/giu, /注意力|关注点|\b(?:attention|focus)\b/giu,
  /地图|\bmaps?\b/giu, /路线|路径|\b(?:routes?|paths?)\b/giu,
  /原因|缘故|\b(?:causes?|reasons?)\b/giu, /机制|原理|\b(?:mechanisms?|principles?)\b/giu,
  /思考|推理|\b(?:reasoning|thinking|thoughts?)\b/giu, /实时|即时|\b(?:real[ -]?time|live)\b/giu,
  /画板|画布|\b(?:canvas|whiteboard|drawing board)\b/giu, /图解|\b(?:diagram|illustration|visualization)\b/giu,
  /新内容|流式|增量|\b(?:streaming|incoming|new content|deltas?)\b/giu, /跟读|跟随|\b(?:follow|auto[ -]?scroll)\b/giu,
  /翻看|回看|翻到前面|\b(?:scroll(?:ing)? (?:up|back)|manual (?:reading|scroll)|browse)\b/giu,
  /滚动|滚轮|\b(?:scroll(?:ing)?|wheel)\b/giu, /章节|标题|\b(?:chapters?|headings?|sections?)\b/giu,
  /引文|引用|出处|\b(?:citations?|quotes?|references?)\b/giu, /边界|极端情况|\b(?:edge cases?|boundar(?:y|ies))\b/giu,
  /读者|阅读|\b(?:readers?|reading)\b/giu, /回答|答复|\b(?:answers?|responses?)\b/giu, /模型|\b(?:models?|llm)\b/giu,
  /工具|\b(?:tools?)\b/giu, /调用|\b(?:invocations?)\b/giu, /进度|\b(?:progress)\b/giu, /正文|\b(?:body text)\b/giu, /结论|\b(?:conclusions?)\b/giu,
  /准确性|准确|\b(?:accuracy|accurate)\b/giu, /设计|\b(?:design)\b/giu, /事件|\b(?:events?)\b/giu, /信号|\b(?:signals?)\b/giu,
  /交互|\b(?:interactions?)\b/giu, /界面|页面|\b(?:interface|ui|page)\b/giu, /渲染|\b(?:render(?:ing)?)\b/giu,
  /延迟|等待|\b(?:latency|delay|waiting)\b/giu, /网络|\b(?:network)\b/giu, /请求|\b(?:requests?)\b/giu,
  /速度|性能|\b(?:speed|performance)\b/giu, /稳定性|可靠性|\b(?:stability|reliability)\b/giu,
  /占地|占用空间|\b(?:footprint|floor space)\b/giu, /噪音|噪声|\b(?:noise|noisy|loud)\b/giu,
  /价格|价位|售价|\b(?:prices?|pricing)\b/giu, /尺寸|大小|\b(?:sizes?|dimensions?)\b/giu,
  /重量|体重|\bweight\b/giu, /续航|\bbattery life\b/giu, /容量|\bcapacity\b/giu,
  /成本|费用|预算|\b(?:costs?|budget)\b/giu, /隐私|\b(?:privacy)\b/giu, /安全|\b(?:security|safety)\b/giu,
  /测试|验证|\b(?:tests?|testing|validation)\b/giu, /失败|异常|错误|\b(?:failure|errors?)\b/giu,
  /数据|\b(?:data)\b/giu, /图片|图像|\b(?:images?)\b/giu, /视频|\b(?:video)\b/giu, /文字|文本|\b(?:text)\b/giu, /文件|\b(?:files?)\b/giu,
  /时间|\b(?:time)\b/giu, /空间|\b(?:space)\b/giu, /用户|\b(?:users?)\b/giu, /团队|\b(?:team)\b/giu, /风险|\b(?:risks?)\b/giu,
];

const stop = /^(?:明明|突然|本来|原本|一下|之后|自己|一个人|一遍|一张|拿到|觉得|反而|但是|我们|你们|他们|还是|没有|一点|什么|这个|那个|这些|那些|如何|怎么|为什么|可以|需要|应该|能否|已经|时候|现在|然后|还有|以及|一个|一些|是否|进行|具体|怎样|the|and|for|how|what|why|with|this|that|are|can|you|from|into|when|about|does|should)$/iu;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export function questionTerms(prompt: string, map?: QuestionMap): Term[] {
  const source = prompt.slice(0, 2048).replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|<[^>]*>|\S*(?:\/|@|=)\S*/gu, ' ')
    .replace(/[^，,。！？?!；;\n]+/gu, clause => isPresentationOnly(clause) ? ' ' : clause);
  const terms: Term[] = [];
  if (map?.kind === 'focus') for (const label of map.subjects ?? []) {
    if (label.length < 2 || !source.includes(label)) continue;
    const literal = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    terms.push({ label, anchor: label, pattern: new RegExp(literal, 'giu') });
  }
  for (const [relation, ask, pattern] of relations) {
    const hit = source.match(ask)?.[0];
    if (hit) terms.push({ label: hit, pattern, relation });
  }
  for (const pattern of vocabulary) {
    const hit = source.match(pattern)?.[0];
    if (hit && !terms.some(term => term.relation && term.label.includes(hit))) terms.push({ label: hit, pattern });
  }
  // Focus an actual input when that quantity recurs. Do not match a
  // unit on its own or promote a different result with a shared suffix.
  for (const { text: label, unit } of questionQuantities(source).slice(0, 12)) {
    if (terms.some(t => t.label === label)) continue;
    const number = label.slice(0, -unit.length).trim().replace('.', '\\.');
    terms.push({ label, pattern: new RegExp(`(?<![\\w.,+\\-−])${number}[ \\t]*${unit}(?![\\w/²³])`, 'gu') });
  }
  const seen = new Set(terms.map(t => t.label.toLowerCase()));
  const phrases = terms.map(t => t.label);
  const clauses = [...source.matchAll(/[^，,。！？?!；;：:\n]+/gu)]
    .filter(m => /^[\p{Script=Han}]{3,18}$/u.test(m[0].trim()));
  for (const { segment, isWordLike, index } of segmenter.segment(source)) {
    if (terms.length >= 48) break;
    if (!isWordLike || stop.test(segment) || /^(哪些|哪个|一些|一种|一次|每次|几次|轮到|到底|这么|那么|比如|值得|内容|东西|很多|情况|大家|觉得|其实|一直|总是|只是|最后|之后|之前|如果|才会|想要|结果)$/u.test(segment)
      || seen.has(segment.toLowerCase())) continue;
    // A dictionary phrase can straddle a segment boundary. Do not draw
    // both the full phrase and its inner word as separate branches.
    if (phrases.some(phrase => phrase.includes(segment) || segment.includes(phrase))) continue;
    const han = /^\p{Script=Han}{2,10}$/u.test(segment);
    if (!han && !/^[a-z][\w]{2,23}$/iu.test(segment)) continue;
    const pattern = new RegExp(han ? segment : '\\b' + segment + '\\b', 'giu');
    const clause = clauses.find(m => m.index! <= index && index < m.index! + m[0].length)?.[0].trim();
    terms.push({ label: segment, pattern, clause });
    seen.add(segment.toLowerCase());
  }
  // Prefer the exact, short captions already on the paper. A word
  // shared by both sides of a comparison cannot identify either side.
  const anchors = map?.kind === 'compare' || map?.kind === 'puzzle' ? [map.left, map.right]
    : map?.kind === 'options' ? [...map.subjects, ...map.criteria]
    : map?.kind === 'focus' ? [...(map.subjects ?? []), ...map.points]
    : map?.kind === 'chain' || map?.kind === 'schedule' ? map.stages
    : map?.kind === 'cause' ? [map.symptom]
    : map?.kind === 'verify' ? [map.subject]
    : map?.kind === 'routes' ? [map.received, map.missing, map.receiver]
    : map?.kind === 'change' ? [map.from, map.to] : [];
  for (const term of terms) {
    const matches = anchors.filter(label => label.includes(term.label));
    if (matches.length === 1 && source.includes(matches[0])) {
      term.anchor = matches[0];
      if (!term.relation && matches[0].length <= 8) term.label = matches[0];
    }
    // A bare verb can invert the user's point. Attach its actual
    // preceding negation, never a negation copied from a model event.
    const at = source.indexOf(term.label);
    const prefix = source.slice(Math.max(0, at - 8), at).match(/(?:并没有|并不|一直没|没有|不能|不要|不会|无法|无需|不是|不再|不想|不必|未曾|没|未|不)(?:再|去|能|会|被)?$/u);
    if (prefix) {
      term.label = prefix[0] + term.label;
      // A repeated word may belong to a different, affirmative clause.
      if (!term.anchor?.includes(term.label)) term.anchor = undefined;
    }
  }
  // A short question branch is one unit. Avoid turning each segmented
  // word of a single phrase into a separate, unrelated drawing.
  for (const term of terms) {
    if (!term.clause || !term.clause.includes(term.label) || !prompt.includes(term.clause)) continue;
    if (term.anchor && !term.anchor.includes(term.clause)) continue;
    if (term.anchor === term.clause || terms.some(t => t.relation && term.clause!.includes(t.label))) {
      term.label = term.clause;
    }
  }
  return terms.sort((a, b) => source.indexOf(a.label) - source.indexOf(b.label));
}

export function thoughtCues(terms: Term[], text: string) {
  const recent = text.slice(-4096);
  const hits = terms.map(({ label, pattern, anchor, relation }) => {
    let last = -1;
    for (const match of recent.matchAll(pattern)) last = match.index;
    return { label, last, anchor, relation };
  }).filter(hit => hit.last >= 0).sort((a, b) => b.last - a.last);
  const combined = hits.map(hit => hits.find(other => other.label.length > hit.label.length
    && other.label.includes(hit.label) && hit.anchor === other.anchor) ?? hit);
  const current = hits[0]?.last >= recent.length - 280 ? combined[0] : undefined;
  const labels = [...new Set(combined.map(hit => hit.label))].slice(0, 4)
    .sort((a, b) => terms.findIndex(t => t.label === a) - terms.findIndex(t => t.label === b));
  const marks = labels.map(label => hits.find(h => h.relation && label.includes(h.label))?.relation);
  return { labels, marks, active: current?.label, anchor: current?.anchor };
}
