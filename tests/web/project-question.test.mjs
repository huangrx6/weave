import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingQuestion, ProjectDrafts, projectQuestionInput, sendProjectQuestion } from '../../web/src/features/team/project-question.ts';
import { roomChoices } from '../../web/src/features/team/room-choices.ts';
import { planActivity } from '../../web/src/features/team/thread-task-board.ts';
import { taskProgressLabel } from '../../web/src/features/team/room-review.ts';

const question = { text: '  整理这周的进展  ', images: [{ alt: '周报' }], referencedFiles: [{ name: '周报.md' }] };
const roles = roomChoices([{ id: 'design', name: '设计师' }, { id: 'remote', executionHostId: 'other' }], []);
const first = { prompt: '整理这周的进展', isolation: 'worktree', launchMode: 'direct' };

test('项目首页首发只提交一轮，不指定标题、执行权限或成员列表', () => {
  assert.deepEqual(projectQuestionInput(question, '', roles, false), {
    ...first, images: question.images, referencedFiles: question.referencedFiles,
  });
  assert.deepEqual(projectQuestionInput({ ...question, images: [], referencedFiles: [] }, 'design', roles, false),
    { ...first, botPresetId: 'design' });
  assert.throws(() => projectQuestionInput({ ...question, text: '\t' }, '', roles, false), /请输入问题/);
  assert.throws(() => projectQuestionInput(question, 'removed', roles, false), /接收人/);
  assert.throws(() => projectQuestionInput(question, 'remote', roles, false), /接收人/);
  const blocked = roomChoices([{ id: 'broken', roomRoleIssue: { message: '请重新选择可用权限' } }], []);
  assert.throws(() => projectQuestionInput(question, 'broken', blocked, false), /可用权限/);
});

test('普通首问按项目保留收件人与附件，清空文字不清附件，完成和移除项目会清除', async () => {
  const drafts = new ProjectDrafts();
  drafts.edit('a', '直接问');
  const draft = drafts.forQuestion('a');
  draft.recipient = 'design';
  draft.images.push({ id: 'pic', src: 'data:image/png;base64,AA==', alt: '' });
  assert.notEqual(draft, drafts.forQuestion('b'));
  drafts.edit('a', '');
  assert.equal(drafts.has('a'), false);
  assert.equal(drafts.forQuestion('a'), draft);
  drafts.edit('a', '补充');
  await assert.rejects(sendProjectQuestion(drafts, 'a', async () => { throw Error('发送失败'); }));
  assert.equal(drafts.forQuestion('a').recipient, 'design');
  assert.equal(drafts.forQuestion('a').images.length, 1);
  await sendProjectQuestion(drafts, 'a', async () => {});
  assert.deepEqual(drafts.forQuestion('a'), { recipient: '', files: [], images: [] });
  drafts.forQuestion('b').recipient = 'other';
  drafts.delete('b');
  assert.equal(drafts.forQuestion('b').recipient, '');
});

test('聊天摘录只发送编辑后的文字，不携带其他草稿的附件、权限、历史或记忆', () => {
  const incoming = { ...question, memory: '写周报', sessionId: 'other', permissionMode: 'full' };
  assert.deepEqual(projectQuestionInput(incoming, 'design', roles, true), { ...first, botPresetId: 'design' });

});

test('切走后重新进入仍只会首发一次，迟来的创建结果不抹掉新草稿', async () => {
  const drafts = new Map([['p', '普通问题'], ['other', '另外的问题']]);
  const excerpts = new Map([['p', '摘录']]);
  let calls = 0;
  const { promise, resolve } = Promise.withResolvers();
  const create = () => { calls++; return promise; };
  const request = sendProjectQuestion(drafts, 'p', create);
  assert.equal(pendingQuestion(drafts, 'p'), request);
  assert.equal(sendProjectQuestion(drafts, 'p', create), request);
  assert.equal(pendingQuestion(drafts, 'other'), undefined);
  assert.equal(pendingQuestion(excerpts, 'p'), undefined);
  drafts.set('p', '补充');
  resolve();
  await request;
  assert.equal(calls, 1);
  assert.equal(drafts.get('p'), '补充');
  assert.equal(pendingQuestion(drafts, 'p'), undefined);
  await sendProjectQuestion(excerpts, 'p', create);
  assert.equal(excerpts.has('p'), false);
  assert.equal(drafts.get('p'), '补充');
  assert.equal(drafts.get('other'), '另外的问题');
});

test('首发失败保留草稿并允许纠正后重试', async () => {
  const drafts = new Map([['p', '普通问题']]);
  await assert.rejects(sendProjectQuestion(drafts, 'p', () => { throw Error('暂不可用'); }));
  assert.equal(drafts.get('p'), '普通问题');
  assert.equal(pendingQuestion(drafts, 'p'), undefined);
  await sendProjectQuestion(drafts, 'p', async () => {});
  assert.equal(drafts.has('p'), false);
});

test('派发卡只接收本批、原任务与原成员的进度，失效交接不会标成完成', () => {
  const plan = { id: 'plan', kind: 'plan_proposal', resolved: true, payload: {
    taskIds: ['a', 'b'], createdThreadIds: ['dev', 'design'], nodes: [{ key: 'impl' }, { key: 'ui' }],
  } };
  const tasks = [
    { id: 'b', memberId: 'design', key: 'ui', planId: 'plan', status: 'running' },
    { id: 'a', memberId: 'dev', key: 'impl', planId: 'plan', status: 'done' },
  ];
  assert.equal(planActivity(plan, { tasks }).status, '1 / 2 项完成 · 1 项执行中');
  assert.equal(planActivity(plan, { tasks }).tasks[0].task.id, 'a');
  for (const mismatch of [{ id: 'c' }, { key: 'changed' }, { memberId: 'other' }, { planId: 'new' }]) {
    assert.equal(planActivity(plan, { tasks: [tasks[0], { ...tasks[1], ...mismatch }] }), undefined);
  }
  tasks[0].status = 'done';
  const board = { tasks, review: { planId: 'plan', state: 'pending' } };
  assert.equal(planActivity(plan, board).status, '待验收');
  board.review.state = 'accepted';
  assert.equal(planActivity(plan, board).status, '已验收通过');
  tasks[0].invalidToolOutput = true;
  assert.equal(planActivity(plan, board).status, '未提交有效结果');
  assert.equal(taskProgressLabel(tasks[0]), '未提交有效结果');
});
