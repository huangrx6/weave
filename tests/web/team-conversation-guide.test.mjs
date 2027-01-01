import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTeamGuide, guideVisitArgs, teamGuideScope,
} from '../../web/src/features/team/conversation-guide.ts';
import {
  guideFieldText, guideTarget, hasGuideTarget,
} from '../../web/src/features/conversation/outline/guide-model.ts';
import { projectRounds } from '../../web/src/features/team/thread-rounds.ts';

const thread = { id: 'lead', workspace: '/repo', kind: 'standalone' };
const options = { thread, cwd: '/repo' };
const question = (n, content = '回执丢失怎么办', payload = {}) =>
  ({ id: 'q' + n, kind: 'user_message', threadId: thread.id, createdAt: n, content, payload });
const answer = (n, content, payload = {}) => ({
  id: 'a' + n, kind: 'agent_turn', threadId: thread.id, createdAt: n, content, resolved: !payload.streaming,
  payload: { userEventId: 'q' + n, ...payload },
});

test('team guide uses rendered labels and inline code, preserving the literal contents of code blocks', () => {
  const text = '检查 **版本** \x60v2\x60 的[变更][ref]。\n\n[ref]: https://example.com/private-note\n\n\x60\x60\x60md\n**literal**\n\x60\x60\x60';
  const rows = createTeamGuide()({ ...options, events: [question(1), answer(1, text)] });
  const field = rows[0].fields.find(field => field.kind === 'answer');
  const plain = guideFieldText(field);
  assert.equal(field.eventId, 'a1');
  assert.ok(plain.includes('检查 版本 v2 的变更。'));
  assert.doesNotMatch(plain, /private-note|\*\*版本\*\*/);
  assert.ok(plain.includes('**literal**'));
});

test('streaming through 500 turns preserves unrelated summaries and scopes duplicate questions by event', () => {
  const project = createTeamGuide();
  assert.deepEqual(project({ ...options, events: [] }), []);
  const events = Array.from({ length: 500 }, (_, i) => [
    question(i + 1), answer(i + 1, i === 126 ? '不应重发。成功写入后再补发回执。' : '已确认', { streaming: i === 385 }),
  ]).flat();
  const rows = project({ ...options, events, transcript: projectRounds(events) });
  const row = rows[126];
  const field = row.fields.find(field => field.kind === 'answer');
  const start = field.text.indexOf('回执');
  const hit = { row, field, range: { start, end: start + 2, text: '回执' } };
  assert.equal(hit.row.number, 127);
  assert.equal(hit.row.excerpt, '不应重发。成功写入后再补发回执。');
  assert.deepEqual(guideVisitArgs(guideTarget(teamGuideScope(thread), hit)), ['a127', '回执', undefined]);
  assert.equal(rows[385].status, '进行中');
  const updated = project({ ...options, events: events.with(771, answer(386, '最终回答')) });
  assert.equal(updated.filter((row, i) => row === rows[i]).length, 499);
  assert.equal(updated[385].status, '已回答');
  assert.equal(updated[385].excerpt, '最终回答');
});

test('supplements and concurrent retries retain their actual source, never the newest sibling or attempt', () => {
  const rows = createTeamGuide()({ ...options, events: [
    question(1), answer(1, '之前的部分结果', { stopped: true, hasAnswer: true }),
    question(2), answer(2, '并发回答', { streaming: true }),
    question(3, '补充要求', { steeredIntoAnswerEventId: 'a1' }),
    { ...answer(1, '重试后的正文', { streaming: true }), id: 'retry' },
  ] });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].excerpt, '重试后的正文');
  assert.equal(rows[1].excerpt, '并发回答');
  for (const [query, expected] of [['补充', 'q3'], ['之前', 'a1'], ['重试', 'retry']]) {
    assert.equal(rows[0].id, 'q1');
    assert.equal(rows[0].fields.find(field => field.text.includes(query)).eventId, expected);
  }
});

test('branch lookup keeps chronological numbers and a stale transcript cannot resurrect deleted hits', () => {
  const project = createTeamGuide();
  const path = [question(1), answer(1, '主线'), question(2), answer(2, '主线')];
  const fork = [question(3, '另一条路', { parentAnswerEventId: 'a1' }), answer(3, '支路答案')];
  const events = [...path, ...fork, question(4), answer(4, '后续')];
  const transcript = projectRounds(events);
  const rows = project({ ...options, events, visibleEvents: path, transcript });
  assert.equal(rows[2].inScope, false);
  assert.equal(rows[2].branch, '支路 #3');
  assert.equal(rows[2].branch, rows[3].branch);
  assert.equal(rows[2].id, 'q3');
  const target = guideTarget(teamGuideScope(thread), { row: rows[2], field: rows[2].fields[0] });
  const remaining = project({ ...options, events: [...path, ...events.slice(-2)], transcript });
  assert.equal(remaining[2].id, 'q4');
  assert.equal(hasGuideTarget(remaining, target), false);
  assert.ok(!remaining.some(row => row.id === 'q3'));
});

test('same-name members see only their own dispatch, batch, follow-ups and public answers', () => {
  const project = createTeamGuide();
  const member = id => ({ ...thread, kind: 'worker', id, title: '审查', roomId: 'lead', parentThreadId: 'lead' });
  const events = ['one', 'two'].flatMap(id => [
    question(1, '检查' + id, { roomTaskId: id, roomAssignment: { acceptanceCriteria: '必须回放' } }),
    answer(1, '结论' + id, { roomTaskId: id }), question(2, '复核', { roomTaskId: id }),
  ].map(event => ({ ...event, threadId: id })));
  const roomBoard = { tasks: ['one', 'two'].map(id => ({ id, memberId: id, planId: 'plan-' + id, title: '派发任务' + id })) };
  const props = { ...options, roomBoard, events, member: true };
  const first = project({ ...props, thread: member('one') });
  const second = project({ ...props, thread: member('two') });
  assert.notEqual(teamGuideScope(member('one')), teamGuideScope(member('two')));
  assert.notEqual(teamGuideScope(thread), teamGuideScope({ ...thread, workspace: '/other' }));
  assert.equal(first[0].origin, '项目经理 · 第 1 批');
  assert.equal(second[0].origin, '项目经理 · 第 2 批');
  const fields = second.flatMap(row => row.fields);
  assert.equal(fields.filter(field => field.text.includes('必须回放')).length, 1);
  assert.equal(fields.find(field => field.kind === 'task' && field.text === '派发任务two').eventId, 'a1');
  assert.ok(!fields.some(field => field.text.includes('one')));
  assert.equal(second[1].origin, undefined);
  assert.equal(second[1].status, '等待回复');
});

test('the guide only exposes visible fields, including attachment labels, task names and changed paths', () => {
  const events = [
    question(1, '', { referencedFiles: [{ kind: 'attachment', name: '手册.pdf', path: '/private/hidden.pdf' }] }),
    answer(1, 'hidden', {
      steps: [
        { kind: 'thinking', id: 'think', text: 'hidden' },
        { kind: 'tool', name: 'write', id: 'edit', status: 'completed', arguments: { path: '/repo/src/app.ts' }, output: 'hidden' },
        { kind: 'text', id: 'final', text: '<think>hidden</think>公开回答 password=hidden' },
      ],
      todos: [{ subject: '校对', description: 'hidden' }, { subject: 'hidden', status: 'deleted' }],
    }),
    question(2, '重试'), answer(2, 'hidden', { hasAnswer: false, error: true }),
  ];
  const rows = createTeamGuide()({ ...options, events });
  assert.equal(rows[0].question, '手册.pdf');
  assert.equal(rows[1].status, '失败');
  assert.equal(rows[1].excerpt, '');
  assert.ok(rows[0].fields.some(field => field.text.includes('公开回答')));
  assert.doesNotMatch(JSON.stringify(rows), /private|hidden/);
  for (const [query, filter, section] of [['校对', 'task', '.turn-todo-card'], ['src/app.ts', 'file', '.thread-turn-changes']]) {
    const field = rows[0].fields.find(field => field.kind === filter && field.text.includes(query));
    assert.ok(field);
    const target = guideTarget(teamGuideScope(thread), { row: rows[0], field });
    assert.deepEqual(guideVisitArgs(target), ['a1', undefined, section]);
  }
});
