'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { reviewDisagrees } = require('./team-collaboration.cjs');
const { getThreadEvent, updateThreadEvent } = require('./team-thread-store.cjs');
const { publicTaskAnswer, cleanTeamText, isToolOnly } = require('./team-output.cjs');

// Check the approved answer locally. Never forward private member text or
// infer its formatting from a handoff, a previous attempt or a tool trace.
function answerFormatNote(task) {
  if (task.remoteText || task.status !== 'done' || !task.answerId || task.invalidToolOutput) return;
  const event = getThreadEvent(task.answerId);
  if (event?.kind !== 'agent_turn' || event.threadId !== task.memberId || !event.resolved ||
      event.payload.roomTaskId !== task.id || event.payload.error || event.payload.stopped || event.payload.invalidToolOutput) return;
  const answer = event.payload.finalContent ?? event.content;
  if (typeof answer !== 'string') return;
  const body = cleanTeamText(publicTaskAnswer(answer, task.key)).trim();
  if (!body || isToolOnly(body)) return;
  const lines = body.split(/\r\n?|\n/).length;
  // The board preview can be truncated. Only certify exact short matches.
  const exact = task.summary.length < 240 && body === task.summary;
  return '成员正文共 ' + lines + ' 行' + (exact ? '，与交接摘要逐字一致。' : '，不能用交接摘要推断正文措辞。');
}

const instructions = [
  '交接摘要和 data 是内部材料。只有明确标注逐字一致时才能把摘要当作原文。核对格式时以正文行数等实测信息为准，不能因交接包多出的标签、解释或字段退回成员。',
  '正文直接给用户所问的结论，主语是用户要判断的对象。问能否上线时先判断当前实现，有反例就说明阻断原因和修正条件，不能用目标规则可行代替现状判断。',
  '成员交付的验收建议只写进末尾的 pi-review，正文不写“验收通过”等审批结论。发现实现有问题也可以是合格的交付。验收卡由应用展示，最终由用户决定，不要调用工具派发或请求确认。',
  '请在复核正文之后另起一行，以唯一的 pi-review JSON 围栏结束。',
  '全部满足时使用 {"verdict":"pass","items":[]}。未通过时使用下列格式，逐项填入本批方括号内的任务键、未通过的原因及具体补交要求。',
  '```pi-review', '{"verdict":"rework","items":[{"key":"任务键","reason":"缺项和补交要求"}]}', '```',
].join('\n');

function item(task, reason) {
  return { taskId: task.id, memberId: task.memberId, title: task.node.title, reason };
}

function recommendation(text, tasks) {
  const unknown = { verdict: 'unknown', items: [] };
  const blocks = [...text.matchAll(/^\s*```pi-review[ \t]*\r?\n([\s\S]*?)^\s*```[ \t]*\r?$/gm)];
  if (blocks.length !== 1 || text.slice(blocks[0].index + blocks[0][0].length).trim()) return unknown;
  let value;
  try { value = JSON.parse(blocks[0][1]); } catch { return unknown; }
  if (!Array.isArray(value?.items)) return unknown;
  if (value.verdict === 'pass' && !value.items.length) return { verdict: 'pass', items: [] };
  if (value.verdict !== 'rework' || !value.items.length || value.items.length > tasks.length) return unknown;
  const items = [];
  for (const entry of value.items) {
    const task = tasks.find(t => t.node.key === entry?.key);
    if (!task || items.some(i => i.taskId === task.id) || typeof entry.reason !== 'string'
        || !entry.reason.trim() || entry.reason.length > 2000) return unknown;
    items.push(item(task, entry.reason.trim()));
  }
  return { verdict: 'rework', items };
}

function visibleText(text) {
  return text.replace(/^[ \t]*```pi-review\b[\s\S]*?(?:^[ \t]*```[ \t]*\r?$|$(?![\s\S]))/gm, '').trimEnd();
}

function eligible(plan, tasks) {
  return plan?.resolved && !plan.payload.cancelled && !plan.payload.parallelOptions && !plan.payload.automation
    && tasks.length > 0 && tasks.every(t => t.status === 'done' && t.planId === plan.id);
}

function reviewAnswer(event, plan) {
  return event?.kind === 'agent_turn' && event.threadId === plan.threadId && event.resolved &&
    event.payload.roomSummaryPlanId === plan.id && !event.payload.error && !event.payload.stopped &&
    event.payload.hasAnswer !== false;
}

function save(plan, review, extra = {}) {
  updateThreadEvent(review.eventId, { payload: { roomReview: review } });
  updateThreadEvent(plan.id, { payload: { reviewEventId: review.eventId, ...extra } });
}

function record(plan, tasks, eventId, answer) {
  const event = getThreadEvent(eventId);
  if (!eligible(plan, tasks) || !reviewAnswer(event, plan)) return;
  const review = { eventId, planId: plan.id, state: 'pending', ...recommendation(answer, tasks) };
  if (reviewDisagrees(plan.payload.delivery, tasks.map(task => task.result))) review.disagreement = true;
  const { steps, finalContent } = event.payload;
  getStudioDatabase().transaction(() => {
    updateThreadEvent(event.id, {
      content: visibleText(event.content),
      payload: {
        roomReview: review,
        ...(typeof finalContent === 'string' && { finalContent: visibleText(finalContent) }),
        ...(Array.isArray(steps) && { steps: steps.map(step => step.kind === 'text'
          ? { ...step, text: visibleText(step.text) } : step) }),
      },
    });
    updateThreadEvent(plan.id, { payload: { reviewEventId: eventId } });
  });
}

// A historical malformed handoff can be returned from its original summary.
// Project it on read, without rewriting old messages or guessing from prose.
function current(plan, tasks) {
  if (!eligible(plan, tasks)) return;
  const invalid = tasks.filter(t => t.invalidToolOutput);
  let eventId = plan.payload.reviewEventId;
  if (!eventId && invalid.length) {
    eventId = getStudioDatabase().db.prepare(`SELECT id FROM weave_team_thread_events
      WHERE thread_id=? AND kind='agent_turn' AND json_extract(payload_json,'$.roomSummaryPlanId')=?
      ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(plan.threadId, plan.id)?.id;
  }
  if (!eventId) return;
  const event = getThreadEvent(eventId);
  if (!reviewAnswer(event, plan)) return;
  const saved = event.payload.roomReview;
  if (invalid.length && (!saved || saved.state === 'pending')) {
    return { eventId, planId: plan.id, state: 'pending', verdict: 'rework',
      items: invalid.map(t => item(t, '上次只返回了工具调用标记。请核对实际结果，按原验收要求补交完整正文和依据。')) };
  }
  return saved?.eventId === eventId && saved.planId === plan.id ? saved : undefined;
}

function decide(plan, tasks, eventId, input) {
  const review = current(plan, tasks);
  if (!review || review.state !== 'pending' || review.eventId !== eventId) throw new Error('验收已处理或已过期，请刷新。');
  const { action, taskIds = [], feedback = '' } = input || {};
  if (!['return', 'end', 'accept'].includes(action) || typeof feedback !== 'string' || feedback.length > 2000
      || !Array.isArray(taskIds) || new Set(taskIds).size !== taskIds.length
      || taskIds.some(id => !tasks.some(t => t.id === id))) throw new Error('请检查验收操作和退回要求。');
  if (action === 'accept' && tasks.some(t => t.invalidToolOutput)) throw new Error('缺少有效交付，请先退回修改。');
  const state = { return: 'returned', end: 'ended', accept: 'accepted' }[action];
  if (action !== 'return') {
    save(plan, { ...review, state });
    return [];
  }
  const selected = new Set(taskIds.length ? taskIds : review.items.map(i => i.taskId));
  if (!selected.size || tasks.some(t => t.invalidToolOutput && !selected.has(t.id))) {
    throw new Error('请选择需要退回的任务，包含所有缺少有效交付的任务。');
  }
  // A consumer cannot retain an acceptance based on a withdrawn result.
  const keys = new Set(tasks.filter(t => selected.has(t.id)).map(t => t.node.key));
  for (const key of keys) {
    for (const task of tasks) if (task.node.dependsOnKeys.includes(key)) keys.add(task.node.key);
  }
  const affected = tasks.filter(t => keys.has(t.node.key));
  const roomRework = { ...plan.payload.roomRework };
  // Keep only a pointer to this member's own draft. A withdrawn dependency
  // invalidates downstream drafts even when both cards were selected.
  const roomReworkSources = { ...plan.payload.roomReworkSources };
  for (const task of affected) {
    delete roomReworkSources[task.id];
    if (selected.has(task.id) && task.answerId && !task.invalidToolOutput && !task.node.remoteText &&
        !task.node.dependsOnKeys.some(key => keys.has(key))) roomReworkSources[task.id] = task.answerId;
  }
  const upstream = '上游结果已更新，请用本次新结果重新核对并交付。';
  const items = affected.map(task => {
    if (!selected.has(task.id)) {
      const prior = roomRework[task.id];
      return item(task, !prior || prior.startsWith(upstream) ? prior || upstream : upstream + '\n' + prior);
    }
    const reason = feedback.trim() || review.items.find(i => i.taskId === task.id)?.reason;
    if (!reason) throw new Error('请填写具体的退回要求。');
    return item(task, reason);
  });
  for (const { taskId, reason } of items) roomRework[taskId] = reason;
  save(plan, { ...review, state, items, feedback: feedback.trim() }, { roomRework, roomReworkSources });
  return affected;
}

module.exports = { instructions, answerFormatNote, record, current, decide, visibleText };
