import { widthEm } from 'weave-cast';

type Relation = {
  view: 'cause' | 'contrast' | 'choice';
  nodes: Array<{ label: string; detail?: string }>;
};

// Only consume the whole statement. In particular, do not turn the example
// in “有人说 …，但还没有证据” into a directed arrow.
const reported = /据说|听说|据称|认为|指出|宣称|声称|提到|怀疑|质疑|否认|反驳|有人|说法|传言|传闻|[他她谁我]说|原文|引述|引用|仅供|举例|示例|例子|例如|比如/u;
const revision = /作废|撤回|撤销|更正|纠正|修正|有误|错误地|误以为|纠错|收回/u;
const uncertain = /是不是|能否|是否|难道|莫非|为何|为什么|谁能|怎么|如何|吗|呢|吧|可能|或许|也许|大概|大约|大概率|恐怕|疑似|似乎|未必|猜测|看来|据推|推测|尚待|待确认|待验证|待查|待定/u;
const hypothetical = /假设|假如|假定|设想|预计|预期|估计|估算|计划|打算|准备|暂定|希望|差一?点|险些|几乎|本应|本来|将要|未来|即将|好像|大约|没准|也说不定/u;
// A change *already made* can target a future date. Keep the date verbatim
// on paper, but never infer an outcome from a forthcoming event.
const future = /(?<!(?:改|调整|推迟|提前|延期|延后|挪|定|改签)(?:到|在)了)(?:明天|下周|下个月|明年|后天|下星期)/u;
const conditional = /如果|若|只要|一旦|即使|即便|除非|万一|倘若|否则|假使|要是|前提|取决于/u;
const atom = /^[\p{L}\d_][\p{L}\d ._+%/-]*(?:\(\))?$/u;
const readable = (text: string, width: number) => atom.test(text) && widthEm(text) <= width;
const clauseBoundary = /\s*[，,。；;\n]\s*/u;

// A negative event (“没带伞”) is distinct from negating the link
// (“没导致”). Reject modifiers on the link, not all negative words.
const denial = /不是|并非|并不|不能说|不代表|无关|否定|不成立|证据|证实|证明|表明|表示|说明|不一定|确认|确定|不太|未发现|尚无|误判|误解|误会|间接|复现|排除/u;
const preventive = /避免|防止|防范|担心|以免|小心|为了|试图|别让|不要|切勿|预防|防护|防御/u;
const modal = /应该|应当|需要|建议|推荐|请(?!求)|可以|足以|往往|容易|通常|偶尔|有时|总是|或|还是|(?<![开机学社协体理])会(?!议)|将(?!军)|才能/u;
const forward = /(?:从而|进而|继而|直接|最终|又)?(?:导致|引发|造成|致使|引起)了?|所以|因此|因而|从而/u;
const remainingLink = /因为|由于|原因|之所以|源于|缘于|结果是|因果|所致|进而|继而|分别|依次/u;
const qualifier = /(?:不|没|未|非|无|没有|未曾|不曾|难以|不能|不能够|能够|无法|可|会|将|很难|必然|不至于|不应|不该|有望|才|易)$/u;
const vague = /^(?:这|那|它|这样|那样|这个|那个|这件事|这次|其实|主要|根本|结果|事实|问题|他|她|我|我们)(?:就|都|正|也|主要)?$/u;
const compelled = /^(?:[我你他她它]们?|大家)?(?:只好|不得不|被迫)(?!说|承认|提到|指出|考虑).+/u;

function causal(labels: string[]): Relation | undefined {
  labels = labels.map(label => label.trim());
  if (labels.length < 2 || labels.length > 3 || new Set(labels).size !== labels.length) return;
  if (labels.some(label => !readable(label, 24) || forward.test(label) || remainingLink.test(label)
    || qualifier.test(label) || vague.test(label)
    || /^(?:但|而|可是|不过|且|并且|也|只有|反而|然而|同时|故意|的)|[的和与或]$/u.test(label))) return;
  return { view: 'cause', nodes: labels.map(label => ({ label })) };
}

function cause(line: string): Relation | undefined {
  if (denial.test(line) || preventive.test(line) || modal.test(line)) return;
  const reverse = line.match(/^(?:之所以)?(.+?)(?:\s*[，,。；;\n]\s*这?)?(?:是因为|是由于|的(?:根本|主要)?原因(?:是|在于)|源于|缘于|[，,。；;\n]\s*(?:因为|原因是))(.+)$/u)
    || line.match(/^(.+?)(?:是)?由(.+?)(?:引起|造成|导致)的?$/u);
  if (reverse) return causal([reverse[2], reverse[1]]);

  const lead = line.match(/^(?:正?因为|由于)/u)?.[0] ?? '';
  const clauses = line.slice(lead.length).split(clauseBoundary);
  // “只好” explicitly ties the action to the constraint. Keep the actor
  // and the modality. A bare “然后” or “只” cannot supply that link.
  if (clauses.length === 2 && /[，,]/u.test(line) && compelled.test(clauses[1])) return causal(clauses);
  const labels: string[] = [];
  for (let i = 0; i < clauses.length; i++) {
    const parts = clauses[i].split(forward);
    if (!i) {
      labels.push(...parts);
    } else if (parts.length === 2 && (!parts[0] || parts[0].trim() === labels.at(-1)?.trim())) {
      // “因此，…” may give the connector a clause of its own.
      const effect = parts[1] || clauses[++i];
      if (!effect) return;
      labels.push(effect);
    } else if (lead && i === 1 && labels.length === 1 && parts.length === 1 && /[，,]/u.test(line)) {
      labels.push(clauses[i]);
    } else return;
  }
  return causal(labels);
}

type Row = { label: string; detail: string };
function pair(view: 'contrast' | 'choice', a?: Row, b?: Row): Relation | undefined {
  if (!a || !b || a.label === b.label || a.detail === b.detail) return;
  if ([a, b].some(n => !readable(n.label, 15) || !readable(n.detail, 24))) return;
  return { view, nodes: [a, b] };
}

const preference = /^(?:更|不)?(?:想|愿意|在意|喜欢|看重|重视|注重|追求|懒得|怕|嫌|偏好)/u;
function option(clause: string, informal = false): Row | undefined {
  const parts = informal ? clause.match(/^(.+?)就(?!是|算|能|要|会)(.+)$/u)
    : clause.match(/^(?:如果|若(?!干)|要是)\s*(.+?)(?:\s*[，,]\s*(?:就|则)?|就|则)\s*(.+)$/u);
  const other = clause.match(/^否则[，,]?\s*(.+)$/u);
  const label = parts?.[1]?.trim() ?? '否则';
  const detail = (parts?.[2] ?? other?.[1])?.trim();
  if (!detail || conditional.test(detail) || (parts && conditional.test(label))) return;
  if (/^(?:就|则|否则|选择?|用|使用|考虑|采用|推荐|建议|优先|改用|乘坐|请|直接|执行|打开|关闭|返回|走|买)$/u.test(detail)) return;
  return { label, detail };
}

function choice(text: string) {
  if (/^(?:如果|若(?!干)|要是)/u.test(text)) {
    const rows = text.split(/\s*[，,；;。\n]\s*(?=如果|若(?!干)|要是|否则)/u);
    if (rows.length === 2) return pair('choice', option(rows[0]), option(rows[1]));
    return;
  }
  // Repeated preferences connected by 就 can express a choice without an
  // explicit 如果. Two unrelated chronological actions cannot.
  const rows = text.split(clauseBoundary);
  if (rows.length === 2 && rows.every(row => preference.test(row))) {
    return pair('choice', option(rows[0], true), option(rows[1], true));
  }
}

const property = /支持|适合|适用|用于|保留|保存|存储|缓存|提供|使用|采用|依赖|允许|需要|强调|关注|侧重|擅长|要求|表示|代表|面向|属于|偏向|包含|显示|展示|批注|标注|检索|搜索|备份到|导入|导出|触发于|由(?=.{1,12}(?:触发|管理|控制|发起|负责|决定)$)|接收|接受|接入|读取|处理|返回|是/u;
const modifiers = /(?:直接|单独|同时|不再|不必|不能|尚未|仍然|原来|目前|已经|只会|只能|不会|无需|没有|无法|可以|主要|仅仅|更|只|仅|还|仍|不|未|已|也|(?<![智功性技动电产])能|(?<![许认])可){1,3}$/u;
function comparisonRow(clause: string): Row | undefined {
  const keyed = clause.split(/\s*[：:]\s*/u);
  if (keyed.length === 2) return { label: keyed[0], detail: keyed[1] };
  const means = clause.match(/^(.+?)((?:依靠|借助|依托|(?<![可紧停倚])靠).+)$/u);
  if (means) return { label: means[1].trim(), detail: means[2].trim() };
  const predicate = clause.match(property);
  if (!predicate?.index) return;
  const noun = clause.slice(0, predicate.index).trim();
  // Keep “尚未支持” and “还可以保存” together. An absent modifier can
  // reverse the claim conveyed by the illustration.
  const label = noun.replace(modifiers, '').trim();
  return { label, detail: clause.slice(label.length).trim() };
}

const heading = /^(?:结论|原因|目的|步骤|条件|结果|说明|注意|风险|问题|建议|例外|限制|状态|数据|现象|影响|前提|补充|提示|参考|备注|时间|操作|验证|解决方案|下一步|进度)$/u;
const standalone = /^(?:通过|失败|未通过|完成|进行中|已完成|待确认|待验证|则|只|仅|还|更|是)$|^(?:为|是|共|总计|约)?\s*\d/u;
function contrast(line: string): Relation | undefined {
  const clauses = line.split(clauseBoundary);
  if (clauses.length !== 2 || /负责|分别|依次|而且|而是|然后|随后|接着|将会|建议|推荐/u.test(line)) return;
  const [left, right] = clauses;
  const second = right.replace(/^(?:而|但(?:是)?)\s*/u, '');
  // A reference to the previous clause is not a second independent subject.
  if (/^(?:前者|后者|二者|两者|这(?:个|种|些)|那(?:个|种|些)|它)(?:才|也|就|都|是|指|更|则)/u.test(second)) return;
  const [firstAspect, secondAspect] = [left, second].map(s =>
    s.match(/^(.+?)的(好处|优点|缺点|优势|局限|不足|难点|重点|侧重点)(?:是|在于)(.+)$/u));
  if (firstAspect && secondAspect && firstAspect[2] === secondAspect[2]) {
    // Retain the aspect in each detail so a disadvantage cannot silently
    // become a recommendation.
    const side = (m: RegExpMatchArray) => ({ label: m[1].trim(), detail: m[0].slice(m[1].length + 1) });
    return pair('contrast', side(firstAspect), side(secondAspect));
  }
  // Paired capabilities need both a shared category and an explicit
  // difference in scope. Do not treat every comma as a comparison.
  const [firstScope, secondScope] = [left, second].map(s =>
    s.match(/^(.{2,15}?)(只能|只可|可以|必须|无需|不必|不能)(.+)$/u));
  if (firstScope && secondScope && firstScope[1].at(-1) === secondScope[1].at(-1)
    && firstScope[2] !== secondScope[2] && /[，,；;]/u.test(line)) {
    const side = (m: RegExpMatchArray) => ({ label: m[1].trim(), detail: m[2] + m[3] });
    return pair('contrast', side(firstScope), side(secondScope));
  }
  const a = comparisonRow(left);
  const fields = second.split(/(?<![规原准守细通总法条])则/u);
  if (fields.length > 2) return;
  const b = fields.length === 2 ? { label: fields[0].trim(), detail: fields[1].trim() } : comparisonRow(second);
  if (!a || !b || [a, b].some(n => heading.test(n.label) || standalone.test(n.detail)
    || /[未没不]$/u.test(n.label)
    || (!/(?:批注|标注|检索|搜索|导入|导出)$/u.test(n.detail) && !n.detail.replace(property, '').replace(modifiers, '')))) return;

  // Independent sentences need a contrastive marker. A semicolon also
  // pairs parallel predicates or explicitly keyed alternatives.
  if (right === second && fields.length === 1) {
    const keyed = /[：:]/u.test(left) && /[：:]/u.test(right);
    const verb = a.detail.match(property)?.[0];
    const parallel = (verb && verb === b.detail.match(property)?.[0]) || a.label.at(-1) === b.label.at(-1);
    // Explicitly named sides with parallel nouns can be written as
    // separate sentences. Plain adjacent statements remain independent.
    const pairedNames = keyed && parallel && a.label.length > 1 && b.label.length > 1;
    if (!pairedNames && (!/[；;]/u.test(line) || (!keyed && !parallel))) return;
  }
  return pair('contrast', a, b);
}

export function readRelation(line: string): Relation | undefined {
  if (!line || line.length > 220 || /[?？!！…<>→⟶|\x60“”「」"'{}\[\]]|\.{2}|\n\s*\n|https?:\/\//iu.test(line)) return;
  const text = line.trim().replace(/[。；;.]$/u, '').trim().replace(/^(?:建议|选择建议|选型建议)[：:]\s*(?=如果|若|要是)/u, '');
  if (reported.test(text) || revision.test(text) || uncertain.test(text) || hypothetical.test(text) || future.test(text)) return;
  if (/^(?:如果|若|要是)/u.test(text) || preference.test(text)) return choice(text);
  if (conditional.test(text)) return;
  if (forward.test(text) || remainingLink.test(text) || /只好|不得不|被迫/u.test(text)) return cause(text);
  return contrast(text);
}
