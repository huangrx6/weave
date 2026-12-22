// Relations in the user's question, before an answer exists. These are
// labels from the prompt, not an inferred plan, progress or verification.
export type QuestionMap =
  | { kind: 'routes'; receiver: string; received: string; missing: string; unknown: string }
  | { kind: 'compare'; left: string; right: string; axis: string }
  | { kind: 'schedule'; stages: string[]; goal: string }
  | { kind: 'chain'; stages: string[] }
  | { kind: 'change'; from: string; to: string }
  | { kind: 'verify'; context: string; subject: string; test: string }
  | { kind: 'cause'; symptom: string };

const request = /^(?:(?:请(?:问|帮我)?|帮我|能不能|能否|我想知道)\s*)?(?:(?:看一下|看看|分析一下|解释一下|对比一下|比较一下|对比|比较)\s*)?/u;
const questionWord = /^(?:为什么|为何|怎么|如何|怎样)\s*/u;

function comparison(text: string): QuestionMap | undefined {
  const pair = text.match(/^(.+?)\s*(?:和|跟|与|相比于?|\s+vs\.?\s+)\s*(.+?)(?:之间|相比)?\s*(?:有(?:什么|哪些|何)|的|有什么样的)?(区别|差别|差异|不同|优劣|哪个好|哪个更.+|哪[个种]更适合.*|怎么选)$/iu);
  if (!pair) return;
  const [, left, right, axis] = pair;
  if (left === right || /[、，,。；]|和|跟|与/u.test(right)) return;
  return { kind: 'compare', left: left.trim(), right: right.trim(), axis };
}

export function questionMap(paragraphs: string[]): QuestionMap | undefined {
  const sentences = paragraphs
    .filter(p => !/^(?:示例|例如|例子|举例|引用|原文)[：:]/u.test(p))
    .flatMap(line => line.split(/[\n。！？?!；;]/u))
    .map(s => s.trim()).filter(Boolean);
  const clauses = sentences.flatMap(line => line.split(/[，,]/u)).map(s => s.trim().replace(request, ''));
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
    const pair = comparison(clause) || (/^哪(?:个|种)/u.test(clauses[i + 1] || '') && comparison(clause + clauses[i + 1]));
    if (pair) return pair;
    const verify = clause.match(/^(.+?)(?:的问题|问题)?(?:是否(?:已(?:经)?)?)?(修好|修复|解决|恢复|处理好)(?:了吗|了没|没有|了吗呀|了么|了嘛)$/u);
    if (verify) {
      const before = clauses[i - 1];
      const context = before && /(?:后|之后|以来)$/u.test(before) ? before : '';
      return { kind: 'verify', context, subject: verify[1].trim(), test: verify[2] + '了吗' };
    }
    const change = clause.match(/^(?:(?:怎么|如何|怎样)\s*)?(?:把|将|从)(.+?)(?:变成|改为|改成|换成|转换为|转换成|转成|转为|迁移到|替换成|切换到|升级到|导出为)(.+)$/u);
    if (change) return { kind: 'change', from: change[1].trim(), to: change[2].trim() };
    const sequence = clause.match(/(?:按照?|依照)(.+?)(?:的)?(?:先后)?顺序/u);
    const series = sequence?.[1] ?? clause.replace(/的(?:流程|路径|链路)$/u, '');
    const stages = series.split(sequence ? /、|→|->|⟶/u : /→|->|⟶/u).map(s => s.trim());
    if (stages.length > 1 && stages.every(Boolean)) {
      const goal = sentences.join(' ').match(/最早(?:全部)?(?:交付|完成|结束|完工)|最短(?:用时|时间|耗时|工期)/u)?.[0];
      return goal ? { kind: 'schedule', stages, goal } : { kind: 'chain', stages };
    }
  }
  if (clauses.length === 1) {
    const why = clauses[0].match(/^(.+?)(?:为什么|为何)(.+)$|^(?:为什么|为何)(.+)$/u);
    if (why) return { kind: 'cause', symptom: (why[3] || (why[1] + why[2])).trim() };
  }
}
