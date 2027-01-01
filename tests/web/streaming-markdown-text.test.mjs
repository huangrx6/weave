import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STREAMING_MARKDOWN_FREEZE_MIN,
  STREAMING_MARKDOWN_INTERVAL_MS,
  STREAMING_MARKDOWN_LIVE_CHARS,
  shouldFlushStreamingMarkdown,
  splitStreamingMarkdown,
} from '../../web/src/shared/markdown/streaming-markdown-text.ts';

test('first streaming paint flushes immediately', () => {
  assert.deepEqual(shouldFlushStreamingMarkdown(0, 10), { flush: true, waitMs: 0 });
});

test('tokens inside the interval are deferred', () => {
  const decision = shouldFlushStreamingMarkdown(100, 100 + STREAMING_MARKDOWN_INTERVAL_MS - 8);
  assert.equal(decision.flush, false);
  assert.equal(decision.waitMs, 8);
});

test('tokens after the interval flush again', () => {
  assert.deepEqual(
    shouldFlushStreamingMarkdown(100, 100 + STREAMING_MARKDOWN_INTERVAL_MS),
    { flush: true, waitMs: 0 },
  );
});

test('short answers stay entirely live', () => {
  assert.deepEqual(splitStreamingMarkdown('hello'), { frozen: '', live: 'hello' });
});

test('streaming never turns the second half of a table or fenced code into plain prose', () => {
  const table = '| File | Status |\n| --- | --- |\n' + '| index.ts | OK |\n'.repeat(100);
  assert.deepEqual(splitStreamingMarkdown(table, 400, 100), { frozen: '', live: table });
  for (const marker of ['````', '~~~']) {
    const lead = '已核对。'.repeat(150) + '\r\n\r\n';
    const code = marker + 'md\r\n' + 'line\r\n\r\n```\r\n\r\n'.repeat(50);
    assert.deepEqual(splitStreamingMarkdown(lead + code, 400, 100), { frozen: lead, live: code });
    const complete = lead + code + marker + '\r\n\r\n';
    const final = '结束。'.repeat(150);
    assert.deepEqual(splitStreamingMarkdown(complete + final, 400, 100), { frozen: complete, live: final });
  }
});

test('long answers freeze a settled prefix at a blank line', () => {
  const paragraphs = Array.from({ length: 80 }, (_, index) => (
    `Paragraph ${index + 1} with enough text to grow past the freeze threshold for streaming answers.`
  )).join('\n\n');
  assert.ok(paragraphs.length >= STREAMING_MARKDOWN_FREEZE_MIN);
  const parts = splitStreamingMarkdown(paragraphs);
  assert.ok(parts.frozen.length > 0);
  assert.ok(parts.live.length > 0);
  assert.ok(parts.live.length <= STREAMING_MARKDOWN_LIVE_CHARS + 200);
  assert.equal(parts.frozen + parts.live, paragraphs);
  assert.match(parts.frozen, /\n\n$/);
});

test('frozen prefix stays stable while the live tail grows a little', () => {
  const base = Array.from({ length: 80 }, (_, index) => (
    `Block ${index + 1} content goes here with enough characters for a stable frozen prefix.`
  )).join('\n\n');
  const first = splitStreamingMarkdown(base);
  const second = splitStreamingMarkdown(`${base} more`);
  assert.equal(second.frozen, first.frozen);
  assert.equal(second.live, `${first.live} more`);
});

test('paragraph-heavy replies only advance the settled prefix in batches', () => {
  const source = ('逐项核对退款金额，记录测试结果。'.repeat(4) + '\n\n').repeat(320);
  let previous = '';
  let revisions = 0;
  for (let size = 4_000; size <= 20_000; size += 64) {
    const text = source.slice(0, size);
    const { frozen, live } = splitStreamingMarkdown(text);
    assert.equal(frozen + live, text);
    assert.ok(frozen.startsWith(previous));
    assert.ok(live.length > 0 && live.length <= STREAMING_MARKDOWN_LIVE_CHARS + 66);
    if (previous !== frozen) revisions++;
    previous = frozen;
  }
  assert.ok(revisions <= 15, `settled prefix changed ${revisions} times over 251 updates`);
});

test('growing a long code fence does not move an already settled paragraph back into the live tail', () => {
  const lead = '已核对。'.repeat(250) + '\n\n';
  const code = '```js\n' + 'line();\n\n'.repeat(1000);
  for (const length of [3_200, 8_000]) {
    const live = code.slice(0, length);
    assert.deepEqual(splitStreamingMarkdown(lead + live), { frozen: lead, live });
  }
});
