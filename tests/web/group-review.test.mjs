import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canAcceptGroupResult, canMergeGroup, reviewMemberNote, reviewQueue, reviewResultText, reviewSections, sameConfirmation, sameGroupResult,
} from '../../web/src/features/team/group-review.ts';

const candidate = {
  threadId: 'root', status: 'candidate', branch: 'main', head: 'base', revision: 'revision', evidenceId: 'checked',
  canMerge: true, busy: '',
  diff: { changed: true, changedFiles: 2, revision: 'revision', threadId: 'root' },
  verifyCommand: 'node --test',
  verification: { ok: true, ranAt: 123, command: 'node --test' },
  review: null,
};

test('review sections keep the original order within each group and leave the snapshot intact', () => {
  const members = Object.freeze(['result', 'blocked', 'waiting', 'code', 'blocked', 'merged', 'waiting']
    .map((state, id) => Object.freeze({ id: String(id), state })));
  const sections = reviewSections({ status: 'pending', message: '请先处理未完成或被阻塞的成员任务。', members });
  assert.deepEqual(sections, {
    blocked: [members[1], members[4]], waiting: [members[2], members[6]],
    submitted: [members[0], members[3], members[5]], message: '',
  });
});

test('only matching pending sections replace generic group messages', () => {
  const messageFor = (status, message, ...states) =>
    reviewSections({ status, message, members: states.map(state => ({ state })) }).message;
  const pending = '请先处理未完成或被阻塞的成员任务。';
  const textOnly = '没有可集成的代码变更，可打开成员收下文字结果。';
  assert.equal(messageFor('pending', pending, 'waiting'), '');
  assert.equal(messageFor('pending', pending, 'result'), pending);
  assert.equal(messageFor('pending', textOnly, 'result', 'result'), '');
  assert.equal(messageFor('pending', textOnly, 'code', 'result'), textOnly);
  assert.equal(messageFor('pending', textOnly), textOnly);
  assert.equal(messageFor('merged', textOnly, 'result'), textOnly);
  for (const [status, message] of [
    ['pending', '项目经理仍在处理请求，请先完成对话中的决定。'],
    ['pending', '成员与已批准的分工不一致，请核对被移除或新增的任务。'],
    ['available', '工作树配置解析失败，请修正后重新集成。'],
    ['stale', '候选或目标分支已变化，请重新生成并验证。'],
  ]) assert.equal(messageFor(status, message, 'blocked', 'result'), message);
});

test('member notes preserve specific reasons and use current thread details for generic ones', () => {
  const blocked = { state: 'blocked', reason: '请检查成员结果' };
  const waiting = { state: 'waiting', reason: '等待任务完成' };
  const failed = { internalSubstate: 'failed', lastError: '  缺少运行配置\n详细错误' };
  const reason = '工作树不可用或变更已撤销，请检查后重试';
  assert.equal(reviewMemberNote({ ...blocked, reason }, failed), reason);
  assert.equal(reviewMemberNote(blocked, failed), '缺少运行配置');
  assert.equal(reviewMemberNote(blocked, { ...failed, lastError: 'ETIMEDOUT' }), '无法连接到引擎，请检查网络或服务地址。');
  assert.equal(reviewMemberNote(blocked, { ...failed, internalSubstate: 'stopped' }), '已停止');
  assert.equal(reviewMemberNote(blocked, { internalSubstate: 'awaiting_permission' }), '待授权');
  assert.equal(reviewMemberNote(blocked, { displayState: 'needs_you' }), '需你决策');
  assert.equal(reviewMemberNote(waiting, { internalSubstate: 'queued' }), '排队中');
  assert.equal(reviewMemberNote(waiting, { internalSubstate: 'ready_for_review', verifyStatus: 'running' }), '验证中');
  assert.match(reviewMemberNote(waiting), /成员已移除/);
  assert.equal(reviewMemberNote({ state: 'result', reason: '无独立代码变更' }), '');
});

const worker = {
  id: 'a', parentThreadId: 'root', kind: 'worker', displayState: 'ready', internalSubstate: 'answered',
  changedFiles: 0, worktreeId: '', verifyStatus: 'none', updatedAt: 123,
  resultEnvelope: { key: 'report', summary: '交接摘要', updatedAt: 122 },
};
const answer = { kind: 'agent_turn', id: 'turn', threadId: 'a', resolved: true, createdAt: 120, content: '正文' };

test('pending results continue from the previous item, skipping accepted and code work without dropping the full list', () => {
  const list = ['result', 'result', 'code', 'result'].map((state, id) => ({ state, id: String(id) }));
  const members = new Map(list.map(item => [item.id, { ...worker, id: item.id }]));
  members.set('1', { displayState: 'settled', internalSubstate: 'accepted' });
  const queue = reviewQueue(list, members, '1', true);
  assert.deepEqual(queue.items, [list[0], list[3]]);
  assert.equal(queue.pendingCount, 2);
  assert.equal(queue.items[queue.index].id, '3');
  assert.equal(reviewQueue(list, members, '0', true).index, 0);
  members.set('3', { displayState: 'settled', internalSubstate: 'accepted' });
  assert.equal(reviewQueue(list, members, '3', true).index, 0);
  members.delete('0');
  const done = reviewQueue(list, members, '3', true);
  assert.equal(done.canFilter, false);
  assert.equal(done.filtered, false);
  assert.equal(done.items, list);
  assert.equal(done.index, 3);
  assert.equal(reviewQueue([], members, '', true).items.length, 0);
});

test('only an idle group with a current ready text worker allows individual acceptance', () => {
  const item = { id: 'a', state: 'result', files: [] };
  const snapshot = { threadId: 'root', status: 'pending', members: [item] };
  for (const status of ['pending', 'available', 'stale']) {
    assert.ok(canAcceptGroupResult({ ...snapshot, status }, item, worker));
  }
  for (const patch of [
    { status: 'candidate' }, { status: 'merged' }, { busy: 'build' }, { threadId: 'other' },
    { members: [] }, { members: [{ ...item, state: 'blocked' }] },
  ]) assert.equal(canAcceptGroupResult({ ...snapshot, ...patch }, item, worker), false);
  for (const patch of [
    { id: 'b' }, { kind: 'standalone' }, { groupMerged: true }, { displayState: 'settled' },
    { worktreeId: 'tree' }, { changedFiles: 1 }, { verifyStatus: 'running' }, { verifyStatus: 'failed' },
    { reviewVerdict: 'changes_requested' },
  ]) assert.equal(canAcceptGroupResult(snapshot, item, { ...worker, ...patch }), false);
});

test('result text uses the latest public answer and only falls back to the handoff without a turn', () => {
  const detail = { thread: worker, events: [] };
  assert.equal(reviewResultText(detail), '交接摘要');
  assert.ok(sameGroupResult(detail, structuredClone(detail)));
  assert.equal(reviewResultText({ ...detail, events: [answer] }), '正文');
  const last = { ...answer, id: 'last', payload: { finalContent: '<think>过程</think>最终答复' } };
  assert.equal(reviewResultText({ ...detail, events: [answer, last] }), '最终答复');
  for (const patch of [
    { resolved: false }, { threadId: 'b' }, ...['interrupted', 'streaming', 'stopped', 'error', 'cancelled']
      .map(flag => ({ payload: { [flag]: true } })), { payload: { finalContent: '' } },
  ]) {
    const next = { ...detail, events: [answer, { ...last, ...patch }] };
    assert.equal(reviewResultText(next), '');
    assert.equal(sameGroupResult(next, next), false);
  }
});

test('text confirmation stays bound to the visible worker, answer and handoff', () => {
  const seen = { thread: worker, events: [answer] };
  assert.ok(sameGroupResult(seen, structuredClone(seen)));
  for (const patch of [
    { id: 'b' }, { parentThreadId: 'other' }, { updatedAt: 124 }, { acceptanceCriteria: 'new' },
    { resultEnvelope: { ...worker.resultEnvelope, summary: '更新' } },
    { resultEnvelope: { ...worker.resultEnvelope, updatedAt: 124 } },
  ]) assert.equal(sameGroupResult(seen, { ...seen, thread: { ...worker, ...patch } }), false);
  for (const patch of [{ id: 'other' }, { createdAt: 121 }, { content: '更新' }, { payload: { finalContent: '更新' } }]) {
    assert.equal(sameGroupResult(seen, { ...seen, events: [{ ...answer, ...patch }] }), false);
  }
});

test('group merge requires the current verified snapshot and permission from the main process', () => {
  assert.equal(canMergeGroup(candidate), true);
  assert.equal(canMergeGroup({ ...candidate, review: { verdict: 'commented' } }), true);
  for (const patch of [
    { canMerge: false }, { reviewPending: true }, { busy: 'verify' }, { busy: 'merge' }, { diff: null }, { diff: { changed: false } },
    { diff: { ...candidate.diff, inspectionError: 'failed' } },
    { diff: { ...candidate.diff, revision: 'old' } }, { diff: { ...candidate.diff, threadId: 'other' } },
    { verifyCommand: '' }, { verifyCommand: 'other-command' },
    { head: '' }, { branch: '' }, { revision: '' }, { verification: null }, { verification: { ok: false } },
    { review: { verdict: 'changes_requested' } },
    ...['pending', 'available', 'stale', 'merged'].map(status => ({ status })),
  ]) assert.equal(canMergeGroup({ ...candidate, ...patch }), false, JSON.stringify(patch));
});

test('confirmation cannot cross thread, version, branch, test or review changes', () => {
  const visible = { ...candidate, review: { verdict: 'approved', summary: 'ok', notesCount: 0 } };
  assert.equal(sameConfirmation(visible, structuredClone(visible)), true);
  for (const patch of [
    { threadId: 'other' }, { branch: 'new' }, { head: 'new-commit' }, { evidenceId: 'later' }, { revision: 'new-code' },
    { busy: 'review' }, { canMerge: false }, { review: null }, { review: { ...visible.review, verdict: 'commented' } },
    { review: { ...visible.review, summary: 'changed' } },
    { review: { ...visible.review, notesCount: 1 } },
    { verification: { ...visible.verification, stdout: 'new' } },
    { verification: { ...visible.verification, stderr: 'new' } },
    { verification: { ...visible.verification, ranAt: 456 } },
    { verification: { ...visible.verification, command: 'other' } },
  ]) assert.equal(sameConfirmation(visible, { ...visible, ...patch }), false, JSON.stringify(patch));
});
