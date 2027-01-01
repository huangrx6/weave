'use strict';

function userProse(text) {
  return text.normalize('NFKC')
    .replace(/`{3}[\s\S]*?(?:`{3}|$)|~~~[\s\S]*?(?:~~~|$)/gu, ' ')
    .replace(/^ *>.*$|`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gmu, ' ').trim();
}

// Keep addressing, task restrictions and presentation separate. Only
// top-level user clauses can change the plan. Examples stay in the prompt.
const separator = /[。,.!?;\n]/u;
const audience = /^(?:请|麻烦|辛苦)?(?:大家|你们|各位|全组|全员),?(?:请|都)?/u;
const toolRestriction = /^(?:这次|本轮|这轮|请){0,2}(?:不要|不用|无需|禁止|别|不必|不需要|不)(?:再)?(?:使用|调用|用)?(?:任何|一切)?工具(?:了)?$/u;

function optOut(part) {
  const clause = part.replace(audience, '').replace(/^(?:请|这次|本轮|这轮|先|暂时){1,3}/u, '')
    .replace(/(?:一下|即可|就好|就行|了|吧){1,2}$/u, '');
  return /^只(?:是|想)?(?:聊聊|讨论|交流|探讨)(?:一下)?(?:方案|观点|思路|问题)?$/u.test(clause) ||
    /^(?:不|不要|不用|无需|别|禁止|不需要|不必)(?:再)?(?:(?:给|向)(?:任何人|任何成员|大家|其他人|别人|成员))?(?:分工|派单|派活|(?:派|派发|创建|新建|建|分配|安排|指派|下发)(?:任何|新)?任务)$/u.test(clause);
}

function instructions(text) {
  const parts = [];
  let restricted = false;
  let noTools = false;
  for (const clause of userProse(text).split(separator)) {
    const part = clause.trim();
    if (toolRestriction.test(part.replace(audience, ''))) noTools = true;
    else if (optOut(part)) restricted = true;
    else if (part) parts.push(part);
  }
  return { restricted, noTools, prose: parts.join(',') };
}

function noTools(text) {
  return typeof text === 'string' && text.includes('工具') && instructions(text).noTools;
}

function noAssignment(text) {
  return typeof text === 'string' && instructions(text).restricted;
}

// A sequence in the material ("先锁定，再发货") says nothing about
// speaker order. Only explicit turns and per-speaker instructions do.
function needsMultipleSpeakers(prose) {
  const directions = prose.replace(/每人(?=每[天日周月年](?![^,]{0,12}(?:发言|说|写|回[答复]|句))(?:最多|最少|限|至多|至少|有|可预约|可用|允许预约|[0-9一二三四五六七八九十]))/gu, '');
  return /每人|每位|每条|每个[人成]|各自|各[给说写用回]|分别|轮流|依次|互相|讨论后|分工|\b(?:each|everyone|discuss|separately)\b/iu.test(directions)
    || /先.{0,24}(?:讨论|发言|说|回复|回答|汇报|交接|提问|辩论|交流|@|核对|复核).{0,24}(?:再|然后|最后)|先.{1,32}(?:再|然后)(?:请|让|由|@)/u.test(directions);
}

// Work after a discussion belongs to the normal planner. Never turn a
// request for changes into a read-only review or let FINAL discard it.
function executionRequested(prose) {
  return /(?:再|然后|并且?|之后|接着|接下来|最后|随后|讨论完|讨论后|核对后|确认后),?(?:请|帮我|直接|去|顺便|继续|动手){0,3}(?:把[^,]{1,32}?)?(?:修改|实现|修复|重构|写入|提交|部署|合并|执行|开发|改动|改好|改掉|改完|落地|更新|推送|发布|删除|安装)/u.test(prose);
}

function allowFinal(text) {
  if (typeof text !== 'string') return false;
  const { prose } = instructions(text);
  return !executionRequested(prose) && !needsMultipleSpeakers(prose);
}

function lastInstruction(prose) {
  return prose.slice(prose.lastIndexOf(',') + 1);
}

function sentenceInstruction(last) {
  return /^(?:请|麻烦)?(?:只|仅|就)?(?:给我|给出|要|用|回|回复|说|写)?[一1]句(?:话)?(?:即可|就好|就行|回答|总结|概括|定稿|说清楚|.{0,24}(?:结论|答案|答复|评语|总结|定稿))?$/u.test(last)
    || /^(?:please )?(?:just |only )?(?:(?:answer|reply|summarize) in )?(?:one|1) sentence(?: only)?$/iu.test(last);
}

// The project manager may have a separate length constraint after explicit
// per-member assignments. It never changes who participates or what they do.
function managerSummaryFormat(text) {
  if (typeof text !== 'string') return;
  const clauses = instructions(text).prose.split(',');
  // Trailing scope limits can repeat the negation on each item. Ignore
  // only complete restrictions here, never later output or action requests.
  const scope = /^(?:全程|本轮)?(?:只用(?:对话)?文字|仅限文字|(?:只|仅)(?:看|依据|根据)(?:题面|对话文字))$/u;
  const restriction = /^(?:全程|本轮)?(?:禁止|不|不要|无需)(?:读写文件|执行命令|联网|调用外部工具)(?:[、或和](?:禁止|不|不要|无需)?(?:读写文件|执行命令|联网|调用外部工具))*$/u;
  while (scope.test(clauses.at(-1)) || restriction.test(clauses.at(-1))) clauses.pop();
  const match = clauses.at(-1)?.match(/^(?:(?:两人|双方|成员|大家|全部|两位成员)?(?:都)?(?:完成|回报|交付|结束)后|最后|最终|然后)?(?:再)?(?:请|由|让)?(?:项目)?经理(?:负责)?(?:汇总|总结)?(.+)$/u);
  if (!match) return;
  const summary = match[1];
  if (sentenceInstruction(summary)) return 'sentence';
  if (/^(?:只|仅)?用[一1]句(?:话)?(?:判断|说明|说清楚?).{1,36}$/u.test(summary) &&
      !/然后|再|并|另|接着|还要|以及|之后/u.test(summary)) return 'sentence';
}

function answerFormat(text) {
  if (typeof text !== 'string') return;
  return formatFor(instructions(text).prose);
}

function formatFor(prose) {
  if (executionRequested(prose) || needsMultipleSpeakers(prose) || /协作|一起|先讨论/u.test(prose)) return;
  const ending = lastInstruction(prose).replace(/^(?:最后|然后|最终|再)/u, '');
  if (sentenceInstruction(ending)) return 'sentence';
  if (singleInstruction(ending)) return 'single';
}

function singleInstruction(ending) {
  return /^(?:请)?(?:只|仅)(?:给我|要|输出|回复|给出|给)(?:一[份个条版])?(?:统一|最终)?(?:答复|答案|结论|定稿|结果|总结)$/u.test(ending);
}

// A user clarification can revise the presentation of an existing delivery,
// never its participants, read scope or approval.
function amendDelivery(intent, text) {
  if (typeof text !== 'string') return intent;
  const last = lastInstruction(instructions(text).prose)
    .replace(/^(?:请|这次|本轮|最后|最终){0,2}(?:汇总|回答|总结|结论|结果|答复|定稿)?/u, '');
  if (sentenceInstruction(last.replace(/^改(?:为|成|(?=用))/u, ''))) return { ...intent, format: 'sentence' };
  if (intent?.format !== 'sentence') return intent;
  const alternative = /^(?:请)?(?:改为|改成|改用|用|给我|列成|写成|按)?(?:表格|列表|分点|分条|详细说明|[两二三四五六七八九2-9][句段条点])(?:话|形式|说明|回答|总结|展示|列出|即可|就好){0,2}$/u;
  const cancel = /^(?:不用|不要|不必|不再|取消)(?:只|限制|限|用|写|只用)?[一1]句(?:话)?(?:限制|了)?$/u;
  if (alternative.test(last) || cancel.test(last)) return { ...intent, format: 'single' };
  return intent;
}

// These modes involve the room, so require an explicit collective address
// and delivery instruction. Never infer participation from previous turns.
function jointDelivery(text) {
  if (typeof text === 'string') return participation(text, instructions(text).prose);
}

function participation(text, instructionsText) {
  if (text.length > 1800 || /[@＠]/u.test(text)) return;
  const prose = instructionsText.replace(/\s+/gu, '');
  if (!audience.test(prose) || executionRequested(prose)) return;
  const request = prose.replace(audience, '').replace(/^(一起|共同|先)?(?:帮我|帮忙|麻烦)/u, '$1');
  // “差别、区别、分别” are nouns or adverbs, not a request to exclude a speaker.
  if (/(?<![分差区识级类特个])别|不要|不用|无需|不必|不需要|禁止|除外|除了|其他人|其余|只请|只让|仅由|只由|只限|仅限|(?:先|最后|再)由|轮流|依次|每人一句|每人只|[一1]人(?:答|回复|发言)/u.test(request)) return;
  if (/各自发|每位.{0,6}(?:答|说|发言)|只需.{0,3}(?:人|位)回答/u.test(request)) return;
  const ending = lastInstruction(prose).replace(/^(?:最后|然后|最终|再)/u, '');
  const format = sentenceInstruction(ending) ? 'sentence' : 'single';
  if (/^(?:一起|共同)?(?:先)?(?:各自|分别|独立|一起|公开)?(?:讨论|交流|发言|说说|发表)/u.test(request)
    && /(?:再|然后|最后|最终).{0,14}(?:总结|汇总|定稿|结论)/u.test(request)) return { mode: 'discuss', format };
  if (!/^(?:先|一起|共同|各自|独立|分别){0,4}(?:核对|复核|检查|核算|验证|审阅|评审)/u.test(request)) return;
  if (/(?:讨论|分别回答|各自回答|各给|每人(?!每[天日周月年])|单独回复|分工|发言|再由)/u.test(request)) return;
  if (format === 'sentence' || singleInstruction(ending)) {
    return { mode: 'review', format };
  }
}

function deliveryRequest(text) {
  if (typeof text !== 'string') return;
  const { prose } = instructions(text);
  const joint = participation(text, prose);
  if (joint) return joint;
  const format = formatFor(prose);
  return format ? { format } : undefined;
}

function conclusionInstruction(format) {
  if (format === 'sentence') return '本轮只交付一句可直接使用的成稿。全文只写一句话，默认不超过 60 个汉字或 30 个英文单词，用户另有字数要求时按用户要求。' +
    '直接从结论开始，只保留决定结论的关键依据或必要改动。除非会改变结论，不列原题以外的假设或例外。把前文需要纠正的判断融入结论，不复述旧答，不追加待确认事项。' +
    '不要标题、引导语、分号、列表、署名或追问。输出前检查长度，过长就重写。';
  if (format === 'single') return '本轮由你交付唯一答复，直接给出可用的定稿，不邀请他人补充。遵守用户指定的格式。';
}

// Compare only an explicit answer to the user's single question. Numbers
// found in evidence, local subtasks and approval verdicts are not votes.
const checkFormat = '仅当原题只问一个是非问题时用 yes 或 no 表示答案，只问一个非负整数数量时用 count=数字（原题单位）。多问、分项、条件不足或没有把握时省略标记。';
function conflictingAnswers(answers) {
  const seen = new Map();
  for (const answer of answers) {
    if (typeof answer !== 'string') continue;
    const value = answer.trim().toLowerCase();
    const kind = /^(yes|no)$/u.test(value) ? 'binary' : /^count=(0|[1-9]\d{0,14})$/u.test(value) ? 'count' : null;
    if (!kind) continue;
    if (seen.has(kind) && seen.get(kind) !== value) return true;
    seen.set(kind, value);
  }
  return false;
}

const conversationInstruction = '按自己的性格说话。职业是背景，聊到相关的事才用得上。问正事就直接答，按要求给足细节。' +
  '闲聊时跟着对方的节奏，半句话也可以。接对方刚说的那个细节，别把原话复述一遍。' +
  '对方逗你就顺着梗往前想半步，笑点留给对方自己发现。对方认真了就收住，听人吐槽不急着给方案。' +
  '不例行追问、揽活或总结。不编造亲身经历、共同回忆或线下动作。';
const deliveryInstruction = '用户指定了行数、字段或格式，就直接给成稿，不加开场白、假设清单和总结。把必要依据放在对应条目里。只有会改变答案或妨碍执行的缺口才单独指出，不省略实际风险或失败。';
const verificationInstruction = '需要核对时，按最新原始条件独立复算，检查每步前后的数量、单位和比较时点。涉及门槛时写清是否含等号，按题面通常含义理解，不为明确的边界虚构歧义。要求最小反例时，删去多余步骤并确认仍能触发。若同伴的例子不成立，明确纠正影响结论的那一步，不沿用错误前提。';
const conflictInstruction = '独立核对出现分歧。先核实大家回答的是同一个问题、同一单位，再按用户最新条件复核。用决定性的条件或反例说明取舍，不能按多数表决。无法判断时明确说出缺少的条件，不假定一致。';

module.exports = { managerSummaryFormat, allowFinal, answerFormat, noAssignment, noTools, amendDelivery, jointDelivery, deliveryRequest, conclusionInstruction,
  conversationInstruction, deliveryInstruction, verificationInstruction, checkFormat, conflictingAnswers, conflictInstruction };
