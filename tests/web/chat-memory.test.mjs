import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function compile(name, imports = {}) {
  const url = new URL('../../web/src/features/temporary-chat/' + name + '.tsx', import.meta.url);
  const compiled = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, require: id => imports[id] ?? (id.startsWith('.') ? {} : require(id)) };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

const { styleDraft } = compile('ChatMemory');
const excerpt = '成果：为甲方收回 7654 元。\n问题：刘先生仍在等待解决。';

test('a writing draft describes the format without reusing the answer, names or numbers', () => {
  const draft = styleDraft(excerpt);
  assert.match(draft, /成果、问题/);
  assert.doesNotMatch(draft, /甲方|7654|刘先生/);
  assert.match(styleDraft('1. 王先生\n2. 李先生'), /编号/);
  assert.doesNotMatch(styleDraft('李先生已签约，新增了 11 名客户。'), /李先生|11/);
  assert.equal(styleDraft('无法推断写法的普通长段落'.repeat(12)), '');
});

test('remembering a style stages only a selection inside a completed personal answer', () => {
  const opened = [];
  const current = { id: 'chat', botId: 'bot' };
  const space = { bot: { id: 'bot' }, history: { current }, openMemory: (...args) => opened.push(args) };
  let menu;
  const { renderAnswerActions } = compile('ChatMessageTools', {
    react: { useState: () => [menu, value => { menu = value; }] },
    './chat-space-context': { useChatSpace: () => space },
    './conversation-guide': { publicAnswer: () => '公开正文' },
    '../../shared/ui/Toast': { useToast: () => ({ info() {} }) },
  });
  const remember = (msg = {}) => {
    menu = undefined;
    const element = renderAnswerActions([{ stopReason: 'stop', ...msg }], undefined, 'request');
    const render = () => element.type(element.props).props.children;
    render().find(child => child?.props?.['aria-label'] === '更多回答操作').props.onClick(event);
    return render().find(child => child?.props?.items).props.items.find(item => item.label === '记住这种写法');
  };
  const body = { contains: node => node === 'here', innerText: '仅当前回答' };
  const range = { startContainer: 'here', endContainer: 'outside' };
  const selection = { rangeCount: 1, getRangeAt: () => range, toString: () => excerpt };
  const event = { currentTarget: {
    ownerDocument: { getSelection: () => selection },
    closest: () => ({ querySelectorAll: () => [body] }),
  } };
  remember().run();
  selection.isCollapsed = true;
  remember().run();
  assert.equal(opened.length, 0);
  selection.isCollapsed = false;
  range.endContainer = 'here';
  remember().run();
  assert.equal(opened.length, 1);
  const [[bot, preview]] = opened;
  assert.equal(bot, 'bot');
  assert.deepEqual({ ...preview }, { chatId: 'chat', requestId: 'request', example: excerpt });
  // Chromium triple-click puts the end of the selection on the next control.
  range.endContainer = 'outside';
  body.innerText = excerpt;
  selection.toString = () => excerpt + '\n';
  remember().run();
  assert.equal(opened.length, 2);
  selection.toString = () => excerpt + '\n另一段回复';
  remember().run();
  assert.equal(opened.length, 2);
  assert.equal(remember({ stopReason: 'error' }), undefined);
  assert.equal(remember({ streaming: true }), undefined);
  assert.equal(remember({ chatSpeaker: { id: 'other' } }), undefined);
  for (const unavailable of [{ group: {} }, { archived: true }, { botMissing: true }, { botId: undefined }]) {
    space.history.current = { ...current, ...unavailable };
    assert.equal(remember(), undefined);
  }
});
