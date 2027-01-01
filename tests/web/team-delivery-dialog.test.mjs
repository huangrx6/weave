import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { Accordion } from './helpers/accordion.mjs';
import { errorText } from '../../web/src/shared/lib/error-text.ts';
import { guardDecisionClick } from '../../web/src/shared/lib/decision-click.ts';
import { isComposingKey } from '../../web/src/shared/lib/keyboard-navigation.ts';
import * as roomBatches from '../../web/src/features/team/room-batches.ts';
import * as reviewTools from '../../web/src/features/team/room-review.ts';
import { deliveryGoalTitle } from '../../web/src/features/team/thread-task-board.ts';

const require = createRequire(import.meta.url);
const element = React.createElement;
const imports = {
  '../../shared/lib/error-text': { errorText },
  '../../shared/lib/decision-click': { guardDecisionClick },
  '../../shared/lib/keyboard-navigation': { isComposingKey },
  './room-batches': roomBatches,
  './room-review': reviewTools,
  './thread-task-board': { deliveryGoalTitle },
  '../../shared/ui/Accordion': { Accordion },
  '../../shared/ui/ConfirmDialog': { useActionConfirmation: () => ({ dialog: null }) },
  '../../shared/settings/SettingsDialog': {
    SettingsDialog: ({ children, footerHint, unavailable, action }) => element('form', null,
      children, footerHint(() => {}), element('button', { disabled: unavailable }, action)),
  },
  '../../shared/ui/DetailDialog': {
    DetailDialog: ({ children }) => children(() => {}),
    DetailHeader: ({ title }) => element('h2', null, title),
  },
};
function compile(path) {
  const context = { exports: {}, require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id) };
  const source = readFileSync(new URL('../../web/src/' + path + '.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
imports['../../shared/ui/ReplyCard'] = compile('shared/ui/ReplyCard');
imports['./TaskRecordHeader'] = compile('features/team/TaskRecordHeader');
const { TeamDeliveryConfirmation, TeamDeliveryDialog } = compile('features/team/TeamDeliveryDialog');
const { TeamDeliveryBatches } = compile('features/team/TeamDeliveryBatches');
const { RoomReviewCard } = compile('features/team/RoomReviewCard');
const draft = { goal: '保留草稿', scope: 'src\ntests', acceptanceCriteria: '切换工作空间后恢复内容' };
const preview = {
  ...draft, requestId: 'private-request', head: 'dfea'.repeat(10), branch: 'feature/drafts',
  verifyCommand: 'node --test', roles: [
    { id: 'L', roleKind: 'lead', name: '策划', model: 'local/1' },
    { id: 'worker-a', roleKind: 'worker', name: '前端', model: 'local/2' },
    { id: 'worker-b', roleKind: 'worker', name: '前端', model: 'local/3' },
    { id: 'R', roleKind: 'reviewer', name: '校对', model: 'local/4' },
  ],
};

test('交付草稿可回退普通分工，三项均填完才可预检，草稿内无授权操作', () => {
  const render = initialDraft => renderToStaticMarkup(element(TeamDeliveryDialog, { roomId: 'room', initialDraft }));
  for (const key of Object.keys(draft)) {
    const html = render({ ...draft, [key]: ' \n' });
    assert.match(html, /<button disabled="">预检本批交付/);
    assert.match(html, /改为普通分工/);
    assert.doesNotMatch(html, /授权并开始/);
  }
  const complete = render(draft);
  for (const text of Object.values(draft)) assert.ok(complete.includes(text));
  assert.match(complete, /<button>预检本批交付/);
});

test('授权页展示主进程返回的准确基线、角色、命令与材料，核对期间禁止重复授权', () => {
  const render = (props = {}) => renderToStaticMarkup(element(TeamDeliveryConfirmation, { preview, busy: false, ...props }));
  const html = render();
  assert.match(render({ preview: { ...preview, reworkLimit: 1 } }), /最多自动退回 1 次，会产生额外模型用量/);
  for (const text of [...Object.values(draft), preview.head, preview.branch, preview.verifyCommand,
    '策划', 'worker-a', 'worker-b', '独立审查员', '校对', ...preview.roles.map(role => role.model),
    '系统将自动派发，验证和审查通过后直接合入本地分支，不再逐项确认', '不会推送、创建 PR 或发布',
    '返回修改', '授权并开始本批交付']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /private-request|本次材料/);
  const materials = [{ eventId: 'a', version: 'one', text: '第一段\n<script>不可执行</script>' }];
  const checking = render({ busy: true, preview: { ...preview, materials, scope: '.', verifyCommand: 'pnpm test' } });
  assert.match(checking, /整个仓库/);
  assert.match(checking, /pnpm test/);
  assert.doesNotMatch(checking, /node --test|<script>/);
  assert.match(checking, /本次材料[\s\S]*<summary[\s\S]*查看原文[\s\S]*第一段\n&lt;script&gt;/);
  assert.match(checking, /disabled="">正在核对授权/);
});

test('交付记录显示短标题，选择一批才展示对应要求和操作', () => {
  const batches = ['manual', 'delivered', 'cancelled'].map((stage, index) => ({
    ...preview, roomId: 'room', batchId: String(index), threadId: 'manager', stage, tasks: [],
    goal: '添加时长显示。仅限第' + index + '项交付范围。', reason: '细节' + index,
  }));
  const render = batchId => renderToStaticMarkup(element(TeamDeliveryBatches, { batches, batchId }));
  const list = render();
  for (const status of ['已合入本地', '已转人工', '已取消']) assert.ok(list.includes(status), status);
  assert.equal(list.match(/添加时长显示/g).length, 3);
  assert.doesNotMatch(list, /仅限第|细节|重新准备|查看执行记录/);
  const selected = render('1');
  assert.match(selected, /仅限第1项交付范围/);
  assert.doesNotMatch(selected, /细节0|细节2|重新准备/);
  assert.match(render('missing'), /找不到这批交付记录/);
});

test('任务卡绑定本批执行记录，合入期间只查验结果，终态不再提供取消授权', () => {
  const render = (stage, props = {}) => renderToStaticMarkup(element(TeamDeliveryBatches, { batchId: 'batch-1', batches: [{
    ...preview, roomId: 'room', batchId: 'batch-1', threadId: 'manager', stage, reason: '',
    tasks: [{ threadId: 'task-2', title: '前端实现', name: '前端', state: 'ready', changed: true }],
    ...props,
  }] }));
  const active = render('executing');
  const reworks = [{ reason: '提交结果缺少依据', titles: ['前端实现', '复核'] }];
  const retrying = render('executing', { reworks });
  assert.match(retrying, /第 1 次返工中/);
  assert.match(retrying, /第 1 次自动退回 · 前端实现、复核/);
  assert.match(retrying, /提交结果缺少依据/);
  for (const stage of ['manual', 'delivered']) {
    const stopped = render(stage, { reworks });
    assert.doesNotMatch(stopped, /返工中/);
    assert.match(stopped, /第 1 次自动退回/);
  }
  for (const text of ['data-batch-id="batch-1"', 'data-thread-id="task-2"', '前端实现', '查看变更', '查看执行记录', '取消本批交付']) {
    assert.ok(active.includes(text), text);
  }
  assert.doesNotMatch(active, /重新准备|查看送审补丁|查验结果/);
  for (const stage of ['merging', 'checking']) {
    const pending = render(stage, { candidate: 'approved-candidate' });
    assert.match(pending, /正在核对交付结果/);
    assert.match(pending, /查验结果/);
    assert.match(pending, /查看送审补丁/);
    assert.doesNotMatch(pending, /取消本批交付|重新准备/);
  }
  for (const stage of ['manual', 'cancelled']) {
    const stopped = render(stage, { reason: '原有代码保留' });
    assert.match(stopped, /原有代码保留/);
    assert.match(stopped, /重新准备一批/);
    assert.doesNotMatch(stopped, /取消本批交付|查验结果/);
  }
  const uncertain = render('manual', { pendingCommit: 'prepared-commit' });
  assert.match(uncertain, /待核对提交[\s\S]*prepared-commit[\s\S]*查验结果/);
  assert.doesNotMatch(uncertain, /取消本批交付|重新准备/);
  const delivered = render('delivered', { candidate: 'approved-candidate', receipt: {
    branch: preview.branch, sha: '0123456789'.repeat(4), verified: true, review: 'approved',
    summary: '同意合入', files: [{ name: 'src/draft.ts', added: 10, removed: 3 }],
  } });
  for (const text of ['0123456789', '验证通过', '独立审查通过', '同意合入', 'src/draft.ts', '+10 −3', '查看送审补丁']) {
    assert.ok(delivered.includes(text), text);
  }
  assert.doesNotMatch(delivered, /取消本批交付|查验结果|重新准备/);
});

test('普通分工展示待验收、无效交付、建议通过及历史只读状态', () => {
  const task = { id: 't', title: '调研', planId: 'p', memberId: 'a', key: 'report', dependsOnKeys: [], status: 'done' };
  const review = { eventId: 's', planId: 'p', verdict: 'rework', state: 'pending',
    items: [{ taskId: 't', title: '调研', memberId: 'a', reason: '补交依据' }] };
  const board = { members: [{ id: 'a', state: 'ready' }], tasks: [task], review };
  const render = props => renderToStaticMarkup(element(RoomReviewCard, {
    roomId: 'r', review, board, batch: { number: 2, title: task.title }, people: new Map([['a', { name: '资料分析员' }]]), pending: true, ...props,
  }));
  const invalid = render({ board: { ...board, tasks: [{ ...task, invalidToolOutput: true }] } });
  for (const label of ['资料分析员', '待验收', '补交依据', '调整要求', '退回修改', '结束任务']) {
    assert.ok(invalid.includes(label), label);
  }
  assert.doesNotMatch(invalid, /验收通过/);
  const approved = render({ review: { ...review, verdict: 'pass', items: [] } });
  assert.match(approved, /调研/);
  assert.match(approved, /项目经理建议通过/);
  assert.match(approved, /验收通过/);
  assert.match(approved, /退回修改/);
  const returned = render({ pending: false, batch: { number: 2, title: '无关任务 等 2 项' },
    review: { ...review, state: 'returned' } });
  assert.match(returned, /调研[\s\S]*已退回修改/);
  assert.doesNotMatch(returned, /无关任务/);
  for (const state of ['returned', 'accepted', 'ended', 'pending']) {
    const html = render({ pending: false, review: { ...review, state } });
    assert.doesNotMatch(html, /<button|<textarea/);
    assert.match(html, /第 2 批/);
    assert.match(html, /补交依据/);
  }
});
