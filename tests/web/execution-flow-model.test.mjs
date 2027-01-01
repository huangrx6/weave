import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExecutionPhases } from '../../web/src/features/conversation/tasks/execution-flow-model.ts';
import { buildNarrativePhases, buildNarrativeSteps } from '../../web/src/features/conversation/transcript/narrative-stream-model.ts';

const thinkingEntry = (key, text, live = false) => ({
  kind: 'thinking',
  key,
  live,
  block: { type: 'thinking', thinking: text },
});

const toolEntry = (key, id, name, args = {}, live = false) => ({
  kind: 'tool',
  key,
  live,
  call: { type: 'toolCall', id, name, arguments: args },
});

const okResult = (text = 'ok') => ({ role: 'toolResult', content: [{ type: 'text', text }], isError: false });
const errResult = (text = 'failed') => ({ role: 'toolResult', content: [{ type: 'text', text }], isError: true });

test('clusters mixed command-thought loops without splitting and preserves chronological verify images', () => {
  const entries = [
    thinkingEntry('t0', '检查代码结构'),
    toolEntry('e1', 'r1', 'read', { path: 'src/a.ts' }),
    toolEntry('e2', 'r2', 'grep', { pattern: 'foo' }),
    thinkingEntry('t1', '准备构建'),
    toolEntry('e3', 'c1', 'bash', { command: 'pnpm build' }),
    thinkingEntry('t2', '构建报错，继续查'),
    toolEntry('e4', 'c2', 'bash', { command: 'pnpm test' }),
    toolEntry('e5', 'b1', 'mcp__chrome__take_screenshot', {}),
    toolEntry('e6', 'e1', 'edit', { path: 'src/a.ts' }),
  ];
  const results = new Map([
    ['r1', okResult('code')],
    ['r2', okResult('match')],
    ['c1', errResult('syntax error')],
    ['c2', okResult('passed')],
    ['b1', okResult('screenshot')],
    ['e1', okResult('updated')],
  ]);
  const toolImages = new Map([
    ['b1', [{ src: 'data:image/png;base64,IMG1', alt: 'screen' }]],
  ]);

  const phases = buildExecutionPhases(entries, results, toolImages);
  assert.deepEqual(phases.map((p) => p.category), ['explore', 'command', 'verify', 'edit']);
  assert.equal(phases[0].id, 'phase-t0');
  assert.equal(phases[1].errorCount, 1);
  assert.equal(phases[1].status, 'error');
  assert.equal(phases[1].toolCount, 2);
  assert.equal(phases[2].images.length, 1);
  assert.equal(phases[3].toolCount, 1);
});

test('streaming morphs an initial thinking phase in-place into the first tool phase without ID drift', () => {
  const liveThought = [thinkingEntry('0-0', '先读配置', true)];
  const step1Phases = buildExecutionPhases(liveThought, new Map());
  assert.equal(step1Phases.length, 1);
  assert.equal(step1Phases[0].id, 'phase-0-0');
  assert.equal(step1Phases[0].category, 'plan');
  assert.equal(step1Phases[0].status, 'running');

  const withRead = [
    thinkingEntry('0-0', '先读配置', false),
    toolEntry('0-1', 'call-1', 'read', { path: 'package.json' }, true),
  ];
  const step2Phases = buildExecutionPhases(withRead, new Map());
  assert.equal(step2Phases.length, 1);
  assert.equal(step2Phases[0].id, 'phase-0-0');
  assert.equal(step2Phases[0].category, 'explore');
  assert.equal(step2Phases[0].status, 'running');
});

test('parallel subagent calls stay together in chronological order', () => {
  const entries = [
    toolEntry('0-0', 'r1', 'read', { path: 'README.md' }),
    toolEntry('0-1', 'a1', 'subagent', { role: '前端开发' }),
    toolEntry('0-2', 'a2', 'subagent', { role: '后端开发' }),
    toolEntry('0-3', 'c1', 'bash', { command: 'pnpm test' }),
  ];
  const results = new Map([
    ['r1', okResult()],
    ['a1', okResult()],
    ['a2', okResult()],
    ['c1', okResult()],
  ]);
  const phases = buildExecutionPhases(entries, results);
  assert.deepEqual(phases.map(p => p.category), ['explore', 'agent', 'command']);
  assert.deepEqual(phases[1].entries.map(entry => entry.call.id), ['a1', 'a2']);
});

test('the flat journal preserves the grouped timeline, including tool images, diffs and unfinished work', () => {
  const entries = [
    thinkingEntry('thought', '查看页面'),
    toolEntry('screen', 's1', 'take_screenshot'),
    toolEntry('read', 'r1', 'read', { path: 'README.md' }),
    toolEntry('screen2', 's2', 'take_screenshot'),
    toolEntry('write', 'w', 'write', { path: 'test.ts', content: 'hello' }),
    toolEntry('error', 'e', 'bash', { command: 'exit 1' }),
    toolEntry('missing', 'm', 'read'),
    toolEntry('live', 'l', 'bash', {}, true),
  ];
  const results = new Map(['s1', 's2', 'r1', 'w'].map(id => [id, okResult()]));
  results.set('e', errResult());
  const images = new Map([['s1', [{ src: 'data:image/png;base64,IMG1', alt: 'screen' }]]]);
  const steps = buildNarrativeSteps(entries, results, images);
  assert.deepEqual(steps.map(step => step.key), entries.map(entry => entry.key));
  assert.deepEqual(steps, buildNarrativePhases(entries, results, images).flatMap(phase => phase.steps));
});

test('repeated browser checks merge linearly without changing source entries or image arrays', () => {
  const entries = [];
  const results = new Map();
  const images = new Map();
  for (let i = 0; i < 80; i++) {
    const id = String(i);
    const read = 'read' + i;
    entries.push(toolEntry(id, id, 'take_screenshot'));
    images.set(id, Object.freeze([{ src: id, alt: 'screen' }]));
    results.set(id, i === 10 ? errResult() : okResult());
    if (i < 79) entries.push(toolEntry(read, read, 'read', { path: 'README.md' }));
    if (i !== 50) results.set(read, okResult());
  }
  const phases = buildNarrativePhases(Object.freeze(entries), results, images);
  assert.equal(phases.length, 1);
  const [phase] = phases;
  assert.equal(phase.category, 'verify');
  assert.equal(phase.status, 'error');
  assert.equal(phase.errorCount, 1);
  assert.equal(phase.incompleteCount, 1);
  assert.equal(phase.toolCount, 159);
  assert.deepEqual(phase.entries, entries);
  assert.deepEqual(phase.images, [...images.values()].flat());
});
