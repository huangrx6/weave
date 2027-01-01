import assert from 'node:assert/strict';
import test from 'node:test';
import { isRemoteThread, needsRemoteConfirmation, remoteMaterials, remoteMessage, remoteRetryDraft, remoteTaskRetry, shareableReplies } from '../../web/src/features/team/remote-member.ts';
import { openRemoteThreadTerminal } from '../../web/src/features/team/remote-terminal.ts';
import { attentionChoices, retryAttentionItem } from '../../web/src/features/team/attention-actions.ts';
import { memberTaskAnchor, memberTaskSession } from '../../web/src/features/team/collaboration-stream.ts';
import { inboxRows } from '../../web/src/features/team/inbox-rows.ts';
import { roomAssignmentInput } from '../../web/src/features/team/thread-input.ts';

const target = {
  hostId: 'ssh1', hostName: '构建机', workdir: '/srv/project', engineId: 'codex',
  model: 'cli-model', instructions: '角色约束', version: 'bound-1',
};
const thread = { roomId: 'room1', id: 'member1', parentThreadId: 'room1', workspace: '/app', executionHostId: 'ssh1', remote: { target } };
const draft = {
  text: '  分析这句话  ', excerpts: [{ answerEventId: 'event1', text: '可分享的选段', secret: 'never' }],
  taskId: 'task1', target: 'answer1', branch: 'branch', images: ['never'], cliMemory: ['never'], referencedFiles: ['never'],
};

test('remote preview and send contain the same explicit text, without local composer context', () => {
  const message = remoteMessage(thread.remote, draft, 'r1');
  assert.deepEqual(message, {
    requestId: 'r1', expectedRoomTaskId: null, remoteVersion: 'bound-1', content: '分析这句话',
    remoteExcerpts: [{ answerEventId: 'event1', text: '可分享的选段' }],
  });
  const preview = remoteMaterials(target, draft, 'Codex');
  for (const item of ['构建机', '/srv/project', 'Codex', 'cli-model', '角色约束', '分析这句话', '可分享的选段', '无法保证只读']) {
    assert.ok(preview.includes(item));
  }
  assert.doesNotMatch(preview, /never|task1|answer1|branch/);
  for (const changes of [
    { issue: '目录已变' }, { candidate: target }, { target: { ...target, version: '' } },
    ...['running', 'start_unknown', 'stop_unknown', 'output_incomplete'].map(state => ({ pending: { state } })),
  ]) {
    assert.equal(remoteMessage({ ...thread.remote, ...changes }, draft, 'r1'), undefined);
  }
});

test('a different window confirming a new binding cannot carry over an existing draft without review', () => {
  const localDraft = { text: '草稿', targetVersion: target.version };
  const confirmed = { target, confirmed: true };
  assert.equal(needsRemoteConfirmation(confirmed, localDraft), false);
  assert.equal(needsRemoteConfirmation({ target, confirmed: false }, localDraft), true);
  assert.equal(needsRemoteConfirmation(confirmed, { ...localDraft, excerpts: draft.excerpts }), true);
  assert.equal(needsRemoteConfirmation({ ...confirmed, target: { ...target, version: 'rebound' } }, localDraft), true);
});

test('excerpt picker reads completed answers from the selected member in this room only', () => {
  const event = { id: 'a1', kind: 'agent_turn', turnNo: 1, threadId: thread.id, resolved: true, content: '答案',
    payload: { steps: [], thinking: 'never', finalContent: '答案' } };
  const detail = { thread, events: [
    event, { ...event, id: 'a2', resolved: false }, { ...event, id: 'a3', threadId: 'another' },
    { ...event, id: 'a4', kind: 'user_message' },
    ...['cancelled', 'streaming', 'stopped', 'interrupted', 'error'].map(key => ({ ...event, payload: { [key]: true } })),
  ] };
  assert.deepEqual(shareableReplies(detail, 'room1', thread.id), [{ answerEventId: 'a1', text: '答案', turn: 1 }]);
  assert.deepEqual(shareableReplies(detail, 'room2', thread.id), []);
  assert.deepEqual(shareableReplies(detail, 'room1', 'another'), []);
});

test('restoring a rejected submission uses its own question and excerpts and never a pending or delegated turn', () => {
  const question = { id: 'q', kind: 'user_message', threadId: thread.id, content: '原问题', payload: { remoteExcerpts: draft.excerpts } };
  const events = [question, { ...question, id: 'q2', content: '另一条消息' }];
  const answer = { kind: 'agent_turn', threadId: thread.id, payload: { userEventId: 'q', remote: { state: 'not_sent' } } };
  assert.deepEqual(remoteRetryDraft(events, answer), { text: '原问题', excerpts: draft.excerpts });
  for (const change of [{ userEventId: 'q3' }, { remote: { state: 'start_unknown' } }, { roomTaskId: 'task' }]) {
    assert.equal(remoteRetryDraft(events, { ...answer, payload: { ...answer.payload, ...change } }), undefined);
  }
  assert.equal(remoteRetryDraft(events, { ...answer, threadId: 'another' }), undefined);
});

test('inbox sends all remote recoveries to the conversation without a generic or batch retry', () => {
  for (const [state, label] of [
    ['start_unknown', '启动待确认'], ['stop_unknown', '停止待确认'], ['output_incomplete', '输出不完整'],
    ['stopped', '已停止'], ['failed', '执行失败'],
  ]) {
    const item = { threadTitle: '任务', kind: 'failed', threadId: thread.id, payload: { remoteMember: true, internalSubstate: state } };
    assert.equal(inboxRows({ needsYou: [item] })[0].label, label);
    assert.deepEqual(attentionChoices(item), []);
    assert.throws(() => retryAttentionItem(item), /成员对话/);
    if (state.endsWith('_unknown')) assert.deepEqual(attentionChoices({ ...item, payload: { internalSubstate: state } }), []);
  }
  assert.deepEqual(attentionChoices({ kind: 'failed', payload: {} }).map(choice => choice.kind), ['retry']);
});

test('remote assignments retry only the latest confirmed failed attempt and never duplicate acceptance criteria', () => {
  const member = { ...thread, kind: 'worker', displayState: 'needs_you', internalSubstate: 'failed' };
  const task = { id: 't1', memberId: member.id, status: 'blocked', answerId: 'a1' };
  const roomBoard = { tasks: [task] };
  const prompt = { id: 'p1', kind: 'user_message', threadId: member.id, content: '任务\n\n验收条件\n校对\n\n请用文字交接结论。',
    payload: { roomTaskId: task.id, roomAssignment: { acceptanceCriteria: '校对' } } };
  const answer = { id: 'a1', kind: 'agent_turn', resolved: true, threadId: member.id,
    payload: { remote: { version: target.version, state: 'failed' }, roomTaskId: task.id, userEventId: prompt.id } };
  const detail = { thread: member, remote: { target }, roomBoard, events: [prompt, answer] };
  assert.equal(roomAssignmentInput(member, prompt, new Map()).text, prompt.content);
  const approved = remoteTaskRetry(detail, task.id, answer);
  assert.deepEqual(approved, { text: prompt.content, targetVersion: target.version });
  assert.match(remoteMaterials(target, approved, 'Codex', true), /已批准的任务/);
  assert.equal(remoteTaskRetry(detail, task.id, { ...answer, id: 'a2' }), undefined);
  assert.equal(remoteTaskRetry(detail, 'other', answer), undefined);
  for (const remote of [{ target, pending: { state: 'running' } }, { target, issue: '需要修复' },
    { target: { ...target, version: 'new' } }, { target, candidate: target }]) {
    assert.equal(remoteTaskRetry({ ...detail, remote }, task.id, answer), undefined);
  }
  const pending = { ...member, internalSubstate: 'stop_unknown' };
  const current = { ...answer, id: 'a2', resolved: false };
  assert.equal(memberTaskSession(pending, roomBoard, task.id).status, '停止待确认');
  assert.deepEqual(memberTaskAnchor(pending, [...detail.events, current], task), { kind: 'answer', id: 'a2' });
});

test('terminal rechecks member identity and target before opening and never falls back to localhost', async () => {
  const calls = [];
  let current;
  const previous = globalThis.window;
  globalThis.window = { piApi: {
    teamThreadGet: async () => current,
    openToolWindow: async request => calls.push(request),
  } };
  try {
    assert.equal(isRemoteThread(thread), true);
    assert.equal(isRemoteThread({ executionHostId: 'local' }), false);
    for (const snapshot of [null, { thread }, { thread: { ...thread, roomId: 'room2' }, remote: { target } },
      { thread: { ...thread, id: 'other' }, remote: { target } },
      { thread, remote: { target, issue: '请重新绑定' } },
      { thread, remote: { target: { ...target, version: 'bound-2' } } },
      { thread, remote: { target: { ...target, hostId: 'other' } } }]) {
      current = snapshot;
      await assert.rejects(openRemoteThreadTerminal(thread));
    }
    assert.deepEqual(calls, []);
    current = { thread, remote: { target } };
    await openRemoteThreadTerminal(thread);
    assert.deepEqual(calls, [{ kind: 'terminal', remoteHostId: 'ssh1' }]);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
