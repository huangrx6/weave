import { widthEm } from 'weave-cast';

const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });

// Splitting a flow must never leave a quotation open at either end
// of a node, including an arrow used only as a formatting example.
export function hasSplitQuote(s: string) {
  return /[“”「」『』"]/u.test(s.replace(/“[^“”]+”|「[^「」]+」|『[^『』]+』|"[^"]+"/gu, ''));
}

// ICU can attach the opening quote after a full stop to the previous
// sentence. Move the boundary, without dropping or duplicating the quote.
export function publicSentences(text: string) {
  const parts: string[] = [];
  let start = 0;
  for (const { index, segment } of sentences.segment(text)) {
    let end = index + segment.length;
    if (end < text.length && /[。！？][“‘「『《]$/u.test(segment)) end--;
    const part = text.slice(start, end).trim();
    if (part) parts.push(part);
    start = end;
  }
  return parts;
}

// These readers operate on ONE completed, public sentence. Return only
// verbatim fields. The host keeps the source range and validates chart scales.
const label = /^[\p{L}\d][\p{L}\d _.-]{0,24}$/u;
const intent = /假如|如果|假设|假定|若|一旦|只要|设想|准备|希望|目标|预计|估计|预期|计划|待办|建议|打算|争取|尚需|拟将|应该|需要|暂定|将要|如何|为什么|怎么|请(?!求)|^(?:我会|将会|会先|先让|拟|需|想要|别)/u;
const doubt = /[?？或吗呢吧]|待定|待查|待确认|待验证|待核|待测|可能|大概|大概率|概率较|有望|据说|估算|推测|猜测|似乎|也许|疑似|尝试|能否|能不能|应当/u;
const exclusion = /[没未不无非否]|失败|错误|取消|撤回|作废|仅供|示例|例如|比如|举例|原文|引用|\b(?:if|not|no|may|might|could|would|example|expected|estimate|target|plan|failed|pending)\b/iu;
export function uncertain(text: string) {
  return intent.test(text) || doubt.test(text) || exclusion.test(text);
}

// “1, 2, 3” can enumerate independent causes of the same symptom.
// Keep uncertainty in the heading. Don't turn a diagnostic procedure
// or a timeline into a set of causes just because it mentions a fault.
export function reasonCaption(text: string) {
  const title = text.trim().replace(/[：:？?]$/u, '');
  if (!title || title.length > 48 ||
    /[。！；\n]|依次|顺序|步骤|阶段|先后|流程|先看|逐步|示例|举例|假设|如何|怎么做|排查|排除|修复|解决|处理方法|预防|建议|方案|对策|撤回|作废|更正/u.test(title)) return false;
  return /(?:造成|导致|引发|触发|产生|出现).{0,25}(?:环节|场景|情况|地方|位置|路径|途径|方式|节点|条件)$/u.test(title)
    || /(?:原因|成因|诱因|根因|触发点|影响因素|故障点|出错点|风险点|出错的环节|可能性)(?:有(?:哪些|什么)|如下|包括|分析|在(?:哪|哪里)|有以下.{1,4})?$/u.test(title)
    || /^(?:[一二三四五六七八九十\d]+[.、．]\s*)?(?:为什么|为何).{2,36}$/u.test(title);
}

// Numbers in a list can name independent explanations. Only use a
// local, explicit caption, never a keyword in the surrounding paragraph.
export function parallelCaption(text: string) {
  if (reasonCaption(text)) return true;
  const title = text.trim().replace(/[：:？?]$/u, '');
  if (title.length > 32 || /[。！？?；：\n]|依次|顺序|步骤|阶段|先后|流程|先看|逐步|示例|举例|假设|如何|怎么|排查|排除/u.test(title)) return false;
  if (/^.{0,18}(?:注意事项|易错点)[（(][^()（）]+[）)]$/u.test(title)) return true;
  return /为什么|为何|条件(?:同时|都|一起)?(?:满足|成立)$/u.test(title)
    || /(?:注意事项|注意点|温馨提醒|常见错误|常见问题|易错点|原因|因素|机制|选项|理由|可能性|特点|区别|风险|误区|优缺点|优点|缺点|差异|办法|方法|方面|角度|维度|条件)(?:主要)?(?:包括|如下|有|有以下[一二两三四五六七八九十\d]+[种项个条点类])?$/u.test(title);
}

function field(text: string) {
  return label.test(text) && widthEm(text) <= 13 && !uncertain(text);
}

// Split conjunctions as words, not characters inside 呼和浩特, 和平 or 参与.
// Slice the source so names, spaces and decimal precision survive intact.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
export function listItems(text: string, inventory = false) {
  if (!/[和与及]/u.test(text)) return text.split('、').map(v => v.trim());
  const items: string[] = [];
  let start = 0;
  for (const { segment, index } of words.segment(text)) {
    // In a long enumeration ICU may read the final conjunction and the
    // first character of the next word as one token (e.g. 和音 + 频).
    // Require a whole word on the right or a repeated subject prefix
    // when the tokenizer also splits that subject into single characters.
    // Two earlier items plus the pair at the end make four subjects.
    const joined = inventory && items.length >= 2 && index - start >= 2 &&
      segment.length === 2 && segment.startsWith('和') && !text.includes('、', index) &&
      ((words.segment(text.slice(index + 1)).containing(0)?.segment.length ?? 0) >= 2 ||
        (index - start > 2 && text.length - index > 3 && text.startsWith(text.slice(start, start + 2), index + 1)));
    if (!joined && !/^(?:、|和|与|及|以及)$/u.test(segment)) continue;
    items.push(text.slice(start, index).trim());
    start = index + (joined ? 1 : segment.length);
  }
  items.push(text.slice(start).trim());
  return items;
}

function path(title: string, labels: string[]) {
  labels = labels.map(v => v.trim());
  title = title.trim().replace(/(?:已经|已|先)$/u, '');
  if (labels.length < 2 || labels.length > 4 || new Set(labels).size !== labels.length) return;
  // Ambiguous handoffs, alternatives and omitted steps stay in the prose.
  if ([title, ...labels].some(v => !field(v) || listItems(v).length > 1
    || /随后|然后|再由|转发|发往|送往|经过|分别|到达|之后|之前|直到|^(?:我|我们)$|[会应想拟将]$/u.test(v))) return;
  return { title, labels };
}

function handoff(clause: string) {
  const parts = clause.split(/(?:再)?(?:转发给|转发到|转交给|提交给|提交到|发给|发送到|发送给|发送至|传给|交给|传到|写入|送到|上传到)/u);
  if (parts.length !== 2) return;
  const fields = parts[0].split(/(?:先|再)?(?:把|将)/u);
  if (fields.length > 2) return;
  return { from: fields[0].trim(), subject: fields[1]?.trim(), to: parts[1].trim() };
}

const rangeEnd = /^(?:\d+(?:\.\d+)?|[零〇一二三四五六七八九十两]+[年月日天号点时]|[上下本今去明前后昨当这]个?(?:天|日|周|月|年|季度)|早上|上午|中午|下午|晚上|凌晨|周末|年初|年底|月初|月底|现在)$/u;

export function transfer(line: string) {
  // Numeric changes and calendar ranges also contain 从…到. They must
  // never become routes, especially if a measurement failed validation.
  if (/\d+(?:\.\d+)?\s*(?:%|s\b|ms\b|秒|毫秒|分钟|[KMG]B\b|个|次|项|天|月|年|点)|(?:周|星期)[一二三四五六日天]/u.test(line)) return;
  // "依次" supplies direction. A list alone says nothing about order.
  const ordered = line.match(/^(.+?)依次(?:经过|通过|进入|经历|流经)(.+)$/u);
  if (ordered) return path(ordered[1], listItems(ordered[2]));
  // Require both endpoints. Do not infer a destination from "经过" alone.
  const [origin, verb, to, more] = line.split(/[，,]?\s*(?:最终|最后|再)?(到达|抵达|流向|流入|传到|发送到|发送至|发往|转发到|转发给|送达|进入|到)/u);
  const via = origin.match(/^([^，,]+?)[从由](.+)$/u);
  if (via && to && more === undefined) {
    const [start, middle, extra] = via[2].split(/[，,]?\s*经(?:过|由)?/u);
    if (extra !== undefined) return;
    // 到 on its own can just mean a range (e.g. 活动从今天到周末).
    if (verb === '到' && !middle && !/(?:出发|发出)$/u.test(start.trim())) {
      if (!/(?:请求|消息|日志|信号|数据|文件|表单|报文|响应|图片|文档|邮件|附件)$/u.test(via[1])
        || /[取查读收找获得拿抓]$/u.test(start.trim()) || rangeEnd.test(start.trim()) || rangeEnd.test(to.trim())) return;
    }
    const from = start.trim().replace(/(?:出发|发出)$/u, '');
    return path(via[1], middle ? [from, middle.trim().replace(/后$/u, ''), to] : [from, to]);
  }

  const clauses = line.split(/[,，]/u);
  if (clauses.length > 3) return;
  const first = handoff(clauses[0]);
  if (!first?.subject) return;
  const places = [first.from, first.to];
  for (const clause of clauses.slice(1)) {
    const next = handoff(clause.trim().replace(/^(?:随后|然后|最后|再)?由/u, ''));
    // Only a repeated recipient can relay the same object implicitly.
    if (!next || next.from !== places.at(-1) || (next.subject !== undefined && next.subject !== first.subject)) return;
    places.push(next.to);
  }
  return path(first.subject, places);
}

const outcomes = new Map([
  ['完成', 'completed'], ['通过', 'passed'], ['未通过', 'failed'], ['失败', 'failed'],
  ['待确认', 'pending'], ['待验证', 'pending'], ['进行中', 'running'],
]);

// A negative result is useful evidence. Parse it only as the complete
// predicate of an explicitly named check, never by matching a substring.
export function outcomesFor(line: string) {
  const clauses = line.split(/[,，]/u);
  if (clauses.length < 2 || clauses.length > 4) return;
  const results: { label: string; status: string; statusText: string }[] = [];
  for (const clause of clauses) {
    const m = clause.trim().match(/^(.+?)(?:已经|已|仍然|仍|尚)?(未通过|通过|失败|完成|待确认|待验证|进行中)$/u);
    if (!m) return;
    const name = m[1].trim();
    // In “登录差点通过” the qualifier changes the verdict, not the check's name.
    if (!field(name) || /[将应想仍会与和及]|通过|均|全部|只有|有误/u.test(name)
      || /(?:差一?点儿?|险些|几乎|快要?|马上|接近|部分|勉强|基本|大致)(?:就)?$/u.test(name)
      || results.some(other => other.label === name)) return;
    results.push({ label: name, status: outcomes.get(m[2])!, statusText: m[2] });
  }
  return results;
}

export const magnitude = /^(\d+(?:\.\d+)?)\s*(%|ms|s|秒|毫秒|分钟|MB|KB|GB|kg|km|cm|米|公里|千克|克|元|万元|小时|天|人|件|张|个|次|项)?$/u;
const reading = (value: string) => Boolean(value.match(magnitude)?.[2]);
const estimate = /[约近超]|小于|大于|不足|至少|至多|上下|最多|最少|超过|不满|将|可达|版本|编号|低于|高于|不到|少于|多于|估计|预估|减少|增加|缩短|降低|提升|下降/u;

function exact(text: string) {
  return label.test(text) && text.length <= 16 && !estimate.test(text);
}

function change(line: string) {
  const m = line.match(/^(.+?)(?:从|由)(.+?)(降至|降到|下降至|降低到|降低至|减少到|减少至|缩短到|缩短至|提高到|提高至|提升到|提升至|增加到|增加至|升至|升到|变为|变成)(.+)$/u);
  if (!m || !exact(m[1].trim()) || /[别能要想]/u.test(m[1])) return;
  const values = [m[2].trim(), m[4].trim()];
  if (!values.every(v => reading(v))) return;
  const [a, b] = values.map(v => Number.parseFloat(v));
  if ((/降|减少|缩短/u.test(m[3]) && a <= b) || (/升|提高|增加/u.test(m[3]) && a >= b)) return;
  return { title: m[1].trim(), labels: ['变化前', '变化后'], values, transition: true };
}

// "A 和 B 的 X 分别为 ...": neither distribute an implicit unit across
// values nor silently discard an unmatched category.
function paired(line: string) {
  const m = line.match(/^(.+?)(?:的([^的]+?))?分别(?:为|是|用了|达到)(.+)$/u);
  if (!m) return;
  const labels = listItems(m[1]);
  const values = listItems(m[3]);
  const title = m[2]?.trim() || '';
  if (title && !exact(title)) return;
  return { title, labels, values };
}

function observations(line: string) {
  const parts = line.split(/[,，]/u);
  if (parts.length < 2 || parts.length > 4) return;
  const labels = [], values = [];
  for (const part of parts) {
    const match = part.trim().match(/^(.+?)(?:\s*(?:[：:]|为|是|只用了|用了)\s*|\s+)(\d.+)$/u);
    if (!match) return;
    labels.push(match[1].trim());
    values.push(match[2]);
  }
  return { title: '', labels, values };
}

export function measurements(line: string) {
  const data = line.includes('分别') ? paired(line) : change(line) || observations(line);
  if (!data) return;
  const { labels, values } = data;
  if (labels.length < 2 || labels.length > 4 || labels.length !== values.length
    || labels.some(s => !exact(s)) || new Set(labels).size !== labels.length
    || values.some(s => !reading(s))) return;
  return data;
}

// A list of clock times is ordinal, never a claim that intervals are equal.
// Preserve the original label (including a failure), and reject ambiguous days.
export function milestones(line: string) {
  const parts = line.split(/[,，、]/u);
  if (parts.length < 2 || parts.length > 5) return;
  let previous = -1;
  const entries = [];
  for (const part of parts) {
    const match = part.trim().match(/^((?:[01]?\d|2[0-3]):[0-5]\d)\s*([\p{L}][\p{L}\d ._-]{0,24})$/u);
    if (!match) return;
    const [, time, text] = match;
    const [h, m] = time.split(':').map(Number);
    const at = h * 60 + m;
    if (at <= previous || widthEm(text) > 13 || intent.test(text) || doubt.test(text)
      || /例子|例如|假定|预计|示例|引用|约|可能|当日|昨天|明天|次日|取消前|撤回|更正|计划|之后|之前|改为|以后|以前|将于/.test(text)) return;
    previous = at;
    entries.push({ label: text, time });
  }
  return entries;
}

// An explicit parts list is not a route, even when the nouns are actions.
export function composition(line: string) {
  const m = line.match(/^(.+?)(?:由(.+?)(?:构成|组成)|(?:包含|包括)(.+))$/u);
  if (!m) return;
  const title = m[1].trim();
  const labels = listItems((m[2] || m[3]).replace(/^[：:]\s*/u, ''));
  if (!field(title) || /^(?:它|他|她|这个|它们|我|我们)$|[仅只可将由]|分别|依次/u.test(title)
    || labels.length < 2 || labels.length > 4 || new Set(labels).size !== labels.length
    || labels.some(s => !field(s) || /^(?:以|并|且|以及)|包含|包括|构成|组成|等$|部分$|模块如下|分别|负责/u.test(s))) return;
  return { title, labels };
}

// An explicit step or chapter number belongs to the author, including zero.
export const chapterPrefix = /^(?:第?([零一二三四五六七八九十]+|\d{1,2})(?:[、．）)]|\.(?!\d))|第\s*([零一二三四五六七八九十]+|\d{1,2})\s*[章节步](?:[：:、，\s]+|$))\s*/u;
