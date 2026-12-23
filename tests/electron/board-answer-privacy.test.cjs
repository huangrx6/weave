'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { extractAnswerText } = require('../../electron/main/domains/team/board-answer.cjs');

test('the local director and redraw path exclude reasoning even if individual tag characters arrive separately', () => {
  const parts = [...'<THINKING>', 'PRIVATE', ...'</thinking>', '## 结果\n\n- 完成'];
  const steps = parts.map(text => ({ kind: 'text', text }));
  const content = parts.join('\n\n');
  for (const event of [
    { resolved: false, content },
    { resolved: true, content },
    { resolved: true, payload: { steps } },
    { resolved: true, payload: { finalContent: content } },
  ]) {
    assert.equal(extractAnswerText(event), '## 结果\n\n- 完成');
  }
  assert.equal(extractAnswerText({ resolved: true, content: '前文<thi\n\nnk>PRIVATE</th\n\nink>后文' }), '前文\n后文');
  assert.equal(extractAnswerText({ resolved: false, content: '前文<thi\n\nnk' }), '前文');
  assert.equal(extractAnswerText({ resolved: true, content: '前文<thi\n\nnk>PRIVATE' }), '前文');
});

test('split samples inside fenced Markdown stay literal and only exact tag matches are repaired', () => {
  const content = ['~~~xml', '<thi', 'nk>示例</think>', '~~~', '标记是 `<thi', 'nk>`。', 'a <', 'b', '<thi', 'ng>'].join('\n\n');
  assert.equal(extractAnswerText({ resolved: true, content }), content);
});
