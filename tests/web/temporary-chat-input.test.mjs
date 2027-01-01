import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chatComposerMenu,
  longChatText,
  temporaryChatCanSubmit,
  temporaryChatEnterAction,
} from '../../web/src/features/temporary-chat/temporary-chat-input.ts';

test('chat folds only the new paste and respects the shared character, byte and line budgets', () => {
  assert.equal(longChatText('a'.repeat(12_000), []), undefined);
  const pasted = 'a'.repeat(12_000);
  const first = longChatText(pasted, [], '问').file;
  assert.deepEqual(first, { name: '长文本.txt', text: pasted });
  const second = longChatText('中'.repeat(8001), [first]).file;
  assert.equal(second.name, '长文本 2.txt');
  assert.equal(longChatText('a\n'.repeat(240), [second]).file.name, first.name);
  assert.ok(longChatText(pasted + 'a', Array(8).fill(first)).error);
  assert.ok(longChatText('a'.repeat(88_001), [first]).error);
  assert.equal(longChatText('a'.repeat(88_000), [first]).file.text.length, 88_000);
  assert.equal(longChatText(' '.repeat(12_001), []), undefined);
});

test('chat slash looks up skills in the same catalog as $ without enabling project commands', () => {
  const menu = chatComposerMenu('/', 1);
  assert.equal(menu.kind, 'capability');
  assert.equal(menu.capabilityType, 'skill');
  assert.equal(chatComposerMenu('/周报', 3, menu).query, '周报');
  assert.equal(chatComposerMenu('看 /tmp', 6), null);
  assert.equal(chatComposerMenu('/tmp/path', 9), null);
  assert.equal(chatComposerMenu('$', 1).capabilityType, undefined);
  assert.equal(chatComposerMenu('{{', 2).kind, 'secret');
});

const ready = {
  draft: '只在内存里的消息',
  imageCount: 0,
  modelRef: 'provider/model',
  unavailable: false,
  busy: false,
};

test('temporary chat submits only with a usable model and real content', () => {
  assert.equal(temporaryChatCanSubmit(ready), true);
  assert.equal(temporaryChatCanSubmit({ ...ready, draft: '   ', imageCount: 1 }), true);
  assert.equal(temporaryChatCanSubmit({ ...ready, draft: '', imageCount: 0 }), false);
  assert.equal(temporaryChatCanSubmit({ ...ready, modelRef: '' }), false);
  assert.equal(temporaryChatCanSubmit({ ...ready, unavailable: true }), false);
  assert.equal(temporaryChatCanSubmit({ ...ready, busy: true }), false);
  assert.equal(temporaryChatCanSubmit({ ...ready, readingImages: true }), false);
});

test('temporary chat Enter keeps IME ownership and Shift+Enter native', () => {
  const enter = { ...ready, key: 'Enter', shiftKey: false, altKey: false, isComposing: false, keyCode: 13 };
  assert.equal(temporaryChatEnterAction(enter), 'send');
  assert.equal(temporaryChatEnterAction({ ...enter, readingImages: true }), 'wait');
  for (const overrides of [
    { isComposing: true },
    { isComposing: false, keyCode: 229 },
    { shiftKey: true },
    { altKey: true },
    { modelRef: '' },
    { unavailable: true },
  ]) {
    assert.equal(temporaryChatEnterAction({ ...enter, ...overrides }), 'none');
    if (overrides.shiftKey || overrides.altKey || overrides.isComposing || overrides.keyCode) {
      assert.equal(temporaryChatEnterAction({ ...enter, ...overrides, readingImages: true }), 'none');
    }
  }
  assert.equal(temporaryChatEnterAction({ ...enter, key: 'a' }), 'none');
});
