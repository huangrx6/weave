import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as memory from '../../web/src/features/team/thread-memory.ts';
import * as handoff from '../../web/src/features/temporary-chat/chat-project-handoff.ts';
import * as metrics from '../../web/src/features/usage/reply-metrics.ts';
import * as presentation from '../../web/src/features/usage/request-events-presentation.ts';
import * as icons from '../../web/src/shared/ui/studio-icons.ts';

const require = createRequire(import.meta.url);
function compile(file, imports = {}) {
  const source = readFileSync(new URL('../../web/src/features/' + file, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id) };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

const reply = compile('usage/ReplyMetrics.tsx', {
  './ReplyMetricsPopover': { ReplyMetricsPopover: () => null },
  '../extensions/ExtensionStatusIcon': { ExtensionStatusIcon: () => null },
});
const threadMemory = compile('team/ThreadMemory.tsx', {
  '../../shared/ui/studio-icons': icons,
  '../conversation/composer/references': {},
  './RoleMemoryPanel': { RoleMemoryPanel: () => null },
  './thread-memory': memory,
});
const { AnswerNavigation, ThreadAnswerActions } = compile('team/ThreadAnswerActions.tsx', {
  './ThreadMemory': threadMemory,
  '../temporary-chat/chat-project-handoff': handoff,
  '../../shared/ui/ActionMenu': {},
  '../../shared/ui/studio-icons': icons,
  '../conversation/transcript/MessageActions': compile('conversation/transcript/MessageActions.tsx', {
    './message-copy': {}, './message-content': {},
  }),
  '../usage/ReplyMetrics': reply,
  '../usage/reply-metrics': metrics,
});
function buttons({ enabled, payload, answer }) {
  const html = renderToStaticMarkup(React.createElement(reply.ReplyMetricsContext.Provider, {
    value: enabled ? { id: 'metrics', icon: 'activity' } : undefined,
  }, React.createElement(AnswerNavigation.Provider, { value: { read() {} } }, React.createElement(ThreadAnswerActions, {
    event: { id: 'event' }, answer, engineId: 'codex', payload, durationInHistory: true,
    onRequests() {}, onBranch() {}, onDelete() {},
  }))));
  return Array.from(html.matchAll(/<button[^>]*aria-label="([^"]+)"/g), match => match[1]);
}

test('reply actions keep reading and copy visible, with direct calls for interrupted replies', () => {
  const actions = ['复制回答', '专注阅读', '从这里继续', '更多回答操作'];
  for (const engineId of ['pi-studio', 'codex']) {
    const payload = { engineId, turnMetrics: { totalTokens: 3600 } };
    assert.deepEqual(buttons({ enabled: true, payload, answer: '答复' }), [...actions, '查看本轮用量详情']);
    assert.deepEqual(buttons({ enabled: false, payload, answer: '答复' }), actions);
    assert.deepEqual(buttons({ enabled: true, payload: { engineId }, answer: '答复' }), actions);
  }
  assert.deepEqual(buttons({ enabled: true, payload: { stopped: true } }), ['查看本轮网络与模型调用']);
  for (const state of ['stopped', 'error', 'cancelled', 'interrupted']) {
    assert.deepEqual(buttons({ enabled: false, payload: { engineId: 'pi-studio', [state]: true } }), ['查看本轮网络与模型调用']);
  }
  assert.deepEqual(buttons({ enabled: true, payload: { engineId: 'pi-studio' } }), []);
});

test('project memory receipts survive interruptions, while suggestions stay with successful replies', () => {
  const thread = { id: 'room', roomId: 'room', executionHostId: 'local' };
  const pending = [{ id: 'suggestion', sourceEventId: 'question' }];
  const refs = { userEventId: 'question', memoryCount: 1, memoryIds: ['note'], memoryRevisions: [2] };
  function render(answer, active = true) {
    return renderToStaticMarkup(React.createElement(threadMemory.ThreadMemoryScope, { thread, active, pending },
      React.createElement(ThreadAnswerActions, {
        answer, engineId: 'pi-studio', payload: { ...refs, stopped: !answer }, durationInHistory: true,
      })));
  }
  assert.match(render('回答'), /1 条记忆建议待确认/);
  assert.match(render(undefined), /已向模型提供 1 条记忆/);
  assert.doesNotMatch(render(undefined), /记忆建议/);
  assert.doesNotMatch(render('回答', false), /记忆/);
});

const external = compile('usage/external-turn.ts', {
  '../team/TeamEngineBadge': compile('team/TeamEngineBadge.tsx'),
  './reply-metrics': metrics,
  './request-events-presentation': presentation,
});
const { TeamTurnRequestsDrawer, turnRequestTarget, selectTurnRequest } = compile('team/TeamTurnRequestsDialog.tsx', {
  '../../shared/ui/ChoiceGroup': {}, '../../shared/ui/SideDrawer': { SideDrawer: ({ children }) => children },
  '../../shared/ui/LoadingState': {}, '../../shared/lib/error-text': {}, '../usage/RequestEventDetailDrawer': {},
  '../usage/ExternalTurnDetail': compile('usage/ExternalTurnDetail.tsx', {
    './request-events-presentation': presentation, './RequestCharts': {},
  }),
  '../usage/request-events-presentation': presentation, '../usage/reply-metrics': metrics,
  '../usage/external-turn': external,
});
const lead = { id: 'lead', engineId: 'pi-studio', model: 'current' };
const member = { id: 'lead-member', engineId: 'codex', model: 'gpt-5' };
const answer = {
  id: 'answer-2', threadId: lead.id, kind: 'agent_turn', resolved: true, createdAt: 1024,
  payload: { engineId: 'codex', model: 'gpt-5', turnMetrics: { totalTokens: 12500 }, durationMs: 1100 },
};

test('request-only pages use local resolved answers across engines without inventing a team-wide result', () => {
  const turns = [
    answer,
    { ...answer, id: 'a3', createdAt: 2048, payload: { engineId: 'opencode', stopped: true } },
    { ...answer, id: 'a4', createdAt: 4096, payload: { engineId: 'another-cli', error: true } },
    { ...answer, id: 'pending', resolved: false },
    { ...answer, id: 'stream', payload: { ...answer.payload, streaming: true } },
    { ...answer, id: 'worker', threadId: member.id },
    { ...answer, id: 'native', payload: { engineId: 'pi-studio' } },
    { ...answer, id: 'unknown', payload: {} },
  ];
  const page = (result, query = '', outcome = 'all', offset = 0) =>
    external.externalTurnsPage(result, { ...lead, engineId: 'codex' }, turns, query, outcome, offset, 2);
  const first = page({});
  assert.equal(first.local, true);
  assert.equal(first.total, 3);
  assert.deepEqual(Array.from(first.turns, item => item.eventId), ['a4', 'a3']);
  assert.equal(page({}, '', 'all', 2).turns[0].eventId, answer.id);
  assert.equal(page({}, 'CoDeX').turns[0].metrics.totalTokens, 12500);
  assert.equal(page({}, 'gpt-5').total, 1);
  assert.equal(page({}, '', 'aborted').turns[0].eventId, 'a3');
  assert.equal(page({}, 'another-cli', 'failed').total, 1);
  assert.equal(page(null).total, 0);
  assert.equal(page({ externalTurns: [], externalTotalCount: 0 }).turns.length, 0);
  assert.equal(page({ externalTurns: [], externalTotalCount: 12 }).total, 12);
});

test('a selected historical execution belongs to the answer and its exact owner', () => {
  const target = turnRequestTarget(answer, lead);
  assert.equal(target.eventId, answer.id);
  assert.equal(target.threadId, lead.id);
  assert.equal(target.externalTurn.model, 'gpt-5');
  assert.equal(target.externalTurn.metrics.totalTokens, 12500);
  assert.equal(turnRequestTarget(answer, member), null);
  assert.equal(turnRequestTarget({ ...answer, kind: 'user_message' }, lead), null);
  assert.equal(turnRequestTarget({ ...answer, resolved: false }, lead), null);
  assert.equal(turnRequestTarget({ ...answer, payload: { streaming: true } }, lead), null);
  const other = turnRequestTarget({ ...answer, threadId: member.id, payload: {} }, member);
  assert.equal(other.externalTurn.engine, 'Codex');
});

test('external replies show their own detail immediately, even when no usage was reported', () => {
  for (const payload of [answer.payload, { engineId: 'codex' }]) {
    const target = turnRequestTarget({ ...answer, payload }, lead);
    const html = renderToStaticMarkup(React.createElement(TeamTurnRequestsDrawer, { target, onClose() {} }));
    assert.match(html, /Codex/);
    assert.match(html, /answer-2/);
    assert.match(html, payload.turnMetrics ? /12,500/ : /未上报/);
    assert.doesNotMatch(html, /本轮暂无请求记录|正在加载本轮请求轨迹/);
  }
});

test('the external execution opens first and extra requests cannot select a sibling or another answer’s usage', () => {
  const target = turnRequestTarget(answer, lead);
  const diagram = { requestId: 'diagram', sourceKind: 'diagram' };
  const sibling = { requestId: 'sibling', sourceKind: 'conversation', threadId: member.id };
  const usage = { eventId: answer.id, threadId: lead.id, engineId: 'codex', metrics: { totalTokens: 12500 } };
  const response = { items: [diagram, sibling], externalTurn: usage };
  const view = selectTurnRequest(target, response, '');
  assert.equal(view.selected, undefined);
  assert.equal(view.usage, usage);
  assert.equal(view.items.length, 1);
  assert.equal(selectTurnRequest(target, response, 'diagram').selected, diagram);
  assert.equal(selectTurnRequest(target, response, 'sibling').selected, undefined);
  for (const wrong of [{ threadId: member.id }, { eventId: 'answer-1' }]) {
    assert.equal(selectTurnRequest(target, { ...response, externalTurn: { ...usage, ...wrong } }, '').usage, undefined);
  }
  const native = turnRequestTarget({ ...answer, payload: { engineId: 'pi-studio' } }, lead);
  const main = { requestId: 'main', sourceKind: 'conversation' };
  assert.equal(selectTurnRequest(native, { items: [diagram, main] }, '').selected, main);
  const legacy = turnRequestTarget({ ...answer, payload: {} }, lead);
  assert.equal(selectTurnRequest(legacy, response, '').externalTurn.engine, 'Codex');
});
