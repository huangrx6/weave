import { hasSplitQuote, listItems } from './board-sentence.ts';

// Relations in the user's question, before an answer exists. These are
// labels from the prompt, not an inferred plan, progress or verification.
export type QuestionMap =
  | { kind: 'options'; subjects: string[]; criteria: string[] }
  | { kind: 'focus'; points: string[]; subjects?: string[]; question?: string }
  | { kind: 'routes'; receiver: string; received: string; missing: string; unknown: string }
  | { kind: 'compare'; left: string; right: string; axis: string }
  | { kind: 'schedule'; stages: string[]; goal: string }
  | { kind: 'chain'; stages: string[] }
  | { kind: 'change'; from: string; to: string }
  | { kind: 'verify'; context: string; subject: string; test: string }
  | { kind: 'puzzle'; left: string; right: string }
  | { kind: 'cause'; symptom: string };

const request = /^(?:(?:请(?:问|帮我)?|帮我|能不能|能否|我想知道)\s*)?(?:(?:看一下|看看|分析一下|解释一下|对比一下|比较一下|对比|比较)\s*)?/u;
const questionWord = /^(?:为什么|为何|怎么|如何|怎样)\s*/u;
const emphasis = /^(?:尤其|特别|重点|另外|还)(?:想|要|请)?(?:看一下|看看|看|了解一下|了解|比较一下|比较|对比一下|对比)\s*/u;
const observation = /^(?:(?:有时(?:候)?|偶尔|时而|有的(?:时候)?|有些时候)|(?:也|还|又|另外)(?:碰到|遇到|出现|发生|看见|发现)(?:过|了)?).{2,}/u;
const choice = /(?:选|挑|买|用|订|坐|乘|住|去|下(?:载)?|装|搭|配|走|留)哪(?:一)?[个种款台条辆家套版班张份本]|哪(?:一)?[个种款台条辆家套版班张份本](?:更|最|好|适合|合适)|怎么(?:选|挑|组合|搭配)/u;
// Constraints on how to deliver a reply aren't subjects in the user's domain.
const deliveryOnly = /^请?(?:(?:直接|只需|只要)?在(?:对话|聊天|回复)[中里](?:直接)?(?:解释|说明|回答|展示|画出|画出来)(?:即可|就行|就好)?|(?:不用|无需|不需要|不要|别|不)(?:查(?:看)?(?:代码|项目|仓库)|(?:(?:运行|执行|操作|调用|使用|用|创建|建|生成|发送|保存|读写|动)?(?:任何)?(?:文件|工具|命令|代码|附件|脚本)(?:和|或|与|、)?){1,4}))$/u;
const preference = /(?:喜欢|偏爱|偏好|讨厌|怕|不愿意|不想|不方便|受不了|没法|不能吃|不能走).+/u;
// Keep limits expressed in words, without guessing numeric equivalents
// or putting them on a measurement scale.
const quantityLimit = /(?:只|仅)(?:能|打算|准备|计划|可)?[\p{Script=Han}]{0,3}\s*[零一二两三四五六七八九十百千万半\d]+(?:个|件|份|本|套|页|张|台|次|人|天|小时|分钟|元|块|米|公里)/u;

// Standalone presentation instructions still belong to the original
// prompt, but aren't subjects of the explanation.
const presentationOnly = /^请?(?:帮我)?(?:(?:不用|不需要|无需|别|不要)(?:写|给|发)?(?:长文|长篇大论)|(?:简短|简洁|简单|简明)(?:些|点|一点)|(?:篇幅|回答|回复|字数)(?:请)?(?:别|不要|不用)(?:写得?)?太(?:长|多|啰嗦)|(?:只|仅)(?:需|需要|要)?(?:(?:讲|说|给|告诉我|提供|说明|介绍)(?:一下)?(?:方法|思路|做法|步骤|结论|答案)|讲解|解释|说明)|(?:只需|只要|仅需)?(?:用中文|简短|简单|简洁|简明)(?:回答|说明|解释)|(?:能否|能不能|能|可以)?给(?:我)?(?:一)?个(?:简短|简明|简洁)的(?:回答|建议|说明|解释)吗?|(?:尽量|尽可能)(?:简短|简洁|简明|精简)(?:一点|点|些)?|(?:写|说|讲|回答)得(?:简短|简单|简洁|简明|精简)(?:一点|点|些)?|(?:不要|不用|别)(?:实际|真的)?(?:运行|执行)(?:命令|代码)?)(?:就行|即可|就好)?$/u;

export function isPresentationOnly(clause: string) {
  const text = clause.trim().replace(/^(?:并且|同时|另外)?也?/u, '');
  if (presentationOnly.test(text) || deliveryOnly.test(text)) return true;
  // A literal arrow requested as a bullet is not a connection between
  // the words on either side. Keep questions about notation intact.
  if (/怎么|如何|什么|为何|为什么|能否|是否|[?？]/u.test(text)) return false;
  return /^(?:(?:每|各|每个|每条|每种|每项|每一)[^，,]{0,20}|行首|开头|下面|前面|第一列|缩进|以|用|请用)(?:[^，,]{0,12})(?:另起一行|单独占一行|独占一行|缩进|箭头\s*(?:→|->|⟶)|(?:→|->|⟶)\s*开头)[^，,]{0,10}$/u.test(text)
    || /^(?:请)?(?:只|仅|整个回答)?(?:用|放在?|放进|给|写在)?(?:一[个份])?纯文本块(?:内|里|中|方便(?:打印|复制))?$/u.test(text)
    || /^(?:各|每个|每种)?(?:情况|提醒|步骤)?(?:小)?标题(?:带|不带|用|不)?(?:数字)?编号$/u.test(text);
}

// Only use an explicit set of cases. The stated count must match the
// labels, and a conditional or exclusion must stay attached to its clause.
function namedCases(clause: string) {
  if (clause.length > 110 || !clause.includes('、') || /如果|假设|除了|不要|不含|不包括|比如|例如|等等|→|[<>]/u.test(clause)) return;
  const cases = /^(?:区分|分为|包括|分成|遇到|碰到|针对|分别说明|分别考虑|列出|涵盖|有)[：:]?\s*(.+?)(?:这|共)?([二两三四五2-5])(?:种|类)(?:情况|情形|场景|状态|问题)$/u.exec(clause);
  if (!cases) return;
  const labels = cases[1].split('、').map(s => s.trim());
  const count = Number(cases[2]) || '零一二三四五'.indexOf(cases[2].replace('两', '二'));
  if (labels.length === count && new Set(labels).size === count &&
    labels.every(s => s.length >= 2 && s.length <= 20 && !/[：:]/u.test(s))) return labels;
}

// Use only explicit quantities in the question. A bare number, an
// identifier or a calendar year is not a measurement. Keep the original
// unit and spelling, even when two values are physically convertible.
const quantity = /(?<![\w.,+\-−])([0-9]{1,9}(?:\.[0-9]+)?)[ \t]*(Mbps|Gbps|[KMGT]i?B(?:\/s)?|kWh|Wh|kW|W|km|cm|mm|m²|m|kg|g|ml|L|毫秒|秒|分钟|小时|天|周|个月|公里|千米|厘米|毫米|平方米|米|千克|公斤|克|毫升|升|万元|元|张|箱|卷|件|份|台|套|人|辆|本|[%％])(?![\w/²³])/gu;
export function questionQuantities(label: string) {
  return Array.from(label.matchAll(quantity), match => ({
    start: match.index, text: match[0], value: Number(match[1]), unit: match[2],
  }));
}

function comparison(text: string): QuestionMap | undefined {
  // A trade-off asks for both goals to coexist. Keep the exact two
  // operands, including any negation, without claiming either has won.
  const balance = text.match(/^(?:怎么|怎样|如何|能否|能不能)(?:.{0,12}?才)?(?:能|可以)?(?:同时)?(兼顾|平衡)(.{3,60})$/u);
  if (balance && !/不|别|无需|放弃|避免/u.test(text.slice(0, text.indexOf(balance[1])).replace(/^能不能/u, ''))) {
    const [left, right, extra] = listItems(balance[2]);
    if (left && right && extra === undefined && left !== right && !/[；：、或]/u.test(balance[2])) {
      return { kind: 'compare', left, right, axis: '如何' + balance[1] };
    }
  }
  // In spoken questions a comma often separates the two alternatives.
  // Require an explicit choice ending. “还是” on its own may mean “still”.
  const choice = text.match(/^(.{2,32}?)\s*还是\s*(.{2,32}?)(更合适|更好|好|更适合|更方便|更易读|更清楚|更合理|更省心)(?:呢|啊)?$/u);
  if (choice && !/还是|[、，,；：]|^(?:我|我们|如果|若|假如|虽然|其实|可能|目前|现在|这样|但|这个|感觉)/u.test(choice[1])
      && !/还是|[、，,；：]/u.test(choice[2])) {
    const left = choice[1].trim().replace(/^(?:应该是|应该|是)(?=.{2})/u, '').replace(/更?好$/u, '');
    const right = choice[2].trim();
    if (left.length >= 2 && right.length >= 2 && left !== right) {
      return { kind: 'compare', left, right, axis: '哪种' + choice[3] };
    }
  }
  const pair = text.match(/^(.+?)\s*(?:和|跟|与|相比于?|\s+vs\.?\s+)\s*(.+?)(?:之间|相比)?\s*(?:有(?:什么|哪些|何)|的|有什么样的)?(区别|差别|差异|不同|优劣|哪个好|哪个更.+|哪[个种]更适合.*|怎么选)$/iu);
  if (!pair) return;
  const [, left, right, axis] = pair;
  if (left === right || left.includes('、') || /[、，,。；]|和|跟|与/u.test(right)) return;
  return { kind: 'compare', left: left.trim(), right: right.trim(), axis };
}

// A long inventory is often too wide for a question branch. Preserve its
// actual members in order, never infer a group from an arbitrary sentence.
function listedSubjects(clauses: string[]) {
  const choosing = clauses.some(s => choice.test(s));
  for (const clause of clauses) {
    if (clause.length > 180 || !clause.includes('、') || /例如|比如|假设|如果|除了|不要|不含|不包括|没有/u.test(clause)) continue;
    // Only split short menus with an explicit inventory or choice cue.
    // A bare enumeration could be part of a condition or an exclusion.
    const menu = clause.match(/^(.+、.+)都(?:可以|能|可)(?:考虑|选|选择|接受)$/u)
      ?? (choosing ? clause.match(/^(?:可(?:以)?选(?:的有|项有)?|[^、]{1,10}?(?:有|分为|分(?=[A-Z0-9\s])))\s*[：:]?\s*(.+、.+)$/u) : null);
    const group = menu ?? clause.match(/^(?:分别是|分别为|包括|包含|有|手里有|现有|我们有|我有|主题是|内容是)[：:\s]*(.+)$/u)
      ?? clause.match(/^(?:我想|我需要|想要)?(?:在[^、]{1,15}?(?:里|上))?(?:临时)?(?:查一下|查询|查看|检查|了解|比较|对比)\s*(.+)$/u);
    if (!group) continue;
    const count = group[1].match(/(?:这|共|一共)?(\d+|[零一二三四五六七八九十百两]+)(?:个|种|类|组|项|门|节|场|次|处|座|家|本|套)[\p{Script=Han}]{0,5}$/u);
    const names = listItems(count ? group[1].slice(0, count.index) : group[1], true);
    if (names.length < (menu || choosing ? 3 : 4) || names.length > 16 || new Set(names).size !== names.length) continue;
    if (count) {
      const units = '零一二三四五六七八九';
      const spelled = names.length === 10 ? '十' : (names.length > 10 ? '十' : '') + units[names.length % 10];
      if (String(names.length) !== count[1] && spelled !== count[1]) continue;
    }
    if (names.every(s => /^[\p{L}\d][\p{L}\d -]{0,15}$/u.test(s)
      && !/怎么|什么|如何|哪些|需要|还是|分别|以及|等等|等$/u.test(s))) return names;
  }
}

export function questionMap(paragraphs: string[]): QuestionMap | undefined {
  // Keep question punctuation as a signal even when labels omit it.
  // A conditional follow-up can ask about any unit or subject.
  const partsWithEnd = paragraphs
    .filter(p => !/^(?:示例|例如|例子|举例|引用|原文)[：:]/u.test(p))
    .flatMap(line => line.match(/[^\n。！？?!；;]+[？?]?/gu) ?? [])
    .filter(s => s.replace(/[？?]$/u, '').trim());
  const sentences = partsWithEnd.map(s => s.replace(/[？?]$/u, '').trim());
  const clauses = sentences.flatMap(line => line.split(/[，,]/u)).map(s => s.trim().replace(request, ''))
    .filter(s => !isPresentationOnly(s));
  // “为什么 A，往往比 B 更…” is one comparison. Keep the qualifier
  // on the question axis, rather than asserting that A always wins.
  for (const sentence of sentences) {
    const why = sentence.match(/^(?:为什么|为何)([^，,；：]{2,35}?)[，,]?\s*((?:往往|通常|有时|反而|会|可以)*)比([^，,；：]{2,35}?)(更[^，,；：]{1,15})$/u);
    if (why && !/比如|比较|不比|假设|如果|例如|怎么|为什么|[<>]/u.test(why[1] + why[3])) {
      return { kind: 'compare', left: why[1].trim(), right: why[3].trim(), axis: '为何' + why[2] + why[4] };
    }
  }
  // A confirmed input and a missing input must both have explicit support.
  // Only the receiver is known. Never name an intermediate layer.
  for (const [i, clause] of clauses.entries()) {
    if (/^(?:不要|别|无需|禁止|不用)/u.test(clause)) continue;
    const incoming = clause.replace(questionWord, '').match(/^(.+?)\s*只(?:能|可以)?(?:收到|接收到?|拿到|读取到?|识别到?|获取到?|支持|接受|传入)(.+)$/u);
    if (!incoming) continue;
    const other = clauses[i + 1]?.replace(/^(?:但(?:是)?|可是|而|可)\s*/u, '');
    const blocked = other?.match(/^(.+?)(?:是?在|到了|经过)?(哪(?:一)?(?:层|步|个环节)|哪里|哪儿)(?:被|就|给|才)?.*(?:拦|挡|阻|丢|断|过滤|不见|没传|卡|失败)/u);
    const missing = blocked?.[1] ?? other?.match(/^(.+?)(?:却|还|一直)?(?:收不到|没收到|传不过去|传不进来|丢了|不见了|无法传入|被过滤掉了)$/u)?.[1];
    if (missing && missing.trim() !== incoming[2].trim()) return {
      kind: 'routes', receiver: incoming[1].trim(), received: incoming[2].trim(),
      missing: missing.trim(), unknown: blocked?.[2] ? '卡在' + blocked[2] : '哪里中断',
    };
  }
  for (const [i, clause] of clauses.entries()) {
    if (/^(?:不要|别|不需要|无需|禁止|不用)/u.test(clause)) continue;
    // A list of peers belongs on independent branches. A two-pan
    // balance would place all but the last option on the same side.
    const group = clause.match(/^(.+?)(?:之间|相比)?(?:(?:大概|分别)?(?:有什么|有哪些|有何)|的)?(?:区别|差别|差异|不同|优缺点|优劣|怎么选|哪个好)$/u);
    if (group && group[1].includes('、') && !/^(?:如果|假设|为什么|例如|别|不|我|想|准备|从|如何|怎么|主要|关心|考虑|在)/u.test(group[1])) {
      // Two lists joined by 的 name the alternatives and the axes.
      // Do not let the final subject swallow the first criterion.
      const inline = group[1].match(/^([^的]+、[^的]+)的([^的]+、[^的]+)$/u);
      const subjects = listItems((inline?.[1] ?? group[1]).replace(/^[^\d、]+?(?<!小)时\s*(?=\d)/u, ''));
      if (subjects.length >= 3 && subjects.length <= 5 && new Set(subjects).size === subjects.length &&
        subjects.every(name => name && name.length <= 24 && !/[：:；<>]|还是|想要|希望|哪些|什么/u.test(name))) {
        const fields = clauses[i + 1]?.match(/^(?:(?:我|我们)?(?:主要|特别|更|最)?(?:关心|关注|在意|考虑|想看|看重|想了解)|从)(.+?)(?:这几个方面|来看|来比较|等方面)?$/u);
        const items = inline ? listItems(inline[2]) : fields ? listItems(fields[1]) : [];
        const criteria = items.length >= 2 && items.length <= 5 && new Set(items).size === items.length &&
          items.every(s => s && s.length <= 16 && !/[<>：:]|如何|怎么|还是|什么/u.test(s)) ? items : [];
        return { kind: 'options', subjects, criteria };
      }
    }
    // A secondary comparison should not replace an independent question
    // about origin, behaviour or diagnosis on the opening page.
    if (emphasis.test(clause) && clauses.slice(0, i).some(s => /怎么|如何|为什么|哪些|什么|哪里|哪儿/u.test(s))) continue;
    const subject = clause.replace(emphasis, '');
    const pair = comparison(subject) || (/^(?:哪(?:个|种)|还是)/u.test(clauses[i + 1] || '') && comparison(subject + clauses[i + 1]));
    if (pair) return pair;
    const verify = clause.match(/^(.+?)(?:的问题|问题)?(?:是否(?:已(?:经)?)?)?(修好|修复|解决|恢复|处理好)(?:了吗|了没|没有|了吗呀|了么|了嘛)$/u);
    if (verify) {
      const before = clauses[i - 1];
      const context = before && /(?:后|之后|以来)$/u.test(before) ? before : '';
      return { kind: 'verify', context, subject: verify[1].trim(), test: verify[2] + '了吗' };
    }
    const change = clause.match(/^(?:(?:怎么|如何|怎样)\s*)?(?:把|将|从)(.+?)(?:整理成|剪成|制作成|做成|画成|绘制成|汇总成|压缩成|变成|改为|改成|换成|转换为|转换成|转成|转为|迁移到|替换成|切换到|升级到|导出为)(.+)$/u);
    if (change && !/不要|不能|不想|不需要|禁止|无需/u.test(clause) && change[1].trim() && change[2].trim()) return { kind: 'change', from: change[1].trim(), to: change[2].trim() };
    const sequence = clause.match(/(?:按照?|依照)(.+?)(?:的)?(?:先后)?顺序/u);
    const series = sequence?.[1] ?? clause.replace(/的(?:流程|路径|链路)$/u, '');
    const stages = series.split(sequence ? /、|→|->|⟶/u : /→|->|⟶/u).map(s => s.trim());
    if (stages.length > 1 && stages.every(Boolean) && !stages.some(hasSplitQuote) && !/箭头\s*(?:→|->|⟶)\s*(?:开头|起头|作为|标注|表示|分隔)/u.test(series)) {
      const goal = sentences.join(' ').match(/最早(?:全部)?(?:交付|完成|结束|完工)|最短(?:用时|时间|耗时|工期)/u)?.[0];
      return goal ? { kind: 'schedule', stages, goal } : { kind: 'chain', stages };
    }
  }
  // An observed discrepancy has two sides. Preserve the user's words
  // (including qualifiers and negation), and never assert a causal link.
  if (sentences.length === 1 && !/[<>]|https?:|比如|假设|假如|举例|如果|除非|要是|[“”「」]/u.test(sentences[0])) {
    const parts = sentences[0].split(/[，,]/u).map(s => s.trim());
    if (parts.length === 2 && parts.every(s => s.length >= 3 && s.length <= 36)) {
      const [left, right] = parts;
      if ((/明明|本来|原本|已经|没(?:有)?|一直/u.test(left) && /为什么|为何|怎么|反而|却/u.test(right))
        || /^(?:为什么|为何)/u.test(left) && /反而|却|但是|竟然/u.test(right)) {
        return { kind: 'puzzle', left, right };
      }
    }
  }
  // A short observation with commas still belongs to one why-question.
  // Keep its clauses together so the symptom does not lose context.
  if (sentences.length === 1 && clauses.length > 1 && sentences[0].length <= 58
      && /为什么|为何/u.test(sentences[0]) && !/[<>]|https?:|举例|假如|假设/u.test(sentences[0])) {
    const symptom = sentences[0].replace(/为什么|为何/u, '').trim();
    if (symptom) return { kind: 'cause', symptom };
  }
  if (clauses.length === 1) {
    const why = clauses[0].match(/^(.+?)(?:为什么|为何)(.+)$|^(?:为什么|为何)(.+)$/u);
    if (why) return { kind: 'cause', symptom: (why[3] || (why[1] + why[2])).trim() };
  }
  // For an open-ended brief, group the author's explicit concerns, never
  // propose an answer. Keep negations and conditions attached to the text.
  const groups = clauses.map(namedCases).filter(g => g !== undefined);
  if (groups.length === 1 && !clauses.some(c => /^(?:若|当|如果|假如|仅当|除非|不要|别|禁止)/u.test(c)))
    return { kind: 'focus', points: groups[0] };
  if (clauses.length < 2 || sentences.length > 12) return;
  // Keep a detached time or condition with the clause it qualifies.
  // An overlong pair is safer to omit than an unconditional prohibition.
  const qualifier = /(?:一开始|最开始|刚开始|起初|初期|开场|前期|后期|第一阶段|阶段中|期间|过程中|结束后|完成后|输出后|之前|之后|以前|以后|的时候)$|^(?:仅当|只有在|如果|假如|万一|即使|除非|只要|若)/u;
  const subjects = listedSubjects(clauses);
  const diagramRequested = sentences.some(s => /流程图|实体关系图|ER\s*图/iu.test(s));
  const picks: { label: string; priority: number; first: boolean; line: number; index: number }[] = [];
  let question: string | undefined;
  for (const [line, sentence] of sentences.entries()) {
    if (isPresentationOnly(sentence)) continue;
    if (/[<>{}|\[\]`]|https?:\/\/|示例|例如|引用|假设|原文[：:]/u.test(sentence)) continue;
    // A follow-up with its own condition is a whole question. Never
    // turn its premise and request into two independent branches.
    const paired = /(?:为什么|为何|怎么|明明|本来).+[，,][^，,]*(?:反而|却|竟然|但是|为什么|为何|怎么还)/u.test(sentence);
    const asked = /[？?]$/u.test(partsWithEnd[line]);
    const conditional = /^(?:当.+时|如果|若|假如|要是|万一|即使|除非|只有在|仅当|[^，,]{1,20}(?:时|期间|过程中)(?:还要|还得|还需|也要))/u.test(sentence)
      && /[，,]/u.test(sentence) && (asked || /[，,].*(?:怎么|如何|怎样|能否|是否|为什么|什么|哪里|哪[个种些几]|多少|多久|多长|多大|几[天次份个]|[吗么呢]$)/u.test(sentence));
    if (sentences.length > 1 && (paired && sentence.length <= 48 || conditional)) {
      if (sentence.length <= 64) picks.push({ label: sentence, priority: 2, first: true, line, index: 0 });
      continue;
    }
    const parts: string[] = [];
    let start = 0;
    for (const split of sentence.matchAll(/[，,]/gu)) {
      if (split[0] === ',' && /\d/u.test(sentence[split.index - 1]) && /^\d{3}(?!\d)/u.test(sentence.slice(split.index + 1))) continue;
      const clause = sentence.slice(start, split.index).trim();
      // A short final question often points back to a list of settings
      // before the comma. Treat that list and its question as one branch
      // so the branch budget cannot drop the independent variable.
      const rest = sentence.slice(split.index + 1).trim();
      // A long inventory gets its own row. Don't consume the separate
      // question following it when we remove the inventory from the labels.
      const inventory = subjects?.every(name => clause.includes(name));
      if (!inventory && asked && sentence.length - start <= 72 && !/[，,]/u.test(rest)
        && (questionQuantities(clause).length >= 2 ||
          /^(?:怎么|如何|哪|怎样|为什么|能否|是否)/u.test(rest) && !/^(?:请|麻烦|帮我)/u.test(clause))) continue;
      if (qualifier.test(clause) || /^(?:(?:差别|差异|区别|有用|有效果|值得|可行|靠谱)[^，,]{0,5}[吗么呢]|有(?:什么|哪些|何)(?:差别|差异|区别|不同)[呢吗]?)$/u.test(sentence.slice(split.index + 1).trim())) continue;
      if (clause) parts.push(clause);
      start = split.index + 1;
    }
    const last = sentence.slice(start).trim();
    if (last) parts.push(last);
    if (asked && parts.length === 1 && sentence.length <= 64 && /^(?:如果|假如|要是|若)/u.test(sentence)) {
      picks.push({ label: sentence, priority: 3, first: true, line, index: 0 });
      continue;
    }
    if (!parts.length || /^(?:如果|假如|即使|除非|因为|由于|例如|若)/u.test(parts[0])) continue;
    // A follow-up like “这几种情况” needs the observations it refers to.
    // Keep contrasting reports together, including successful outcomes.
    const reports = parts.filter(p => observation.test(p)).length >= 2;
    const preferences = parts.filter(p => preference.test(p)).length >= 2;
    const candidates = parts.map((p, index) => {
      if (isPresentationOnly(p)) return;
      // Keep a verbatim span. Generic requests to "think about it" do
      // not outweigh the concrete subject, constraints or success criteria.
      const label = p.replace(/^(?:(?:不过|然后|还有|其次|另外|并且|甚至|但是)|(?:就)?我(?:想问|觉得|感觉|想知道))+/u, '')
        .replace(/^(?:我们|你们|你|我)?(?:想知道|希望|可以|想要|应该|最好)?(?=怎么|如何|怎样|为什么)/u, '')
        .replace(/^(?:(?:我们|我的|我们的)?(?:目标|重点|核心|最重要的|最主要的|关键)(?:还是|就是|在于|是))/u, '');
      // A list already has its own row. Reserve the question branches for
      // the actual request, including a longer question about the whole set.
      if (subjects?.every(name => label.includes(name))) return;
      // Use a direct choice as the title of the whole menu. It should
      // not compete with the preferences and constraints for a branch.
      if (subjects && !question && label.length <= 22 && choice.test(label)
        && !/不要|不想|禁止|除非|如果|万一|假如|要是|只有|仅当/u.test(label)) {
        question = label;
        return;
      }
      const explicitQuestion = asked && index === parts.length - 1 && /怎么|如何|怎样|什么|哪些|能否|是否|为何|为什么/u.test(label);
      const measured = label.length <= 72 && questionQuantities(label).length > 0;
      if (label.length < 3 || label.length > (measured ? 72 : explicitQuestion ? 48 : 32) || /^(?:没事|好的|你好|懂我|这个|这种|这套|这样|你先看看|你需要|你也需要|我们这)|考虑考虑|好好想|等等[吧吗呢]?$/u.test(label)) return;
      const priority = /流程图|实体关系图|ER\s*图|最主要的|最重要的|核心目标|排除|禁止|不能|不要调用|不得|仅当/iu.test(p) ? 4
        : quantityLimit.test(p) ? 3
        : /只用|只需|只要|仅用|就用|(?:只有|仅有|只剩)[一二两三四五六七八九十半\d]|不能|不要|必须|至少|最多|限定|限制|节省|省\s*token|不超过|不低于|一致|一样|兼容|稳定|准确|可靠/iu.test(label) ? 3
        : /怎么|如何|怎样|什么|为何|为什么|哪里|能否|是否|(?:选|用|买|坐|住|去).+还是.+|目标|重点|核心|关键|最主要|最重要|从.+到|应该|希望|需要|优先|实测|验证|自定义|自行|自主|自研|自己决定|的(?:方向|风格|样式|成本|范围|边界|约束|定位)$/u.test(p) ? 2
        : /多少|多久|多长|多大|几[天次份个]|[吗么呢]$|够不够|能不能/u.test(label) || (asked && index === parts.length - 1 && measured) ? 2
        : measured || explicitQuestion || choice.test(label) || (diagramRequested && index > 0 && !/^(?:请|帮我|麻烦|直接|只需|不用|不要|尽量)/u.test(label)) || (reports && observation.test(p)) ||
          (preferences && preference.test(p)) ||
          /^(?:请)?(?:列出|指出|标出|说明|解释|梳理|总结|列举|列一下|给出).{2,}/u.test(label)
          ? 2 : index === 0 ? 1 : 0;
      return { label, index, priority, measured };
    // One spoken sentence can contain several requests separated only by
    // commas. In that case require two explicit signals, not a lead-in.
    }).filter(c => c !== undefined).filter(c => c.priority >= (sentences.length === 1 ? 2 : 1));
    // Don't use a whole branch for a request to calculate when the
    // same sentence contains the actual comparison or question.
    const measured = candidates.filter(c => c.measured).length;
    const limit = reports || preferences || diagramRequested ? 5 : parts.length > 4 ? 4 : 2;
    const chosen = candidates.sort((a, b) => b.priority - a.priority).slice(0, Math.max(limit, measured));
    chosen.forEach((entry, i) => picks.push({ ...entry, first: i === 0 || entry.measured || (preferences && preference.test(entry.label)), line }));
  }
  // Represent each part of a long question before filling spare branches.
  // Keep the original reading order even when the question has >5 concerns.
  picks.sort((a, b) => Number(b.first) - Number(a.first) || b.priority - a.priority);
  const concerns = picks.filter(p => p.priority >= 2 || /\d/u.test(p.label)
    || !/^(?:请|麻烦|帮我|先|用|在).{0,24}(?:算一下|算一算|计算一下|算算|帮我算)$/u.test(p.label));
  const unique = new Set<string>();
  const points = (concerns.length >= 2 ? concerns : picks).filter(({ label }) => {
    // A literal noun and "how to …" with that same noun are one
    // concern. Never strip negation or a substantive modifier.
    const subject = label.replace(/^(?:怎么|如何|怎样)(?:进行|实现|做到|做)?/u, '');
    if (unique.has(subject)) return false;
    unique.add(subject);
    return true;
  }).slice(0, 5).sort((a, b) => a.line - b.line || a.index - b.index).map(p => p.label);
  if (subjects && points.length) return { kind: 'focus', points, subjects, question };
  if (subjects && question) return { kind: 'focus', points: [question], subjects };
  if (points.length >= 2) return { kind: 'focus', points };
}
