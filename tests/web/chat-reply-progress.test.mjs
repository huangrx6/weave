import assert from 'node:assert/strict';
import test from 'node:test';
import { chatReplyProgress } from '../../web/src/features/temporary-chat/chat-reply-progress.ts';
import { unfinishedGroupTurn } from '../../web/src/features/temporary-chat/group-recipients.ts';
import { roomWork } from '../../web/src/features/temporary-chat/room-work.ts';

const speaker = { id: 'a', name: '代码审阅' };
const other = { id: 'b', name: '周报编辑' };
const group = { members: [speaker, other] };
const question = { role: 'user', chatRequestId: 'current', chatRecipients: [speaker], chatDiscussion: true };
const base = { messages: [question], results: new Map(), stopping: false };
const modes = [{}, { name: speaker.name }, { group, speaking: { speaker, index: 1 } }];

test('ordinary chat, Bot and room share activity, tool priority and stopping labels', () => {
  for (const mode of modes) {
    const input = { ...base, ...mode };
    assert.equal(chatReplyProgress(input, false).label, '正在思考');
    const content = [{ type: 'thinking', thinking: '不应出现在状态行' }, { type: 'text', text: '  ' }];
    const answer = { role: 'assistant', chatSpeaker: speaker, chatRequestId: 'current', content, streaming: true };
    const live = { ...input, messages: [question, answer], replies: [answer] };
    assert.equal(chatReplyProgress(live, false).label, '正在思考');
    content.push({ type: 'text', text: '第一段' });
    assert.equal(chatReplyProgress(live, false).label, '正在回复');
    content.push({ type: 'toolCall', id: 'call', name: 'read', arguments: { path: '/example/README.md' } });
    content.push({ type: 'text', text: '下一段' });
    assert.equal(chatReplyProgress(live, false).label, '正在读取 README.md');
    assert.equal(chatReplyProgress({ ...live, results: new Map([['call', {}]]) }, false).label, '正在回复');
    assert.equal(chatReplyProgress({ ...live, stopping: true }, true).label, '正在停止回复');
  }
});

test('only admitted room members get a progress row, and previous replies cannot complete it', () => {
  const room = { ...base, group };
  assert.equal(chatReplyProgress(room, false).label, '正在选择发言人');
  assert.equal(chatReplyProgress({ ...room, choosing: 2 }, false).label, '正在查看是否需要补充');
  const roster = ['编辑', '核对', '读者'].map((name, index) => ({ id: 'peer' + index, name }));
  const choosing = chatReplyProgress({ ...room, group: { members: [speaker, ...roster] },
    considering: roster.map(member => member.id), choosing: 2 }, false);
  assert.deepEqual(choosing.room.deciding, roster);
  assert.equal(choosing.subject, '编辑 等 3 位成员');
  assert.equal(choosing.label, '正在考虑接话');
  assert.deepEqual(choosing.room.members, [speaker]);
  const previous = { role: 'assistant', chatSpeaker: speaker, chatRequestId: 'previous', content: [] };
  const active = { ...room, messages: [question, previous], speaking: { speaker, index: 1 } };
  const progress = chatReplyProgress(active, true);
  assert.equal(progress.label, '本轮发言');
  assert.deepEqual(progress.room.members, [speaker]);
  assert.equal(progress.room.stage(speaker), '正在思考');
  assert.equal(chatReplyProgress(active, false).subject, speaker.name);
  assert.equal(chatReplyProgress({ ...base, name: speaker.name }, false).subject, speaker.name);
  assert.equal(chatReplyProgress(base, false).room, undefined);
});

test('active room replies identify the original addressee across intervening messages', () => {
  const responding = { ...other, replyToIndex: 0 };
  const members = [speaker, { id: 'c', name: '审校' }, responding];
  const answer = { role: 'assistant', chatSpeaker: responding, chatRequestId: 'current', streaming: true,
    content: [{ type: 'text', text: '有一处遗漏' }] };
  const input = { ...base, group, messages: [{ ...question, chatRecipients: members }, answer],
    replies: [answer], speaking: { speaker: responding, index: 3 } };
  assert.equal(chatReplyProgress(input, false).subject, '周报编辑');
  assert.equal(chatReplyProgress(input, false).label, '正在回应 代码审阅');
  assert.equal(chatReplyProgress(input, true).room.stage(responding), '正在回复');
  assert.equal(chatReplyProgress({ ...input, messages: [question, answer] }, false).label, '正在回复');
  assert.equal(chatReplyProgress({ ...input, stopping: true }, false).label, '正在停止回复');
  assert.equal(chatReplyProgress({ ...input, replies: [] }, false).label, '正在思考');
});

test('room volunteers remain distinct from accepted replies and disappear on stop', () => {
  const input = { ...base, group, speaking: { speaker, index: 1 }, waitingIds: ['b', 'b', 'a', 'gone'] };
  const view = chatReplyProgress(input, true).room;
  assert.deepEqual(view.members, [speaker]);
  assert.deepEqual(view.waiting, [other]);
  assert.deepEqual(view.deciding, []);
  assert.deepEqual(chatReplyProgress({ ...input, stopping: true }, false).room.waiting, []);
  const deciding = chatReplyProgress({ ...input, speaking: undefined, considering: ['b'], waitingIds: ['b'] }, true);
  assert.deepEqual(deciding.room.deciding, [other]);
  assert.deepEqual(deciding.room.waiting, []);
});

test('progress, work and retry use the latest attempt of this request only', () => {
  const worker = { ...speaker, work: { title:'复核' } };
  const prompt = { ...question, chatRecipients:[worker] };
  const reply = { role:'assistant', chatRequestId:'current', chatSpeaker:worker, stopReason:'stop' };
  const stale = { ...reply, chatRequestId:'old' };
  assert.deepEqual(unfinishedGroupTurn([prompt, stale]).pending, [worker]);
  for (const stopReason of ['length','error','aborted','stop',undefined]) {
    const messages = [prompt, reply, { ...reply, stopReason }, stale];
    const done = !stopReason || stopReason === 'stop';
    const stage = chatReplyProgress({ ...base, group, messages }, true).room.stage(worker);
    assert.equal(stage, done ? '已回复' : stopReason === 'aborted' ? '已停止' : '未完成');
    assert.equal(roomWork(messages, false)[0].state, done ? '已回复' : '未完成');
    assert.equal(!unfinishedGroupTurn(messages), done);
  }
});

test('room progress locates only public, finished replies of the current request, including a second turn by one member', () => {
  const again = { ...speaker, replyIndex: 2 };
  const prompt = { ...question, chatRecipients: [speaker, other, again] };
  const answer = { role: 'assistant', chatRequestId: 'current', chatSpeaker: again, content: [{ type: 'text', text: '补充这一点' }] };
  const view = (...rows) => chatReplyProgress({ ...base, group, messages: [prompt, ...rows] }, true).room;
  assert.deepEqual(view(answer).source(again), { requestId: 'current', speakerId: 'a', speakerName: speaker.name, replyIndex: 2, text: '' });
  assert.equal(view(answer).source(speaker), undefined);
  for (const patch of [{ streaming: true }, { stopReason: 'toolUse' }, { stopReason: 'aborted' },
    { errorMessage: 'error' }, { content: [{ type: 'thinking', thinking: 'private' }] }]) {
    assert.equal(view(answer, { ...answer, ...patch }).source(again), undefined);
  }
  assert.equal(view({ ...answer, chatRequestId: 'other' }).source(again), undefined);
});
