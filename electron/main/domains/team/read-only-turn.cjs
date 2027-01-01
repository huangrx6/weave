'use strict';

const { appendReminderToLastToolResult } = require('../coding/todo/index.cjs');
const { invalidToolAnswer } = require('./team-output.cjs');

const REVIEW_MAX_CALLS = 3;

const reviewInstructions = [
  '本轮项目经理只读。对照原题与用户最终获批的验收要求审查本批成果。成员负责专业分析和完整报告，你负责判断交付是否满足要求、风险是否可接受和下一步决策。',
  '默认根据本批交接直接答复。对照关键判断与依据，注意一对多关系、先后顺序和反例。总数与分项相加吻合不能证明统计对象、层级和范围一致。未核实的细枝末节不沿用，不为它们扩大验收范围。',
  `只有会改变验收判断的具体疑点才抽查，最多一轮、共 ${REVIEW_MAX_CALLS} 次只读调用，按成员提供的准确路径定位最小片段。不要从头浏览项目或逐项复做。不要猜路径。查找失败、交接未列出都不能证明原稿有错。`,
  '直接回答原题，只给决定判断的依据。用户要一句结论时只写那句话。交付是否符合要求与方案能否上线是两个判断。验收建议放在 pi-review，正文不重复卡片、不声称用户已验收。详细推导留在成员原文，不复述整篇报告、逐条打分或罗列抽查过程。只有影响原题的关键证据不足或矛盾未解决才建议返工，明确由谁补证什么。区分待合入与已合入，更正批次说明变化和沿用项，沿用项不算重新验收。忽略旧回报，不再次派发、合并代码或代替用户最终验收。',
].join('\n');

// Check only explicitly disjoint subtotals. Never infer a count from the
// length of an example list or echo arbitrary labels as trusted instructions.
function reviewCountWarnings(counts) {
  if (!Array.isArray(counts)) return [];
  const warnings = [];
  for (const [index, row] of counts.slice(0, 16).entries()) {
    const parts = row?.parts;
    if (!parts || typeof parts !== 'object') continue;
    const values = Array.isArray(parts) ? parts.map(part => part?.count) : Object.values(parts);
    if (!values.length || ![row.total, ...values].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
    const sum = values.reduce((a, b) => a + b, 0);
    if (Number.isSafeInteger(sum) && sum !== row.total) {
      warnings.push(`第 ${index + 1} 组计数不一致，申报 ${row.total}，分项合计 ${sum}，请核对口径后再采信。`);
    }
  }
  return warnings;
}

// Generation hooks alone cannot limit a parallel tool batch. Durable records
// all slots in model order before running any of them, including on replay.
function roomReviewToolHook(durable) {
  return durable.hook(durable.ToolTask, {
    async beforeTool(call, api, context) {
      if (call.parent || !['read', 'ls', 'find', 'grep'].includes(call.name)) return;
      const { run, tools } = await api.snapshot(durable.LiveDoc, api.conversationId, context);
      if (!run?.first) return;
      const slot = tools?.findIndex(item => item.taskId === api.taskId) ?? -1;
      if (run.turns === 1 && slot >= 0 && slot < REVIEW_MAX_CALLS) return;
      const first = await api.entry(run.first, context);
      if (first?.kind === 'studio.user' && first.data?.roomSummary === true) {
        return { block: '本轮抽查额度已用完。请根据已有证据给出验收建议。' };
      }
    },
  });
}

function withoutTools(messages) {
  return { messages: messages.map(message => message.role === 'system'
    ? { ...message, toolsAdded: [], toolsRemoved: [] } : message) };
}

// Count completed rounds, parallel reads and context pressure separately.
// A retry replays the same evidence and never spends the allowance twice.
function evidencePhase(messages, rounds) {
  const seen = new Set();
  let calls = 0;
  let chars = 0;
  let repeatedRounds = 0;
  const start = messages.findLastIndex(m => m.role === 'user') + 1;
  for (const message of messages.slice(start)) {
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      const reads = message.content.filter(block => block.type === 'toolCall');
      if (!reads.length) continue;
      const before = seen.size;
      for (const call of reads) seen.add(JSON.stringify([call.name, call.arguments]));
      repeatedRounds = seen.size === before ? repeatedRounds + 1 : 0;
    } else if (message.role === 'toolResult') {
      calls++;
      for (const block of message.content) if (block.type === 'text') chars += block.text.length;
    }
  }
  // Several parallel lookups may exhaust the call allowance after very
  // few decisions. Leave room for targeted checks after the first reminder.
  if (rounds >= 12 || calls >= 64 || chars >= 192_000 || repeatedRounds >= 2) return 'finish';
  if (rounds >= 6 || calls >= 24 || chars >= 96_000 || repeatedRounds) return 'narrow';
}

// Only narrow the declaration sent to this room manager. The executable
// tool is shared with standalone plans and still accepts a unique name.
function roomPlanDeclaration(message) {
  if (message.role !== 'system' || !message.toolsAdded?.some(t => t.name === 'team_propose_plan')) return message;
  const toolsAdded = message.toolsAdded.map(tool => {
    if (tool.name !== 'team_propose_plan') return tool;
    const parameters = structuredClone(tool.parameters);
    const item = parameters.properties.nodes.items;
    item.required = [...new Set([...item.required, 'botPresetId', 'description', 'acceptanceCriteria'])];
    item.properties.botPresetId.description = '从本轮名单逐字复制负责人的 botPresetId。仅无角色的已有引擎席位填空字符串并指定 engineId。';
    return { ...tool, parameters };
  });
  return { ...message, toolsAdded };
}

const finishEvidence = '本项只读查证已到收尾阶段，工具已关闭。请勿用文字模拟工具调用。直接回答原问题，每个关键判断附一处可核实的依据，单列未核实项。除非用户有篇幅要求，正文尽量控制在 2000 字以内。末尾附精简 pi-result 交接包，data 保留结论和对应证据。关键证据不足时明确缺口并将 data.status 设为 "blocked"，不要猜测。';
const repair = '上一条只输出了工具调用文本，没有执行新操作。请用已有证据完成交付。' + finishEvidence;

function readOnlyTurnHook(durable) {
  return durable.hook(durable.GenerationTask, {
    async onYield(answer, api, context) {
      if (answer.stopReason !== 'stop' || !invalidToolAnswer(answer) ||
          (Array.isArray(answer.content) && answer.content.some(block => block.type === 'toolCall'))) return;
      const { run } = await api.snapshot(durable.LiveDoc, api.conversationId, context);
      if (!run?.first) return;
      const first = await api.entry(run.first, context);
      if (first?.kind !== 'studio.user' || first.data?.readOnlyRoomTask !== true) return;
      // At most one tool-free correction in this Durable run, including on
      // recovery. If we cannot verify the entire run, let validation fail.
      const page = await api.entries({ minEntryId: run.first }, 128, undefined, context);
      if (page.next || page.items.some(entry => entry.kind === 'pi.user' &&
        entry.model?.some(m => m.role === 'user' && m.content === repair))) return;
      return { kind: 'continue', continue: repair };
    },
    async beforeRequest({ messages }, api, context) {
      const last = messages.findLast(m => m.role !== 'system');
      const afterTool = last?.role === 'toolResult';
      const correcting = last?.role === 'user' && last.content === repair;
      if (!correcting && !afterTool && !messages.some(m => m.role === 'toolResult'
        || (m.role === 'system' && m.toolsAdded?.some(t => t.name === 'team_propose_plan')))) return;
      // Scope by the actual Durable run, never by agent name, stale board
      // membership or text supplied by the model. A new assignment starts fresh.
      const { run } = await api.snapshot(durable.LiveDoc, api.conversationId, context);
      if (!run?.first) return;
      const first = await api.entry(run.first, context);
      if (first?.kind !== 'studio.user') return;
      if (correcting && first.data?.readOnlyRoomTask === true) {
        const bad = messages.findLast(m => m.role === 'assistant');
        return withoutTools(messages.filter(m => m !== bad || !invalidToolAnswer(m)));
      }
      if (first.data?.roomSummary === true && run.turns >= 1) {
        const note = '抽查结束。结合交接和抽查结果简短回答原题。验收建议只放在 pi-review，关键证据不足时明确返工负责人和缺口。';
        return withoutTools((afterTool && appendReminderToLastToolResult(messages, note)) || messages);
      }
      // A successful proposal is a human gate. The model can acknowledge it
      // but cannot keep replacing the draft while the user is reading it.
      const proposed = first.data?.roomPlanProposal === true &&
        messages.slice(messages.findLastIndex(m => m.role === 'user') + 1)
          .some(m => m.role === 'toolResult' && m.toolName === 'team_propose_plan' && !m.isError);
      if (!proposed && first.data?.roomPlanProposal === true) return { messages: messages.map(roomPlanDeclaration) };
      if (!afterTool || (!proposed && first.data?.readOnlyRoomTask !== true)) return;
      const phase = proposed ? 'submitted' : evidencePhase(messages, run.turns);
      if (!phase) return;
      const next = appendReminderToLastToolResult(messages, proposed
        ? '分工已提交。请用一句话告知用户等待审批，不重复提交或自行执行。'
        : phase === 'finish'
        ? finishEvidence
        : '查证即将收尾。对照验收标准，现有材料足够就立即交付。优先补查尚无依据的核心结论，只查会改变结论的关键缺口，用定位和片段读取代替通读。');
      if (!next) return;
      if (phase === 'narrow') return { messages: next };
      // As with desktop tool failures, remove tool declarations only from
      // this outgoing request. Keep the actual results and future tools intact.
      return withoutTools(next);
    },
  });
}

module.exports = { reviewInstructions, reviewCountWarnings, readOnlyTurnHook, roomReviewToolHook };
