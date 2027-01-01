import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createParallelDraft, parallelActions, parallelConfirmation, parallelRoles, parallelStatus,
} from '../../web/src/features/board/compare/parallel-options.ts';

function finished() {
  return {
    roomId: 'room', batchId: 'batch', roomName: '账单', goal: '金额修复',
    baseline: 'b1', criteria: ['正确舍入', '覆盖退费'], phase: 'finished',
    candidates: ['A', 'B'].map(id => ({
      id, roleId: 'dev', taskId: 'task-' + id, revision: 'v-' + id,
      status: 'passed', branch: 'temp-' + id, files: ['src/money.ts'],
      bytes: 123, cleaned: false, canApply: true, canVerify: false, canClean: false,
    })),
  };
}

test('同一角色分成两个独立候选，草案互不共享填写内容或旧成员绑定', () => {
  const draft = createParallelDraft('金额修复');
  assert.deepEqual(draft.candidates.map(item => item.id), ['A', 'B']);
  assert.ok(draft.candidates.every(item => item.independent && item.roleId === ''));
  draft.candidates[0].writePaths.push('src/money.ts');
  assert.deepEqual(draft.candidates[1].writePaths, []);
  const dev = { value: 'bot:dev', label: '开发', bot: { id: 'dev' }, engineId: 'codex', model: 'm' };
  assert.deepEqual(parallelRoles([
    dev, { ...dev, value: 'member:past' },
    { ...dev, value: 'bot:remote', bot: { id: 'remote', executionHostId: 'remote' } },
  ]), [{ value: 'dev', label: '开发', description: 'codex · m' }]);
});

test('两项执行和验证都停止后，能单独合回通过的代码，失败和纯文字结果均不提供合回', () => {
  const group = finished();
  const [a, b] = group.candidates;
  for (const status of ['running', 'queued', 'pending', 'failed', 'cancelled', 'error', 'manual']) {
    b.status = status;
    assert.equal(parallelActions(group, b).apply, false, status);
    assert.equal(parallelActions(group, a).apply, !['running', 'queued', 'pending'].includes(status), status);
  }
  b.status = 'accepted';
  assert.equal(parallelActions(group, b).apply, true);
  b.files = [];
  assert.equal(parallelActions(group, b).apply, false);
  a.canApply = false;
  assert.equal(parallelActions(group, a).apply, false);
});

test('人工验收与命令验证分开，前端只收窄服务端允许的动作', () => {
  const group = finished();
  const [a] = group.candidates;
  Object.assign(a, { status: 'manual', canVerify: true });
  assert.equal(parallelStatus.manual, '待人工验收');
  assert.equal(parallelStatus.accepted, '人工验收通过');
  assert.equal(parallelActions(group, a).accept, true);
  assert.equal(parallelActions(group, a).verify, false);
  assert.equal(parallelActions({ ...group, criteria: [] }, a).accept, false);
  a.status = 'accepted';
  assert.equal(parallelActions(group, a).verify, false);
  a.status = 'manual';
  a.canVerify = false;
  assert.equal(parallelActions(group, a).accept, false);
  Object.assign(a, { status: 'failed', canVerify: true });
  assert.equal(parallelActions(group, a).accept, false);
  assert.equal(parallelActions(group, a).verify, true);
  a.revision = '';
  assert.equal(parallelActions(group, a).verify, false);
});

test('旧版本、部分加载、合回中、回执不明、已有采纳结果均不能再次合回', () => {
  const group = finished();
  const [a, b] = group.candidates;
  assert.equal(parallelActions(group, { ...a, revision: 'old' }).apply, false);
  assert.equal(parallelActions({ ...group, candidates: [a] }, a).apply, false);
  for (const phase of ['preparing', 'blocked', 'running', 'applying', 'unknown', 'applied']) {
    assert.equal(parallelActions({ ...group, phase }, a).apply, false, phase);
  }
  const dialog = parallelConfirmation(group, a, 'apply');
  assert.match(dialog.description, /账单[\s\S]*v-A[\s\S]*验证通过[\s\S]*src\/money.ts[\s\S]*保留方案 B/);
  Object.assign(group, { winner: 'A', phase: 'applied' });
  a.canClean = b.canClean = true;
  assert.equal(parallelActions(group, b).apply, false);
  assert.equal(parallelActions(group, a).clean, false);
  assert.equal(parallelActions(group, b).clean, true);
  const cleanup = parallelConfirmation(group, b, 'clean');
  assert.equal(cleanup.tone, 'danger');
  assert.match(cleanup.description, /v-B[\s\S]*temp-B[\s\S]*src\/money.ts/);
  b.cleaned = true;
  assert.equal(parallelActions(group, b).clean, false);
});

test('历史批次仍允许按服务授权验收与合回，明确放弃后只能清理', () => {
  const group = finished();
  const [a, b] = group.candidates;
  Object.assign(b, { status: 'manual', canVerify: true });
  assert.equal(parallelActions(group, a).apply, true);
  assert.equal(parallelActions(group, b).accept, true);
  assert.equal(parallelActions({ ...group, declined: true }, a).apply, false);
  assert.equal(parallelActions({ ...group, declined: true }, b).accept, false);
  Object.assign(group, { winner: 'A', phase: 'applied' });
  assert.equal(parallelActions(group, b).clean, false);
  a.canClean = b.canClean = true;
  assert.equal(parallelActions(group, a).clean, false);
  assert.equal(parallelActions(group, b).clean, true);
  b.cleaned = true;
  assert.equal(parallelActions(group, b).clean, false);
});
