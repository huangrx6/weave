// Copied into a private directory by ../qa-durable-upgrade.mjs.
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels, fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openDurableStorage } from './durable-storage.cjs';

const turn = Number(process.argv[2]);
const expected = Array.from({ length: turn + 1 }, (_, n) => ['问题 ' + n, '回复 ' + n]).flat();
const texts = messages => messages.map(message =>
  typeof message.content === 'string' ? message.content : message.content.map(part => part.text).join(''));
const faux = fauxProvider({ provider: 'faux', models: [{ id: 'probe', name: 'Compatibility probe' }] });
const models = createModels();
models.setProvider(faux.provider);
let request;
faux.setResponses([input => {
  request = texts(input.messages);
  return fauxAssistantMessage(expected.at(-1));
}]);
const storage = await openDurableStorage('../synthetic.sqlite', { prefix: 'weave_durable_' });
const harness = await Harness.open(storage, { registry: createRegistry(), models }, ctx);
try {
  const conversation = await harness.root(ctx, { agent: { model: { provider: 'faux', modelId: 'probe' } } });
  const submission = await conversation.submit({ type: 'input', content: expected.at(-2) }, ctx);
  assert.equal((await submission.wait(ctx)).status, 'done');
  assert.deepEqual(request, expected.slice(0, -1));
  const page = await conversation.entries({ order: 'ascending' }, 100, undefined, ctx);
  assert.deepEqual(texts(page.items.flatMap(entry => entry.model ?? [])), expected);
} finally {
  await harness.close(ctx);
  await storage.close(ctx);
}
