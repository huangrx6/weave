// Relations in the user's question, before an answer exists. These are
// labels from the prompt, not an inferred plan, progress or verification.
export type QuestionMap =
  | { kind: 'focus'; points: string[] }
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
    const change = clause.match(/^(?:(?:怎么|如何|怎样)\s*)?(?:把|将|从)(.+?)(?:整理成|剪成|制作成|做成|画成|绘制成|汇总成|压缩成|变成|改为|改成|换成|转换为|转换成|转成|转为|迁移到|替换成|切换到|升级到|导出为)(.+)$/u);
    if (change && !/不要|不能|不想|不需要|禁止|无需/u.test(clause) && change[1].trim() && change[2].trim()) return { kind: 'change', from: change[1].trim(), to: change[2].trim() };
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
  // For an open-ended brief, group the author's explicit concerns, never
  // propose an answer. Keep negations and conditions attached to the text.
  if (clauses.length < 2 || sentences.length > 12) return;
  // Keep a detached time or condition with the clause it qualifies.
  // An overlong pair is safer to omit than an unconditional prohibition.
  const qualifier = /(?:一开始|最开始|刚开始|起初|初期|开场|前期|后期|第一阶段|阶段中|期间|过程中|结束后|完成后|输出后|之前|之后|以前|以后|的时候)$|^(?:仅当|只有在|如果|假如|即使|除非|只要|若)/u;
  const picks: { label: string; priority: number; first: boolean; line: number; index: number }[] = [];
  for (const [line, sentence] of sentences.entries()) {
    if (/[<>{}|\[\]`]|https?:\/\/|示例|例如|引用|假设|原文[：:]/u.test(sentence)) continue;
    const parts: string[] = [];
    let start = 0;
    for (const split of sentence.matchAll(/[，,]/gu)) {
      const clause = sentence.slice(start, split.index).trim();
      if (qualifier.test(clause)) continue;
      if (clause) parts.push(clause);
      start = split.index + 1;
    }
    const last = sentence.slice(start).trim();
    if (last) parts.push(last);
    if (!parts.length || /^(?:如果|假如|即使|除非|因为|由于|例如|若)/u.test(parts[0])) continue;
    const candidates = parts.map((p, index) => {
      // Keep a verbatim span. Generic requests to "think about it" do
      // not outweigh the concrete subject, constraints or success criteria.
      const label = p.replace(/^(?:(?:不过|然后|还有|其次|另外|并且|甚至|但是)|(?:就)?我(?:想问|觉得|感觉|想知道))+/u, '')
        .replace(/^(?:我们|你们|你|我)?(?:想知道|希望|可以|想要|应该|最好)?(?=怎么|如何|怎样|为什么)/u, '')
        .replace(/^(?:(?:我们|我的|我们的)?(?:目标|重点|核心|最重要的|最主要的|关键)(?:还是|就是|在于|是))/u, '');
      if (label.length < 3 || label.length > 32 || /^(?:没事|好的|你好|懂我|这个|这种|这套|这样|你先看看|你需要|你也需要|我们这)|考虑考虑|好好想|等等[吧吗呢]?$/u.test(label)) return;
      const priority = /最主要的|最重要的|核心目标|排除|禁止|不能|不要调用|不得|仅当/u.test(p) ? 4
        : /只用|只需|只要|仅用|就用|不能|不要|必须|至少|最多|限定|限制|节省|省\s*token|不超过|不低于|一致|一样|兼容|稳定|准确|可靠/iu.test(label) ? 3
        : /怎么|如何|怎样|什么|为何|为什么|哪里|能否|是否|目标|重点|核心|关键|最主要|最重要|从.+到|应该|希望|需要|优先|实测|验证|自定义|自行|自主|自研|自己决定|的(?:方向|风格|样式|成本|范围|边界|约束|定位)$/u.test(p) ? 2
        : index === 0 ? 1 : 0;
      return { label, index, priority };
    // One spoken sentence can contain several requests separated only by
    // commas. In that case require two explicit signals, not a lead-in.
    }).filter(c => c !== undefined).filter(c => c.priority >= (sentences.length === 1 ? 2 : 1));
    const chosen = candidates.sort((a, b) => b.priority - a.priority).slice(0, parts.length > 4 ? 4 : 2);
    chosen.forEach((entry, i) => picks.push({ ...entry, first: i === 0, line }));
  }
  // Represent each part of a long question before filling spare branches.
  // Keep the original reading order even when the question has >5 concerns.
  picks.sort((a, b) => Number(b.first) - Number(a.first) || b.priority - a.priority);
  const unique = new Set<string>();
  const points = picks.filter(({ label }) => {
    // A literal noun and "how to …" with that same noun are one
    // concern. Never strip negation or a substantive modifier.
    const subject = label.replace(/^(?:怎么|如何|怎样)(?:进行|实现|做到|做)?/u, '');
    if (unique.has(subject)) return false;
    unique.add(subject);
    return true;
  }).slice(0, 5).sort((a, b) => a.line - b.line || a.index - b.index).map(p => p.label);
  if (points.length >= 2) return { kind: 'focus', points };
}
