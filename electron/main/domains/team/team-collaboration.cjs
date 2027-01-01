'use strict';

const { managerSummaryFormat, deliveryRequest, conclusionInstruction, verificationInstruction, checkFormat, conflictingAnswers, conflictInstruction, noAssignment, amendDelivery } = require('../../runtime/collaboration.cjs');

// Derive intent once from the manager's current, unambiguous user turn.
// An example in a file, an old proposal or a worker reply is never a request.
function request(turn) {
  const q = turn.question;
  if (!turn.includeInput || !q || turn.questions?.length > 1 || turn.payload.branch ||
      q.payload.from || q.payload.quoted || q.payload.contextAnswerIds || q.payload.roomChat ||
      q.payload.automation || q.payload.boardHandoff || /\[agent:/u.test(q.content)) return;
  const delivery = deliveryRequest(q.content);
  const format = managerSummaryFormat(q.content);
  return format ? { ...delivery, format } : delivery;
}

// Only amendments linked to this plan by roomPlanQuestions can change the
// requested format. Never infer a new assignment from a review clarification.
function summaryDelivery(intent, history) {
  for (const event of history) {
    if (event.kind !== 'user_message' || event.payload.quoted || event.payload.from) continue;
    if (event.payload.steeredIntoAnswerEventId || event.payload.replyToEscalationId) {
      intent = amendDelivery(intent, event.content);
    }
  }
  return intent;
}

function managerGuidance(intent) {
  if (!intent?.mode) return intent ? '若可直接回答，仅约束给用户的正文。' + conclusionInstruction(intent.format) : '';
  return [
    '用户明确要求多人协作。即使只需一份结论，也先提交一份可审批的只读分工，待用户批准后执行。安排至少两位不同的合适 Bot，每人一项，writePaths 为 []。若缺少人选或必要材料，直接说明缺口，不能虚构同伴或已完成的核对。',
    '把问题中的必要条件和最新更正写入每项 description，不带入其他人的猜测。无需另建总结任务，全部回报后由项目经理统一定稿。',
    intent.mode === 'review'
      ? '独立核对。各人从不同角度核实同一问题，dependsOnKeys 和 inputKeys 均为空，不把结论提前写进任务。'
      : '先讨论后汇总。按讨论顺序列出任务，第一项无依赖，后面每项的 dependsOnKeys 包含前一项的 key。inputKeys 留空或选入前一项的交接内容。明确后者应接着核实的问题，避免轮流复述。',
  ].join('\n');
}

// Both validation and the actual field projection must resolve dotted keys
// identically, e.g. "a.b" takes precedence over "a" for "a.b.count".
function inputOwner(path, keys) {
  let owner = '';
  for (const key of keys) {
    if (key.length > owner.length && (path === key || path.startsWith(key + '.'))) owner = key;
  }
  return owner;
}

// Never manufacture dependencies. They authorize data sharing. Model drafts
// can be corrected before approval, while user edits always take precedence.
function mismatch(mode, nodes) {
  if (nodes.length < 2 || nodes.some(n => !n.botPresetId) || new Set(nodes.map(n => n.botPresetId)).size !== nodes.length) {
    return '请安排至少两位不同的 Bot，每位各一项，填写 botPresetId。';
  }
  if (nodes.some(n => n.remoteText || n.writePaths?.length !== 0)) return '本轮只读协作需将各项 writePaths 设为 []，使用本地成员。';
  if (mode === 'review' && nodes.some(n => n.dependsOnKeys.length || n.inputKeys.length)) {
    return '独立核对不能预先共享同伴的结论，请清空 dependsOnKeys 和 inputKeys。';
  }
  if (mode === 'discuss' && nodes.some((n, i) => i && !n.dependsOnKeys.includes(nodes[i - 1].key))) {
    return '讨论需按顺序交接，请在每项 dependsOnKeys 中包含前一项的 key，第一项除外。';
  }
  if (mode === 'discuss' && nodes.some((n, i) => i && n.inputKeys.length &&
      !n.inputKeys.slice(0, 64).some(path => inputOwner(path, n.dependsOnKeys) === nodes[i - 1].key))) {
    return '讨论需要读到前一项的结果，请让 inputKeys 包含前一项的 key 或其指定字段。';
  }
}

function approvedIntent(intent, nodes) {
  if (!intent?.mode || !mismatch(intent.mode, nodes)) return intent;
  return { format: intent.format };
}

function memberGuidance(task) {
  const mode = task.delivery?.mode;
  if (mode === 'review') return '独立核对。只按获批条件给出自己的判断，交接中保留能验证判断的事实或反例，缺少依据就指出缺口。' +
    '可在交接包 data.checkAnswer 中用字符串标记对原题的答案，不标记任务是否完成。' + checkFormat;
  if (mode === 'discuss') return (task.position
    ? '先回应上游观点，明确同意或修正哪一点，给出新的依据或反例。'
    : '先提出一个有依据的判断和留给下一位核实的问题。') +
    '把要交给同伴的要点写进交接包的 summary。仅按已批准的依赖交接，@ 不会另派任务。';
}

function reviewDisagrees(intent, entries) {
  return intent?.mode === 'review' && conflictingAnswers(entries.map(entry => entry?.data?.checkAnswer));
}

function summaryGuidance(intent, entries = []) {
  if (!intent) return '';
  return [
    verificationInstruction,
    intent.mode === 'review' && (reviewDisagrees(intent, entries) ? conflictInstruction :
      '对照各自独立的核对结果。结论冲突时按用户原始条件核实关键证据，不能按票数表决。证据不够时明确指出分歧。'),
    intent.mode === 'discuss' && '结合讨论中的更正与反例给出结论，保留有依据的修正，不逐人复述。',
    '以下篇幅只约束给用户的正文。以最新更正为准，必要风险不能省略，末尾仍须另附规定的 pi-review 围栏。',
    conclusionInstruction(intent.format),
  ].filter(Boolean).join('\n');
}

module.exports = { request, noAssignment, summaryDelivery, managerGuidance, inputOwner, mismatch, approvedIntent, memberGuidance, reviewDisagrees, summaryGuidance };
