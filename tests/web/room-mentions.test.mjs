import test from 'node:test';
import assert from 'node:assert/strict';
import { createRehypeMentions } from '../../web/src/shared/markdown/rehype-mentions.ts';
import { mentions } from '../../electron/main/domains/temporary-chat/room-collaboration.cjs';

const names = ['DevCheck','SpecCheck','审阅','审阅助手'];
const roster = names.map((name, id) => ({ id, name }));
const transform = createRehypeMentions(names)();
const text = value => ({ type:'text', value });
const element = (tagName, value) => ({type:'element',tagName,children:[text(value)]});
function marks(children) {
  const tree = { type:'root', children };
  transform(tree);
  function walk(node) {
    if (node.tagName === 'mark') return [node.children[0].value];
    return node.children?.flatMap(walk) ?? [];
  }
  return walk(tree);
}

test('address candidates and inline labels agree on full-width and quoted names', () => {
  for (const [body, expected] of [
    ['请 @SpecCheck、＠审阅助手 核对', ['@SpecCheck','＠审阅助手']],
    ['举例“@SpecCheck” 「@审阅」 『＠审阅助手』 "@SpecCheck"。', []],
    ['dev@SpecCheck.org @SpecCheck-dev @审阅2 @所有人', []],
    ['举例「@SpecCheck 核对」请 @审阅。', ['@审阅']],
  ]) {
    assert.deepEqual(marks([text(body)]), expected, body);
    assert.deepEqual(mentions(body, roster, roster[0]).map(m=>m.name), expected.map(s=>s.slice(1)), body);
  }
});

test('markdown formatting inside a quotation cannot turn a sample into a mention', () => {
  assert.deepEqual(marks([text('“示例'), element('strong','@SpecCheck'), text('” ＠审阅'),
    ...['blockquote','pre','code','a'].map(tag=>element(tag,'@SpecCheck'))]), ['＠审阅']);
  assert.deepEqual(marks([element('p','「未结束的示例'),element('p','请 @SpecCheck')]), ['@SpecCheck']);
});
