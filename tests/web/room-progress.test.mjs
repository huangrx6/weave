import assert from 'node:assert/strict';
import test from 'node:test';
import { roomActionSummary, roomProgress } from '../../web/src/features/team/room-progress.ts';
import { partitionRoomTraceSteps, visibleRoomTraceSteps } from '../../web/src/features/team/room-trace-text.ts';
import { roomCommandPurpose, previewRoomCommand } from '../../web/src/features/team/room-command-preview.ts';

const note = (id, text) => ({ kind: 'text', id, text });
const command = (id, status = 'completed') => ({ kind: 'tool', id, name: 'bash', arguments: {command:'git status'}, status });
const first = note('a', '先核对分支。');
const second = note('b', '分支有改动，再检查构建。');
const thought = { kind: 'thinking', id: 't', text: 'PRIVATE' };

test('compaction stays between runs and does not promote progress into an answer', () => {
  const compact = {kind:'compaction', id:'c', status:'running', manual:false};
  const streaming = [first, command('1'), compact];
  const live = partitionRoomTraceSteps(streaming, first.text, {settled:false});
  assert.equal(live.trailingText, '');
  assert.deepEqual(visibleRoomTraceSteps(live.processSteps, '', [], true, false, true), streaming);
  for (const status of ['completed', 'failed', 'pending', 'skipped', 'cancelled']) {
    const step = {...compact, status};
    const steps = [first, command('1'), step, command('2'), second];
    const { processSteps, trailingText } = partitionRoomTraceSteps(steps, '', {finalContent:second.text});
    assert.equal(trailingText, second.text);
    const parts = roomProgress(processSteps);
    assert.deepEqual(parts.map(p => p.kind), ['text', 'work', 'compaction', 'work']);
    assert.deepEqual(parts[2], step);
  }
});

test('late compaction leaves one final answer and cannot expose an earlier private block', () => {
  const step = {kind:'compaction', id:'c', status:'completed', manual:true};
  const result = partitionRoomTraceSteps([first, command('1'), second, step], '', {finalContent: second.text});
  assert.deepEqual(result.processSteps, [first, command('1'), step]);
  assert.equal(result.trailingText, second.text);
  const tail = note('end', 'PRIVATE</think>公开');
  const masked = partitionRoomTraceSteps([note('x', '<think>'), command('1'), tail, step], '', {finalContent:tail.text});
  assert.equal(masked.trailingText, '公开');
  assert.deepEqual(masked.processSteps, [command('1'), step]);
});

test('short action labels describe live work and only count distinct known files as files', () => {
  const read = {kind:'read', status:'completed', target:'App.tsx', file:'web/App.tsx'};
  const search = {kind:'search', status:'running', target:'openFile', output:'PRIVATE'};
  assert.deepEqual(roomActionSummary([read, search], true),
    {kind:'search', active:true, label:'正在搜索「openFile」'});
  const label = (...actions) => roomActionSummary(actions, false).label;
  assert.equal(label(read, {...read, file:'app/App.tsx'}), '已读取 2 个文件');
  assert.equal(label(read, read), '已读取 2 次');
  assert.equal(label(read, {...read, file:undefined}), '已读取 2 次');
  assert.equal(label(read, {...search, status:'failed'}, {kind:'command', status:'completed'}), '已读取 App.tsx，执行 1 条命令');
  assert.doesNotMatch(label({...read, status:'failed'}), /^已/);
});

test('public passages anchor consecutive work in exact order, including a failure and retry', () => {
  const steps = [thought, first, command('1'), command('2','failed'), command('3'), second, command('4','running')];
  const parts = roomProgress(steps);
  assert.deepEqual(parts.map(p => p.kind === 'text' ? p.text : [p.tools, p.failed]),
    [[0, 0], first.text, [3, 1], second.text, [1, 0]]);
  assert.deepEqual(parts.flatMap(part => part.kind === 'text' ? [part] : part.steps), steps);
  assert.deepEqual(roomProgress([]), []);
});

test('public progress stays visible once when the next tool starts and when a turn ends without a conclusion', () => {
  const steps = [first, command('1'), second];
  const fallback = first.text + '\n\n' + second.text;
  const live = partitionRoomTraceSteps(steps, fallback, {settled: false});
  assert.equal(live.trailingText, second.text);
  for (const settled of [false, true]) {
    const raw = [...steps, command('2', settled ? 'completed' : 'running')];
    const result = partitionRoomTraceSteps(raw, fallback, {settled});
    assert.deepEqual(result.processSteps, raw);
    assert.equal(result.trailingText, '');
  }
  const legacy = partitionRoomTraceSteps([{kind:'text',text:'旧回复'}, command('old')], '旧回复', {settled:true});
  assert.equal(legacy.trailingText, '旧回复');
});

test('the final answer is not repeated in the journal and reasoning markup stays private', () => {
  const answer = '构建通过。';
  const mixed = [note('a', '<think>PRIVATE</think>公开说明'), command('1'), second, note('c', answer)];
  const parts = partitionRoomTraceSteps(mixed, '', {settled:true, finalContent:answer});
  assert.equal(parts.trailingText, answer);
  assert.deepEqual(roomProgress(parts.processSteps).filter(x => x.kind === 'text').map(x => x.text), ['公开说明', second.text]);
});

test('command labels prefer a short public purpose and never turn the original command into a purpose', () => {
  assert.equal(roomCommandPurpose('some-run', '确认依赖的版本范围'), '确认依赖的版本范围');
  assert.equal(roomCommandPurpose('some-run', 'some-run'), '');
  assert.equal(roomCommandPurpose('some-run', 'cat ~/.config'), '');
  const git = 'git status -sb';
  assert.equal(roomCommandPurpose(git, undefined, previewRoomCommand(git)), '检查是否有未提交的改动');
});
