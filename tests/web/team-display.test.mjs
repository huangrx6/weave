import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDurationMs,
  resolveEngineInstallAction,
  roomIdleLabel,
  splitUnifiedPatchByFile,
} from '../../web/src/features/team/team-display.ts';
import {
  buildMergeHunks,
  composeMergedText,
  countUnresolvedHunks,
  hasRawConflictMarkers,
  mergedFileContent,
  pendingMergeCount,
  selectMergeVersion,
} from '../../web/src/features/team/team-merge-hunks.ts';

test('splitUnifiedPatchByFile splits standard, spaced, and UTF-8 octal-escaped git diff paths', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git "a/docs/my file.md" "b/docs/my file.md"',
    '--- "a/docs/my file.md"',
    '+++ "b/docs/my file.md"',
    '@@ -1 +1 @@',
    '-x',
    '+y',
    'diff --git a/docs/has b/a space.txt b/docs/has b/a space.txt',
    '--- a/docs/has b/a space.txt',
    '+++ b/docs/has b/a space.txt',
    '@@ -1 +1 @@',
    '-x',
    '+z',
    'diff --git a/__proto__ b/__proto__',
    'new file mode 100644',
    'diff --git "a/\\344\\270\\255.md" "b/\\344\\270\\255.md"',
    'deleted file mode 100644',
  ].join('\n');
  const map = splitUnifiedPatchByFile(patch);
  assert.ok(map['src/a.ts']?.includes('+new'));
  assert.ok(map['docs/my file.md']?.includes('+y'));
  assert.ok(map['docs/has b/a space.txt']?.includes('+z'));
  assert.ok(map['__proto__']?.includes('new file mode'));
  assert.ok(map['中.md']?.includes('deleted file mode'));
  assert.equal(splitUnifiedPatchByFile('')['constructor'], undefined);
});

test('formatDurationMs and resolveEngineInstallAction format accurately', () => {
  assert.equal(formatDurationMs(400), '<1s');
  assert.equal(formatDurationMs(75_000), '1m 15s');

  assert.deepEqual(
    resolveEngineInstallAction({ installCommand: 'npm install -g @anthropic-ai/claude-code', installHint: 'Claude' }),
    { kind: 'command', command: 'npm install -g @anthropic-ai/claude-code', hint: 'Claude' },
  );
  assert.deepEqual(
    resolveEngineInstallAction({ installCommand: '', installHint: '通过桌面端安装' }),
    { kind: 'note', hint: '通过桌面端安装' },
  );
});

test('整侧采纳保留原始换行，只有换行差异时仍需明确选择', () => {
  for (const [oursContent, theirsContent] of [['old\r\nline\r\n', 'new\nline'], ['one', 'one\n'], ['', '\n'], ['a\r\n', 'a\n']]) {
    const file = { kind: 'both_modified', oursContent, theirsContent };
    assert.ok(pendingMergeCount(selectMergeVersion(file)) > 0);
    assert.equal(mergedFileContent(selectMergeVersion(file, 'ours')), oursContent);
    assert.equal(mergedFileContent(selectMergeVersion(file, 'theirs')), theirsContent);
  }
});

test('three-way merge hunks compose clean output and clear conflict markers', () => {
  const ours = 'line1\nours-change\nline3\n';
  const theirs = 'line1\ntheirs-change\nline3\n';
  const { hunks, trailingNewline } = buildMergeHunks(ours, theirs);
  const conflict = hunks.find((h) => h.kind === 'conflict');
  assert.ok(conflict);
  assert.equal(countUnresolvedHunks(hunks, { [conflict.id]: 'pending' }), 1);
  assert.equal(countUnresolvedHunks(hunks, { [conflict.id]: 'theirs' }), 0);

  const merged = composeMergedText(hunks, { [conflict.id]: 'theirs' }, trailingNewline);
  assert.equal(hasRawConflictMarkers(merged), false);
  assert.equal(merged, theirs);
  const file = { kind: 'both_modified', oursContent: ours, theirsContent: theirs };
  assert.equal(pendingMergeCount(selectMergeVersion(file)), 1);
  assert.equal(mergedFileContent(selectMergeVersion(file, 'theirs')), theirs);
});

for (const [kind, deleted, kept] of [
  ['deleted_by_us', 'ours', 'theirs'],
  ['deleted_by_them', 'theirs', 'ours'],
]) {
  test(`merge requires an explicit decision for ${kind}, even if the other file is empty`, () => {
    const file = { kind, oursContent: '', theirsContent: '' };
    const pending = selectMergeVersion(file);
    assert.equal(pendingMergeCount(pending), 1);
    assert.throws(() => mergedFileContent(pending), /请选择/);
    const removed = selectMergeVersion(file, deleted);
    assert.equal(pendingMergeCount(removed), 0);
    assert.equal(mergedFileContent(removed), null);
    assert.equal(mergedFileContent(selectMergeVersion(file, kept)), '');
    file[kept + 'Content'] = '保留原换行\r\n';
    const keep = selectMergeVersion(file, kept);
    assert.equal(mergedFileContent(keep), '保留原换行\r\n');
    assert.equal(mergedFileContent({ ...keep, manualText: '' }), '');
    assert.equal(pendingMergeCount({ ...keep, manualText: '<<<<<<< HEAD\n' }), 1);
    assert.equal(mergedFileContent(selectMergeVersion(file, deleted)), null);
  });
}

test('an empty workspace and its invited members have no replies or completed tasks yet', () => {
  const lead = { id: 'th-1', roomId: 'th-1', displayState: 'ready', internalSubstate: 'draft' };
  const member = { ...lead, id: 'worker', internalSubstate: 'waiting_task' };
  assert.equal(roomIdleLabel(lead), '未开始');
  assert.equal(roomIdleLabel(member), '待命');
  assert.equal(roomIdleLabel({ ...member, internalSubstate: 'answered' }), undefined);
  assert.equal(roomIdleLabel({ ...lead, internalSubstate: 'answered' }), '空闲');
  assert.equal(roomIdleLabel({ ...lead, displayState: 'running' }), undefined);
});
