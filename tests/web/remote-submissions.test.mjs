import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationSubmissions } from '../../remote/client-ui/submissions.ts';

test('a delayed receipt does not duplicate a send or affect other conversations', async () => {
  const outbox = new ConversationSubmissions();
  const first = Promise.withResolvers();
  const calls = [];
  const submit = params => { calls.push(params); return first.promise; };
  const send = () => outbox.send('one', 'hello', () => 'id-1', submit);
  const pending = send();
  assert.equal(outbox.get('one').status, 'sending');
  outbox.dismiss('one');
  assert.equal(await send(), undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(await outbox.send('two', 'hello', () => 'id-2', async () => ({})), {});
  assert.equal(outbox.get('one').status, 'sending');
  first.resolve({ status: 'queued' });
  assert.equal((await pending).status, 'queued');
  assert.equal(outbox.get('one'), undefined);
});

test('a lost acknowledgement keeps the original text and id through an explicit retry', async () => {
  const outbox = new ConversationSubmissions();
  const states = [];
  const unsubscribe = outbox.subscribe(() => states.push(outbox.get('one')?.status));
  await outbox.send('one', 'first', () => 'original', async () => { throw new Error('timeout'); });
  assert.equal(outbox.get('one').text, 'first');
  assert.equal(await outbox.send('one', 'different', assert.fail, assert.fail), undefined);
  const receipt = await outbox.send('one', 'first', assert.fail, async params => {
    assert.deepEqual(params, { convId: 'one', text: 'first', clientRequestId: 'original' });
    return { deduplicated: true };
  });
  assert.equal(receipt.deduplicated, true);
  assert.deepEqual(states, ['sending', 'unknown', 'sending', undefined]);
  unsubscribe();
});

test('a refused submission is recoverable and expired retries never reach the transport', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  const outbox = new ConversationSubmissions();
  await outbox.send('one', 'draft', () => 'old', async () => {
    throw Object.assign(new Error('拒绝写入'), { code: 'DENIED' });
  });
  assert.equal(outbox.get('one').status, 'failed');
  assert.match(outbox.get('one').error, /拒绝写入/);
  t.mock.timers.tick(24 * 3600000);
  await outbox.send('one', 'draft', assert.fail, assert.fail);
  assert.match(outbox.get('one').error, /时限/);
  outbox.dismiss('one');
  assert.equal(outbox.get('one'), undefined);
  await outbox.send('one', 'changed', () => 'new', async () => ({ status: 'rejected' }));
  assert.equal(outbox.get('one').status, 'failed');
  assert.equal(outbox.get('one').clientRequestId, 'new');
});
