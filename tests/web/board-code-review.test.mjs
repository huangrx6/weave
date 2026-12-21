import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRounds } from '../../web/src/features/team/board.ts';
import { readCodeReview, reviewNodes } from '../../web/src/features/team/board-code-review.ts';

function report(id, fields, turnNo = 1) {
  return { id, kind: 'system_notice', turnNo, content: '', payload: { reviewVerdict: 'commented', ...fields } };
}

test('code reviews follow the reviewed attempt across retries, branches and late arrivals without changing the answer', () => {
  const answer = (id, turnNo, userEventId) => ({
    id, kind: 'agent_turn', turnNo, content: 'answer ' + id, resolved: true, payload: { userEventId },
  });
  const late = report('late', { answerEventId: 'a', reviewVerdict: 'approved' }, 2);
  const rounds = projectRounds([
    { id: 'q', kind: 'user_message', turnNo: 1, content: 'task', payload: {} },
    answer('a', 1, 'q'), answer('retry', 1, 'q'), answer('b', 2),
    report('old', { notesCount: 3 }), late, late,
    report('lost', { answerEventId: 'missing' }), report('other', { answerEventId: 'b' }),
  ]);
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].source, 'answer retry');
  assert.equal(rounds[0].evidence, undefined);
  assert.deepEqual(rounds[0].codeReviews.map(r => r.id), ['old', 'late']);
  assert.equal(rounds[0].codeReviews[0].total, 3);
  assert.equal(rounds[0].codeReviews[0].notes.length, 0);
  assert.equal(rounds[0].codeReviews[1].label, '审查通过');
  assert.deepEqual(rounds[1].codeReviews.map(r => r.id), ['other']);
  assert.equal(readCodeReview({ ...late, kind: 'agent_turn' }), undefined);
});

test('legacy mixed markdown and JSON displays the summary, prioritizes must-fix notes and never claims a partial report passed', () => {
  const json = JSON.stringify({ summary: '边界缺失', verdict: 'changes_requested', notes: [
    { filePath: './src/app.ts', severity: 'question', body: '为什么？' }, null,
    { filePath: 'src/app.ts', severity: 'must_fix', body: '缺少清理', startLine: 3, endLine: 5 },
  ] });
  const summary = '核对 {a,b}\n```json\n' + json + '\n```';
  const r = readCodeReview(report('r', { summary }));
  assert.equal(r.summary, '边界缺失');
  assert.equal(r.label, '建议修改');
  assert.equal(r.mustFix, 1);
  assert.equal(r.fileCount, 1);
  assert.equal(r.notes[0].location, 'L3–5');
  const partial = readCodeReview(report('x', { summary: summary.slice(0, -10), reviewVerdict: 'approved' }));
  assert.equal(partial.label, '报告不完整');
  assert.equal(partial.summary, '核对 {a,b}');
});

test('a blocking item beyond stored annotations remains visible in the conclusion', () => {
  const r = readCodeReview(report('r', { reviewVerdict: 'approved', mustFixCount: 1, findingsCount: 25,
    reviewNotes: Array(24).fill({ filePath: 'src/x', severity: 'suggestion', body: '调整' }) }));
  assert.equal(r.label, '建议修改');
  assert.equal(r.total, 25);
  assert.equal(r.mustFix, 1);
  assert.equal(r.notes.length, 24);
});

test('a review keeps one graph identity across progress and results, without creating a question or following a newer branch', () => {
  const events = [
    { id: 'a', kind: 'agent_turn', payload: {}, content: 'first', resolved: true },
    report('legacy', { answerEventId: 'a' }),
    { id: 'b', kind: 'agent_turn', payload: {}, content: 'second', resolved: true },
  ];
  const progress = { reviewId: 'live', active: true, answerEventId: 'a', stage: 'reading' };
  const before = projectRounds(events);
  const running = reviewNodes(before, progress);
  assert.deepEqual(running.map(n => n.id), ['review:legacy', 'review:live']);
  assert.equal(running[1].owner, 'a');
  assert.equal(running[1].number, 2);
  assert.equal(running[1].progress.stage, 'reading');
  const after = projectRounds([...events, report('done', { answerEventId: 'a', reviewId: 'live' })]);
  assert.equal(after.length, before.length);
  const completed = reviewNodes(after, progress);
  assert.equal(completed[1].progress, undefined);
  assert.equal(completed[1].report.id, 'done');
  assert.deepEqual(completed.map(n => n.id), running.map(n => n.id));
  assert.deepEqual(reviewNodes(after), completed);
  assert.equal(reviewNodes(before, { ...progress, answerEventId: 'gone' }).length, 1);
});
