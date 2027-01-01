import { Accordion } from './helpers/accordion.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { errorText } from '../../web/src/shared/lib/error-text.ts';
import { conversationErrorPresentation } from '../../web/src/features/conversation/transcript/error-presentation.ts';
import { duplicateThreadError, summarizeThreadError } from '../../web/src/features/team/thread-error.ts';

test('only the trailing plain duplicate of the current thread error is folded into its alert', () => {
  const thread = { id: 'worker', lastError: '交接受阻，已保留工作树。' };
  const notice = { id: 'last', threadId: thread.id, kind: 'system_notice', resolved: true, payload: {}, content: thread.lastError + '\n' };
  const prior = { ...notice, id: 'prior' };
  const answer = { ...notice, id: 'answer', kind: 'agent_turn' };
  assert.equal(duplicateThreadError(thread, [prior, answer, notice]), notice.id);
  assert.equal(duplicateThreadError(thread, [prior, answer]), undefined);
  for (const values of [{ payload: { reviewVerdict: 'approved' } }, { threadId: 'other' },
    { resolved: false }, { content: '另一条通知' }]) {
    assert.equal(duplicateThreadError(thread, [prior, answer, { ...notice, ...values }]), undefined);
  }
  assert.equal(duplicateThreadError({ ...thread, lastError: '' }, [notice]), undefined);
});

const require = createRequire(import.meta.url);
function component(path, imports = {}) {
  const source = fs.readFileSync(new URL('../../web/src/' + path, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = {
    exports: {},
    require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id),
  };
  vm.runInNewContext(compiled, context);
  return context.exports;
}
const { ConversationError, ReplyNotice } = component('features/conversation/transcript/ConversationError.tsx', {
  '../../../shared/ui/ReplyCard': component('shared/ui/ReplyCard.tsx'),
  '../../../shared/ui/Accordion': { Accordion },
  '../../../shared/lib/error-text': { errorText },
  './error-presentation': { conversationErrorPresentation },
});
const { ThreadErrorNotice } = component('features/team/ThreadErrorNotice.tsx', {
  '../conversation/transcript/ConversationError': { ReplyNotice },
  './thread-error': { summarizeThreadError },
});
const render = (props) => renderToStaticMarkup(React.createElement(ConversationError, props));

test('a recoverable conversation error exposes one explicit action and keeps retries bounded', () => {
  const idle = render({ message: '实时连接已断开。', actionLabel: '重新连接', onAction() {} });
  assert.match(idle, /role="alert"/);
  assert.match(idle, /实时连接已断开。/);
  assert.match(idle, /class="conversation-error-action [^"]*"[^>]*>重新连接<\/button>/);
  assert.doesNotMatch(idle, /disabled|aria-busy/);

  const busy = render({ message: '实时连接已断开。', actionLabel: '重新连接', actionBusy: true, onAction() {} });
  assert.match(busy, /class="conversation-error-action [^"]*" disabled="" aria-busy="true">正在连接…<\/button>/);
  assert.equal((busy.match(/<button/g) || []).length, 1);
});

test('ordinary dismiss-only errors do not gain a reconnect action', () => {
  const html = render({ message: '执行失败。', onDismiss() {} });
  assert.doesNotMatch(html, /conversation-error-action|重新连接/);
  assert.match(html, /aria-label="关闭错误提示"/);
});

test('long errors retain the complete reason behind a compact disclosure', () => {
  const message = '执行失败。\n' + '详细原因'.repeat(50);
  const html = render({ message });
  assert.match(html, /<svg[^>]*aria-hidden="true"/);
  assert.match(html, /class="reply-card-title">执行失败。<\/span>/);
  assert.ok(html.includes('<pre>' + message + '</pre>'));
  assert.equal((html.match(/<details/g) || []).length, 1);
});

test('member recovery keeps the original error and a single action outside its disclosure', () => {
  const message = '401 Unauthorized\nservice failed';
  const html = renderToStaticMarkup(React.createElement(ThreadErrorNotice, {
    id: 'turn-error-1', role: 'alert', message, substate: 'failed',
    actions: React.createElement('button', { type: 'button' }, '继续执行'),
  }));
  assert.match(html, /class="reply-card t2-msg-error-card"/);
  assert.match(html, /id="turn-error-1"/);
  assert.match(html, /data-tone="error"/);
  assert.match(html, /t2-msg-error-summary">引擎认证失败/);
  assert.ok(html.includes('<pre>' + message + '</pre>'));
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.match(html, /继续执行<\/button>.*<details/);
});

test('interruptions and historical errors can render silently without empty controls', () => {
  const stopped = renderToStaticMarkup(React.createElement(ReplyNotice, {
    role: 'status', tone: 'warning', children: '本轮已中断',
  }));
  assert.match(stopped, /role="status"/);
  assert.match(stopped, /data-tone="warning"/);
  assert.doesNotMatch(stopped, /<details|reply-card-actions|role="alert"/);
  const historical = render({ message: '失败', announce: false });
  assert.doesNotMatch(historical, /<details|reply-card-actions|role="alert"/);
  const paused = renderToStaticMarkup(React.createElement(ThreadErrorNotice, { substate: 'stopped' }));
  assert.match(paused, /data-tone="warning"/);
  assert.match(paused, /执行已手动停止/);
  assert.doesNotMatch(paused, /<details|reply-card-actions|role="alert"/);
});
