import assert from 'node:assert/strict';
import test from 'node:test';
import { displayedThinkingLevel, modelChoice } from '../../web/src/types/model-types.ts';

test('a staged model change discards unsupported effort and preserves the model default', () => {
  const small = { id: 'p/small', name: 'Small', thinkingLevels: ['low', 'medium', 'high'], defaultThinkingLevel: 'low' };
  const large = { ...small, id: 'p/large', thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'], defaultThinkingLevel: 'max' };
  const plain = { id: 'p/plain', name: 'Plain', thinkingLevels: [] };
  assert.equal(modelChoice(large, 'xhigh').effectiveThinkingLevel, 'xhigh');
  assert.equal(displayedThinkingLevel(modelChoice(large, 'default')), 'max');
  assert.equal(displayedThinkingLevel(modelChoice(large, 'high')), 'high');
  assert.equal(displayedThinkingLevel(modelChoice(plain, 'default')), undefined);
  const selected = modelChoice(small, 'xhigh');
  assert.deepEqual(selected.thinkingLevels, ['default', ...small.thinkingLevels]);
  assert.equal(selected.thinkingLevel, 'default');
  assert.equal(selected.effectiveThinkingLevel, 'low');
  assert.deepEqual(modelChoice(undefined, 'high').thinkingLevels, ['default']);
});
