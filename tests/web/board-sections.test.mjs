import test from 'node:test';
import assert from 'node:assert/strict';
import { openingSlide, storyForTurn } from '../../web/src/features/team/board-cast.ts';
import { liveSectionReader, paperPassages } from '../../web/src/features/team/board-sections.ts';

const project = (prose, live, read) => storyForTurn({ steps: [], remark: '', prose, live }, read).sheet;
const table = '| 时间 | 耗时 |\n|---|---|\n|09:00|2 ms|\n|10:00|4 ms|\n|11:00|0 ms|';
const steps = '## 行程\n3. **拍照**：保留 \x60RAW\x60。\n4. 录音。';
const checklist = '## 随身物品\n- [ ] 雨伞\n- [x] 牛奶';
const code = '~~~\n首页 32 ms，文章 10 ms。\n~~~';
const facts = '首页 12 ms，文章 48 ms。仅限周一。';
const article = ['🌲 记录', steps, code, facts, table, '## 补给\n- 水\n- 牛奶', '明天继续。'].join('\n\n');

test('a transformation opens with just the requested input and output', () => {
  assert.deepEqual(openingSlide('帮我把这趟旅行整理成一支短片')?.map,
    { kind: 'change', from: '这趟旅行', to: '一支短片' });
  assert.equal(openingSlide('不要把这趟旅行剪成短片')?.map, undefined);
});

for (const live of [true, false]) {
  test('Markdown and figures share one public source in reading order, live=' + live, () => {
    const { drawings, passages } = project(article, live);
    assert.deepEqual(drawings.map(d => d.view), ['steps', 'bars', 'trend', 'topics']);
    assert.deepEqual(passages, ['🌲 记录', code, '', '', '明天继续。']);
    assert.deepEqual(drawings[0].nodes.map(n => n.ordinal), [3, 4]);
    assert.equal(drawings[0].nodes[0].detail, '保留 \x60RAW\x60。');
    assert.equal(drawings[1].limits[0].quote, '仅限周一。');
    assert.deepEqual(drawings[2].nodes.map(n => n.value), ['2 ms', '4 ms', '0 ms']);
    assert.equal(drawings[2].nodes.at(-1).ratio, 0);
    for (const { beat } of drawings) assert.equal(article.slice(beat.start, beat.end), beat.quote);
    assert.equal(paperPassages(article, [...drawings].reverse()), undefined);
    assert.equal(paperPassages(article.replace('录音', '剪辑'), drawings), undefined);
    assert.equal(project(article + '\n\n[补充]: /notes', live).passages, undefined);
    const twice = project([steps, '第二天', steps].join('\n\n'), live);
    assert.equal(new Set(twice.drawings.map(d => d.key)).size, 2);
    assert.deepEqual(twice.passages, ['', '第二天', '']);
  });

  test('preserve uncertain, quoted and complex Markdown without unsupported facts, live=' + live, () => {
    for (const prose of ['## 示例\n\n' + steps.replace('## ', '### ') + '\n\n' + table,
      '## 预期表现\n\n' + table, table.replace('10:00', '09:12'),
      '例如：\n\n- 甲\n- 乙。', '> 首页 12 ms，文章 48 ms。\n> - 甲\n> - 乙。',
      '- 水果\n  - 苹果\n  - 梨\n- 牛奶。', '- [x] 雨伞\n- 饮料。', code, '我检查了登录、上传。']) {
      assert.equal(project(prose, live).drawings.length, 0, prose);
    }
    assert.equal(project('登录通过，上传失败。更正：会议顺延。', live).drawings.length, 1);
    assert.equal(project('三款水果：苹果、香蕉和橙子。', live).drawings[0].nodes.length, 3);
    const ten = Array.from({ length: 10 }, (_, i) => '首页 ' + (12 + i) + ' ms，文章 48 ms。').join('\n\n');
    assert.deepEqual(project(ten, live).drawings.map(d => d.beat.quote), ten.split('\n\n'));
  });
}

test('reused turns keep incomplete words in the tail and notice equal-length fixes', () => {
  const read = liveSectionReader();
  const run = prose => project(prose, true, read);
  const initial = run(checklist + '\n- [ ] 地');
  assert.equal(initial.passages.at(-1), '- [ ] 地');
  const [list] = initial.drawings;
  assert.deepEqual(list.nodes.map(n => n.checked), [false, true]);
  assert.ok(!list.say.includes('地'));
  const revised = run(checklist.replace('[ ]', '[x]') + '\n- [ ] 地图。');
  assert.equal(revised.drawings[0].key, list.key);
  assert.deepEqual(revised.drawings[0].nodes.map(n => n.checked), [true, true, false]);
  const tail = table + '\n|12:00|7';
  for (const suffix of ['|', '|12', '|12:00|', '|12:00|7']) {
    assert.equal(run(table + '\n' + suffix).drawings[0].nodes.length, 3, suffix);
  }
  assert.equal(run(tail + '0 ms|').drawings[0].nodes.at(-1).value, '70 ms');
  assert.equal(run(table.replace('4 ms', '7 ms')).drawings[0].nodes[1].value, '7 ms');
  assert.equal(run('现在重新开始。').drawings.length, 0);
  const safe = run(steps + '\n\n开场。<think>PRIVATE\n\n' + checklist);
  assert.doesNotMatch(JSON.stringify(safe), /PRIVATE|随身物品/);
});

test('appending complete chapters, fences and corrections matches a fresh public snapshot at each boundary', () => {
  const read = liveSectionReader();
  let source = '';
  const check = () => assert.deepEqual(project(source, true, read), project(source, true));
  for (const part of [article, '## 预期\n### 子标题\n' + table, '## 现场记录\n' + facts,
    '~~~\n## 活动内容\n' + steps + '\n~~~', '## 📚 资料\n- [资料]\n- 书籍。', checklist,
    '### 测量\n' + table, '更正：耗时仍需核对。', '[资料]: /book']) {
    for (const line of part.split('\n')) {
      source += line + '\n';
      check();
    }
    source += '\n';
  }
  source = article.replace('保留', '复制');
  check();
  source += '\n\n' + table;
  check();
});
